"""Google Drive structured project archive helper (pure stdlib OAuth2 + Drive API v3)."""

from __future__ import annotations

from datetime import datetime, timezone
import http.client
import json
import os
from pathlib import Path
import random
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any

PROJECT_ROOT_FOLDER = "MediaLoop-OS"
SYSTEM_FOLDER = "_SYSTEM"
PROJECTS_FOLDER = "PROJECTS"
SYSTEM_SUBFOLDERS = ("backups", "shared-music", "archive")
PROJECT_SUBFOLDERS = (
    "01-BRAND",
    "02-MASTERS",
    "03-SOURCES",
    "04-MUSIC",
    "05-FLOW-INBOX",
    "06-ANALYTICS",
)


def sanitize_filename(title: str, fallback: str = "video") -> str:
    cleaned = re.sub(r'[\\/*?:"<>|\r\n\t]+', "", (title or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    return cleaned[:70] if cleaned else fallback


def make_readable_basename(title: str, job_id: str) -> str:
    date_prefix = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    safe_title = sanitize_filename(title, fallback=f"job-{job_id}")
    return f"{date_prefix} — {safe_title}"


def make_project_folder_name(title: str, job_id: str) -> str:
    base = make_readable_basename(title, job_id)
    short_id = re.sub(r"[^0-9a-zA-Z]+", "", str(job_id or ""))[-6:] or "000000"
    return f"{base} [{short_id}]"


def _urlopen_read_with_retry(
    req: urllib.request.Request,
    *,
    timeout: int = 60,
    attempts: int = 4,
) -> bytes:
    """Executes urllib request with exponential backoff on transient socket/5xx/429 errors."""
    last_exc: Exception | None = None
    for attempt in range(1, max(1, attempts) + 1):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            if exc.code not in (429, 500, 502, 503, 504) or attempt >= attempts:
                raise
            last_exc = exc
            delay = min(12.0, 1.5 * (2 ** (attempt - 1))) + random.uniform(0.0, 0.5)
            print(
                f"[gdrive] HTTP {exc.code} on {req.full_url[:80]}, retrying in {delay:.1f}s ({attempt}/{attempts})",
                flush=True,
            )
            time.sleep(delay)
        except (urllib.error.URLError, ConnectionResetError, TimeoutError, http.client.HTTPException, OSError) as exc:
            if attempt >= attempts:
                raise
            last_exc = exc
            delay = min(12.0, 1.5 * (2 ** (attempt - 1))) + random.uniform(0.0, 0.5)
            print(
                f"[gdrive] Transient network error ({exc}), retrying in {delay:.1f}s ({attempt}/{attempts})",
                flush=True,
            )
            time.sleep(delay)
    assert last_exc is not None
    raise last_exc


def get_google_access_token(refresh_token_env: str = "GOOGLE_REFRESH_TOKEN") -> str | None:
    """Exchanges a Google OAuth2 refresh token env var for a fresh access token. Returns None if not configured."""
    client_id = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
    client_secret = os.environ.get("GOOGLE_CLIENT_SECRET", "").strip()
    refresh_token = os.environ.get(refresh_token_env, "").strip()
    if not (client_id and client_secret and refresh_token):
        return None

    body = urllib.parse.urlencode(
        {
            "client_id": client_id,
            "client_secret": client_secret,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        "https://oauth2.googleapis.com/token",
        data=body,
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "MediaLoopOS/2.4",
        },
    )
    try:
        raw = _urlopen_read_with_retry(req, timeout=30)
        data = json.loads(raw.decode("utf-8"))
        return str(data["access_token"])
    except urllib.error.HTTPError as exc:
        err = exc.read().decode("utf-8", errors="replace")
        if refresh_env_key != "GOOGLE_REFRESH_TOKEN" and exc.code in (400, 401):
            print(
                f"[gdrive] Warning: {refresh_env_key} refresh failed (HTTP {exc.code}); returning None for fallback.",
                flush=True,
            )
            return None
        raise RuntimeError(f"Google OAuth token refresh HTTP {exc.code}: {err[:400]}") from exc


def _drive_json(access_token: str, url: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "Authorization": f"Bearer {access_token}",
        "User-Agent": "MediaLoopOS/2.4",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers)
    try:
        raw = _urlopen_read_with_retry(req, timeout=60)
        return json.loads(raw.decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Google Drive HTTP {exc.code}: {err[:400]}") from exc


def ensure_folder(access_token: str, name: str, parent_id: str | None = None) -> str:
    safe_name = name.replace("'", "\\'")
    q = f"name = '{safe_name}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
    if parent_id:
        q += f" and '{parent_id}' in parents"
    params = urllib.parse.urlencode({"q": q, "fields": "files(id,name)", "pageSize": "1"})
    res = _drive_json(access_token, f"https://www.googleapis.com/drive/v3/files?{params}")
    files = res.get("files", [])
    if files:
        return str(files[0]["id"])

    meta: dict[str, Any] = {"name": name, "mimeType": "application/vnd.google-apps.folder"}
    if parent_id:
        meta["parents"] = [parent_id]
    created = _drive_json(access_token, "https://www.googleapis.com/drive/v3/files?fields=id", payload=meta)
    return str(created["id"])


def ensure_project_tree(access_token: str, brand_slug: str) -> dict[str, str]:
    """Ensures MediaLoop-OS/_SYSTEM/ and MediaLoop-OS/PROJECTS/<brand>/01-BRAND..05-FLOW-INBOX exist."""
    month_folder = datetime.now(timezone.utc).strftime("%Y-%m")
    root_id = ensure_folder(access_token, PROJECT_ROOT_FOLDER)
    sys_root = ensure_folder(access_token, SYSTEM_FOLDER, parent_id=root_id)
    proj_root = ensure_folder(access_token, PROJECTS_FOLDER, parent_id=root_id)
    brand_proj = ensure_folder(access_token, brand_slug, parent_id=proj_root)

    top_ids: dict[str, str] = {
        "root": root_id,
        "system_root": sys_root,
        "projects_root": proj_root,
        "project_root": brand_proj,
    }
    for name in SYSTEM_SUBFOLDERS:
        top_ids[f"system_{name.replace('-', '_')}"] = ensure_folder(access_token, name, parent_id=sys_root)
    for name in PROJECT_SUBFOLDERS:
        top_ids[name] = ensure_folder(access_token, name, parent_id=brand_proj)

    top_ids["brand_root"] = top_ids["01-BRAND"]
    top_ids["brand_fonts"] = ensure_folder(access_token, "fonts", parent_id=top_ids["01-BRAND"])
    top_ids["brand_cast"] = ensure_folder(access_token, "cast", parent_id=top_ids["01-BRAND"])
    top_ids["masters_month"] = ensure_folder(access_token, month_folder, parent_id=top_ids["02-MASTERS"])
    top_ids["sources_month"] = ensure_folder(access_token, month_folder, parent_id=top_ids["03-SOURCES"])

    music_root = top_ids["04-MUSIC"]
    top_ids["music_root"] = music_root
    for mood_name in ("dark", "calm", "tension"):
        top_ids[f"music_{mood_name}"] = ensure_folder(access_token, mood_name, parent_id=music_root)
    top_ids["flow_inbox"] = top_ids["05-FLOW-INBOX"]
    top_ids["analytics_root"] = top_ids["06-ANALYTICS"]
    top_ids["analytics_inbox"] = ensure_folder(access_token, "inbox", parent_id=top_ids["06-ANALYTICS"])
    top_ids["analytics_processed"] = ensure_folder(access_token, "processed", parent_id=top_ids["06-ANALYTICS"])
    return top_ids


def upload_file_to_folder(
    access_token: str,
    file_path: Path,
    folder_id: str,
    remote_name: str,
    mime_type: str,
) -> dict[str, str]:
    boundary = f"----MediaLoopDrive{uuid.uuid4().hex}"
    meta = json.dumps({"name": remote_name, "parents": [folder_id]}, ensure_ascii=False).encode("utf-8")
    body = (
        f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n".encode("utf-8")
        + meta
        + f"\r\n--{boundary}\r\nContent-Type: {mime_type}\r\n\r\n".encode("utf-8")
        + file_path.read_bytes()
        + f"\r\n--{boundary}--\r\n".encode("utf-8")
    )
    req = urllib.request.Request(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink",
        data=body,
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": f"multipart/related; boundary={boundary}",
            "User-Agent": "MediaLoopOS/2.4",
        },
    )
    try:
        raw = _urlopen_read_with_retry(req, timeout=180)
        info = json.loads(raw.decode("utf-8"))
        print(f"[gdrive] Uploaded '{remote_name}' -> id={info['id']}", flush=True)
        return {
            "id": str(info["id"]),
            "name": remote_name,
            "webViewLink": str(info.get("webViewLink", f"https://drive.google.com/file/d/{info['id']}/view")),
        }
    except urllib.error.HTTPError as exc:
        err = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Google Drive upload HTTP {exc.code}: {err[:400]}") from exc



def upsert_file_in_folder(
    access_token: str,
    file_path: Path,
    folder_id: str,
    remote_name: str,
    mime_type: str,
) -> dict[str, str]:
    """Updates an existing same-named file in folder_id in place, or uploads a new one if absent."""
    safe_name = remote_name.replace("'", "\\'")
    q = f"name='{safe_name}' and '{folder_id}' in parents and trashed=false"
    url = f"https://www.googleapis.com/drive/v3/files?q={urllib.parse.quote(q)}&fields=files(id,name,webViewLink)&orderBy=modifiedTime%20desc&pageSize=5"
    found = _drive_json(access_token, url).get("files", [])
    if not found:
        return upload_file_to_folder(access_token, file_path, folder_id, remote_name, mime_type)

    file_id = str(found[0]["id"])
    req = urllib.request.Request(
        f"https://www.googleapis.com/upload/drive/v3/files/{file_id}?uploadType=media&fields=id,webViewLink",
        data=file_path.read_bytes(),
        method="PATCH",
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": mime_type,
            "User-Agent": "MediaLoopOS/4.3",
        },
    )
    try:
        raw = _urlopen_read_with_retry(req, timeout=180)
        info = json.loads(raw.decode("utf-8"))
        print(f"[gdrive] Updated '{remote_name}' -> id={info['id']}", flush=True)
        return {
            "id": str(info["id"]),
            "name": remote_name,
            "webViewLink": str(info.get("webViewLink", f"https://drive.google.com/file/d/{info['id']}/view")),
        }
    except urllib.error.HTTPError as exc:
        err = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Google Drive update HTTP {exc.code}: {err[:400]}") from exc

def upload_job_bundle(
    access_token: str,
    brand_slug: str,
    title: str,
    job_id: str,
    master_mp4: Path,
    tiktok_clean_mp4: Path | None = None,
    audio_wav: Path | None = None,
    subtitles_ass: Path | None = None,
    script_json: Path | None = None,
    scene_files: list[Path] | None = None,
) -> dict[str, str]:
    """Uploads master MP4 to PROJECTS/<brand>/02-MASTERS and sources (.wav, .ass, .json) to 03-SOURCES."""
    tree = ensure_project_tree(access_token, brand_slug)
    base = make_readable_basename(title, job_id)
    proj_folder = make_project_folder_name(title, job_id)
    masters_proj_id = ensure_folder(access_token, proj_folder, parent_id=tree["masters_month"])
    sources_proj_id = ensure_folder(access_token, proj_folder, parent_id=tree["sources_month"])

    master_info = upsert_file_in_folder(
        access_token,
        master_mp4,
        folder_id=masters_proj_id,
        remote_name=f"{base}.mp4",
        mime_type="video/mp4",
    )
    master_info["project_folder_id"] = masters_proj_id

    optional_sources = (
        (audio_wav, "voice.wav", "audio/wav"),
        (subtitles_ass, "subtitles.ass", "text/plain"),
        (script_json, "script.json", "application/json"),
    )
    for path_obj, remote_name, mime in optional_sources:
        if path_obj and path_obj.is_file():
            try:
                up_src = upsert_file_in_folder(access_token, path_obj, sources_proj_id, remote_name, mime)
                if path_obj == audio_wav:
                    master_info["audio_file_id"] = up_src["id"]
                elif path_obj == subtitles_ass:
                    master_info["subtitles_file_id"] = up_src["id"]
            except Exception as exc:
                print(f"[gdrive] Source upload warning ({remote_name}): {exc}", flush=True)

    valid_scenes = [p for p in (scene_files or []) if p and p.is_file()]
    if valid_scenes:
        try:
            sc_folder_id = ensure_folder(access_token, "scenes", parent_id=sources_proj_id)
            for idx, sp in enumerate(valid_scenes, start=1):
                ext = sp.suffix.lower() or ".jpg"
                mime = "video/mp4" if ext in (".mp4", ".mov", ".webm", ".mkv", ".m4v") else ("image/png" if ext == ".png" else "image/jpeg")
                upsert_file_in_folder(access_token, sp, sc_folder_id, f"scene_{idx:02d}{ext}", mime)
            master_info["scenes_folder_id"] = sc_folder_id
            master_info["scenes_folder_url"] = f"https://drive.google.com/drive/folders/{sc_folder_id}"
        except Exception as exc:
            print(f"[gdrive] Scenes folder upload warning: {exc}", flush=True)

    if tiktok_clean_mp4 is not None:
        if not tiktok_clean_mp4.is_file():
            raise RuntimeError("Missing clean video")
        # v6.5.5: Save voice-only [NoMusic].mp4 directly alongside master in 02-MASTERS (upsert in place)
        tt_info = upsert_file_in_folder(
            access_token,
            tiktok_clean_mp4,
            folder_id=masters_proj_id,
            remote_name=f"{base} [NoMusic].mp4",
            mime_type="video/mp4",
        )
        master_info["tiktok_id"] = tt_info["id"]
        master_info["tiktok_webViewLink"] = tt_info["webViewLink"]
        master_info["nomusic_file_id"] = tt_info["id"]
        master_info["nomusic_url"] = tt_info["webViewLink"]
    return master_info


def make_file_public_readonly(access_token: str, file_id: str) -> str:
    """Grants anyone-with-link read permission on a public social-post image and returns direct HTTPS URL."""
    fid = str(file_id or "").strip()
    if not fid:
        return ""
    try:
        _drive_json(
            access_token,
            f"https://www.googleapis.com/drive/v3/files/{fid}/permissions",
            payload={"role": "reader", "type": "anyone"},
        )
    except Exception as exc:
        print(f"[gdrive] Public-read permission warning ({fid}): {exc}", flush=True)
    return f"https://lh3.googleusercontent.com/d/{fid}=s0"


def upload_t1_static_bundle(
    access_token: str,
    brand_slug: str,
    title: str,
    job_id: str,
    png_9x16: Path,
    png_4x5: Path,
    script_json: Path | None = None,
    bg_image: Path | None = None,
) -> dict[str, str]:
    """Uploads dual-aspect static PNGs (9:16 + 4:5) for T1/T1.1 into 02-MASTERS and sources into 03-SOURCES."""
    tree = ensure_project_tree(access_token, brand_slug)
    base = make_readable_basename(title, job_id)
    proj_folder = make_project_folder_name(title, job_id)
    masters_id = ensure_folder(access_token, proj_folder, parent_id=tree["masters_month"])
    sources_id = ensure_folder(access_token, proj_folder, parent_id=tree["sources_month"])
    folder_url = f"https://drive.google.com/drive/folders/{masters_id}"

    info_9x16 = upsert_file_in_folder(access_token, png_9x16, masters_id, f"{base} [9x16].png", "image/png")
    info_4x5 = upsert_file_in_folder(access_token, png_4x5, masters_id, f"{base} [4x5].png", "image/png")
    public_url_4x5 = make_file_public_readonly(access_token, info_4x5["id"])

    out: dict[str, str] = {
        "folder_id": masters_id,
        "folder_url": folder_url,
        "id_9x16": info_9x16["id"],
        "url_9x16": info_9x16["webViewLink"],
        "id_4x5": info_4x5["id"],
        "url_4x5": info_4x5["webViewLink"],
        "public_url_4x5": public_url_4x5,
        "drive_file_id": info_9x16["id"],
        "drive_url": folder_url,
    }
    if script_json and script_json.is_file():
        try:
            upsert_file_in_folder(access_token, script_json, sources_id, "script.json", "application/json")
        except Exception as exc:
            print(f"[gdrive] T1 script upload warning: {exc}", flush=True)
    if bg_image and bg_image.is_file():
        try:
            bg_info = upsert_file_in_folder(access_token, bg_image, sources_id, "bg_noir.jpg", "image/jpeg")
            out["bg_file_id"] = bg_info["id"]
        except Exception as exc:
            print(f"[gdrive] T1 bg upload warning: {exc}", flush=True)
    return out


def upload_carousel_folder(
    access_token: str,
    brand_slug: str,
    title: str,
    job_id: str,
    slide_paths: list[Path],
    script_json: Path | None = None,
    slides_9x16: list[Path] | None = None,
    cover_4x5: Path | None = None,
    bg_images: list[Path | None] | None = None,
) -> dict[str, Any]:
    """Uploads dual-aspect Carousel folders (4x5/ + 9x16/ + cover_4x5.png) into 02-MASTERS and sources into 03-SOURCES."""
    if len(slide_paths) < 2 or len(slide_paths) != len(slides_9x16 or []):
        raise RuntimeError("Carousel requires matching 4:5 and 9:16 slide sets")
    for group in (slide_paths, slides_9x16):
        if len({p.name for p in group}) != len(group) or any(not p.is_file() or not p.stat().st_size for p in group):
            raise RuntimeError("Carousel contains missing, empty or duplicate slides")
    tree = ensure_project_tree(access_token, brand_slug)
    proj_folder = make_project_folder_name(title, job_id)
    folder_id = ensure_folder(access_token, f"{proj_folder} [Carousel]", parent_id=tree["masters_month"])
    folder_url = f"https://drive.google.com/drive/folders/{folder_id}"
    f_4x5_id = ensure_folder(access_token, "4x5", parent_id=folder_id)
    f_4x5_url = f"https://drive.google.com/drive/folders/{f_4x5_id}"

    file_ids: list[str] = []
    public_urls_4x5: list[str] = []
    for slide in slide_paths:
        info = upsert_file_in_folder(access_token, slide, f_4x5_id, slide.name, "image/png")
        file_ids.append(info["id"])
        public_urls_4x5.append(make_file_public_readonly(access_token, info["id"]))

    f_9x16_id = ""
    f_9x16_url = ""
    file_ids_9x16: list[str] = []
    if slides_9x16:
        f_9x16_id = ensure_folder(access_token, "9x16", parent_id=folder_id)
        f_9x16_url = f"https://drive.google.com/drive/folders/{f_9x16_id}"
        for slide in slides_9x16:
            info9 = upsert_file_in_folder(access_token, slide, f_9x16_id, slide.name, "image/png")
            file_ids_9x16.append(info9["id"])

    cover_4x5_id = ""
    cover_4x5_url = ""
    if cover_4x5 and cover_4x5.is_file():
        cinfo = upsert_file_in_folder(access_token, cover_4x5, folder_id, "cover_4x5.png", "image/png")
        cover_4x5_id = cinfo["id"]
        cover_4x5_url = cinfo["webViewLink"]

    sources_id = ensure_folder(access_token, proj_folder, parent_id=tree["sources_month"])
    if script_json and script_json.is_file():
        try:
            upsert_file_in_folder(access_token, script_json, sources_id, "script.json", "application/json")
        except Exception as exc:
            print(f"[gdrive] Carousel script upload warning: {exc}", flush=True)

    bg_folder_id = ""
    valid_bgs = [b for b in (bg_images or []) if b and Path(b).is_file()]
    if valid_bgs:
        try:
            bg_folder_id = ensure_folder(access_token, "bg_slides", parent_id=sources_id)
            for idx, bp in enumerate(valid_bgs, start=1):
                upsert_file_in_folder(access_token, Path(bp), bg_folder_id, f"bg_{idx:02d}.jpg", "image/jpeg")
        except Exception as exc:
            print(f"[gdrive] Carousel bg_slides upload warning: {exc}", flush=True)

    return {
        "folder_id": folder_id,
        "folder_url": folder_url,
        "folder_4x5_id": f_4x5_id,
        "folder_4x5_url": f_4x5_url,
        "folder_9x16_id": f_9x16_id,
        "folder_9x16_url": f_9x16_url,
        "cover_4x5_id": cover_4x5_id,
        "cover_4x5_url": cover_4x5_url,
        "file_ids": file_ids,
        "file_ids_9x16": file_ids_9x16,
        "public_urls_4x5": public_urls_4x5,
        "bg_folder_id": bg_folder_id,
    }


def download_file(access_token: str, file_id: str, dest_path: Path) -> Path:
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(
        f"https://www.googleapis.com/drive/v3/files/{file_id}?alt=media",
        headers={
            "Authorization": f"Bearer {access_token}",
            "User-Agent": "MediaLoopOS/2.4",
        },
    )
    try:
        data = _urlopen_read_with_retry(req, timeout=180)
        if not data:
            raise RuntimeError("Empty Google Drive download")
        dest_path.write_bytes(data)
        print(f"[gdrive] Downloaded {file_id} -> {dest_path.name} ({dest_path.stat().st_size} bytes)", flush=True)
        return dest_path
    except urllib.error.HTTPError as exc:
        err = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Google Drive download HTTP {exc.code}: {err[:400]}") from exc


AUDIO_EXTS = (".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac")
MEDIA_EXTS = (".png", ".jpg", ".jpeg", ".webp", ".mp4", ".mov", ".webm", ".m4v")


def list_files_in_folder(access_token: str, folder_id: str) -> list[dict[str, str]]:
    """Lists all non-folder files inside a Google Drive folder with full pagination."""
    q = f"'{folder_id}' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false"
    out: list[dict[str, str]] = []
    page_token = ""
    for _ in range(20):
        qp = {"q": q, "fields": "nextPageToken,files(id,name,mimeType,createdTime,modifiedTime)", "pageSize": "100"}
        if page_token:
            qp["pageToken"] = page_token
        res = _drive_json(access_token, f"https://www.googleapis.com/drive/v3/files?{urllib.parse.urlencode(qp)}")
        out.extend(res.get("files", []))
        page_token = str(res.get("nextPageToken") or "")
        if not page_token:
            break
    return out


def list_subfolders_in_folder(access_token: str, folder_id: str) -> list[dict[str, str]]:
    """Lists all direct child folders inside a Google Drive folder with full pagination."""
    q = f"'{folder_id}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
    out: list[dict[str, str]] = []
    page_token = ""
    for _ in range(20):
        qp = {"q": q, "fields": "nextPageToken,files(id,name,mimeType)", "pageSize": "100"}
        if page_token:
            qp["pageToken"] = page_token
        res = _drive_json(access_token, f"https://www.googleapis.com/drive/v3/files?{urllib.parse.urlencode(qp)}")
        out.extend(res.get("files", []))
        page_token = str(res.get("nextPageToken") or "")
        if not page_token:
            break
    return out


def ensure_flow_inbox_folder(access_token: str, brand_slug: str, job_id: str) -> dict[str, str]:
    """Ensures MediaLoop-OS/PROJECTS/<brand>/05-FLOW-INBOX/<job_id>/ exists for T5 Google Flow uploads."""
    tree = ensure_project_tree(access_token, brand_slug)
    job_folder_id = ensure_folder(access_token, job_id, parent_id=tree["flow_inbox"])
    return {
        "id": job_folder_id,
        "webViewLink": f"https://drive.google.com/drive/folders/{job_folder_id}",
    }


def download_flow_inbox_media(
    access_token: str,
    brand_slug: str,
    job_id: str,
    dest_dir: Path,
) -> list[Path]:
    """Downloads all user-uploaded Nano Banana PNGs / Veo MP4s from flow-inbox/<job_id>/ sorted by name."""
    info = ensure_flow_inbox_folder(access_token, brand_slug, job_id)
    files = list_files_in_folder(access_token, info["id"])
    media_files = [
        f
        for f in files
        if str(f.get("name", "")).lower().endswith(MEDIA_EXTS)
        or str(f.get("mimeType", "")).startswith(("image/", "video/"))
    ]
    def _has_explicit_index(name: str) -> bool:
        return bool(re.match(r"^\s*0?\d{1,2}(?:[._\-\s]|$)", str(name or "")))

    # If user numbered files (01.mp4, 02.png...), sort naturally by number;
    # otherwise (raw iPhone/Flow uploads), preserve upload order via createdTime!
    numbered_count = sum(1 for f in media_files if _has_explicit_index(str(f.get("name", ""))))
    if numbered_count >= max(1, len(media_files) // 2):
        media_files.sort(
            key=lambda x: [
                int(tok) if tok.isdigit() else tok.lower()
                for tok in re.split(r"(\d+)", str(x.get("name", "")))
            ]
        )
    else:
        media_files.sort(
            key=lambda x: (str(x.get("createdTime") or ""), str(x.get("name") or "").lower())
        )

    downloaded: list[Path] = []
    dest_dir.mkdir(parents=True, exist_ok=True)
    for idx, f in enumerate(media_files, start=1):
        orig_name = str(f.get("name") or f"asset_{idx:02d}.png")
        ext = Path(orig_name).suffix.lower()
        if not ext:
            ext = ".mp4" if str(f.get("mimeType", "")).startswith("video/") else ".png"
        safe = sanitize_filename(Path(orig_name).stem, fallback=f"asset_{idx:02d}")
        out_path = dest_dir / f"{idx:02d}_{safe}{ext}"
        download_file(access_token, str(f["id"]), out_path)
        downloaded.append(out_path)

    return downloaded


def download_flow_inbox_audio(
    access_token: str,
    brand_slug: str,
    job_id: str,
    dest_dir: Path,
) -> tuple[Path | None, str]:
    """Checks 05-FLOW-INBOX/<job_id>/ for a custom per-video audio track (.mp3/.wav/.m4a) uploaded by creator."""
    info = ensure_flow_inbox_folder(access_token, brand_slug, job_id)
    files = list_files_in_folder(access_token, info["id"])
    audio_files = [
        f
        for f in files
        if str(f.get("name", "")).lower().endswith(AUDIO_EXTS)
        or str(f.get("mimeType", "")).startswith("audio/")
    ]
    if not audio_files:
        return None, ""
    audio_files.sort(key=lambda x: str(x.get("createdTime") or ""), reverse=True)
    chosen = audio_files[0]
    name = str(chosen.get("name") or "custom_t5_track.mp3")
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_path = dest_dir / sanitize_filename(name, fallback="custom_t5_track.mp3")
    if not dest_path.suffix:
        dest_path = dest_path.with_suffix(".mp3")
    download_file(access_token, str(chosen["id"]), dest_path)
    print(f"[gdrive] Using custom T5 inbox audio track: {name}", flush=True)
    return dest_path, Path(name).stem


def pick_and_download_drive_music(
    access_token: str,
    brand_slug: str,
    mood: str,
    dest_dir: Path,
    exclude_name: str = "",
    preferred_name: str = "",
    prefer_t5: bool = False,
) -> tuple[Path | None, str]:
    """Ensures music/{t5,dark,calm,tension} folders exist and downloads a random royalty-free audio file."""
    tree = ensure_project_tree(access_token, brand_slug)
    clean_mood = (mood or "dark").strip().lower()
    if clean_mood not in ("dark", "calm", "tension"):
        clean_mood = "dark"

    search_order = [
        tree[f"music_{clean_mood}"],
        tree["music_root"],
        tree["music_dark"],
        tree["music_calm"],
        tree["music_tension"],
        tree["system_shared_music"],
    ]
    seen_ids: set[str] = set()
    candidates: list[dict[str, str]] = []
    pref_low = preferred_name.strip().lower()
    for fid in search_order:
        if fid in seen_ids:
            continue
        seen_ids.add(fid)
        files = list_files_in_folder(access_token, fid)
        audio_files = [
            f
            for f in files
            if str(f.get("name", "")).lower().endswith(AUDIO_EXTS)
            or str(f.get("mimeType", "")).startswith("audio/")
        ]
        if pref_low and audio_files:
            exact = [
                f for f in audio_files
                if Path(str(f.get("name", ""))).stem.lower() == pref_low
                or str(f.get("name", "")).lower() == pref_low
            ]
            if exact:
                candidates = exact
                break
        if audio_files and not candidates:
            candidates = audio_files
            if not pref_low:
                break

    if not candidates:
        print("[gdrive] No music tracks found in PROJECTS/<brand>/04-MUSIC/ or _SYSTEM/shared-music/ yet.", flush=True)
        return None, ""

    _VOCAL_BLOCK = ("neffex", "vocal", "lyrics", "lyric", "rap", "hip-hop", "hiphop", "feat", "ft.", "singer", "pop", "rock", "trap")
    instrumental = [
        c for c in candidates
        if not any(kw in str(c.get("name", "")).lower() for kw in _VOCAL_BLOCK)
    ]
    pool = instrumental or candidates
    filtered = [c for c in pool if Path(str(c["name"])).stem != exclude_name] if exclude_name else pool
    chosen = random.choice(filtered or pool)
    name = str(chosen["name"])
    dest_path = dest_dir / sanitize_filename(name, fallback="bg_music.mp3")
    if not dest_path.suffix:
        dest_path = dest_path.with_suffix(".mp3")
    download_file(access_token, str(chosen["id"]), dest_path)
    print(f"[gdrive] Selected Drive music track ({clean_mood}): {name}", flush=True)
    return dest_path, Path(name).stem


def upload_single_master(
    access_token: str,
    brand_slug: str,
    title: str,
    job_id: str,
    master_mp4: Path,
) -> dict[str, str]:
    """Uploads an updated music master MP4 to PROJECTS/<brand>/02-MASTERS/<brand>/<YYYY-MM>/."""
    tree = ensure_project_tree(access_token, brand_slug)
    base = make_readable_basename(title, job_id)
    proj_folder = make_project_folder_name(title, job_id)
    masters_proj_id = ensure_folder(access_token, proj_folder, parent_id=tree["masters_month"])
    return upsert_file_in_folder(
        access_token,
        master_mp4,
        folder_id=masters_proj_id,
        remote_name=f"{base}.mp4",
        mime_type="video/mp4",
    )


def download_folder_media(access_token: str, folder_id: str, dest_dir: Path) -> list[Path]:
    """Downloads all image/video files from a Drive folder sorted by filename."""
    files = list_files_in_folder(access_token, folder_id)
    media_files = [
        f
        for f in files
        if str(f.get("name", "")).lower().endswith(MEDIA_EXTS)
        or str(f.get("mimeType", "")).startswith(("image/", "video/"))
    ]
    # Old repairs appended new versions. Replaying every copy overwrote the
    # local file and shifted the indices of all subsequent shots.
    latest = {}
    def revision(item):
        return (item.get("modifiedTime") or item.get("createdTime") or "", item["id"])

    for entry in media_files:
        match = re.fullmatch(r"scene_(\d+)", Path(entry.get("name", "")).stem, re.I)
        key = ("scene", int(match[1])) if match else ("name", entry.get("name") or entry["id"])
        if key not in latest or revision(entry) > revision(latest[key]):
            latest[key] = entry
    media_files = list(latest.values())
    media_files.sort(key=lambda x: str(x.get("name", "")).lower())
    downloaded: list[Path] = []
    dest_dir.mkdir(parents=True, exist_ok=True)
    for idx, f in enumerate(media_files, start=1):
        orig_name = str(f.get("name") or f"scene_{idx:02d}.jpg")
        ext = Path(orig_name).suffix.lower() or ".jpg"
        safe = sanitize_filename(Path(orig_name).stem, fallback=f"scene_{idx:02d}")
        out_path = dest_dir / f"{safe}{ext}"
        download_file(access_token, str(f["id"]), out_path)
        downloaded.append(out_path)
    return downloaded
def export_google_doc_text(access_token: str, file_id: str, mime_type: str = "") -> str:
    """Exports a Google Doc as text/plain, or downloads raw text for .md/.txt files."""
    if mime_type == "application/vnd.google-apps.document":
        url = f"https://www.googleapis.com/drive/v3/files/{file_id}/export?mimeType=text%2Fplain"
    else:
        url = f"https://www.googleapis.com/drive/v3/files/{file_id}?alt=media"
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {access_token}",
            "User-Agent": "MediaLoopOS/3.1",
        },
    )
    raw = _urlopen_read_with_retry(req, timeout=60)
    return raw.decode("utf-8", errors="replace").lstrip("\ufeff")


