"""Google Drive master storage helper (pure stdlib OAuth2 + Drive API v3)."""

from __future__ import annotations

import json
import os
from pathlib import Path
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any


def get_google_access_token() -> str | None:
    """Exchanges GOOGLE_REFRESH_TOKEN for a fresh OAuth2 access token. Returns None if not configured."""
    client_id = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
    client_secret = os.environ.get("GOOGLE_CLIENT_SECRET", "").strip()
    refresh_token = os.environ.get("GOOGLE_REFRESH_TOKEN", "").strip()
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
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return str(data["access_token"])
    except urllib.error.HTTPError as exc:
        err = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Google OAuth token refresh HTTP {exc.code}: {err[:400]}") from exc


def _drive_json(access_token: str, url: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Authorization": f"Bearer {access_token}"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return json.loads(resp.read().decode("utf-8"))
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


def upload_master_file(
    access_token: str,
    file_path: Path,
    brand_slug: str,
    mime_type: str = "video/mp4",
) -> dict[str, str]:
    """Uploads uncompressed master file to MediaLoop-OS/02-MASTERS/<brand_slug>/."""
    root_id = ensure_folder(access_token, "MediaLoop-OS")
    masters_id = ensure_folder(access_token, "02-MASTERS", parent_id=root_id)
    brand_id = ensure_folder(access_token, brand_slug, parent_id=masters_id)

    boundary = f"----MediaLoopDrive{uuid.uuid4().hex}"
    meta = json.dumps({"name": file_path.name, "parents": [brand_id]}).encode("utf-8")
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
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            info = json.loads(resp.read().decode("utf-8"))
            print(f"[gdrive] Uploaded master {file_path.name} -> id={info['id']}", flush=True)
            return {"id": str(info["id"]), "webViewLink": str(info.get("webViewLink", ""))}
    except urllib.error.HTTPError as exc:
        err = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Google Drive upload HTTP {exc.code}: {err[:400]}") from exc


def download_file(access_token: str, file_id: str, dest_path: Path) -> Path:
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(
        f"https://www.googleapis.com/drive/v3/files/{file_id}?alt=media",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            dest_path.write_bytes(resp.read())
        print(f"[gdrive] Downloaded {file_id} -> {dest_path.name} ({dest_path.stat().st_size} bytes)", flush=True)
        return dest_path
    except urllib.error.HTTPError as exc:
        err = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Google Drive download HTTP {exc.code}: {err[:400]}") from exc
