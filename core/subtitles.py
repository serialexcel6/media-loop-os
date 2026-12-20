"""Word-level subtitle alignment via faster-whisper (small/base) with fuzzy narration snapping & silence-aware fallback."""

from __future__ import annotations

from dataclasses import dataclass
import difflib
from pathlib import Path
import re
import subprocess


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
    # Handle BCP-47 like "uk-UA", "en-US", "pt-BR"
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
    """Aligns Whisper timings onto exact ground-truth narration_text words (exact + fuzzy anchor matching).

    Eliminates end-of-audio Whisper hallucinations and guarantees exact Ukrainian spelling,
    hyphens, apostrophes, and punctuation while preserving true acoustic word timestamps.
    """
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

    # Pass 1: exact normalized matches via SequenceMatcher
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

    # Pass 2: fuzzy anchor match inside unmatched gaps (handles Ukrainian inflections / compound splits)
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
            if best_h >= 0 and best_ratio >= 0.62:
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

    if matched_count < max(2, int(len(ref_words) * 0.32)):
        return None

    # Pass 3: fill remaining unmatched gaps smoothly between neighboring matched anchors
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

    # Final strict monotonicity pass so no two words ever overlap or exceed total_duration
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


def _detect_speech_segments(audio_wav: Path, total_duration: float) -> list[tuple[float, float]]:
    """Uses FFmpeg silencedetect to find actual voiced intervals in the WAV (zero-dependency fallback)."""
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
    """Distributes words strictly across actual voiced speech intervals detected by FFmpeg."""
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

    # Map cumulative word weights onto piecewise speech timeline (skipping silences!)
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
    """Returns (word_timings, method_used). Uses faster-whisper (small->base) snapped to narration_text,
    with FFmpeg silence-aligned fallback before proportional."""
    if allow_whisper:
        try:
            from faster_whisper import WhisperModel  # type: ignore

            lang_code = _normalize_whisper_lang(language)
            raw_aligned: list[WordTiming] = []
            used_model = ""
            for model_size in ("small", "base"):
                try:
                    print(
                        f"[subtitles] Aligning words with faster-whisper ({model_size}, lang={lang_code or 'auto'})...",
                        flush=True,
                    )
                    model = WhisperModel(model_size, device="cpu", compute_type="int8")
                    try:
                        raw_aligned = _run_whisper_transcribe(model, audio_wav, lang_code, narration_text, use_vad=True)
                    except Exception as vad_exc:
                        print(f"[subtitles] Whisper VAD error ({vad_exc}); retrying without VAD...", flush=True)
                        raw_aligned = []
                    if len(raw_aligned) < 3:
                        raw_aligned = _run_whisper_transcribe(model, audio_wav, lang_code, narration_text, use_vad=False)
                    if len(raw_aligned) >= 3:
                        used_model = model_size
                        break
                except Exception as m_exc:
                    print(f"[subtitles] Whisper {model_size} failed ({m_exc}); trying next...", flush=True)
                    continue

            if len(raw_aligned) >= 3:
                snapped = _snap_to_narration(raw_aligned, narration_text, total_duration)
                if snapped:
                    print(
                        f"[subtitles] Whisper ({used_model}) aligned {len(raw_aligned)} raw -> {len(snapped)} snapped words.",
                        flush=True,
                    )
                    return snapped, f"whisper-{used_model}"
                merged = _strip_trailing_hallucination_burst(_merge_subword_tokens(raw_aligned))
                if len(merged) >= 3:
                    print(f"[subtitles] Whisper ({used_model}) aligned {len(merged)} merged words.", flush=True)
                    return merged, f"whisper-{used_model}"
            print("[subtitles] Whisper returned too few words; trying silence-aligned fallback.", flush=True)
        except Exception as exc:
            print(f"[subtitles] faster-whisper unavailable ({exc}); trying silence-aligned fallback.", flush=True)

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
