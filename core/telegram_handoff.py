"""Telegram Human Handoff & Publisher (Stage 2.4): Pitch + T1/T2/T3/T5 Selector, Video/Album Preview, Channel & TikTok Kit."""

from __future__ import annotations

import html
import json
from pathlib import Path
import time
import urllib.error
import urllib.request
from core.http_retry import urlopen_with_retry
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


def _encode_multipart_multi(
    fields: dict[str, str],
    files: list[tuple[str, Path, str]],
) -> tuple[bytes, str]:
    boundary = f"----MediaLoopOS{uuid.uuid4().hex}"
    chunks: list[bytes] = []

    for key, val in fields.items():
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(f'Content-Disposition: form-data; name="{key}"\r\n\r\n'.encode("utf-8"))
        chunks.append(f"{val}\r\n".encode("utf-8"))

    for field_name, file_path, mime_type in files:
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(
            f'Content-Disposition: form-data; name="{field_name}"; filename="{file_path.name}"\r\n'.encode("utf-8")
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
            headers={"Content-Type": content_type, "User-Agent": "MediaLoopOS/2.4"},
        )
        try:
            with urlopen_with_retry(req, timeout=timeout) as resp:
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
    disable_web_page_preview: bool = False,
) -> dict[str, Any]:
    url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
    body: dict[str, Any] = {"chat_id": str(chat_id), "text": text}
    if parse_mode:
        body["parse_mode"] = parse_mode
    if reply_markup:
        body["reply_markup"] = reply_markup
    if disable_web_page_preview:
        body["disable_web_page_preview"] = True
    payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
    return _post_with_retry(url, payload, "application/json", timeout=30, label="sendMessage")


def send_pitch_for_approval(
    bot_token: str,
    chat_id: str,
    job_id: str,
    brand_slug: str,
    script: dict[str, Any],
) -> dict[str, Any]:
    """Sends a research-backed pitch card with T1 / T2 / T3 / T5 tier selector buttons."""
    title = str(script.get("title") or "Untitled").strip()
    summary = str(script.get("pitch_summary") or script.get("telegram_caption") or "").strip()
    value = str(script.get("viewer_value") or "").strip()
    research = str(script.get("research_basis") or "").strip()
    hook = str(script.get("hook") or "").strip()
    points = [str(p).strip() for p in (script.get("key_points") or []) if str(p).strip()][:5]

    parts = [f"🎯 <b>{html.escape(title)}</b>"]
    if summary:
        parts.append(f"📌 <b>О чём:</b> {html.escape(summary)}")
    if value:
        parts.append(f"💡 <b>Ценность:</b> {html.escape(value)}")
    if research:
        parts.append(f"🔬 <b>Опора:</b> {html.escape(research)}")
    if points:
        pts_lines = "\n".join(f"• {html.escape(p)}" for p in points)
        parts.append(f"📋 <b>Тезисы:</b>\n{pts_lines}")
    if hook:
        parts.append(f"🎣 <b>Хук:</b> <i>{html.escape(hook)}</i>")
    parts.append(f"<code>[{html.escape(brand_slug)} • Job: {html.escape(job_id)}]</code>\nВыбери формат производства:")

    reply_markup = {
        "inline_keyboard": [
            [
                {"text": "🖼 T1 Карточка", "callback_data": f"tier_t1:{job_id}"},
                {"text": "🌑 T1.1 + Фото", "callback_data": f"tier_t1_1:{job_id}"},
            ],
            [
                {"text": "🎠 T2 Карусель", "callback_data": f"tier_t2:{job_id}"},
                {"text": "🌌 T2.1 + Фото", "callback_data": f"tier_t2_1:{job_id}"},
            ],
            [
                {"text": "🎬 T3 Мини-фильм", "callback_data": f"tier_t3:{job_id}"},
                {"text": "🎭 T4 Диалог", "callback_data": f"tier_t4:{job_id}"},
            ],
            [
                {"text": "🔥 T5 Флагман", "callback_data": f"tier_t5:{job_id}"},
                {"text": "🔄 Угол", "callback_data": f"repitch:{job_id}"},
                {"text": "❌", "callback_data": f"skip:{job_id}"},
            ],
        ]
    }
    return send_alert(bot_token, chat_id, "\n\n".join(parts), parse_mode="HTML", reply_markup=reply_markup)



