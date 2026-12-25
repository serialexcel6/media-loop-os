"""Voice Engine: adaptive male/female cinema narration via Gemini 3.8 TTS (speech_metadata.style)."""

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
    "gemini-3.8-flash-tts",
    "gemini-3.8-flash-lite-tts",
    "gemini-2.5-flash-preview-tts",
)

# Curated dark-cinema voice roster (verified from official Gemini 3.8 TTS studio voices)
CINEMA_VOICES: dict[str, dict[str, str]] = {
    # Male voices
    "Algenib": {
        "gender": "male",
        "tag": "♂",
        "character": "Gravelly, deep noir narrator",
        "default_style": (
            "deep, low-pitched, resonant cinematic narrator; deliberate pacing with natural pauses"
        ),
    },
    "Orus": {
        "gender": "male",
        "tag": "♂",
        "character": "Firm, serious analytical tension",
        "default_style": (
            "firm, controlled, articulate narrator; steady register with crisp natural pauses"
        ),
    },
    "Enceladus": {
        "gender": "male",
        "tag": "♂",
        "character": "Breathy, quiet late-night intimate",
        "default_style": (
            "soft, intimate, breathy storytelling voice; warm contemplative pace and natural warmth"
        ),
    },
    "Algieba": {
        "gender": "male",
        "tag": "♂",
        "character": "Deep, smooth mature authoritative baritone",
        "default_style": (
            "deep, low-pitched, smooth mature male baritone; calm controlled authority and grounded presence"
        ),
    },
    # Female voices
    "Kore": {
        "gender": "female",
        "tag": "♀",
        "character": "Firm, cold, sharp authority",
        "default_style": (
            "clear, composed, confident female narrator; controlled cadence and natural expressiveness"
        ),
    },
    "Gacrux": {
        "gender": "female",
        "tag": "♀",
        "character": "Mature, deep analytical calm",
        "default_style": (
            "mature, grounded, calm female documentary voice; thoughtful natural pacing"
        ),
    },
    "Despina": {
        "gender": "female",
        "tag": "♀",
        "character": "Smooth, velvet, intimate reflection",
        "default_style": (
            "smooth, velvet, warm female voice; intimate storytelling delivery"
        ),
    },
}

VOICE_ALIASES: dict[str, str] = {
    "algenib": "Algenib",
    "orus": "Orus",
    "enceladus": "Enceladus",
    "algieba": "Algieba",
    "kore": "Kore",
    "gacrux": "Gacrux",
    "despina": "Despina",
    "charon": "Charon",
    "мужчина": "Algenib",
    "мужской": "Algenib",
    "чоловік": "Algenib",
    "male": "Algenib",
    "man": "Algenib",
    "женщина": "Kore",
    "женский": "Kore",
    "жінка": "Kore",
    "female": "Kore",
    "woman": "Kore",
}

MOOD_DEFAULT_VOICE: dict[str, str] = {
    "dark": "Algenib",
    "tension": "Orus",
    "calm": "Enceladus",
}


def normalize_voice_name(raw: str, fallback: str = "Algenib") -> str:
    cleaned = (raw or "").strip()
    if not cleaned:
        return fallback
    alias = VOICE_ALIASES.get(cleaned.lower())
    if alias:
        return alias
    for known in CINEMA_VOICES:
        if known.lower() == cleaned.lower():
            return known
    return cleaned


def voice_display_label(voice_name: str) -> str:
    info = CINEMA_VOICES.get(voice_name)
    if info:
        return f"{voice_name} ({info['tag']})"
    return voice_name