def parse_brand_passport(raw_text: str, fallback_slug: str) -> dict[str, Any]:
    """Parses human-editable Google Doc 'Brand Passport' into a structured dict for Cloudflare D1."""
    key_map = {
        "brand slug": "slug",
        "display name": "display_name",
        "language": "language",
        "language name": "language_name",
        "timezone": "timezone",
        "status": "status",
        "niche": "niche",
        "editorial persona": "editorial_persona",
        "tone": "tone",
        "hook style": "hook_style",
        "forbidden topics": "forbidden_topics",
        "forbidden phrases": "forbidden_phrases",
        "default voice": "default_voice",
        "alternate voice": "alternate_voice",
        "voice pool male": "voice_pool_male",
        "voice pool female": "voice_pool_female",
        "default music volume": "default_music_volume",
        "telegram secret key": "tg_channel_secret",
        "youtube secret key": "yt_secret",
        "youtube default privacy": "yt_default_privacy",
        "tiktok mode": "tiktok_mode",
        "base hashtags": "base_hashtags",
    }
    cfg: dict[str, Any] = {
        "slug": fallback_slug,
        "display_name": fallback_slug,
        "language": "uk" if fallback_slug.endswith("-uk") else "en",
        "default_voice": "Algenib",
        "status": "active",
        "content_pillars": [],
        "research_sources": [],
        "cast": [],
        "cast_rules": [],
    }

    def _parse_cast_entry(item_text: str) -> dict[str, Any]:
        clean = re.sub(r"[*`]+", "", item_text).strip()
        clean = clean.replace("\\_", "_")
        m_head = re.match(r"^([^()—–\-:]+?)\s*(?:\(([^)]+)\))?\s*[—–\-:]\s*(.+)$", clean)
        name = m_head.group(1).strip() if m_head else clean.split()[0]
        cid = (m_head.group(2).strip().lower() if (m_head and m_head.group(2)) else re.sub(r"[^a-z0-9_]+", "", name.lower()))
        if not cid:
            cid = f"char_{len(cfg['cast']) + 1}"
        m_voice = re.search(r"\bvoice\s*:\s*([A-Za-z]+)", clean, flags=re.IGNORECASE)
        voice = m_voice.group(1).strip() if m_voice else ""
        refs = re.findall(r"[A-Za-z0-9_\-]+\.(?:jpg|jpeg|png|webp)", clean, flags=re.IGNORECASE)
        seen_refs: list[str] = []
        for rf in refs:
            if rf not in seen_refs:
                seen_refs.append(rf)
        return {
            "id": cid,
            "name": name,
            "voice": voice,
            "refs": seen_refs,
            "raw": clean,
        }

    from core.i18n import get_all_locale_list
    pillar_toks = get_all_locale_list("passport_pillars") or ["content pillars"]
    research_toks = get_all_locale_list("passport_research") or ["source", "news"]
    cast_toks = get_all_locale_list("passport_cast") or ["recurring cinema cast", "cinema cast", "recurring cast"]
    current_list_key: str | None = None
    for raw_line in (raw_text or "").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        low = line.lower()
        is_bullet = bool(re.match(r"^[-•*]\s+", line))
        is_heading_like = (not is_bullet) and (line.startswith("#") or bool(re.match(r"^\d+\.\s+", line)) or len(line) <= 110)
        if is_heading_like and any(tok in low for tok in pillar_toks):
            current_list_key = "content_pillars"
            continue
        if is_heading_like and ("research" in low and any(tok in low for tok in research_toks)):
            current_list_key = "research_sources"
            continue
        if is_heading_like and any(tok in low for tok in cast_toks):
            current_list_key = "cast"
            continue
        if line.startswith("#") or re.match(r"^\d+\.\s+\w", line):
            current_list_key = None
            continue
        if current_list_key and re.match(r"^[-•*]\s+", line):
            item = re.sub(r"^[-•*]\s+", "", line).strip()
            if item:
                if current_list_key == "cast":
                    cfg["cast"].append(_parse_cast_entry(item))
                else:
                    cfg[current_list_key].append(item)
            continue
        if ":" in line:
            k, v = line.split(":", 1)
            norm_k = re.sub(r"[*_`]+", "", k).strip().lower()
            val = re.sub(r"^[*_`]+|[*_`]+$", "", v).strip()
            if current_list_key == "cast" and norm_k in ("narrator separation", "dynamic wardrobe rule", "wardrobe rule", "cast rule") and val:
                cfg["cast_rules"].append(f"{norm_k.title()}: {val}")
                continue
            if norm_k in key_map and val:
                cfg[key_map[norm_k]] = val
                current_list_key = None
    return cfg


