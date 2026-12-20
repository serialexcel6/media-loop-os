"""Word-level subtitle alignment via faster-whisper (base/tiny) + Gemini Audio Alignment + FFmpeg silence fallback."""

from __future__ import annotations

import base64
from dataclasses import dataclass
import difflib
import json
import os
from pathlib import Path
import re
import subprocess
import urllib.request


@dataclass(frozen=True)
class WordTiming:
    text: str
    start: float
    end: float


_SUBWORD_PREFIXES = ("-", "–", "—", "'", "’", "`", ".", ",", "!", "?", ":", ";")
_JOIN_PREV_SUFFIXES = ("-", "–", "'", "’", "`")

_LANG_MAP = {
    "ukrainian": "uk",
    "ua": "uk",
    "uk": "uk",
    "russian": "ru",
    "ru": "ru",
    "english": "en",
    "en": "en",
    "polish": "pl",
    "pl": "pl",
    "german": "de",
    "de": "de",
    "spanish": "es",
    "es": "es",
    "french": "fr",
    "fr": "fr",
}


def _normalize_whisper_lang(language: str) -> str | None:
    raw = str(language or "").strip().lower()
    if not raw:
        return None
    if raw in _LANG_MAP:
        return _LANG_MAP[raw]
    base = re.split(r"[-_\s]", raw)[0]
    if base in _LANG_MAP:
        return _LANG_MAP[base]
    if len(base) == 2 and base.isalpha():
        return base
    return None


def _norm_token(text: str) -> str:
    return re.sub(r"[^a-zA-Zа-яА-ЯіїєґІЇЄҐ0-9]", "", text.lower())


def _merge_subword_tokens(raw_words: list[WordTiming]) -> list[WordTiming]:
    """Re-joins hyphenated/apostrophe sub-words (e.g. 'Будь' + '-яка', 'зобов' + \"'язань.\")."""
    merged: list[WordTiming] = []
    for w in raw_words:
        tok = w.text.strip()
        if not tok or tok in ("—", "–", "-"):
            continue
        if merged and (
            tok.startswith(_SUBWORD_PREFIXES)
            or merged[-1].text.endswith(_JOIN_PREV_SUFFIXES)
        ):
            prev = merged[-1]
            merged[-1] = WordTiming(
                text=f"{prev.text}{tok}",
                start=prev.start,
                end=max(prev.end, w.end),
            )
        else:
            merged.append(WordTiming(text=tok, start=w.start, end=w.end))
    return merged


def _strip_trailing_hallucination_burst(words: list[WordTiming]) -> list[WordTiming]:
    """Drops degenerate compressed bursts at audio tail (Whisper hallucinating on trailing silence)."""
    if len(words) < 6:
        return words
    cut = len(words)
    burst = 0
    for i in range(len(words) - 1, 0, -1):
        dt = words[i].start - words[i - 1].start
        dur = words[i].end - words[i].start
        if dt <= 0.04 and dur <= 0.10:
            burst += 1
        else:
            if burst >= 3:
                cut = i
            break
    else:
        if burst >= 3:
            cut = 0
    return words[:cut] if cut > 0 else words