def resolve_voice_and_style(
    script: dict[str, Any] | None,
    fallback_voice: str = "Algenib",
    voice_override: str = "",
    style_override: str = "",
) -> tuple[str, str]:
    """Resolves (voice_name, speech_metadata_style) using explicit override -> Director voice_cast -> mood default."""
    script = script or {}
    mood = str(script.get("music_mood") or "dark").strip().lower()
    cast = script.get("voice_cast") if isinstance(script.get("voice_cast"), dict) else {}

    # 1. Explicit user override (e.g. /fix_voice Kore ...)
    if voice_override.strip():
        chosen = normalize_voice_name(voice_override, fallback="Algenib")
    # 2. AI Director's per-video male/female casting
    elif str(cast.get("voice_name") or "").strip():
        chosen = normalize_voice_name(str(cast.get("voice_name")), fallback=MOOD_DEFAULT_VOICE.get(mood, "Algenib"))
    # 3. Mood-driven default (replaces legacy bright/informative Charon)
    elif fallback_voice.strip().lower() in ("", "charon"):
        chosen = MOOD_DEFAULT_VOICE.get(mood, "Algenib")
    else:
        chosen = normalize_voice_name(fallback_voice, fallback="Algenib")

    # Resolve style direction purely from user override -> script's per-video voice_cast -> neutral voice default
    base_style = CINEMA_VOICES.get(chosen, {}).get(
        "default_style",
        "natural, clear, expressive documentary narrator matching the exact mood and pacing of the script",
    )
    if style_override.strip():
        style = style_override.strip()
    else:
        raw_s = str(cast.get("voice_style") or "").strip() or base_style
        if "brisk" not in raw_s.lower() and "fast" not in raw_s.lower():
            style = f"{raw_s}. Maintain a crisp, confident, slightly brisk modern Shorts pace with tight short pauses; never speak slowly or drag out sentences."
        else:
            style = raw_s

    return chosen, style


def _http_json(
    url: str,
    payload: dict[str, Any] | None = None,
    timeout: int = 120,
    extra_headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers: dict[str, str] = {}
    if data is not None:
        headers["Content-Type"] = "application/json"
    if extra_headers:
        headers.update(extra_headers)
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
        data = _http_json(f"{API_BASE}/models", timeout=30, extra_headers={"x-goog-api-key": api_key})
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


def pace_wav_for_shorts(
    wav_path: Path,
    max_duration: float = 24.5,
    min_factor: float = 1.06,
    max_factor: float = 1.15,
) -> float:
    """Gently speeds up overly slow T3 WAV narration with pitch-preserving ffmpeg atempo (max 1.15x) before alignment."""
    import shutil
    if not wav_path.is_file() or not shutil.which("ffmpeg"):
        return probe_duration(wav_path) if wav_path.is_file() else 0.0
    cur_dur = probe_duration(wav_path)
    if cur_dur <= max_duration:
        return cur_dur
    target_dur = max(18.0, max_duration - 1.5)
    factor = min(max_factor, max(min_factor, cur_dur / target_dur))
    tmp_out = wav_path.with_name(f"{wav_path.stem}_paced.wav")
    try:
        subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error",
                "-i", str(wav_path),
                "-af", f"atempo={factor:.3f}",
                "-ar", "24000", "-ac", "1",
                str(tmp_out),
            ],
            check=True,
            capture_output=True,
            timeout=30,
        )
        if tmp_out.is_file() and tmp_out.stat().st_size > 1000:
            tmp_out.replace(wav_path)
            new_dur = probe_duration(wav_path)
            print(f"[tts] Paced T3 WAV ({factor:.2f}x atempo): {cur_dur:.2f}s -> {new_dur:.2f}s", flush=True)
            return new_dur
    except Exception as exc:
        print(f"[tts] T3 atempo pacing skipped: {exc}", flush=True)
        if tmp_out.is_file():
            tmp_out.unlink(missing_ok=True)
    return cur_dur