def sync_brands_from_drive(access_token: str) -> list[dict[str, Any]]:
    """Scans MediaLoop-OS/PROJECTS/*/01-BRAND/ and reads Brand Passport + Design Guide for each channel."""
    root_id = ensure_folder(access_token, PROJECT_ROOT_FOLDER)
    projects_id = ensure_folder(access_token, PROJECTS_FOLDER, parent_id=root_id)
    project_folders = [
        f for f in list_subfolders_in_folder(access_token, projects_id)
        if not str(f.get("name", "")).startswith("_")
    ]
    results: list[dict[str, Any]] = []
    for pf in project_folders:
        slug = str(pf["name"]).strip()
        subfolders = list_subfolders_in_folder(access_token, str(pf["id"]))
        brand_folder = next(
            (s for s in subfolders if s.get("name") == "01-BRAND"),
            None,
        )
        if not brand_folder:
            continue
        brand_files = list_files_in_folder(access_token, str(brand_folder["id"]))
        passport_text = ""
        design_text = ""
        lang_rules_text = ""
        for bf in brand_files:
            name_low = str(bf.get("name", "")).lower()
            mime = str(bf.get("mimeType", ""))
            if mime == "application/vnd.google-apps.folder":
                continue
            if "passport" in name_low or "profile" in name_low:
                passport_text = export_google_doc_text(access_token, str(bf["id"]), mime)
            elif "design" in name_low:
                design_text = export_google_doc_text(access_token, str(bf["id"]), mime)
            elif "language" in name_low or "purity" in name_low:
                lang_rules_text = export_google_doc_text(access_token, str(bf["id"]), mime)
        cfg = parse_brand_passport(passport_text, fallback_slug=slug)
        if lang_rules_text.strip():
            from core.uk_purity import parse_language_rules
            parsed_rules, parsed_labels = parse_language_rules(lang_rules_text)
            if parsed_rules:
                cfg["language_rules"] = parsed_rules
            if parsed_labels:
                cfg["card_labels"] = parsed_labels
            cfg["language_rules_md"] = lang_rules_text.strip()
        results.append(
            {
                "slug": slug,
                "display_name": cfg.get("display_name", slug),
                "language": cfg.get("language", "en"),
                "default_voice": cfg.get("default_voice", "Algenib"),
                "status": cfg.get("status", "active"),
                "config": cfg,
                "design_md": design_text.strip(),
            }
        )
    return results


