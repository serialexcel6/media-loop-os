"""Mirrors tracked repository text files into MediaLoop-OS/_SYSTEM/repo-mirror/ on Google Drive.

Zero external dependencies (Python 3.12 stdlib only). Uses existing Google OAuth
credentials (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN) and
tracks content hashes in _MANIFEST.json.txt so incremental syncs only upload changed files.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

SKIP_EXTS = {
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".svg",
    ".mp4", ".mov", ".mp3", ".wav", ".m4a", ".ogg",
    ".zip", ".tar", ".gz", ".pdf", ".ttf", ".otf", ".woff", ".woff2",
}


def _http_req(
    url: str,
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
    method: str = "GET",
    timeout: int = 30,
) -> bytes:
    last_err: Exception | None = None
    for attempt in range(4):
        req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", "replace")
            last_err = RuntimeError(f"HTTP {exc.code} {method} {url}: {body[:300]}")
            if exc.code in (429, 500, 502, 503, 504) and attempt < 3:
                time.sleep(1.5 * (2 ** attempt))
                continue
            raise last_err
        except Exception as exc:
            last_err = exc
            if attempt < 3:
                time.sleep(1.5 * (2 ** attempt))
                continue
            raise
    raise last_err or RuntimeError("HTTP request failed")


def _get_google_token() -> str:
    body = urllib.parse.urlencode({
        "client_id": os.environ["GOOGLE_CLIENT_ID"].strip(),
        "client_secret": os.environ["GOOGLE_CLIENT_SECRET"].strip(),
        "refresh_token": os.environ["GOOGLE_REFRESH_TOKEN"].strip(),
        "grant_type": "refresh_token",
    }).encode("utf-8")
    raw = _http_req("https://oauth2.googleapis.com/token", data=body, method="POST")
    return str(json.loads(raw.decode("utf-8"))["access_token"])


def _drive_json(
    token: str,
    url: str,
    data: bytes | None = None,
    content_type: str | None = None,
    method: str = "GET",
) -> dict:
    hdrs = {"Authorization": f"Bearer {token}"}
    if content_type:
        hdrs["Content-Type"] = content_type
    raw = _http_req(url, data=data, headers=hdrs, method=method)
    return json.loads(raw.decode("utf-8")) if raw else {}


def _find_or_create_folder(token: str, name: str, parent_id: str | None = None) -> str:
    safe = name.replace("'", "\\'")
    q = f"name = '{safe}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
    if parent_id:
        q += f" and '{parent_id}' in parents"
    url = "https://www.googleapis.com/drive/v3/files?" + urllib.parse.urlencode({
        "q": q,
        "fields": "files(id,name)",
        "pageSize": 10,
    })
    files = _drive_json(token, url).get("files") or []
    if files:
        return str(files[0]["id"])
    meta: dict[str, object] = {"name": name, "mimeType": "application/vnd.google-apps.folder"}
    if parent_id:
        meta["parents"] = [parent_id]
    res = _drive_json(
        token,
        "https://www.googleapis.com/drive/v3/files?fields=id",
        data=json.dumps(meta).encode("utf-8"),
        content_type="application/json",
        method="POST",
    )
    return str(res["id"])


def _list_folder_files(token: str, folder_id: str) -> dict[str, str]:
    out: dict[str, str] = {}
    page_token = ""
    for _ in range(20):
        qp: dict[str, str | int] = {
            "q": f"'{folder_id}' in parents and trashed = false",
            "fields": "nextPageToken,files(id,name)",
            "pageSize": 100,
        }
        if page_token:
            qp["pageToken"] = page_token
        res = _drive_json(token, "https://www.googleapis.com/drive/v3/files?" + urllib.parse.urlencode(qp))
        for f in res.get("files") or []:
            out[str(f["name"])] = str(f["id"])
        page_token = str(res.get("nextPageToken") or "")
        if not page_token:
            break
    return out


def _upsert_text_file(
    token: str,
    folder_id: str,
    existing_id: str | None,
    remote_name: str,
    content_bytes: bytes,
) -> str:
    if existing_id:
        res = _drive_json(
            token,
            f"https://www.googleapis.com/upload/drive/v3/files/{existing_id}?uploadType=media&fields=id",
            data=content_bytes,
            content_type="text/plain; charset=utf-8",
            method="PATCH",
        )
        return str(res.get("id") or existing_id)
    boundary = f"medialoop_{uuid.uuid4().hex}"
    meta = json.dumps({"name": remote_name, "parents": [folder_id]}, ensure_ascii=False).encode("utf-8")
    body = (
        f"--{boundary}\r\n"
        "Content-Type: application/json; charset=UTF-8\r\n\r\n"
    ).encode("utf-8") + meta + (
        f"\r\n--{boundary}\r\n"
        "Content-Type: text/plain; charset=utf-8\r\n\r\n"
    ).encode("utf-8") + content_bytes + f"\r\n--{boundary}--\r\n".encode("utf-8")
    res = _drive_json(
        token,
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",
        data=body,
        content_type=f"multipart/related; boundary={boundary}",
        method="POST",
    )
    return str(res["id"])


def sync_repo_mirror(force_all: bool = False) -> int:
    token = _get_google_token()
    root_id = _find_or_create_folder(token, "MediaLoop-OS")
    sys_id = _find_or_create_folder(token, "_SYSTEM", root_id)
    mirror_id = _find_or_create_folder(token, "repo-mirror", sys_id)

    existing = _list_folder_files(token, mirror_id)
    prev_manifest: dict[str, str] = {}
    if not force_all and "_MANIFEST.json.txt" in existing:
        try:
            raw_m = _http_req(
                f"https://www.googleapis.com/drive/v3/files/{existing['_MANIFEST.json.txt']}?alt=media",
                headers={"Authorization": f"Bearer {token}"},
            )
            prev_manifest = json.loads(raw_m.decode("utf-8")).get("files") or {}
        except Exception as exc:
            print(f"[mirror] manifest read warn: {exc}", flush=True)

    tracked = subprocess.check_output(["git", "ls-files"], text=True).splitlines()
    new_manifest: dict[str, str] = {}
    to_upload: list[tuple[str, str, bytes]] = []

    for rel in sorted(tracked):
        p = Path(rel)
        if not p.is_file() or p.suffix.lower() in SKIP_EXTS:
            continue
        raw = p.read_bytes()
        if len(raw) > 512_000 or b"\x00" in raw[:4096]:
            continue
        digest = hashlib.sha256(raw).hexdigest()[:16]
        remote_name = rel.replace("/", "__") + ".txt"
        new_manifest[rel] = digest
        if force_all or prev_manifest.get(rel) != digest or remote_name not in existing:
            to_upload.append((rel, remote_name, raw))

    print(f"[mirror] Tracked text files: {len(new_manifest)} | Changed/new: {len(to_upload)}", flush=True)

    def _upload_one(item: tuple[str, str, bytes]) -> str:
        rel, remote_name, raw = item
        _upsert_text_file(token, mirror_id, existing.get(remote_name), remote_name, raw)
        return rel

    if to_upload:
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            for rel in pool.map(_upload_one, to_upload):
                print(f"[mirror] synced {rel}", flush=True)

    manifest_bytes = json.dumps(
        {
            "commit": os.environ.get("GITHUB_SHA", ""),
            "count": len(new_manifest),
            "files": new_manifest,
        },
        ensure_ascii=False,
        indent=2,
    ).encode("utf-8")
    _upsert_text_file(token, mirror_id, existing.get("_MANIFEST.json.txt"), "_MANIFEST.json.txt", manifest_bytes)
    print(f"[mirror] Done! {len(to_upload)} files updated in MediaLoop-OS/_SYSTEM/repo-mirror/", flush=True)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Mirror repository text files to Google Drive.")
    parser.add_argument("--force-all", action="store_true", help="Re-upload all files regardless of manifest hashes")
    args = parser.parse_args()
    force = args.force_all or str(os.environ.get("FORCE_ALL", "false")).lower() == "true"
    return sync_repo_mirror(force_all=force)


if __name__ == "__main__":
    raise SystemExit(main())