def _snap_to_narration(
    whisper_words: list[WordTiming],
    narration_text: str,
    total_duration: float,
) -> list[WordTiming] | None:
    """Aligns Whisper timings onto exact ground-truth narration_text words (exact + fuzzy anchor matching)."""
    ref_words = [w.strip() for w in narration_text.split() if w.strip() and w.strip() not in ("—", "–", "-")]
    if not ref_words or not whisper_words:
        return None

    clean_hyp = _strip_trailing_hallucination_burst(_merge_subword_tokens(whisper_words))
    if not clean_hyp:
        return None

    ref_norms = [_norm_token(w) for w in ref_words]
    hyp_norms = [_norm_token(w.text) for w in clean_hyp]

    matcher = difflib.SequenceMatcher(None, ref_norms, hyp_norms, autojunk=False)
    matched_slots: list[WordTiming | None] = [None] * len(ref_words)
    matched_hyp_idx: list[int | None] = [None] * len(ref_words)
    matched_count = 0

    for block in matcher.get_matching_blocks():
        for k in range(block.size):
            r_idx = block.a + k
            h_idx = block.b + k
            hw = clean_hyp[h_idx]
            matched_slots[r_idx] = WordTiming(
                text=ref_words[r_idx],
                start=hw.start,
                end=max(hw.start + 0.06, hw.end),
            )
            matched_hyp_idx[r_idx] = h_idx
            matched_count += 1

    n_ref = len(ref_words)
    n_hyp = len(clean_hyp)
    i = 0
    while i < n_ref:
        if matched_slots[i] is not None:
            i += 1
            continue
        j = i
        while j < n_ref and matched_slots[j] is None:
            j += 1
        h_start = (matched_hyp_idx[i - 1] + 1) if (i > 0 and matched_hyp_idx[i - 1] is not None) else 0
        h_end = matched_hyp_idx[j] if (j < n_ref and matched_hyp_idx[j] is not None) else n_hyp
        h_cursor = h_start
        for r_idx in range(i, j):
            rn = ref_norms[r_idx]
            if not rn or h_cursor >= h_end:
                continue
            best_h = -1
            best_ratio = 0.0
            lookahead = min(h_end, h_cursor + 4)
            for h_idx in range(h_cursor, lookahead):
                hn = hyp_norms[h_idx]
                if not hn:
                    continue
                ratio = difflib.SequenceMatcher(None, rn, hn).ratio()
                if ratio > best_ratio:
                    best_ratio = ratio
                    best_h = h_idx
            if best_h >= 0 and best_ratio >= 0.60:
                hw = clean_hyp[best_h]
                matched_slots[r_idx] = WordTiming(
                    text=ref_words[r_idx],
                    start=hw.start,
                    end=max(hw.start + 0.06, hw.end),
                )
                matched_hyp_idx[r_idx] = best_h
                matched_count += 1
                h_cursor = best_h + 1
        i = j

    if matched_count < max(2, int(len(ref_words) * 0.30)):
        return None

    i = 0
    while i < n_ref:
        if matched_slots[i] is not None:
            i += 1
            continue
        j = i
        while j < n_ref and matched_slots[j] is None:
            j += 1

        prev_end = matched_slots[i - 1].end if i > 0 and matched_slots[i - 1] is not None else max(0.02, clean_hyp[0].start)
        if j < n_ref and matched_slots[j] is not None:
            next_start = max(prev_end + 0.06 * (j - i), matched_slots[j].start)
        else:
            last_hyp_end = clean_hyp[-1].end if clean_hyp else total_duration
            next_start = min(total_duration, max(prev_end + 0.22 * (j - i), last_hyp_end))

        span = max(0.06 * (j - i), next_start - prev_end)
        weights = [max(2.0, float(len(ref_words[idx]))) for idx in range(i, j)]
        total_w = sum(weights)
        cursor = prev_end
        for offset, idx in enumerate(range(i, j)):
            dur = (weights[offset] / total_w) * span
            end = next_start if idx == j - 1 else cursor + dur
            matched_slots[idx] = WordTiming(
                text=ref_words[idx],
                start=cursor,
                end=max(cursor + 0.05, end),
            )
            cursor = end
        i = j

    result: list[WordTiming] = []
    for idx, item in enumerate(matched_slots):
        assert item is not None
        start = max(0.0, min(item.start, total_duration))
        if result and start < result[-1].end:
            start = result[-1].end
        end = max(start + 0.04, min(item.end, total_duration))
        if idx + 1 < n_ref and matched_slots[idx + 1] is not None:
            nxt_start = matched_slots[idx + 1].start
            if nxt_start > start + 0.04 and end > nxt_start:
                end = nxt_start
        result.append(WordTiming(text=item.text, start=start, end=end))
    return result