def _has_actionable_ai_fix(rev: dict[str, Any]) -> bool:
    plan = rev.get("fix_plan") if isinstance(rev, dict) else None
    if not isinstance(plan, dict):
        return False
    if plan.get("slide_fixes") or plan.get("scene_fixes") or plan.get("beat_fixes"):
        return True
    if str(plan.get("title_fix") or "").strip():
        return True
    if str(plan.get("voice_style") or "").strip():
        return True
    t1_fx = plan.get("t1_fixes")
    if isinstance(t1_fx, dict):
        if str(t1_fx.get("title") or "").strip() or str(t1_fx.get("t1_closing") or "").strip():
            return True
        if any(str(x).strip() for x in (t1_fx.get("key_points") or [])):
            return True
    if plan.get("remix_music"):
        return True
    try:
        if int(plan.get("music_volume_delta") or 0) != 0:
            return True
    except Exception:
        pass
    return False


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
    tier = str(qa_info.get("tier") or "t3").upper()
    sub_mode = qa_info.get("subtitle_method", "auto")
    drive_tag = " • Drive:OK" if qa_info.get("drive_file_id") else ""
    vol_pct = int(qa_info.get("music_volume_pct") or 10)
    music_tag = f" • 🎵 {qa_info['music_track']} ({vol_pct}%)" if qa_info.get("music_track") else ""
    scenes_n = int(qa_info.get("scene_count") or 0)
    scene_tag = f" • 🎨 {scenes_n} сц." if scenes_n > 0 else ""
    voice_tag = f" • 🎙 {qa_info['voice_label']}" if qa_info.get("voice_label") else ""
    repair_note = str(qa_info.get("repair_applied_summary") or "").strip()
    repair_line = f"\n🔧 Правки: {repair_note}" if repair_note else ""
    tier_pretty = tier.replace("_", ".")
    cap_block = f"\n<blockquote expandable>{html.escape(tg_caption[:460])}</blockquote>" if tg_caption else ""
    caption = (
        f"🎬 <b>[{html.escape(tier_pretty)}] {html.escape(str(script.get('title', 'Untitled')))}</b>"
        f"{cap_block}"
        f"\n⚙️ {qa_info['duration']}s • {html.escape(str(sub_mode))}{html.escape(voice_tag)}{html.escape(scene_tag)}{html.escape(music_tag)}{html.escape(drive_tag)}{html.escape(repair_line)}"
        f"\n<code>{html.escape(brand_slug)} • {html.escape(job_id)}</code>"
    )
    if len(caption) > 1000:
        caption = caption[:960] + "</blockquote>"

    reply_markup = {
        "inline_keyboard": [
            [
                {"text": "✅ Опубликовать", "callback_data": f"approve:{job_id}"},
                {"text": "📅 В календарь", "callback_data": f"vault_sched_menu:{job_id}"},
            ],
            [
                {"text": "🏛 Разбор ИИ", "callback_data": f"ai_review:{job_id}"},
                {"text": "📦 В хранилище", "callback_data": f"vault:{job_id}"},
            ],
            [
                {"text": "🎛 Правки / Звук", "callback_data": f"edit_menu:{job_id}"},
                {"text": "❌ Пропустить", "callback_data": f"skip:{job_id}"},
            ],
        ]
    }

    fields = {
        "chat_id": str(chat_id),
        "caption": caption,
        "parse_mode": "HTML",
        "supports_streaming": "true",
        "width": str(qa_info["width"]),
        "height": str(qa_info["height"]),
        "duration": str(int(round(qa_info["duration"]))),
        "reply_markup": json.dumps(reply_markup, ensure_ascii=False),
    }

    body, content_type = _encode_multipart(fields, "video", video_path, "video/mp4")
    url = f"https://api.telegram.org/bot{bot_token}/sendVideo"
    return _post_with_retry(url, body, content_type, timeout=120, label="sendVideo")


def send_photo_for_approval(
    bot_token: str,
    chat_id: str,
    photo_path: Path,
    job_id: str,
    brand_slug: str,
    script: dict[str, Any],
    qa_info: dict[str, Any],
) -> dict[str, Any]:
    """Sends a static T1 / T1.1 PNG preview with compact 6-button controls (no video, no music)."""
    tg_caption = (script.get("telegram_caption") or script.get("caption") or "").strip()
    tier_raw = str(qa_info.get("tier") or "t1").lower()
    tier_lbl = "T1.1 + Фото" if tier_raw == "t1_1" else "T1 Карточка"
    url_9x16 = str(qa_info.get("drive_url_9x16") or "")
    url_4x5 = str(qa_info.get("drive_url_4x5") or "")
    links: list[str] = []
    if url_9x16:
        links.append(f'<a href="{html.escape(url_9x16)}">9:16</a>')
    if url_4x5:
        links.append(f'<a href="{html.escape(url_4x5)}">4:5</a>')
    drive_line = f"\n📁 Оригиналы PNG: {' · '.join(links)}" if links else ""
    repair_note = str(qa_info.get("repair_applied_summary") or "").strip()
    repair_line = f"\n🔧 Правки: {html.escape(repair_note)}" if repair_note else ""
    cap_block = f"\n<blockquote expandable>{html.escape(tg_caption[:460])}</blockquote>" if tg_caption else ""
    caption = (
        f"🖼 <b>[{html.escape(tier_lbl)}] {html.escape(str(script.get('title', 'Untitled')))}</b>"
        f"{cap_block}{drive_line}{repair_line}\n"
        f"<code>PNG 9:16 + 4:5 • {html.escape(job_id)}</code>"
    )
    if len(caption) > 1000:
        caption = caption[:960] + "</blockquote>"
    reply_markup = {
        "inline_keyboard": [
            [
                {"text": "✅ Опубликовать", "callback_data": f"approve:{job_id}"},
                {"text": "📅 В календарь", "callback_data": f"vault_sched_menu:{job_id}"},
            ],
            [
                {"text": "🏛 Разбор ИИ", "callback_data": f"ai_review:{job_id}"},
                {"text": "📦 В хранилище", "callback_data": f"vault:{job_id}"},
            ],
            [
                {"text": "🎛 Правки", "callback_data": f"edit_menu:{job_id}"},
                {"text": "❌ Пропустить", "callback_data": f"skip:{job_id}"},
            ],
        ]
    }
    fields = {
        "chat_id": str(chat_id),
        "caption": caption,
        "parse_mode": "HTML",
        "reply_markup": json.dumps(reply_markup, ensure_ascii=False),
    }
    body, content_type = _encode_multipart(fields, "photo", photo_path, "image/png")
    url = f"https://api.telegram.org/bot{bot_token}/sendPhoto"
    return _post_with_retry(url, body, content_type, timeout=90, label="sendPhoto")


def publish_photo_to_channel(
    bot_token: str,
    channel_id: str,
    photo_path: Path,
    telegram_caption: str,
) -> dict[str, Any]:
    fields = {
        "chat_id": str(channel_id),
        "caption": telegram_caption.strip()[:1000],
    }
    mime = "image/jpeg" if photo_path.suffix.lower() in (".jpg", ".jpeg") else "image/png"
    body, content_type = _encode_multipart(fields, "photo", photo_path, mime)
    url = f"https://api.telegram.org/bot{bot_token}/sendPhoto"
    return _post_with_retry(url, body, content_type, timeout=90, label="channel sendPhoto")


