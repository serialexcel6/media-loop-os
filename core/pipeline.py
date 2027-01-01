"""MediaLoop OS Pipeline (Stage 2.4): pitch -> T1/T2/T3/T5 -> remix_music -> Drive -> D1 -> Telegram."""

from __future__ import annotations

import argparse
import base64
from datetime import datetime, timezone
import json
import math
import os
import re
import shutil
import subprocess
from pathlib import Path
import struct
import sys
import urllib.error
import urllib.request
import urllib.parse
from core import d1_backup
from core.http_retry import urlopen_with_retry
from core.i18n import t
from typing import Any
import wave

from core.analytics import run_sync_analytics
from core.competitors import run_discover_competitors, run_sync_competitors
from core.critic import critique_and_refine_script, review_rendered_preview
from core.strategist import run_breakout_council, run_breakout_hunter, run_single_agent, run_weekly_strategy
from core.brand_loader import BrandKnowledge, load_brand
from core.brain import generate_script
from core.drive_cleanup import format_cleanup_report_html, run_drive_cleanup
from core.gdrive import (
    download_drive_sfx,
    download_drive_sfx_by_names,
    list_drive_sfx_catalog,
    download_file,
    download_folder_media,
    download_flow_inbox_audio,
    archive_t5_audio_to_library,
    revoke_anyone_permissions,
    upload_d1_backup,
    download_flow_inbox_media,
    ensure_flow_inbox_folder,
    get_google_access_token,
    make_readable_basename,
    download_brand_fonts,
    pick_and_download_drive_music,
    sync_brands_from_drive,
    upload_carousel_folder,
    upload_t1_static_bundle,
    upload_job_bundle,
    upsert_file_in_folder,
    upload_single_master,
)
from core.render import mix_background_music, render_hybrid_videos, render_t1_card_videos, verify_render_qa
from core.telegram_handoff import (
    send_alert,
    send_carousel_for_approval,
    send_photo_for_approval,
    send_preview_review_report,
    send_pitch_for_approval,
    format_t4_director_sheet_text,
    format_t5_director_sheet_text,
    send_t4_dialogue_kit,
    send_t5_flow_kit,
    send_video_for_approval,
)
from core.tts import (
    pace_wav_for_shorts,
    probe_duration,
    resolve_voice_and_style,
    synthesize_dialogue_voiceover,
    synthesize_voiceover,
    voice_display_label,
)
from core.visuals import (
    generate_carousel_backdrops,
    generate_noir_card_backdrop,
    generate_scene_images,
    regenerate_single_scene,
)


