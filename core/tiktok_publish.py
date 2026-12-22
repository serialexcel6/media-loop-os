"""Stage 4.3a — TikTok Content Posting API (Upload to Inbox Drafts via FILE_UPLOAD, pure stdlib).
Uploads finished MP4 videos directly into the creator's TikTok Inbox as a ready-to-publish draft.
Works on Personal public accounts in Sandbox/Production without Direct Post audit.
"""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
import time
from typing import Any
import urllib.error
import urllib.parse
import urllib.request
from core.http_retry import urlopen_with_retry

TIKTOK_INBOX_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/"
TIKTOK_STATUS_URL = "https://open.tiktokapis.com/v2/post/publish/status/fetch/"
DEFAULT_CHUNK_BYTES = 10 * 1024 * 1024  # 10 MB
MAX_SINGLE_CHUNK_BYTES = 64 * 1024 * 1024  # 64 MB


def _worker_get_tiktok_token(brand_slug: str) -> tuple[str | None, str]:
    worker_url = os.environ.get("WORKER_URL", "").strip().rstrip("/")
    worker_secret = os.environ.get("WORKER_API_SECRET", "").strip()
    if not (worker_url and worker_secret):
        return None, "Отсутствует WORKER_URL или WORKER_API_SECRET"
    url = f"{worker_url}/api/tiktok/token?brand={urllib.parse.quote(brand_slug)}"
    req = urllib.request.Request(
        url,
        method="GET",
        headers={"X-Worker-Secret": worker_secret, "User-Agent": "MediaLoopOS/4.3"},
    )
    with urlopen_with_retry(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    if not data.get("connected"):
        return None, "TikTok не подключён (выполни /tiktok)"
    if not data.get("ok") or not data.get("access_token"):
        return None, str(data.get("error") or "Токен TikTok недоступен")
    return str(data["access_token"]), ""


def _tiktok_json_post(access_token: str, url: str, payload: dict[str, Any]) -> dict[str, Any]:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json; charset=UTF-8",
            "User-Agent": "MediaLoopOS/4.3",
        },
    )
    try:
        with urlopen_with_retry(req, timeout=45) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(err_body)
            err = parsed.get("error") or {}
            code = str(err.get("code") or exc.code)
            msg = str(err.get("message") or err_body[:240])
            if "scope" in code.lower() or "scope" in msg.lower():
                raise RuntimeError("Нет права video.upload — нажми /tiktok один раз, чтобы обновить разрешение") from exc
            raise RuntimeError(f"TikTok API ({code}): {msg}") from exc
        except RuntimeError:
            raise
        except Exception:
            raise RuntimeError(f"TikTok API HTTP {exc.code}: {err_body[:240]}") from exc