def download_brand_fonts(access_token: str, brand_slug: str, dest_dir: Path) -> list[Path]:
    """Downloads custom .ttf / .otf fonts from PROJECTS/<brand>/01-BRAND/fonts/ into dest_dir."""
    tree = ensure_project_tree(access_token, brand_slug)
    files = list_files_in_folder(access_token, tree["brand_fonts"])
    font_files = [
        f for f in files
        if str(f.get("name", "")).lower().endswith((".ttf", ".otf"))
    ]
    downloaded: list[Path] = []
    if not font_files:
        return downloaded
    dest_dir.mkdir(parents=True, exist_ok=True)
    for ff in font_files:
        dest = dest_dir / sanitize_filename(str(ff["name"]), fallback="brand_font.ttf")
        download_file(access_token, str(ff["id"]), dest)
        downloaded.append(dest)
    return downloaded


def move_file_to_folder(access_token: str, file_id: str, src_folder_id: str, dst_folder_id: str) -> dict[str, Any]:
    """Moves a Drive file from src_folder_id to dst_folder_id (used for 06-ANALYTICS/inbox -> processed)."""
    params = urllib.parse.urlencode(
        {"addParents": dst_folder_id, "removeParents": src_folder_id, "fields": "id,parents"}
    )
    req = urllib.request.Request(
        f"https://www.googleapis.com/drive/v3/files/{file_id}?{params}",
        data=b"{}",
        method="PATCH",
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json",
            "User-Agent": "MediaLoopOS/4.2",
        },
    )
    raw = _urlopen_read_with_retry(req, timeout=30)
    return json.loads(raw.decode("utf-8"))


