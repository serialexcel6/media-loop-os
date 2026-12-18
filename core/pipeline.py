"""MediaLoop OS Pipeline (Stage 2.1): Brand -> Brain -> Pure TTS -> Word-Level Subtitles -> Telegram."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import struct
import sys
import wave

from core.brand_loader import load_brand
from core.brain import generate_script
from core.render import render_vertical_video
from core.telegram_handoff import send_alert, send_video_for_approval
from core.tts import synthesize_voiceover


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
        "caption": "Тест Stage 2.1: чистий TTS без вступу та інтерактивні пословні субтитри.",
        "hashtags": ["#медіа", "#продуктивність", "#мислення"],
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
    parser = argparse.ArgumentParser(description="Run MediaLoop OS Vertical Slice Pipeline.")
    parser.add_argument("--brand", default="channel-01-uk", help="Brand folder slug under brands/")
    parser.add_argument("--topic", required=True, help="Topic or angle for the short video")
    parser.add_argument("--voice", default="", help="Optional Gemini TTS voice override (e.g. Charon, Kore)")
    parser.add_argument("--job-id", default="", help="Optional job ID from Cloudflare Worker")
    parser.add_argument("--output-dir", default="build", help="Directory for output artifacts")
    parser.add_argument("--dry-run", action="store_true", help="Run offline render & QA test without API calls")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    out_dir = (repo_root / args.output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    job_id = args.job_id.strip() or datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    brand = load_brand(repo_root, args.brand)
    voice_name = args.voice.strip() or brand.default_voice
    print(f"[pipeline] Job {job_id} | brand={brand.slug} | lang={brand.language} | voice={voice_name}", flush=True)

    if args.dry_run:
        script, audio_wav, duration = _create_dry_run_fixture(out_dir)
    else:
        gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
        if not gemini_key:
            raise RuntimeError("Missing required environment variable: GEMINI_API_KEY")

        script = generate_script(gemini_key, brand, args.topic)
        (out_dir / "script.json").write_text(json.dumps(script, ensure_ascii=False, indent=2), encoding="utf-8")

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

    output_mp4 = out_dir / f"{brand.slug}_{job_id}.mp4"
    qa_info = render_vertical_video(
        audio_wav=audio_wav,
        output_mp4=output_mp4,
        brand_label=brand.slug,
        brand_language=brand.language,
        script=script,
        duration=duration,
        allow_whisper=not args.dry_run,
    )
    print(f"[pipeline] Render QA passed: {json.dumps(qa_info)}", flush=True)

    if not args.dry_run:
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
        print(
            f"[pipeline] Telegram delivery ok={resp.get('ok')} message_id={resp.get('result', {}).get('message_id')}",
            flush=True,
        )

    return 0


if __name__ == "__main__":
    sys.exit(main())
