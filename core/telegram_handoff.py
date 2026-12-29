"""Telegram Human Handoff & Publisher (Stage 2.4): Pitch + T1/T2/T3/T5 Selector, Video/Album Preview, Channel & TikTok Kit."""

from __future__ import annotations

import html
import json
from pathlib import Path
import time
import urllib.error
import urllib.request
from core.http_retry import urlopen_with_retry
from core.i18n import t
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
    # A lost channel response can mean the post is already public.
    channel_post = label.startswith("channel ") or label == "sendMediaGroup"
    backoffs = () if channel_post else (2, 5, 10)
    last_err: Exception | None = None

    for attempt in range(len(backoffs) + 1):
        req = urllib.request.Request(
            url,
            data=data,
            headers={"Content-Type": content_type, "User-Agent": "MediaLoopOS/2.4"},
        )
        try:
            with urlopen_with_retry(req, timeout=timeout, max_attempts=1 if channel_post else 4) as resp:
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
        parts.append(t("th_about", text=html.escape(summary)))
    if value:
        parts.append(t("th_value", text=html.escape(value)))
    if research:
        parts.append(t("th_basis", text=html.escape(research)))
    if points:
        pts_lines = "\n".join(f"• {html.escape(p)}" for p in points)
        parts.append(t("th_points", lines=pts_lines))
    if hook:
        parts.append(t("th_hook", text=html.escape(hook)))
    parts.append(t("th_pick_format", brand=html.escape(brand_slug), job_id=html.escape(job_id)))

    reply_markup = {
        "inline_keyboard": [
            [
                {"text": t("th_btn_t1"), "callback_data": f"tier_t1:{job_id}"},
                {"text": t("th_btn_t1_1"), "callback_data": f"tier_t1_1:{job_id}"},
            ],
            [
                {"text": t("th_btn_t2"), "callback_data": f"tier_t2:{job_id}"},
                {"text": t("th_btn_t2_1"), "callback_data": f"tier_t2_1:{job_id}"},
            ],
            [
                {"text": t("th_btn_t3"), "callback_data": f"tier_t3:{job_id}"},
                {"text": t("th_btn_t4"), "callback_data": f"tier_t4:{job_id}"},
            ],
            [
                {"text": t("th_btn_t5"), "callback_data": f"tier_t5:{job_id}"},
                {"text": t("th_btn_angle"), "callback_data": f"repitch:{job_id}"},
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
    scene_tag = f" • 🎨 {t('th_scenes_short', n=scenes_n)}" if scenes_n > 0 else ""
    voice_tag = f" • 🎙 {qa_info['voice_label']}" if qa_info.get("voice_label") else ""
    repair_note = str(qa_info.get("repair_applied_summary") or "").strip()
    repair_line = t("th_repairs", note=repair_note) if repair_note else ""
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
                {"text": t("th_btn_approve"), "callback_data": f"approve:{job_id}"},
                {"text": t("th_btn_calendar"), "callback_data": f"vault_sched_menu:{job_id}"},
            ],
            [
                {"text": t("th_btn_ai_review"), "callback_data": f"ai_review:{job_id}"},
                {"text": t("th_btn_vault"), "callback_data": f"vault:{job_id}"},
            ],
            [
                {"text": t("th_btn_edit_audio"), "callback_data": f"edit_menu:{job_id}"},
                {"text": t("th_btn_skip"), "callback_data": f"skip:{job_id}"},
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
    tier_lbl = t("th_t1_1_lbl") if tier_raw == "t1_1" else t("th_t1_lbl")
    url_9x16 = str(qa_info.get("drive_url_9x16") or "")
    url_4x5 = str(qa_info.get("drive_url_4x5") or "")
    links: list[str] = []
    if url_9x16:
        links.append(f'<a href="{html.escape(url_9x16)}">9:16</a>')
    if url_4x5:
        links.append(f'<a href="{html.escape(url_4x5)}">4:5</a>')
    drive_line = t("th_orig_png", links=" · ".join(links)) if links else ""
    repair_note = str(qa_info.get("repair_applied_summary") or "").strip()
    repair_line = t("th_repairs", note=html.escape(repair_note)) if repair_note else ""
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
                {"text": t("th_btn_approve"), "callback_data": f"approve:{job_id}"},
                {"text": t("th_btn_calendar"), "callback_data": f"vault_sched_menu:{job_id}"},
            ],
            [
                {"text": t("th_btn_ai_review"), "callback_data": f"ai_review:{job_id}"},
                {"text": t("th_btn_vault"), "callback_data": f"vault:{job_id}"},
            ],
            [
                {"text": t("th_btn_edit"), "callback_data": f"edit_menu:{job_id}"},
                {"text": t("th_btn_skip"), "callback_data": f"skip:{job_id}"},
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
    tier_lbl = t("th_t2_1_lbl") if tier_raw == "t2_1" else t("th_t2_lbl")
    url_9x16 = str(qa_info.get("drive_url_9x16") or "")
    url_4x5 = str(qa_info.get("drive_url_4x5") or qa_info.get("carousel_drive_url") or "")
    links: list[str] = []
    if url_9x16:
        links.append(f'<a href="{html.escape(url_9x16)}">9:16 (TikTok)</a>')
    if url_4x5:
        links.append(f'<a href="{html.escape(url_4x5)}">4:5 (IG/YT)</a>')
    drive_line = t("th_drive_folders", links=" · ".join(links)) if links else ""
    repair_note = str(qa_info.get("repair_applied_summary") or "").strip()
    repair_line = t("th_repairs", note=html.escape(repair_note)) if repair_note else ""
    cap_block = f"\n<blockquote expandable>{html.escape(tg_caption[:520])}</blockquote>" if tg_caption else ""
    msg = (
        f"🎠 <b>[{tier_lbl}] {html.escape(str(script.get('title') or ''))}</b> ({t('th_slides_short', n=len(slide_paths))})"
        f"{cap_block}{drive_line}{repair_line}\n"
        f"{t('th_t2_auto_note')}\n"
        f"<code>{html.escape(brand_slug)} • {html.escape(job_id)}</code>"
    )
    reply_markup = {
        "inline_keyboard": [
            [
                {"text": t("th_btn_approve"), "callback_data": f"approve:{job_id}"},
                {"text": t("th_btn_calendar"), "callback_data": f"vault_sched_menu:{job_id}"},
            ],
            [
                {"text": t("th_btn_ai_review"), "callback_data": f"ai_review:{job_id}"},
                {"text": t("th_btn_vault"), "callback_data": f"vault:{job_id}"},
            ],
            [
                {"text": t("th_btn_edit"), "callback_data": f"edit_menu:{job_id}"},
                {"text": t("th_btn_skip"), "callback_data": f"skip:{job_id}"},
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
        scope_tag = t("th_rev_all_slides", n=n_rev) if n_rev else t("th_rev_slides")
    else:
        scope_tag = t("th_rev_full_vid") if review.get("full_media_reviewed") else t("th_rev_frames")

    tier_label = {"t1":"T1.1", "t1_1":"T1.2", "t2":"T2.1", "t2_1":"T2.2"}.get(tier.lower(), tier.upper())
    d_sc = f" ({review['dima_score']}/10)" if review.get("dima_score") is not None else ""
    v_sc = f" ({review['vitya_score']}/10)" if review.get("vitya_score") is not None else ""
    i_sc = f" ({review['izyum_score']}/10)" if review.get("izyum_score") is not None else ""
    indep_tag = t("th_rev_indep") if review.get("independent_agents") else t("th_rev_agents")
    lines = [
        t("th_rev_total", tag=indep_tag, scope=html.escape(scope_tag), score=html.escape(str(score))),
        f"📌 <b>{html.escape(str(title or job_id))}</b>",
        f"<code>[{html.escape(brand_slug)} • {html.escape(tier_label)} • Job: {html.escape(job_id)}]</code>",
        "",
    ]
    if review.get("dima"):
        lines.append(f"🎬 <b>{html.escape(t('agent_producer'))}{html.escape(d_sc)}:</b> {html.escape(str(review['dima']))}")
    if review.get("vitya"):
        lines.append(f"👁️ <b>{html.escape(t('agent_viewer'))}{html.escape(v_sc)}:</b> {html.escape(str(review['vitya']))}")
    if review.get("izyum"):
        lines.append(f"✂️ <b>{html.escape(t('agent_critic'))}{html.escape(i_sc)}:</b> {html.escape(str(review['izyum']))}")
    if review.get("fix_summary") and _has_actionable_ai_fix(review):
        lines.append("")
        lines.append(t("th_rev_plan", summary=html.escape(str(review["fix_summary"]))))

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
            lines.append(t("th_rev_scenes", nums=nums))
    if beat_fixes:
        nums = ", ".join(f"#{int(fx.get('scene_idx', 0))}" for fx in beat_fixes if isinstance(fx, dict) and fx.get("scene_idx"))
        if nums:
            lines.append(t("th_rev_beats", nums=nums))
    if title_fix:
        lines.append(t("th_rev_title", title=html.escape(title_fix)))
    if voice_style_fix:
        lines.append(t("th_rev_voice"))
    if t1_fx:
        t1_parts = []
        if str(t1_fx.get("title") or "").strip():
            t1_parts.append(t("th_rev_t1_title"))
        if any(str(x).strip() for x in (t1_fx.get("key_points") or [])):
            t1_parts.append(t("th_rev_t1_pts"))
        if str(t1_fx.get("t1_closing") or "").strip():
            t1_parts.append(t("th_rev_t1_close"))
        if t1_parts:
            lines.append(t("th_rev_t1_card", parts=", ".join(t1_parts)))
    if slide_fixes:
        nums = ", ".join(f"#{int(fx.get('slide_no', 0))}" for fx in slide_fixes if isinstance(fx, dict) and fx.get("slide_no"))
        if nums:
            lines.append(t("th_rev_slides_fix", nums=nums))
    if plan.get("remix_music"):
        lines.append(t("th_rev_music"))
    elif int(plan.get("music_volume_delta") or 0) != 0:
        d_vol = int(plan.get("music_volume_delta") or 0)
        lines.append(t("th_rev_music_vol", delta=d_vol))

    kb_rows: list[list[dict[str, str]]] = []
    if _has_actionable_ai_fix(review):
        kb_rows.append([{"text": t("th_btn_ai_fix"), "callback_data": f"ai_fix:{job_id}"}])
    kb_rows.append([
        {"text": t("th_btn_approve"), "callback_data": f"approve:{job_id}"},
        {"text": t("th_btn_calendar"), "callback_data": f"vault_sched_menu:{job_id}"},
    ])
    kb_rows.append([
        {"text": t("th_btn_vault"), "callback_data": f"vault:{job_id}"},
        {"text": t("th_btn_skip"), "callback_data": f"skip:{job_id}"},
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
    title = str(script.get("title") or "T4 Dialogue").strip()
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
        t("th_t4_actor_a", name=html.escape(str(sp_a.get("character_name", "A"))), voice=html.escape(str(sp_a.get("voice_name", "Algenib")))),
        t("th_t4_actor_b", name=html.escape(str(sp_b.get("character_name", "B"))), voice=html.escape(str(sp_b.get("voice_name", "Kore")))),
    ]
    if vb.get("world"):
        cast_lines.append(t("th_t4_loc", val=html.escape(str(vb.get("world")))))
    if vb.get("wardrobe_plan"):
        cast_lines.append(t("th_t4_wardrobe", val=html.escape(str(vb.get("wardrobe_plan")))))

    cheat_lines: list[str] = []
    for idx, b in enumerate(beats, start=1):
        is_veo = str(b.get("flow_tool") or "").upper() == "VEO_3_1"
        spk = str(b.get("speaker") or "A").upper()
        shot = str(b.get("shot_type") or "OTS").strip()
        cheat_lines.append(f"<code>{idx:02d}</code> {t('th_veo_badge') if is_veo else t('th_photo_badge')} [{html.escape(spk)}] • {html.escape(shot)}")

    header = (
        f"{t('th_t4_title', sec=est_s, n=len(beats))}\n"
        f"<b>{html.escape(title)}</b>\n\n"
        + "\n".join(cast_lines) + "\n\n"
        + t("th_t4_cheat") + "\n" + "\n".join(cheat_lines) + "\n\n"
        + t("th_t4_plan", veo=veo_cnt, img=img_cnt) + "\n"
        + t("th_t4_instr", n=len(beats))
    )

    prompt_blocks: list[str] = []
    if anchor:
        prompt_blocks.append(f"{t('th_t4_shot00')}\n<pre>{html.escape(anchor)}</pre>")
    for idx, b in enumerate(beats, start=1):
        spk = str(b.get("speaker") or "A").upper()
        cname = str(b.get("character_name") or spk)
        is_veo = str(b.get("flow_tool") or "").upper() == "VEO_3_1"
        fp = str(b.get("frame_prompt") or b.get("visual_prompt") or "").strip()
        mp = str(b.get("motion_prompt") or "").strip()
        narr = str(b.get("narration") or "").strip()
        sr = str(b.get("scene_ref") or "").strip()
        refs = ([t("th_ref_shot", sr=sr)] if sr else []) + [str(x).strip() for x in (b.get("cast_refs") or []) if str(x).strip()]
        ref_str = ("📎 " + " + ".join(refs)) if refs else t("th_no_ref")
        blk_parts = [
            t("th_t4_shot", idx=idx, spk=html.escape(spk), name=html.escape(cname), tool=t("th_veo_badge") if is_veo else t("th_photo_badge"), ref=html.escape(ref_str)),
            f"<i>{html.escape(str(b.get('shot_type', 'OTS')))} • {html.escape(str(b.get('camera_move', '')))}</i>",
            f"🎙 «{html.escape(narr)}»",
            f"{t('th_frame_lbl')}\n<pre>{html.escape(fp)}</pre>",
        ]
        if mp and is_veo:
            blk_parts.append(f"{t('th_motion_lbl')}\n<pre>{html.escape(mp)}</pre>")
        prompt_blocks.append("\n".join(blk_parts))

    footer = (
        f"{t('th_open_flow', url=html.escape(flow_folder_url), job_id=html.escape(job_id))}\n"
        f"<code>[{html.escape(brand_slug)} • Job: {html.escape(job_id)}]</code>"
    )
    reply_markup = {
        "inline_keyboard": [
            [{"text": t("pipe_btn_t4_assemble"), "callback_data": f"t4_assemble:{job_id}"}],
            [{"text": t("th_btn_t4_auto"), "callback_data": f"t4_auto_render:{job_id}"}],
            [{"text": t("th_btn_cancel"), "callback_data": f"skip:{job_id}"}],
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
            vb_lines.append(t("th_t5_metaphor", val=html.escape(metaphor)))
        if vb.get("world"):
            vb_lines.append(t("th_t5_world", val=html.escape(str(vb.get("world") or ""))))
        if vb.get("protagonist_or_motif"):
            vb_lines.append(t("th_t5_heroes", val=html.escape(str(vb.get("protagonist_or_motif") or ""))))
        if vb.get("wardrobe_plan"):
            vb_lines.append(t("th_t4_wardrobe", val=html.escape(str(vb.get("wardrobe_plan") or ""))))
        if vb.get("lighting_and_lens"):
            vb_lines.append(t("th_t5_light", val=html.escape(str(vb.get("lighting_and_lens") or ""))))
        if vb.get("color_palette"):
            vb_lines.append(t("th_t5_palette", val=html.escape(str(vb.get("color_palette") or ""))))
        vb_block = "🎬 <b>Lookbook / Visual Bible:</b>\n" + "\n".join(vb_lines) + "\n\n"

    def _format_ref_badge(beat_obj: dict[str, Any]) -> str:
        c_refs = [str(x).strip() for x in (beat_obj.get("cast_refs") or []) if str(x).strip()]
        sr = str(beat_obj.get("scene_ref") or "").strip()
        if not sr and beat_obj.get("use_anchor_ref"):
            sr = "00"
        parts: list[str] = []
        if sr:
            parts.append(t("th_ref_shot", sr=sr))
        parts.extend(c_refs)
        if parts:
            return "📎 " + " + ".join(parts)
        return t("th_no_ref")

    cheat_lines: list[str] = []
    for idx, b in enumerate(beats, start=1):
        tool_raw = str(b.get("flow_tool") or "NANO_BANANA").upper()
        short_tool = t("th_veo_badge") if tool_raw == "VEO_3_1" else t("th_photo_badge")
        cheat_lines.append(f"<code>{idx:02d}</code> {short_tool} • {html.escape(_format_ref_badge(b))}")
    cheat_block = t("th_t5_cheat") + "\n" + "\n".join(cheat_lines) + "\n\n"

    prompt_blocks: list[str] = []
    if anchor:
        prompt_blocks.append(
            f"{t('th_t5_shot00')}\n{t('th_t5_shot00_hint')}\n"
            f"<pre>{html.escape(anchor)}</pre>"
        )

    sub_labels = {
        "center_hero": t("th_sub_center"),
        "upper_left": t("th_sub_ul"),
        "upper_right": t("th_sub_ur"),
        "lower_safe": t("th_sub_lower"),
    }
    for idx, b in enumerate(beats, start=1):
        fp = str(b.get("frame_prompt") or b.get("visual_prompt") or "").strip()
        mp = str(b.get("motion_prompt") or "").strip()
        narr = str(b.get("narration") or "").strip()
        est_s = max(3, min(9, round(len(narr.split()) / 2.35)))
        tool_raw = str(b.get("flow_tool") or "NANO_BANANA").upper()
        is_veo = tool_raw == "VEO_3_1"
        tool_badge = t("th_t5_veo_full") if is_veo else t("th_t5_photo_full")
        ref_badge = _format_ref_badge(b)
        shot = str(b.get("shot_type") or "").strip()
        lens = str(b.get("lens") or "").strip()
        cam = str(b.get("camera_move") or "").strip()
        cut = str(b.get("cut_type") or "hard_cut").strip().lower()
        cut_lbl = t("th_cut_fade") if cut == "fade_black" else "hard cut"
        sub_lbl = sub_labels.get(str(b.get("subtitle_layout") or "lower_safe").lower(), t("th_sub_lower"))
        action = str(b.get("physical_action") or "").strip()
        meta_bits = " • ".join(x for x in (f"~{est_s}s", shot, lens, cam, cut_lbl, sub_lbl) if x)
        parts_blk = [
            f"<b>{t('th_ref_shot', sr=f'{idx:02d}')}</b> [{tool_badge}] • {html.escape(ref_badge)}",
            f"<i>{html.escape(meta_bits)}</i>",
            f"🎙 «{html.escape(narr)}»",
        ]
        if action:
            parts_blk.append(f"⚡ <i>{html.escape(action)}</i>")
        parts_blk.append(f"{t('th_frame_lbl')}\n<pre>{html.escape(fp)}</pre>")
        if mp and is_veo:
            parts_blk.append(f"{t('th_motion_lbl')}\n<pre>{html.escape(mp)}</pre>")
        prompt_blocks.append("\n".join(parts_blk))

    header = (
        f"{t('th_t5_title', mm=est_total_s // 60, ss=est_total_s % 60)}\n"
        f"<b>{html.escape(title)}</b>\n\n"
        f"{vb_block}"
        f"{cheat_block}"
        f"{t('th_t5_plan', n=len(beats), sec=est_total_s, veo=veo_cnt, img=img_cnt)}\n"
        f"{t('th_t5_step1')}\n"
        f"{t('th_t5_step2', n=len(beats))}\n"
        f"{t('th_t5_step3')}"
    )

    footer = (
        f"{t('th_open_flow', url=html.escape(flow_folder_url), job_id=html.escape(job_id))}\n"
        f"{t('th_t5_copy_note')}\n"
        f"<code>[{html.escape(brand_slug)} • Job: {html.escape(job_id)}]</code>"
    )

    reply_markup = {
        "inline_keyboard": [
            [{"text": t("pipe_btn_t5_assemble"), "callback_data": f"t5_assemble:{job_id}"}],
            [{"text": t("th_btn_cancel"), "callback_data": f"skip:{job_id}"}],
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
    mood = music.get("mood") or t("th_kit_default_mood")
    links_lines: list[str] = []
    if drive_url_9x16:
        links_lines.append(f'• <a href="{html.escape(drive_url_9x16)}">{t("th_kit_9x16")}</a>')
    if drive_url_4x5:
        links_lines.append(f'• <a href="{html.escape(drive_url_4x5)}">{t("th_kit_4x5")}</a>')
    if cover_4x5_url:
        links_lines.append(f'• <a href="{html.escape(cover_4x5_url)}">{t("th_kit_cover")}</a>')
    if not links_lines:
        if not is_carousel and not is_static_card and drive_url and nomusic_url and drive_url != nomusic_url:
            links_lines.append(f'• <a href="{html.escape(drive_url)}">{t("th_kit_vid_master")}</a>')
            links_lines.append(f'• <a href="{html.escape(nomusic_url)}">{t("th_kit_vid_nomusic")}</a>')
        elif drive_url:
            lbl = t("th_kit_slides_folder") if is_carousel else t("th_kit_vid_master")
            links_lines.append(f'• <a href="{html.escape(drive_url)}">{lbl}</a>')
        elif nomusic_url:
            links_lines.append(f'• <a href="{html.escape(nomusic_url)}">{t("th_kit_vid_nomusic")}</a>')
    drive_block = (t("th_kit_drive_hdr") + "\n".join(links_lines) + "\n\n") if links_lines else ""
    kit_title = "Static Card Kit (T1/T1.1)" if is_static_card else ("Carousel Kit (T2/T2.1)" if is_carousel else "TikTok / Reels Publish Kit")
    step_desc = "2" if drive_block else "1"
    hint = (
        t("th_kit_recs_hdr", mood=html.escape(str(mood)))
        if (is_static_card or is_carousel)
        else ""
    )
    msg = (
        f"📱 <b>{kit_title}</b> (Job: <code>{html.escape(job_id)}</code>)\n\n"
        f"{drive_block}"
        f"{t('th_kit_desc_hdr', step=step_desc)}"
        f"<pre>{html.escape(copy_block)}</pre>{hint}"
    )
    send_alert(bot_token, chat_id, msg, parse_mode="HTML", disable_web_page_preview=True)
