"""Voice Engine: generates pure target-language narration audio via Gemini TTS Free Tier."""

from __future__ import annotations

import base64
import json
from pathlib import Path
import subprocess
import time
import urllib.error
import urllib.request
import wave
from typing import Any

API_BASE = "https://generativelanguage.googleapis.com/v1beta"
PREFERRED_TTS_MODELS = (
    "gemini-3.8-flash-lite-tts",
    "gemini-3.8-flash-tts",
    "gemini-2.5-flash-preview-tts",
)


def _http_json(url: str, payload: dict[str, Any] | None = None, timeout: int = 120) -> dict[str, Any]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Gemini TTS HTTP {exc.code}: {body[:600]}") from exc


def discover_tts_models(api_key: str) -> list[str]:
    candidates = list(PREFERRED_TTS_MODELS)
    try:
        data = _http_json(f"{API_BASE}/models?key={api_key}", timeout=30)
        for model in data.get("models", []):
            name = model.get("name", "").replace("models/", "")
            if "tts" in name.lower() and name not in candidates:
                candidates.append(name)
    except Exception as exc:
        print(f"[tts] Model discovery warning (using defaults): {exc}", flush=True)
    return candidates


def probe_duration(media_path: Path) -> float:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(media_path),
    ]
    result = subprocess.run(cmd, check=True, capture_output=True, text=True)
    return float(result.stdout.strip())


def synthesize_voiceover(
    api_key: str,
    text: str,
    voice_name: str,
    output_wav: Path,
) -> tuple[str, float]:
    """Synthesizes pure 24kHz mono WAV narration (zero English prefix) and returns (model, duration)."""
    output_wav.parent.mkdir(parents=True, exist_ok=True)
    clean_text = " ".join(text.split()).strip()
    if not clean_text:
        raise ValueError("Narration text is empty")

    # Pass ONLY pure target-language text so Gemini TTS never speaks meta-instructions aloud.
    payload = {
        "contents": [{"parts": [{"text": clean_text}]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": {
                    "prebuiltVoiceConfig": {
                        "voiceName": voice_name,
                    }
                }
            },
        },
    }

    last_error: Exception | None = None
    for model_name in discover_tts_models(api_key):
        url = f"{API_BASE}/models/{model_name}:generateContent?key={api_key}"
        for attempt in range(2):
            try:
                print(f"[tts] Synthesizing with {model_name} (voice={voice_name})...", flush=True)
                resp = _http_json(url, payload=payload, timeout=120)
                parts = resp["candidates"][0]["content"]["parts"]
                inline = next((p["inlineData"] for p in parts if "inlineData" in p), None)
                if not inline or not inline.get("data"):
                    raise ValueError("No inlineData audio in TTS response")

                pcm_bytes = base64.b64decode(inline["data"])
                with wave.open(str(output_wav), "wb") as wf:
                    wf.setnchannels(1)
                    wf.setsampwidth(2)
                    wf.setframerate(24000)
                    wf.writeframes(pcm_bytes)

                duration = probe_duration(output_wav)
                if duration < 1.0:
                    raise ValueError(f"Generated audio too short: {duration:.2f}s")
                print(f"[tts] Success: {model_name} -> {output_wav.name} ({duration:.2f}s)", flush=True)
                return model_name, duration
            except Exception as exc:
                print(f"[tts] {model_name} attempt {attempt + 1} failed: {exc}", flush=True)
                last_error = exc
                if any(code in str(exc) for code in ("HTTP 500", "HTTP 502", "HTTP 503", "HTTP 504")):
                    time.sleep(2)
                    continue
                break

    raise RuntimeError(f"All Gemini TTS models failed. Last error: {last_error}")
