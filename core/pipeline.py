"""MediaLoop OS Pipeline: pitch -> approve -> render -> remix_music -> Drive -> D1 -> Telegram."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import struct
import sys
import urllib.error
import urllib.request
import wave

from core.brand_loader import load_brand
from core.brain import generate_script
from core.gdrive import (
    download_file,
    get_google_access_token,
    make_readable_basename,
    pick_and_download_drive_music,
    upload_job_bundle,
    upload_single_master,
)
from core.render import mix_background_music, render_hybrid_videos, verify_render_qa
from core.telegram_handoff import send_alert, send_pitch_for_approval, send_video_for_approval
from core.tts import synthesize_voiceover
from core.visuals import generate_scene_images


def _worker_request(method: str, path: str, payload: dict | None = None) -> dict | None:
    worker_url = os.environ.get("WORKER_URL", "").strip().rstrip("/")
    worker_secret = os.environ.get("WORKER_API_SECRET", "").strip()
    if not (worker_url and worker_secret):
        print("[pipeline] WORKER_URL/WORKER_API_SECRET not set; skipping Worker API call.", flush=True)
        return None

    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {
        "X-Worker-Secret": worker_secret,
        "User-Agent": "MediaLoopOS/2.3",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{worker_url}{path}", data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        print(f"[pipeline] Worker API warning ({method} {path}): HTTP {exc.code}: {body[:300]}", flush=True)
        return None
    except Exception as exc:
        print(f"[pipeline] Worker API warning ({method} {path}): {exc}", flush=True)
        return None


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
    if res:
        print(f"[pipeline] Synced job {job_id} ({status}) to Worker D1: {res}", flush=True)


def _create_dry_run_fixture(out_dir: Path) -> tuple[dict, Path, float]:
    script = {
        "title": "Чому мозок уникає важливих рішень",
        "pitch_summary": "Розбираємо, чому мозок сприймає велику задачу як загрозу та блокує старт.",
        "viewer_value": "Правило 2 хвилин, яке миттєво знімає внутрішній опір перед складною справою.",
        "hook": "Твій мозок не лінується — він економить енергію.",
        "beats": [
            {
                "on_screen_text": "Твій мозок не лінується — він економить енергію.",
                "narration": "Твій мозок не лінується, він просто економить енергію.",
            },
            {
                "on_screen_text": "Невизначеність дається найбезпечнішою для мозку.",
                "narration": "Коли задача розмита, невизначеність дається найбезпечнішою для твого мозку.",
            },
            {
                "on_screen_text": "Зменш перший крок до 2 хвилин.",
                "narration": "Щойно ти зменшуєш перший крок до двох хвилин, опір зникає.",
            },
        ],
        "music_mood": "dark",
        "telegram_caption": "Твій мозок не лінується — він уникає невизначеності. Зменш перший крок до 2 хвилин, і опір зникне.",
        "tiktok_seo_caption": "Чому мозок уникає важливих рішень і як побороти прокрастинацію за 2 хвилини.",
        "tiktok_hashtags": ["#психологія", "#прокрастинація", "#продуктивність", "#саморозвиток", "#мислення"],
        "tiktok_music": {
            "track": "Øneheart x reidenshi - snowfall",
            "mood": "спокійний атмосферний ембієнт",
            "volume_pct": "5-8%",
        },
        "youtube_title": "Чому мозок уникає важливих рішень",
        "youtube_description": "Як подолати прокрастинацію за 2 хвилини. #психологія #продуктивність",
        "caption": "Твій мозок не лінується — він уникає невизначеності.",
        "hashtags": ["#психологія", "#прокрастинація", "#продуктивність", "#саморозвиток", "#мислення"],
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


def _run_remix_music(job_id: str, out_dir: Path) -> int:
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    job = _worker_request("GET", f"/api/jobs/{job_id}")
    if not job:
        raise RuntimeError(f"Job {job_id} not found in D1 for remix_music")

    brand_slug = str(job.get("brand_slug") or "channel-01-uk")
    topic = str(job.get("topic") or "")
    voice_name = str(job.get("voice") or "Charon")
    script = json.loads(job.get("script_json") or "{}")
    video_meta = json.loads(job.get("video_meta_json") or "{}")

    tiktok_file_id = str(video_meta.get("tiktok_file_id") or "")
    if not tiktok_file_id:
        send_alert(tg_token, tg_chat, f"⚠️ Для Job {job_id} нет чистой дорожки без музыки на Drive — нажми 🔄 Перегенерировать.")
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
    new_music_path, new_track_name = pick_and_download_drive_music(
        access_token=g_token,
        brand_slug=brand_slug,
        mood=mood,
        dest_dir=out_dir / "bg_music",
        exclude_name=prev_track,
    )
    if not new_music_path:
        send_alert(tg_token, tg_chat, "⚠️ На Google Диске в MediaLoop-OS/03-SOURCES/music/ не найдено треков.")
        return 1

    duration = float(video_meta.get("duration") or 30.0)
    mix_background_music(clean_mp4, new_music_path, music_mp4, duration)
    qa_info = verify_render_qa(music_mp4, expected_duration=duration)
    video_meta.update(qa_info)
    video_meta["music_track"] = new_track_name

    up_info = upload_single_master(g_token, brand_slug, str(script.get("title", "")), job_id, music_mp4)
    video_meta["drive_file_id"] = up_info["id"]
    video_meta["drive_url"] = up_info["webViewLink"]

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


def main() -> int:
    parser = argparse.ArgumentParser(description="Run MediaLoop OS Pipeline.")
    parser.add_argument("--brand", default="channel-01-uk", help="Brand folder slug under brands/")
    parser.add_argument("--topic", default="", help="Topic or angle for the short video")
    parser.add_argument("--voice", default="", help="Optional Gemini TTS voice override")
    parser.add_argument("--job-id", default="", help="Optional job ID from Cloudflare Worker")
    parser.add_argument(
        "--mode",
        default="full",
        choices=("pitch", "render", "remix_music", "full"),
        help="Execution stage: pitch (script brief only), render (TTS+video from D1 script), remix_music, or full",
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

    if mode == "remix_music":
        return _run_remix_music(job_id, out_dir)

    brand = load_brand(repo_root, args.brand)
    voice_name = args.voice.strip() or brand.default_voice
    topic = args.topic.strip()
    print(f"[pipeline] Job {job_id} | mode={mode} | brand={brand.slug} | lang={brand.language} | voice={voice_name}", flush=True)

    script_json_path = out_dir / "script.json"
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()

    # Step 1: Obtain script (either fresh via Brain or loaded from D1 in mode=render)
    if args.dry_run:
        script, audio_wav, duration = _create_dry_run_fixture(out_dir)
        script_json_path.write_text(json.dumps(script, ensure_ascii=False, indent=2), encoding="utf-8")
    elif mode == "render":
        existing = _worker_request("GET", f"/api/jobs/{job_id}")
        if existing and existing.get("script_json"):
            script = json.loads(existing["script_json"])
            topic = topic or str(existing.get("topic") or "")
            print(f"[pipeline] Loaded approved pitch script from D1 for job {job_id}", flush=True)
        else:
            gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
            if not gemini_key:
                raise RuntimeError("Missing GEMINI_API_KEY")
            script = generate_script(gemini_key, brand, topic or "психологія")
        script_json_path.write_text(json.dumps(script, ensure_ascii=False, indent=2), encoding="utf-8")
    else:
        gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
        if not gemini_key:
            raise RuntimeError("Missing required environment variable: GEMINI_API_KEY")
        script = generate_script(gemini_key, brand, topic or "психологія")
        script_json_path.write_text(json.dumps(script, ensure_ascii=False, indent=2), encoding="utf-8")

        if not script.get("qa_passed", True):
            reason = script.get("loop_interruption_reason") or script.get("qa_notes") or "Editorial QA failed"
            print(f"[pipeline] LOOP INTERRUPTED: {reason}", flush=True)
            if tg_token and tg_chat:
                send_alert(tg_token, tg_chat, f"⚠️ Loop Interrupted [{brand.slug}]: {reason}")
            return 2

    # If mode == pitch: save to D1, send compact pitch card to Telegram, and stop before TTS/render!
    if mode == "pitch":
        if not args.dry_run:
            resp = send_pitch_for_approval(tg_token, tg_chat, job_id, brand.slug, script)
            msg_id = resp.get("result", {}).get("message_id")
            _register_job_in_worker(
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

    # Step 2: Synthesize voiceover (TTS)
    if not args.dry_run:
        gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
        narration_text = " ".join(str(b.get("narration", "")).strip() for b in script["beats"]).strip()
        audio_wav = out_dir / f"{job_id}_voice.wav"
        _, duration = synthesize_voiceover(gemini_key, narration_text, voice_name, audio_wav)

    # Step 3: Fetch Drive music + optional Cloudflare scenes
    g_token = None
    drive_music_path: Path | None = None
    scene_images: list[Path] = []
    if not args.dry_run:
        try:
            g_token = get_google_access_token()
            if g_token:
                mood = str(script.get("music_mood") or "dark")
                drive_music_path, _ = pick_and_download_drive_music(
                    access_token=g_token,
                    brand_slug=brand.slug,
                    mood=mood,
                    dest_dir=out_dir / "bg_music",
                )
        except Exception as exc:
            print(f"[pipeline] Drive music lookup warning (continuing): {exc}", flush=True)
        try:
            scene_images = generate_scene_images(script, out_dir / "scenes")
        except Exception as exc:
            print(f"[pipeline] Visual generation warning (continuing): {exc}", flush=True)

    # Step 4: Render hybrid MP4s (music master + clean TikTok master)
    readable_name = make_readable_basename(str(script.get("title", "")), job_id)
    output_mp4 = out_dir / f"{readable_name}.mp4"
    output_clean_mp4 = out_dir / f"{readable_name} [TikTok-NoMusic].mp4"
    qa_info, output_clean_mp4, _ = render_hybrid_videos(
        audio_wav=audio_wav,
        output_music_mp4=output_mp4,
        output_clean_mp4=output_clean_mp4,
        brand_label=brand.slug,
        brand_language=brand.language,
        script=script,
        duration=duration,
        repo_root=repo_root,
        allow_whisper=not args.dry_run,
        bg_music_override=drive_music_path,
        scene_images=scene_images,
    )
    qa_info["readable_filename"] = output_mp4.name
    print(f"[pipeline] Render QA passed: {json.dumps(qa_info, ensure_ascii=False)}", flush=True)

    # Step 5: Upload to Drive -> Send preview -> Register in D1
    if not args.dry_run:
        try:
            g_token = g_token or get_google_access_token()
            if g_token:
                drive_info = upload_job_bundle(
                    access_token=g_token,
                    brand_slug=brand.slug,
                    title=str(script.get("title", "")),
                    job_id=job_id,
                    master_mp4=output_mp4,
                    tiktok_clean_mp4=output_clean_mp4,
                    audio_wav=audio_wav,
                    subtitles_ass=output_clean_mp4.with_suffix(".ass"),
                    script_json=script_json_path,
                )
                qa_info["drive_file_id"] = drive_info["id"]
                qa_info["drive_url"] = drive_info["webViewLink"]
                if drive_info.get("tiktok_id"):
                    qa_info["tiktok_file_id"] = drive_info["tiktok_id"]
                if drive_info.get("tiktok_webViewLink"):
                    qa_info["tiktok_drive_url"] = drive_info["tiktok_webViewLink"]
        except Exception as exc:
            print(f"[pipeline] Google Drive upload warning (continuing): {exc}", flush=True)

        if not tg_token or not tg_chat:
            raise RuntimeError("Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID")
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

        _register_job_in_worker(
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
