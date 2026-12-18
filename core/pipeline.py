"""MediaLoop OS Pipeline (Stage 2.2): Brand -> Brain (SEO+Music) -> TTS -> Render -> Drive -> D1 -> Telegram."""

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
from core.gdrive import get_google_access_token, make_readable_basename, pick_and_download_drive_music, upload_job_bundle
from core.render import render_hybrid_videos
from core.telegram_handoff import send_alert, send_video_for_approval
from core.tts import synthesize_voiceover


def _register_job_in_worker(
    job_id: str,
    brand_slug: str,
    topic: str,
    voice: str,
    script: dict,
    video_meta: dict,
    telegram_message_id: int | None,
) -> None:
    worker_url = os.environ.get("WORKER_URL", "").strip().rstrip("/")
    worker_secret = os.environ.get("WORKER_API_SECRET", "").strip()
    if not (worker_url and worker_secret):
        print("[pipeline] WORKER_URL/WORKER_API_SECRET not set; skipping D1 job sync.", flush=True)
        return

    payload = json.dumps(
        {
            "job_id": job_id,
            "brand_slug": brand_slug,
            "topic": topic,
            "voice": voice,
            "status": "pending_approval",
            "telegram_message_id": telegram_message_id,
            "script": script,
            "video_meta": video_meta,
        },
        ensure_ascii=False,
    ).encode("utf-8")
    req = urllib.request.Request(
        f"{worker_url}/api/jobs/register",
        data=payload,
        headers={
            "Content-Type": "application/json",
            "X-Worker-Secret": worker_secret,
            "User-Agent": "MediaLoopOS/2.2",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            print(f"[pipeline] Synced job {job_id} to Worker D1: {resp.read().decode('utf-8')}", flush=True)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        print(f"[pipeline] Worker D1 sync warning: HTTP {exc.code}: {body[:300]}", flush=True)
    except Exception as exc:
        print(f"[pipeline] Worker D1 sync warning: {exc}", flush=True)


def _create_dry_run_fixture(out_dir: Path) -> tuple[dict, Path, float]:
    script = {
        "title": "Чому мозок уникає важливих рішень",
        "hook": "Твій мозок не лінується — він економить енергію.",
        "beats": [
            {
                "on_screen_text": "Твій мозок не лінується — він економить енергію.",
                "narration": "Твій мозок не лінується, він просто економить енергію.",
            },
            {
                "on_screen_text": "Невизначеність спалює більше ресурсу, ніж важка дія.",
                "narration": "Коли задача розмита, невизначеність спалює більше ресурсу, ніж сама дія.",
            },
            {
                "on_screen_text": "Зменш перший крок до 2 хвилин.",
                "narration": "Щойно ти зменшуєш перший крок до двох хвилин, опір зникає.",
            },
        ],
        "telegram_caption": "Твій мозок не лінується — він уникає невизначеності. Зменш перший крок до 2 хвилин, і опір зникне.",
        "tiktok_seo_caption": "Чому мозок уникає важливих рішень і як побороти прокрастинацію за 2 хвилини.",
        "tiktok_hashtags": ["#психологія", "#прокрастинація", "#продуктивність", "#саморозвиток", "#мислення"],
        "tiktok_music": {
            "track": "Øneheart x reidenshi - snowfall",
            "mood": "спокійний атмосферний ембієнт",
            "volume_pct": "5-8%",
        },
        "youtube_title": "Чому мозок уникає важливих рішень #Shorts",
        "youtube_description": "Як подолати прокрастинацію за 2 хвилини. #психологія #продуктивність #Shorts",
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


def main() -> int:
    parser = argparse.ArgumentParser(description="Run MediaLoop OS Stage 2.2 Pipeline.")
    parser.add_argument("--brand", default="channel-01-uk", help="Brand folder slug under brands/")
    parser.add_argument("--topic", required=True, help="Topic or angle for the short video")
    parser.add_argument("--voice", default="", help="Optional Gemini TTS voice override")
    parser.add_argument("--job-id", default="", help="Optional job ID from Cloudflare Worker")
    parser.add_argument("--output-dir", default="build", help="Directory for output artifacts")
    parser.add_argument("--dry-run", action="store_true", help="Run offline render & QA test without API calls")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    out_dir = (repo_root / args.output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    raw_job_id = args.job_id.strip().strip(".")
    job_id = raw_job_id or datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    brand = load_brand(repo_root, args.brand)
    voice_name = args.voice.strip() or brand.default_voice
    print(f"[pipeline] Job {job_id} | brand={brand.slug} | lang={brand.language} | voice={voice_name}", flush=True)

    script_json_path = out_dir / "script.json"
    if args.dry_run:
        script, audio_wav, duration = _create_dry_run_fixture(out_dir)
        script_json_path.write_text(json.dumps(script, ensure_ascii=False, indent=2), encoding="utf-8")
    else:
        gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
        if not gemini_key:
            raise RuntimeError("Missing required environment variable: GEMINI_API_KEY")

        script = generate_script(gemini_key, brand, args.topic)
        script_json_path.write_text(json.dumps(script, ensure_ascii=False, indent=2), encoding="utf-8")

        if not script.get("qa_passed", True):
            reason = script.get("loop_interruption_reason") or script.get("qa_notes") or "Editorial QA failed"
            print(f"[pipeline] LOOP INTERRUPTED: {reason}", flush=True)
            tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
            tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
            if tg_token and tg_chat:
                send_alert(tg_token, tg_chat, f"⚠️ Loop Interrupted [{brand.slug}]: {reason}")
            return 2

        narration_text = " ".join(str(b.get("narration", "")).strip() for b in script["beats"]).strip()
        audio_wav = out_dir / f"{job_id}_voice.wav"
        _, duration = synthesize_voiceover(gemini_key, narration_text, voice_name, audio_wav)

    g_token = None
    drive_music_path: Path | None = None
    if not args.dry_run:
        try:
            g_token = g_token or get_google_access_token()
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

    readable_name = make_readable_basename(str(script.get("title", "")), job_id)
    output_mp4 = out_dir / f"{readable_name}.mp4"
    output_clean_mp4 = out_dir / f"{readable_name} [TikTok-NoMusic].mp4"
    qa_info, output_clean_mp4, music_track = render_hybrid_videos(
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
    )
    qa_info["readable_filename"] = output_mp4.name
    print(f"[pipeline] Render QA passed: {json.dumps(qa_info, ensure_ascii=False)}", flush=True)

    if not args.dry_run:
        # Structured Google Drive upload (02-MEDIA-MASTERS + 03-SOURCES)
        try:
            g_token = get_google_access_token()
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
                if drive_info.get("tiktok_webViewLink"):
                    qa_info["tiktok_drive_url"] = drive_info["tiktok_webViewLink"]
            else:
                print("[pipeline] Google OAuth not configured yet; skipping Drive master upload.", flush=True)
        except Exception as exc:
            print(f"[pipeline] Google Drive upload warning (continuing): {exc}", flush=True)

        tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
        tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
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
            topic=args.topic,
            voice=voice_name,
            script=script,
            video_meta=qa_info,
            telegram_message_id=msg_id,
        )

    return 0


if __name__ == "__main__":
    sys.exit(main())