def copy_file_to_folder(
    access_token: str,
    file_id: str,
    dst_folder_id: str,
    new_name: str,
) -> dict[str, Any]:
    """Copies a Drive file into dst_folder_id under new_name (used to preserve legacy stem_nomusic.mp4)."""
    res = _drive_json(
        access_token,
        f"https://www.googleapis.com/drive/v3/files/{file_id}/copy?fields=id,name,webViewLink",
        payload={"name": new_name, "parents": [dst_folder_id]},
    )
    fid = str(res.get("id") or "")
    return {
        "id": fid,
        "name": str(res.get("name") or new_name),
        "webViewLink": str(res.get("webViewLink") or (f"https://drive.google.com/file/d/{fid}/view" if fid else "")),
    }


def list_drive_sfx_catalog(
    access_token: str,
    brand_slug: str,
) -> list[dict[str, str]]:
    """Ensures 04-MUSIC/sfx/ exists and returns all available audio files as [{"id", "name"}] for AI sound design."""
    try:
        tree = ensure_project_tree(access_token, brand_slug)
        sfx_folder_id = ensure_folder(access_token, "sfx", parent_id=tree["music_root"])
        files = list_files_in_folder(access_token, sfx_folder_id)
        return [
            {"id": str(f.get("id", "")), "name": str(f.get("name", "")).strip()}
            for f in files
            if (
                str(f.get("name", "")).lower().endswith(AUDIO_EXTS)
                or str(f.get("mimeType", "")).startswith("audio/")
            )
            and f.get("id")
            and f.get("name")
        ]
    except Exception as exc:
        print(f"[gdrive] SFX catalog warning (continuing without catalog): {exc}", flush=True)
        return []


