"""Word-level subtitle alignment via faster-whisper with narration snapping & proportional fallback."""

from __future__ import annotations

from dataclasses import dataclass
import difflib
from pathlib import Path
import re


@dataclass(frozen=True)
class WordTiming:
    text: str
    start: float
    end: float


_SUBWORD_PREFIXES = ("-", "–", "—", "'", "’", "`", ".", ",", "!", "?", ":", ";")
_JOIN_PREV_SUFFIXES = ("-", "–", "'", "’", "`")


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
    """Aligns Whisper timings onto exact ground-truth narration_text words.

    Eliminates end-of-audio Whisper hallucinations and guarantees exact Ukrainian spelling,
    hyphens, apostrophes, and punctuation.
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
            matched_count += 1

    if matched_count < max(2, int(len(ref_words) * 0.4)):
        return None

    # Fill unmatched gaps smoothly between neighboring matched anchors
    i = 0
    n = len(ref_words)
    while i < n:
        if matched_slots[i] is not None:
            i += 1
            continue
        j = i
        while j < n and matched_slots[j] is None:
            j += 1

        prev_end = matched_slots[i - 1].end if i > 0 and matched_slots[i - 1] is not None else 0.05
        if j < n and matched_slots[j] is not None:
            next_start = max(prev_end + 0.06 * (j - i), matched_slots[j].start)
        else:
            next_start = min(total_duration, max(prev_end + 0.25 * (j - i), total_duration - 0.05))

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
        if idx + 1 < n and matched_slots[idx + 1] is not None:
            nxt_start = matched_slots[idx + 1].start
            if nxt_start > start + 0.04 and end > nxt_start:
                end = nxt_start
        result.append(WordTiming(text=item.text, start=start, end=end))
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


def align_words(
    audio_wav: Path,
    narration_text: str,
    language: str,
    total_duration: float,
    allow_whisper: bool = True,
) -> tuple[list[WordTiming], str]:
    """Returns (word_timings, method_used). Uses faster-whisper snapped to narration_text."""
    if allow_whisper:
        try:
            from faster_whisper import WhisperModel  # type: ignore

            print(f"[subtitles] Aligning words with faster-whisper (base, lang={language})...", flush=True)
            model = WhisperModel("base", device="cpu", compute_type="int8")
            segments, _ = model.transcribe(
                str(audio_wav),
                language=language,
                word_timestamps=True,
                initial_prompt=narration_text,
                vad_filter=True,
                condition_on_previous_text=False,
            )
            raw_aligned: list[WordTiming] = []
            for seg in segments:
                for w in seg.words or []:
                    token = (w.word or "").strip()
                    if not token:
                        continue
                    start = max(0.0, float(w.start))
                    end = max(start + 0.05, float(w.end))
                    raw_aligned.append(WordTiming(text=token, start=start, end=end))

            if len(raw_aligned) >= 3:
                snapped = _snap_to_narration(raw_aligned, narration_text, total_duration)
                if snapped:
                    print(
                        f"[subtitles] Whisper aligned {len(raw_aligned)} raw -> {len(snapped)} snapped words.",
                        flush=True,
                    )
                    return snapped, "faster-whisper"
                merged = _strip_trailing_hallucination_burst(_merge_subword_tokens(raw_aligned))
                if len(merged) >= 3:
                    print(f"[subtitles] Whisper aligned {len(merged)} merged words.", flush=True)
                    return merged, "faster-whisper"
            print("[subtitles] Whisper returned too few words; using proportional fallback.", flush=True)
        except Exception as exc:
            print(f"[subtitles] faster-whisper unavailable ({exc}); using proportional fallback.", flush=True)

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