def _plan_chunks(video_size: int) -> tuple[int, int]:
    """Computes TikTok-compliant (chunk_size, total_chunk_count) for FILE_UPLOAD."""
    if video_size <= 0:
        raise ValueError("Video file is empty")
    if video_size <= MAX_SINGLE_CHUNK_BYTES:
        return video_size, 1
    chunk_size = DEFAULT_CHUNK_BYTES
    total_chunks = max(1, video_size // chunk_size)
    # TikTok allows trailing bytes (up to 128 MB) in the final chunk when total_chunks = floor(size / chunk_size)
    if video_size - (total_chunks - 1) * chunk_size > 128 * 1024 * 1024:
        total_chunks = math.ceil(video_size / chunk_size)
    return chunk_size, total_chunks


def upload_video_to_tiktok_inbox(
    brand_slug: str,
    video_path: Path,
    poll_timeout_sec: int = 35,
) -> dict[str, Any]:
    """Uploads an MP4 file directly into the creator's TikTok Inbox as a draft."""
    if not video_path.is_file():
        raise FileNotFoundError(f"Video file not found: {video_path}")

    access_token, err = _worker_get_tiktok_token(brand_slug)
    if not access_token:
        raise RuntimeError(err)

    video_size = video_path.stat().st_size
    chunk_size, total_chunks = _plan_chunks(video_size)

    init_payload = {
        "source_info": {
            "source": "FILE_UPLOAD",
            "video_size": video_size,
            "chunk_size": chunk_size,
            "total_chunk_count": total_chunks,
        }
    }
    init_resp = _tiktok_json_post(access_token, TIKTOK_INBOX_INIT_URL, init_payload)
    init_err = init_resp.get("error") or {}
    if init_err.get("code") and str(init_err.get("code")) != "ok":
        code = str(init_err.get("code"))
        msg = str(init_err.get("message") or code)
        if "scope" in code.lower() or "scope" in msg.lower():
            raise RuntimeError("Нет права video.upload — нажми /tiktok один раз, чтобы выдать разрешение")
        raise RuntimeError(f"TikTok init ({code}): {msg}")

    data = init_resp.get("data") or {}
    publish_id = str(data.get("publish_id") or "").strip()
    upload_url = str(data.get("upload_url") or "").strip()
    if not (publish_id and upload_url):
        raise RuntimeError(f"TikTok init did not return publish_id/upload_url: {init_resp}")

    print(
        f"[tiktok:publish] Uploading {video_path.name} ({video_size / (1024 * 1024):.1f} MB, {total_chunks} chunk(s)) -> Inbox...",
        flush=True,
    )

    with video_path.open("rb") as fh:
        offset = 0
        for idx in range(total_chunks):
            if idx == total_chunks - 1:
                buf = fh.read()
            else:
                buf = fh.read(chunk_size)
            end = offset + len(buf) - 1
            put_req = urllib.request.Request(
                upload_url,
                data=buf,
                method="PUT",
                headers={
                    "Content-Type": "video/mp4",
                    "Content-Length": str(len(buf)),
                    "Content-Range": f"bytes {offset}-{end}/{video_size}",
                    "User-Agent": "MediaLoopOS/4.3",
                },
            )
            try:
                with urlopen_with_retry(put_req, timeout=180) as resp:
                    if resp.status not in (200, 201, 206):
                        raise RuntimeError(f"Unexpected upload status {resp.status}")
            except urllib.error.HTTPError as exc:
                body = exc.read().decode("utf-8", errors="replace")
                raise RuntimeError(f"TikTok upload chunk {idx + 1}/{total_chunks} HTTP {exc.code}: {body[:240]}") from exc
            offset = end + 1

    # Poll TikTok publish status until SEND_TO_USER_INBOX / PUBLISH_COMPLETE or timeout
    final_status = "PROCESSING_UPLOAD"
    fail_reason = ""
    deadline = time.time() + max(5, poll_timeout_sec)
    while time.time() < deadline:
        time.sleep(3)
        try:
            st_resp = _tiktok_json_post(access_token, TIKTOK_STATUS_URL, {"publish_id": publish_id})
            st_data = st_resp.get("data") or {}
            final_status = str(st_data.get("status") or final_status)
            fail_reason = str(st_data.get("fail_reason") or "")
            if final_status in ("SEND_TO_USER_INBOX", "PUBLISH_COMPLETE", "FAILED"):
                break
        except Exception as exc:
            print(f"[tiktok:publish] Status poll warning: {exc}", flush=True)
            break

    if final_status == "FAILED":
        raise RuntimeError(f"TikTok отклонил черновик: {fail_reason or 'FAILED'}")

    confirmed = final_status in ("SEND_TO_USER_INBOX", "PUBLISH_COMPLETE")
    print(f"[tiktok:publish] Draft status={final_status} confirmed={confirmed} publish_id={publish_id}", flush=True)
    return {
        "ok": confirmed,
        "publish_id": publish_id,
        "status": final_status,
        "size_mb": round(video_size / (1024 * 1024), 2),
    }