def download_drive_sfx_by_names(
    access_token: str,
    brand_slug: str,
    filenames: list[str],
    dest_dir: Path,
) -> dict[str, Path]:
    """Downloads only the exact SFX/ambience files selected by AI sound_design (avoids downloading unused large ambient beds)."""
    wanted = [str(n or "").strip() for n in filenames if str(n or "").strip()]
    if not wanted:
        return {}
    out: dict[str, Path] = {}
    try:
        catalog = list_drive_sfx_catalog(access_token, brand_slug)
        if not catalog:
            return out
        by_lower = {c["name"].lower(): c for c in catalog}
        by_stem = {Path(c["name"]).stem.lower(): c for c in catalog}
        dest_dir.mkdir(parents=True, exist_ok=True)
        downloaded_ids: dict[str, Path] = {}
        for req_name in wanted:
            key = req_name.lower()
            match = by_lower.get(key) or by_stem.get(Path(req_name).stem.lower())
            if not match:
                continue
            fid = match["id"]
            if fid in downloaded_ids:
                out[req_name] = downloaded_ids[fid]
                out[match["name"]] = downloaded_ids[fid]
                continue
            safe_name = Path(match["name"]).name
            local_path = dest_dir / safe_name
            download_file(access_token, fid, local_path)
            downloaded_ids[fid] = local_path
            out[req_name] = local_path
            out[match["name"]] = local_path
            print(f"[gdrive] Downloaded AI-selected SFX/ambience: {match['name']}", flush=True)
    except Exception as exc:
        print(f"[gdrive] Selective SFX download warning (continuing): {exc}", flush=True)
    return out


