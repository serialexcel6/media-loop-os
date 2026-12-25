"""Render Engine (Stage 2.4): T1 static card video, T3/T5 animated mixed-media 1080x1920 MP4 + karaoke ASS."""

from __future__ import annotations

import array
import json
import re
import os
import math
import random
import shutil
from pathlib import Path
import subprocess
from typing import Any

from core.subtitles import WordTiming, align_dialogue_turns, align_words, group_word_chunks, join_beats_narration

VIDEO_EXTENSIONS = {".mp4", ".mov", ".webm", ".mkv", ".m4v"}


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


def _detect_subtitle_font() -> str:
    """Uses installed brand font (e.g. Montserrat) for ASS captions/watermark when present, else DejaVu Sans."""
    font_dirs = [Path.home() / ".local" / "share" / "fonts", Path("/tmp/medialoop_fonts")]
    for d in font_dirs:
        if d.is_dir():
            for f in sorted(d.glob("*")):
                if f.suffix.lower() in (".ttf", ".otf"):
                    stem = f.stem
                    if "montserrat" in stem.lower():
                        return "Montserrat"
                    base = stem.split("-")[0].split("_")[0].strip()
                    if base and len(base) >= 3:
                        return base
    return "DejaVu Sans"


def build_interactive_ass(
    ass_path: Path,
    brand_label: str,
    chunks: list[list[WordTiming]],
    total_duration: float,
    beat_layouts: list[tuple[float, float, str]] | None = None,
) -> None:
    """Creates 1080x1920 safe-zone ASS file with live word-by-word highlight (supports T5 dynamic layouts)."""
    sub_font = _detect_subtitle_font()
    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption,{sub_font},74,&H00FFFFFF,&H000000FF,&H00110F0E,&H80000000,1,0,0,0,100,100,0,0,1,6,3,2,95,135,520,1
Style: T5CenterHero,{sub_font},74,&H00FFFFFF,&H000000FF,&H00110F0E,&H80000000,1,0,0,0,100,100,1,0,1,6,3,2,95,135,520,1
Style: T5UpperLeft,{sub_font},64,&H00FFFFFF,&H000000FF,&H00110F0E,&H80000000,1,0,0,0,100,100,0,0,1,5,2,7,88,260,310,1
Style: T5UpperRight,{sub_font},64,&H00FFFFFF,&H000000FF,&H00110F0E,&H80000000,1,0,0,0,100,100,0,0,1,5,2,9,260,135,310,1
Style: T5LowerSafe,{sub_font},66,&H00FFFFFF,&H000000FF,&H00110F0E,&H80000000,1,0,0,0,100,100,0,0,1,5,2,2,90,135,470,1
Style: SpeakerA,{sub_font},68,&H00FFFFFF,&H000000FF,&H00110F0E,&H80000000,1,0,0,0,100,100,0,0,1,6,3,2,92,135,495,1
Style: SpeakerB,{sub_font},68,&H00E4E8EE,&H000000FF,&H00110F0E,&H80000000,1,1,0,0,100,100,0,0,1,6,3,2,92,135,495,1
Style: BrandMark,{sub_font},28,&H1483B4D4,&H000000FF,&H66110F0E,&H80000000,1,0,0,0,100,100,3,0,1,2,1,7,64,64,275,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    active_open = r"{\c&H0083B4D4&}"
    active_close = r"{\c&H00FFFFFF&}"

    raw_events: list[tuple[float, float, str, str, str]] = []
    for chunk_idx, chunk in enumerate(chunks):
        next_chunk_start = chunks[chunk_idx + 1][0].start if chunk_idx + 1 < len(chunks) else total_duration
        chunk_spk = str(chunk[0].speaker or "").strip().upper() if chunk else ""
        for word_idx, word in enumerate(chunk):
            w_start = max(0.0, word.start)
            if word_idx + 1 < len(chunk):
                w_end = max(w_start + 0.05, chunk[word_idx + 1].start)
            else:
                w_end = min(next_chunk_start, max(word.end + 0.15, w_start + 0.12))
                w_end = max(w_start + 0.05, w_end)

            styled_words: list[str] = []
            for j, item in enumerate(chunk):
                escaped = _escape_ass_text(item.text)
                if j == word_idx:
                    styled_words.append(f"{active_open}{escaped}{active_close}")
                else:
                    styled_words.append(escaped)

            line_text = " ".join(styled_words)
            fade = r"{\fad(80,0)}" if word_idx == 0 else ""
            raw_events.append((w_start, w_end, fade, line_text, chunk_spk))

    # Guarantee strict non-overlapping intervals so libass can never stack captions vertically
    events: list[str] = []
    for idx, (w_start, w_end, fade, line_text, chunk_spk) in enumerate(raw_events):
        if idx + 1 < len(raw_events):
            nxt_start = raw_events[idx + 1][0]
            if w_end > nxt_start:
                w_end = nxt_start
        w_end = min(w_end, total_duration + 0.25)
        if w_end - w_start < 0.02:
            continue
        style_name = "SpeakerA" if chunk_spk == "A" else ("SpeakerB" if chunk_spk == "B" else "Caption")
        if beat_layouts and chunk_spk not in ("A", "B"):
            mid_t = (w_start + w_end) / 2.0
            layout_key = "lower_safe"
            for b_st, b_en, b_lay in beat_layouts:
                if b_st <= mid_t <= b_en + 0.05:
                    layout_key = b_lay
                    break
            style_map = {
                "center_hero": "T5CenterHero",
                "upper_left": "T5UpperLeft",
                "upper_right": "T5UpperRight",
                "lower_safe": "T5LowerSafe",
            }
            style_name = style_map.get(layout_key, "T5LowerSafe")
        events.append(
            f"Dialogue: 1,{_format_ass_time(w_start)},{_format_ass_time(w_end)},{style_name},,0,0,0,,{fade}{line_text}"
        )

    clean_brand = _escape_ass_text(str(brand_label or "").strip().upper())
    if clean_brand and clean_brand not in ("DEFAULT", "NONE"):
        brand_end = _format_ass_time(max(1.0, total_duration + 0.35))
        events.insert(
            0,
            f"Dialogue: 0,0:00:00.00,{brand_end},BrandMark,,0,0,0,,{{\\fad(300,400)}}{clean_brand}",
        )

    ass_path.write_text(header + "\n".join(events) + "\n", encoding="utf-8")



