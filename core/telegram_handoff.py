"""Telegram Human Handoff: delivers preview MP4 + Approve/Skip inline controls with retry."""

from __future__ import annotations

import json
from pathlib import Path
import time
import urllib.error
import urllib.request
import uuid
from typing import Any

RETRYABLE_HTTP = {500, 502, 503, 504}


def _encode_multipart(
    fields: dict[str, str],
    file_field: str,
    file_path: Path,
    mime_type: str = "video/mp4",
) -> tuple[bytes, str]:
    boundary = f"----MediaLoopOS{uuid.uuid4().hex}"
    chunks: list[bytes] = []

    for key, val in fields.items():
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(f'Content-Disposition: form-data; name="{key}"\r\n\r\n'.encode("utf-8"))
        chunks.append(f"{val}\r\n".encode("utf-8"))

    chunks.append(f"--{boundary}\r\n".encode("utf-8"))
    chunks.append(
        f'Content-Disposition: form-data; name="{file_field}"; filename="{file_path.name}"\r\n'.encode("utf-8")
    )
    chunks.append(f"Content-Type: {mime_type}\r\n\r\n".encode("utf-8"))
    chunks.append(file_path.read_bytes())
    chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))

    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def _post_with_retry(url: str, data: bytes, content_type: str, timeout: int, label: str) -> dict[str, Any]:
    backoffs = (2, 5, 10)
    last_err: Exception | None = None

    for attempt in range(len(backoffs) + 1):
        req = urllib.request.Request(url, data=data, headers={"Content-Type": content_type})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            err_body = exc.read().decode("utf-8", errors="replace")
            last_err = RuntimeError(f"Telegram {label} HTTP {exc.code}: {err_body[:500]}")
            if exc.code in RETRYABLE_HTTP and attempt < len(backoffs):
                wait_s = backoffs[attempt]
                print(f"[telegram] {label} HTTP {exc.code}, retrying in {wait_s}s...", flush=True)
                time.sleep(wait_s)
                continue
            raise last_err from exc
        except urllib.error.URLError as exc:
            last_err = RuntimeError(f"Telegram {label} network error: {exc}")
            if attempt < len(backoffs):
                wait_s = backoffs[attempt]
                print(f"[telegram] {label} network error, retrying in {wait_s}s...", flush=True)
                time.sleep(wait_s)
                continue
            raise last_err from exc

    raise last_err or RuntimeError(f"Telegram {label} failed")


def send_alert(bot_token: str, chat_id: str, text: str) -> dict[str, Any]:
    url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
    payload = json.dumps({"chat_id": chat_id, "text": text}).encode("utf-8")
    return _post_with_retry(url, payload, "application/json", timeout=30, label="sendMessage")


def send_video_for_approval(
    bot_token: str,
    chat_id: str,
    video_path: Path,
    job_id: str,
    brand_slug: str,
    script: dict[str, Any],
    qa_info: dict[str, Any],
) -> dict[str, Any]:
    hashtags = " ".join(script.get("hashtags", [])[:5])
    sub_mode = qa_info.get("subtitle_method", "auto")
    caption = (
        f"🎬 [{brand_slug}] {script.get('title', 'Untitled')}\n\n"
        f"{script.get('caption', '')}\n\n"
        f"{hashtags}\n\n"
        f"⚙️ Preview • {qa_info['duration']}s • {qa_info['width']}x{qa_info['height']} • subs:{sub_mode} • Job: {job_id}"
    )
    if len(caption) > 1000:
        caption = caption[:997] + "..."

    reply_markup = {
        "inline_keyboard": [
            [
                {"text": "✅ Approve", "callback_data": f"approve:{job_id}"},
                {"text": "❌ Skip", "callback_data": f"skip:{job_id}"},
            ],
            [
                {"text": "🔄 Regenerate", "callback_data": f"regen:{job_id}"},
            ],
        ]
    }

    fields = {
        "chat_id": str(chat_id),
        "caption": caption,
        "supports_streaming": "true",
        "width": str(qa_info["width"]),
        "height": str(qa_info["height"]),
        "duration": str(int(round(qa_info["duration"]))),
        "reply_markup": json.dumps(reply_markup, ensure_ascii=False),
    }

    body, content_type = _encode_multipart(fields, "video", video_path, "video/mp4")
    url = f"https://api.telegram.org/bot{bot_token}/sendVideo"
    return _post_with_retry(url, body, content_type, timeout=120, label="sendVideo")