def _gemini_audio_align(
    audio_wav: Path,
    narration_text: str,
    total_duration: float,
) -> list[WordTiming] | None:
    """Layer-2 acoustic alignment: sends the compact WAV inline to Gemini Flash to get exact word/phrase timestamps."""
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key or not audio_wav.is_file() or audio_wav.stat().st_size > 15_000_000:
        return None

    ref_words = [w.strip() for w in narration_text.split() if w.strip() and w.strip() not in ("—", "–", "-")]
    if len(ref_words) < 3:
        return None

    # Build numbered word list so Gemini aligns EVERY exact word (or short phrase) to real audio seconds
    indexed_words = " ".join(f"[{i}]{w}" for i, w in enumerate(ref_words))
    prompt = (
        f"Listen carefully to this {total_duration:.2f}s voiceover audio and return exact acoustic start and end "
        f"timestamps (in seconds, float with 2 decimals) for every spoken word in the transcript below.\n"
        f"TRANSCRIPT ({len(ref_words)} words): {indexed_words}\n"
        f'Return ONLY valid JSON: {{"words": [{{"i": 0, "s": 0.12, "e": 0.38}}, ...]}} '
        f"covering indices 0..{len(ref_words) - 1} in strictly increasing time order."
    )

    try:
        b64_wav = base64.b64encode(audio_wav.read_bytes()).decode("ascii")
        parts = [
            {"inline_data": {"mime_type": "audio/wav", "data": b64_wav}},
            {"text": prompt},
        ]
        for model in ("gemini-3.8-flash", "gemini-flash-latest", "gemini-3.5-flash-lite"):
            body = {
                "contents": [{"role": "user", "parts": parts}],
                "generationConfig": {"temperature": 0.0, "responseMimeType": "application/json"},
            }
            req = urllib.request.Request(
                f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                data=json.dumps(body).encode("utf-8"),
                headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=55) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                txt = "".join(p.get("text", "") for p in data["candidates"][0]["content"]["parts"]).strip()
                txt = re.sub(r"^```(?:json)?\s*|\s*```$", "", txt)
                parsed = json.loads(txt)
                items = parsed.get("words") if isinstance(parsed, dict) else None
                if not isinstance(items, list) or len(items) < max(3, int(len(ref_words) * 0.6)):
                    continue

                slots: list[WordTiming | None] = [None] * len(ref_words)
                max_plausible = max(total_duration * 1.65, total_duration + 6.0)
                for it in items:
                    if not isinstance(it, dict):
                        continue
                    idx = int(it.get("i", -1))
                    if 0 <= idx < len(ref_words):
                        s = max(0.0, float(it.get("s", 0.0)))
                        e = max(s + 0.05, float(it.get("e", s + 0.2)))
                        if s <= max_plausible:
                            slots[idx] = WordTiming(text=ref_words[idx], start=s, end=min(e, max_plausible))

                # Reject non-monotonic outliers so one hallucinated timestamp never drags the rest to the end
                last_good_s = -1.0
                for k in range(len(slots)):
                    w = slots[k]
                    if w is None:
                        continue
                    expected_pos = (k / max(len(slots), 1)) * total_duration
                    if w.start < last_good_s - 0.35 or abs(w.start - expected_pos) > max(6.0, total_duration * 0.55):
                        slots[k] = None
                    else:
                        last_good_s = max(last_good_s, w.start)
                if sum(1 for w in slots if w is not None) < max(3, int(len(ref_words) * 0.45)):
                    continue

                # Anchor-calibrate Gemini timestamps ONLY if they drifted past actual FFmpeg speech boundaries
                slots = _calibrate_slots_to_speech(slots, audio_wav, total_duration)

                # Fill any minor gaps smoothly
                n = len(ref_words)
                i = 0
                while i < n:
                    if slots[i] is not None:
                        i += 1
                        continue
                    j = i
                    while j < n and slots[j] is None:
                        j += 1
                    prev_e = slots[i - 1].end if i > 0 and slots[i - 1] is not None else 0.05
                    nxt_s = slots[j].start if j < n and slots[j] is not None else total_duration
                    span = max(0.06 * (j - i), nxt_s - prev_e)
                    cur = prev_e
                    for k in range(i, j):
                        d = span / (j - i)
                        slots[k] = WordTiming(text=ref_words[k], start=cur, end=max(cur + 0.05, cur + d))
                        cur += d
                    i = j

                result: list[WordTiming] = []
                for idx, item in enumerate(slots):
                    assert item is not None
                    s = max(0.0, min(item.start, total_duration))
                    if result and s < result[-1].end:
                        s = result[-1].end
                    e = max(s + 0.04, min(item.end, total_duration))
                    result.append(WordTiming(text=item.text, start=s, end=e))
                print(f"[subtitles] Gemini Audio ({model}) aligned {len(result)} words.", flush=True)
                return result
            except Exception as exc:
                print(f"[subtitles] Gemini Audio alignment ({model}) warn: {exc}", flush=True)
                continue
    except Exception as exc:
        print(f"[subtitles] Gemini Audio alignment error: {exc}", flush=True)
    return None