def _trim_trailing_tts_static(wav_path: Path) -> None:
    """Safely trims ONLY true 0dBFS Gemini TTS end-of-stream digital clipping static and pads 200ms lead / 300ms tail silence."""
    import math
    import struct

    with wave.open(str(wav_path), "rb") as wf:
        params = wf.getparams()
        if params.nchannels != 1 or params.sampwidth != 2:
            return
        sr = params.framerate
        raw = wf.readframes(params.nframes)

    samples = list(struct.unpack(f"<{len(raw) // 2}h", raw))
    n = len(samples)
    if n < sr:
        return

    # Scan the last 0.60s in 20ms windows ONLY for true full-scale 0dBFS digital static bursts
    # (peak >= 30000 AND rms >= 7500). Never use ZCR/low-peak thresholds that could falsely clip crisp consonants.
    win = max(1, int(0.02 * sr))
    scan_start = max(0, n - int(0.60 * sr))
    windows = []
    for pos in range(scan_start, n, win):
        chunk = samples[pos : min(n, pos + win)]
        if not chunk:
            continue
        peak = max(abs(s) for s in chunk)
        rms = math.sqrt(sum(s * s for s in chunk) / len(chunk))
        windows.append((pos, peak, rms))

    def _is_digital_static(w: tuple[int, int, float]) -> bool:
        return w[1] >= 30000 and w[2] >= 7500

    # Require the 0dBFS burst to occur in the final 0.28s of the stream
    tail_windows = [w for w in windows if w[0] >= n - int(0.28 * sr)]
    has_burst = any(_is_digital_static(w) for w in tail_windows)

    cut_pos = n
    if has_burst:
        first_burst_idx = next(
            i for i, w in enumerate(windows)
            if w[0] >= n - int(0.35 * sr) and _is_digital_static(w)
        )
        cut_pos = windows[first_burst_idx][0]
        print(
            f"[tts] Trimmed Gemini TTS trailing 0dBFS static burst: {n / sr:.2f}s -> {cut_pos / sr:.2f}s "
            f"(-{(n - cut_pos) / sr * 1000:.0f}ms)",
            flush=True,
        )

    trimmed = samples[:cut_pos]

    # Clean leading dead silence and strip isolated sub-120ms false-start breath/click glitches before speech onset
    win_ms = int(0.020 * sr)  # 20ms analysis window
    if win_ms > 0 and len(trimmed) > win_ms * 15:
        lead_rms = []
        scan_limit = min(len(trimmed), int(1.2 * sr))
        for pos in range(0, scan_limit - win_ms, win_ms):
            seg = trimmed[pos : pos + win_ms]
            r = math.sqrt(sum(x * x for x in seg) / len(seg)) / 32768.0
            lead_rms.append((pos, r))
        speech_thr = 0.012
        # Find first sustained speech (>= 3 consecutive 20ms windows = 60ms above threshold)
        start_cut = 0
        for i in range(len(lead_rms) - 2):
            if lead_rms[i][1] >= speech_thr and lead_rms[i + 1][1] >= speech_thr and lead_rms[i + 2][1] >= speech_thr:
                # Back up 20ms so the initial consonant attack is never clipped
                start_cut = max(0, lead_rms[i][0] - win_ms)
                break
        if start_cut > 0:
            print(f"[tts] Cleaned leading silence/micro-glitch: -{start_cut / sr * 1000:.0f}ms", flush=True)
            trimmed = trimmed[start_cut:]

    # Strip trailing dead silence / isolated tail micro-breaths so Whisper never hallucinates "Yeah." at end
    if win_ms > 0 and len(trimmed) > win_ms * 20:
        tail_thr = 0.011
        end_cut = len(trimmed)
        n_win = len(trimmed) // win_ms
        for wi in range(n_win - 1, 2, -1):
            s0 = wi * win_ms
            seg_a = trimmed[s0 : s0 + win_ms]
            seg_b = trimmed[s0 - win_ms : s0]
            ra = math.sqrt(sum(x * x for x in seg_a) / max(1, len(seg_a))) / 32768.0
            rb = math.sqrt(sum(x * x for x in seg_b) / max(1, len(seg_b))) / 32768.0
            if ra >= tail_thr and rb >= tail_thr:
                end_cut = min(len(trimmed), s0 + int(0.050 * sr))
                break
        if len(trimmed) - end_cut > int(0.18 * sr):
            print(f"[tts] Cleaned trailing silence/tail artifact: -{(len(trimmed) - end_cut) / sr * 1000:.0f}ms", flush=True)
            trimmed = trimmed[:end_cut]

    # Gentle 35ms fade-in at start + 30ms fade-out at end to eliminate clicks/pops
    fade_in_len = min(len(trimmed), int(0.035 * sr))
    for i in range(fade_in_len):
        trimmed[i] = int(trimmed[i] * (i / max(1, fade_in_len)))

    fade_out_len = min(len(trimmed), int(0.030 * sr))
    for i in range(fade_out_len):
        factor = (fade_out_len - 1 - i) / max(1, fade_out_len)
        idx = len(trimmed) - fade_out_len + i
        trimmed[idx] = int(trimmed[idx] * factor)

    # Pad 200ms clean silence at start (prevents AAC/loudnorm/iOS first-syllable clipping)
    # and 300ms clean silence at end (lets final word breathe cleanly)
    lead_pad = [0] * int(0.20 * sr)
    tail_pad = [0] * int(0.30 * sr)
    padded = lead_pad + trimmed + tail_pad

    with wave.open(str(wav_path), "wb") as wf:
        wf.setparams(params)
        wf.setnframes(len(padded))
        wf.writeframes(struct.pack(f"<{len(padded)}h", *padded))

