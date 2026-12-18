"""Render Engine: builds 1080x1920 vertical MP4 with safe-zone ASS subtitles and QA."""

from __future__ import annotations

import json
from pathlib import Path
import subprocess
import textwrap
from typing import Any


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
    cleaned = text.replace("\\", "\\\\").replace("{", "(").replace("}", ")")
    return cleaned.strip()


def _wrap_for_vertical(text: str, width: int = 22) -> str:
    lines = textwrap.wrap(text.strip(), width=width, break_long_words=False)
    return r"\N".join(_escape_ass_text(line) for line in lines)


def allocate_beat_timings(beats: list[dict[str, Any]], total_duration: float) -> list[tuple[float, float, dict[str, Any]]]:
    """Allocates proportional timestamps across beats based on spoken word/char weight."""
    weights: list[float] = []
    for beat in beats:
        narration = str(beat.get("narration") or beat.get("on_screen_text") or "")
        # Weight by character count + slight pause bonus per beat
        weights.append(max(12.0, float(len(narration)) + 14.0))

    total_weight = sum(weights)
    cursor = 0.0
    timed: list[tuple[float, float, dict[str, Any]]] = []
    for idx, (beat, w) in enumerate(zip(beats, weights)):
        seg_dur = (w / total_weight) * total_duration
        start = cursor
        end = total_duration if idx == len(beats) - 1 else cursor + seg_dur
        timed.append((start, end, beat))
        cursor = end
    return timed


def build_ass_file(
    ass_path: Path,
    brand_label: str,
    title: str,
    timed_beats: list[tuple[float, float, dict[str, Any]]],
    total_duration: float,
) -> None:
    """Creates a 1080x1920 safe-zone ASS subtitle script (Cyrillic + Latin UTF-8)."""
    header = """[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: BrandTag,DejaVu Sans,34,&H00A8B3CF,&H000000FF,&H00000000,&H64000000,1,0,0,0,100,100,2,0,1,2,0,8,90,90,170,1
Style: HookCard,DejaVu Sans,74,&H005CE1E6,&H000000FF,&H000B0F19,&H80000000,1,0,0,0,100,100,0,0,1,5,2,5,90,150,260,1
Style: BeatText,DejaVu Sans,68,&H00FFFFFF,&H000000FF,&H000B0F19,&H80000000,1,0,0,0,100,100,0,0,1,5,2,5,90,150,260,1
Style: StepNum,DejaVu Sans,32,&H007A869A,&H000000FF,&H00000000,&H64000000,1,0,0,0,100,100,2,0,1,2,0,2,90,150,390,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    events: list[str] = []
    end_all = _format_ass_time(total_duration)
    top_label = _escape_ass_text(f"{brand_label.upper()}  •  {title[:42]}")
    events.append(f"Dialogue: 0,0:00:00.00,{end_all},BrandTag,,0,0,0,,{{\\fad(250,250)}}{top_label}")

    total_beats = len(timed_beats)
    for idx, (start, end, beat) in enumerate(timed_beats):
        style = "HookCard" if idx == 0 else "BeatText"
        text = _wrap_for_vertical(str(beat.get("on_screen_text", "")), width=20)
        t0 = _format_ass_time(start)
        t1 = _format_ass_time(end)
        events.append(f"Dialogue: 1,{t0},{t1},{style},,0,0,0,,{{\\fad(160,120)}}{text}")
        events.append(f"Dialogue: 0,{t0},{t1},StepNum,,0,0,0,,{idx + 1} / {total_beats}")

    ass_path.write_text(header + "\n".join(events) + "\n", encoding="utf-8")


def render_vertical_video(
    audio_wav: Path,
    output_mp4: Path,
    brand_label: str,
    script: dict[str, Any],
    duration: float,
) -> dict[str, Any]:
    """Renders 1080x1920 H.264/AAC MP4 with animated progress bar & ASS subtitles, then runs QA."""
    output_mp4.parent.mkdir(parents=True, exist_ok=True)
    ass_path = output_mp4.with_suffix(".ass")

    beats = script["beats"]
    timed_beats = allocate_beat_timings(beats, duration)
    build_ass_file(ass_path, brand_label, str(script.get("title", "")), timed_beats, duration)

    # Escape path for FFmpeg filtergraph (colon/backslash safety)
    ass_filter_path = str(ass_path).replace("\\", "/").replace(":", r"\:")
    total_dur = duration + 0.4

    # Clean dark editorial canvas + subtle accent top bar + animated progress bar + ASS subtitles
    vf = (
        f"drawbox=x=90:y=235:w=900:h=4:color=0x1F2937@0.9:t=fill,"
        f"drawbox=x=90:y=235:w='min(900,900*t/{total_dur:.2f})':h=4:color=0x5CE1E6@0.95:t=fill,"
        f"ass='{ass_filter_path}'"
    )

    cmd = [
        "ffmpeg",
        "-y",
        "-f",
        "lavfi",
        "-i",
        f"color=c=0x0B0F19:s=1080x1920:r=30:d={total_dur:.2f}",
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
        "22",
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
    return verify_render_qa(output_mp4, expected_duration=duration)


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