def send_media_group(
    bot_token: str,
    chat_id: str,
    photo_paths: list[Path],
    caption: str = "",
) -> dict[str, Any]:
    """Sends 2-10 PNG/JPG slides as a native Telegram photo album (sendMediaGroup)."""
    slides = [p for p in photo_paths if p.is_file()][:10]
    if not slides:
        raise ValueError("No valid photo slides to send")

    media_items: list[dict[str, Any]] = []
    files: list[tuple[str, Path, str]] = []
    for idx, p in enumerate(slides):
        attach_key = f"slide_{idx:02d}"
        item: dict[str, Any] = {"type": "photo", "media": f"attach://{attach_key}"}
        if idx == 0 and caption:
            item["caption"] = caption.strip()[:1000]
        media_items.append(item)
        mime = "image/jpeg" if p.suffix.lower() in (".jpg", ".jpeg") else "image/png"
        files.append((attach_key, p, mime))

    fields = {
        "chat_id": str(chat_id),
        "media": json.dumps(media_items, ensure_ascii=False),
    }
    body, content_type = _encode_multipart_multi(fields, files)
    url = f"https://api.telegram.org/bot{bot_token}/sendMediaGroup"
    return _post_with_retry(url, body, content_type, timeout=120, label="sendMediaGroup")


def send_carousel_for_approval(
    bot_token: str,
    chat_id: str,
    slide_paths: list[Path],
    job_id: str,
    brand_slug: str,
    script: dict[str, Any],
    qa_info: dict[str, Any],
) -> dict[str, Any]:
    """Sends T2 / T2.1 carousel album preview + compact 6-button control card."""
    tg_caption = (script.get("telegram_caption") or script.get("caption") or "").strip()
    send_media_group(bot_token, chat_id, slide_paths, caption="")

    tier_raw = str(qa_info.get("tier") or "t2").lower()
    tier_lbl = "T2.1 + Фото" if tier_raw == "t2_1" else "T2 Карусель"
    url_9x16 = str(qa_info.get("drive_url_9x16") or "")
    url_4x5 = str(qa_info.get("drive_url_4x5") or qa_info.get("carousel_drive_url") or "")
    links: list[str] = []
    if url_9x16:
        links.append(f'<a href="{html.escape(url_9x16)}">9:16 (TikTok)</a>')
    if url_4x5:
        links.append(f'<a href="{html.escape(url_4x5)}">4:5 (IG/YT)</a>')
    drive_line = f"\n📁 Папки на Drive: {' · '.join(links)}" if links else ""
    repair_note = str(qa_info.get("repair_applied_summary") or "").strip()
    repair_line = f"\n🔧 <b>Правки:</b> {html.escape(repair_note)}" if repair_note else ""
    cap_block = f"\n<blockquote expandable>{html.escape(tg_caption[:520])}</blockquote>" if tg_caption else ""
    msg = (
        f"🎠 <b>[{tier_lbl}] {html.escape(str(script.get('title') or ''))}</b> ({len(slide_paths)} сл.)"
        f"{cap_block}{drive_line}{repair_line}\n"
        f"<i>Авто: TG + Threads (4:5). Вручную: TT 9:16 · IG 4:5 · X обложка · YT Допис 1×/2 нед.</i>\n"
        f"<code>{html.escape(brand_slug)} • {html.escape(job_id)}</code>"
    )
    reply_markup = {
        "inline_keyboard": [
            [
                {"text": "✅ Опубликовать", "callback_data": f"approve:{job_id}"},
                {"text": "📅 В календарь", "callback_data": f"vault_sched_menu:{job_id}"},
            ],
            [
                {"text": "🏛 Разбор ИИ", "callback_data": f"ai_review:{job_id}"},
                {"text": "📦 В хранилище", "callback_data": f"vault:{job_id}"},
            ],
            [
                {"text": "🎛 Правки", "callback_data": f"edit_menu:{job_id}"},
                {"text": "❌ Пропустить", "callback_data": f"skip:{job_id}"},
            ],
        ]
    }
    return send_alert(
        bot_token,
        chat_id,
        msg,
        parse_mode="HTML",
        reply_markup=reply_markup,
        disable_web_page_preview=True,
    )