def _calibrate_slots_to_speech(
    slots: list[WordTiming | None],
    audio_wav: Path,
    total_duration: float,
) -> list[WordTiming | None]:
    """Rescales drifted Gemini word timings to real FFmpeg speech bounds; untouched if already within ±0.40s."""
    valid = [w for w in slots if w is not None]
    if len(valid) < 3:
        return slots
    segments = _detect_speech_segments(audio_wav, total_duration)
    real_start = segments[0][0] if segments else 0.05
    real_end = segments[-1][1] if segments else max(0.5, total_duration - 0.05)
    real_span = max(0.5, real_end - real_start)

    raw_first = valid[0].start
    raw_last = valid[-1].end
    raw_span = max(0.5, raw_last - raw_first)

    over_tail = raw_last > real_end + 0.40
    under_tail = raw_last < real_end - max(1.5, total_duration * 0.12)
    late_start = raw_first > real_start + 0.45
    if not (over_tail or under_tail or late_start):
        return slots

    print(
        f"[subtitles] Calibrating drifted Gemini timings [{raw_first:.2f}..{raw_last:.2f}s] -> real speech [{real_start:.2f}..{real_end:.2f}s]",
        flush=True,
    )
    calibrated: list[WordTiming | None] = []
    for w in slots:
        if w is None:
            calibrated.append(None)
            continue
        ns = real_start + ((w.start - raw_first) / raw_span) * real_span
        ne = real_start + ((w.end - raw_first) / raw_span) * real_span
        ns = max(0.0, min(ns, total_duration))
        ne = max(ns + 0.04, min(ne, total_duration))
        calibrated.append(WordTiming(text=w.text, start=ns, end=ne))
    return calibrated


def _detect_speech_segments(audio_wav: Path, total_duration: float) -> list[tuple[float, float]]:
    """Uses FFmpeg silencedetect to find actual voiced intervals in the WAV."""
    try:
        proc = subprocess.run(
            [
                "ffmpeg",
                "-i",
                str(audio_wav),
                "-af",
                "silencedetect=noise=-32dB:d=0.22",
                "-f",
                "null",
                "-",
            ],
            capture_output=True,
            text=True,
            timeout=25,
        )
        stderr = proc.stderr or ""
        silences: list[tuple[float, float]] = []
        cur_start: float | None = None
        for line in stderr.splitlines():
            m_start = re.search(r"silence_start:\s*([0-9.]+)", line)
            if m_start:
                cur_start = float(m_start.group(1))
                continue
            m_end = re.search(r"silence_end:\s*([0-9.]+)", line)
            if m_end and cur_start is not None:
                silences.append((cur_start, float(m_end.group(1))))
                cur_start = None
        if cur_start is not None and cur_start < total_duration:
            silences.append((cur_start, total_duration))

        speech: list[tuple[float, float]] = []
        cursor = 0.0
        for s_start, s_end in silences:
            if s_start - cursor >= 0.12:
                speech.append((cursor, s_start))
            cursor = max(cursor, s_end)
        if total_duration - cursor >= 0.12:
            speech.append((cursor, total_duration))
        return speech
    except Exception:
        return []


