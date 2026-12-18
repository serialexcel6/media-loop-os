"""Render Engine: builds 1080x1920 vertical MP4 with modern interactive word-highlighted ASS captions."""

from __future__ import annotations

import json
from pathlib import Path
import subprocess
from typing import Any

from core.subtitles import WordTiming, align_words, group_word_chunks


def _format_ass_time(seconds: float) -> str:
    total_cs = max(0, int(round(seconds * 100)))
    cs = total_cs % 100
    total_s = total_cs // 100
    s = total_s % 60
    total_m = total_s // 60
    m = total_m % 60
    h = total_m // 60
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def _escape_ass_text(text: str) -> str:
    return text.replace("\\", "\\\\").replace("{", "(").replace("}", ")").strip()


def build_interactive_ass(
    ass_path: Path,
    brand_label: str,
    chunks: list[list[WordTiming]],
    total_duration: float,
) -> None:
    """Creates 1080x1920 safe-zone ASS file with live word-by-word highlight + clean compact header."""
    header = """[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: BrandTag,DejaVu Sans,26,&H009AA8C7,&H000000FF,&H00000000,&H64000000,1,0,0,0,100,100,3,0,1,2,0,8,100,100,150,1
Style: Caption,DejaVu Sans,76,&H00FFFFFF,&H000000FF,&H00090D16,&H80000000,1,0,0,0,100,100,0,0,1,6,3,5,90,90,260,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    # ASS colors are &HBBGGRR: bright gold #FFD166 -> &H0066D1FF, crisp white -> &H00FFFFFF
    active_open = r"{\c&H0066D1FF&\fscx108\fscy108}"
    active_close = r"{\c&H00FFFFFF&\fscx100\fscy100}"

    events: list[str] = []
    end_all = _format_ass_time(total_duration)
    safe_brand = _escape_ass_text(brand_label.upper()[:24])
    events.append(f"Dialogue: 0,0:00:00.00,{end_all},BrandTag,,0,0,0,,{{\\fad(250,250)}}{safe_brand}")

    for chunk_idx, chunk in enumerate(chunks):
        next_chunk_start = chunks[chunk_idx + 1][0].start if chunk_idx + 1 < len(chunks) else total_duration
        for word_idx, word in enumerate(chunk):
            w_start = word.start
            if word_idx + 1 < len(chunk):
                w_end = max(w_start + 0.08, chunk[word_idx + 1].start)
            else:
                w_end = min(next_chunk_start, max(word.end + 0.15, w_start + 0.12))
                w_end = max(w_start + 0.08, w_end)

            styled_words: list[str] = []
            for j, item in enumerate(chunk):
                escaped = _escape_ass_text(item.text)
                if j == word_idx:
                    styled_words.append(f"{active_open}{escaped}{active_close}")
                else:
                    styled_words.append(escaped)

            line_text = " ".join(styled_words)
            fade = r"{\fad(80,0)}" if word_idx == 0 else ""
            events.append(
                f"Dialogue: 1,{_format_ass_time(w_start)},{_format_ass_time(w_end)},Caption,,0,0,0,,{fade}{line_text}"
            )

    ass_path.write_text(header + "\n".join(events) + "\n", encoding="utf-8")


def render_vertical_video(
    audio_wav: Path,
    output_mp4: Path,
    brand_label: str,
    brand_language: str,
    script: dict[str, Any],
    duration: float,
    allow_whisper: bool = True,
) -> dict[str, Any]:
    """Renders 1080x1920 H.264/AAC MP4 with word-highlighted ASS captions & Render QA."""
    output_mp4.parent.mkdir(parents=True, exist_ok=True)
    ass_path = output_mp4.with_suffix(".ass")

    narration_text = " ".join(str(b.get("narration", "")).strip() for b in script["beats"]).strip()
    words, align_method = align_words(
        audio_wav=audio_wav,
        narration_text=narration_text,
        language=brand_language,
        total_duration=duration,
        allow_whisper=allow_whisper,
    )
    chunks = group_word_chunks(words, max_words=3, max_chars=20)
    build_interactive_ass(ass_path, brand_label, chunks, duration)

    ass_filter_path = str(ass_path).replace("\\", "/").replace(":", r"\:")
    total_dur = duration + 0.4

    # Clean dark editorial canvas + centered animated progress bar + interactive word-highlighted captions
    vf = (
        f"drawbox=x=100:y=205:w=880:h=4:color=0x1E293B@0.95:t=fill,"
        f"drawbox=x=100:y=205:w='min(880,880*t/{total_dur:.2f})':h=4:color=0xFFD166@0.95:t=fill,"
        f"ass='{ass_filter_path}'"
    )

    cmd = [
        "ffmpeg",
        "-y",
        "-f",
        "lavfi",
        "-i",
        f"color=c=0x0A0E17:s=1080x1920:r=30:d={total_dur:.2f}",
        "-i",
        str(audio_wav),
        "-vf",
        vf,
        "-af",
        "loudnorm=I=-16:TP=-1.5:LRA=11,apad=pad_dur=0.4",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "21",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-ar",
        "44100",
        "-ac",
        "2",
        "-movflags",
        "+faststart",
        "-shortest",
        str(output_mp4),
    ]
    subprocess.run(cmd, check=True)
    qa = verify_render_qa(output_mp4, expected_duration=duration)
    qa["subtitle_method"] = align_method
    qa["subtitle_chunks"] = len(chunks)
    return qa


def verify_render_qa(video_path: Path, expected_duration: float) -> dict[str, Any]:
    """Rule #7 Loop Interruption check: verifies streams, resolution, size, and duration."""
    if not video_path.is_file() or video_path.stat().st_size < 10_000:
        raise RuntimeError(f"Render QA failed: output missing or too small ({video_path})")

    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_streams",
        "-show_format",
        "-of",
        "json",
        str(video_path),
    ]
    raw = subprocess.run(cmd, check=True, capture_output=True, text=True).stdout
    info = json.loads(raw)
    streams = info.get("streams", [])
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not v_stream or not a_stream:
        raise RuntimeError("Render QA failed: missing video or audio stream")

    width = int(v_stream.get("width", 0))
    height = int(v_stream.get("height", 0))
    actual_dur = float(info.get("format", {}).get("duration", 0.0))
    if width != 1080 or height != 1920:
        raise RuntimeError(f"Render QA failed: unexpected resolution {width}x{height}")
    if abs(actual_dur - expected_duration) > 2.0:
        raise RuntimeError(
            f"Render QA failed: duration mismatch (video={actual_dur:.2f}s, audio={expected_duration:.2f}s)"
        )

    return {
        "width": width,
        "height": height,
        "duration": round(actual_dur, 2),
        "size_bytes": video_path.stat().st_size,
        "qa_passed": True,
    }