def _compute_scene_durations(
    beats: list[dict[str, Any]],
    words: list[WordTiming],
    total_dur: float,
    num_scenes: int,
    min_scene_dur: float = 1.15,
    turn_segments: list[dict[str, Any]] | None = None,
) -> list[float] | None:
    """Computes exact punchline/turn-synced scene durations from acoustic timings (J-cut -0.08s lead, supports 1.15s+ fast hooks)."""
    if num_scenes <= 1 or not beats or not words:
        return None
    if turn_segments and len(turn_segments) == num_scenes:
        raw_t: list[float] = []
        prev_t = 0.0
        for idx, seg in enumerate(turn_segments):
            if idx == num_scenes - 1:
                end_t = total_dur
            else:
                nxt_s = float(turn_segments[idx + 1].get("start") or 0.0)
                cur_e = float(seg.get("end") or nxt_s)
                end_t = max(cur_e, nxt_s - 0.08) if nxt_s > cur_e else nxt_s
            raw_t.append(max(min_scene_dur, end_t - prev_t))
            prev_t = end_t
        sc_t = total_dur / max(0.1, sum(raw_t))
        durs_t = [max(min_scene_dur, d * sc_t) for d in raw_t]
        durs_t[-1] = max(min_scene_dur, durs_t[-1] + (total_dur - sum(durs_t)))
        return durs_t

    beat_word_counts = [
        max(1, len([w for w in str(b.get("narration", "")).split() if w.strip() and w.strip() not in ("—", "–", "-")]))
        for b in beats
    ]
    # If beat count differs slightly from generated scene count, merge tail beats or split cleanly without losing sync
    if len(beat_word_counts) > num_scenes:
        merged = beat_word_counts[: num_scenes - 1]
        merged.append(sum(beat_word_counts[num_scenes - 1 :]))
        beat_word_counts = merged
    elif len(beat_word_counts) < num_scenes:
        # Distribute extra scenes across longest beats
        while len(beat_word_counts) < num_scenes:
            longest = max(range(len(beat_word_counts)), key=lambda idx: beat_word_counts[idx])
            val = beat_word_counts[longest]
            half = max(1, val // 2)
            beat_word_counts[longest : longest + 1] = [half, max(1, val - half)]

    total_beat_words = sum(beat_word_counts)
    raw_durs: list[float] = []
    if len(words) >= total_beat_words:
        cursor_idx = 0
        prev_t = 0.0
        for idx, cnt in enumerate(beat_word_counts):
            if idx == num_scenes - 1:
                end_t = total_dur
            else:
                end_idx = min(len(words) - 1, cursor_idx + cnt - 1)
                nxt_idx = min(len(words) - 1, end_idx + 1)
                # Pro J-cut: switch scene 0.08s right before the new punchline begins
                lead_cut = max(words[end_idx].end, words[nxt_idx].start - 0.08)
                end_t = min(words[nxt_idx].start, lead_cut) if words[nxt_idx].start > words[end_idx].end else words[nxt_idx].start
                cursor_idx += cnt
            raw_durs.append(max(min_scene_dur, end_t - prev_t))
            prev_t = end_t
    else:
        for cnt in beat_word_counts:
            raw_durs.append(max(min_scene_dur, (cnt / max(1, total_beat_words)) * total_dur))

    scale = total_dur / max(0.1, sum(raw_durs))
    durs = [max(min_scene_dur, d * scale) for d in raw_durs]
    diff = total_dur - sum(durs)
    durs[-1] = max(min_scene_dur, durs[-1] + diff)
    return durs

def _probe_media_duration(media_path: Path) -> float:
    """Returns duration in seconds of a video clip via ffprobe, or 0.0 on failure."""
    try:
        res = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(media_path),
            ],
            capture_output=True,
            text=True,
            timeout=15,
        )
        return max(0.0, float((res.stdout or "0").strip()))
    except Exception:
        return 0.0