def download_drive_sfx(
    access_token: str,
    brand_slug: str,
    dest_dir: Path,
) -> dict[str, Path | None]:
    """Ensures 04-MUSIC/sfx/ exists and optionally downloads 1 hook SFX + 1 whoosh SFX if uploaded by user."""
    out: dict[str, Path | None] = {"hook": None, "whoosh": None}
    try:
        tree = ensure_project_tree(access_token, brand_slug)
        sfx_folder_id = ensure_folder(access_token, "sfx", parent_id=tree["music_root"])
        files = list_files_in_folder(access_token, sfx_folder_id)
        audio_files = [
            f
            for f in files
            if str(f.get("name", "")).lower().endswith(AUDIO_EXTS)
            or str(f.get("mimeType", "")).startswith("audio/")
        ]
        if not audio_files:
            return out
        hooks = [f for f in audio_files if any(k in str(f.get("name", "")).lower() for k in ("hook", "snap", "boom", "hit", "impact", "click"))]
        whooshes = [f for f in audio_files if any(k in str(f.get("name", "")).lower() for k in ("whoosh", "swoosh", "trans", "swipe", "riser"))]
        dest_dir.mkdir(parents=True, exist_ok=True)
        if hooks:
            pick = random.choice(hooks)
            p = dest_dir / f"hook_{Path(str(pick['name'])).name}"
            download_file(access_token, str(pick["id"]), p)
            out["hook"] = p
        if whooshes:
            pick = random.choice(whooshes)
            p = dest_dir / f"whoosh_{Path(str(pick['name'])).name}"
            download_file(access_token, str(pick["id"]), p)
            out["whoosh"] = p
    except Exception as exc:
        print(f"[gdrive] SFX lookup warning (continuing without SFX): {exc}", flush=True)
    return out