def _silence_aligned_word_timings(
    audio_wav: Path,
    narration_text: str,
    total_duration: float,
) -> list[WordTiming] | None:
    words = [w.strip() for w in narration_text.split() if w.strip() and w.strip() not in ("—", "–", "-")]
    if not words:
        return None
    segments = _detect_speech_segments(audio_wav, total_duration)
    if len(segments) < 2:
        return None

    total_speech = sum(max(0.05, e - s) for s, e in segments)
    if total_speech < 0.5:
        return None

    weights: list[float] = []
    for w in words:
        pause = 0.0
        if w.endswith((".", "!", "?")):
            pause = 1.6
        elif w.endswith((",", ";", ":", "—", "-")):
            pause = 0.7
        weights.append(max(2.0, float(len(w))) + pause)
    total_w = sum(weights)

    def _speech_pos_to_real_time(pos: float) -> float:
        acc = 0.0
        for s, e in segments:
            seg_len = max(0.05, e - s)
            if pos <= acc + seg_len:
                return s + (pos - acc)
            acc += seg_len
        return segments[-1][1]

    result: list[WordTiming] = []
    w_cursor = 0.0
    for idx, (w, weight) in enumerate(zip(words, weights)):
        s_pos = (w_cursor / total_w) * total_speech
        w_cursor += weight
        e_pos = (w_cursor / total_w) * total_speech
        t_start = _speech_pos_to_real_time(s_pos)
        t_end = _speech_pos_to_real_time(e_pos)
        if result and t_start < result[-1].end:
            t_start = result[-1].end
        t_end = max(t_start + 0.06, t_end)
        if idx == len(words) - 1:
            t_end = min(total_duration, max(t_end, segments[-1][1]))
        result.append(WordTiming(text=w, start=t_start, end=t_end))
    return result


def _proportional_word_timings(narration_text: str, total_duration: float) -> list[WordTiming]:
    words = [w.strip() for w in narration_text.split() if w.strip() and w.strip() not in ("—", "–", "-")]
    if not words:
        return []

    weights: list[float] = []
    for w in words:
        pause = 0.0
        if w.endswith((".", "!", "?")):
            pause = 4.5
        elif w.endswith((",", ";", ":", "—", "-")):
            pause = 2.0
        weights.append(max(2.0, float(len(w))) + pause)

    total_w = sum(weights)
    cursor = 0.05
    usable = max(0.5, total_duration - 0.1)
    result: list[WordTiming] = []
    for idx, (w, weight) in enumerate(zip(words, weights)):
        dur = (weight / total_w) * usable
        end = total_duration if idx == len(words) - 1 else cursor + dur
        result.append(WordTiming(text=w, start=cursor, end=max(cursor + 0.08, end)))
        cursor = end
    return result


def _run_whisper_transcribe(
    model: object,
    audio_wav: Path,
    lang_code: str | None,
    narration_text: str,
    use_vad: bool,
) -> list[WordTiming]:
    kwargs: dict[str, object] = {
        "word_timestamps": True,
        "initial_prompt": narration_text[:450],
        "vad_filter": use_vad,
        "condition_on_previous_text": False,
    }
    if lang_code:
        kwargs["language"] = lang_code
    segments, _ = model.transcribe(str(audio_wav), **kwargs)  # type: ignore[attr-defined]
    raw_aligned: list[WordTiming] = []
    for seg in segments:
        for w in seg.words or []:
            token = (w.word or "").strip()
            if not token:
                continue
            start = max(0.0, float(w.start))
            end = max(start + 0.05, float(w.end))
            raw_aligned.append(WordTiming(text=token, start=start, end=end))
    return raw_aligned