def _render_animated_scenes_backdrop(
    scene_media: list[Path],
    backdrop_mp4: Path,
    total_dur: float,
    cinematic_grade: bool = False,
    scene_durations: list[float] | None = None,
    t5_cinema_mode: bool = False,
    beats: list[dict[str, Any]] | None = None,
    cinema_cut_sheet: bool = False,
) -> Path:
    """Animates 9:16 images (2.5D Ken Burns) and/or video clips (Veo/Flow).

    When t5_cinema_mode=True:
    - ZERO cheap smoothleft/smoothright slides or muddy vignettes.
    - Executes Editor Cut Sheet: crisp hard_cut by default, 0.18s fadeblack ONLY on Act turns.
    - Smoothly slows slightly-short MP4s via setpts instead of jarring loop jumps.
    - Matches PNG camera motion to beat.camera_move + adds subtle 35mm grain to blend with Veo MP4s.
    """
    fps = 30
    n = len(scene_media)
    beat_list = list(beats or [])

    if t5_cinema_mode or cinema_cut_sheet:
        # Compute per-cut transition type from Editor Cut Sheet (used by T3, T4, and T5)
        cut_types: list[str] = []
        for idx in range(1, n):
            b_meta = beat_list[idx] if idx < len(beat_list) and isinstance(beat_list[idx], dict) else {}
            ct = str(b_meta.get("cut_type") or "hard_cut").strip().lower()
            cut_types.append("fade_black" if ct == "fade_black" else "hard_cut")
        fade_dur = 0.18
        if scene_durations and len(scene_durations) == n:
            clip_durs = [
                max(1.2, d + (fade_dur if (i < n - 1 and cut_types[i] == "fade_black") else 0.0))
                for i, d in enumerate(scene_durations)
            ]
        else:
            extra = sum(fade_dur for ct in cut_types if ct == "fade_black")
            eq = (total_dur + extra) / max(1, n)
            clip_durs = [eq] * n

        cmd: list[str] = ["ffmpeg", "-y"]
        is_video_flags: list[bool] = []
        vid_src_durs: list[float] = []
        for idx, media in enumerate(scene_media):
            cd = clip_durs[idx]
            is_vid = media.suffix.lower() in VIDEO_EXTENSIONS
            is_video_flags.append(is_vid)
            if is_vid:
                src_d = _probe_media_duration(media)
                vid_src_durs.append(src_d)
                # If clip is within 55% of needed duration, slow it smoothly instead of jarring loop
                if src_d > 0.5 and src_d < cd and (cd / src_d) <= 1.55:
                    cmd.extend(["-i", str(media)])
                else:
                    cmd.extend(["-stream_loop", "-1", "-t", f"{cd:.3f}", "-i", str(media)])
            else:
                vid_src_durs.append(0.0)
                # Single-frame input for zoompan (d=cf generates exact frame count; -loop 1 would multiply frames by 25*cd!)
                cmd.extend(["-i", str(media)])

        filter_parts: list[str] = []
        for idx in range(n):
            cd = clip_durs[idx]
            cf = max(30, int(round(cd * fps)))
            b_meta = beat_list[idx] if idx < len(beat_list) and isinstance(beat_list[idx], dict) else {}
            cam_move = str(b_meta.get("camera_move") or "").lower()

            if is_video_flags[idx]:
                src_d = vid_src_durs[idx]
                slow_factor = (cd / src_d) if (src_d > 0.5 and src_d < cd and (cd / src_d) <= 1.55) else 1.0
                pts_expr = f"{slow_factor:.4f}*(PTS-STARTPTS)" if slow_factor > 1.01 else "PTS-STARTPTS"
                filter_parts.append(
                    f"[{idx}:v]scale=1080:1920:force_original_aspect_ratio=increase,"
                    f"crop=1080:1920,setsar=1,setpts={pts_expr},fps={fps},settb=1/{fps},"
                    f"trim=duration={cd:.3f},setpts=PTS-STARTPTS,format=yuv420p[s{idx}]"
                )
                continue

            # Camera-matched smooth PNG motion + subtle 35mm film grain to blend invisibly with Veo clips
            if "pull" in cam_move or "out" in cam_move:
                z_expr = f"1.12-0.12*(on/{cf})"
                x_expr = "iw/2-(iw/zoom/2)"
                y_expr = "ih/2-(ih/zoom/2)"
            elif "pan left" in cam_move:
                z_expr = "1.09"
                x_expr = f"(iw-iw/zoom)*(1-on/{cf})"
                y_expr = "ih/2-(ih/zoom/2)"
            elif "pan right" in cam_move or "pan" in cam_move:
                z_expr = "1.09"
                x_expr = f"(iw-iw/zoom)*(on/{cf})"
                y_expr = "ih/2-(ih/zoom/2)"
            elif "tilt" in cam_move:
                z_expr = "1.09"
                x_expr = "iw/2-(iw/zoom/2)"
                y_expr = f"(ih-ih/zoom)*(1-on/{cf})"
            else:
                # Default: motivated slow dolly push-in
                z_expr = f"1+0.11*(on/{cf})"
                x_expr = "iw/2-(iw/zoom/2)"
                y_expr = "ih/2-(ih/zoom/2)"

            filter_parts.append(
                f"[{idx}:v]scale=2160:3840:force_original_aspect_ratio=increase,"
                f"crop=2160:3840,setsar=1,"
                f"zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={cf}:s=1080x1920:fps={fps},"
                f"noise=alls=3:allf=t,settb=1/{fps},trim=duration={cd:.3f},setpts=PTS-STARTPTS,format=yuv420p[s{idx}]"
            )

        if n == 1:
            prev = "s0"
        else:
            prev = "s0"
            cum_dur = clip_durs[0]
            for idx in range(1, n):
                out_lbl = f"c{idx}"
                if cut_types[idx - 1] == "fade_black":
                    offset = max(0.4, cum_dur - fade_dur)
                    filter_parts.append(
                        f"[{prev}][s{idx}]xfade=transition=fadeblack:duration={fade_dur:.2f}:offset={offset:.3f}[{out_lbl}]"
                    )
                    cum_dur = offset + clip_durs[idx]
                else:
                    # Clean cinema hard cut — ZERO cheap slides or muddy dissolves
                    filter_parts.append(f"[{prev}][s{idx}]concat=n=2:v=1:a=0,settb=1/{fps}[{out_lbl}]")
                    cum_dur += clip_durs[idx]
                prev = out_lbl

        fade_out_st = max(0.5, total_dur - 0.45)
        filter_parts.append(f"[{prev}]fade=t=in:st=0:d=0.25,fade=t=out:st={fade_out_st:.2f}:d=0.45[final_t5]")
        final_v = "[final_t5]"

        cmd.extend(
            [
                "-filter_complex",
                ";".join(filter_parts),
                "-map",
                final_v,
                "-t",
                f"{total_dur:.2f}",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "19",
                "-pix_fmt",
                "yuv420p",
                str(backdrop_mp4),
            ]
        )
        subprocess.run(cmd, check=True)
        return backdrop_mp4

    # Standard T3/T4 path (100% unchanged!)
    xfade_dur = 0.22 if len(scene_media) > 1 else 0.0
    if scene_durations and len(scene_durations) == n:
        clip_durs = [
            max(1.2, d + (xfade_dur if i < n - 1 else 0.0))
            for i, d in enumerate(scene_durations)
        ]
    else:
        eq = (total_dur + xfade_dur * (n - 1)) / n
        clip_durs = [eq] * n

    cmd = ["ffmpeg", "-y"]
    is_video_flags = []
    for idx, media in enumerate(scene_media):
        cd = clip_durs[idx]
        is_vid = media.suffix.lower() in VIDEO_EXTENSIONS
        is_video_flags.append(is_vid)
        if is_vid:
            cmd.extend(["-stream_loop", "-1", "-t", f"{cd:.3f}", "-i", str(media)])
        else:
            cmd.extend(["-loop", "1", "-t", f"{cd:.3f}", "-i", str(media)])

    filter_parts = []
    for idx in range(n):
        cd = clip_durs[idx]
        cf = max(30, int(round(cd * fps)))
        if is_video_flags[idx]:
            filter_parts.append(
                f"[{idx}:v]scale=1080:1920:force_original_aspect_ratio=increase,"
                f"crop=1080:1920,setsar=1,fps={fps},trim=duration={cd:.3f},"
                f"setpts=PTS-STARTPTS,format=yuv420p[s{idx}]"
            )
            continue

        mode = idx % 4
        if mode == 0:
            z_expr = f"1+0.10*(on/{cf})"
            x_expr = "iw/2-(iw/zoom/2)"
            y_expr = "ih/2-(ih/zoom/2)"
        elif mode == 1:
            z_expr = f"1.10-0.10*(on/{cf})"
            x_expr = "iw/2-(iw/zoom/2)"
            y_expr = "ih/2-(ih/zoom/2)"
        elif mode == 2:
            z_expr = "1.08"
            x_expr = f"(iw-iw/zoom)*(on/{cf})"
            y_expr = "ih/2-(ih/zoom/2)"
        else:
            z_expr = "1.08"
            x_expr = f"(iw-iw/zoom)*(1-on/{cf})"
            y_expr = "ih/2-(ih/zoom/2)"

        filter_parts.append(
            f"[{idx}:v]scale=2160:3840:force_original_aspect_ratio=increase,"
            f"crop=2160:3840,setsar=1,"
            f"zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={cf}:s=1080x1920:fps={fps},"
            f"format=yuv420p[s{idx}]"
        )

    if n == 1:
        final_v = "[s0]"
    else:
        transitions = ("fade", "smoothleft", "dissolve", "smoothright") if cinematic_grade else ("fade",)
        prev = "s0"
        cum_offset = 0.0
        for idx in range(1, n):
            cum_offset += max(0.5, clip_durs[idx - 1] - xfade_dur)
            out_lbl = f"x{idx}"
            tr = transitions[(idx - 1) % len(transitions)]
            filter_parts.append(
                f"[{prev}][s{idx}]xfade=transition={tr}:duration={xfade_dur:.2f}:offset={cum_offset:.3f}[{out_lbl}]"
            )
            prev = out_lbl
        fade_out_st = max(0.5, total_dur - 0.4)
        fade_chain = f"fade=t=in:st=0:d=0.3,fade=t=out:st={fade_out_st:.2f}:d=0.4"
        if cinematic_grade:
            filter_parts.append(f"[{prev}]eq=contrast=1.08:saturation=1.12,vignette=PI/4,{fade_chain}[graded]")
            final_v = "[graded]"
        else:
            filter_parts.append(f"[{prev}]{fade_chain}[faded]")
            final_v = "[faded]"

    cmd.extend(
        [
            "-filter_complex",
            ";".join(filter_parts),
            "-map",
            final_v,
            "-t",
            f"{total_dur:.2f}",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            str(backdrop_mp4),
        ]
    )
    subprocess.run(cmd, check=True)
    return backdrop_mp4