def send_preview_review_report(
    bot_token: str,
    chat_id: str,
    job_id: str,
    brand_slug: str,
    tier: str,
    title: str,
    review: dict[str, Any],
) -> dict[str, Any]:
    """Sends an on-demand Russian AI Council review message with a 1-tap AI Auto-Fix button."""
    score = review.get("score", "—")
    is_carousel = tier.lower() in ("t2", "t2_1", "t1", "t1_1")
    if is_carousel:
        n_rev = int(review.get("slides_reviewed") or 0)
        scope_tag = f"все {n_rev} слайдов" if n_rev else "слайды"
    else:
        scope_tag = "весь ролик + звук" if review.get("full_media_reviewed") else "кадры"

    d_sc = f" ({review['dima_score']}/10)" if review.get("dima_score") is not None else ""
    v_sc = f" ({review['vitya_score']}/10)" if review.get("vitya_score") is not None else ""
    i_sc = f" ({review['izyum_score']}/10)" if review.get("izyum_score") is not None else ""
    indep_tag = "Независимый разбор" if review.get("independent_agents") else "Разбор агентов"
    lines = [
        f"🏛 <b>{indep_tag} ({html.escape(scope_tag)}) — Итог: {html.escape(str(score))}/10</b>",
        f"📌 <b>{html.escape(str(title or job_id))}</b>",
        f"<code>[{html.escape(brand_slug)} • {html.escape(tier.upper())} • Job: {html.escape(job_id)}]</code>",
        "",
    ]
    if review.get("dima"):
        lines.append(f"🎬 <b>Дима{html.escape(d_sc)}:</b> {html.escape(str(review['dima']))}")
    if review.get("vitya"):
        lines.append(f"👁️ <b>Витя{html.escape(v_sc)}:</b> {html.escape(str(review['vitya']))}")
    if review.get("izyum"):
        lines.append(f"✂️ <b>Изюм{html.escape(i_sc)}:</b> {html.escape(str(review['izyum']))}")
    if review.get("fix_summary") and _has_actionable_ai_fix(review):
        lines.append("")
        lines.append(f"🛠 <b>План точечных правок:</b> {html.escape(str(review['fix_summary']))}")

    plan = review.get("fix_plan") if isinstance(review.get("fix_plan"), dict) else {}
    scene_fixes = list(plan.get("scene_fixes") or [])
    beat_fixes = list(plan.get("beat_fixes") or [])
    slide_fixes = list(plan.get("slide_fixes") or [])
    title_fix = str(plan.get("title_fix") or "").strip()
    voice_style_fix = str(plan.get("voice_style") or "").strip()
    t1_fx = plan.get("t1_fixes") if isinstance(plan.get("t1_fixes"), dict) else {}
    if scene_fixes:
        nums = ", ".join(f"#{int(fx.get('scene_idx', 0))}" for fx in scene_fixes if isinstance(fx, dict) and fx.get("scene_idx"))
        if nums:
            lines.append(f"🎨 <b>Сцены под замену:</b> {nums}")
    if beat_fixes:
        nums = ", ".join(f"#{int(fx.get('scene_idx', 0))}" for fx in beat_fixes if isinstance(fx, dict) and fx.get("scene_idx"))
        if nums:
            lines.append(f"✍️ <b>Правка текста (биты):</b> {nums}")
    if title_fix:
        lines.append(f"🏷 <b>Заголовок:</b> {html.escape(title_fix)}")
    if voice_style_fix:
        lines.append("🎙 <b>Подача голоса:</b> переозвучить с новым ритмом/интонацией")
    if t1_fx:
        t1_parts = []
        if str(t1_fx.get("title") or "").strip():
            t1_parts.append("заголовок")
        if any(str(x).strip() for x in (t1_fx.get("key_points") or [])):
            t1_parts.append("3 пункта")
        if str(t1_fx.get("t1_closing") or "").strip():
            t1_parts.append("финал")
        if t1_parts:
            lines.append(f"📝 <b>Карточка T1:</b> {', '.join(t1_parts)}")
    if slide_fixes:
        nums = ", ".join(f"#{int(fx.get('slide_no', 0))}" for fx in slide_fixes if isinstance(fx, dict) and fx.get("slide_no"))
        if nums:
            lines.append(f"🎠 <b>Слайды под правку:</b> {nums}")
    if plan.get("remix_music"):
        lines.append("🎵 <b>Музыка:</b> заменить фоновый трек")
    elif int(plan.get("music_volume_delta") or 0) != 0:
        d_vol = int(plan.get("music_volume_delta") or 0)
        lines.append(f"🎵 <b>Громкость музыки:</b> {d_vol:+d}%")

    kb_rows: list[list[dict[str, str]]] = []
    if _has_actionable_ai_fix(review):
        kb_rows.append([{"text": "🔧 Исправить по замечаниям ИИ", "callback_data": f"ai_fix:{job_id}"}])
    kb_rows.append([
        {"text": "✅ Опубликовать", "callback_data": f"approve:{job_id}"},
        {"text": "📅 В календарь", "callback_data": f"vault_sched_menu:{job_id}"},
    ])
    kb_rows.append([
        {"text": "📦 В хранилище", "callback_data": f"vault:{job_id}"},
        {"text": "❌ Пропустить", "callback_data": f"skip:{job_id}"},
    ])
    return send_alert(
        bot_token,
        chat_id,
        "\n".join(lines),
        parse_mode="HTML",
        reply_markup={"inline_keyboard": kb_rows},
        disable_web_page_preview=True,
    )


def format_t4_director_sheet_text(script: dict[str, Any], job_id: str) -> str:
    """Formats the T4 Two-Voice Dialogue Shot/Reverse-Shot OTS & Reaction Sheet for Google Flow."""
    title = str(script.get("title") or "T4 Dialogue").strip()
    dcast = script.get("dialogue_cast") if isinstance(script.get("dialogue_cast"), dict) else {}
    sp_a = dcast.get("speaker_a") if isinstance(dcast.get("speaker_a"), dict) else {}
    sp_b = dcast.get("speaker_b") if isinstance(dcast.get("speaker_b"), dict) else {}
    vb = script.get("visual_bible") or {}
    anchor = str(script.get("anchor_reference_prompt") or "").strip()
    lines = [
        f"T4 DOMESTIC DIALOGUE — OTS & REACTION SHOT LIST (Job: {job_id})",
        f"TITLE: {title}",
        "",
        "=== TWO-VOICE DIALOGUE CAST ===",
        f"Speaker A: {sp_a.get('character_name', 'Actor A')} [{sp_a.get('voice_name', 'Algenib')}] — {sp_a.get('role', '')}",
        f"Speaker B: {sp_b.get('character_name', 'Actor B')} [{sp_b.get('voice_name', 'Kore')}] — {sp_b.get('role', '')}",
        "",
        "=== VISUAL BIBLE ===",
        f"Location: {vb.get('world', 'N/A')}",
        f"Wardrobe: {vb.get('wardrobe_plan', 'N/A')}",
        f"Lens/Light: {vb.get('lighting_and_lens', 'N/A')}",
        "",
    ]
    if anchor:
        lines.extend(["=== SHOT 00 — EMPTY ROOM ANCHOR (DO NOT UPLOAD TO DRIVE) ===", anchor, ""])
    lines.append("=== SHOT/REVERSE-SHOT DIALOGUE LIST ===")
    for idx, b in enumerate(script.get("beats") or [], start=1):
        spk = str(b.get("speaker") or "A").upper()
        cname = str(b.get("character_name") or f"Speaker {spk}")
        tool = str(b.get("flow_tool") or "NANO_BANANA").upper()
        shot = str(b.get("shot_type") or "OTS").strip()
        cam = str(b.get("camera_move") or "Slow dolly push-in").strip()
        sr = str(b.get("scene_ref") or "").strip()
        refs = ([f"SHOT_{sr}"] if sr else []) + [str(x).strip() for x in (b.get("cast_refs") or []) if str(x).strip()]
        ref_tag = ("REFS:" + "+".join(refs)) if refs else "NO_REF"
        lines.extend([
            f"--- SHOT {idx:02d} [{spk}: {cname} | {tool} | {shot} | {cam} | {ref_tag}] ---",
            f"Line: «{str(b.get('narration') or '').strip()}»",
            f"FRAME PROMPT (Nano Banana): {str(b.get('frame_prompt') or b.get('visual_prompt') or '').strip()}",
        ])
        if str(b.get("motion_prompt") or "").strip():
            lines.append(f"MOTION PROMPT (Veo 3.1): {str(b['motion_prompt']).strip()}")
        lines.append("")
    return "\n".join(lines)