def align_words(
    audio_wav: Path,
    narration_text: str,
    language: str,
    total_duration: float,
    allow_whisper: bool = True,
) -> tuple[list[WordTiming], str]:
    """Returns (word_timings, method_used): faster-whisper (base->tiny) -> Gemini Audio -> silence-aligned -> proportional."""
    if allow_whisper:
        try:
            from faster_whisper import WhisperModel  # type: ignore

            lang_code = _normalize_whisper_lang(language)
            raw_aligned: list[WordTiming] = []
            used_model = ""
            # Lightweight models first (140MB base, 75MB tiny) for fast reliable GitHub Actions execution
            for model_size in ("base", "tiny"):
                try:
                    print(
                        f"[subtitles] Aligning words with faster-whisper ({model_size}, lang={lang_code or 'auto'})...",
                        flush=True,
                    )
                    model = WhisperModel(model_size, device="cpu", compute_type="int8")
                    try:
                        try:
                            raw_aligned = _run_whisper_transcribe(model, audio_wav, lang_code, narration_text, use_vad=True)
                        except Exception:
                            raw_aligned = _run_whisper_transcribe(model, audio_wav, lang_code, narration_text, use_vad=False)
                    except Exception as no_vad_exc:
                        print(f"[subtitles] Whisper {model_size} error: {no_vad_exc}", flush=True)
                        raw_aligned = []
                    if len(raw_aligned) >= 3:
                        used_model = model_size
                        break
                except Exception as m_exc:
                    print(f"[subtitles] Whisper {model_size} init/run failed ({m_exc}); trying next...", flush=True)
                    continue

            if len(raw_aligned) >= 3:
                snapped = _snap_to_narration(raw_aligned, narration_text, total_duration)
                if snapped:
                    print(
                        f"[subtitles] Whisper ({used_model}) aligned {len(raw_aligned)} raw -> {len(snapped)} snapped words.",
                        flush=True,
                    )
                    return snapped, f"whisper-{used_model}"
                print(
                    f"[subtitles] Whisper ({used_model}) snap match too low; falling back to Gemini Audio alignment instead of raw transcript.",
                    flush=True,
                )
            print("[subtitles] Whisper returned too few words; trying Gemini Audio alignment.", flush=True)
        except Exception as exc:
            print(f"[subtitles] faster-whisper unavailable ({exc}); trying Gemini Audio alignment.", flush=True)

        # Layer 2: Gemini Audio acoustic alignment (zero local model dependency!)
        gemini_aligned = _gemini_audio_align(audio_wav, narration_text, total_duration)
        if gemini_aligned:
            return gemini_aligned, "gemini-aligned"

    silence_aligned = _silence_aligned_word_timings(audio_wav, narration_text, total_duration)
    if silence_aligned:
        print(f"[subtitles] Silence-aligned {len(silence_aligned)} words via FFmpeg.", flush=True)
        return silence_aligned, "silence-aligned"

    return _proportional_word_timings(narration_text, total_duration), "proportional"


def group_word_chunks(words: list[WordTiming], max_words: int = 3, max_chars: int = 22) -> list[list[WordTiming]]:
    """Groups word timings into punchy 2-3 word chunks for modern vertical shorts."""
    chunks: list[list[WordTiming]] = []
    current: list[WordTiming] = []
    current_chars = 0

    for w in words:
        token_len = len(w.text)
        should_split = (
            current
            and (
                len(current) >= max_words
                or (current_chars + 1 + token_len > max_chars)
                or current[-1].text.endswith((".", "!", "?"))
            )
        )
        if should_split:
            chunks.append(current)
            current = []
            current_chars = 0

        current.append(w)
        current_chars += token_len + (1 if current_chars > 0 else 0)

    if current:
        chunks.append(current)
    return chunks