def render_vertical_video(
    audio_wav: Path,
    output_mp4: Path,
    brand_label: str,
    brand_language: str,
    script: dict[str, Any],
    duration: float,
    allow_whisper: bool = True,
    scene_images: list[Path] | None = None,
    cinematic_grade: bool = False,
    t5_cinema_mode: bool = False,
    cinema_cut_sheet: bool = False,
    turn_segments: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Renders 1080x1920 H.264/AAC MP4 with forced-aligned ASS captions & Cinema Cut Sheet."""
    output_mp4.parent.mkdir(parents=True, exist_ok=True)
    ass_path = output_mp4.with_suffix(".ass")

    narration_text, beat_end_indices = join_beats_narration(list(script.get("beats") or []))
    if turn_segments:
        words, align_method = align_dialogue_turns(turn_segments, total_duration=duration)
    else:
        words, align_method = align_words(
            audio_wav=audio_wav,
            narration_text=narration_text,
            language=brand_language,
            total_duration=duration,
            allow_whisper=allow_whisper,
        )
    chunks = group_word_chunks(
        words,
        max_words=3,
        max_chars=22,
        break_after_indices=beat_end_indices if not turn_segments else None,
    )
    total_dur = duration + (0.8 if t5_cinema_mode else 0.4)
    beats_list = list(script.get("beats") or [])
    valid_scenes = [p for p in (scene_images or []) if p and p.is_file()]
    beat_durs = (
        _compute_scene_durations(
            beats_list, words, total_dur, len(valid_scenes), min_scene_dur=1.15, turn_segments=turn_segments
        )
        if valid_scenes
        else []
    )

    beat_layouts: list[tuple[float, float, str]] | None = None
    if (t5_cinema_mode or cinema_cut_sheet) and beats_list:
        durs_for_layout = beat_durs if len(beat_durs) == len(beats_list) else _compute_scene_durations(beats_list, words, total_dur, len(beats_list))
        beat_layouts = []
        t_cur = 0.0
        for b_idx, b_item in enumerate(beats_list):
            bd = durs_for_layout[b_idx] if b_idx < len(durs_for_layout) else 4.0
            lay = str(b_item.get("subtitle_layout") or "lower_safe").strip().lower()
            beat_layouts.append((t_cur, t_cur + bd, lay))
            t_cur += bd

    build_interactive_ass(ass_path, brand_label, chunks, duration, beat_layouts=beat_layouts)

    safe_ass_tmp = Path(f"/tmp/medialoop_subs_{abs(hash(str(output_mp4)))}_{os.getpid()}.ass")
    shutil.copy2(ass_path, safe_ass_tmp)
    ass_filter_path = str(safe_ass_tmp).replace("\\", "/").replace(":", r"\:")

    if valid_scenes:
        backdrop_mp4 = output_mp4.parent / "_animated_scenes_backdrop.mp4"
        _render_animated_scenes_backdrop(
            valid_scenes,
            backdrop_mp4,
            total_dur,
            cinematic_grade=cinematic_grade,
            scene_durations=beat_durs,
            t5_cinema_mode=t5_cinema_mode,
            beats=beats_list,
            cinema_cut_sheet=cinema_cut_sheet,
        )
        video_input_args = ["-i", str(backdrop_mp4)]
        scrim_alpha = "0.12" if t5_cinema_mode else ("0.16" if cinema_cut_sheet else "0.24")
        scrim = f"drawbox=x=0:y=0:w=1080:h=1920:color=0x000000@{scrim_alpha}:t=fill,"
    else:
        video_input_args = ["-f", "lavfi", "-i", f"color=c=0x0A0E17:s=1080x1920:r=30:d={total_dur:.2f}"]
        scrim = ""

    vf = f"scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,{scrim}ass='{ass_filter_path}'"

    cmd = [
        "ffmpeg",
        "-y",
        *video_input_args,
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
        "-colorspace",
        "bt709",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-color_range",
        "tv",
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
    if beat_durs:
        qa["scene_durations"] = [round(float(d), 3) for d in beat_durs]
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

    # Silence & low-loudness check (volumedetect): reject muted or nearly-inaudible tracks
    max_volume_db: float | None = None
    mean_volume_db: float | None = None
    qa_warnings: list[str] = []
    try:
        vol_proc = subprocess.run(
            ["ffmpeg", "-v", "info", "-i", str(video_path), "-af", "volumedetect", "-f", "null", "-"],
            capture_output=True,
            text=True,
            timeout=45,
        )
        stderr_vol = vol_proc.stderr or ""
        m_vol = re.search(r"max_volume:\s*([-+]?\d+(?:\.\d+)?)\s*dB", stderr_vol)
        m_mean = re.search(r"mean_volume:\s*([-+]?\d+(?:\.\d+)?)\s*dB", stderr_vol)
        if m_vol:
            max_volume_db = float(m_vol.group(1))
            if max_volume_db < -45.0:
                raise RuntimeError(f"Render QA failed: audio track is silent (max_volume={max_volume_db:.1f} dB)")
        if m_mean:
            mean_volume_db = float(m_mean.group(1))
            if mean_volume_db < -42.0:
                raise RuntimeError(
                    f"Render QA failed: audio track is too quiet (mean_volume={mean_volume_db:.1f} dB, max={max_volume_db})"
                )
    except RuntimeError:
        raise
    except Exception as vol_exc:
        qa_warnings.append(f"volumedetect: {vol_exc}")
        print(f"[render:qa] Warning volumedetect failed: {vol_exc}", flush=True)

    # Black-frame check (blackdetect): reject broken/black video renders
    black_duration_sec = 0.0
    try:
        blk_proc = subprocess.run(
            ["ffmpeg", "-v", "info", "-i", str(video_path), "-vf", "blackdetect=d=1.5:pix_th=0.08", "-an", "-f", "null", "-"],
            capture_output=True,
            text=True,
            timeout=60,
        )
        for m_blk in re.finditer(r"black_duration:(\d+(?:\.\d+)?)", blk_proc.stderr or ""):
            black_duration_sec += float(m_blk.group(1))
        max_allowed_black = max(2.0, actual_dur * 0.25)
        if black_duration_sec > max_allowed_black:
            raise RuntimeError(
                f"Render QA failed: extended black frames ({black_duration_sec:.1f}s > {max_allowed_black:.1f}s)"
            )
    except RuntimeError:
        raise
    except Exception as blk_exc:
        qa_warnings.append(f"blackdetect: {blk_exc}")
        print(f"[render:qa] Warning blackdetect failed: {blk_exc}", flush=True)

    return {
        "width": width,
        "height": height,
        "duration": round(actual_dur, 2),
        "size_bytes": video_path.stat().st_size,
        "max_volume_db": max_volume_db,
        "mean_volume_db": mean_volume_db,
        "black_duration_sec": round(black_duration_sec, 2),
        "qa_warnings": qa_warnings,
        "qa_passed": True,
    }


AUDIO_EXTENSIONS = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"}


def pick_background_music(repo_root: Path, mood: str = "dark") -> tuple[Path | None, str]:
    """Picks a royalty-free track from assets/music/<mood>/ (fallback: any track under assets/music/)."""
    music_root = repo_root / "assets" / "music"
    if not music_root.is_dir():
        return None, ""

    clean_mood = (mood or "dark").strip().lower()
    if clean_mood not in ("dark", "calm", "tension"):
        clean_mood = "dark"

    mood_dir = music_root / clean_mood
    candidates: list[Path] = []
    if mood_dir.is_dir():
        candidates = [p for p in mood_dir.iterdir() if p.is_file() and p.suffix.lower() in AUDIO_EXTENSIONS]
    if not candidates:
        candidates = [p for p in music_root.rglob("*") if p.is_file() and p.suffix.lower() in AUDIO_EXTENSIONS]
    if not candidates:
        return None, ""

    # Strictly prefer instrumental tracks (avoid English rap/vocal tracks clashing with spoken voiceover)
    vocal_markers = ("neffex", "statement", "vocal", "lyrics", "feat", "ft.", "rap", "sing")
    instrumental = [p for p in candidates if not any(m in p.name.lower() for m in vocal_markers)]
    pool = instrumental if instrumental else candidates
    chosen = random.choice(sorted(pool))
    return chosen, chosen.stem



def _pick_best_music_offset(bg_music: Path, target_duration: float) -> float:
    """Scans track energy via 8kHz mono PCM and picks the richest, most stable segment (skipping quiet intros/outros)."""
    try:
        cmd = [
            "ffmpeg", "-v", "error", "-i", str(bg_music),
            "-ac", "1", "-ar", "8000", "-f", "s16le", "-",
        ]
        res = subprocess.run(cmd, check=True, capture_output=True, timeout=20)
        samples = array.array("h")
        samples.frombytes(res.stdout)
        sr = 8000
        total_secs = len(samples) // sr
        win_len = max(5, int(math.ceil(target_duration)))
        if total_secs <= win_len + 4:
            return 0.0

        # Compute 1-second RMS energy curve (0.0 .. 1.0)
        energies = []
        for sec in range(total_secs):
            chunk = samples[sec * sr : (sec + 1) * sr]
            if not chunk:
                energies.append(0.0)
                continue
            sq_sum = sum(x * x for x in chunk)
            energies.append(math.sqrt(sq_sum / len(chunk)) / 32768.0)

        sorted_e = sorted(energies)
        median_e = sorted_e[len(sorted_e) // 2] if sorted_e else 0.01
        max_start = max(0, total_secs - win_len - 1)
        # Prefer skipping the very first 2s fade-in if track is long enough
        min_start = 2 if max_start >= 6 else 0

        best_start = min_start
        best_score = -1e9
        for s in range(min_start, max_start + 1):
            window = energies[s : s + win_len]
            mean_e = sum(window) / len(window)
            var_e = sum((e - mean_e) ** 2 for e in window) / len(window)
            std_e = math.sqrt(var_e)
            start_e = sum(window[:2]) / min(2, len(window))
            # Reward rich main motif, penalize sudden chaotic drops/spikes and dead-silent starts
            silent_penalty = 0.25 if start_e < (median_e * 0.35) else 0.0
            score = mean_e - (0.35 * std_e) + (0.15 * start_e) - silent_penalty
            if score > best_score:
                best_score = score
                best_start = s

        print(
            f"[render] Smart music segment: {bg_music.name} -> start={best_start}s "
            f"(track={total_secs}s, need={win_len}s)",
            flush=True,
        )
        return float(best_start)
    except Exception as exc:
        print(f"[render] Smart music offset fallback to 0s: {exc}", flush=True)
        return 0.0


def _resolve_cue_ms(
    at_spec: Any,
    total_dur: float,
    scene_count: int,
    scene_durations: list[float] | None = None,
) -> int:
    """Maps semantic cue timing ('hook', 'scene_2', 'climax', 'ending', or seconds) to exact cut ms."""
    cut_starts: list[float] = []
    if isinstance(scene_durations, list) and scene_durations:
        acc = 0.0
        for d in scene_durations:
            cut_starts.append(acc)
            try:
                acc += max(0.2, float(d))
            except Exception:
                acc += 2.0
    if isinstance(at_spec, (int, float)):
        sec = max(0.08, min(total_dur - 0.5, float(at_spec)))
        return int(sec * 1000)
    key = str(at_spec or "hook").strip().lower()
    if key == "hook":
        return 80
    if key == "climax":
        target = max(1.0, min(total_dur - 1.5, total_dur * 0.62))
        if len(cut_starts) >= 3:
            valid_cuts = [t for t in cut_starts[1:] if 1.0 <= t <= total_dur - 1.2]
            if valid_cuts:
                target = min(valid_cuts, key=lambda t: abs(t - target))
        return int(target * 1000)
    if key == "ending":
        if len(cut_starts) >= 2 and 1.0 <= cut_starts[-1] <= total_dur - 0.8:
            return int(cut_starts[-1] * 1000)
        return int(max(1.0, total_dur - 2.2) * 1000)
    m = re.search(r"scene[_\s-]*(\d+)", key)
    if m:
        idx = max(1, int(m.group(1)))
        if cut_starts and idx <= len(cut_starts):
            sec = cut_starts[idx - 1]
        else:
            sc = max(3, scene_count or 6)
            sec = ((idx - 1) / float(sc)) * total_dur
        sec = max(0.08, min(total_dur - 0.6, sec))
        return int(sec * 1000)
    try:
        sec = max(0.08, min(total_dur - 0.5, float(key)))
        return int(sec * 1000)
    except Exception:
        return 80


def mix_background_music(
    clean_mp4: Path,
    bg_music: Path,
    output_mp4: Path,
    duration: float,
    music_only: bool = False,
    music_volume: float | None = None,
    sfx_hook: Path | None = None,
    sfx_whoosh: Path | None = None,
    scene_count: int = 0,
    sound_design: dict[str, Any] | None = None,
    sfx_files: dict[str, Path] | None = None,
    scene_durations: list[float] | None = None,
) -> Path:
    """Remuxes video (-c:v copy, <1s) with smart music segment selection, AI Sound Design (3rd ambient layer or music replacement + timed SFX cues), loudness normalization & voice ducking."""
    total_dur = max(1.0, duration + (0.0 if music_only else 0.4))
    fade_out_start = max(0.2, total_dur - 1.2)
    vol = music_volume if music_volume is not None else (0.85 if music_only else 0.10)
    vol = max(0.01, min(1.0 if music_only else 0.80, float(vol)))

    sd = sound_design if isinstance(sound_design, dict) else {}
    smap = sfx_files if isinstance(sfx_files, dict) else {}

    ambient_name = str(sd.get("ambient_bed") or "").strip()
    ambient_path = smap.get(ambient_name) if ambient_name else None
    if ambient_path and not ambient_path.is_file():
        ambient_path = None
    ambient_mode = str(sd.get("ambient_mode") or "layer").strip().lower()
    if ambient_mode not in ("layer", "replace_music"):
        ambient_mode = "layer"
    try:
        amb_vol_pct = float(sd.get("ambient_volume_pct") or 12)
    except Exception:
        amb_vol_pct = 12.0
    amb_vol = max(0.04, min(0.26, amb_vol_pct / 100.0))

    # If AI chose replace_music and ambient_bed exists, swap the main background input to ambient_path
    effective_bg = bg_music
    effective_vol = vol
    use_third_layer_ambient = False
    if not music_only and ambient_path:
        if ambient_mode == "replace_music":
            effective_bg = ambient_path
            effective_vol = max(0.08, min(0.24, amb_vol * 1.15))
        else:
            use_third_layer_ambient = True

    start_sec = _pick_best_music_offset(effective_bg, total_dur)
    trim_expr = f"atrim=start={start_sec:.2f}:duration={total_dur:.2f},asetpts=PTS-STARTPTS"

    extra_inputs: list[str] = []
    sfx_chains: list[str] = []
    sfx_labels: list[str] = []
    next_idx = 2
    amb_idx: int | None = None

    if not music_only:
        if use_third_layer_ambient and ambient_path:
            extra_inputs.extend(["-stream_loop", "-1", "-i", str(ambient_path)])
            amb_idx = next_idx
            next_idx += 1

        cues = sd.get("sfx_cues") if isinstance(sd.get("sfx_cues"), list) else []
        added_ai_cues = 0
        for ci, cue in enumerate(cues[:3]):
            if not isinstance(cue, dict):
                continue
            cname = str(cue.get("file") or "").strip()
            cpath = smap.get(cname) if cname else None
            if not (cpath and cpath.is_file()):
                continue
            try:
                cdur = max(0.4, min(3.0, float(cue.get("duration_sec") or 1.4)))
            except Exception:
                cdur = 1.4
            ms = _resolve_cue_ms(cue.get("at"), total_dur, scene_count, scene_durations=scene_durations)
            is_riser = any(k in cname.lower() for k in ("riser", "reverse", "build"))
            if is_riser:
                ms = max(40, ms - int(round(cdur * 1000)))
            fade_st = max(0.1, cdur - (0.08 if is_riser else 0.25))
            fade_out_d = 0.08 if is_riser else 0.25
            c_vol = 0.26 if str(cue.get("at") or "").lower() == "hook" else (0.22 if is_riser else 0.20)
            extra_inputs.extend(["-i", str(cpath)])
            sfx_chains.append(
                f"[{next_idx}:a]atrim=0:{cdur:.2f},asetpts=PTS-STARTPTS,"
                f"loudnorm=I=-16:TP=-1.5:LRA=11,"
                f"afade=t=in:st=0:d=0.04,afade=t=out:st={fade_st:.2f}:d={fade_out_d:.2f},"
                f"volume={c_vol:.2f},adelay={ms}|{ms}[sfx_ai{ci}]"
            )
            sfx_labels.append(f"[sfx_ai{ci}]")
            next_idx += 1
            added_ai_cues += 1

        # Backward-compatible hook/whoosh fallback when script has no AI sfx_cues
        if added_ai_cues == 0:
            if sfx_hook and sfx_hook.is_file():
                extra_inputs.extend(["-i", str(sfx_hook)])
                sfx_chains.append(f"[{next_idx}:a]atrim=0:1.6,asetpts=PTS-STARTPTS,volume=0.28,adelay=80|80[sfx_h]")
                sfx_labels.append("[sfx_h]")
                next_idx += 1
            if sfx_whoosh and sfx_whoosh.is_file() and scene_count >= 3 and total_dur >= 12.0:
                if isinstance(scene_durations, list) and len(scene_durations) >= 3:
                    acc_w = 0.0
                    cut_ms = []
                    for d_w in scene_durations[:-1]:
                        acc_w += max(0.2, float(d_w))
                        if 1.5 < acc_w < total_dur - 1.5:
                            cut_ms.append(int(acc_w * 1000))
                else:
                    step = total_dur / float(scene_count)
                    cut_ms = [int(step * k * 1000) for k in range(1, min(scene_count, 4)) if 1.5 < step * k < total_dur - 1.5]
                for wi, ms in enumerate(cut_ms[:3]):
                    extra_inputs.extend(["-i", str(sfx_whoosh)])
                    sfx_chains.append(f"[{next_idx}:a]atrim=0:1.2,asetpts=PTS-STARTPTS,volume=0.16,adelay={ms}|{ms}[sfx_w{wi}]")
                    sfx_labels.append(f"[sfx_w{wi}]")
                    next_idx += 1

    if music_only:
        filter_complex = (
            f"[1:a]{trim_expr},loudnorm=I=-16:TP=-2:LRA=11,"
            f"volume={effective_vol:.3f},afade=t=in:st=0:d=0.8,afade=t=out:st={fade_out_start:.2f}:d=1.2,"
            f"alimiter=limit=0.95[aout]"
        )
    else:
        if amb_idx is not None:
            amb_start = _pick_best_music_offset(ambient_path, total_dur) if ambient_path else 0.0
            amb_trim = f"atrim=start={amb_start:.2f}:duration={total_dur:.2f},asetpts=PTS-STARTPTS"
            voice_split = "[0:a]asplit=3[voice_main][voice_sc][voice_sc2];"
            amb_chain = (
                f"[{amb_idx}:a]{amb_trim},loudnorm=I=-18:TP=-2:LRA=11,"
                f"volume={amb_vol:.3f},afade=t=in:st=0:d=1.0,afade=t=out:st={fade_out_start:.2f}:d=1.2[amb_pre];"
                f"[amb_pre][voice_sc2]sidechaincompress=threshold=0.04:ratio=2.5:attack=25:release=350[amb_ducked];"
            )
            mix_inputs = ["[voice_main]", "[bg_ducked]", "[amb_ducked]"] + sfx_labels
        else:
            voice_split = "[0:a]asplit=2[voice_main][voice_sc];"
            amb_chain = ""
            mix_inputs = ["[voice_main]", "[bg_ducked]"] + sfx_labels

        sfx_prefix = (";".join(sfx_chains) + ";") if sfx_chains else ""
        filter_complex = (
            f"{voice_split}"
            f"[1:a]{trim_expr},loudnorm=I=-16:TP=-2:LRA=11,"
            f"volume={effective_vol:.3f},afade=t=in:st=0:d=0.8,afade=t=out:st={fade_out_start:.2f}:d=1.2[bg_pre];"
            f"[bg_pre][voice_sc]sidechaincompress=threshold=0.04:ratio=2.8:attack=20:release=320[bg_ducked];"
            f"{amb_chain}"
            f"{sfx_prefix}"
            f"{''.join(mix_inputs)}amix=inputs={len(mix_inputs)}:duration=first:dropout_transition=2:normalize=0,"
            f"alimiter=limit=0.95[aout]"
        )

    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(clean_mp4),
        "-stream_loop",
        "-1",
        "-i",
        str(effective_bg),
        *extra_inputs,
        "-filter_complex",
        filter_complex,
        "-map",
        "0:v:0",
        "-map",
        "[aout]",
        "-c:v",
        "copy",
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
    return output_mp4


def render_t1_card_videos(
    card_png: Path,
    output_music_mp4: Path,
    output_clean_mp4: Path,
    repo_root: Path,
    mood: str = "dark",
    duration: float = 9.0,
    bg_music_override: Path | None = None,
) -> tuple[dict[str, Any], Path, str]:
    """Renders T1 8-10s static vertical editorial card MP4 (silent clean TikTok + music YouTube/TG)."""
    output_clean_mp4.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        "ffmpeg",
        "-y",
        "-loop",
        "1",
        "-t",
        f"{duration:.2f}",
        "-i",
        str(card_png),
        "-f",
        "lavfi",
        "-t",
        f"{duration:.2f}",
        "-i",
        "anullsrc=r=44100:cl=stereo",
        "-vf",
        "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,format=yuv420p",
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        "-shortest",
        str(output_clean_mp4),
    ]
    subprocess.run(cmd, check=True)

    if bg_music_override and bg_music_override.is_file():
        bg_path, track_name = bg_music_override, bg_music_override.stem
    else:
        bg_path, track_name = pick_background_music(repo_root, mood)

    if bg_path:
        mix_background_music(output_clean_mp4, bg_path, output_music_mp4, duration, music_only=True, music_volume=0.85)
        qa = verify_render_qa(output_music_mp4, expected_duration=duration)
        qa["music_track"] = track_name
    else:
        shutil.copy2(output_clean_mp4, output_music_mp4)
        qa = verify_render_qa(output_music_mp4, expected_duration=duration)
        qa["music_track"] = ""

    qa["subtitle_method"] = "t1_card"
    qa["subtitle_chunks"] = 0
    qa["music_mood"] = mood
    qa["tier"] = "t1"
    return qa, output_clean_mp4, track_name


def render_hybrid_videos(
    audio_wav: Path,
    output_music_mp4: Path,
    output_clean_mp4: Path,
    brand_label: str,
    brand_language: str,
    script: dict[str, Any],
    duration: float,
    repo_root: Path,
    allow_whisper: bool = True,
    bg_music_override: Path | None = None,
    scene_images: list[Path] | None = None,
    cinematic_grade: bool = False,
    music_volume: float | None = None,
    sfx_hook: Path | None = None,
    sfx_whoosh: Path | None = None,
    t5_cinema_mode: bool = False,
    sound_design: dict[str, Any] | None = None,
    sfx_files: dict[str, Path] | None = None,
    cinema_cut_sheet: bool = False,
    turn_segments: list[dict[str, Any]] | None = None,
) -> tuple[dict[str, Any], Path, str]:
    """Renders Variant 2 Hybrid: clean voice MP4 (TikTok) + auto-ducked music MP4 (YouTube/Telegram)."""
    qa_clean = render_vertical_video(
        audio_wav=audio_wav,
        output_mp4=output_clean_mp4,
        brand_label=brand_label,
        brand_language=brand_language,
        script=script,
        duration=duration,
        allow_whisper=allow_whisper,
        scene_images=scene_images,
        cinematic_grade=cinematic_grade,
        t5_cinema_mode=t5_cinema_mode,
        cinema_cut_sheet=cinema_cut_sheet,
        turn_segments=turn_segments,
    )

    mood = str(script.get("music_mood") or "dark")
    if bg_music_override and bg_music_override.is_file():
        bg_path, track_name = bg_music_override, bg_music_override.stem
    else:
        bg_path, track_name = pick_background_music(repo_root, mood)

    effective_sd = sound_design if isinstance(sound_design, dict) else (script.get("sound_design") if isinstance(script.get("sound_design"), dict) else None)
    amb_fallback = None
    if not bg_path and effective_sd and sfx_files:
        amb_name = str(effective_sd.get("ambient_bed") or "").strip()
        if amb_name and amb_name in sfx_files and sfx_files[amb_name].is_file():
            amb_fallback = sfx_files[amb_name]
            track_name = amb_fallback.stem

    if bg_path or amb_fallback:
        try:
            mix_background_music(
                output_clean_mp4,
                bg_path or amb_fallback,  # type: ignore[arg-type]
                output_music_mp4,
                duration,
                music_only=False,
                music_volume=music_volume,
                sfx_hook=sfx_hook,
                sfx_whoosh=sfx_whoosh,
                scene_count=len(scene_images or []),
                sound_design=effective_sd,
                sfx_files=sfx_files,
                scene_durations=qa_clean.get("scene_durations"),
            )
        except Exception as exc:
            print(f"[render] SFX/Sound-Design mix fallback to standard music: {exc}", flush=True)
            mix_background_music(output_clean_mp4, bg_path or amb_fallback, output_music_mp4, duration, music_only=False, music_volume=music_volume)  # type: ignore[arg-type]
        qa = verify_render_qa(output_music_mp4, expected_duration=duration)
        qa["subtitle_method"] = qa_clean["subtitle_method"]
        qa["subtitle_chunks"] = qa_clean["subtitle_chunks"]
        if qa_clean.get("scene_durations"):
            qa["scene_durations"] = qa_clean["scene_durations"]
        qa["music_track"] = track_name
        qa["music_mood"] = mood
        if effective_sd and sfx_files:
            qa["sound_design"] = effective_sd
    else:
        shutil.copy2(output_clean_mp4, output_music_mp4)
        qa = dict(qa_clean)
        qa["music_track"] = ""
        qa["music_mood"] = mood

    return qa, output_clean_mp4, track_name
