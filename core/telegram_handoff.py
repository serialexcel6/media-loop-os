"""Telegram Human Handoff & Publisher (Stage 2.2): Preview, Channel Publish, Uncompressed Master + TikTok SEO Kit."""

from __future__ import annotations

import html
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
        req = urllib.request.Request(
            url,
            data=data,
            headers={"Content-Type": content_type, "User-Agent": "MediaLoopOS/2.2"},
        )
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


def send_alert(
    bot_token: str,
    chat_id: str,
    text: str,
    parse_mode: str | None = None,
    reply_markup: dict[str, Any] | None = None,
) -> dict[str, Any]:
    url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
    body: dict[str, Any] = {"chat_id": str(chat_id), "text": text}
    if parse_mode:
        body["parse_mode"] = parse_mode
    if reply_markup:
        body["reply_markup"] = reply_markup
    payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
    return _post_with_retry(url, payload, "application/json", timeout=30, label="sendMessage")


def send_pitch_for_approval(
    bot_token: str,
    chat_id: str,
    job_id: str,
    brand_slug: str,
    script: dict[str, Any],
) -> dict[str, Any]:
    """Sends a compact pre-render pitch card (about + viewer value + hook) before spending TTS/render."""
    title = str(script.get("title") or "Untitled").strip()
    summary = str(script.get("pitch_summary") or script.get("telegram_caption") or "").strip()
    value = str(script.get("viewer_value") or "Практический инсайт и чёткий вывод для зрителя.").strip()
    hook = str(script.get("hook") or "").strip()

    msg = (
        f"🎯 <b>{html.escape(title)}</b>\n\n"
        f"📌 <b>О чём видео:</b> {html.escape(summary)}\n\n"
        f"💡 <b>Ценность:</b> {html.escape(value)}\n\n"
        f"🎣 <b>Хук:</b> <i>{html.escape(hook)}</i>\n\n"
        f"<code>[{html.escape(brand_slug)} • Job: {html.escape(job_id)}]</code>"
    )
    reply_markup = {
        "inline_keyboard": [
            [
                {"text": "✅ Запустить рендер", "callback_data": f"render_job:{job_id}"},
                {"text": "❌ Отмена", "callback_data": f"skip:{job_id}"},
            ],
            [
                {"text": "🔄 Другой угол", "callback_data": f"repitch:{job_id}"},
            ],
        ]
    }
    return send_alert(bot_token, chat_id, msg, parse_mode="HTML", reply_markup=reply_markup)


def send_video_for_approval(
    bot_token: str,
    chat_id: str,
    video_path: Path,
    job_id: str,
    brand_slug: str,
    script: dict[str, Any],
    qa_info: dict[str, Any],
) -> dict[str, Any]:
    tg_caption = (script.get("telegram_caption") or script.get("caption") or "").strip()
    sub_mode = qa_info.get("subtitle_method", "auto")
    drive_tag = " • Drive:OK" if qa_info.get("drive_file_id") else ""
    music_tag = f" • 🎵 {qa_info['music_track']}" if qa_info.get("music_track") else ""
    caption = (
        f"🎬 [{brand_slug}] {script.get('title', 'Untitled')}\n\n"
        f"{tg_caption}\n\n"
        f"⚙️ Preview • {qa_info['duration']}s • subs:{sub_mode}{music_tag}{drive_tag} • Job: {job_id}"
    )
    if len(caption) > 1000:
        caption = caption[:997] + "..."

    reply_markup = {
        "inline_keyboard": [
            [
                {"text": "✅ Approve & Publish", "callback_data": f"approve:{job_id}"},
                {"text": "🎵 Другая музыка", "callback_data": f"remix_music:{job_id}"},
            ],
            [
                {"text": "🔄 Перегенерировать", "callback_data": f"regen:{job_id}"},
                {"text": "❌ Skip", "callback_data": f"skip:{job_id}"},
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


def publish_video_to_channel(
    bot_token: str,
    channel_id: str,
    video_path: Path,
    telegram_caption: str,
) -> dict[str, Any]:
    fields = {
        "chat_id": str(channel_id),
        "caption": telegram_caption.strip()[:1000],
        "supports_streaming": "true",
        "width": "1080",
        "height": "1920",
    }
    body, content_type = _encode_multipart(fields, "video", video_path, "video/mp4")
    url = f"https://api.telegram.org/bot{bot_token}/sendVideo"
    return _post_with_retry(url, body, content_type, timeout=120, label="channel sendVideo")


def send_tiktok_publish_kit(
    bot_token: str,
    chat_id: str,
    script: dict[str, Any],
    job_id: str,
    drive_url: str = "",
) -> None:
    """Sends TikTok Publish Kit with clickable Google Drive link, 1-tap copy SEO + 5 hashtags, and music."""
    seo_text = (script.get("tiktok_seo_caption") or script.get("caption") or "").strip()
    hashtags = " ".join(script.get("tiktok_hashtags") or script.get("hashtags") or [])
    copy_block = f"{seo_text}\n\n{hashtags}".strip()

    music = script.get("tiktok_music") or {}
    track = music.get("track") or "Спокойный инструментальный фон (под настроение ролика)"
    mood = music.get("mood") or "спокойный, интеллектуальный"
    vol = music.get("volume_pct") or "5-8%"

    drive_block = (
        f"<b>1. 📁 Видео-оригинал (скачать для TikTok):</b>\n"
        f"<a href=\"{html.escape(drive_url)}\">Открыть на Google Drive</a>\n\n"
        if drive_url
        else ""
    )
    step_desc = "2" if drive_url else "1"
    step_music = "3" if drive_url else "2"

    msg = (
        f"📱 <b>TikTok Publish Kit</b> (Job: <code>{html.escape(job_id)}</code>)\n\n"
        f"{drive_block}"
        f"<b>{step_desc}. Описание + 5 хэштегов</b> <i>(нажми на блок, чтобы скопировать)</i>:\n"
        f"<pre>{html.escape(copy_block)}</pre>\n\n"
        f"<b>{step_music}. 🎵 Музыка для TikTok:</b>\n"
        f"• Трек: <code>{html.escape(str(track))}</code>\n"
        f"• Настроение: {html.escape(str(mood))}\n"
        f"• Громкость под голос: {html.escape(str(vol))}"
    )
    send_alert(bot_token, chat_id, msg, parse_mode="HTML")
