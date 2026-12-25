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
    speaker: str = ""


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
    return re.sub(r"[^\w]|_", "", text.lower(), flags=re.UNICODE)


def _split_narration_words(narration_text: str) -> list[str]:
    return [w.strip() for w in narration_text.split() if w.strip() and w.strip() not in ("—", "–", "-")]


def _merge_subword_tokens(raw_words: list[WordTiming]) -> list[WordTiming]:
    """Re-joins hyphenated/apostrophe sub-words (e.g. 'well' + '-known', "don" + "'t.")."""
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


_WHISPER_HALLUCINATION_NORMS = {
    "yeah", "yep", "yes", "okay", "ok", "thanks", "thank", "watching", "subscribe",
    "subtitle", "subtitles", "amara", "org",
}


def _strip_whisper_hallucination_tokens(
    words: list[WordTiming],
    narration_text: str,
) -> list[WordTiming]:
    """Drops stray Whisper tail/edge hallucination words (e.g. English "Yeah.") absent from ground-truth narration."""
    if not words:
        return words
    from core.i18n import get_all_locale_list
    halluc_set = _WHISPER_HALLUCINATION_NORMS | {w.lower() for w in get_all_locale_list("whisper_hallucinations")}
    ref_set = {_norm_token(w) for w in _split_narration_words(narration_text)}
    out = list(words)
    while out:
        tail_n = _norm_token(out[-1].text)
        if tail_n and tail_n in halluc_set and tail_n not in ref_set:
            out.pop()
            continue
        break
    while out:
        head_n = _norm_token(out[0].text)
        if head_n and head_n in halluc_set and head_n not in ref_set:
            out.pop(0)
            continue
        break
    return out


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


def _speech_overlap_in_range(segments: list[tuple[float, float]], a: float, b: float) -> float:
    """Returns total seconds of voiced speech inside [a, b]."""
    if b <= a or not segments:
        return 0.0
    total = 0.0
    for s, e in segments:
        lo = max(a, s)
        hi = min(b, e)
        if hi > lo:
            total += hi - lo
    return total


def _validate_alignment(
    words: list[WordTiming],
    expected_count: int,
    total_duration: float,
    narration_text: str,
    audio_wav: Path | None = None,
    speech_segments: list[tuple[float, float]] | None = None,
) -> tuple[bool, str]:
    """Sanity-checks aligned word timings to reject Whisper/Gemini drift, dead gaps, compressed bursts, or dropped tails."""
    if not words or len(words) != expected_count:
        return False, f"word_count_mismatch({len(words)}!={expected_count})"
    if total_duration <= 0.5:
        return True, "ok"

    # 1. Monotonicity & tail overflow check (catches words crushed at total_duration)
    overflow_words = 0
    short_words = 0
    max_short_run = 0
    cur_short_run = 0
    for idx, w in enumerate(words):
        if w.start < -0.05 or w.end < w.start:
            return False, f"invalid_bounds(idx={idx})"
        if idx > 0 and w.start < words[idx - 1].start - 0.05:
            return False, f"non_monotonic(idx={idx})"
        if w.start >= total_duration - 0.05 and idx < len(words) - 2:
            overflow_words += 1
        dur = w.end - w.start
        if dur <= 0.085:
            short_words += 1
            cur_short_run += 1
            max_short_run = max(max_short_run, cur_short_run)
        else:
            cur_short_run = 0

    if overflow_words >= 2:
        return False, f"tail_overflow({overflow_words}_words_at_end)"
    if len(words) >= 8 and (max_short_run >= 4 or (short_words / len(words)) > 0.14):
        return False, f"compressed_burst(run={max_short_run},short={short_words}/{len(words)})"

    segs = speech_segments
    if segs is None and audio_wav and audio_wav.is_file():
        segs = _detect_speech_segments(audio_wav, total_duration)

    # 2. Coverage check against actual voiced boundaries
    real_start = segs[0][0] if segs else 0.05
    real_end = segs[-1][1] if segs else max(0.5, total_duration - 0.1)
    if words[0].start > real_start + 2.2:
        return False, f"late_start({words[0].start:.2f}s_vs_{real_start:.2f}s)"
    if words[-1].end < real_end - max(2.5, total_duration * 0.10):
        return False, f"early_end({words[-1].end:.2f}s_vs_{real_end:.2f}s)"

    # 3. False dead-gap check: reject >2.2s gap between consecutive words if voiced speech occurs inside it
    for idx in range(1, len(words)):
        gap_s = words[idx - 1].end
        gap_e = words[idx].start
        gap = gap_e - gap_s
        if gap > 2.2:
            if segs:
                voiced_in_gap = _speech_overlap_in_range(segs, gap_s, gap_e)
                if voiced_in_gap >= 1.2:
                    return False, f"false_gap({gap:.2f}s_at_{gap_s:.2f}s,voiced={voiced_in_gap:.2f}s)"
            elif gap > max(3.5, total_duration * 0.12):
                return False, f"excessive_gap({gap:.2f}s_at_{gap_s:.2f}s)"

    # 4. Mid-track pacing drift check vs. silence-aligned (or proportional) baseline
    if len(words) >= 16:
        baseline = (
            _silence_aligned_word_timings(audio_wav, narration_text, total_duration, precomputed_segments=segs)
            if audio_wav and audio_wav.is_file()
            else None
        ) or _proportional_word_timings(narration_text, total_duration)
        if len(baseline) == len(words):
            max_drift_allowed = max(4.0, total_duration * 0.15)
            for frac in (0.25, 0.50, 0.75):
                q_idx = min(len(words) - 1, max(0, int(len(words) * frac)))
                drift = abs(words[q_idx].start - baseline[q_idx].start)
                if drift > max_drift_allowed:
                    return False, f"timing_drift(at_{int(frac*100)}%:{words[q_idx].start:.2f}s_vs_{baseline[q_idx].start:.2f}s)"

    return True, "ok"


