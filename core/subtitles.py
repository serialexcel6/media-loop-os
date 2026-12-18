"""Word-level subtitle alignment via faster-whisper with smart proportional fallback."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class WordTiming:
    text: str
    start: float
    end: float


def _proportional_word_timings(narration_text: str, total_duration: float) -> list[WordTiming]:
    words = [w.strip() for w in narration_text.split() if w.strip()]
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
    """Returns (word_timings, method_used). Uses faster-whisper when installed."""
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
            )
            aligned: list[WordTiming] = []
            for seg in segments:
                for w in seg.words or []:
                    token = (w.word or "").strip()
                    if not token:
                        continue
                    start = max(0.0, float(w.start))
                    end = max(start + 0.08, float(w.end))
                    aligned.append(WordTiming(text=token, start=start, end=end))

            if len(aligned) >= 3:
                print(f"[subtitles] Whisper aligned {len(aligned)} words.", flush=True)
                return aligned, "faster-whisper"
            print("[subtitles] Whisper returned too few words; using proportional fallback.", flush=True)
        except Exception as exc:
            print(f"[subtitles] faster-whisper unavailable ({exc}); using proportional fallback.", flush=True)

    return _proportional_word_timings(narration_text, total_duration), "proportional"


def group_word_chunks(words: list[WordTiming], max_words: int = 3, max_chars: int = 20) -> list[list[WordTiming]]:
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
                or (current_chars + 1 + token_len > max_chars and len(current) >= 2)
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