def _worker_request(method: str, path: str, payload: dict | None = None) -> dict | None:
    worker_url = os.environ.get("WORKER_URL", "").strip().rstrip("/")
    worker_secret = os.environ.get("WORKER_API_SECRET", "").strip()
    if not (worker_url and worker_secret):
        print("[pipeline] WORKER_URL/WORKER_API_SECRET not set; skipping Worker API call.", flush=True)
        return None

    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {
        "X-Worker-Secret": worker_secret,
        "User-Agent": "MediaLoopOS/2.4",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{worker_url}{path}", data=data, method=method, headers=headers)
    try:
        with urlopen_with_retry(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        print(f"[pipeline] Worker API warning ({method} {path}): HTTP {exc.code}: {body[:300]}", flush=True)
        return None
    except Exception as exc:
        print(f"[pipeline] Worker API warning ({method} {path}): {exc}", flush=True)
        return None




def _brand_watermark_label(brand) -> str:
    cfg = brand.config or {}
    raw = str(cfg.get("watermark") or cfg.get("display_name") or brand.slug or "").strip()
    cleaned = re.sub(r"\s+\d+\.\d+$", "", raw).strip()
    return cleaned.upper() if cleaned else str(brand.slug or "").upper()

def _extract_preview_thumb_b64(media_path: Path, out_dir: Path) -> str:
    """Extracts a compact 360px JPEG cover thumbnail as base64 (<=45KB) using Pillow for images (no ffmpeg needed)."""
    if not media_path or not media_path.is_file():
        return ""
    thumb_jpg = out_dir / "vault_preview_thumb.jpg"
    ext = media_path.suffix.lower()
    try:
        if ext in (".png", ".jpg", ".jpeg", ".webp"):
            from PIL import Image
            im = Image.open(media_path).convert("RGB")
            im.thumbnail((360, 720), Image.Resampling.LANCZOS)
            im.save(thumb_jpg, format="JPEG", quality=80, optimize=True)
        elif not shutil.which("ffmpeg"):
            return ""
        else:
            for seek_s in ("1.5", "0.2"):
                cmd = [
                    "ffmpeg", "-y", "-ss", seek_s, "-i", str(media_path),
                    "-vframes", "1", "-vf", "scale=360:-2", "-q:v", "6",
                    str(thumb_jpg),
                ]
                res = subprocess.run(cmd, capture_output=True, timeout=20)
                if res.returncode == 0 and thumb_jpg.is_file() and thumb_jpg.stat().st_size > 1024:
                    break
        if thumb_jpg.is_file():
            raw = thumb_jpg.read_bytes()
            if 512 <= len(raw) <= 45000:
                return base64.b64encode(raw).decode("ascii")
    except Exception as exc:
        print(f"[pipeline] Preview thumbnail warning (non-fatal): {exc}", flush=True)
    return ""

def _register_job_in_worker(
    job_id: str,
    brand_slug: str,
    topic: str,
    voice: str,
    script: dict,
    video_meta: dict,
    telegram_message_id: int | None,
    status: str = "pending_approval",
) -> None:
    res = _worker_request(
        "POST",
        "/api/jobs/register",
        {
            "job_id": job_id,
            "brand_slug": brand_slug,
            "topic": topic,
            "voice": voice,
            "status": status,
            "telegram_message_id": telegram_message_id,
            "script": script,
            "video_meta": video_meta,
        },
    )
    if not res or res.get("ok") is not True or res.get("job_id") != job_id:
        # A dropped acknowledgement need not trigger another render or approval message.
        row = _worker_request("GET", f"/api/jobs/{job_id}")
        if not (telegram_message_id and row and row.get("status") == status
                and row.get("brand_slug") == brand_slug
                and row.get("telegram_message_id") == telegram_message_id):
            raise RuntimeError(f"Worker did not confirm registration of {job_id} ({status}). Check D1 before retry.")
    print(f"[pipeline] Synced job {job_id} ({status}) to Worker D1", flush=True)


def _create_dry_run_fixture(out_dir: Path) -> tuple[dict, Path, float]:
    script = {
        "title": "Why the brain avoids big decisions",
        "pitch_summary": "Why ambiguous tasks trigger avoidance and how to unlock momentum.",
        "viewer_value": "The 2-minute entry rule that removes internal resistance immediately.",
        "research_basis": "Cognitive load and threat response under high task ambiguity.",
        "key_points": [
            "The brain treats ambiguous scope like a **physical threat**",
            "Uncertainty burns more energy than **taking action**",
            "Shrink the first step to **two minutes** with zero commitment",
        ],
        "t1_closing": "Action lowers tension faster than **endless planning**. What will you start today?",
        "carousel_slides": [
            {"headline": "The ambiguity trap", "body": "When a task sounds too vague, your brain sees **no clear path** and stalls."},
            {"headline": "The readiness myth", "body": "Motivation rarely arrives first — it appears **3 minutes after** you begin."},
            {"headline": "The 2-minute rule", "body": "Shrink the start to **120 seconds**: open the file, write one line, send one message."},
        ],
        "hook": "Your brain is not lazy — it is conserving energy.",
        "beats": [
            {"on_screen_text": "Your brain is not lazy.", "narration": "Your brain is not lazy, it is just conserving energy.", "visual_prompt": "Minimalist dark moody desk with single warm lamp at night"},
            {"on_screen_text": "Uncertainty feels safer.", "narration": "When a task feels vague, delay feels safer than action.", "visual_prompt": "Silhouette standing before a misty dark architectural hallway with amber light"},
            {"on_screen_text": "Shrink the first step.", "narration": "The moment you shrink step one to two minutes, resistance disappears.", "visual_prompt": "Minimalist dark glass rain streaks reflecting warm city light"},
        ],
        "music_mood": "dark",
        "telegram_caption": "Your brain is not lazy — it avoids uncertainty. Shrink the first step to 2 minutes.",
        "tiktok_seo_caption": "Why your brain avoids hard tasks and how the 2-minute rule breaks procrastination.",
        "tiktok_hashtags": ["#media", "#demo", "#test", "#shorts", "#content"],
        "tiktok_music": {"track": "Oneheart x reidenshi - snowfall", "mood": "calm atmospheric ambient", "volume_pct": "10%"},
        "youtube_title": "Why the brain avoids big decisions",
        "youtube_description": "Dry-run test video description. #media #demo",
        "caption": "Your brain is not lazy — it avoids uncertainty.",
        "hashtags": ["#media", "#demo", "#test", "#shorts", "#content"],
        "qa_passed": True,
        "qa_notes": "Dry-run fixture passed.",
        "loop_interruption_reason": "",
    }
    wav_path = out_dir / "dry_run_voice.wav"
    sample_rate = 24000
    duration = 7.0
    frames = bytearray()
    for i in range(int(sample_rate * duration)):
        sample = int(4000 * math.sin(2 * math.pi * 220 * i / sample_rate))
        frames.extend(struct.pack("<h", sample))
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(bytes(frames))
    return script, wav_path, duration


def _run_sync_brands() -> int:
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    g_token = get_google_access_token()
    if not g_token:
        raise RuntimeError("Missing Google OAuth token for sync_brands")
    brands = sync_brands_from_drive(g_token)
    if not brands:
        if tg_token and tg_chat:
            send_alert(tg_token, tg_chat, t("pipe_no_passports"))
        return 0
    res = _worker_request("POST", "/api/brands/sync", {"brands": brands})
    names = ", ".join(f"{b['display_name']} ({b['slug']})" for b in brands)
    if tg_token and tg_chat:
        if res and res.get("ok"):
            send_alert(
                tg_token,
                tg_chat,
                t("pipe_sync_ok", n=len(brands), names=names),
            )
        else:
            send_alert(tg_token, tg_chat, t("pipe_sync_fail"))
    print(f"[pipeline] Synced {len(brands)} brands to D1: {names}", flush=True)
    return 0


def _run_remix_music(job_id: str, out_dir: Path) -> int:
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    job = _worker_request("GET", f"/api/jobs/{job_id}")
    if not job:
        raise RuntimeError(f"Job {job_id} not found in D1 for remix_music")

    brand_slug = str(job.get("brand_slug") or "default")
    topic = str(job.get("topic") or "")
    voice_name = str(job.get("voice") or "Algenib")
    script = json.loads(job.get("script_json") or "{}")
    video_meta = json.loads(job.get("video_meta_json") or "{}")

    tiktok_file_id = str(
        video_meta.get("tiktok_file_id")
        or video_meta.get("tiktok_drive_file_id")
        or (video_meta.get("drive_file_id") if not video_meta.get("music_track") else "")
        or ""
    )
    if not tiktok_file_id:
        send_alert(tg_token, tg_chat, t("pipe_no_clean_stem", job_id=job_id))
        return 1

    g_token = get_google_access_token()
    if not g_token:
        raise RuntimeError("Missing Google OAuth token for remix_music")

    readable_name = make_readable_basename(str(script.get("title", "")), job_id)
    clean_mp4 = out_dir / f"{readable_name} [TikTok-NoMusic].mp4"
    music_mp4 = out_dir / f"{readable_name}.mp4"
    download_file(g_token, tiktok_file_id, clean_mp4)

    mood = str(script.get("music_mood") or "dark")
    prev_track = str(video_meta.get("music_track") or "")
    keep_same = bool(video_meta.get("keep_same_track"))
    is_t1 = str(video_meta.get("tier") or "") == "t1"
    vol_pct = int(video_meta.get("music_volume_pct") or 10)
    new_music_path, new_track_name = pick_and_download_drive_music(
        access_token=g_token,
        brand_slug=brand_slug,
        mood=mood,
        dest_dir=out_dir / "bg_music",
        exclude_name="" if keep_same else prev_track,
        preferred_name=prev_track if keep_same else "",
    )
    if not new_music_path:
        send_alert(tg_token, tg_chat, t("pipe_no_music"))
        return 1

    duration = float(video_meta.get("duration") or 30.0)
    sfx_map, sfx_files = (
        ({"hook": None, "whoosh": None}, {})
        if is_t1
        else _prepare_sound_design_assets(g_token, brand_slug, script, out_dir / "sfx")
    )
    mix_background_music(
        clean_mp4,
        new_music_path,
        music_mp4,
        duration,
        music_only=is_t1,
        music_volume=vol_pct / 100.0,
        sfx_hook=sfx_map.get("hook"),
        sfx_whoosh=sfx_map.get("whoosh"),
        scene_count=int(video_meta.get("scene_count") or 0),
        sound_design=script.get("sound_design") if isinstance(script.get("sound_design"), dict) else None,
        sfx_files=sfx_files,
        scene_durations=video_meta.get("scene_durations"),
    )
    qa_info = verify_render_qa(music_mp4, expected_duration=duration)
    video_meta.update(qa_info)
    video_meta["tiktok_file_id"] = tiktok_file_id
    video_meta["music_track"] = new_track_name
    video_meta["music_volume_pct"] = vol_pct
    video_meta["keep_same_track"] = False

    up_info = upload_single_master(g_token, brand_slug, str(script.get("title", "")), job_id, music_mp4)
    video_meta["drive_file_id"] = up_info["id"]
    video_meta["drive_url"] = up_info["webViewLink"]
    thumb_b64 = _extract_preview_thumb_b64(music_mp4, out_dir)
    if thumb_b64:
        video_meta["preview_thumb_b64"] = thumb_b64
        video_meta.pop("preview_photo_file_id", None)

    resp = send_video_for_approval(
        bot_token=tg_token,
        chat_id=tg_chat,
        video_path=music_mp4,
        job_id=job_id,
        brand_slug=brand_slug,
        script=script,
        qa_info=video_meta,
    )
    msg_id = resp.get("result", {}).get("message_id")
    _register_job_in_worker(
        job_id=job_id,
        brand_slug=brand_slug,
        topic=topic,
        voice=voice_name,
        script=script,
        video_meta=video_meta,
        telegram_message_id=msg_id,
        status="pending_approval",
    )
    return 0





def _run_repair_carousel(
    job_id: str,
    repo_root: Path,
    out_dir: Path,
    job: dict[str, Any],
    script: dict[str, Any],
    video_meta: dict[str, Any],
    brand: Any,
) -> int:
    """Handles T2 / T2.1 repairs, T2 <-> T2.1 visual toggle, and noir background regeneration."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    topic = str(job.get("topic") or "")
    voice_name = str(job.get("voice") or "Algenib")
    ai_fix_plan = video_meta.get("ai_fix_plan") or {}
    repair_action = str(video_meta.get("repair_action") or "").strip().lower()
    slide_fixes = list(ai_fix_plan.get("slide_fixes") or [])

    raw_slides = list(script.get("carousel_slides") or [])
    if not raw_slides:
        pts = [str(p).strip() for p in (script.get("key_points") or []) if str(p).strip()]
        if pts:
            raw_slides = [{"headline": f"#{i}", "body": p} for i, p in enumerate(pts[:3], start=1)]
    total_slides = min(3, len(raw_slides)) + 2

    applied = 0
    for fx in slide_fixes:
        if not isinstance(fx, dict):
            continue
        try:
            sno = int(fx.get("slide_no") or fx.get("index") or 0)
        except Exception:
            continue
        hl = str(fx.get("headline") or "").strip()
        bd = str(fx.get("body") or "").strip()
        if sno == 1:
            if hl:
                script["title"] = hl
            if bd:
                script["hook"] = bd
            applied += 1
        elif 2 <= sno <= len(raw_slides) + 1:
            idx = sno - 2
            if hl:
                raw_slides[idx]["headline"] = hl
            if bd:
                raw_slides[idx]["body"] = bd
            applied += 1
        elif sno == total_slides:
            if hl:
                script["t1_closing"] = hl
                script["viewer_value"] = hl
            if bd:
                script["research_basis"] = bd
            applied += 1
    if raw_slides:
        script["carousel_slides"] = raw_slides

    cur_tier = str(video_meta.get("tier") or "t2").lower()
    if repair_action == "toggle_visual":
        next_tier = "t2" if cur_tier == "t2_1" else "t2_1"
    else:
        next_tier = "t2_1" if (cur_tier == "t2_1" or repair_action == "regen_bg") else "t2"

    g_token = get_google_access_token()
    if not g_token:
        raise RuntimeError("Missing Drive token for repair")
    bg_images: list[Path | None] | None = None
    flux_calls = int(video_meta.get("flux_calls") or 0)
    if next_tier == "t2_1":
        saved_bg_folder = str(video_meta.get("bg_folder_id") or "").strip()
        if repair_action != "regen_bg" and g_token and saved_bg_folder:
            try:
                dl = sorted(download_folder_media(g_token, saved_bg_folder, out_dir / "bg_slides"), key=lambda x: x.name)
                if dl:
                    bg_images = list(dl)
            except Exception as exc:
                print(f"[pipeline] T2.1 saved bg download warning: {exc}", flush=True)
        if not bg_images:
            bg_images = generate_carousel_backdrops(script, out_dir / "bg_slides", count=5)
            flux_calls += sum(1 for x in bg_images if x)

    if getattr(brand, "card_labels", None):
        script["_card_labels"] = brand.card_labels
    from core.cards import render_t2_dual
    bundle = render_t2_dual(script, out_dir / "carousel", bg_images=bg_images, brand_label=brand.display_name, max_body_slides=3)
    slides_4x5 = bundle["slides_4x5"]
    slides_9x16 = bundle["slides_9x16"]
    cover_4x5 = bundle["cover_4x5"]
    script_json_path = out_dir / "script.json"
    script_json_path.write_text(json.dumps(script, ensure_ascii=False, indent=2), encoding="utf-8")

    qa_info = dict(video_meta)
    qa_info["tier"] = next_tier
    qa_info["visual_style"] = "photo" if next_tier == "t2_1" else "pure"
    qa_info["slide_count"] = len(slides_4x5)
    qa_info["flux_calls"] = flux_calls
    qa_info["qa_passed"] = True
    qa_info["ai_fix_plan"] = {}
    qa_info["repair_action"] = ""
    qa_info.pop("preview_review", None)
    if repair_action == "toggle_visual":
        qa_info["repair_applied_summary"] = t("pipe_rep_t2_photo") if next_tier == "t2_1" else t("pipe_rep_t2_pure")
    elif repair_action == "regen_bg":
        qa_info["repair_applied_summary"] = t("pipe_rep_t2_bg")
    else:
        fixed_nums = [f"#{int(fx.get('slide_no') or fx.get('index') or 0)}" for fx in slide_fixes if isinstance(fx, dict) and (fx.get("slide_no") or fx.get("index"))]
        qa_info["repair_applied_summary"] = t("pipe_rep_slides", nums=", ".join(fixed_nums)) if fixed_nums else t("pipe_rep_rebuild", tier=next_tier.upper())

    if g_token:
        up = upload_carousel_folder(
            g_token,
            brand.slug,
            str(script.get("title", "")),
            job_id,
            slides_4x5,
            script_json_path,
            slides_9x16=slides_9x16,
            cover_4x5=cover_4x5,
            bg_images=bg_images,
        )
        qa_info["carousel_folder_id"] = up["folder_4x5_id"]
        qa_info["carousel_drive_url"] = up["folder_url"]
        qa_info["carousel_file_ids"] = up["file_ids"]
        qa_info["carousel_file_ids_9x16"] = up["file_ids_9x16"]
        qa_info["drive_url_4x5"] = up["folder_4x5_url"]
        qa_info["drive_url_9x16"] = up["folder_9x16_url"]
        qa_info["cover_4x5_id"] = up["cover_4x5_id"]
        qa_info["cover_4x5_url"] = up["cover_4x5_url"]
        qa_info["public_urls_4x5"] = up["public_urls_4x5"]
        if up.get("bg_folder_id"):
            qa_info["bg_folder_id"] = up["bg_folder_id"]
        qa_info["drive_file_id"] = up["folder_id"]
        qa_info["drive_url"] = up["folder_url"]
    if slides_4x5:
        thumb_b64 = _extract_preview_thumb_b64(slides_4x5[0], out_dir)
        if thumb_b64:
            qa_info["preview_thumb_b64"] = thumb_b64
    resp = send_carousel_for_approval(tg_token, tg_chat, slides_4x5, job_id, brand.slug, script, qa_info)
    msg_id = resp.get("result", {}).get("message_id")
    _register_job_in_worker(job_id, brand.slug, topic, voice_name, script, qa_info, msg_id, "pending_approval")
    return 0


def _run_repair_t1(
    job_id: str,
    repo_root: Path,
    out_dir: Path,
    job: dict[str, Any],
    script: dict[str, Any],
    video_meta: dict[str, Any],
    brand: Any,
) -> int:
    """Static T1 / T1.1 repair: text fixes, T1 <-> T1.1 toggle, or noir backdrop regeneration (pure dual PNG)."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    topic = str(job.get("topic") or "")
    voice_name = str(job.get("voice") or "Algenib")
    ai_fix_plan = video_meta.get("ai_fix_plan") or {}
    repair_action = str(video_meta.get("repair_action") or "").strip().lower()
    t1_fx = ai_fix_plan.get("t1_fixes") if isinstance(ai_fix_plan.get("t1_fixes"), dict) else {}

    applied_parts: list[str] = []
    if str(t1_fx.get("title") or "").strip():
        script["title"] = str(t1_fx["title"]).strip()
        applied_parts.append(t("pipe_rep_title"))
    new_pts = [str(p).strip() for p in (t1_fx.get("key_points") or []) if str(p).strip()]
    if new_pts:
        script["key_points"] = new_pts[:3]
        applied_parts.append(t("pipe_rep_points"))
    if str(t1_fx.get("t1_closing") or "").strip():
        script["t1_closing"] = str(t1_fx["t1_closing"]).strip()
        applied_parts.append(t("pipe_rep_closing"))

    cur_tier = str(video_meta.get("tier") or "t1").lower()
    if repair_action == "toggle_visual":
        next_tier = "t1" if cur_tier == "t1_1" else "t1_1"
        applied_parts.append(t("pipe_rep_t1_photo") if next_tier == "t1_1" else t("pipe_rep_t1_pure"))
    else:
        next_tier = "t1_1" if (cur_tier == "t1_1" or repair_action == "regen_bg") else "t1"

    g_token = get_google_access_token()
    if not g_token:
        raise RuntimeError("Missing Drive token for repair")
    bg_image: Path | None = None
    flux_calls = int(video_meta.get("flux_calls") or 0)
    if next_tier == "t1_1":
        saved_bg_id = str(video_meta.get("bg_file_id") or "").strip()
        if repair_action != "regen_bg" and g_token and saved_bg_id:
            try:
                bg_image = download_file(g_token, saved_bg_id, out_dir / "bg_noir.jpg")
            except Exception as exc:
                print(f"[pipeline] T1.1 saved bg download warning: {exc}", flush=True)
        if not bg_image:
            beats = list(script.get("beats") or [])
            bg_prompt = str(beats[0].get("visual_prompt") or "").strip() if beats else ""
            if not bg_prompt:
                bg_prompt = f"Minimalist dark architectural shadow and warm golden light beam evoking {script.get('title', topic)}"
            bg_image = generate_noir_card_backdrop(bg_prompt, out_dir / "bg_noir.jpg")
            if bg_image:
                flux_calls += 1
            if repair_action == "regen_bg":
                applied_parts.append(t("pipe_rep_new_bg"))

    from core.cards import render_t1_dual
    dual = render_t1_dual(script, out_dir / "t1_static", bg_image=bg_image, brand_label=brand.display_name)
    png_9x16 = dual["9x16"]
    png_4x5 = dual["4x5"]
    script_json_path = out_dir / "script.json"
    script_json_path.write_text(json.dumps(script, ensure_ascii=False, indent=2), encoding="utf-8")

    qa_info = dict(video_meta)
    qa_info["tier"] = next_tier
    qa_info["visual_style"] = "photo" if next_tier == "t1_1" else "pure"
    qa_info["is_static_card"] = True
    qa_info["flux_calls"] = flux_calls
    qa_info["qa_passed"] = True
    qa_info["ai_fix_plan"] = {}
    qa_info["repair_action"] = ""
    qa_info["repair_applied_summary"] = ", ".join(applied_parts) if applied_parts else t("pipe_rep_rebuild", tier=next_tier.upper())
    qa_info.pop("preview_review", None)

    if g_token:
        up = upload_t1_static_bundle(
            access_token=g_token,
            brand_slug=brand.slug,
            title=str(script.get("title", "")),
            job_id=job_id,
            png_9x16=png_9x16,
            png_4x5=png_4x5,
            script_json=script_json_path,
            bg_image=bg_image,
        )
        qa_info["drive_file_id"] = up["drive_file_id"]
        qa_info["drive_url"] = up["drive_url"]
        qa_info["file_id_9x16"] = up["id_9x16"]
        qa_info["drive_url_9x16"] = up["url_9x16"]
        qa_info["file_id_4x5"] = up["id_4x5"]
        qa_info["drive_url_4x5"] = up["url_4x5"]
        qa_info["public_url_4x5"] = up["public_url_4x5"]
        if up.get("bg_file_id"):
            qa_info["bg_file_id"] = up["bg_file_id"]
    thumb_b64 = _extract_preview_thumb_b64(png_9x16, out_dir)
    if thumb_b64:
        qa_info["preview_thumb_b64"] = thumb_b64
    resp = send_photo_for_approval(tg_token, tg_chat, png_9x16, job_id, brand.slug, script, qa_info)
    msg_id = resp.get("result", {}).get("message_id")
    _register_job_in_worker(job_id, brand.slug, topic, voice_name, script, qa_info, msg_id, "pending_approval")
    return 0


def _run_repair_video(job_id: str, repo_root: Path, out_dir: Path) -> int:
    """Zero-waste repair: re-renders subtitles/FFmpeg using saved Drive voice + scenes (0% TTS/Gemini; optional 1-scene FLUX)."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    job = _worker_request("GET", f"/api/jobs/{job_id}")
    if not job:
        raise RuntimeError(f"Job {job_id} not found in D1 for repair")

    brand_slug = str(job.get("brand_slug") or "default")
    topic = str(job.get("topic") or "")
    voice_name = str(job.get("voice") or "Algenib")
    script = json.loads(job.get("script_json") or "{}")
    video_meta = json.loads(job.get("video_meta_json") or "{}")
    brand = load_brand(repo_root, brand_slug)
    tier_lower = str(video_meta.get("tier") or "").lower()
    if tier_lower in ("t2", "t2_1"):
        return _run_repair_carousel(job_id, repo_root, out_dir, job, script, video_meta, brand)
    if tier_lower in ("t1", "t1_1"):
        return _run_repair_t1(job_id, repo_root, out_dir, job, script, video_meta, brand)

    g_token = get_google_access_token()
    if not g_token:
        raise RuntimeError("Missing Google OAuth token for repair")

    audio_file_id = str(video_meta.get("audio_file_id") or "")
    scenes_folder_id = str(video_meta.get("scenes_folder_id") or "")
    if not scenes_folder_id or not audio_file_id:
        from core.gdrive import ensure_project_tree, list_files_in_folder, list_subfolders_in_folder, make_project_folder_name
        tree = ensure_project_tree(g_token, brand_slug)
        readable_base = make_readable_basename(str(script.get("title", "")), job_id)
        proj_folder_name = make_project_folder_name(str(script.get("title", "")), job_id)
        # Primary nested lookup: 03-SOURCES/<YYYY-MM>/<project_folder>/{voice.wav, scenes/}
        for sub in list_subfolders_in_folder(g_token, tree["sources_month"]):
            if str(sub.get("name") or "") == proj_folder_name and sub.get("id"):
                if not audio_file_id:
                    for f in list_files_in_folder(g_token, str(sub["id"])):
                        if str(f.get("name") or "") in ("voice.wav", f"{readable_base}.wav"):
                            audio_file_id = str(f.get("id") or "")
                            break
                if not scenes_folder_id:
                    for ch in list_subfolders_in_folder(g_token, str(sub["id"])):
                        if str(ch.get("name") or "").lower() == "scenes":
                            scenes_folder_id = str(ch.get("id") or "")
                            break
                break
        # Legacy flat fallback
        if not scenes_folder_id or not audio_file_id:
            src_files = list_files_in_folder(g_token, tree["sources_month"])
            for sf in src_files:
                nm = str(sf.get("name") or "")
                if not scenes_folder_id and nm == f"{readable_base} [Scenes]":
                    scenes_folder_id = str(sf.get("id") or "")
                if not audio_file_id and nm == f"{readable_base}.wav":
                    audio_file_id = str(sf.get("id") or "")
        # Fallback: also check flow-inbox/<job_id> for T5 jobs
        if not scenes_folder_id and str(video_meta.get("tier") or "").lower() == "t5":
            from core.gdrive import ensure_flow_inbox_folder
            fi = ensure_flow_inbox_folder(g_token, brand_slug, job_id)
            if fi and fi.get("id"):
                scenes_folder_id = str(fi["id"])

    ai_fix_plan = video_meta.get("ai_fix_plan") or {}
    applied_parts: list[str] = []

    # 1. Surgical title fix
    ai_title_fix = str(ai_fix_plan.get("title_fix") or "").strip()
    if ai_title_fix:
        script["title"] = ai_title_fix
        applied_parts.append(t("pipe_rep_title"))
        print(f"[pipeline] AI-fix updated title -> {ai_title_fix}", flush=True)

    # 2. Surgical beat narration fixes (touch ONLY flagged beats)
    ai_beat_fixes = list(ai_fix_plan.get("beat_fixes") or [])[:4]
    repaired_beat_nums: list[str] = []
    if ai_beat_fixes:
        beats = list(script.get("beats") or [])
        for bfx in ai_beat_fixes:
            if not isinstance(bfx, dict):
                continue
            try:
                bidx = int(bfx.get("scene_idx") or 0)
            except Exception:
                continue
            new_narr = str(bfx.get("narration") or "").strip()
            if 1 <= bidx <= len(beats) and new_narr:
                beats[bidx - 1]["narration"] = new_narr
                if bidx == 1:
                    script["hook"] = new_narr
                repaired_beat_nums.append(f"#{bidx}")
        if repaired_beat_nums:
            script["beats"] = beats
            applied_parts.append(t("pipe_rep_beat_text", nums=", ".join(repaired_beat_nums)))
            print(f"[pipeline] AI-fix updated narration beats {repaired_beat_nums}", flush=True)

    # 3. Surgical voice delivery style fix
    ai_voice_style = str(ai_fix_plan.get("voice_style") or "").strip()
    repair_voice_name = str(video_meta.get("repair_voice_name") or "").strip()
    repair_voice_style = str(video_meta.get("repair_voice_style") or "").strip() or ai_voice_style
    need_revoice = bool(repair_voice_name or repair_voice_style or repaired_beat_nums)
    need_old_audio = not need_revoice
    if not scenes_folder_id or (need_old_audio and not audio_file_id):
        send_alert(
            tg_token,
            tg_chat,
            t("pipe_no_scenes", job_id=job_id),
        )
        return 1

    audio_wav = out_dir / f"{job_id}_voice.wav"
    scene_media = download_folder_media(g_token, scenes_folder_id, out_dir / "scenes")
    if not scene_media:
        raise RuntimeError("No saved scenes for repair")
    revoiced = False
    if need_revoice:
        gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
        if not gemini_key:
            raise RuntimeError("Missing GEMINI_API_KEY for voice repair")
        narration_text = " ".join(
            str(b.get("narration", "")).strip() for b in (script.get("beats") or []) if str(b.get("narration", "")).strip()
        )
        voice_name, effective_style = resolve_voice_and_style(
            script,
            fallback_voice=voice_name,
            voice_override=repair_voice_name,
            style_override=repair_voice_style,
        )
        if ai_voice_style:
            vc = dict(script.get("voice_cast") or {})
            vc["voice_style"] = ai_voice_style
            script["voice_cast"] = vc
            applied_parts.append(t("pipe_rep_voice_style"))
        elif repair_voice_name or repair_voice_style:
            applied_parts.append(t("pipe_rep_voice"))
        _, duration = synthesize_voiceover(gemini_key, narration_text, voice_name, audio_wav, voice_style=effective_style)
        revoiced = True
        print(f"[pipeline] Re-voiced job {job_id} -> voice={voice_name} ({duration:.2f}s) using saved scenes.", flush=True)
    else:
        download_file(g_token, audio_file_id, audio_wav)
        duration = probe_duration(audio_wav)

    ai_scene_fixes = list(ai_fix_plan.get("scene_fixes") or [])[:4]
    ai_scenes_repaired = 0
    repaired_scene_nums: list[str] = []
    if ai_scene_fixes:
        beats = list(script.get("beats") or [])
        for fx in ai_scene_fixes:
            if not isinstance(fx, dict):
                continue
            try:
                sidx = int(fx.get("scene_idx") or 0)
            except Exception:
                continue
            vprompt = str(fx.get("visual_prompt") or "").strip()
            if sidx >= 1 and sidx <= len(beats):
                if vprompt:
                    beats[sidx - 1]["visual_prompt"] = vprompt
                eff_prompt = str(beats[sidx - 1].get("visual_prompt") or "").strip() or f"Atmospheric neo-noir silhouette scene {sidx}, no frontal face"
                new_scene_path = out_dir / "scenes" / f"scene_{sidx:02d}.jpg"
                try:
                    regenerate_single_scene(eff_prompt, new_scene_path)
                    if sidx <= len(scene_media):
                        scene_media[sidx - 1] = new_scene_path
                    else:
                        scene_media.append(new_scene_path)
                    try:
                        upsert_file_in_folder(g_token, new_scene_path, scenes_folder_id, f"scene_{sidx:02d}.jpg", "image/jpeg")
                    except Exception as exc:
                        print(f"[pipeline] AI-fix scene upload warning: {exc}", flush=True)
                    ai_scenes_repaired += 1
                    repaired_scene_nums.append(f"#{sidx}")
                    print(f"[pipeline] AI-fix repaired scene #{sidx}", flush=True)
                except Exception as exc:
                    print(f"[pipeline] AI-fix scene #{sidx} FLUX warning (keeping saved scene): {exc}", flush=True)
        script["beats"] = beats
        if repaired_scene_nums:
            applied_parts.append(t("pipe_rep_scenes", nums=", ".join(repaired_scene_nums)))

    repair_idx = int(video_meta.get("repair_scene_idx") or 0)
    if repair_idx >= 1:
        beats = list(script.get("beats") or [])
        if repair_idx <= len(beats):
            prompt = str(beats[repair_idx - 1].get("visual_prompt") or "").strip() or (
                f"Atmospheric moody cinematic editorial visual for scene {repair_idx}"
            )
            new_scene_path = out_dir / "scenes" / f"scene_{repair_idx:02d}.jpg"
            regenerate_single_scene(prompt, new_scene_path)
            if repair_idx <= len(scene_media):
                scene_media[repair_idx - 1] = new_scene_path
            else:
                scene_media.append(new_scene_path)
            try:
                upsert_file_in_folder(g_token, new_scene_path, scenes_folder_id, f"scene_{repair_idx:02d}.jpg", "image/jpeg")
            except Exception as exc:
                print(f"[pipeline] Updated scene upload warning: {exc}", flush=True)
            print(f"[pipeline] Repaired single scene #{repair_idx} (60 Neurons).", flush=True)

    mood = str(script.get("music_mood") or "dark")
    prev_track = "" if ai_fix_plan.get("remix_music") else str(video_meta.get("music_track") or "")
    vol_pct = int(video_meta.get("music_volume_pct") or 10)
    try:
        vol_delta = int(ai_fix_plan.get("music_volume_delta") or 0)
        if vol_delta:
            vol_pct = max(4, min(22, vol_pct + vol_delta))
            print(f"[pipeline] AI-fix adjusted music volume delta={vol_delta:+d}% -> {vol_pct}%", flush=True)
    except Exception:
        pass
    drive_music_path: Path | None = None
    try:
        drive_music_path, _ = pick_and_download_drive_music(
            access_token=g_token,
            brand_slug=brand_slug,
            mood=mood,
            dest_dir=out_dir / "bg_music",
            preferred_name=prev_track,
        )
    except Exception as exc:
        print(f"[pipeline] Repair music lookup warning: {exc}", flush=True)

    tier = str(video_meta.get("tier") or "t4").lower()
    readable_name = make_readable_basename(str(script.get("title", "")), job_id)
    output_mp4 = out_dir / f"{readable_name}.mp4"
    output_clean_mp4 = out_dir / f"{readable_name} [TikTok-NoMusic].mp4"
    script_json_path = out_dir / "script.json"
    script_json_path.write_text(json.dumps(script, ensure_ascii=False, indent=2), encoding="utf-8")

    sfx_map, sfx_files = _prepare_sound_design_assets(g_token, brand_slug, script, out_dir / "sfx")
    repair_turns = video_meta.get("dialogue_turns") if (tier == "t4" and isinstance(video_meta.get("dialogue_turns"), list)) else None
    qa_info, output_clean_mp4, _ = render_hybrid_videos(
        audio_wav=audio_wav,
        output_music_mp4=output_mp4,
        output_clean_mp4=output_clean_mp4,
        brand_label=_brand_watermark_label(brand),
        brand_language=brand.language,
        script=script,
        duration=duration,
        repo_root=repo_root,
        allow_whisper=True,
        bg_music_override=drive_music_path,
        scene_images=scene_media,
        cinematic_grade=(tier in ("t3", "t4", "t5")),
        t5_cinema_mode=(tier == "t5"),
        cinema_cut_sheet=(tier in ("t3", "t4", "t5")),
        turn_segments=repair_turns,
        music_volume=vol_pct / 100.0,
        sfx_hook=sfx_map.get("hook"),
        sfx_whoosh=sfx_map.get("whoosh"),
        sound_design=script.get("sound_design") if isinstance(script.get("sound_design"), dict) else None,
        sfx_files=sfx_files,
    )
    qa_info["readable_filename"] = output_mp4.name
    qa_info["tier"] = tier
    qa_info["scene_count"] = len(scene_media)
    qa_info["music_volume_pct"] = vol_pct
    if revoiced:
        try:
            new_audio_id = upsert_file_in_folder(
                g_token, audio_wav, video_meta.get("sources_folder_id") or scenes_folder_id, f"{readable_name}.wav", "audio/wav"
            ).get("id", "")
            if new_audio_id:
                audio_file_id = new_audio_id
        except Exception as exc:
            print(f"[pipeline] Re-voiced WAV upload warning: {exc}", flush=True)
    qa_info["audio_file_id"] = audio_file_id
    qa_info["scenes_folder_id"] = scenes_folder_id
    qa_info["voice_label"] = voice_display_label(voice_name)
    if ai_fix_plan.get("remix_music"):
        applied_parts.append(t("pipe_rep_new_track"))
    elif int(ai_fix_plan.get("music_volume_delta") or 0) != 0:
        applied_parts.append(t("pipe_rep_music_vol", delta=int(ai_fix_plan.get("music_volume_delta") or 0)))
    if repair_idx >= 1:
        applied_parts.append(t("pipe_rep_scenes", nums=f"#{repair_idx}"))
    qa_info["tts_calls"] = int(video_meta.get("tts_calls") or 1) + (1 if revoiced else 0)
    qa_info["flux_calls"] = int(video_meta.get("flux_calls") or len(scene_media)) + ai_scenes_repaired + (1 if int(video_meta.get("repair_scene_idx") or 0) > 0 else 0)
    qa_info["repair_scene_idx"] = 0
    qa_info["repair_voice_name"] = ""
    qa_info["repair_voice_style"] = ""
    qa_info["ai_fix_plan"] = {}
    qa_info["repair_applied_summary"] = "; ".join(applied_parts) if applied_parts else t("pipe_rep_edit")

    drive_info = upload_job_bundle(
        access_token=g_token,
        brand_slug=brand.slug,
        title=str(script.get("title", "")),
        job_id=job_id,
        master_mp4=output_mp4,
        tiktok_clean_mp4=output_clean_mp4,
        subtitles_ass=output_clean_mp4.with_suffix(".ass"),
        script_json=script_json_path,
    )
    qa_info["drive_file_id"] = drive_info["id"]
    qa_info["drive_url"] = drive_info["webViewLink"]
    if drive_info.get("tiktok_id"):
        qa_info["tiktok_file_id"] = drive_info["tiktok_id"]
    if drive_info.get("tiktok_webViewLink"):
        qa_info["tiktok_drive_url"] = drive_info["tiktok_webViewLink"]
    if drive_info.get("project_folder_id"):
        qa_info["masters_folder_id"] = drive_info["project_folder_id"]
    if drive_info.get("subtitles_file_id"):
        qa_info["subtitles_file_id"] = drive_info["subtitles_file_id"]
    thumb_b64 = _extract_preview_thumb_b64(output_mp4, out_dir)
    if thumb_b64:
        qa_info["preview_thumb_b64"] = thumb_b64
        qa_info.pop("preview_photo_file_id", None)

    resp = send_video_for_approval(tg_token, tg_chat, output_mp4, job_id, brand.slug, script, qa_info)
    msg_id = resp.get("result", {}).get("message_id")
    _register_job_in_worker(job_id, brand.slug, topic, voice_name, script, qa_info, msg_id, "pending_approval")
    return 0


def _ensure_brand_fonts(g_token: str | None, brand_slug: str) -> None:
    """Downloads brand TTF/OTF fonts from Drive into ~/.local/share/fonts and refreshes fontconfig cache."""
    if not g_token or not brand_slug:
        return
    try:
        fonts_dir = Path.home() / ".local" / "share" / "fonts"
        fonts = download_brand_fonts(g_token, brand_slug, fonts_dir)
        if fonts:
            print(f"[pipeline] Loaded {len(fonts)} custom brand fonts from Drive: {[f.name for f in fonts]}", flush=True)
            try:
                subprocess.run(["fc-cache", "-f", str(fonts_dir)], capture_output=True, timeout=15)
            except Exception:
                pass
    except Exception as exc:
        print(f"[pipeline] Custom brand font check skipped: {exc}", flush=True)


def _run_review_preview(job_id: str, out_dir: Path) -> int:
    """On-demand AI Council preview review (triggered by AI Review button)."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not (tg_token and tg_chat and gemini_key):
        raise RuntimeError("Missing TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID / GEMINI_API_KEY")

    existing = _worker_request("GET", f"/api/jobs/{job_id}")
    if not existing:
        send_alert(tg_token, tg_chat, t("pipe_job_not_found", job_id=job_id))
        return 1

    brand_slug = str(existing.get("brand_slug") or "default")
    topic = str(existing.get("topic") or "")
    voice_name = str(existing.get("voice") or "Algenib")
    script = json.loads(existing.get("script_json") or "{}")
    video_meta = json.loads(existing.get("video_meta_json") or "{}")
    tier = str(video_meta.get("tier") or "t4").lower()

    repo_root = Path(__file__).resolve().parent.parent
    brand = load_brand(repo_root, brand_slug)
    g_token = get_google_access_token()
    if not g_token:
        send_alert(tg_token, tg_chat, t("pipe_no_drive_token"))
        return 1

    media_paths: list[Path] = []
    is_static_t1 = tier in ("t1", "t1_1") and bool(video_meta.get("is_static_card") or video_meta.get("file_id_9x16"))
    is_video = tier not in ("t2", "t2_1") and not is_static_t1
    review_dir = out_dir / "review_media"
    review_dir.mkdir(parents=True, exist_ok=True)

    if is_static_t1:
        fid9 = str(video_meta.get("file_id_9x16") or video_meta.get("drive_file_id") or "").strip()
        if fid9:
            dest = review_dir / f"{job_id}_card_9x16.png"
            download_file(g_token, fid9, dest)
            media_paths = [dest]
    elif not is_video:
        folder_id = str(video_meta.get("carousel_folder_id") or video_meta.get("drive_file_id") or "").strip()
        file_ids = list(video_meta.get("carousel_file_ids") or [])
        if folder_id:
            try:
                media_paths = sorted(download_folder_media(g_token, folder_id, review_dir), key=lambda p: p.name)
            except Exception as exc:
                print(f"[pipeline] review_preview folder download warning: {exc}", flush=True)
        if not media_paths and file_ids:
            for idx, fid in enumerate(file_ids[:10], start=1):
                dest = review_dir / f"slide_{idx:02d}.png"
                download_file(g_token, str(fid), dest)
                media_paths.append(dest)
    else:
        drive_file_id = str(video_meta.get("drive_file_id") or "").strip()
        ass_path: Path | None = None
        if drive_file_id:
            mp4_path = review_dir / f"{job_id}_preview.mp4"
            download_file(g_token, drive_file_id, mp4_path)
            media_paths = [mp4_path]
        sub_file_id = str(video_meta.get("subtitles_file_id") or "").strip()
        if sub_file_id:
            try:
                ass_dest = review_dir / f"{job_id}_subtitles.ass"
                download_file(g_token, sub_file_id, ass_dest)
                if ass_dest.is_file():
                    ass_path = ass_dest
            except Exception:
                ass_path = None

    if not media_paths:
        send_alert(tg_token, tg_chat, t("pipe_dl_preview_fail", job_id=job_id))
        return 1

    rev = review_rendered_preview(
        gemini_key,
        media_paths,
        script,
        brand,
        is_video=is_video,
        tier=tier,
        duration=float(video_meta.get("duration") or 0.0),
        subtitle_method=str(video_meta.get("subtitle_method") or ""),
        ass_path=ass_path if is_video else None,
    )
    if not rev or rev.get("score") is None:
        send_alert(tg_token, tg_chat, t("pipe_review_fail", job_id=job_id))
        return 1

    saved = _worker_request("POST", f"/api/jobs/{job_id}/preview-review", {
        "brand_slug": brand_slug, "review": rev,
        "expected_script": existing.get("script_json"),
        "expected_meta": existing.get("video_meta_json"),
    })
    if not saved or not saved.get("ok"):
        raise RuntimeError("Preview changed or review was not saved. Reload the current job.")
    send_preview_review_report(
        bot_token=tg_token,
        chat_id=tg_chat,
        job_id=job_id,
        brand_slug=brand_slug,
        tier=tier,
        title=str(script.get("title") or topic or job_id),
        review=rev,
    )
    print(f"[pipeline] On-demand AI preview review sent for {job_id}: score={rev.get('score')}", flush=True)
    return 0


def _ensure_full_script(
    job_id: str,
    brand: Any,
    topic: str,
    mode: str,
    tier: str,
    dry_run: bool,
    out_dir: Path,
    existing: dict | None = None,
    drive_token: str | None = None,
) -> tuple[dict, str, Path | None, float]:
    """Loads existing pitch/script from D1 and expands fast Worker pitches into full scripts when needed."""
    if dry_run:
        script, wav_path, duration = _create_dry_run_fixture(out_dir)
        return script, topic or script["title"], wav_path, duration

    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    existing_script: dict | None = None
    if mode in ("render", "t4_kit", "t4_assemble", "t5_kit", "t5_assemble"):
        if existing and existing.get("script_json"):
            existing_script = json.loads(existing["script_json"])
            topic = topic or str(existing.get("topic") or "")
            print(f"[pipeline] Loaded existing script/pitch from D1 for job {job_id}", flush=True)

    # Check if we already have a complete script with beats (not just a lightweight Worker pitch)
    min_beats = 9 if tier == "t5" else (7 if tier == "t4" else (6 if tier == "t3" else 3))
    min_words = 105 if tier == "t5" else (55 if tier == "t4" else (42 if tier == "t3" else 20))
    existing_beats = existing_script.get("beats") if isinstance(existing_script, dict) else None
    existing_wc = len(" ".join(str(b.get("narration", "")) for b in (existing_beats or [])).split())
    needs_bible = tier == "t5" and not isinstance((existing_script or {}).get("visual_bible"), dict)
    needs_dialogue = tier == "t4" and not isinstance((existing_script or {}).get("dialogue_cast"), dict)
    needs_t3_dir = tier == "t3" and isinstance(existing_beats, list) and not any(b.get("camera_move") for b in existing_beats)
    has_beats = bool(
        isinstance(existing_beats, list)
        and len(existing_beats) >= min_beats
        and existing_wc >= min_words
        and not needs_bible
        and not needs_dialogue
        and not needs_t3_dir
    )
    if existing_script and has_beats:
        return existing_script, topic, None, 0.0

    if not gemini_key:
        raise RuntimeError("Missing required environment variable: GEMINI_API_KEY")

    approved_pitch = existing_script if existing_script else None
    sfx_catalog: list[str] = []
    if not dry_run:
        try:
            g_tok_sfx = drive_token
            if g_tok_sfx:
                sfx_catalog = [f["name"] for f in list_drive_sfx_catalog(g_tok_sfx, brand.slug) if f.get("name")]
                if sfx_catalog:
                    print(f"[pipeline] Loaded {len(sfx_catalog)} SFX/ambience assets for AI Sound Design: {sfx_catalog}", flush=True)
        except Exception as exc:
            print(f"[pipeline] SFX catalog lookup skipped: {exc}", flush=True)
    script = generate_script(gemini_key, brand, topic or brand.display_name or "featured topic", approved_pitch=approved_pitch, tier=tier, sfx_catalog=sfx_catalog)
    script = critique_and_refine_script(gemini_key, script, brand, tier=tier)
    return script, topic or str(script.get("title") or brand.display_name or "featured topic"), None, 0.0


def _prepare_sound_design_assets(
    g_token: str,
    brand_slug: str,
    script: dict[str, Any],
    dest_dir: Path,
) -> tuple[dict[str, Path | None], dict[str, Path]]:
    """Downloads AI-selected sound_design assets from 04-MUSIC/sfx/ (or falls back to classic hook/whoosh SFX)."""
    if not g_token:
        return {"hook": None, "whoosh": None}, {}
    sd = script.get("sound_design") if isinstance(script.get("sound_design"), dict) else {}
    wanted: list[str] = []
    amb = str(sd.get("ambient_bed") or "").strip()
    if amb:
        wanted.append(amb)
    for cue in (sd.get("sfx_cues") or [])[:3]:
        if isinstance(cue, dict) and str(cue.get("file") or "").strip():
            wanted.append(str(cue["file"]).strip())
    sfx_files: dict[str, Path] = {}
    if wanted:
        sfx_files = download_drive_sfx_by_names(g_token, brand_slug, wanted, dest_dir)
    sfx_map = {"hook": None, "whoosh": None} if sfx_files else download_drive_sfx(g_token, brand_slug, dest_dir)
    return sfx_map, sfx_files


def _run_d1_backup(out_dir: Path, silent: bool = False, cleanup_mode: str = "skip") -> int:
    """Verify a redacted application export locally and after upload to Drive."""
    import tempfile

    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()

    def fetch(table, offset, limit):
        query = urllib.parse.urlencode({"table": table, "offset": offset, "limit": limit})
        return _worker_request("GET", f"/api/backup/export?{query}") or {}

    payload = d1_backup.collect(fetch)
    check = d1_backup.verify(payload)
    total_rows = check["rows"]
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H%M%S%fZ")
    out_path = out_dir / f"d1-backup-{stamp}.json"
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    g_token = get_google_access_token()
    if not g_token:
        raise RuntimeError("Missing Google OAuth token for D1 backup upload")
    uploaded = upload_d1_backup(g_token, out_path)
    if not uploaded.get("id"):
        raise RuntimeError("Drive did not acknowledge the backup")
    with tempfile.TemporaryDirectory() as tmp:
        copy = download_file(g_token, uploaded["id"], Path(tmp) / "verify.json")
        if copy.read_bytes() != out_path.read_bytes():
            raise RuntimeError("Drive backup read-back mismatch")
    print(f"[backup] Verified {total_rows} rows, {check['unmatched_slots']} unmatched slots.", flush=True)
    if check["unmatched_slots"]:
        raise RuntimeError("Calendar contains missing or mismatched job references. Cleanup blocked.")

    # Hygiene (v6.5.2): revoke stale public 'anyone' PNG permissions on archived/deleted jobs with no active calendar slots
    try:
        tables = payload.get("tables") if isinstance(payload.get("tables"), dict) else {}
        slots_b = tables.get("calendar_slots") or []
        jobs_b = tables.get("jobs") or []
        active_job_ids = {
            str(s.get("job_id") or "").strip()
            for s in slots_b
            if str(s.get("status") or "").lower() in ("ready", "dispatched", "publishing", "draft") and s.get("job_id")
        }
        stale_fids: list[str] = []
        seen_fids: set[str] = set()
        for jb in jobs_b:
            jid_b = str(jb.get("job_id") or "").strip()
            if str(jb.get("status") or "").lower() not in ("archived", "deleted") or jid_b in active_job_ids:
                continue
            try:
                jm = json.loads(jb.get("video_meta_json") or "{}")
            except Exception:
                jm = {}
            cands: list[str] = []
            if jm.get("file_id_4x5"):
                cands.append(str(jm["file_id_4x5"]).strip())
            for cfid in (jm.get("carousel_file_ids") or []):
                if cfid:
                    cands.append(str(cfid).strip())
            for u in ([jm.get("public_url_4x5")] + list(jm.get("public_urls_4x5") or [])):
                if not u:
                    continue
                qs = urllib.parse.parse_qs(urllib.parse.urlparse(str(u)).query)
                if qs.get("id"):
                    cands.append(str(qs["id"][0]).strip())
            for fid_c in cands:
                if fid_c and fid_c not in seen_fids:
                    seen_fids.add(fid_c)
                    stale_fids.append(fid_c)
        revoked_total = 0
        for fid_c in stale_fids[:25]:
            revoked_total += revoke_anyone_permissions(g_token, fid_c)
        if revoked_total:
            print(f"[backup] Revoked {revoked_total} stale public PNG Drive permissions.", flush=True)
    except Exception as perm_exc:
        print(f"[backup] Stale PNG permission cleanup skipped/warn: {perm_exc}", flush=True)
    # Safe Drive Auto-Cleanup (v6.5.3): only 03-SOURCES, 05-FLOW-INBOX, _SYSTEM/archive (never 02-MASTERS)
    if cleanup_mode in ("dry_run", "apply"):
        try:
            is_dry = cleanup_mode != "apply"
            creport = run_drive_cleanup(
                g_token,
                payload,
                cooldown_days=7,
                keep_archive_zips=3,
                dry_run=is_dry,
            )
            print(
                f"[backup] Drive cleanup ({cleanup_mode}): candidates={creport['total_candidates']} "
                f"trashed={creport['trashed_count']} sources={len(creport['sources_candidates'])} "
                f"flow={len(creport['flow_candidates'])} zips={len(creport['archive_zip_candidates'])} "
                f"protected={creport['protected_active_count']} open_slots={creport['skipped_open_slots_count']} "
                f"cooldown={creport['skipped_cooldown_count']}",
                flush=True,
            )
            for it in (creport["sources_candidates"] + creport["flow_candidates"] + creport["archive_zip_candidates"])[:30]:
                print(f"[backup]   candidate: {it['name']}", flush=True)
            if tg_token and tg_chat and (is_dry or not silent or creport["trashed_count"] > 0):
                send_alert(tg_token, tg_chat, format_cleanup_report_html(creport), parse_mode="HTML")
        except Exception as clean_exc:
            print(f"[backup] Drive auto-cleanup warning (non-fatal): {clean_exc}", flush=True)

    if tg_token and tg_chat and not silent:
        link = uploaded.get("webViewLink") or ""
        link_txt = t("pipe_open_drive", url=link) if link else ""
        send_alert(
            tg_token,
            tg_chat,
            t("pipe_backup_saved", name=uploaded.get("name"), rows=total_rows, link=link_txt),
            parse_mode="HTML",
        )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Run MediaLoop OS Pipeline.")
    parser.add_argument("--brand", default="default", help="Brand folder slug under brands/")
    parser.add_argument("--topic", default="", help="Topic or angle for the content")
    parser.add_argument("--voice", default="", help="Optional Gemini TTS voice override")
    parser.add_argument("--job-id", default="", help="Optional job ID from Cloudflare Worker")
    parser.add_argument(
        "--mode",
        default="full",
        choices=("pitch", "render", "remix_music", "repair", "review_preview", "t4_kit", "t4_assemble", "t5_kit", "t5_assemble", "sync_brands", "sync_analytics", "sync_competitors", "discover_competitors", "weekly_strategy", "breakout_hunter", "breakout_council", "agent_report", "d1_backup", "full"),
        help="Execution stage",
    )
    parser.add_argument(
        "--tier",
        default="t3",
        choices=("t1", "t1_1", "t2", "t2_1", "t3", "t4", "t5"),
        help="Production tier: t1 (static card 9s), t2 (carousel), t3 (auto-video), t5 (Google Flow)",
    )
    parser.add_argument("--output-dir", default="build", help="Directory for output artifacts")
    parser.add_argument("--dry-run", action="store_true", help="Run offline render & QA test without API calls")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    out_dir = (repo_root / args.output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    raw_job_id = args.job_id.strip().strip(".")
    job_id = raw_job_id or datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    mode = args.mode.strip() or "full"
    tier = (args.tier.strip() or "t3").lower()
    if mode in ("t4_kit", "t4_assemble"):
        tier = "t4"
    elif mode in ("t5_kit", "t5_assemble"):
        tier = "t5"

    if args.dry_run and mode not in ("full", "render", "pitch", "t4_kit", "t5_kit", "t4_assemble", "t5_assemble", "d1_backup"):
        raise RuntimeError("Offline dry run is unavailable for this operation")
    if mode == "sync_brands":
        return _run_sync_brands()
    if mode == "d1_backup":
        if args.dry_run:
            return 0
        t_low = str(args.topic or "").strip().lower()
        c_mode = "apply" if t_low in ("weekly_d1_backup", "d1_backup_cleanup_apply") else ("dry_run" if t_low == "d1_backup_cleanup_dry_run" else "skip")
        return _run_d1_backup(out_dir, silent=(t_low == "weekly_d1_backup"), cleanup_mode=c_mode)
    if mode == "sync_analytics":
        return run_sync_analytics(args.brand, silent=(str(args.topic or "").strip() == "sync_analytics_cron"))
    if mode == "sync_competitors":
        return run_sync_competitors(args.brand)
    if mode == "discover_competitors":
        return run_discover_competitors(args.brand)
    if mode == "weekly_strategy":
        return run_weekly_strategy(args.brand, silent=(str(args.topic or "").strip() == "weekly_strategy_cron"))
    if mode == "breakout_hunter":
        return run_breakout_hunter(args.brand)
    if mode == "breakout_council":
        return run_breakout_council(args.brand, args.topic)
    if mode == "agent_report":
        return run_single_agent(args.brand, args.topic)
    if mode == "review_preview":
        return _run_review_preview(job_id, out_dir)
    if mode == "remix_music":
        return _run_remix_music(job_id, out_dir)
    if mode == "repair":
        return _run_repair_video(job_id, repo_root, out_dir)

    existing = None
    metadata = {}
    g_token = None
    if not args.dry_run:
        for name in ("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "WORKER_URL", "WORKER_API_SECRET"):
            if not os.environ.get(name, "").strip():
                raise RuntimeError(f"Missing production setting: {name}")
        if raw_job_id and mode in ("render", "t4_kit", "t5_kit", "t4_assemble", "t5_assemble", "full"):
            existing = _worker_request("GET", f"/api/jobs/{job_id}")
            if not existing or existing.get("brand_slug") != args.brand:
                raise RuntimeError("Could not verify source job and brand before generation")
            if existing.get("status") in {"vaulted", "scheduled", "publishing", "published", "archived", "deleted", "skipped"}:
                raise RuntimeError("Source job no longer available for production")
            if existing.get("status") == "pending_approval":
                raise RuntimeError("Preview already awaiting approval")
            try:
                metadata = json.loads(existing.get("video_meta_json") or "{}")
            except (ValueError, TypeError) as error:
                raise RuntimeError("Invalid production metadata") from error
            if not isinstance(metadata, dict) or not isinstance(metadata.get("_stage1", {}), dict):
                raise RuntimeError("Invalid production metadata")
            if tier in ("t1", "t2"):
                if metadata.get("tier") == tier+"_1" or metadata.get("visual_style") == "photo":
                    tier += "_1"
        if mode != "pitch":
            g_token = get_google_access_token()
            if not g_token:
                raise RuntimeError("Missing Drive token before production")
    brand = (BrandKnowledge(args.brand, "en", "Algenib", {}) if args.dry_run
             else load_brand(repo_root, args.brand))
    if g_token:
        _ensure_brand_fonts(g_token, args.brand)
    voice_name = args.voice.strip() or brand.default_voice
    topic = args.topic.strip()
    print(f"[pipeline] Job {job_id} | mode={mode} | tier={tier} | brand={brand.slug} | voice={voice_name}", flush=True)

    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    script_json_path = out_dir / "script.json"

    # A pitch creates a proposal without media, even when it has a reserved job ID.
    enabled = mode != "pitch" and (existing or {}).get("production_protocol") == 1
    saved = metadata.get("_stage1", {}) if enabled else {}
    ticket = topic.removeprefix("resume:") if topic.startswith("resume:") else None
    if saved or ticket is not None:
        if not saved or not ticket or saved.get("ticket") != ticket:
            raise RuntimeError("Expired production retry")
        topic = existing.get("topic") or ""
    scene_media: list[Path] = []
    if not args.dry_run:
        if mode in ("t4_assemble", "t5_assemble") and not saved.get("media"):
            if not g_token:
                raise RuntimeError(f"Missing Google OAuth token for {tier.upper()} assembly")
            scene_media = download_flow_inbox_media(g_token, brand.slug, job_id, out_dir / "flow_assets")
            if not scene_media:
                lbl_btn = t("pipe_btn_t4_assemble") if tier == "t4" else t("pipe_btn_t5_assemble")
                send_alert(
                    tg_token,
                    tg_chat,
                    t("pipe_flow_empty", brand=args.brand, job_id=job_id, btn=lbl_btn),
                    parse_mode="HTML",
                )
                return 1
            print(f"[pipeline] {tier.upper()} downloaded {len(scene_media)} Flow assets from Drive.", flush=True)
    elif tier in ("t3", "t4", "t5"):
        # Exercise the real scene compositor with a local test pattern.
        from PIL import Image
        pattern = out_dir / "test-pattern.png"
        Image.linear_gradient("L").resize((540, 960)).convert("RGB").save(pattern)
        scene_media = [pattern] * 3
    import uuid
    run = uuid.uuid4().hex

    def checkpoint(step, **data):
        if not enabled:
            return
        result = _worker_request("POST", f"/api/jobs/{job_id}/production",
                                 dict(run=run, brand=brand.slug, step=step, **data))
        if not result or not result.get("ok"):
            if step == "finish":
                row = _worker_request("GET", f"/api/jobs/{job_id}") or {}
                status = "waiting_flow_assets" if mode.endswith("_kit") else "pending_approval"
                if (data["mid"] and row.get("telegram_message_id") == data["mid"]
                        and row.get("brand_slug") == brand.slug and row.get("status") == status):
                    return
            raise RuntimeError(f"Production checkpoint rejected at {step}")

    if enabled:
        checkpoint("start", tier=tier, mode=mode, ticket=ticket, updated=existing.get("updated_at"),
                   expected_meta=existing.get("video_meta_json"), expected_script=existing.get("script_json"))
    try:
        result = _produce(args, job_id, brand, topic, mode, tier, voice_name, repo_root, out_dir,
                          existing, g_token, tg_token, tg_chat, script_json_path, scene_media,
                          saved, checkpoint, enabled)
    except Exception:
        try:
            checkpoint("failed")
        except Exception:
            print("[pipeline] Failure checkpoint unavailable or superseded.", flush=True)
        raise
    if result:
        checkpoint("failed")
    return result


def _produce(args, job_id, brand, topic, mode, tier, voice_name, repo_root, out_dir,
             existing, g_token, tg_token, tg_chat, script_json_path, scene_media,
             saved, checkpoint, enabled):
    def register(job_id, brand_slug, topic, voice, script, video_meta, telegram_message_id, status):
        if enabled:
            checkpoint("finish", mid=telegram_message_id)
        else:
            _register_job_in_worker(job_id, brand_slug, topic, voice, script, video_meta,
                                    telegram_message_id, status)

    if saved.get("script"):
        script = json.loads(existing["script_json"])
        audio_wav, duration = None, 0.0
    else:
        script, topic, audio_wav, duration = _ensure_full_script(
            job_id, brand, topic, mode, tier, args.dry_run, out_dir, existing, g_token)
    script_json_path.write_text(json.dumps(script, ensure_ascii=False, indent=2), encoding="utf-8")

    if not script.get("qa_passed", True):
        reason = script.get("loop_interruption_reason") or script.get("qa_notes") or "Editorial QA failed"
        print(f"[pipeline] LOOP INTERRUPTED: {reason}", flush=True)
        try:
            w_url = os.environ.get("WORKER_URL", "").strip().rstrip("/")
            w_sec = os.environ.get("WORKER_API_SECRET", "").strip()
            if w_url and w_sec:
                ireq = urllib.request.Request(
                    f"{w_url}/api/interruptions",
                    data=json.dumps({"brand_slug": brand.slug, "job_id": job_id, "rule_number": 1, "reason": str(reason)[:380]}).encode("utf-8"),
                    method="POST",
                    headers={"X-Worker-Secret": w_sec, "Content-Type": "application/json", "User-Agent": "MediaLoopOS/6.5.2"},
                )
                urlopen_with_retry(ireq, timeout=15).read()
        except Exception:
            pass
        if tg_token and tg_chat:
            send_alert(tg_token, tg_chat, f"⚠️ Loop Interrupted [{brand.slug}]: {reason}")
        return 2

    if not saved.get("script"):
        checkpoint("script", script=script)
    media = saved.get("media")
    if media:
        if mode.endswith("_kit"):
            send = send_t4_dialogue_kit if tier == "t4" else send_t5_flow_kit
            params = (job_id, brand.slug, script, media["flow_folder_url"])
        else:
            if tier.startswith("t1"):
                send = send_photo_for_approval
                asset = download_file(g_token, media["file_id_9x16"], out_dir / "preview.png")
            elif tier.startswith("t2"):
                send = send_carousel_for_approval
                asset = [download_file(g_token, fid, out_dir / f"slide-{i}.png")
                         for i, fid in enumerate(media["carousel_file_ids"])]
            else:
                send = send_video_for_approval
                asset = download_file(g_token, media["drive_file_id"], out_dir / "preview.mp4")
            params = (asset, job_id, brand.slug, script, media)
        checkpoint("preview", media=media)
        response = send(tg_token, tg_chat, *params)
        checkpoint("finish", mid=response["result"]["message_id"])
        return 0

    # MODE: pitch (fallback if Worker didn't run pitch directly)
    if mode == "pitch":
        if not args.dry_run:
            resp = send_pitch_for_approval(tg_token, tg_chat, job_id, brand.slug, script)
            msg_id = resp.get("result", {}).get("message_id")
            register(
                job_id=job_id,
                brand_slug=brand.slug,
                topic=topic,
                voice=voice_name,
                script=script,
                video_meta={},
                telegram_message_id=msg_id,
                status="pending_pitch",
            )
        print(f"[pipeline] Pitch sent for approval (Job {job_id}).", flush=True)
        return 0

    # MODE: t4_kit (prepare Two-Voice Dialogue OTS/Reaction Shot List + Drive inbox folder)
    if mode == "t4_kit":
        flow_url = "https://drive.google.com/drive/my-drive"
        flow_id = ""
        if g_token:
            folder_info = ensure_flow_inbox_folder(g_token, brand.slug, job_id)
            flow_url = folder_info["webViewLink"]
            flow_id = folder_info["id"]
            sheet_path = out_dir / "DIRECTOR_SHOT_LIST.txt"
            sheet_path.write_text(format_t4_director_sheet_text(script, job_id), encoding="utf-8")
            upsert_file_in_folder(g_token, sheet_path, flow_id, "DIRECTOR_SHOT_LIST.txt", "text/plain")
        if not args.dry_run:
            checkpoint("preview", media={"tier": tier, "flow_folder_id": flow_id, "flow_folder_url": flow_url})
            resp = send_t4_dialogue_kit(tg_token, tg_chat, job_id, brand.slug, script, flow_url)
            msg_id = resp.get("result", {}).get("message_id")
            register(
                job_id=job_id,
                brand_slug=brand.slug,
                topic=topic,
                voice=voice_name,
                script=script,
                video_meta={"tier": "t4", "flow_folder_id": flow_id, "flow_folder_url": flow_url},
                telegram_message_id=msg_id,
                status="waiting_flow_assets",
            )
        print(f"[pipeline] T4 Dialogue Flow Kit sent (Job {job_id}).", flush=True)
        return 0

    # MODE: t5_kit (prepare Google Flow Shot List + Drive inbox folder)
    if mode == "t5_kit":
        flow_url = "https://drive.google.com/drive/my-drive"
        flow_id = ""
        if g_token:
            folder_info = ensure_flow_inbox_folder(g_token, brand.slug, job_id)
            flow_url = folder_info["webViewLink"]
            flow_id = folder_info["id"]
            sheet_path = out_dir / "DIRECTOR_SHOT_LIST.txt"
            sheet_path.write_text(format_t5_director_sheet_text(script, job_id), encoding="utf-8")
            upsert_file_in_folder(g_token, sheet_path, flow_id, "DIRECTOR_SHOT_LIST.txt", "text/plain")
        if not args.dry_run:
            checkpoint("preview", media={"tier": tier, "flow_folder_id": flow_id, "flow_folder_url": flow_url})
            resp = send_t5_flow_kit(tg_token, tg_chat, job_id, brand.slug, script, flow_url)
            msg_id = resp.get("result", {}).get("message_id")
            register(
                job_id=job_id,
                brand_slug=brand.slug,
                topic=topic,
                voice=voice_name,
                script=script,
                video_meta={"tier": "t5", "flow_folder_id": flow_id, "flow_folder_url": flow_url},
                telegram_message_id=msg_id,
                status="waiting_flow_assets",
            )
        print(f"[pipeline] T5 Google Flow Kit sent (Job {job_id}).", flush=True)
        return 0

    # TIER T1 / T1.1: Pure static dual-aspect PNG card (9:16 + 4:5), NO video, NO music
    if tier in ("t1", "t1_1"):
        bg_image: Path | None = None
        flux_calls = 0
        if tier == "t1_1" and not args.dry_run:
            beats = list(script.get("beats") or [])
            bg_prompt = str(beats[0].get("visual_prompt") or "").strip() if beats else ""
            if not bg_prompt:
                bg_prompt = f"Minimalist dark architectural light and shadow evoking {script.get('title', topic)}"
            bg_image = generate_noir_card_backdrop(bg_prompt, out_dir / "bg_noir.jpg")
            if bg_image:
                flux_calls = 1

        from core.cards import render_t1_dual
        dual = render_t1_dual(script, out_dir / "t1_static", bg_image=bg_image, brand_label=brand.display_name)
        png_9x16 = dual["9x16"]
        png_4x5 = dual["4x5"]
        qa_info: dict[str, Any] = {
            "tier": tier,
            "visual_style": "photo" if tier == "t1_1" else "pure",
            "is_static_card": True,
            "width": 1080,
            "height": 1920,
            "flux_calls": flux_calls,
            "qa_passed": True,
        }
        print(f"[pipeline] {tier.upper()} static dual PNG rendered (9:16 + 4:5)", flush=True)

        if not args.dry_run:
            if g_token:
                checkpoint("upload")
                up = upload_t1_static_bundle(
                    access_token=g_token,
                    brand_slug=brand.slug,
                    title=str(script.get("title", "")),
                    job_id=job_id,
                    png_9x16=png_9x16,
                    png_4x5=png_4x5,
                    script_json=script_json_path,
                    bg_image=bg_image,
                )
                qa_info["drive_file_id"] = up["drive_file_id"]
                qa_info["drive_url"] = up["drive_url"]
                qa_info["file_id_9x16"] = up["id_9x16"]
                qa_info["drive_url_9x16"] = up["url_9x16"]
                qa_info["file_id_4x5"] = up["id_4x5"]
                qa_info["drive_url_4x5"] = up["url_4x5"]
                qa_info["public_url_4x5"] = up["public_url_4x5"]
                if up.get("bg_file_id"):
                    qa_info["bg_file_id"] = up["bg_file_id"]
            thumb_b64 = _extract_preview_thumb_b64(png_9x16, out_dir)
            if thumb_b64:
                qa_info["preview_thumb_b64"] = thumb_b64
            checkpoint("preview", media=qa_info)
            resp = send_photo_for_approval(tg_token, tg_chat, png_9x16, job_id, brand.slug, script, qa_info)
            msg_id = resp.get("result", {}).get("message_id")
            register(job_id, brand.slug, topic, voice_name, script, qa_info, msg_id, "pending_approval")
        return 0

    # TIER T2 / T2.1: 5-slide golden standard Carousel (dual 4:5 + 9:16 + cover_4x5.png)
    if tier in ("t2", "t2_1"):
        bg_images: list[Path | None] | None = None
        flux_calls = 0
        if tier == "t2_1" and not args.dry_run:
            bg_images = generate_carousel_backdrops(script, out_dir / "bg_slides", count=5)
            flux_calls = sum(1 for x in bg_images if x)

        if getattr(brand, "card_labels", None):
            script["_card_labels"] = brand.card_labels
        from core.cards import render_t2_dual
        bundle = render_t2_dual(script, out_dir / "carousel", bg_images=bg_images, brand_label=brand.display_name, max_body_slides=3)
        slides_4x5 = bundle["slides_4x5"]
        slides_9x16 = bundle["slides_9x16"]
        cover_4x5 = bundle["cover_4x5"]
        qa_info = {
            "tier": tier,
            "visual_style": "photo" if tier == "t2_1" else "pure",
            "slide_count": len(slides_4x5),
            "flux_calls": flux_calls,
            "qa_passed": True,
        }
        print(f"[pipeline] {tier.upper()} Carousel rendered: {len(slides_4x5)} slides (4:5 + 9:16)", flush=True)

        if not args.dry_run:
            if g_token:
                checkpoint("upload")
                up = upload_carousel_folder(
                    g_token,
                    brand.slug,
                    str(script.get("title", "")),
                    job_id,
                    slides_4x5,
                    script_json_path,
                    slides_9x16=slides_9x16,
                    cover_4x5=cover_4x5,
                    bg_images=bg_images,
                )
                qa_info["carousel_folder_id"] = up["folder_4x5_id"]
                qa_info["carousel_drive_url"] = up["folder_url"]
                qa_info["carousel_file_ids"] = up["file_ids"]
                qa_info["carousel_file_ids_9x16"] = up["file_ids_9x16"]
                qa_info["drive_url_4x5"] = up["folder_4x5_url"]
                qa_info["drive_url_9x16"] = up["folder_9x16_url"]
                qa_info["cover_4x5_id"] = up["cover_4x5_id"]
                qa_info["cover_4x5_url"] = up["cover_4x5_url"]
                qa_info["public_urls_4x5"] = up["public_urls_4x5"]
                if up.get("bg_folder_id"):
                    qa_info["bg_folder_id"] = up["bg_folder_id"]
                qa_info["drive_file_id"] = up["folder_id"]
                qa_info["drive_url"] = up["folder_url"]
            if slides_4x5:
                thumb_b64 = _extract_preview_thumb_b64(slides_4x5[0], out_dir)
                if thumb_b64:
                    qa_info["preview_thumb_b64"] = thumb_b64
            checkpoint("preview", media=qa_info)
            resp = send_carousel_for_approval(tg_token, tg_chat, slides_4x5, job_id, brand.slug, script, qa_info)
            msg_id = resp.get("result", {}).get("message_id")
            register(job_id, brand.slug, topic, voice_name, script, qa_info, msg_id, "pending_approval")
        return 0

    # TIER T3 (2-pass cinema), T4 (2-voice dialogue Flow/FLUX), T5 (Google Flow flagship)
    turn_segments: list[dict[str, Any]] | None = None
    resolved_voice_label = voice_display_label(voice_name)
    is_t4_dialogue = tier == "t4" and (isinstance(script.get("dialogue_cast"), dict) or any(b.get("speaker") for b in (script.get("beats") or [])))
    if not args.dry_run:
        gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
        audio_wav = out_dir / f"{job_id}_voice.wav"
        audio = saved.get("audio")
        if audio:
            download_file(g_token, audio["id"], audio_wav)
            duration, turn_segments = audio["duration"], audio["turns"]
            resolved_voice_label, voice_name = audio["label"], audio["voice"]
        else:
            checkpoint("voice")
            if is_t4_dialogue:
                _, duration, turn_segments, resolved_voice_label = synthesize_dialogue_voiceover(
                    gemini_key,
                    script,
                    audio_wav,
                    out_dir / "dialogue_turns",
                    fallback_voice_a=voice_name or "Algenib",
                    fallback_voice_b="Kore",
                )
            else:
                narration_text = " ".join(str(b.get("narration", "")).strip() for b in script["beats"]).strip()
                voice_name, voice_style = resolve_voice_and_style(
                    script,
                    fallback_voice=voice_name,
                    voice_override=args.voice.strip(),
                )
                resolved_voice_label = voice_display_label(voice_name)
                print(f"[pipeline] Adaptive voice cast -> {resolved_voice_label} | style={voice_style[:70]}...", flush=True)
                _, duration = synthesize_voiceover(gemini_key, narration_text, voice_name, audio_wav, voice_style=voice_style)
                if tier == "t3" and duration > 24.5:
                    duration = pace_wav_for_shorts(audio_wav, max_duration=24.5)

            if enabled:
                from core.gdrive import ensure_project_tree, ensure_folder, make_project_folder_name
                root = ensure_project_tree(g_token, brand.slug)["sources_month"]
                folder = ensure_folder(g_token, make_project_folder_name(str(script.get("title", "")), job_id),
                                       parent_id=root)
                wav = upsert_file_in_folder(g_token, audio_wav, folder, "voice.wav", "audio/wav")
                audio = dict(id=wav["id"], duration=duration, turns=turn_segments,
                             label=resolved_voice_label, voice=voice_name)
        checkpoint("render", audio=audio)

    drive_music_path: Path | None = None
    if not args.dry_run:
        try:
            if g_token:
                mood = str(script.get("music_mood") or "dark")
                if mode in ("t4_assemble", "t5_assemble"):
                    drive_music_path, t5_stem = download_flow_inbox_audio(
                        access_token=g_token,
                        brand_slug=brand.slug,
                        job_id=job_id,
                        dest_dir=out_dir / "bg_music",
                    )
                if not drive_music_path:
                    drive_music_path, _ = pick_and_download_drive_music(
                        access_token=g_token,
                        brand_slug=brand.slug,
                        mood=mood,
                        dest_dir=out_dir / "bg_music",
                    )
        except Exception as exc:
            print(f"[pipeline] Drive music lookup warning (continuing): {exc}", flush=True)

        if mode not in ("t4_assemble", "t5_assemble"):
            try:
                max_sc = min(10, max(7, len(script.get("beats") or []))) if tier == "t4" else min(9, max(6, len(script.get("beats") or [])))
                scene_media = generate_scene_images(script, out_dir / "scenes", max_scenes=max_sc)
                if not scene_media and tg_token and tg_chat and not args.dry_run:
                    send_alert(tg_token, tg_chat, t("pipe_no_flux_scenes", job_id=job_id), parse_mode="HTML")
            except Exception as exc:
                raise RuntimeError("Visual generation failed before video rendering") from exc
            if not scene_media:
                raise RuntimeError("No generated scenes available for rendering")

    readable_name = make_readable_basename(str(script.get("title", "")), job_id)
    output_mp4 = out_dir / f"{readable_name}.mp4"
    output_clean_mp4 = out_dir / f"{readable_name} [TikTok-NoMusic].mp4"
    sfx_map, sfx_files = (
        _prepare_sound_design_assets(g_token, brand.slug, script, out_dir / "sfx")
        if (g_token and not args.dry_run)
        else ({"hook": None, "whoosh": None}, {})
    )
    qa_info, output_clean_mp4, _ = render_hybrid_videos(
        audio_wav=audio_wav,
        output_music_mp4=output_mp4,
        output_clean_mp4=output_clean_mp4,
        brand_label=_brand_watermark_label(brand),
        brand_language=brand.language,
        script=script,
        duration=duration,
        repo_root=repo_root,
        allow_whisper=not args.dry_run,
        bg_music_override=drive_music_path,
        scene_images=scene_media,
        cinematic_grade=(tier in ("t3", "t4", "t5")),
        sfx_hook=sfx_map.get("hook"),
        sfx_whoosh=sfx_map.get("whoosh"),
        t5_cinema_mode=(tier == "t5"),
        cinema_cut_sheet=(tier in ("t3", "t4", "t5")),
        turn_segments=turn_segments,
        sound_design=script.get("sound_design") if isinstance(script.get("sound_design"), dict) else None,
        sfx_files=sfx_files,
    )
    qa_info["readable_filename"] = output_mp4.name
    qa_info["tier"] = tier
    qa_info["scene_count"] = len(scene_media)
    qa_info["music_volume_pct"] = 8 if tier == "t4" else 10
    qa_info["voice_label"] = resolved_voice_label
    qa_info["tts_calls"] = 0 if args.dry_run else (len(turn_segments) if turn_segments else 1)
    qa_info["flux_calls"] = 0 if args.dry_run or mode in ("t4_assemble", "t5_assemble") else len(scene_media)
    if turn_segments:
        qa_info["dialogue_turns"] = turn_segments
    print(f"[pipeline] {tier.upper()} Render QA passed: {json.dumps(qa_info, ensure_ascii=False)}", flush=True)

    if not args.dry_run:
        checkpoint("upload")
        drive_info = upload_job_bundle(
            access_token=g_token,
            brand_slug=brand.slug,
            title=str(script.get("title", "")),
            job_id=job_id,
            master_mp4=output_mp4,
            tiktok_clean_mp4=output_clean_mp4,
            audio_wav=None if enabled else audio_wav,
            subtitles_ass=output_clean_mp4.with_suffix(".ass"),
            script_json=script_json_path,
            scene_files=scene_media,
        )
        qa_info["drive_file_id"] = drive_info["id"]
        qa_info["drive_url"] = drive_info["webViewLink"]
        if drive_info.get("tiktok_id"):
            qa_info["tiktok_file_id"] = drive_info["tiktok_id"]
        if drive_info.get("tiktok_webViewLink"):
            qa_info["tiktok_drive_url"] = drive_info["tiktok_webViewLink"]
        if drive_info.get("project_folder_id"):
            qa_info["masters_folder_id"] = drive_info["project_folder_id"]
        if enabled:
            qa_info["audio_file_id"] = audio["id"]
        elif drive_info.get("audio_file_id"):
            qa_info["audio_file_id"] = drive_info["audio_file_id"]
        if drive_info.get("subtitles_file_id"):
            qa_info["subtitles_file_id"] = drive_info["subtitles_file_id"]
        if drive_info.get("scenes_folder_id"):
            qa_info["scenes_folder_id"] = drive_info["scenes_folder_id"]
        thumb_b64 = _extract_preview_thumb_b64(output_mp4, out_dir)
        if thumb_b64:
            qa_info["preview_thumb_b64"] = thumb_b64
        if not tg_token or not tg_chat:
            raise RuntimeError("Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID")
        checkpoint("preview", media=qa_info)
        resp = send_video_for_approval(
            bot_token=tg_token,
            chat_id=tg_chat,
            video_path=output_mp4,
            job_id=job_id,
            brand_slug=brand.slug,
            script=script,
            qa_info=qa_info,
        )
        msg_id = resp.get("result", {}).get("message_id")
        print(f"[pipeline] Telegram preview ok={resp.get('ok')} message_id={msg_id}", flush=True)

        register(
            job_id=job_id,
            brand_slug=brand.slug,
            topic=topic,
            voice=voice_name,
            script=script,
            video_meta=qa_info,
            telegram_message_id=msg_id,
            status="pending_approval",
        )

    return 0


if __name__ == "__main__":
    sys.exit(main())