def _snap_to_narration(
    whisper_words: list[WordTiming],
    narration_text: str,
    total_duration: float,
    audio_wav: Path | None = None,
) -> list[WordTiming] | None:
    """Aligns Whisper timings onto exact ground-truth narration_text words (time-bounded exact + fuzzy anchors)."""
    ref_words = _split_narration_words(narration_text)
    if not ref_words or not whisper_words:
        return None

    clean_hyp = _strip_whisper_hallucination_tokens(
        _strip_trailing_hallucination_burst(_merge_subword_tokens(whisper_words)),
        narration_text,
    )
    if not clean_hyp:
        return None

    segs = _detect_speech_segments(audio_wav, total_duration) if (audio_wav and audio_wav.is_file()) else []
    baseline = (
        _silence_aligned_word_timings(audio_wav, narration_text, total_duration, precomputed_segments=segs)
        if (audio_wav and audio_wav.is_file())
        else None
    ) or _proportional_word_timings(narration_text, total_duration)
    expected_starts = [w.start for w in baseline] if len(baseline) == len(ref_words) else [
        (i / max(1, len(ref_words))) * total_duration for i in range(len(ref_words))
    ]
    anchor_window = max(4.5, total_duration * 0.18)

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
            # Reject time-travel anchors (e.g., stop-word matched 15s away in another sentence)
            if abs(hw.start - expected_starts[r_idx]) > anchor_window:
                continue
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
                if abs(clean_hyp[h_idx].start - expected_starts[r_idx]) > anchor_window:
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

    min_matches = max(2, int(len(ref_words) * 0.45))
    if matched_count < min_matches:
        return None
    if n_ref >= 20:
        second_half_matches = sum(1 for w in matched_slots[n_ref // 2 :] if w is not None)
        if second_half_matches < max(2, int((n_ref - n_ref // 2) * 0.25)):
            return None

    i = 0
    while i < n_ref:
        if matched_slots[i] is not None:
            i += 1
            continue
        j = i
        while j < n_ref and matched_slots[j] is None:
            j += 1

        prev_end = (
            matched_slots[i - 1].end
            if i > 0 and matched_slots[i - 1] is not None
            else max(0.02, min(expected_starts[0], clean_hyp[0].start))
        )
        if j < n_ref and matched_slots[j] is not None:
            next_start = max(prev_end + 0.06 * (j - i), matched_slots[j].start)
        else:
            real_end = segs[-1][1] if segs else total_duration
            last_hyp_end = min(total_duration, clean_hyp[-1].end) if clean_hyp else real_end
            next_start = min(total_duration, max(prev_end + 0.22 * (j - i), min(real_end, max(last_hyp_end, real_end - 0.5))))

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

    ok, reason = _validate_alignment(
        result,
        expected_count=len(ref_words),
        total_duration=total_duration,
        narration_text=narration_text,
        audio_wav=audio_wav,
        speech_segments=segs if segs else None,
    )
    if not ok:
        print(f"[subtitles] Whisper snap rejected by validator: {reason}", flush=True)
        return None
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

    ref_words = _split_narration_words(narration_text)
    if len(ref_words) < 3:
        return None

    segs = _detect_speech_segments(audio_wav, total_duration)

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
        from core.http_retry import urlopen_with_retry
        for model in ("gemini-4-hydrogen", "gemini-3.8-flash", "gemini-flash-latest", "gemini-3.5-flash-lite"):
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
                with urlopen_with_retry(req, timeout=35, max_attempts=1) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                txt = "".join(p.get("text", "") for p in data["candidates"][0]["content"]["parts"]).strip()
                txt = re.sub(r"^```(?:json)?\s*|\s*```$", "", txt)
                parsed = json.loads(txt)
                items = parsed.get("words") if isinstance(parsed, dict) else None
                if not isinstance(items, list) or len(items) < max(3, int(len(ref_words) * 0.65)):
                    continue

                slots: list[WordTiming | None] = [None] * len(ref_words)
                max_plausible = max(total_duration * 1.45, total_duration + 5.0)
                for it in items:
                    if not isinstance(it, dict):
                        continue
                    idx = int(it.get("i", -1))
                    if 0 <= idx < len(ref_words):
                        s = max(0.0, float(it.get("s", 0.0)))
                        e = max(s + 0.05, float(it.get("e", s + 0.2)))
                        if s <= max_plausible:
                            slots[idx] = WordTiming(text=ref_words[idx], start=s, end=min(e, max_plausible))

                # Reject non-monotonic or drifted outliers before calibration
                last_good_s = -1.0
                drift_cap = max(4.5, total_duration * 0.20)
                for k in range(len(slots)):
                    w = slots[k]
                    if w is None:
                        continue
                    expected_pos = (k / max(len(slots), 1)) * total_duration
                    if w.start < last_good_s - 0.35 or abs(w.start - expected_pos) > drift_cap:
                        slots[k] = None
                    else:
                        last_good_s = max(last_good_s, w.start)
                if sum(1 for w in slots if w is not None) < max(3, int(len(ref_words) * 0.55)):
                    continue

                # Anchor-calibrate Gemini timestamps ONLY if they drifted past actual FFmpeg speech boundaries
                slots = _calibrate_slots_to_speech(slots, audio_wav, total_duration, precomputed_segments=segs)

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

                ok, reason = _validate_alignment(
                    result,
                    expected_count=len(ref_words),
                    total_duration=total_duration,
                    narration_text=narration_text,
                    audio_wav=audio_wav,
                    speech_segments=segs if segs else None,
                )
                if not ok:
                    print(f"[subtitles] Gemini Audio ({model}) rejected by validator: {reason}", flush=True)
                    continue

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
    precomputed_segments: list[tuple[float, float]] | None = None,
) -> list[WordTiming | None]:
    """Rescales drifted Gemini word timings to real FFmpeg speech bounds; untouched if already within ±0.40s."""
    valid = [w for w in slots if w is not None]
    if len(valid) < 3:
        return slots
    segments = precomputed_segments if precomputed_segments is not None else _detect_speech_segments(audio_wav, total_duration)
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
    precomputed_segments: list[tuple[float, float]] | None = None,
) -> list[WordTiming] | None:
    words = _split_narration_words(narration_text)
    if not words:
        return None
    segments = precomputed_segments if precomputed_segments is not None else _detect_speech_segments(audio_wav, total_duration)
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
        t_end = min(total_duration, max(t_start + 0.06, t_end))
        if idx == len(words) - 1:
            t_end = min(total_duration, max(t_end, segments[-1][1]))
        result.append(WordTiming(text=w, start=t_start, end=t_end))
    return result


def _proportional_word_timings(narration_text: str, total_duration: float) -> list[WordTiming]:
    words = _split_narration_words(narration_text)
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


def _decode_wav_to_16k_f32_bytes(audio_wav: Path) -> bytes:
    """Decodes audio to 16kHz mono float32 PCM bytes without PyAV (immune to PyAV metadata_errors breakage)."""
    import shutil
    if shutil.which("ffmpeg"):
        proc = subprocess.run(
            [
                "ffmpeg",
                "-v", "error",
                "-i", str(audio_wav),
                "-ac", "1",
                "-ar", "16000",
                "-f", "f32le",
                "-",
            ],
            capture_output=True,
            check=True,
            timeout=30,
        )
        if proc.stdout:
            return proc.stdout
    import struct
    import wave
    with wave.open(str(audio_wav), "rb") as wf:
        sr = wf.getframerate()
        nch = wf.getnchannels()
        raw = wf.readframes(wf.getnframes())
    total_i16 = len(raw) // 2
    samples = struct.unpack(f"<{total_i16}h", raw)
    if nch > 1:
        samples = samples[::nch]
    if not samples:
        return b""
    if sr == 16000:
        floats = [s / 32768.0 for s in samples]
    else:
        ratio = sr / 16000.0
        out_n = max(1, int(round(len(samples) / ratio)))
        max_i = len(samples) - 1
        floats = []
        for i in range(out_n):
            pos = i * ratio
            i0 = int(pos)
            frac = pos - i0
            i1 = min(max_i, i0 + 1)
            floats.append((samples[i0] * (1.0 - frac) + samples[i1] * frac) / 32768.0)
    return struct.pack(f"<{len(floats)}f", *floats)


def _load_audio_16k_float32(audio_wav: Path) -> object:
    """Returns a writable 16kHz mono float32 numpy array for faster-whisper (bypasses PyAV av.open)."""
    import numpy as np  # type: ignore
    raw_f32 = _decode_wav_to_16k_f32_bytes(audio_wav)
    if not raw_f32:
        raise ValueError(f"Decoded audio is empty: {audio_wav}")
    return np.frombuffer(raw_f32, dtype=np.float32).copy()


def _run_whisper_transcribe(
    model: object,
    audio_wav: Path,
    lang_code: str | None,
    narration_text: str,
    use_vad: bool,
) -> list[WordTiming]:
    kwargs: dict[str, object] = {
        "word_timestamps": True,
        "initial_prompt": narration_text[:280],
        "vad_filter": use_vad,
        "condition_on_previous_text": False,
    }
    if use_vad:
        kwargs["vad_parameters"] = {"min_silence_duration_ms": 400}
    if lang_code:
        kwargs["language"] = lang_code
    audio_input: object = str(audio_wav)
    try:
        audio_input = _load_audio_16k_float32(audio_wav)
    except Exception as dec_exc:
        print(f"[subtitles] Direct 16kHz decode fallback to path: {dec_exc}", flush=True)
    segments, _ = model.transcribe(audio_input, **kwargs)  # type: ignore[attr-defined]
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
            # Lightweight models first (140MB base, 75MB tiny) for fast reliable GitHub Actions execution
            for model_size in ("base", "tiny"):
                try:
                    print(
                        f"[subtitles] Aligning words with faster-whisper ({model_size}, lang={lang_code or 'auto'})...",
                        flush=True,
                    )
                    model = WhisperModel(model_size, device="cpu", compute_type="int8")
                    raw_aligned: list[WordTiming] = []
                    for use_vad in (True, False):
                        try:
                            raw_aligned = _run_whisper_transcribe(model, audio_wav, lang_code, narration_text, use_vad=use_vad)
                        except Exception as w_exc:
                            print(f"[subtitles] Whisper {model_size} (vad={use_vad}) warn: {w_exc}", flush=True)
                            raw_aligned = []
                        if len(raw_aligned) >= 3:
                            snapped = _snap_to_narration(raw_aligned, narration_text, total_duration, audio_wav=audio_wav)
                            if snapped:
                                print(
                                    f"[subtitles] Whisper ({model_size}, vad={use_vad}) aligned {len(raw_aligned)} raw -> {len(snapped)} validated words.",
                                    flush=True,
                                )
                                return snapped, f"whisper-{model_size}"
                    print(
                        f"[subtitles] Whisper ({model_size}) failed validation; trying next layer...",
                        flush=True,
                    )
                except Exception as m_exc:
                    print(f"[subtitles] Whisper {model_size} init/run failed ({m_exc}); trying next...", flush=True)
                    continue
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


def join_beats_narration(beats: list[dict[str, object]]) -> tuple[str, set[int]]:
    """Joins beat narrations, auto-closing missing sentence punctuation before capitalized next beats, and returns beat-end word indices."""
    raw_parts = [str(b.get("narration") or "").strip() for b in beats if isinstance(b, dict)]
    non_empty = [s for s in raw_parts if s]
    cleaned_parts: list[str] = []
    beat_end_indices: set[int] = set()
    word_cursor = 0
    for i, part in enumerate(non_empty):
        nxt = non_empty[i + 1] if i + 1 < len(non_empty) else ""
        core_part = part.rstrip('»"”\')]}')
        if core_part and core_part[-1] not in ".!?…,:;—–-":
            if not nxt or nxt[0].isupper():
                part = f"{part}."
        cleaned_parts.append(part)
        w_cnt = len(_split_narration_words(part))
        if w_cnt > 0:
            word_cursor += w_cnt
            beat_end_indices.add(word_cursor - 1)
    return " ".join(cleaned_parts).strip(), beat_end_indices


def group_word_chunks(
    words: list[WordTiming],
    max_words: int = 3,
    max_chars: int = 22,
    break_after_indices: set[int] | None = None,
) -> list[list[WordTiming]]:
    """Groups word timings into punchy 2-3 word chunks, never gluing adjacent beats or speakers together."""
    chunks: list[list[WordTiming]] = []
    current: list[WordTiming] = []
    current_chars = 0

    for idx, w in enumerate(words):
        token_len = len(w.text)
        should_split = (
            current
            and (
                len(current) >= max_words
                or (current_chars + 1 + token_len > max_chars)
                or current[-1].text.endswith((".", "!", "?", "…"))
                or (w.speaker != current[-1].speaker)
                or bool(break_after_indices and (idx - 1) in break_after_indices)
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


def align_dialogue_turns(
    turn_segments: list[dict[str, object]],
    total_duration: float,
) -> tuple[list[WordTiming], str]:
    """Strict turn-locked forced alignment for T4 dialogues (100% verbatim script words, zero cross-speaker drift)."""
    all_words: list[WordTiming] = []
    for seg in turn_segments:
        text = str(seg.get("narration") or "").strip()
        spk = str(seg.get("speaker") or "A").strip().upper()
        t_s = max(0.0, float(seg.get("start") or 0.0))
        t_e = min(total_duration, max(t_s + 0.12, float(seg.get("end") or (t_s + 1.0))))
        words = _split_narration_words(text)
        if not words:
            continue
        weights: list[float] = []
        for w in words:
            pause = 2.6 if w.endswith((".", "!", "?")) else (1.2 if w.endswith((",", ";", ":", "—", "-")) else 0.0)
            weights.append(max(2.0, float(len(w))) + pause)
        total_w = sum(weights)
        span = max(0.10, t_e - t_s)
        cursor = t_s
        for idx, (w, wt) in enumerate(zip(words, weights)):
            dur = (wt / total_w) * span
            w_end = t_e if idx == len(words) - 1 else min(t_e, cursor + dur)
            if all_words and cursor < all_words[-1].end:
                cursor = all_words[-1].end
            w_end = max(cursor + 0.05, min(total_duration, w_end))
            all_words.append(WordTiming(text=w, start=cursor, end=w_end, speaker=spk))
            cursor = w_end
    return all_words, "dialogue-forced-align"