def send_t4_dialogue_kit(
    bot_token: str,
    chat_id: str,
    job_id: str,
    brand_slug: str,
    script: dict[str, Any],
    flow_folder_url: str,
) -> dict[str, Any]:
    """Sends T4 Two-Voice Domestic Dialogue Google Flow Kit (OTS/Reaction Shot List + Assemble/Auto buttons)."""
    title = str(script.get("title") or "T4 Диалог").strip()
    dcast = script.get("dialogue_cast") if isinstance(script.get("dialogue_cast"), dict) else {}
    sp_a = dcast.get("speaker_a") if isinstance(dcast.get("speaker_a"), dict) else {}
    sp_b = dcast.get("speaker_b") if isinstance(dcast.get("speaker_b"), dict) else {}
    vb = script.get("visual_bible") or {}
    anchor = str(script.get("anchor_reference_prompt") or "").strip()
    beats = list(script.get("beats") or [])
    veo_cnt = sum(1 for b in beats if str(b.get("flow_tool") or "").upper() == "VEO_3_1")
    img_cnt = max(0, len(beats) - veo_cnt)
    total_words = sum(len(str(b.get("narration") or "").split()) for b in beats)
    est_s = max(28, round(total_words / 2.35) + len(beats) // 3)

    cast_lines = [
        f"• <b>Актёр A:</b> {html.escape(str(sp_a.get('character_name', 'A')))} (<code>{html.escape(str(sp_a.get('voice_name', 'Algenib')))}</code>)",
        f"• <b>Актёр B:</b> {html.escape(str(sp_b.get('character_name', 'B')))} (<code>{html.escape(str(sp_b.get('voice_name', 'Kore')))}</code>)",
    ]
    if vb.get("world"):
        cast_lines.append(f"• <b>Локация:</b> {html.escape(str(vb.get('world')))}")
    if vb.get("wardrobe_plan"):
        cast_lines.append(f"• <b>Гардероб:</b> {html.escape(str(vb.get('wardrobe_plan')))}")

    cheat_lines: list[str] = []
    for idx, b in enumerate(beats, start=1):
        is_veo = str(b.get("flow_tool") or "").upper() == "VEO_3_1"
        spk = str(b.get("speaker") or "A").upper()
        shot = str(b.get("shot_type") or "OTS").strip()
        cheat_lines.append(f"<code>{idx:02d}</code> {'🎬 Veo' if is_veo else '🖼 Фото'} [{html.escape(spk)}] • {html.escape(shot)}")

    header = (
        f"🎭 <b>T4 Двухголосый диалог (~{est_s}с • {len(beats)} сцен)</b>\n"
        f"<b>{html.escape(title)}</b>\n\n"
        + "\n".join(cast_lines) + "\n\n"
        + "📋 <b>Шпаргалка OTS / Реакций:</b>\n" + "\n".join(cheat_lines) + "\n\n"
        + f"📊 План Flow: <b>{veo_cnt} оживлений Veo</b> + <b>{img_cnt} фото Nano Banana</b>.\n"
        + "Закинь кадры <code>01 → " + f"{len(beats):02d}</code> в папку Drive и нажми <b>⚡ Собрать T4 из Drive</b> (или нажми авто-рендер FLUX для быстрого теста)."
    )

    prompt_blocks: list[str] = []
    if anchor:
        prompt_blocks.append(f"🎯 <b>Кадр 00 — Пустая локация (реф, на Drive НЕ грузить)</b>\n<pre>{html.escape(anchor)}</pre>")
    for idx, b in enumerate(beats, start=1):
        spk = str(b.get("speaker") or "A").upper()
        cname = str(b.get("character_name") or spk)
        is_veo = str(b.get("flow_tool") or "").upper() == "VEO_3_1"
        fp = str(b.get("frame_prompt") or b.get("visual_prompt") or "").strip()
        mp = str(b.get("motion_prompt") or "").strip()
        narr = str(b.get("narration") or "").strip()
        sr = str(b.get("scene_ref") or "").strip()
        refs = ([f"Кадр {sr}"] if sr else []) + [str(x).strip() for x in (b.get("cast_refs") or []) if str(x).strip()]
        ref_str = ("📎 " + " + ".join(refs)) if refs else "🚫 БЕЗ рефа"
        blk_parts = [
            f"<b>Кадр {idx:02d} [{html.escape(spk)}: {html.escape(cname)}]</b> [{'🎬 Veo' if is_veo else '🖼 Фото'}] • {html.escape(ref_str)}",
            f"<i>{html.escape(str(b.get('shot_type', 'OTS')))} • {html.escape(str(b.get('camera_move', '')))}</i>",
            f"🎙 «{html.escape(narr)}»",
            f"🖼 <b>Кадр (Nano Banana):</b>\n<pre>{html.escape(fp)}</pre>",
        ]
        if mp and is_veo:
            blk_parts.append(f"🎬 <b>Движение (Veo 3.1):</b>\n<pre>{html.escape(mp)}</pre>")
        prompt_blocks.append("\n".join(blk_parts))

    footer = (
        f"📁 <a href=\"{html.escape(flow_folder_url)}\">Открыть flow-inbox/{html.escape(job_id)} на Google Drive</a>\n"
        f"<code>[{html.escape(brand_slug)} • Job: {html.escape(job_id)}]</code>"
    )
    reply_markup = {
        "inline_keyboard": [
            [{"text": "⚡ Собрать T4 из Drive", "callback_data": f"t4_assemble:{job_id}"}],
            [{"text": "🎬 Авто-рендер T4 (FLUX)", "callback_data": f"t4_auto_render:{job_id}"}],
            [{"text": "❌ Отмена", "callback_data": f"skip:{job_id}"}],
        ]
    }
    chunks: list[str] = []
    cur = header
    for blk in prompt_blocks:
        cand = f"{cur}\n\n{blk}"
        if len(cand) > 3500 and cur:
            chunks.append(cur)
            cur = blk
        else:
            cur = cand
    if cur:
        if len(cur) + len(footer) + 2 > 3900:
            chunks.append(cur)
            chunks.append(footer)
        else:
            chunks.append(f"{cur}\n\n{footer}")
    last_resp: dict[str, Any] = {}
    for idx, text_part in enumerate(chunks):
        last_resp = send_alert(
            bot_token,
            chat_id,
            text_part,
            parse_mode="HTML",
            reply_markup=reply_markup if idx == len(chunks) - 1 else None,
            disable_web_page_preview=True,
        )
    return last_resp


def format_t5_director_sheet_text(script: dict[str, Any], job_id: str) -> str:
    """Formats a complete Production Shot List & Cut Sheet saved into flow-inbox/<job_id>/DIRECTOR_SHOT_LIST.txt."""
    title = str(script.get("title") or "T5 Cinema Studio").strip()
    metaphor = str(script.get("core_visual_metaphor") or "").strip()
    anchor = str(script.get("anchor_reference_prompt") or "").strip()
    vb = script.get("visual_bible") or {}
    lines = [
        f"T5 CINEMA PRODUCTION — DIRECTOR SHOT LIST & CUT SHEET (Job: {job_id})",
        f"TITLE: {title}",
        "",
        "=== LOOKBOOK / VISUAL BIBLE ===",
        f"Core Metaphor: {metaphor or 'N/A'}",
        f"World: {vb.get('world', 'N/A')}",
        f"Anchor/Hero: {vb.get('protagonist_or_motif', 'N/A')}",
        f"Wardrobe: {vb.get('wardrobe_plan', 'N/A')}",
        f"Palette: {vb.get('color_palette', 'N/A')}",
        f"Lens/Light: {vb.get('lighting_and_lens', 'N/A')}",
        "",
    ]
    if anchor:
        lines.extend([
            "=== SHOT 00 — MASTER STYLE/CHARACTER ANCHOR (GENERATE FIRST IN NANO BANANA) ===",
            anchor,
            "",
        ])
    lines.extend([
        "=== GOOGLE FLOW WORKFLOW (9:16) ===",
        "1. Generate Shot 00 first in Nano Banana (DO NOT upload Shot 00 to Drive!). Attach it ONLY to shots marked REF:00.",
        "2. For VEO_3_1 hero shots: generate Start Frame (Nano Banana) -> animate via Frames to Video (Veo 3.1).",
        "3. For NANO_BANANA shots: save PNG (FFmpeg animates with camera-matched motion + 35mm grain) OR animate in Flow using MOTION PROMPT.",
        "4. Upload to this Drive folder in order (no renaming needed!) and tap Assemble T5.",
        "",
        "=== SHOT LIST & CUT SHEET ===",
    ])
    for idx, b in enumerate(script.get("beats") or [], start=1):
        tool = str(b.get("flow_tool") or "NANO_BANANA").upper()
        act = str(b.get("act") or "").strip()
        shot = str(b.get("shot_type") or "").strip()
        lens = str(b.get("lens") or "").strip()
        cam = str(b.get("camera_move") or "").strip()
        cut = str(b.get("cut_type") or "hard_cut").strip()
        sub = str(b.get("subtitle_layout") or "lower_safe").strip()
        action = str(b.get("physical_action") or "").strip()
        narr = str(b.get("narration") or "").strip()
        est_s = max(3, min(9, round(len(narr.split()) / 2.35)))
        fp = str(b.get("frame_prompt") or b.get("visual_prompt") or "").strip()
        mp = str(b.get("motion_prompt") or "").strip()
        cast_refs = [str(x).strip() for x in (b.get("cast_refs") or []) if str(x).strip()]
        sr = str(b.get("scene_ref") or "").strip()
        if not sr and b.get("use_anchor_ref"):
            sr = "00"
        ref_parts = ([f"SHOT_{sr}"] if sr else []) + cast_refs
        ref_tag = ("REFS:" + "+".join(ref_parts)) if ref_parts else "NO_REF"
        meta_str = " | ".join(x for x in (tool, ref_tag, f"~{est_s}s", act, shot, lens, cam, f"cut:{cut}", f"subs:{sub}") if x)
        lines.extend([
            f"--- SHOT {idx:02d} [{meta_str}] ---",
            f"Voiceover: {narr}",
        ])
        if action:
            lines.append(f"Action: {action}")
        lines.append(f"FRAME PROMPT (Nano Banana): {fp}")
        if mp:
            lines.append(f"MOTION PROMPT (Veo 3.1): {mp}")
        lines.append("")
    return "\n".join(lines)


def send_t5_flow_kit(
    bot_token: str,
    chat_id: str,
    job_id: str,
    brand_slug: str,
    script: dict[str, Any],
    flow_folder_url: str,
) -> dict[str, Any]:
    """Sends full T5 Cinema Production Shot List (Anchor 00 + Hybrid Veo/Nano Banana + Cut & Subtitle Spec)."""
    title = str(script.get("title") or "T5 Studio").strip()
    metaphor = str(script.get("core_visual_metaphor") or "").strip()
    anchor = str(script.get("anchor_reference_prompt") or "").strip()
    beats = list(script.get("beats") or [])
    vb = script.get("visual_bible") or {}

    veo_cnt = sum(1 for b in beats if str(b.get("flow_tool") or "").upper() == "VEO_3_1")
    img_cnt = max(0, len(beats) - veo_cnt)
    total_words = sum(len(str(b.get("narration") or "").split()) for b in beats)
    est_total_s = max(45, round(total_words / 2.35))

    vb_block = ""
    if vb or metaphor:
        vb_lines: list[str] = []
        if metaphor:
            vb_lines.append(f"• <b>Метафора:</b> {html.escape(metaphor)}")
        if vb.get("world"):
            vb_lines.append(f"• <b>Мир:</b> {html.escape(str(vb.get('world') or ''))}")
        if vb.get("protagonist_or_motif"):
            vb_lines.append(f"• <b>Герои:</b> {html.escape(str(vb.get('protagonist_or_motif') or ''))}")
        if vb.get("wardrobe_plan"):
            vb_lines.append(f"• <b>Гардероб:</b> {html.escape(str(vb.get('wardrobe_plan') or ''))}")
        if vb.get("lighting_and_lens"):
            vb_lines.append(f"• <b>Свет/оптика:</b> {html.escape(str(vb.get('lighting_and_lens') or ''))}")
        if vb.get("color_palette"):
            vb_lines.append(f"• <b>Палитра:</b> {html.escape(str(vb.get('color_palette') or ''))}")
        vb_block = "🎬 <b>Lookbook / Visual Bible:</b>\n" + "\n".join(vb_lines) + "\n\n"

    def _format_ref_badge(beat_obj: dict[str, Any]) -> str:
        c_refs = [str(x).strip() for x in (beat_obj.get("cast_refs") or []) if str(x).strip()]
        sr = str(beat_obj.get("scene_ref") or "").strip()
        if not sr and beat_obj.get("use_anchor_ref"):
            sr = "00"
        parts: list[str] = []
        if sr:
            parts.append(f"Кадр {sr}")
        parts.extend(c_refs)
        if parts:
            return "📎 " + " + ".join(parts)
        return "🚫 БЕЗ рефа"

    cheat_lines: list[str] = []
    for idx, b in enumerate(beats, start=1):
        tool_raw = str(b.get("flow_tool") or "NANO_BANANA").upper()
        short_tool = "🎬 Veo" if tool_raw == "VEO_3_1" else "🖼 Фото"
        cheat_lines.append(f"<code>{idx:02d}</code> {short_tool} • {html.escape(_format_ref_badge(b))}")
    cheat_block = "📋 <b>Шпаргалка по кадрам:</b>\n" + "\n".join(cheat_lines) + "\n\n"

    prompt_blocks: list[str] = []
    if anchor:
        prompt_blocks.append(
            f"🎯 <b>Кадр 00 — Референс локации и света (сгенерируй ПЕРВЫМ, на Drive НЕ грузить)</b>\n"
            f"<i>Прикрепляй его строго к кадрам с пометкой 📎 Кадр 00 в шпаргалке:</i>\n"
            f"<pre>{html.escape(anchor)}</pre>"
        )

    sub_labels = {
        "center_hero": "титры: нижний акцент",
        "upper_left": "титры: верх-лево",
        "upper_right": "титры: верх-право",
        "lower_safe": "титры: нижняя безопасная",
    }
    for idx, b in enumerate(beats, start=1):
        fp = str(b.get("frame_prompt") or b.get("visual_prompt") or "").strip()
        mp = str(b.get("motion_prompt") or "").strip()
        narr = str(b.get("narration") or "").strip()
        est_s = max(3, min(9, round(len(narr.split()) / 2.35)))
        tool_raw = str(b.get("flow_tool") or "NANO_BANANA").upper()
        is_veo = tool_raw == "VEO_3_1"
        tool_badge = "🎬 Оживить (Veo 3.1)" if is_veo else "🖼 Фото .png"
        ref_badge = _format_ref_badge(b)
        shot = str(b.get("shot_type") or "").strip()
        lens = str(b.get("lens") or "").strip()
        cam = str(b.get("camera_move") or "").strip()
        cut = str(b.get("cut_type") or "hard_cut").strip().lower()
        cut_lbl = "срез через чёрное" if cut == "fade_black" else "hard cut"
        sub_lbl = sub_labels.get(str(b.get("subtitle_layout") or "lower_safe").lower(), "титры: нижняя")
        action = str(b.get("physical_action") or "").strip()
        meta_bits = " • ".join(x for x in (f"~{est_s}с", shot, lens, cam, cut_lbl, sub_lbl) if x)
        parts_blk = [
            f"<b>Кадр {idx:02d}</b> [{tool_badge}] • {html.escape(ref_badge)}",
            f"<i>{html.escape(meta_bits)}</i>",
            f"🎙 «{html.escape(narr)}»",
        ]
        if action:
            parts_blk.append(f"⚡ <i>{html.escape(action)}</i>")
        parts_blk.append(f"🖼 <b>Кадр (Nano Banana):</b>\n<pre>{html.escape(fp)}</pre>")
        if mp and is_veo:
            parts_blk.append(f"🎬 <b>Движение (Veo 3.1):</b>\n<pre>{html.escape(mp)}</pre>")
        prompt_blocks.append("\n".join(parts_blk))

    header = (
        f"🔥 <b>T5 Cinema Production — Флагман ({est_total_s // 60}:{est_total_s % 60:02d})</b>\n"
        f"<b>{html.escape(title)}</b>\n\n"
        f"{vb_block}"
        f"{cheat_block}"
        f"📊 <b>План Google Flow:</b> {len(beats)} сцен (~{est_total_s}с) — <b>{veo_cnt} оживлений Veo</b> + <b>{img_cnt} фото Nano Banana</b> (промпты движения для фото сохранены в <code>DIRECTOR_SHOT_LIST.txt</code>).\n"
        f"1. Открой <a href=\"https://labs.google/flow\">labs.google/flow</a> (<code>9:16</code>), бери рефы героев из <code>01-BRAND/cast/</code> по шпаргалке выше.\n"
        f"2. Закидывай файлы в папку Drive <b>по одному по порядку 01 → {len(beats):02d}</b> (или пронумеруй <code>01.mp4</code>, <code>02.png</code>…), чтобы iPhone не перемешал порядок. При желании закинь туда же свой <code>.mp3/.wav</code> трек.\n"
        f"3. Нажми <b>⚡ Собрать T5 из Drive</b>."
    )

    footer = (
        f"📁 <a href=\"{html.escape(flow_folder_url)}\">Открыть flow-inbox/{html.escape(job_id)} на Google Drive</a>\n"
        f"<i>(Полная копия всех промптов также в DIRECTOR_SHOT_LIST.txt)</i>\n"
        f"<code>[{html.escape(brand_slug)} • Job: {html.escape(job_id)}]</code>"
    )

    reply_markup = {
        "inline_keyboard": [
            [{"text": "⚡ Собрать T5 из Drive", "callback_data": f"t5_assemble:{job_id}"}],
            [{"text": "❌ Отмена", "callback_data": f"skip:{job_id}"}],
        ]
    }

    chunks: list[str] = []
    cur = header
    for blk in prompt_blocks:
        candidate = f"{cur}\n\n{blk}"
        if len(candidate) > 3500 and cur:
            chunks.append(cur)
            cur = blk
        else:
            cur = candidate
    if cur:
        if len(cur) + len(footer) + 2 > 3900:
            chunks.append(cur)
            chunks.append(footer)
        else:
            chunks.append(f"{cur}\n\n{footer}")

    last_resp: dict[str, Any] = {}
    for idx, text_part in enumerate(chunks):
        is_last = idx == len(chunks) - 1
        last_resp = send_alert(
            bot_token,
            chat_id,
            text_part,
            parse_mode="HTML",
            reply_markup=reply_markup if is_last else None,
            disable_web_page_preview=True,
        )
    return last_resp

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
    is_carousel: bool = False,
    drive_url_9x16: str = "",
    drive_url_4x5: str = "",
    cover_4x5_url: str = "",
    is_static_card: bool = False,
    nomusic_url: str = "",
) -> None:
    """Sends Drive-link-only Publish Kit with 1-tap copy combined Description + Hashtags."""
    seo_text = (script.get("tiktok_seo_caption") or script.get("caption") or "").strip()
    hashtags = " ".join(script.get("tiktok_hashtags") or script.get("hashtags") or [])
    copy_block = f"{seo_text}\n\n{hashtags}".strip()

    music = script.get("tiktok_music") or {}
    mood = music.get("mood") or "спокойный нуар / dark ambient"
    links_lines: list[str] = []
    if drive_url_9x16:
        links_lines.append(f'• <a href="{html.escape(drive_url_9x16)}">📁 Оригинал 9:16 (TikTok / Reels / Stories)</a>')
    if drive_url_4x5:
        links_lines.append(f'• <a href="{html.escape(drive_url_4x5)}">📁 Оригинал 4:5 (IG Пост / Карусель / YT Допис)</a>')
    if cover_4x5_url:
        links_lines.append(f'• <a href="{html.escape(cover_4x5_url)}">🖼 Обложка 4:5 (для X-треда)</a>')
    if not links_lines:
        if not is_carousel and not is_static_card and drive_url and nomusic_url and drive_url != nomusic_url:
            links_lines.append(f'• <a href="{html.escape(drive_url)}">🎬 Видео (с музыкой и озвучкой)</a>')
            links_lines.append(f'• <a href="{html.escape(nomusic_url)}">🎙 Видео (только озвучка, без музыки)</a>')
        elif drive_url:
            lbl = "📁 Папка со слайдами" if is_carousel else "🎬 Видео (с музыкой и озвучкой)"
            links_lines.append(f'• <a href="{html.escape(drive_url)}">{lbl}</a>')
        elif nomusic_url:
            links_lines.append(f'• <a href="{html.escape(nomusic_url)}">🎙 Видео (только озвучка, без музыки)</a>')
    drive_block = ("<b>1. Файлы на Google Drive:</b>\n" + "\n".join(links_lines) + "\n\n") if links_lines else ""
    kit_title = "Static Card Kit (T1/T1.1)" if is_static_card else ("Carousel Kit (T2/T2.1)" if is_carousel else "TikTok / Reels Publish Kit")
    step_desc = "2" if drive_block else "1"
    hint = (
        f"\n\n<b>3. Рекомендации:</b>\n• TikTok/Reels: добавь трендовый звук ({html.escape(str(mood))}, 15–20%)."
        if (is_static_card or is_carousel)
        else ""
    )
    msg = (
        f"📱 <b>{kit_title}</b> (Job: <code>{html.escape(job_id)}</code>)\n\n"
        f"{drive_block}"
        f"<b>{step_desc}. Описание + хэштеги</b> <i>(тапни, чтобы скопировать целиком)</i>:\n"
        f"<pre>{html.escape(copy_block)}</pre>{hint}"
    )
    send_alert(bot_token, chat_id, msg, parse_mode="HTML", disable_web_page_preview=True)