def upload_d1_backup(access_token: str, backup_path: Path) -> dict[str, str]:
    """Uploads a weekly/manual Cloudflare D1 JSON backup into MediaLoop-OS/_SYSTEM/backups/."""
    root_id = ensure_folder(access_token, PROJECT_ROOT_FOLDER)
    sys_id = ensure_folder(access_token, SYSTEM_FOLDER, parent_id=root_id)
    bkp_id = ensure_folder(access_token, "backups", parent_id=sys_id)
    info = upsert_file_in_folder(access_token, backup_path, bkp_id, backup_path.name, "application/json")
    return {"id": str(info.get("id") or ""), "webViewLink": str(info.get("webViewLink") or ""), "name": backup_path.name}


def archive_t5_audio_to_library(access_token: str, brand_slug: str, audio_path: Path, orig_name: str = "") -> bool:
    """Copies a unique per-video T5 audio track into PROJECTS/<brand>/04-MUSIC/t5/ if not already saved."""
    if not audio_path or not audio_path.is_file():
        return False
    tree = ensure_project_tree(access_token, brand_slug)
    t5_id = tree.get("music_t5")
    if not t5_id:
        return False
    target_name = orig_name.strip() if orig_name.strip() else audio_path.name
    if not Path(target_name).suffix:
        target_name += audio_path.suffix or ".mp3"
    existing = list_files_in_folder(access_token, t5_id)
    if any(str(f.get("name") or "").lower() == target_name.lower() for f in existing):
        return False
    ext = Path(target_name).suffix.lower()
    mime = "audio/wav" if ext == ".wav" else ("audio/mp4" if ext == ".m4a" else "audio/mpeg")
    upload_file_to_folder(access_token, audio_path, t5_id, target_name, mime)
    print(f"[gdrive] Archived unique T5 track into 04-MUSIC/t5/: {target_name}", flush=True)
    return True


def make_file_public_video(access_token: str, file_id: str) -> tuple[str, str]:
    """Grants temporary anyone-with-link read access for Meta Graph API video ingestion and returns (direct_url, permission_id)."""
    fid = str(file_id or "").strip()
    if not fid:
        return "", ""
    info = _drive_json(access_token,
        f"https://www.googleapis.com/drive/v3/files/{urllib.parse.quote(fid, safe='')}?fields=trashed,size,mimeType,capabilities(canDownload)")
    mime = str(info.get("mimeType") or "")
    if (info.get("trashed") or int(info.get("size") or 0) <= 0
            or info.get("capabilities", {}).get("canDownload") is False
            or not (mime.startswith("video/") or mime == "application/octet-stream")):
        raise RuntimeError("Drive video unavailable, empty or invalid")
    perm_id = ""
    try:
        res = _drive_json(
            access_token,
            f"https://www.googleapis.com/drive/v3/files/{fid}/permissions?fields=id",
            payload={"role": "reader", "type": "anyone"},
        )
        perm_id = str(res.get("id") or "")
    except Exception as exc:
        print(f"[gdrive] Temporary public video permission warning ({fid}): {exc}", flush=True)
    if not perm_id:
        raise RuntimeError("Missing temporary Drive permission")
    return f"https://drive.usercontent.google.com/download?id={fid}&export=download&confirm=t", perm_id


def revoke_file_permission(access_token: str, file_id: str, permission_id: str) -> None:
    """Revokes a temporary Drive permission after external platform ingestion completes."""
    fid = str(file_id or "").strip()
    pid = str(permission_id or "").strip()
    if not (fid and pid):
        return
    req = urllib.request.Request(
        f"https://www.googleapis.com/drive/v3/files/{fid}/permissions/{pid}",
        method="DELETE",
        headers={
            "Authorization": f"Bearer {access_token}",
            "User-Agent": "MediaLoopOS/6.4",
        },
    )
    try:
        _urlopen_read_with_retry(req, timeout=30)
        print(f"[gdrive] Revoked temporary public permission {pid} on {fid}", flush=True)
    except Exception as exc:
        print(f"[gdrive] Permission revoke warning ({fid}/{pid}): {exc}", flush=True)
        raise


def revoke_anyone_permissions(access_token: str, file_id: str) -> int:
    """Revokes any public 'anyone' permissions on a Google Drive file. Returns count revoked."""
    fid = str(file_id or "").strip()
    if not (access_token and fid):
        return 0
    revoked = 0
    try:
        res = _drive_json(
            access_token,
            f"https://www.googleapis.com/drive/v3/files/{fid}/permissions?fields=permissions(id,type)",
        )
        perms = res.get("permissions") or []
        for p in perms:
            if str(p.get("type") or "").lower() == "anyone" and p.get("id"):
                try:
                    revoke_file_permission(access_token, fid, str(p["id"]))
                except Exception:
                    continue
                revoked += 1
    except Exception as exc:
        print(f"[gdrive] List/revoke anyone permission warning ({fid}): {exc}", flush=True)
    return revoked