def _write_audio_bytes_as_wav(raw_bytes: bytes, output_wav: Path) -> None:
    """Writes RIFF WAV directly if header is present, otherwise wraps raw 24kHz mono 16-bit PCM, then trims any trailing static burst."""
    if raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WAVE":
        output_wav.write_bytes(raw_bytes)
    else:
        with wave.open(str(output_wav), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(24000)
            wf.writeframes(raw_bytes)
    try:
        _trim_trailing_tts_static(output_wav)
    except Exception as exc:
        print(f"[tts] Trailing static trim warning: {exc}", flush=True)


def _extract_interactions_audio(resp: dict[str, Any]) -> bytes | None:
    """Extracts base64 audio bytes from Gemini 3.8 /v1beta/interactions response."""
    steps = resp.get("steps") or []
    for step in reversed(steps):
        if step.get("type") == "model_output":
            for item in reversed(step.get("content") or []):
                if item.get("type") == "audio" and item.get("data"):
                    return base64.b64decode(item["data"])
    # Alternative output schema check
    outputs = resp.get("outputs") or []
    for item in reversed(outputs):
        if item.get("type") == "audio" and item.get("data"):
            return base64.b64decode(item["data"])
    return None


def _synthesize_via_interactions(
    api_key: str,
    model_name: str,
    clean_text: str,
    voice_name: str,
    voice_style: str,
    output_wav: Path,
) -> float:
    """Calls Gemini 3.8 TTS /v1beta/interactions with strict speech_metadata.style (never spoken aloud)."""
    url = f"{API_BASE}/interactions"
    payload = {
        "model": model_name,
        "input": [
            {
                "type": "user_input",
                "content": [
                    {
                        "type": "text",
                        "text": clean_text,
                        "annotations": [
                            {
                                "type": "speech_metadata",
                                "style": voice_style,
                            }
                        ],
                    }
                ],
            }
        ],
        "response_format": {"type": "audio", "mime_type": "audio/wav"},
        "generation_config": {
            "speech_config": [{"voice": voice_name}],
        },
    }
    resp = _http_json(url, payload=payload, timeout=120, extra_headers={"x-goog-api-key": api_key})
    audio_bytes = _extract_interactions_audio(resp)
    if not audio_bytes:
        raise ValueError("No audio block in /v1beta/interactions response")
    _write_audio_bytes_as_wav(audio_bytes, output_wav)
    duration = probe_duration(output_wav)
    if duration < 1.0:
        raise ValueError(f"Generated audio too short: {duration:.2f}s")
    return duration


def _synthesize_via_generate_content(
    api_key: str,
    model_name: str,
    clean_text: str,
    voice_name: str,
    output_wav: Path,
) -> float:
    """Legacy fallback via generateContent (passes ONLY pure target-language text)."""
    url = f"{API_BASE}/models/{model_name}:generateContent"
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
    resp = _http_json(url, payload=payload, timeout=120, extra_headers={"x-goog-api-key": api_key})
    parts = resp["candidates"][0]["content"]["parts"]
    inline = next((p["inlineData"] for p in parts if "inlineData" in p), None)
    if not inline or not inline.get("data"):
        raise ValueError("No inlineData audio in generateContent response")
    _write_audio_bytes_as_wav(base64.b64decode(inline["data"]), output_wav)
    duration = probe_duration(output_wav)
    if duration < 1.0:
        raise ValueError(f"Generated audio too short: {duration:.2f}s")
    return duration


def synthesize_voiceover(
    api_key: str,
    text: str,
    voice_name: str,
    output_wav: Path,
    voice_style: str = "",
) -> tuple[str, float]:
    """Synthesizes 24kHz mono WAV narration with dark-cinema tone control and returns (model, duration)."""
    output_wav.parent.mkdir(parents=True, exist_ok=True)
    clean_text = " ".join(text.split()).strip()
    if not clean_text:
        raise ValueError("Narration text is empty")

    effective_voice = normalize_voice_name(voice_name, fallback="Algenib")
    effective_style = voice_style.strip() or CINEMA_VOICES.get(effective_voice, {}).get(
        "default_style",
        "natural, clear, expressive narrator matching the exact mood and pacing of the script",
    )

    last_error: Exception | None = None
    for model_name in discover_tts_models(api_key):
        # 1) Preferred path for Gemini 3.8 TTS: /v1beta/interactions with speech_metadata.style
        if "3.8" in model_name or "3.1" in model_name:
            for attempt in range(2):
                try:
                    print(
                        f"[tts] Synthesizing via /interactions with {model_name} "
                        f"(voice={effective_voice}, style={effective_style[:70]}...)...",
                        flush=True,
                    )
                    duration = _synthesize_via_interactions(
                        api_key, model_name, clean_text, effective_voice, effective_style, output_wav
                    )
                    print(f"[tts] Success (/interactions): {model_name} -> {output_wav.name} ({duration:.2f}s)", flush=True)
                    return model_name, duration
                except Exception as exc:
                    print(f"[tts] {model_name} /interactions attempt {attempt + 1} failed: {exc}", flush=True)
                    last_error = exc
                    if any(code in str(exc) for code in ("HTTP 429", "HTTP 500", "HTTP 502", "HTTP 503", "HTTP 504", "timed out", "Connection reset")):
                        time.sleep(2)
                        continue
                    break

        # 2) Fallback path: generateContent (pure target-language text only)
        for attempt in range(2):
            try:
                print(f"[tts] Synthesizing via generateContent with {model_name} (voice={effective_voice})...", flush=True)
                duration = _synthesize_via_generate_content(api_key, model_name, clean_text, effective_voice, output_wav)
                print(f"[tts] Success (generateContent): {model_name} -> {output_wav.name} ({duration:.2f}s)", flush=True)
                return model_name, duration
            except Exception as exc:
                print(f"[tts] {model_name} generateContent attempt {attempt + 1} failed: {exc}", flush=True)
                last_error = exc
                if any(code in str(exc) for code in ("HTTP 429", "HTTP 500", "HTTP 502", "HTTP 503", "HTTP 504", "timed out", "Connection reset")):
                    time.sleep(2)
                    continue
                break

    raise RuntimeError(f"All Gemini TTS models failed. Last error: {last_error}")


def _read_mono_pcm_trimmed(wav_path: Path, strip_lead_s: float = 0.16, strip_tail_s: float = 0.24) -> tuple[int, list[int]]:
    """Reads 16-bit mono WAV and strips outer padding added by single-turn synthesis."""
    import struct
    with wave.open(str(wav_path), "rb") as wf:
        sr = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    samples = list(struct.unpack(f"<{len(raw) // 2}h", raw))
    if len(samples) > int((strip_lead_s + strip_tail_s + 0.25) * sr):
        l_cut = int(strip_lead_s * sr)
        r_cut = len(samples) - int(strip_tail_s * sr)
        samples = samples[l_cut:r_cut]
    return sr, samples


def stitch_dialogue_wavs(
    turn_items: list[dict[str, Any]],
    output_wav: Path,
) -> tuple[float, list[dict[str, Any]]]:
    """Stitches per-turn mono 24kHz WAVs with natural conversational pauses and returns (duration, turn_segments)."""
    import struct
    if not turn_items:
        raise ValueError("No dialogue turns to stitch")
    sr = 24000
    lead_pad_s = 0.20
    tail_pad_s = 0.30
    stitched: list[int] = [0] * int(lead_pad_s * sr)
    segments: list[dict[str, Any]] = []
    prev_speaker = ""

    for idx, item in enumerate(turn_items):
        wav_p = Path(item["wav_path"])
        spk = str(item.get("speaker") or "A").strip().upper()
        cur_sr, pcm = _read_mono_pcm_trimmed(wav_p)
        if idx == 0:
            sr = cur_sr
            stitched = [0] * int(lead_pad_s * sr)
        if idx > 0:
            req_gap_ms = int(item.get("pause_before_ms") or 0)
            if req_gap_ms >= 100:
                gap_ms = min(650, req_gap_ms)
            elif str(item.get("cut_type") or "").lower() == "fade_black":
                gap_ms = 420
            elif prev_speaker and spk != prev_speaker:
                gap_ms = 230
            else:
                gap_ms = 140
            stitched.extend([0] * int((gap_ms / 1000.0) * sr))

        t_start = len(stitched) / float(sr)
        fl = min(len(pcm), int(0.015 * sr))
        for i in range(fl):
            pcm[i] = int(pcm[i] * (i / max(1, fl)))
            pcm[len(pcm) - 1 - i] = int(pcm[len(pcm) - 1 - i] * (i / max(1, fl)))
        stitched.extend(pcm)
        t_end = len(stitched) / float(sr)
        segments.append({
            "beat_idx": int(item.get("beat_idx", idx)),
            "speaker": spk,
            "character_name": str(item.get("character_name") or "").strip(),
            "voice_name": str(item.get("voice_name") or "").strip(),
            "narration": str(item.get("narration") or "").strip(),
            "start": round(t_start, 3),
            "end": round(t_end, 3),
        })
        prev_speaker = spk

    stitched.extend([0] * int(tail_pad_s * sr))
    output_wav.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(output_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(struct.pack(f"<{len(stitched)}h", *stitched))
    total_dur = len(stitched) / float(sr)
    return total_dur, segments


def synthesize_dialogue_voiceover(
    api_key: str,
    script: dict[str, Any],
    output_wav: Path,
    temp_dir: Path,
    fallback_voice_a: str = "Algenib",
    fallback_voice_b: str = "Kore",
) -> tuple[str, float, list[dict[str, Any]], str]:
    """Synthesizes T4 two-voice domestic dialogue turn-by-turn and stitches with natural conversational gaps."""
    beats = list(script.get("beats") or [])
    dcast = script.get("dialogue_cast") if isinstance(script.get("dialogue_cast"), dict) else {}
    sp_a = dcast.get("speaker_a") if isinstance(dcast.get("speaker_a"), dict) else {}
    sp_b = dcast.get("speaker_b") if isinstance(dcast.get("speaker_b"), dict) else {}
    voice_a = normalize_voice_name(str(sp_a.get("voice_name") or ""), fallback=fallback_voice_a)
    voice_b = normalize_voice_name(str(sp_b.get("voice_name") or ""), fallback=fallback_voice_b)
    if voice_b.lower() == voice_a.lower():
        voice_b = "Kore" if voice_a != "Kore" else "Orus"
    base_style_a = str(sp_a.get("default_style") or "").strip()
    base_style_b = str(sp_b.get("default_style") or "").strip()

    temp_dir.mkdir(parents=True, exist_ok=True)
    turn_items: list[dict[str, Any]] = []
    last_model = ""
    for idx, beat in enumerate(beats):
        text = str(beat.get("narration") or "").strip()
        if not text:
            continue
        spk = str(beat.get("speaker") or ("A" if idx % 2 == 0 else "B")).strip().upper()
        if spk == "B":
            vname = normalize_voice_name(str(beat.get("voice_name") or ""), fallback=voice_b)
            vstyle = str(beat.get("voice_style") or base_style_b or CINEMA_VOICES.get(vname, {}).get("default_style", "")).strip()
        elif spk == "NARRATOR":
            vname = normalize_voice_name(str(beat.get("voice_name") or ""), fallback=voice_a)
            vstyle = str(beat.get("voice_style") or CINEMA_VOICES.get(vname, {}).get("default_style", "")).strip()
        else:
            spk = "A"
            vname = normalize_voice_name(str(beat.get("voice_name") or ""), fallback=voice_a)
            vstyle = str(beat.get("voice_style") or base_style_a or CINEMA_VOICES.get(vname, {}).get("default_style", "")).strip()
        if "natural" not in vstyle.lower() and "conversational" not in vstyle.lower():
            vstyle = f"{vstyle}. Natural lived-in conversational realism, crisp modern pacing, never theatrical."
        turn_wav = temp_dir / f"turn_{idx + 1:02d}_{spk}.wav"
        model_used, _ = synthesize_voiceover(api_key, text, vname, turn_wav, voice_style=vstyle)
        last_model = model_used
        turn_items.append({
            "beat_idx": idx,
            "speaker": spk,
            "character_name": str(beat.get("character_name") or "").strip(),
            "voice_name": vname,
            "narration": text,
            "wav_path": turn_wav,
            "pause_before_ms": int(beat.get("pause_before_ms") or 0),
            "cut_type": str(beat.get("cut_type") or "hard_cut"),
        })

    total_dur, segments = stitch_dialogue_wavs(turn_items, output_wav)
    voice_pair_label = f"{voice_display_label(voice_a)} + {voice_display_label(voice_b)}"
    print(f"[tts] T4 Dialogue stitched ({len(segments)} turns, {total_dur:.2f}s): {voice_pair_label}", flush=True)
    return last_model, total_dur, segments, voice_pair_label
