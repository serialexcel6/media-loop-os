"""Verified surgical patch builder for MediaLoop OS v6.1.0 (Stage 2.3 + T1.1/T2.1 Polish + Smart Calendar 2.0 + Ideal 5-Min Reminders + Collapsible Previews)."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.parse
import urllib.request
import uuid
import zipfile

ZIP_NAME = "stage6-1-0-calendar2-reminders-polish.zip"


def _replace_once(path: Path, old: str, new: str, label: str) -> None:
    txt = path.read_text(encoding="utf-8")
    cnt = txt.count(old)
    if cnt != 1:
        raise RuntimeError(f"[{path}] '{label}' expected 1 match, found {cnt}")
    path.write_text(txt.replace(old, new, 1), encoding="utf-8")
    print(f"[v610] OK {path} :: {label}", flush=True)


def _replace_regex_once(path: Path, pattern: str, new: str, label: str) -> None:
    txt = path.read_text(encoding="utf-8")
    matches = list(re.finditer(pattern, txt))
    if len(matches) != 1:
        raise RuntimeError(f"[{path}] regex '{label}' expected 1 match, found {len(matches)}")
    m = matches[0]
    path.write_text(txt[: m.start()] + new + txt[m.end() :], encoding="utf-8")
    print(f"[v610] OK {path} :: {label}", flush=True)


CARDS_PY_V610 = '''"""Editorial Card & Carousel Renderer (T1/T1.1 & T2/T2.1) — Dual 9:16 + 4:5 PNG System (v6.1.0).

Brand-agnostic editorial design engine:
- Pure matte obsidian canvas (#0E0F11), pure white (#FFFFFF), champagne gold (#D4B483)
- T1: Pure Swiss-minimalist 3-point saveable checklist card (zero AI clutter)
- T1.1: Airy atmospheric noir poster layout — Headline + Lead at top, ~45% open noir photo window
  in the middle, and crisp closing punchline/question at bottom with guaranteed #D4B483 accent
- T2 / T2.1: 5-slide golden standard carousel (Cover + 3 Insights + Payoff/Question) with dynamic
  editorial swipe cues (no redundant bottom counters)
- Automatic 11% FLUX edge trim before 24% smoothstep alpha feathering -> ZERO frame-inside-frame seams
- Dual aspect-ratio export: 9:16 (1080x1920) + 4:5 (1080x1350 with 1:1 center-safe margins)
"""

from __future__ import annotations

import math
import re
import shutil
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageEnhance, ImageFont

FONT_BOLD_CANDIDATES = (
    "/tmp/medialoop_fonts/Montserrat-ExtraBold.ttf",
    "/tmp/medialoop_fonts/Montserrat-Bold.ttf",
    "/usr/share/fonts/truetype/montserrat/Montserrat-ExtraBold.ttf",
    "/usr/share/fonts/truetype/montserrat/Montserrat-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
)
FONT_REG_CANDIDATES = (
    "/tmp/medialoop_fonts/Montserrat-Regular.ttf",
    "/tmp/medialoop_fonts/Montserrat-Medium.ttf",
    "/usr/share/fonts/truetype/montserrat/Montserrat-Regular.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
)

BG_SOLID = (14, 15, 17)  # #0E0F11
BG_TOP = (14, 15, 17)
BG_BOTTOM = (18, 20, 23)
WHITE = (255, 255, 255)  # #FFFFFF
BODY_TEXT = (232, 234, 238)  # #E8EAEE
GOLD = (212, 180, 131)  # #D4B483
MUTED = (182, 186, 194)  # #B6BAC2
SUBTLE = (126, 132, 142)  # #7E848E
CARD_BG = (21, 23, 27)
CARD_BORDER = (52, 48, 42)

_SHORT_UNBREAKABLE = {
    "в", "у", "з", "із", "зі", "і", "й", "та", "а", "на", "до", "від", "про", "по", "не", "ні",
    "що", "як", "чи", "це", "ти", "ви", "ми", "він", "вона", "вони", "їх", "її", "його",
    "к", "о", "с", "из", "от", "за", "для", "без", "при", "под", "над", "об", "или", "но",
    "a", "an", "in", "on", "at", "to", "of", "by", "or", "is", "as", "be",
}

_SWIPE_HOOKS = (
    "АЛЕ ЦЕ ЩЕ НЕ ВСЕ →",
    "І ОСЬ ГОЛОВНА ПАСТКА →",
    "А ТЕПЕР — ГОЛОВНЕ →",
    "ДАЛІ — НАЙВАЖЛИВІШЕ →",
)


def _find_custom_brand_font(bold: bool) -> str | None:
    dirs = [Path.home() / ".local" / "share" / "fonts", Path("/tmp/medialoop_fonts")]
    files: list[Path] = []
    for d in dirs:
        if d.is_dir():
            for ext in ("*.ttf", "*.otf", "*.TTF", "*.OTF"):
                files.extend(sorted(d.glob(ext)))
    if not files:
        return None
    priority = ("extrabold", "bold", "semibold", "black", "heavy") if bold else ("regular", "medium", "book", "normal", "light")
    for kw in priority:
        for f in files:
            name = f.stem.lower()
            if kw in name and "italic" not in name:
                return str(f)
    for f in files:
        if "italic" not in f.stem.lower():
            return str(f)
    return str(files[0])


def _load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    custom = _find_custom_brand_font(bold=bold)
    if custom:
        try:
            return ImageFont.truetype(custom, size)
        except Exception:
            pass
    candidates = FONT_BOLD_CANDIDATES if bold else FONT_REG_CANDIDATES
    for path in candidates:
        if Path(path).is_file():
            try:
                return ImageFont.truetype(path, size)
            except Exception:
                continue
    return ImageFont.load_default()


def _text_width(draw: ImageDraw.ImageDraw, text: str, font: Any) -> int:
    bbox = draw.textbbox((0, 0), text, font=font)
    return int(bbox[2] - bbox[0])


def _line_height(draw: ImageDraw.ImageDraw, font: Any) -> int:
    bbox = draw.textbbox((0, 0), "ЙйЩр", font=font)
    return int(bbox[3] - bbox[1])


def _wrap_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: Any,
    max_width: int,
    max_lines: int = 8,
    prefer_colon_break: bool = False,
) -> list[str]:
    cleaned = re.sub(r"\\s+", " ", str(text or "").strip())
    if not cleaned:
        return []

    raw_words = cleaned.split(" ")
    tokens: list[str] = []
    i = 0
    while i < len(raw_words):
        w = raw_words[i]
        if (w.isdigit() or w.lower().rstrip(".,:") in _SHORT_UNBREAKABLE) and i + 1 < len(raw_words):
            cand = f"{w} {raw_words[i + 1]}"
            if _text_width(draw, cand, font) <= max_width:
                tokens.append(cand)
                i += 2
                continue
        tokens.append(w)
        i += 1

    lines: list[str] = []
    current = ""
    for tok in tokens:
        candidate = f"{current} {tok}".strip() if current else tok
        if _text_width(draw, candidate, font) <= max_width:
            current = candidate
            if prefer_colon_break and tok.endswith(":") and len(current) >= 12:
                lines.append(current)
                current = ""
        else:
            if current:
                lines.append(current)
            current = tok
    if current:
        lines.append(current)

    return lines[:max_lines] if max_lines > 0 else lines


def _parse_rich_tokens(text: str, auto_highlight: bool = True, force_gold: bool = False) -> list[tuple[str, bool]]:
    raw = re.sub(r"\\s+", " ", str(text or "").strip())
    if not raw:
        return []

    if "**" in raw:
        tokens: list[tuple[str, bool]] = []
        parts = re.split(r"(\\*\\*[^*]+\\*\\*)", raw)
        for part in parts:
            if not part:
                continue
            is_gold = part.startswith("**") and part.endswith("**") and len(part) > 4
            inner = part[2:-2].strip() if is_gold else part.strip()
            for w in inner.split():
                if tokens and re.match(r"^[.,!?;:»\\)]+$", w):
                    prev_w, prev_g = tokens[-1]
                    tokens[-1] = (prev_w + w, prev_g)
                else:
                    tokens.append((w, is_gold))
        if any(g for _, g in tokens) or not force_gold:
            return tokens
        raw = " ".join(w for w, _ in tokens)

    words = raw.split()
    min_words = 3 if force_gold else 6
    if not auto_highlight or len(words) < min_words:
        return [(w, False) for w in words]

    hl_indices: set[int] = set()
    if force_gold:
        q_start = -1
        for idx, w in enumerate(words):
            if idx > 0 and words[idx - 1].endswith((".", "!", "—")) and idx < len(words) - 1:
                q_start = idx
        if q_start != -1 and (len(words) - q_start) <= 7:
            for idx in range(q_start, len(words)):
                hl_indices.add(idx)
        else:
            span = min(4, max(2, len(words) // 3))
            for idx in range(len(words) - span, len(words)):
                hl_indices.add(idx)
        return [(w, idx in hl_indices) for idx, w in enumerate(words)]

    for idx, w in enumerate(words):
        if idx == 0 and re.match(r"^\\d+[\\.\\)]$", w):
            continue
        if any(ch.isdigit() for ch in w) or "«" in w or "»" in w:
            hl_indices.add(idx)
            if idx + 1 < len(words):
                hl_indices.add(idx + 1)
            if idx + 2 < len(words) and len(hl_indices) < 3:
                hl_indices.add(idx + 2)
            break
    if not hl_indices:
        start_i = max(2, len(words) - 3)
        for idx in range(start_i, len(words)):
            hl_indices.add(idx)
    return [(w, idx in hl_indices) for idx, w in enumerate(words)]


def _wrap_rich_tokens(
    draw: ImageDraw.ImageDraw,
    tokens: list[tuple[str, bool]],
    reg_font: Any,
    bold_font: Any,
    max_width: int,
) -> list[list[tuple[str, bool]]]:
    if not tokens:
        return []
    space_w = _text_width(draw, " ", reg_font)
    lines: list[list[tuple[str, bool]]] = []
    cur: list[tuple[str, bool]] = []
    cur_w = 0
    for word, is_gold in tokens:
        fnt = bold_font if is_gold else reg_font
        ww = _text_width(draw, word, fnt)
        add_w = ww + (space_w if cur else 0)
        if cur and cur_w + add_w > max_width:
            lines.append(cur)
            cur = [(word, is_gold)]
            cur_w = ww
        else:
            cur.append((word, is_gold))
            cur_w += add_w
    if cur:
        lines.append(cur)
    return lines


def _draw_rich_lines(
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    lines: list[list[tuple[str, bool]]],
    reg_font: Any,
    bold_font: Any,
    base_color: tuple[int, int, int],
    gold_color: tuple[int, int, int],
    line_step: int,
) -> int:
    space_w = _text_width(draw, " ", reg_font)
    for line in lines:
        cx = x
        for idx, (word, is_gold) in enumerate(line):
            fnt = bold_font if is_gold else reg_font
            col = gold_color if is_gold else base_color
            draw.text((cx, y), word, font=fnt, fill=col)
            cx += _text_width(draw, word, fnt) + (space_w if idx + 1 < len(line) else 0)
        y += line_step
    return y


def _smoothstep(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return 0.5 - 0.5 * math.cos(math.pi * t)


def _grade_noir_photo(
    img: Image.Image,
    brightness: float = 0.74,
    saturation: float = 0.52,
    contrast: float = 1.16,
) -> Image.Image:
    rgb = img.convert("RGB")
    rgb = ImageEnhance.Color(rgb).enhance(saturation)
    rgb = ImageEnhance.Contrast(rgb).enhance(contrast)
    rgb = ImageEnhance.Brightness(rgb).enhance(brightness)
    tint = Image.new("RGB", rgb.size, (18, 17, 16))
    return Image.blend(rgb, tint, 0.12)


def _cover_crop(img: Image.Image, target_w: int, target_h: int, trim_edge_pct: float = 0.11) -> Image.Image:
    """Trims outer 11% FLUX border artifacts before cover-cropping cleanly to target dimensions."""
    if trim_edge_pct > 0.0 and img.width >= 120 and img.height >= 120:
        dx = int(round(img.width * trim_edge_pct))
        dy = int(round(img.height * trim_edge_pct))
        if img.width - 2 * dx >= 64 and img.height - 2 * dy >= 64:
            img = img.crop((dx, dy, img.width - dx, img.height - dy))
    src_ratio = img.width / max(1, img.height)
    dst_ratio = target_w / max(1, target_h)
    if src_ratio > dst_ratio:
        new_h = target_h
        new_w = int(round(target_h * src_ratio))
    else:
        new_w = target_w
        new_h = int(round(target_w / src_ratio))
    resized = img.resize((max(1, new_w), max(1, new_h)), Image.Resampling.LANCZOS)
    left = max(0, (resized.width - target_w) // 2)
    top = max(0, (resized.height - target_h) // 2)
    return resized.crop((left, top, left + target_w, top + target_h))


def _build_feathered_alpha(
    width: int,
    height: int,
    feather_top_pct: float = 0.24,
    feather_bottom_pct: float = 0.24,
    feather_side_pct: float = 0.08,
    max_opacity: int = 235,
) -> Image.Image:
    ft = max(1, int(round(height * feather_top_pct)))
    fb = max(1, int(round(height * feather_bottom_pct)))
    fs = max(1, int(round(width * feather_side_pct))) if feather_side_pct > 0 else 0

    row_alpha: list[float] = []
    for y in range(height):
        a = 1.0
        if y < ft:
            a = min(a, _smoothstep(y / ft))
        if y >= height - fb:
            a = min(a, _smoothstep((height - 1 - y) / fb))
        row_alpha.append(a)

    col_alpha: list[float] = []
    for x in range(width):
        a = 1.0
        if fs > 0:
            if x < fs:
                a = min(a, _smoothstep(x / fs))
            if x >= width - fs:
                a = min(a, _smoothstep((width - 1 - x) / fs))
        col_alpha.append(a)

    buf = bytearray(width * height)
    for y in range(height):
        ra = row_alpha[y] * max_opacity
        row_off = y * width
        if fs == 0:
            val = int(round(ra))
            buf[row_off : row_off + width] = bytes([val]) * width
        else:
            for x in range(width):
                buf[row_off + x] = int(round(ra * col_alpha[x]))
    return Image.frombytes("L", (width, height), bytes(buf))


def _composite_noir_photo(
    canvas: Image.Image,
    bg_image: Path | None,
    box: tuple[int, int, int, int],
    *,
    brightness: float = 0.74,
    saturation: float = 0.52,
    contrast: float = 1.16,
    feather_top_pct: float = 0.24,
    feather_bottom_pct: float = 0.24,
    feather_side_pct: float = 0.06,
    max_opacity: int = 235,
) -> Image.Image:
    if not bg_image or not Path(bg_image).is_file():
        return canvas
    x0, y0, x1, y1 = box
    bw = max(16, x1 - x0)
    bh = max(16, y1 - y0)
    try:
        raw = Image.open(bg_image).convert("RGB")
        cropped = _cover_crop(raw, bw, bh, trim_edge_pct=0.11)
        graded = _grade_noir_photo(cropped, brightness=brightness, saturation=saturation, contrast=contrast)
        alpha = _build_feathered_alpha(
            bw,
            bh,
            feather_top_pct=feather_top_pct,
            feather_bottom_pct=feather_bottom_pct,
            feather_side_pct=feather_side_pct,
            max_opacity=max_opacity,
        )
        rgba_photo = graded.convert("RGBA")
        rgba_photo.putalpha(alpha)
        base_rgba = canvas.convert("RGBA")
        layer = Image.new("RGBA", base_rgba.size, (0, 0, 0, 0))
        layer.paste(rgba_photo, (x0, y0))
        return Image.alpha_composite(base_rgba, layer).convert("RGB")
    except Exception:
        return canvas


def _apply_text_scrim(
    canvas: Image.Image,
    y_start: int,
    y_end: int,
    *,
    max_alpha: int = 165,
    fade_px: int = 85,
) -> Image.Image:
    w, h = canvas.size
    ys = max(0, y_start - fade_px)
    ye = min(h, y_end + fade_px)
    if ye <= ys:
        return canvas
    band_h = ye - ys
    buf = bytearray(w * band_h)
    for idx in range(band_h):
        y = ys + idx
        if y < y_start and fade_px > 0:
            a = _smoothstep((y - ys) / fade_px)
        elif y > y_end and fade_px > 0:
            a = _smoothstep((ye - y) / fade_px)
        else:
            a = 1.0
        val = int(round(a * max_alpha))
        buf[idx * w : (idx + 1) * w] = bytes([val]) * w
    mask = Image.frombytes("L", (w, band_h), bytes(buf))
    scrim_band = Image.new("RGBA", (w, band_h), (14, 15, 17, 255))
    scrim_band.putalpha(mask)
    base_rgba = canvas.convert("RGBA")
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    layer.paste(scrim_band, (0, ys))
    return Image.alpha_composite(base_rgba, layer).convert("RGB")


def _draw_brand_header(
    draw: ImageDraw.ImageDraw,
    width: int,
    margin_x: int,
    margin_r: int,
    top_y: int,
    brand_label: str,
    counter_text: str,
    badge_font: Any,
) -> None:
    clean_brand = str(brand_label or "").strip().upper()
    if clean_brand and clean_brand not in ("DEFAULT", "NONE"):
        draw.text((margin_x, top_y), clean_brand, font=badge_font, fill=GOLD)
    if counter_text:
        bbox = draw.textbbox((0, 0), counter_text, font=badge_font)
        cw = bbox[2] - bbox[0]
        draw.text((width - margin_r - cw, top_y), counter_text, font=badge_font, fill=SUBTLE)


def _strip_md(text: str) -> str:
    s = re.sub(r"\\*\\*", "", str(text or "")).strip()
    return re.sub(r"(?<=\\S)\\s-\\s(?=\\S)", " — ", s)


def _render_t1_1_visual_poster(
    script: dict[str, Any],
    output_png: Path,
    bg_image: Path,
    brand_label: str = "",
    aspect: str = "9:16",
) -> Path:
    """Airy atmospheric poster layout for T1.1 (+ noir photo): leaves ~45% open photo breathing room."""
    is_4x5 = str(aspect or "").strip() in ("4:5", "4x5")
    if is_4x5:
        width, height = 1080, 1350
        margin_l, margin_r = 80, 80
        top_y, max_bottom_y = 148, 1205
        photo_y0, photo_y1 = int(height * 0.30), int(height * 0.94)
        base_scale = 0.90
    else:
        width, height = 1080, 1920
        margin_l, margin_r = 84, 165
        top_y, max_bottom_y = 205, 1525
        photo_y0, photo_y1 = int(height * 0.30), int(height * 0.86)
        base_scale = 1.0

    max_w = width - margin_l - margin_r
    canvas = Image.new("RGB", (width, height), BG_SOLID)
    canvas = _composite_noir_photo(
        canvas,
        bg_image,
        (0, photo_y0, width, photo_y1),
        brightness=0.78,
        saturation=0.52,
        contrast=1.18,
        feather_top_pct=0.25,
        feather_bottom_pct=0.26,
        feather_side_pct=0.05,
        max_opacity=240,
    )

    probe_draw = ImageDraw.Draw(canvas)
    title = _strip_md(str(script.get("title") or "Untitled")).upper()
    lead = _strip_md(str(script.get("hook") or script.get("pitch_summary") or ""))
    if lead and title and lead.lower().startswith(title.lower()[:18]):
        lead = _strip_md(str(script.get("pitch_summary") or ""))
    lead_sents = re.split(r"(?<=[.!?])\\s+", lead)
    if len(lead) > 125 and len(lead_sents) > 1:
        lead = lead_sents[0].strip()

    closing = str(script.get("t1_closing") or script.get("viewer_value") or "").strip()
    if not closing and script.get("key_points"):
        closing = str(script["key_points"][-1]).strip()

    f_brand = _load_font(int(round(30 * base_scale)), bold=True)
    f_title = _load_font(int(round(64 * base_scale)), bold=True)
    f_lead = _load_font(int(round(40 * base_scale)), bold=True)
    f_close = _load_font(int(round(40 * base_scale)), bold=True)

    title_lines = _wrap_text(probe_draw, title, f_title, max_w, max_lines=4)
    if len(title_lines) > 3:
        f_title = _load_font(int(round(56 * base_scale)), bold=True)
        title_lines = _wrap_text(probe_draw, title, f_title, max_w, max_lines=4)
    lead_lines = _wrap_text(probe_draw, lead, f_lead, max_w, max_lines=3) if lead else []

    lh_title = _line_height(probe_draw, f_title) + int(round(12 * base_scale))
    lh_lead = _line_height(probe_draw, f_lead) + int(round(11 * base_scale))

    y_top_end = top_y
    if brand_label and brand_label.strip().upper() not in ("DEFAULT", "NONE"):
        y_top_end += _line_height(probe_draw, f_brand) + int(round(32 * base_scale))
    y_top_end += len(title_lines) * lh_title + int(round(28 * base_scale))
    if lead_lines:
        y_top_end += len(lead_lines) * lh_lead

    c_toks = _parse_rich_tokens(closing, auto_highlight=True, force_gold=True) if closing else []
    close_lines: list[list[tuple[str, bool]]] = []
    lh_close = _line_height(probe_draw, f_close) + int(round(11 * base_scale))
    for sz in (int(round(40 * base_scale)), int(round(36 * base_scale)), int(round(32 * base_scale))):
        f_close = _load_font(sz, bold=True)
        close_lines = _wrap_rich_tokens(probe_draw, c_toks, f_close, f_close, max_w)
        lh_close = _line_height(probe_draw, f_close) + int(round(11 * base_scale))
        if len(close_lines) <= 4:
            break

    close_h = len(close_lines) * lh_close
    close_y = max(y_top_end + int(height * 0.22), max_bottom_y - close_h)
    close_y = min(close_y, max_bottom_y - close_h)

    canvas = _apply_text_scrim(canvas, top_y - 20, y_top_end + 12, max_alpha=150, fade_px=80)
    if close_lines:
        canvas = _apply_text_scrim(canvas, close_y - 18, max_bottom_y + 24, max_alpha=178, fade_px=85)

    draw = ImageDraw.Draw(canvas)
    y = top_y
    clean_brand = str(brand_label or "").strip().upper()
    if clean_brand and clean_brand not in ("DEFAULT", "NONE"):
        draw.text((margin_l, y), clean_brand, font=f_brand, fill=GOLD)
        y += _line_height(draw, f_brand) + int(round(32 * base_scale))

    for line in title_lines:
        draw.text((margin_l, y), line, font=f_title, fill=GOLD)
        y += lh_title
    y += int(round(28 * base_scale))

    for line in lead_lines:
        draw.text((margin_l, y), line, font=f_lead, fill=WHITE)
        y += lh_lead

    if close_lines:
        _draw_rich_lines(draw, margin_l, close_y, close_lines, f_close, f_close, WHITE, GOLD, lh_close)

    output_png.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(output_png, format="PNG")
    return output_png


def render_t1_editorial_card(
    script: dict[str, Any],
    output_png: Path,
    bg_image: Path | None = None,
    brand_label: str = "",
    aspect: str = "9:16",
) -> Path:
    """Renders static T1 (pure obsidian checklist) OR T1.1 (airy visual noir poster) in 9:16 or 4:5."""
    if bg_image and Path(bg_image).is_file():
        return _render_t1_1_visual_poster(script, output_png, Path(bg_image), brand_label=brand_label, aspect=aspect)

    is_4x5 = str(aspect or "").strip() in ("4:5", "4x5")
    if is_4x5:
        width, height = 1080, 1350
        margin_l, margin_r = 80, 80
        top_y, max_bottom_y = 148, 1205
        base_scale = 0.88
    else:
        width, height = 1080, 1920
        margin_l, margin_r = 84, 165
        top_y, max_bottom_y = 205, 1525
        base_scale = 1.0

    max_w = width - margin_l - margin_r
    canvas = Image.new("RGB", (width, height), BG_SOLID)
    probe_draw = ImageDraw.Draw(canvas)

    title = _strip_md(str(script.get("title") or "Untitled")).upper()
    lead = _strip_md(str(script.get("pitch_summary") or script.get("hook") or ""))
    if lead and title and lead.lower().startswith(title.lower()[:18]):
        lead = _strip_md(str(script.get("hook") or ""))

    raw_points = [str(p).strip() for p in (script.get("key_points") or []) if str(p).strip()]
    if not raw_points:
        raw_points = [str(b.get("narration") or b.get("on_screen_text") or "").strip() for b in (script.get("beats") or [])[:3]]
    raw_points = [re.sub(r"^\\d+[\\.\\)]\\s*", "", p).strip() for p in raw_points if p]

    m_num = re.match(r"^\\s*([2-4])\\s+(?:правил|причин|ознак|крок|фраз|спосіб|способи|принцип|секрет|помил)", title, flags=re.I)
    target_pts = int(m_num.group(1)) if m_num else 3
    points = raw_points[:max(target_pts, min(3, len(raw_points)))]
    closing = str(script.get("t1_closing") or script.get("viewer_value") or "").strip()

    chosen_layout: dict[str, Any] | None = None
    for mult in (1.0, 0.93, 0.87, 0.81, 0.75, 0.69, 0.64, 0.59):
        scale = mult * base_scale
        f_brand = _load_font(int(round(30 * scale)), bold=True)
        f_title = _load_font(int(round(56 * scale)), bold=True)
        f_lead = _load_font(int(round(40 * scale)), bold=True)
        f_body_reg = _load_font(int(round(33 * scale)), bold=False)
        f_body_bold = _load_font(int(round(33 * scale)), bold=True)
        f_close_bold = _load_font(int(round(39 * scale)), bold=True)

        title_lines = _wrap_text(probe_draw, title, f_title, max_w, max_lines=0, prefer_colon_break=False)
        lead_lines = _wrap_text(probe_draw, lead, f_lead, max_w, max_lines=0) if lead else []

        pt_blocks: list[list[list[tuple[str, bool]]]] = []
        for idx, pt in enumerate(points, start=1):
            toks = _parse_rich_tokens(f"{idx}. {pt}", auto_highlight=True)
            pt_blocks.append(_wrap_rich_tokens(probe_draw, toks, f_body_reg, f_body_bold, max_w))

        close_lines: list[list[tuple[str, bool]]] = []
        if closing:
            c_toks = _parse_rich_tokens(closing, auto_highlight=True, force_gold=True)
            close_lines = _wrap_rich_tokens(probe_draw, c_toks, f_close_bold, f_close_bold, max_w)

        lh_title = _line_height(probe_draw, f_title) + int(round(12 * scale))
        lh_lead = _line_height(probe_draw, f_lead) + int(round(11 * scale))
        lh_body = _line_height(probe_draw, f_body_reg) + int(round(11 * scale))
        lh_close = _line_height(probe_draw, f_close_bold) + int(round(11 * scale))

        y = top_y
        if brand_label and brand_label.strip().upper() not in ("DEFAULT", "NONE"):
            y += _line_height(probe_draw, f_brand) + int(round(32 * scale))
        y += len(title_lines) * lh_title + int(round(34 * scale))
        if lead_lines:
            y += len(lead_lines) * lh_lead + int(round(38 * scale))
        for blk in pt_blocks:
            y += len(blk) * lh_body + int(round(26 * scale))
        if close_lines:
            y += int(round(16 * scale)) + len(close_lines) * lh_close

        chosen_layout = {
            "scale": scale,
            "f_brand": f_brand,
            "f_title": f_title,
            "f_lead": f_lead,
            "f_body_reg": f_body_reg,
            "f_body_bold": f_body_bold,
            "f_close_bold": f_close_bold,
            "title_lines": title_lines,
            "lead_lines": lead_lines,
            "pt_blocks": pt_blocks,
            "close_lines": close_lines,
            "lh_title": lh_title,
            "lh_lead": lh_lead,
            "lh_body": lh_body,
            "lh_close": lh_close,
            "end_y": y,
        }
        if y <= max_bottom_y:
            break

    assert chosen_layout is not None
    draw = ImageDraw.Draw(canvas)
    sc = chosen_layout["scale"]
    y = top_y

    clean_brand = str(brand_label or "").strip().upper()
    if clean_brand and clean_brand not in ("DEFAULT", "NONE"):
        draw.text((margin_l, y), clean_brand, font=chosen_layout["f_brand"], fill=GOLD)
        y += _line_height(draw, chosen_layout["f_brand"]) + int(round(32 * sc))

    for line in chosen_layout["title_lines"]:
        draw.text((margin_l, y), line, font=chosen_layout["f_title"], fill=GOLD)
        y += chosen_layout["lh_title"]
    y += int(round(34 * sc))

    if chosen_layout["lead_lines"]:
        for line in chosen_layout["lead_lines"]:
            draw.text((margin_l, y), line, font=chosen_layout["f_lead"], fill=WHITE)
            y += chosen_layout["lh_lead"]
        y += int(round(38 * sc))

    for blk in chosen_layout["pt_blocks"]:
        y = _draw_rich_lines(
            draw,
            margin_l,
            y,
            blk,
            chosen_layout["f_body_reg"],
            chosen_layout["f_body_bold"],
            BODY_TEXT,
            GOLD,
            chosen_layout["lh_body"],
        )
        y += int(round(26 * sc))

    if chosen_layout["close_lines"]:
        y += int(round(16 * sc))
        _draw_rich_lines(
            draw,
            margin_l,
            y,
            chosen_layout["close_lines"],
            chosen_layout["f_close_bold"],
            chosen_layout["f_close_bold"],
            WHITE,
            GOLD,
            chosen_layout["lh_close"],
        )

    output_png.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(output_png, format="PNG")
    return output_png


def render_t1_dual(
    script: dict[str, Any],
    out_dir: Path,
    bg_image: Path | None = None,
    brand_label: str = "",
) -> dict[str, Path]:
    """Renders BOTH 9:16 and 4:5 static PNG masters for T1 / T1.1."""
    out_dir.mkdir(parents=True, exist_ok=True)
    p_9x16 = render_t1_editorial_card(script, out_dir / "card_9x16.png", bg_image=bg_image, brand_label=brand_label, aspect="9:16")
    p_4x5 = render_t1_editorial_card(script, out_dir / "card_4x5.png", bg_image=bg_image, brand_label=brand_label, aspect="4:5")
    return {"9x16": p_9x16, "4x5": p_4x5}


def render_t2_carousel(
    script: dict[str, Any],
    output_dir: Path,
    bg_image: Path | None = None,
    brand_label: str = "",
    aspect: str = "4:5",
    bg_images: list[Path | None] | None = None,
    max_body_slides: int = 3,
) -> list[Path]:
    """Renders 5-slide golden standard T2 (pure obsidian) or T2.1 (organic feathered noir photo) carousel."""
    output_dir.mkdir(parents=True, exist_ok=True)
    is_9x16 = str(aspect or "").strip() in ("9:16", "9x16")
    if is_9x16:
        width, height = 1080, 1920
        margin_x, margin_r = 84, 165
        header_y = 205
        cta_y = 1510
        body_start_base = 340
    else:
        width, height = 1080, 1350
        margin_x, margin_r = 84, 84
        header_y = 145
        cta_y = 1190
        body_start_base = 240

    max_w = width - margin_x - margin_r

    badge_font = _load_font(26, bold=True)
    cover_title_font = _load_font(62 if not is_9x16 else 64, bold=True)
    cover_hook_font = _load_font(36, bold=True)
    slide_num_font = _load_font(76 if not is_9x16 else 84, bold=True)
    slide_head_font = _load_font(48 if not is_9x16 else 52, bold=True)
    slide_body_reg = _load_font(35, bold=False)
    slide_body_bold = _load_font(35, bold=True)
    cta_font = _load_font(27, bold=True)
    source_font = _load_font(27, bold=False)

    raw_slides = list(script.get("carousel_slides") or [])
    if not raw_slides:
        pts = [str(p).strip() for p in (script.get("key_points") or []) if str(p).strip()]
        raw_slides = [{"headline": f"Теза {i}", "body": p} for i, p in enumerate(pts[:max_body_slides], start=1)]
    raw_slides = raw_slides[: max(1, int(max_body_slides))]
    total_slides = len(raw_slides) + 2

    def _slide_bg(idx_zero: int) -> Path | None:
        if bg_images and idx_zero < len(bg_images) and bg_images[idx_zero]:
            return bg_images[idx_zero]
        return bg_image

    saved: list[Path] = []

    # --- Slide 1: Cover Hook ---
    cover = Image.new("RGB", (width, height), BG_SOLID)
    bg0 = _slide_bg(0)
    if bg0 and Path(bg0).is_file():
        cover = _composite_noir_photo(
            cover,
            bg0,
            (0, int(height * 0.24), width, int(height * (0.88 if is_9x16 else 0.96))),
            brightness=0.74,
            saturation=0.52,
            contrast=1.16,
            feather_top_pct=0.25,
            feather_bottom_pct=0.25,
            feather_side_pct=0.05,
            max_opacity=238,
        )
        cover = _apply_text_scrim(cover, header_y - 10, int(height * 0.56), max_alpha=145, fade_px=90)
    draw = ImageDraw.Draw(cover)
    _draw_brand_header(draw, width, margin_x, margin_r, header_y, brand_label, f"01 / {total_slides:02d}", badge_font)

    title_lines = _wrap_text(draw, _strip_md(str(script.get("title") or "Untitled")).upper(), cover_title_font, max_w, max_lines=5)
    y = body_start_base + 18
    for line in title_lines:
        draw.text((margin_x, y), line, font=cover_title_font, fill=GOLD)
        y += _line_height(draw, cover_title_font) + 14

    hook_text = str(script.get("hook") or script.get("pitch_summary") or "").strip()
    if hook_text:
        y += 34
        h_toks = _parse_rich_tokens(hook_text, auto_highlight=True, force_gold=True)
        h_lines = _wrap_rich_tokens(draw, h_toks, cover_hook_font, cover_hook_font, max_w)
        _draw_rich_lines(draw, margin_x, y, h_lines, cover_hook_font, cover_hook_font, WHITE, GOLD, _line_height(draw, cover_hook_font) + 12)

    draw.text((margin_x, cta_y), "ГОРТАЙ ДАЛІ →", font=cta_font, fill=GOLD)
    p1 = output_dir / "slide_01_cover.png"
    cover.save(p1, format="PNG")
    saved.append(p1)

    # --- Slides 2..N-1: Breakdown ---
    for idx, slide in enumerate(raw_slides, start=2):
        img = Image.new("RGB", (width, height), BG_SOLID)
        sbg = _slide_bg(idx - 1)
        has_sbg = bool(sbg and Path(sbg).is_file())
        if has_sbg:
            p_y0 = int(height * (0.28 if is_9x16 else 0.30))
            p_y1 = int(height * (0.76 if is_9x16 else 0.85))
            img = _composite_noir_photo(
                img,
                sbg,
                (0, p_y0, width, p_y1),
                brightness=0.72,
                saturation=0.50,
                contrast=1.16,
                feather_top_pct=0.25,
                feather_bottom_pct=0.25,
                feather_side_pct=0.05,
                max_opacity=232,
            )

        probe_d = ImageDraw.Draw(img)
        num_y = body_start_base - 15
        head = _strip_md(str(slide.get("headline") or f"Крок {idx - 1}"))
        body = str(slide.get("body") or "").strip()

        hy = num_y + _line_height(probe_d, slide_num_font) + 28
        head_lines = _wrap_text(probe_d, head, slide_head_font, max_w, max_lines=3)
        head_end_y = hy + len(head_lines) * (_line_height(probe_d, slide_head_font) + 12)

        by = max(head_end_y + 42, int(height * (0.57 if is_9x16 else 0.57))) if has_sbg else (head_end_y + 40)
        max_body_y = cta_y - 48
        b_toks = _parse_rich_tokens(body, auto_highlight=True)
        reg_f, bold_f = slide_body_reg, slide_body_bold
        b_lines: list[list[tuple[str, bool]]] = []
        for sz in (35, 32, 29, 26, 24):
            reg_f = _load_font(sz, bold=False)
            bold_f = _load_font(sz, bold=True)
            b_lines = _wrap_rich_tokens(probe_d, b_toks, reg_f, bold_f, max_w)
            lh = _line_height(probe_d, reg_f) + 12
            if by + len(b_lines) * lh <= max_body_y:
                break
        body_end_y = by + len(b_lines) * (_line_height(probe_d, reg_f) + 12)

        if has_sbg:
            img = _apply_text_scrim(img, num_y - 10, head_end_y + 15, max_alpha=150, fade_px=75)
            img = _apply_text_scrim(img, by - 20, min(cta_y + 45, body_end_y + 25), max_alpha=182, fade_px=80)

        d = ImageDraw.Draw(img)
        _draw_brand_header(d, width, margin_x, margin_r, header_y, brand_label, f"{idx:02d} / {total_slides:02d}", badge_font)
        d.text((margin_x, num_y), f"{idx - 1:02d}", font=slide_num_font, fill=GOLD)
        cy = hy
        for line in head_lines:
            d.text((margin_x, cy), line, font=slide_head_font, fill=WHITE)
            cy += _line_height(d, slide_head_font) + 12
        _draw_rich_lines(d, margin_x, by, b_lines, reg_f, bold_f, BODY_TEXT, GOLD, _line_height(d, reg_f) + 12)
        swipe_cue = _SWIPE_HOOKS[(idx - 2) % len(_SWIPE_HOOKS)]
        d.text((margin_x, cta_y), swipe_cue, font=cta_font, fill=GOLD)

        sp = output_dir / f"slide_{idx:02d}.png"
        img.save(sp, format="PNG")
        saved.append(sp)

    # --- Final Slide: Payoff + Polarizing Question / Save Cue ---
    fin = Image.new("RGB", (width, height), BG_SOLID)
    fbg = _slide_bg(total_slides - 1)
    has_fbg = bool(fbg and Path(fbg).is_file())
    if has_fbg:
        fin = _composite_noir_photo(
            fin,
            fbg,
            (0, int(height * 0.28), width, int(height * (0.85 if is_9x16 else 0.94))),
            brightness=0.70,
            saturation=0.48,
            contrast=1.15,
            feather_top_pct=0.26,
            feather_bottom_pct=0.26,
            feather_side_pct=0.05,
            max_opacity=228,
        )

    probe_f = ImageDraw.Draw(fin)
    label_y = body_start_base
    fy_start = label_y + 62
    max_fin_y = cta_y - 48
    val_text = str(script.get("t1_closing") or script.get("viewer_value") or script.get("pitch_summary") or "").strip()
    basis = _strip_md(str(script.get("research_basis") or ""))
    v_toks = _parse_rich_tokens(val_text, auto_highlight=True, force_gold=True)
    val_font = slide_head_font
    basis_lines = _wrap_text(probe_f, f"Опора: {basis}", source_font, max_w, max_lines=4) if basis else []
    basis_h = (44 + len(basis_lines) * (_line_height(probe_f, source_font) + 10)) if basis_lines else 0
    v_lines: list[list[tuple[str, bool]]] = []
    for sz in (48, 42, 36, 32):
        val_font = _load_font(sz, bold=True)
        v_lines = _wrap_rich_tokens(probe_f, v_toks, val_font, val_font, max_w)
        lh = _line_height(probe_f, val_font) + 12
        if fy_start + len(v_lines) * lh + basis_h <= max_fin_y:
            break
    fin_end_y = fy_start + len(v_lines) * (_line_height(probe_f, val_font) + 12) + basis_h

    if has_fbg:
        fin = _apply_text_scrim(fin, label_y - 20, min(cta_y + 45, fin_end_y + 30), max_alpha=172, fade_px=90)

    df = ImageDraw.Draw(fin)
    _draw_brand_header(df, width, margin_x, margin_r, header_y, brand_label, f"{total_slides:02d} / {total_slides:02d}", badge_font)
    df.text((margin_x, label_y), "ГОЛОВНИЙ ВИСНОВОК", font=cta_font, fill=GOLD)
    fy = _draw_rich_lines(df, margin_x, fy_start, v_lines, val_font, val_font, WHITE, GOLD, _line_height(df, val_font) + 12)

    if basis_lines:
        fy += 38
        for line in basis_lines:
            if fy + _line_height(df, source_font) > max_fin_y:
                break
            df.text((margin_x, fy), line, font=source_font, fill=MUTED)
            fy += _line_height(df, source_font) + 10

    df.text((margin_x, cta_y), "ЗБЕРЕЖИ, ЩОБ НЕ ЗАГУБИТИ", font=cta_font, fill=GOLD)
    pf = output_dir / f"slide_{total_slides:02d}_final.png"
    fin.save(pf, format="PNG")
    saved.append(pf)
    return saved


def render_t2_dual(
    script: dict[str, Any],
    out_dir: Path,
    bg_images: list[Path | None] | None = None,
    brand_label: str = "",
    max_body_slides: int = 3,
) -> dict[str, Any]:
    """Renders 5-slide golden standard carousel in BOTH 4:5 and 9:16 + standalone cover_4x5.png."""
    out_dir.mkdir(parents=True, exist_ok=True)
    slides_4x5 = render_t2_carousel(
        script,
        out_dir / "4x5",
        brand_label=brand_label,
        aspect="4:5",
        bg_images=bg_images,
        max_body_slides=max_body_slides,
    )
    slides_9x16 = render_t2_carousel(
        script,
        out_dir / "9x16",
        brand_label=brand_label,
        aspect="9:16",
        bg_images=bg_images,
        max_body_slides=max_body_slides,
    )
    cover_4x5 = out_dir / "cover_4x5.png"
    if slides_4x5 and slides_4x5[0].is_file():
        shutil.copy2(slides_4x5[0], cover_4x5)
    return {
        "slides_4x5": slides_4x5,
        "slides_9x16": slides_9x16,
        "cover_4x5": cover_4x5,
    }
'''


def _patch_all(root: Path) -> list[str]:
    changed: list[str] = []

    def mark(rel: str) -> Path:
        if rel not in changed:
            changed.append(rel)
        return root / rel

    # 1. core/cards.py — Airy T1.1 poster layout + 11% FLUX trim + dynamic swipe cues + guaranteed gold closing
    p = mark("core/cards.py")
    p.write_text(CARDS_PY_V610, encoding="utf-8")
    print("[v610] OK core/cards.py :: airy T1.1 poster + 11% edge trim + swipe cues", flush=True)

    # 2. core/visuals.py — Stop forcing "man from behind" silhouette on every T1.1/T2.1 slide + forbid borders
    p = mark("core/visuals.py")
    _replace_once(
        p,
        'def _generate_cf_flux_image(\n'
        '    account_id: str,\n'
        '    api_token: str,\n'
        '    prompt: str,\n'
        '    output_path: Path,\n'
        ') -> Path:\n'
        '    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/{CF_IMAGE_MODEL}"\n'
        '    safe_prompt = sanitize_flux_prompt(prompt)\n'
        '    payload = json.dumps(\n'
        '        {\n'
        '            "prompt": f"{(safe_prompt[:500].rsplit(\' \', 1)[0] if len(safe_prompt) > 500 else safe_prompt)}{QUALITY_GUARD_SUFFIX}",\n'
        '            "steps": 4,\n'
        '        }\n'
        '    ).encode("utf-8")',
        'def _generate_cf_flux_image(\n'
        '    account_id: str,\n'
        '    api_token: str,\n'
        '    prompt: str,\n'
        '    output_path: Path,\n'
        '    suffix_override: str | None = None,\n'
        ') -> Path:\n'
        '    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/{CF_IMAGE_MODEL}"\n'
        '    safe_prompt = sanitize_flux_prompt(prompt)\n'
        '    eff_suffix = QUALITY_GUARD_SUFFIX if suffix_override is None else suffix_override\n'
        '    payload = json.dumps(\n'
        '        {\n'
        '            "prompt": f"{(safe_prompt[:480].rsplit(\' \', 1)[0] if len(safe_prompt) > 480 else safe_prompt)}{eff_suffix}",\n'
        '            "steps": 4,\n'
        '        }\n'
        '    ).encode("utf-8")',
        "add suffix_override to _generate_cf_flux_image",
    )
    _replace_regex_once(
        p,
        r'NOIR_CARD_SUFFIX = \([\s\S]*?    return results',
        'NOIR_CARD_SUFFIX = (\n'
        '    ", edge-to-edge full-bleed dark editorial photography, deep obsidian shadows with warm subtle amber-gold light accent, "\n'
        '    "35mm film grain, rich atmospheric depth, strictly NO borders, NO picture frames, NO inner margins, "\n'
        '    "NO text, NO letters, NO numbers, NO clocks, NO frontal faces staring at camera, NO watermark"\n'
        ')\n\n\n'
        'def generate_noir_card_backdrop(prompt: str, output_path: Path) -> Path | None:\n'
        '    """Generates 1 full-bleed atmospheric noir photo via Cloudflare FLUX ($0) without forcing silhouettes."""\n'
        '    account_id = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip()\n'
        '    api_token = os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()\n'
        '    if not (account_id and api_token):\n'
        '        print("[visuals] Missing Cloudflare credentials for noir card backdrop; falling back to pure obsidian.", flush=True)\n'
        '        return None\n'
        '    for attempt in range(2):\n'
        '        try:\n'
        '            return _generate_cf_flux_image(account_id, api_token, prompt, output_path, suffix_override=NOIR_CARD_SUFFIX)\n'
        '        except Exception as exc:\n'
        '            print(f"[visuals] Noir card backdrop attempt {attempt + 1} warning: {exc}", flush=True)\n'
        '            if attempt == 0:\n'
        '                time.sleep(2)\n'
        '    return None\n\n\n'
        'def generate_carousel_backdrops(\n'
        '    script: dict[str, Any],\n'
        '    dest_dir: Path,\n'
        '    count: int = 5,\n'
        ') -> list[Path | None]:\n'
        '    """Generates `count` visually DIVERSE dark-noir photos for T2.1 slides (architecture, light, objects, rain — not cloned silhouettes)."""\n'
        '    dest_dir.mkdir(parents=True, exist_ok=True)\n'
        '    slides = list(script.get("carousel_slides") or [])\n'
        '    title = str(script.get("title") or "psychological tension").strip()\n'
        '    diverse_anchors = [\n'
        '        f"Narrow vertical shaft of warm champagne-gold light slicing through a slightly open dark obsidian door into a shadowed hall, symbolic of {title}, zero people",\n'
        '        "Moody dimly lit empty architectural corridor at night with subtle cool reflections on matte stone floor, cinematic depth, zero people",\n'
        '        "Raindrops glistening on dark window glass at night with blurred distant warm amber city bokeh, quiet atmospheric tension, zero people",\n'
        '        "Atmospheric tabletop still life of scattered dark-toned vintage monochrome photographs under soft warm tungsten rim light, shallow depth of field, zero people",\n'
        '        "Quiet empty wooden park bench beneath a lone dark tree silhouette in soft silver-amber twilight mist, serene contemplative solitude, zero people",\n'
        '    ]\n'
        '    results: list[Path | None] = []\n'
        '    for idx in range(count):\n'
        '        prompt = ""\n'
        '        if 1 <= idx <= len(slides) and str(slides[idx - 1].get("visual_prompt") or "").strip():\n'
        '            cand = str(slides[idx - 1]["visual_prompt"]).strip()\n'
        '            if idx > 0 and re.search(r"\\b(silhouette|from behind|man standing)\\b", cand, re.I):\n'
        '                prompt = diverse_anchors[idx % len(diverse_anchors)]\n'
        '            else:\n'
        '                prompt = cand\n'
        '        else:\n'
        '            prompt = diverse_anchors[idx % len(diverse_anchors)]\n'
        '        out_p = dest_dir / f"bg_{idx + 1:02d}.jpg"\n'
        '        res = generate_noir_card_backdrop(prompt, out_p)\n'
        '        results.append(res)\n'
        '    return results',
        "upgrade NOIR_CARD_SUFFIX and diverse generate_carousel_backdrops in core/visuals.py",
    )

    # 3. core/uk_purity.py & worker/src/uk_purity.js — consistent «ти» + «попередити біль» -> «запобігти / уникнути»
    p = mark("core/uk_purity.py")
    _replace_once(
        p,
        '    (\n'
        '        re.compile(rf"{_B_START}обстановк(?:а|у|и|ою|і){_B_END}", re.I),\n'
        '        "атмосфера / ситуація / обставини",\n'
        '        "русизм «обстановка»",\n'
        '    ),\n'
        ']',
        '    (\n'
        '        re.compile(rf"{_B_START}обстановк(?:а|у|и|ою|і){_B_END}", re.I),\n'
        '        "атмосфера / ситуація / обставини",\n'
        '        "русизм «обстановка»",\n'
        '    ),\n'
        '    (\n'
        '        re.compile(rf"{_B_START}поперед(?:ити|жати|жає|иш|ите)\\s+(?:можлив(?:ий|у|і|ого)\\s+)?(?:біль|болю|конфлікт|проблем|наслідк|ризик|вигоран|криз|помилк|втрат|удар|розрив|сварк)[а-яіїєґ]*{_B_END}", re.I),\n'
        '        "запобігти болю / уникнути болю / відвернути конфлікт",\n'
        '        "калька «попередити біль/проблему» замість «запобігти / уникнути»",\n'
        '    ),\n'
        ']',
        "add попередити біль/проблему calque rule to core/uk_purity.py",
    )
    _replace_once(
        p,
        '"- Write EXCLUSIVELY in modern literary Ukrainian (сучасна літературна українська мова, правопис 2019), natural live cadence, gender-neutral phrasing (avoid gendered past-tense endings when addressing the viewer directly — prefer plural «ви» or infinitive/present constructions).\\n"',
        '"- Write EXCLUSIVELY in modern literary Ukrainian (сучасна літературна українська мова, правопис 2019), natural live cadence, consistent direct «ти» (2nd person singular in present/imperative/infinitive so it stays 100% gender-neutral with ZERO gendered past-tense endings; NEVER mix «ти» and «ви» in the same piece!).\\n"',
        "enforce consistent direct «ти» in core/uk_purity.py",
    )
    _replace_once(
        p,
        '"  * «відношення до когось» -> «ставлення до когось» | «рахувати, що» (think) -> «вважати, що» | «обстановка» -> «атмосфера / обставини»\\n"',
        '"  * «відношення до когось» -> «ставлення до когось» | «рахувати, що» (think) -> «вважати, що» | «обстановка» -> «атмосфера / обставини»\\n"\n'
        '        "  * «попередити біль / конфлікт / проблему» -> «запобігти болю / уникнути конфлікту» (NEVER use «попередити» to mean prevent!)\\n"',
        "add попередити rule to core/uk_purity.py prompt block",
    )

    p = mark("worker/src/uk_purity.js")
    _replace_once(
        p,
        '    "- Write EXCLUSIVELY in modern literary Ukrainian (правопис 2019), natural live cadence, gender-neutral phrasing.",',
        '    "- Write EXCLUSIVELY in modern literary Ukrainian (правопис 2019), natural live cadence, consistent direct «ти» (present/imperative/infinitive, 100% gender-neutral; NEVER jump between «ти» and «ви»).",',
        "enforce direct «ти» in worker/src/uk_purity.js",
    )
    _replace_once(
        p,
        '    "  * «оточуючий / існуючий / бувший» -> «люди навколо / наявний / колишній» | «відношення» -> «ставлення»",',
        '    "  * «оточуючий / існуючий / бувший» -> «люди навколо / наявний / колишній» | «відношення» -> «ставлення»",\n'
        '    "  * «попередити біль / конфлікт / проблему» -> «запобігти / уникнути»",',
        "add попередити rule to worker/src/uk_purity.js",
    )

    # 4. core/brain.py — Hook Gate, consistent «ти», zero fake Kahneman citations, 3 body slides + diverse visual_prompt + first_comment
    p = mark("core/brain.py")
    _replace_once(
        p,
        '  "carousel_slides": [\n'
        '    {{\n'
        '      "headline": "Slide headline in {brand.language} (max 7 words)",\n'
        '      "body": "2 crisp sentences explaining this slide\'s insight in {brand.language} (max 28 words)"\n'
        '    }}\n'
        '  ],',
        '  "carousel_slides": [\n'
        '    {{\n'
        '      "headline": "Slide headline in {brand.language} (max 6 words, everyday human tension — NO academic jargon)",\n'
        '      "body": "2 crisp sentences on «ти» explaining this slide\'s insight in {brand.language} (max 26 words, wrap ONE key 2-4 word phrase in **double asterisks**)",\n'
        '      "visual_prompt": "Unique atmospheric dark-noir English photo prompt for THIS slide (mix architectural spaces, light beams, rain on glass, symbolic objects, shadows — ZERO people or faces, NO repeated silhouettes, NO text/clocks)"\n'
        '    }}\n'
        '  ],\n'
        '  "first_comment": "Short polarizing pinned first comment in {brand.language} on «ти» (1-2 sentences inviting viewers to share their experience in comments)",',
        "add visual_prompt to carousel_slides and first_comment to brain.py schema",
    )
    _replace_once(
        p,
        '4. `carousel_slides` MUST have 5 to 6 slides (excluding cover) with punchy headlines and concrete body text for T2 carousel.',
        '4. `carousel_slides` MUST have EXACTLY 3 crisp body slides (making the 5-slide golden standard: Cover + 3 body + Final) with punchy everyday headlines, **bold gold** phrases, and 3 visually DIFFERENT `visual_prompt` scenes (zero cloned silhouettes!).',
        "standardize 3 body slides (5 total) in core/brain.py",
    )
    _replace_once(
        p,
        '6. No invented statistics, no fake studies, no unverified quotes.',
        '6. STRICT CITATION HONESTY & HOOK GATE: NEVER invent statistics or attach famous names (e.g., Kahneman & Tversky) to topics they did not study (Kahneman/Tversky studied decision/judgment biases, NOT romantic relationship dynamics; use Gottman/attachment science for relationships or describe the behavioral mechanism honestly without forced name-dropping). NEVER open `title` or `hook` with dry textbook terms ("когнітивне перевантаження", "префронтальна кора", "мовчазна витримка") — start with a vivid everyday phrase or sharp behavioral contrast. Keep consistent direct «ти» across ALL fields (NEVER jump between «ти» and «ви»!).',
        "add strict citation honesty, anti-academic hook gate, and «ти» rule in core/brain.py",
    )

    # 5. core/pipeline.py — Pillow-only fast thumbnail extraction for static PNG/JPG (no ffmpeg needed!)
    p = mark("core/pipeline.py")
    _replace_once(
        p,
        'def _extract_preview_thumb_b64(media_path: Path, out_dir: Path) -> str:\n'
        '    """Extracts a compact 360px JPEG cover thumbnail as base64 (<=45KB) for Vault preview cards."""\n'
        '    if not media_path or not media_path.is_file() or not shutil.which("ffmpeg"):\n'
        '        return ""\n'
        '    thumb_jpg = out_dir / "vault_preview_thumb.jpg"\n'
        '    ext = media_path.suffix.lower()\n'
        '    try:\n'
        '        if ext in (".png", ".jpg", ".jpeg", ".webp"):\n'
        '            cmd = [\n'
        '                "ffmpeg", "-y", "-i", str(media_path),\n'
        '                "-vf", "scale=360:-2", "-q:v", "6",\n'
        '                str(thumb_jpg),\n'
        '            ]\n'
        '            subprocess.run(cmd, check=True, capture_output=True, timeout=20)',
        'def _extract_preview_thumb_b64(media_path: Path, out_dir: Path) -> str:\n'
        '    """Extracts a compact 360px JPEG cover thumbnail as base64 (<=45KB) using Pillow for images (no ffmpeg needed)."""\n'
        '    if not media_path or not media_path.is_file():\n'
        '        return ""\n'
        '    thumb_jpg = out_dir / "vault_preview_thumb.jpg"\n'
        '    ext = media_path.suffix.lower()\n'
        '    try:\n'
        '        if ext in (".png", ".jpg", ".jpeg", ".webp"):\n'
        '            from PIL import Image\n'
        '            im = Image.open(media_path).convert("RGB")\n'
        '            im.thumbnail((360, 720), Image.Resampling.LANCZOS)\n'
        '            im.save(thumb_jpg, format="JPEG", quality=80, optimize=True)\n'
        '        elif not shutil.which("ffmpeg"):\n'
        '            return ""',
        "use Pillow directly in _extract_preview_thumb_b64 for images",
    )

    # 6. .github/workflows/stage1-vertical-slice.yml — timeout-minutes: 20 + skip apt-get ffmpeg for T1/T2
    p = mark(".github/workflows/stage1-vertical-slice.yml")
    _replace_once(
        p,
        'jobs:\n'
        '  render:\n'
        '    runs-on: ubuntu-latest',
        'jobs:\n'
        '  render:\n'
        '    runs-on: ubuntu-latest\n'
        '    timeout-minutes: 20',
        "add timeout-minutes: 20 to stage1-vertical-slice.yml",
    )
    _replace_once(
        p,
        '          case "$MODE" in\n'
        '            render|repair|remix_music|t5_assemble|full)\n'
        '              sudo apt-get update -qq\n'
        '              sudo apt-get install -y -qq ffmpeg fonts-dejavu-core\n'
        '              ;;\n'
        '          esac\n'
        '          case "$MODE" in\n'
        '            render|repair|full)\n'
        '              pip install -q pillow\n'
        '              ;;\n'
        '          esac\n'
        '          case "$MODE" in\n'
        '            render|repair|t5_assemble|full)\n'
        '              if [ "$TIER" != "t1" ] && [ "$TIER" != "t2" ]; then\n'
        '                pip install -q faster-whisper\n'
        '              fi\n'
        '              ;;\n'
        '          esac',
        '          case "$MODE" in\n'
        '            render|repair|remix_music|t5_assemble|full)\n'
        '              if [ "$TIER" != "t1" ] && [ "$TIER" != "t1_1" ] && [ "$TIER" != "t2" ] && [ "$TIER" != "t2_1" ] || [ "$MODE" = "remix_music" ] || [ "$MODE" = "t5_assemble" ]; then\n'
        '                sudo apt-get update -qq\n'
        '                sudo apt-get install -y -qq ffmpeg fonts-dejavu-core\n'
        '              fi\n'
        '              ;;\n'
        '          esac\n'
        '          case "$MODE" in\n'
        '            render|repair|full)\n'
        '              pip install -q pillow\n'
        '              ;;\n'
        '          esac\n'
        '          case "$MODE" in\n'
        '            render|repair|t5_assemble|full)\n'
        '              if [ "$TIER" != "t1" ] && [ "$TIER" != "t1_1" ] && [ "$TIER" != "t2" ] && [ "$TIER" != "t2_1" ]; then\n'
        '                pip install -q faster-whisper\n'
        '              fi\n'
        '              ;;\n'
        '          esac',
        "skip apt-get ffmpeg for static T1/T2 tiers to double render speed",
    )

    # 7. core/telegram_handoff.py — <blockquote expandable> captions + compact "🏛 Разбор ИИ" button
    p = mark("core/telegram_handoff.py")
    _replace_once(
        p,
        '    caption = (\n'
        '        f"🎬 [{brand_slug} • {tier}] {script.get(\'title\', \'Untitled\')}\\n\\n"\n'
        '        f"{tg_caption}\\n\\n"\n'
        '        f"⚙️ Preview • {qa_info[\'duration\']}s • {sub_mode}{voice_tag}{scene_tag}{music_tag}{drive_tag} • Job: {job_id}{repair_line}"\n'
        '    )\n'
        '    if len(caption) > 1000:\n'
        '        caption = caption[:997] + "..."\n\n'
        '    reply_markup = {\n'
        '        "inline_keyboard": [\n'
        '            [\n'
        '                {"text": "✅ Опубликовать", "callback_data": f"approve:{job_id}"},\n'
        '                {"text": "📅 В календарь", "callback_data": f"vault_sched_menu:{job_id}"},\n'
        '            ],\n'
        '            [\n'
        '                {"text": "🏛 Разбор агентов", "callback_data": f"ai_review:{job_id}"},\n'
        '                {"text": "📦 В хранилище", "callback_data": f"vault:{job_id}"},\n'
        '            ],\n'
        '            [\n'
        '                {"text": "🎛 Правки / Звук", "callback_data": f"edit_menu:{job_id}"},\n'
        '                {"text": "❌ Пропустить", "callback_data": f"skip:{job_id}"},\n'
        '            ],\n'
        '        ]\n'
        '    }\n\n'
        '    fields = {\n'
        '        "chat_id": str(chat_id),\n'
        '        "caption": caption,\n'
        '        "supports_streaming": "true",',
        '    tier_pretty = tier.replace("_", ".")\n'
        '    cap_block = f"\\n<blockquote expandable>{html.escape(tg_caption[:460])}</blockquote>" if tg_caption else ""\n'
        '    caption = (\n'
        '        f"🎬 <b>[{html.escape(tier_pretty)}] {html.escape(str(script.get(\'title\', \'Untitled\')))}</b>"\n'
        '        f"{cap_block}"\n'
        '        f"\\n⚙️ {qa_info[\'duration\']}s • {html.escape(str(sub_mode))}{html.escape(voice_tag)}{html.escape(scene_tag)}{html.escape(music_tag)}{html.escape(drive_tag)}{html.escape(repair_line)}"\n'
        '        f"\\n<code>{html.escape(brand_slug)} • {html.escape(job_id)}</code>"\n'
        '    )\n'
        '    if len(caption) > 1000:\n'
        '        caption = caption[:960] + "</blockquote>"\n\n'
        '    reply_markup = {\n'
        '        "inline_keyboard": [\n'
        '            [\n'
        '                {"text": "✅ Опубликовать", "callback_data": f"approve:{job_id}"},\n'
        '                {"text": "📅 В календарь", "callback_data": f"vault_sched_menu:{job_id}"},\n'
        '            ],\n'
        '            [\n'
        '                {"text": "🏛 Разбор ИИ", "callback_data": f"ai_review:{job_id}"},\n'
        '                {"text": "📦 В хранилище", "callback_data": f"vault:{job_id}"},\n'
        '            ],\n'
        '            [\n'
        '                {"text": "🎛 Правки / Звук", "callback_data": f"edit_menu:{job_id}"},\n'
        '                {"text": "❌ Пропустить", "callback_data": f"skip:{job_id}"},\n'
        '            ],\n'
        '        ]\n'
        '    }\n\n'
        '    fields = {\n'
        '        "chat_id": str(chat_id),\n'
        '        "caption": caption,\n'
        '        "parse_mode": "HTML",\n'
        '        "supports_streaming": "true",',
        "add <blockquote expandable> and 🏛 Разбор ИИ to send_video_for_approval",
    )
    _replace_once(
        p,
        '    caption = (\n'
        '        f"🖼 <b>[{html.escape(brand_slug)} • {tier_lbl}]</b> {html.escape(str(script.get(\'title\', \'Untitled\')))}\\n\\n"\n'
        '        f"{html.escape(tg_caption)}{drive_line}{repair_line}\\n\\n"\n'
        '        f"<code>Статика PNG (9:16 + 4:5) • Job: {html.escape(job_id)}</code>"\n'
        '    )\n'
        '    if len(caption) > 1000:\n'
        '        caption = caption[:997] + "..."\n'
        '    reply_markup = {\n'
        '        "inline_keyboard": [\n'
        '            [\n'
        '                {"text": "✅ Опубликовать", "callback_data": f"approve:{job_id}"},\n'
        '                {"text": "📅 В календарь", "callback_data": f"vault_sched_menu:{job_id}"},\n'
        '            ],\n'
        '            [\n'
        '                {"text": "🏛 Разбор агентов", "callback_data": f"ai_review:{job_id}"},\n'
        '                {"text": "📦 В хранилище", "callback_data": f"vault:{job_id}"},\n'
        '            ],',
        '    cap_block = f"\\n<blockquote expandable>{html.escape(tg_caption[:460])}</blockquote>" if tg_caption else ""\n'
        '    caption = (\n'
        '        f"🖼 <b>[{html.escape(tier_lbl)}] {html.escape(str(script.get(\'title\', \'Untitled\')))}</b>"\n'
        '        f"{cap_block}{drive_line}{repair_line}\\n"\n'
        '        f"<code>PNG 9:16 + 4:5 • {html.escape(job_id)}</code>"\n'
        '    )\n'
        '    if len(caption) > 1000:\n'
        '        caption = caption[:960] + "</blockquote>"\n'
        '    reply_markup = {\n'
        '        "inline_keyboard": [\n'
        '            [\n'
        '                {"text": "✅ Опубликовать", "callback_data": f"approve:{job_id}"},\n'
        '                {"text": "📅 В календарь", "callback_data": f"vault_sched_menu:{job_id}"},\n'
        '            ],\n'
        '            [\n'
        '                {"text": "🏛 Разбор ИИ", "callback_data": f"ai_review:{job_id}"},\n'
        '                {"text": "📦 В хранилище", "callback_data": f"vault:{job_id}"},\n'
        '            ],',
        "add <blockquote expandable> and 🏛 Разбор ИИ to send_photo_for_approval",
    )
    _replace_once(
        p,
        '    tg_caption = (script.get("telegram_caption") or script.get("caption") or "").strip()\n'
        '    send_media_group(bot_token, chat_id, slide_paths, caption=tg_caption)\n\n'
        '    tier_raw = str(qa_info.get("tier") or "t2").lower()\n'
        '    tier_lbl = "T2.1 + Фото" if tier_raw == "t2_1" else "T2 Карусель"\n'
        '    url_9x16 = str(qa_info.get("drive_url_9x16") or "")\n'
        '    url_4x5 = str(qa_info.get("drive_url_4x5") or qa_info.get("carousel_drive_url") or "")\n'
        '    links: list[str] = []\n'
        '    if url_9x16:\n'
        '        links.append(f\'<a href="{html.escape(url_9x16)}">9:16 (TikTok)</a>\')\n'
        '    if url_4x5:\n'
        '        links.append(f\'<a href="{html.escape(url_4x5)}">4:5 (IG/YT)</a>\')\n'
        '    drive_line = f"\\n📁 Папки на Drive: {\' · \'.join(links)}" if links else ""\n'
        '    repair_note = str(qa_info.get("repair_applied_summary") or "").strip()\n'
        '    repair_line = f"\\n🔧 <b>Правки:</b> {html.escape(repair_note)}" if repair_note else ""\n'
        '    msg = (\n'
        '        f"🎠 <b>{tier_lbl} готова</b> ({len(slide_paths)} слайдов)\\n"\n'
        '        f"<b>{html.escape(str(script.get(\'title\') or \'\'))}</b>{drive_line}{repair_line}\\n\\n"\n'
        '        f"<i>Авто: Telegram (альбом 4:5) + Threads (карусель 4:5). Вручную: TikTok 9:16, IG 4:5, X обложка.</i>\\n"\n'
        '        f"<code>[{html.escape(brand_slug)} • Job: {html.escape(job_id)}]</code>"\n'
        '    )\n'
        '    reply_markup = {\n'
        '        "inline_keyboard": [\n'
        '            [\n'
        '                {"text": "✅ Опубликовать", "callback_data": f"approve:{job_id}"},\n'
        '                {"text": "📅 В календарь", "callback_data": f"vault_sched_menu:{job_id}"},\n'
        '            ],\n'
        '            [\n'
        '                {"text": "🏛 Разбор агентов", "callback_data": f"ai_review:{job_id}"},\n'
        '                {"text": "📦 В хранилище", "callback_data": f"vault:{job_id}"},\n'
        '            ],',
        '    tg_caption = (script.get("telegram_caption") or script.get("caption") or "").strip()\n'
        '    send_media_group(bot_token, chat_id, slide_paths, caption="")\n\n'
        '    tier_raw = str(qa_info.get("tier") or "t2").lower()\n'
        '    tier_lbl = "T2.1 + Фото" if tier_raw == "t2_1" else "T2 Карусель"\n'
        '    url_9x16 = str(qa_info.get("drive_url_9x16") or "")\n'
        '    url_4x5 = str(qa_info.get("drive_url_4x5") or qa_info.get("carousel_drive_url") or "")\n'
        '    links: list[str] = []\n'
        '    if url_9x16:\n'
        '        links.append(f\'<a href="{html.escape(url_9x16)}">9:16 (TikTok)</a>\')\n'
        '    if url_4x5:\n'
        '        links.append(f\'<a href="{html.escape(url_4x5)}">4:5 (IG/YT)</a>\')\n'
        '    drive_line = f"\\n📁 Папки на Drive: {\' · \'.join(links)}" if links else ""\n'
        '    repair_note = str(qa_info.get("repair_applied_summary") or "").strip()\n'
        '    repair_line = f"\\n🔧 <b>Правки:</b> {html.escape(repair_note)}" if repair_note else ""\n'
        '    cap_block = f"\\n<blockquote expandable>{html.escape(tg_caption[:520])}</blockquote>" if tg_caption else ""\n'
        '    msg = (\n'
        '        f"🎠 <b>[{tier_lbl}] {html.escape(str(script.get(\'title\') or \'\'))}</b> ({len(slide_paths)} сл.)"\n'
        '        f"{cap_block}{drive_line}{repair_line}\\n"\n'
        '        f"<i>Авто: TG + Threads (4:5). Вручную: TT 9:16 · IG 4:5 · X обложка · YT Допис 1×/2 нед.</i>\\n"\n'
        '        f"<code>{html.escape(brand_slug)} • {html.escape(job_id)}</code>"\n'
        '    )\n'
        '    reply_markup = {\n'
        '        "inline_keyboard": [\n'
        '            [\n'
        '                {"text": "✅ Опубликовать", "callback_data": f"approve:{job_id}"},\n'
        '                {"text": "📅 В календарь", "callback_data": f"vault_sched_menu:{job_id}"},\n'
        '            ],\n'
        '            [\n'
        '                {"text": "🏛 Разбор ИИ", "callback_data": f"ai_review:{job_id}"},\n'
        '                {"text": "📦 В хранилище", "callback_data": f"vault:{job_id}"},\n'
        '            ],',
        "move carousel caption into <blockquote expandable> control card and shorten button to 🏛 Разбор ИИ",
    )

    # 8. worker/src/pitch.js — 🏛 Разбор ИИ + anti-academic direct «ти» pitch prompt
    p = mark("worker/src/pitch.js")
    _replace_once(
        p,
        '{ text: "🏛 Разбор агентов", callback_data: `ai_review:${jobId}` },',
        '{ text: "🏛 Разбор ИИ", callback_data: `ai_review:${jobId}` },',
        "shorten 🏛 Разбор агентов -> 🏛 Разбор ИИ in worker/src/pitch.js",
    )
    _replace_once(
        p,
        '    `  "title": "Compelling short title in ${lang} (max 52 chars)",`,',
        '    `  "title": "Punchy everyday title in ${lang} on «ти» (max 52 chars, ZERO academic terms like когнітивне перевантаження / префронтальна кора)",`,',
        "enforce anti-academic everyday title on «ти» in worker/src/pitch.js",
    )
    _replace_once(
        p,
        '    `  "research_basis": "1-2 sentences in ${lang} naming the real verifiable source, mechanism, or study backing this topic",`,',
        '    `  "research_basis": "1-2 sentences in ${lang} naming ONLY a genuinely matching real study/mechanism (NEVER falsely cite Kahneman & Tversky for relationship topics)",`,',
        "enforce honest citation basis in worker/src/pitch.js",
    )

    # 9. worker/src/vault.js — T1.1/T2.1 awareness, clean badges, human titles instead of raw Job IDs
    p = mark("worker/src/vault.js")
    _replace_once(
        p,
        'function tierEmoji(tier) {\n'
        '  const t = String(tier || "t4").toLowerCase();\n'
        '  if (t === "t2") return "🎠";\n'
        '  if (t === "t1") return "🃏";\n'
        '  if (t === "t5") return "🔥";\n'
        '  return "🎬";\n'
        '}\n\n'
        'function driveLinkLabel(tier) {\n'
        '  const t = String(tier || "t4").toLowerCase();\n'
        '  if (t === "t2") return "Открыть слайды на Google Drive";\n'
        '  if (t === "t1") return "Открыть карточку на Google Drive";\n'
        '  return "Открыть видео на Google Drive";\n'
        '}',
        'function prettyTier(tier) {\n'
        '  return String(tier || "t4").toUpperCase().replace("_", ".");\n'
        '}\n\n'
        'function tierEmoji(tier) {\n'
        '  const t = String(tier || "t4").toLowerCase();\n'
        '  if (t === "t2" || t === "t2_1") return "🎠";\n'
        '  if (t === "t1" || t === "t1_1") return "🖼";\n'
        '  if (t === "t5") return "🔥";\n'
        '  return "🎬";\n'
        '}\n\n'
        'function driveLinkLabel(tier) {\n'
        '  const t = String(tier || "t4").toLowerCase();\n'
        '  if (t === "t2" || t === "t2_1") return "Открыть слайды на Google Drive";\n'
        '  if (t === "t1" || t === "t1_1") return "Открыть PNG (9:16 + 4:5) на Google Drive";\n'
        '  return "Открыть видео на Google Drive";\n'
        '}',
        "add prettyTier and T1.1/T2.1 support in worker/src/vault.js",
    )
    _replace_once(
        p,
        '      inline_keyboard: [\n'
        '        [\n'
        '          { text: "🃏 T1 Карточка", callback_data: `tier_t1:${j.job_id}` },\n'
        '          { text: "🎠 T2 Карусель", callback_data: `tier_t2:${j.job_id}` },\n'
        '        ],\n'
        '        [\n'
        '          { text: "🎞 T4 Монтаж", callback_data: `tier_t4:${j.job_id}` },\n'
        '          { text: "🔥 T5 Flow", callback_data: `tier_t5:${j.job_id}` },\n'
        '        ],',
        '      inline_keyboard: [\n'
        '        [\n'
        '          { text: "🖼 T1 Карточка", callback_data: `tier_t1:${j.job_id}` },\n'
        '          { text: "🌑 T1.1 + Фото", callback_data: `tier_t1_1:${j.job_id}` },\n'
        '        ],\n'
        '        [\n'
        '          { text: "🎠 T2 Карусель", callback_data: `tier_t2:${j.job_id}` },\n'
        '          { text: "🌌 T2.1 + Фото", callback_data: `tier_t2_1:${j.job_id}` },\n'
        '        ],\n'
        '        [\n'
        '          { text: "🎬 T3 Мини-фильм", callback_data: `tier_t3:${j.job_id}` },\n'
        '          { text: "🎭 T4 Диалог", callback_data: `tier_t4:${j.job_id}` },\n'
        '          { text: "🔥 T5", callback_data: `tier_t5:${j.job_id}` },\n'
        '        ],',
        "upgrade sendSingleIdeaCard buttons for T1.1/T2.1/T3/T4/T5",
    )
    _replace_once(
        p,
        '    let jobMeta = {};\n'
        '    try { jobMeta = JSON.parse(targetJob?.video_meta_json || \'{}\'); } catch {}\n'
        '    const jobTier = String(jobMeta.tier || \'t4\').toLowerCase();\n'
        '    const spreadLabel =\n'
        '      jobTier === \'t2\' ? \'🌐 Авто-раскладка (TT + IG)\' :\n'
        '      jobTier === \'t1\' ? \'🌐 Авто-раскладка (IG + TG + X)\' :\n'
        '      \'🌐 Авто-раскладка (YT → TT → IG)\';',
        '    let jobMeta = {};\n'
        '    let jobScript = {};\n'
        '    try { jobMeta = JSON.parse(targetJob?.video_meta_json || \'{}\'); } catch {}\n'
        '    try { jobScript = JSON.parse(targetJob?.script_json || \'{}\'); } catch {}\n'
        '    const jobTier = String(jobMeta.tier || \'t3\').toLowerCase();\n'
        '    const jobTitle = shortBtnTitle(jobScript.title || targetJob?.topic || jobId, 44);\n'
        '    const spreadLabel =\n'
        '      (jobTier === \'t2\' || jobTier === \'t2_1\') ? \'🌐 Авто-раскладка (TG·TH + TT·IG·X)\' :\n'
        '      (jobTier === \'t1\' || jobTier === \'t1_1\') ? \'🌐 Авто-раскладка (TG·TH + TT·IG·X·YT)\' :\n'
        '      \'🌐 Авто-раскладка (YT → TT → IG → TG)\';',
        "fix spreadLabel and human title for T1/T1.1 & T2/T2.1 in vault_sched_menu",
    )
    _replace_once(
        p,
        '    const hintLines = [\n'
        '      `⏰ Выбери время публикации (${escapeHtml(schedCfg.tzLabel)}) для <code>${escapeHtml(jobId)}</code>`,',
        '    const hintLines = [\n'
        '      `⏰ <b>[${escapeHtml(prettyTier(jobTier))}] ${escapeHtml(jobTitle)}</b>`,\n'
        '      `Выбери раскладку или время (${escapeHtml(schedCfg.tzLabel)}):`,',
        "replace raw jobId with clean tier + title in vault_sched_menu",
    )
    _replace_once(
        p,
        '    const tierLow = String(meta.tier || "").toLowerCase();\n'
        '    const itemNoun = tierLow === "t2" ? "Карусель" : tierLow === "t1" ? "Карточка" : "Ролик";\n'
        '    const itemVerb = tierLow === "t2" || tierLow === "t1" ? "запланирована" : "запланирован";',
        '    const tierLow = String(meta.tier || "").toLowerCase();\n'
        '    const isCar = tierLow === "t2" || tierLow === "t2_1";\n'
        '    const isCard = tierLow === "t1" || tierLow === "t1_1";\n'
        '    const itemNoun = isCar ? "Карусель" : isCard ? "Карточка" : "Видео";\n'
        '    const itemVerb = (isCar || isCard) ? "запланирована" : "запланировано";',
        "fix Russian gender/noun for T1.1/T2.1 in vault_sched_set",
    )

    # 10. worker/src/calendar.js — Stage 2.3 Smart Calendar 2.0 + Exact Asset Routing + Ideal 5-Min Reminders + Free-Flow T0
    p = mark("worker/src/calendar.js")
    _replace_once(
        p,
        'export const PLATFORMS = {\n'
        '  youtube: { icon: "📺", name: "YouTube", short: "YT", formats: ["shorts", "post", "long"] },\n'
        '  tiktok: { icon: "🎵", name: "TikTok", short: "TT", formats: ["video", "carousel", "stories"] },\n'
        '  instagram: { icon: "📸", name: "Instagram", short: "IG", formats: ["reels", "carousel", "post", "stories"] },\n'
        '  x: { icon: "𝕏", name: "X", short: "X", formats: ["text", "video", "carousel"] },\n'
        '  telegram: { icon: "💬", name: "Telegram", short: "TG", formats: ["post", "video", "carousel"] },\n'
        '  threads: { icon: "🧵", name: "Threads", short: "TH", formats: ["text"] },\n'
        '};\n\n'
        'export const FORMAT_LABELS = {\n'
        '  shorts: "Shorts",\n'
        '  long: "Длинное видео",\n'
        '  video: "Видео",\n'
        '  reels: "Reels",\n'
        '  carousel: "Карусель",\n'
        '  stories: "Сторис",\n'
        '  post: "Пост",\n'
        '  text: "Текст",\n'
        '};\n\n'
        'const DOW_LABELS = ["", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];\n\n'
        'const TEMPLATE_VERSION = 6;',
        'export const PLATFORMS = {\n'
        '  youtube: { icon: "📺", name: "YouTube", short: "YT", formats: ["shorts", "post", "long"] },\n'
        '  tiktok: { icon: "🎵", name: "TikTok", short: "TT", formats: ["video", "photo", "carousel", "stories"] },\n'
        '  instagram: { icon: "📸", name: "Instagram", short: "IG", formats: ["reels", "carousel", "post", "stories"] },\n'
        '  x: { icon: "𝕏", name: "X", short: "X", formats: ["text", "image", "thread", "video"] },\n'
        '  telegram: { icon: "💬", name: "Telegram", short: "TG", formats: ["post", "photo", "carousel", "video"] },\n'
        '  threads: { icon: "🧵", name: "Threads", short: "TH", formats: ["text", "image", "carousel"] },\n'
        '};\n\n'
        'export const FORMAT_LABELS = {\n'
        '  shorts: "Shorts",\n'
        '  long: "Длинное видео",\n'
        '  video: "Видео",\n'
        '  photo: "Фото / 8с",\n'
        '  image: "Фото 4:5",\n'
        '  thread: "Обложка + тред",\n'
        '  reels: "Reels",\n'
        '  carousel: "Карусель",\n'
        '  stories: "Сторис",\n'
        '  post: "Допис / Пост",\n'
        '  text: "Текст (T0)",\n'
        '};\n\n'
        'const DOW_LABELS = ["", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];\n\n'
        'const TEMPLATE_VERSION = 7;\n\n'
        'function prettyTier(tier) {\n'
        '  return String(tier || "t3").toUpperCase().replace("_", ".");\n'
        '}\n\n'
        'function isStaticTier(tier) {\n'
        '  const t = String(tier || "").toLowerCase();\n'
        '  return t === "t1" || t === "t1_1";\n'
        '}\n\n'
        'function isCarouselTier(tier) {\n'
        '  const t = String(tier || "").toLowerCase();\n'
        '  return t === "t2" || t === "t2_1";\n'
        '}\n\n'
        'export function resolveAssetForSlot(meta = {}, platform = "", format = "") {\n'
        '  const tier = String(meta.tier || "t3").toLowerCase();\n'
        '  const p = String(platform || "").toLowerCase();\n'
        '  const f = String(format || "").toLowerCase();\n'
        '  if (isStaticTier(tier)) {\n'
        '    if (p === "tiktok" || (p === "instagram" && (f === "reels" || f === "stories"))) {\n'
        '      return { url: String(meta.drive_url_9x16 || meta.drive_url || ""), label: "Оригинал 9:16 PNG (TikTok / Reels / Stories)" };\n'
        '    }\n'
        '    return { url: String(meta.drive_url_4x5 || meta.drive_url || ""), label: "Оригинал 4:5 PNG (IG Пост / X / YT Допис)", publicUrl: String(meta.public_url_4x5 || "") };\n'
        '  }\n'
        '  if (isCarouselTier(tier)) {\n'
        '    if (p === "tiktok") {\n'
        '      return { url: String(meta.drive_url_9x16 || meta.carousel_drive_url || meta.drive_url || ""), label: "Папка слайдов 9:16 (TikTok Photo)" };\n'
        '    }\n'
        '    if (p === "x") {\n'
        '      return { url: String(meta.cover_4x5_url || meta.drive_url_4x5 || meta.drive_url || ""), label: "Обложка 4:5 (для X-треда)" };\n'
        '    }\n'
        '    return {\n'
        '      url: String(meta.drive_url_4x5 || meta.carousel_drive_url || meta.drive_url || ""),\n'
        '      label: p === "youtube" ? "Папка слайдов 4:5 (YouTube Допис, 5 шт.)" : "Папка слайдов 4:5 (IG / TG / Threads)",\n'
        '      publicUrls: Array.isArray(meta.public_urls_4x5) ? meta.public_urls_4x5 : [],\n'
        '    };\n'
        '  }\n'
        '  if (p === "tiktok" || (p === "instagram" && f === "reels")) {\n'
        '    const cleanUrl = String(meta.tiktok_drive_url || "");\n'
        '    if (cleanUrl) return { url: cleanUrl, label: "Clean MP4 9:16 (без музыки — под трендовый звук)" };\n'
        '  }\n'
        '  return { url: String(meta.drive_url || meta.tiktok_drive_url || ""), label: "Master MP4 9:16 (голос + музыка + SFX)" };\n'
        '}',
        "upgrade PLATFORMS, FORMAT_LABELS, TEMPLATE_VERSION=7, and add resolveAssetForSlot in calendar.js",
    )
    _replace_once(
        p,
        'function formatSlotTag(platform, format) {\n'
        '  const p = PLATFORMS[platform] || { icon: "📌", name: platform, short: platform.toUpperCase() };\n'
        '  const f = FORMAT_LABELS[format] || format;\n'
        '  return `${p.icon} ${p.short} ${f}`;\n'
        '}',
        'function formatSlotTag(platform, format) {\n'
        '  const p = PLATFORMS[platform] || { icon: "📌", name: platform, short: platform.toUpperCase() };\n'
        '  let f = FORMAT_LABELS[format] || format;\n'
        '  if (platform === "youtube" && format === "post") f = "Допис";\n'
        '  else if (platform === "instagram" && format === "post") f = "Пост 4:5";\n'
        '  else if (platform === "telegram" && format === "post") f = "Пост";\n'
        '  return `${p.icon} ${p.short} ${f}`;\n'
        '}',
        "make formatSlotTag show exact platform-native labels (YT Допис / IG Пост 4:5 / TG Пост)",
    )
    _replace_once(
        p,
        '  const tier = String(meta.tier || "t4").toLowerCase();\n'
        '  const title = String(script.title || j.topic || j.job_id).trim();\n'
        '  const driveUrl = String(meta.drive_url || meta.tiktok_drive_url || "").trim();\n'
        '  let mPlat = "youtube";\n'
        '  let mFmt = "shorts";\n'
        '  let mBody = "";\n'
        '  let mExtra = "";\n'
        '  if (tier === "t2") {\n'
        '    mPlat = "tiktok";\n'
        '    mFmt = "carousel";\n'
        '    const ttTags = Array.isArray(script.tiktok_hashtags) ? script.tiktok_hashtags.slice(0, 5).join(" ") : "";\n'
        '    mBody = [String(script.tiktok_seo_caption || script.caption || title).trim(), ttTags].filter(Boolean).join("\\n");\n'
        '  } else if (tier === "t1") {\n'
        '    mPlat = "telegram";\n'
        '    mFmt = "post";\n'
        '    mBody = String(script.telegram_caption || script.youtube_description || title).trim();\n'
        '  } else {',
        '  const tier = String(meta.tier || "t3").toLowerCase();\n'
        '  const title = String(script.title || j.topic || j.job_id).trim();\n'
        '  let mPlat = "youtube";\n'
        '  let mFmt = "shorts";\n'
        '  let mBody = "";\n'
        '  let mExtra = "";\n'
        '  if (isCarouselTier(tier)) {\n'
        '    mPlat = "tiktok";\n'
        '    mFmt = "carousel";\n'
        '    const ttTags = Array.isArray(script.tiktok_hashtags) ? script.tiktok_hashtags.slice(0, 5).join(" ") : "";\n'
        '    mBody = [String(script.tiktok_seo_caption || script.caption || title).trim(), ttTags].filter(Boolean).join("\\n\\n");\n'
        '    mExtra = String(script.first_comment || "").trim();\n'
        '  } else if (isStaticTier(tier)) {\n'
        '    mPlat = "tiktok";\n'
        '    mFmt = "photo";\n'
        '    const ttTags = Array.isArray(script.tiktok_hashtags) ? script.tiktok_hashtags.slice(0, 5).join(" ") : "";\n'
        '    mBody = [String(script.tiktok_seo_caption || script.caption || title).trim(), ttTags].filter(Boolean).join("\\n\\n");\n'
        '    mExtra = String(script.first_comment || "").trim();\n'
        '  } else {\n'
        '    const _dummy = 0;',
        "update bindScheduledJobToCalendar for T1/T1.1 and T2/T2.1 exact formats",
    )
    _replace_once(
        p,
        '    const _dummy = 0;\n'
        '    const ytTitleRaw = String(script.youtube_title || title).trim();\n'
        '    mBody = /#shorts\\b/i.test(ytTitleRaw) ? ytTitleRaw : `${ytTitleRaw} #shorts`;\n'
        '    mExtra = String(script.youtube_description || script.tiktok_seo_caption || "").trim();\n'
        '  }',
        '    const ytTitleRaw = String(script.youtube_title || title).trim();\n'
        '    mBody = /#shorts\\b/i.test(ytTitleRaw) ? ytTitleRaw : `${ytTitleRaw} #shorts`;\n'
        '    mExtra = String(script.youtube_description || script.tiktok_seo_caption || "").trim();\n'
        '  }\n'
        '  const driveUrl = resolveAssetForSlot(meta, mPlat, mFmt).url || String(meta.drive_url || meta.tiktok_drive_url || "").trim();',
        "resolve exact aspect/audio driveUrl in bindScheduledJobToCalendar",
    )
    _replace_once(
        p,
        '  if (curVer < TEMPLATE_VERSION) {',
        '  if (curVer < 7) {\n'
        '    // v6.1.0: clean up any T1/T1.1 or T2/T2.1 non-published slots accidentally placed in video slots (including IG Reels for carousels)\n'
        '    const badV6 = await env.DB.prepare(\n'
        '      `SELECT cs.slot_id, cs.format, j.video_meta_json\n'
        '       FROM calendar_slots cs JOIN jobs j ON cs.job_id = j.job_id\n'
        '       WHERE cs.brand_slug = ? AND cs.status != \'published\'\n'
        '         AND cs.format IN (\'shorts\', \'video\', \'reels\') AND cs.job_id != \'\'`\n'
        '    ).bind(brandSlug).all().catch(() => ({ results: [] }));\n'
        '    for (const row of badV6?.results || []) {\n'
        '      let m = {};\n'
        '      try { m = JSON.parse(row.video_meta_json || "{}"); } catch {}\n'
        '      const badForStatic = isStaticTier(m.tier) && (row.format === "shorts" || row.format === "video");\n'
        '      const badForCarousel = isCarouselTier(m.tier) && (row.format === "shorts" || row.format === "video" || row.format === "reels");\n'
        '      if (badForStatic || badForCarousel) {\n'
        '        await env.DB.prepare(`DELETE FROM calendar_slots WHERE slot_id = ?`).bind(row.slot_id).run();\n'
        '      }\n'
        '    }\n'
        '  }\n'
        '  if (curVer < TEMPLATE_VERSION) {',
        "add v6.1.0 curVer < 7 cleanup for static/carousel jobs misplaced in YT Shorts/TT Video/IG Reels",
    )
    _replace_once(
        p,
        '    "threads/text": `Write ONE conversational, reply-provoking Threads post in ${lang}. STRICTLY <= 460 characters total including spaces and line breaks (hard limit 500). Strong opening hook, crisp relatable insight, closing question that sparks discussion. No hashtag spam, no links.`,',
        '    "threads/text": `Write ONE conversational, reply-provoking T0 Threads post in ${lang} consistently addressing the reader on «ти». STRICTLY <= 460 characters total. Open with a sharp recognizable everyday phrase or tension (ZERO academic jargon), deliver 1 concrete insight, end with a polarizing discussion question. Max 0-1 hashtags, no links.`,',
        "tighten T0 Threads post prompt for direct «ти» and anti-academic hook",
    )
    _replace_once(
        p,
        '      const tier = String(m.tier || "t4").toLowerCase();\n'
        '      if (slotIsVideo) {\n'
        '        if (s.platform === "instagram" && s.format === "reels") return tier !== "t2";\n'
        '        return tier !== "t1" && tier !== "t2";\n'
        '      }\n'
        '      if (slotIsCarousel) return tier === "t2";\n'
        '      if (slotIsPost || slotIsStories) return tier === "t1";',
        '      const tier = String(m.tier || "t3").toLowerCase();\n'
        '      if (slotIsVideo) {\n'
        '        if (s.platform === "instagram" && s.format === "reels") return !isCarouselTier(tier);\n'
        '        return !isStaticTier(tier) && !isCarouselTier(tier);\n'
        '      }\n'
        '      if (slotIsCarousel) return isCarouselTier(tier);\n'
        '      if (slotIsPost || slotIsStories) return isStaticTier(tier);',
        "make cal_pick_vid Cross-Post Radar recognize T1.1 and T2.1",
    )
    _replace_once(
        p,
        '        const driveUrl = String(meta.drive_url || meta.tiktok_drive_url || "").trim();\n'
        '        const gen = await generateSlotContent(env, brandSlug, s, j);',
        '        const driveUrl = resolveAssetForSlot(meta, s.platform, s.format).url || String(meta.drive_url || meta.tiktok_drive_url || "").trim();\n'
        '        const gen = await generateSlotContent(env, brandSlug, s, j);',
        "use resolveAssetForSlot inside cal_attach",
    )

    # Upgrade runCalendarReminders: Threads IMAGE/CAROUSEL + Telegram Photo/Album auto-publish + Ideal 5-Min Manual Reminders
    _replace_regex_once(
        p,
        r'    if \(s\.platform === "telegram" && s\.format === "post" && tgAuto && s\.body_text\) \{[\s\S]*?    const kp = getKyivParts\(new Date\(s\.scheduled_utc\)\);',
        '    let linkedJobMeta = {};\n'
        '    let linkedJobScript = {};\n'
        '    if (s.job_id) {\n'
        '      try {\n'
        '        const jr = await env.DB.prepare(`SELECT script_json, video_meta_json FROM jobs WHERE job_id = ?`).bind(s.job_id).first();\n'
        '        if (jr?.video_meta_json) linkedJobMeta = JSON.parse(jr.video_meta_json);\n'
        '        if (jr?.script_json) linkedJobScript = JSON.parse(jr.script_json);\n'
        '      } catch {}\n'
        '    }\n\n'
        '    // 100% AUTO: Telegram (T0 text post, T1/T1.1 4:5 photo, T2/T2.1 4:5 carousel album)\n'
        '    if (s.platform === "telegram" && (s.format === "post" || s.format === "photo" || s.format === "carousel") && tgAuto && s.body_text) {\n'
        '      const schedMs = Date.parse(s.scheduled_utc);\n'
        '      if (!Number.isNaN(schedMs) && schedMs > nowMs + 60_000) {\n'
        '        continue;\n'
        '      }\n'
        '      const tgCfg = await getTelegramChannelConfig(env, s.brand_slug);\n'
        '      if (!tgCfg?.chat_id) {\n'
        '        autoFailReason = "не задан TG-канал (/set_tg_channel)";\n'
        '      } else {\n'
        '        const claim = await env.DB.prepare(\n'
        '          `UPDATE calendar_slots SET status = \'publishing\', updated_at = datetime(\'now\') WHERE slot_id = ? AND status = \'ready\'`\n'
        '        ).bind(s.slot_id).run();\n'
        '        if (!(claim?.meta?.changes > 0)) continue;\n'
        '        let postRes = null;\n'
        '        if (s.format === "carousel" && Array.isArray(linkedJobMeta.public_urls_4x5) && linkedJobMeta.public_urls_4x5.length >= 2) {\n'
        '          const mediaArr = linkedJobMeta.public_urls_4x5.slice(0, 10).map((u, idx) => ({\n'
        '            type: "photo",\n'
        '            media: u,\n'
        '            ...(idx === 0 ? { caption: sanitizeTelegramHtml(s.body_text).slice(0, 1000), parse_mode: "HTML" } : {}),\n'
        '          }));\n'
        '          postRes = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMediaGroup", { chat_id: String(tgCfg.chat_id), media: mediaArr });\n'
        '        } else if (s.format === "photo" && linkedJobMeta.public_url_4x5) {\n'
        '          postRes = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendPhoto", {\n'
        '            chat_id: String(tgCfg.chat_id),\n'
        '            photo: String(linkedJobMeta.public_url_4x5),\n'
        '            caption: sanitizeTelegramHtml(s.body_text).slice(0, 1000),\n'
        '            parse_mode: "HTML",\n'
        '          });\n'
        '        } else {\n'
        '          postRes = await publishTelegramChannelPost(env, tgCfg.chat_id, s.body_text, s.extra_text);\n'
        '        }\n'
        '        if (postRes?.ok) {\n'
        '          await env.DB.prepare(\n'
        '            `UPDATE calendar_slots SET status = \'published\', reminder_sent = 1, updated_at = datetime(\'now\') WHERE slot_id = ?`\n'
        '          ).bind(s.slot_id).run();\n'
        '          if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id);\n'
        '          await sendText(\n'
        '            env.TELEGRAM_BOT_TOKEN,\n'
        '            String(env.TELEGRAM_CHAT_ID),\n'
        '            `✅ Опубликовано автоматически: ${formatSlotTag(s.platform, s.format)} · ${s.title || s.slot_id}`\n'
        '          );\n'
        '          continue;\n'
        '        }\n'
        '        await env.DB.prepare(\n'
        '          `UPDATE calendar_slots SET status = \'ready\', updated_at = datetime(\'now\') WHERE slot_id = ? AND status = \'publishing\'`\n'
        '        ).bind(s.slot_id).run();\n'
        '        autoFailReason = String(postRes?.description || "ошибка API Telegram");\n'
        '      }\n'
        '    }\n\n'
        '    // 100% AUTO: Threads (T0 text, T1/T1.1 4:5 IMAGE, T2/T2.1 4:5 CAROUSEL)\n'
        '    if (s.platform === "threads" && thAuto && s.body_text) {\n'
        '      const schedMs = Date.parse(s.scheduled_utc);\n'
        '      if (!Number.isNaN(schedMs) && schedMs > nowMs + 60_000) {\n'
        '        continue;\n'
        '      }\n'
        '      const claim = await env.DB.prepare(\n'
        '        `UPDATE calendar_slots SET status = \'publishing\', updated_at = datetime(\'now\') WHERE slot_id = ? AND status = \'ready\'`\n'
        '      ).bind(s.slot_id).run();\n'
        '      if (!(claim?.meta?.changes > 0)) continue;\n'
        '      const thPayload = { text: s.body_text };\n'
        '      if (s.format === "carousel" && Array.isArray(linkedJobMeta.public_urls_4x5) && linkedJobMeta.public_urls_4x5.length >= 2) {\n'
        '        thPayload.imageUrls = linkedJobMeta.public_urls_4x5;\n'
        '      } else if (s.format === "image" && linkedJobMeta.public_url_4x5) {\n'
        '        thPayload.imageUrl = String(linkedJobMeta.public_url_4x5);\n'
        '      }\n'
        '      const thRes = await publishThreadsPost(env, s.brand_slug, thPayload);\n'
        '      if (thRes?.ok) {\n'
        '        await env.DB.prepare(\n'
        '          `UPDATE calendar_slots SET status = \'published\', reminder_sent = 1, updated_at = datetime(\'now\') WHERE slot_id = ?`\n'
        '        ).bind(s.slot_id).run();\n'
        '        if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id);\n'
        '        await sendText(\n'
        '          env.TELEGRAM_BOT_TOKEN,\n'
        '          String(env.TELEGRAM_CHAT_ID),\n'
        '          `✅ Опубликовано автоматически: ${formatSlotTag(s.platform, s.format)} · ${s.title || s.slot_id}`\n'
        '        );\n'
        '        continue;\n'
        '      }\n'
        '      await env.DB.prepare(\n'
        '        `UPDATE calendar_slots SET status = \'ready\', updated_at = datetime(\'now\') WHERE slot_id = ? AND status = \'publishing\'`\n'
        '      ).bind(s.slot_id).run();\n'
        '      autoFailReason = String(thRes?.error || "ошибка Threads API");\n'
        '    }\n\n'
        '    const kp = getKyivParts(new Date(s.scheduled_utc));',
        "upgrade runCalendarReminders with TG 4:5 photo/album + Threads IMAGE/CAROUSEL auto-publish",
    )

    _replace_regex_once(
        p,
        r'    let step = 1;\n    if \(s\.drive_url\) \{[\s\S]*?    const steps = checklistMap\[effectiveChkKey\];',
        '    const assetInfo = s.job_id && Object.keys(linkedJobMeta).length\n'
        '      ? resolveAssetForSlot(linkedJobMeta, s.platform, s.format)\n'
        '      : { url: String(s.drive_url || ""), label: s.format === "carousel" ? "Папка со слайдами" : "Файл на Google Диске" };\n'
        '    const effDriveUrl = assetInfo.url || String(s.drive_url || "");\n\n'
        '    let step = 1;\n'
        '    if (effDriveUrl) {\n'
        '      lines.push("", `<b>${step}. 📁 Файл (Google Drive):</b> <a href="${escapeHtml(effDriveUrl)}">${escapeHtml(assetInfo.label)}</a>`);\n'
        '      step += 1;\n'
        '    }\n\n'
        '    const needsSeparateTitle = s.platform === "youtube" && (s.format === "shorts" || s.format === "long");\n'
        '    if (s.body_text) {\n'
        '      let bodyLabel = "📝 Описание + хэштеги (1 тап — копировать):";\n'
        '      if (needsSeparateTitle) bodyLabel = "📋 Заголовок YouTube (1 тап — копировать):";\n'
        '      else if (s.platform === "youtube" && s.format === "post") bodyLabel = "📋 Текст для YouTube Допис (1 тап — копировать):";\n'
        '      else if (s.platform === "x" && s.format === "thread") bodyLabel = "📋 Тред для X (1 тап — копировать):";\n'
        '      else if (s.platform === "x") bodyLabel = "📋 Пост X (1 тап — копировать):";\n'
        '      else if (s.platform === "threads") bodyLabel = "📋 Пост Threads (1 тап — копировать):";\n'
        '      else if (s.platform === "telegram") bodyLabel = "📋 Пост Telegram (1 тап — копировать):";\n'
        '      else if (s.format === "stories") bodyLabel = "📋 Текст / стикер для Сторис (1 тап — копировать):";\n'
        '      lines.push("", `<b>${step}. ${bodyLabel}</b>`, `<code>${escapeHtml(s.body_text.slice(0, 1400))}</code>`);\n'
        '      step += 1;\n'
        '    }\n\n'
        '    const firstCommentFallback = String(linkedJobScript.first_comment || "").trim();\n'
        '    const extraOut = String(s.extra_text || "").trim() || (!needsSeparateTitle ? firstCommentFallback : "");\n'
        '    if (extraOut) {\n'
        '      const exLabel = needsSeparateTitle\n'
        '        ? "📝 Описание + хэштеги YouTube (1 тап — копировать):"\n'
        '        : "💬 1-й закреплённый комментарий (1 тап — копировать):";\n'
        '      lines.push("", `<b>${step}. ${exLabel}</b>`, `<code>${escapeHtml(extraOut.slice(0, 900))}</code>`);\n'
        '      step += 1;\n'
        '      if (needsSeparateTitle && firstCommentFallback) {\n'
        '        lines.push("", `<b>${step}. 💬 1-й закреплённый комментарий (1 тап — копировать):</b>`, `<code>${escapeHtml(firstCommentFallback.slice(0, 400))}</code>`);\n'
        '      }\n'
        '    }\n\n'
        '    const isAiVisual = String(linkedJobMeta.tier || "").toLowerCase() !== "t1" && String(linkedJobMeta.tier || "").toLowerCase() !== "t2";\n'
        '    const aiLabel = isAiVisual ? "ВКЛ (есть AI-визуал)" : "ВЫКЛ (чистая типографика)";\n'
        '    const checklistMap = {\n'
        '      "youtube/shorts": [\n'
        '        "→ Скачай Master MP4 (9:16) → YouTube «+» → Short",\n'
        '        "→ Обложка → выбери самый сильный кадр хука",\n'
        '        "→ Вставь заголовок и единый блок описания с хэштегами",\n'
        '        `→ Аудитория: «Не для детей» · Изменённый контент (AI): ${aiLabel}`,\n'
        '        "→ После выхода: сразу закрепи 1-й комментарий выше",\n'
        '      ],\n'
        '      "youtube/post": [\n'
        '        "→ Скачай 4:5 PNG (до 5 слайдов для карусели) → YouTube «+» → «Допис»",\n'
        '        "→ Вставь текст-вопрос (или добавь опрос) → Опубликуй",\n'
        '        "→ Сразу добавь 1-й комментарий под дописом",\n'
        '      ],\n'
        '      "youtube/long": [\n'
        '        "→ Загрузи видео 16:9 → обложка → вставь заголовок и таймкоды",\n'
        '        `→ Аудитория: «Не для детей» · Изменённый контент (AI): ${aiLabel}`,\n'
        '      ],\n'
        '      "tiktok/photo": [\n'
        '        "→ Скачай PNG 9:16 → TikTok «+» → Photo Mode (или видео 8с)",\n'
        '        "→ Добавь нативный трендовый звук (dark ambient / quiet tension, 15–20%)",\n'
        '        "→ Вставь описание + хэштеги одним блоком",\n'
        '        `→ Ещё параметры: «Контент с ИИ» ${aiLabel} · «Высокое качество» ВКЛ`,\n'
        '        "→ Сразу оставь 1-й комментарий + при желании дубль в Stories",\n'
        '      ],\n'
        '      "tiktok/video": [\n'
        '        "→ Скачай Clean MP4 (без музыки) → TikTok «+» → Загрузить",\n'
        '        "→ Добавь тихий трендовый звук (8–10%, не глуши голос)",\n'
        '        "→ Вставь описание + хэштеги одним блоком",\n'
        '        `→ Ещё параметры: «Контент с ИИ» ${aiLabel} · «Высокое качество» ВКЛ`,\n'
        '        "→ После выхода: закрепи 1-й комментарий",\n'
        '      ],\n'
        '      "tiktok/carousel": [\n'
        '        "→ Скачай 5 слайдов 9:16 по порядку → TikTok «+» → «Фото» (Photo Mode)",\n'
        '        "→ Добавь трендовый звук (15–20%) → вставь описание + хэштеги",\n'
        '        `→ Ещё параметры: «Контент с ИИ» ${aiLabel} · после выхода закрепи 1-й коммент`,\n'
        '      ],\n'
        '      "tiktok/stories": [\n'
        '        "→ Скачай 9:16 PNG → TikTok «+» → «История» (Story) + стикер-вопрос",\n'
        '      ],\n'
        '      "instagram/reels": [\n'
        '        "→ Скачай 9:16 файл (PNG на 8с или Clean MP4) → Instagram «+» → Reels",\n'
        '        "→ Аудио: добавь трендовый звук IG (15% для PNG / 6–8% для видео с голосом)",\n'
        '        "→ Вставь описание + хэштеги · «Поделиться в ленту» ВКЛ · 3 темы",\n'
        '        `→ Доп. настройки: «Метка ИИ» ${aiLabel} · «Высокое качество» ВКЛ`,\n'
        '        "→ После выхода: репост в Stories + 1-й закреплённый коммент",\n'
        '      ],\n'
        '      "instagram/carousel": [\n'
        '        "→ Скачай 5 слайдов 4:5 по порядку → Instagram «+» → Публикация (4:5)",\n'
        '        "→ Добавь нативную музыку IG (попадёт в Reels/Explore) + 3 темы",\n'
        '        `→ Вставь описание + хэштеги · «Метка ИИ» ${aiLabel}`,\n'
        '        "→ После выхода: репост 1-го слайда в Stories + 1-й коммент",\n'
        '      ],\n'
        '      "instagram/post": [\n'
        '        "→ Скачай 4:5 PNG → Instagram «+» → Публикация (4:5) + нативная музыка IG",\n'
        '        `→ Вставь описание + хэштеги · «Метка ИИ» ${aiLabel}`,\n'
        '        "→ После выхода: репост в Stories + 1-й коммент",\n'
        '      ],\n'
        '      "instagram/stories": [\n'
        '        "→ Скачай 9:16 PNG → Instagram «+» → История + стикер (Опрос / Вопрос)",\n'
        '      ],\n'
        '      "x/image": [\n'
        '        "→ Скачай 4:5 PNG → X «+» → прикрепи фото + вставь короткий острый пост",\n'
        '        "→ Опубликуй → сразу ответь 1-м реплаем для дискуссии",\n'
        '      ],\n'
        '      "x/thread": [\n'
        '        "→ Скачай только Обложку 4:5 (НЕ 4 фото сеткой!) → X «+»",\n'
        '        "→ Прикрепи обложку к 1-му посту треда + разбей тезисы на 3–4 ответа",\n'
        '      ],\n'
        '      "x/text": [\n'
        '        "→ X «+» → вставь пост (без ссылок и спама хэштегов) → ответь 1-м реплаем",\n'
        '      ],\n'
        '      "x/video": [\n'
        '        "→ Прикрепи видео → вставь короткий пост → вопрос вынеси в 1-й реплай",\n'
        '      ],\n'
        '      "telegram/post": [\n'
        '        "→ Открой канал → вставь текст → опубликуй",\n'
        '      ],\n'
        '      "telegram/photo": [\n'
        '        "→ Прикрепи 4:5 PNG + подпись (без хэштегов) → опубликуй",\n'
        '      ],\n'
        '      "telegram/carousel": [\n'
        '        "→ Прикрепи 5 слайдов 4:5 альбомом + подпись → опубликуй",\n'
        '      ],\n'
        '      "telegram/video": [\n'
        '        "→ Прикрепи Master MP4 + подпись → опубликуй",\n'
        '      ],\n'
        '      "threads/text": [\n'
        '        "→ Открой Threads → вставь текст (до 500 знаков) → ответь 1-м комментом",\n'
        '      ],\n'
        '      "threads/image": [\n'
        '        "→ Прикрепи 4:5 PNG + короткий провокационный вопрос → опубликуй",\n'
        '      ],\n'
        '      "threads/carousel": [\n'
        '        "→ Прикрепи 5 слайдов 4:5 + короткий провокационный вопрос → опубликуй",\n'
        '      ],\n'
        '    };\n'
        '    const steps = checklistMap[`${s.platform}/${s.format}`];',
        "upgrade 5-minute manual reminder cards with exact 9:16/4:5/Clean/Master routing, 1 copy block, toggles, and 1st comment",
    )

    # Upgrade cal_spread for full per-tier matrix (T1/T1.1, T2/T2.1 with YT bi-weekly gate & X thread, T3-T5) + IG anti-cannibalization
    _replace_regex_once(
        p,
        r'  if \(action === "cal_spread"\) \{[\s\S]*?    return true;\n  \}\n\n  if \(action === "cal_derive"\)',
        '  if (action === "cal_spread") {\n'
        '    const jobId = arg;\n'
        '    const j = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();\n'
        '    if (!j) {\n'
        '      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Контент не найден" });\n'
        '      return true;\n'
        '    }\n'
        '    await syncCalendarWindow(env, brandSlug, { force: true });\n'
        '    let meta = {};\n'
        '    let sc = {};\n'
        '    try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}\n'
        '    try { sc = JSON.parse(j.script_json || "{}"); } catch {}\n'
        '    const tier = String(meta.tier || "t3").toLowerCase();\n'
        '    const tierBadge = prettyTier(tier);\n'
        '    const isCar = isCarouselTier(tier);\n'
        '    const isCard = isStaticTier(tier);\n'
        '    const toastMsg =\n'
        '      isCar ? `🌐 Раскладываю карусель ${tierBadge}...` :\n'
        '      isCard ? `🌐 Раскладываю карточку ${tierBadge}...` :\n'
        '      `🌐 Раскладываю видео ${tierBadge}...`;\n'
        '    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: toastMsg });\n\n'
        '    const title = String(sc.title || j.topic || jobId).trim();\n'
        '    const ytTitleRaw = String(sc.youtube_title || title).trim();\n'
        '    const ytTitle = /#shorts\\b/i.test(ytTitleRaw) ? ytTitleRaw : `${ytTitleRaw} #shorts`;\n'
        '    const ytDesc = String(sc.youtube_description || sc.tiktok_seo_caption || "").trim();\n'
        '    const ttTags = Array.isArray(sc.tiktok_hashtags) ? sc.tiktok_hashtags.slice(0, 5).join(" ") : "";\n'
        '    const ttCap = [String(sc.tiktok_seo_caption || sc.caption || title).trim(), ttTags].filter(Boolean).join("\\n\\n");\n'
        '    const igBase = [String(sc.hook || title).trim(), String(sc.tiktok_seo_caption || sc.youtube_description || "").trim()].filter(Boolean).join("\\n\\n");\n'
        '    const igCap = [igBase, ttTags].filter(Boolean).join("\\n\\n");\n'
        '    const tgCap = String(sc.telegram_caption || sc.caption || title).trim();\n'
        '    const thCap = clampXText(String(sc.telegram_caption || `${sc.hook || title}\\n\\n${sc.t1_closing || ""}`).trim(), 480);\n'
        '    const xCap = clampXText(String(sc.hook || title).trim(), 255);\n'
        '    const firstComment = String(sc.first_comment || sc.t1_closing || "").trim();\n\n'
        '    const slides = Array.isArray(sc.carousel_slides) ? sc.carousel_slides : [];\n'
        '    const xThreadParts = [\n'
        '      `1/ ${String(sc.hook || title).trim()}`,\n'
        '      ...slides.slice(0, 3).map((sl, idx) => `${idx + 2}/ ${String(sl.headline || "").trim()}: ${String(sl.body || "").replace(/\\*\\*/g, "").trim()}`),\n'
        '      `${Math.min(3, slides.length) + 2}/ ${String(sc.t1_closing || sc.viewer_value || "").replace(/\\*\\*/g, "").trim()}`,\n'
        '    ].filter(Boolean);\n'
        '    const xThreadBody = xThreadParts.join("\\n\\n").slice(0, 1350);\n\n'
        '    const tpl = await getCalendarTemplate(env, brandSlug);\n'
        '    const tplTime = (plat, fmt, defTime) => {\n'
        '      const hit = tpl.find((x) => x.platform === plat && x.format === fmt && x.enabled) || tpl.find((x) => x.platform === plat && x.format === fmt);\n'
        '      return hit?.time || defTime;\n'
        '    };\n\n'
        '    let plan = [];\n'
        '    let ytBiweeklySkipped = false;\n'
        '    if (isCard) {\n'
        '      const lastIg = await env.DB.prepare(\n'
        '        `SELECT format FROM calendar_slots WHERE brand_slug = ? AND platform = \'instagram\' AND format IN (\'reels\', \'post\') AND status != \'skipped\' ORDER BY scheduled_utc DESC LIMIT 1`\n'
        '      ).bind(brandSlug).first().catch(() => null);\n'
        '      const igFmt = lastIg?.format === "reels" ? "post" : "reels";\n'
        '      plan = [\n'
        '        { platform: "telegram", format: "photo", fallbackTime: tplTime("telegram", "post", "19:00"), body: tgCap, extra: "", sameDayAuto: true },\n'
        '        { platform: "threads", format: "image", fallbackTime: tplTime("threads", "text", "11:30"), body: thCap, extra: "", sameDayAuto: true },\n'
        '        { platform: "tiktok", format: "photo", fallbackTime: tplTime("tiktok", "video", "18:30"), body: ttCap, extra: firstComment },\n'
        '        { platform: "instagram", format: igFmt, fallbackTime: igFmt === "post" ? "13:30" : tplTime("instagram", "reels", "19:45"), body: igCap, extra: firstComment },\n'
        '        { platform: "x", format: "image", fallbackTime: tplTime("x", "text", "21:00"), body: xCap, extra: firstComment },\n'
        '        { platform: "youtube", format: "post", fallbackTime: tplTime("youtube", "post", "16:00"), body: tgCap, extra: firstComment },\n'
        '      ];\n'
        '    } else if (isCar) {\n'
        '      const cutoff13d = new Date(Date.now() - 13 * 86400_000).toISOString();\n'
        '      const recentYtCar = await env.DB.prepare(\n'
        '        `SELECT cs.slot_id FROM calendar_slots cs JOIN jobs j ON cs.job_id = j.job_id\n'
        '         WHERE cs.brand_slug = ? AND cs.platform = \'youtube\' AND cs.format = \'post\' AND cs.status != \'skipped\'\n'
        '           AND cs.scheduled_utc >= ? AND (j.video_meta_json LIKE \'%"t2"%\' OR j.video_meta_json LIKE \'%"t2_1"%\') LIMIT 1`\n'
        '      ).bind(brandSlug, cutoff13d).first().catch(() => null);\n'
        '      plan = [\n'
        '        { platform: "telegram", format: "carousel", fallbackTime: tplTime("telegram", "post", "19:00"), body: tgCap, extra: "", sameDayAuto: true },\n'
        '        { platform: "threads", format: "carousel", fallbackTime: tplTime("threads", "text", "11:30"), body: thCap, extra: "", sameDayAuto: true },\n'
        '        { platform: "tiktok", format: "carousel", fallbackTime: tplTime("tiktok", "carousel", "11:00"), body: ttCap, extra: firstComment },\n'
        '        { platform: "instagram", format: "carousel", fallbackTime: tplTime("instagram", "carousel", "13:30"), body: igCap, extra: firstComment },\n'
        '        { platform: "x", format: "thread", fallbackTime: tplTime("x", "text", "21:00"), body: xThreadBody, extra: firstComment },\n'
        '      ];\n'
        '      if (!recentYtCar) {\n'
        '        plan.push({ platform: "youtube", format: "post", fallbackTime: tplTime("youtube", "post", "16:00"), body: tgCap, extra: firstComment });\n'
        '      } else {\n'
        '        ytBiweeklySkipped = true;\n'
        '      }\n'
        '    } else {\n'
        '      plan = [\n'
        '        { platform: "youtube", format: "shorts", fallbackTime: tplTime("youtube", "shorts", "19:30"), body: ytTitle, extra: ytDesc },\n'
        '        { platform: "tiktok", format: "video", fallbackTime: tplTime("tiktok", "video", "18:30"), body: ttCap, extra: firstComment },\n'
        '        { platform: "instagram", format: "reels", fallbackTime: tplTime("instagram", "reels", "19:45"), body: igCap, extra: firstComment },\n'
        '        { platform: "telegram", format: "video", fallbackTime: tplTime("telegram", "post", "19:00"), body: tgCap, extra: "", sameDayAuto: true },\n'
        '      ];\n'
        '    }\n\n'
        '    const now = new Date();\n'
        '    const nowIsoStr = now.toISOString();\n'
        '    const todayYmd = getKyivParts(now).ymd;\n'
        '    const jobExistingRows = await env.DB.prepare(\n'
        '      `SELECT slot_id, platform, format, scheduled_utc FROM calendar_slots\n'
        '       WHERE brand_slug = ? AND job_id = ? AND status != \'skipped\'`\n'
        '    ).bind(brandSlug, jobId).all();\n'
        '    const usedManualYmds = new Set(\n'
        '      (jobExistingRows?.results || [])\n'
        '        .filter((r) => r.platform !== "telegram" && r.platform !== "threads")\n'
        '        .map((r) => getKyivParts(new Date(r.scheduled_utc)).ymd)\n'
        '    );\n\n'
        '    let minYmd = todayYmd;\n'
        '    const createdLines = [];\n'
        '    let earliestUtc = "";\n\n'
        '    for (const step of plan) {\n'
        '      const existing = (jobExistingRows?.results || []).find((r) => r.platform === step.platform);\n'
        '      if (existing) {\n'
        '        const exYmd = getKyivParts(new Date(existing.scheduled_utc)).ymd;\n'
        '        createdLines.push(`• ${formatSlotTag(step.platform, step.format)} — уже в сетке (${formatKyivLabel(existing.scheduled_utc)})`);\n'
        '        if (!step.sameDayAuto) {\n'
        '          const nextAfterEx = addDaysYmd(exYmd, 1);\n'
        '          if (nextAfterEx > minYmd) minYmd = nextAfterEx;\n'
        '        }\n'
        '        continue;\n'
        '      }\n\n'
        '      const slotAsset = resolveAssetForSlot(meta, step.platform, step.format);\n'
        '      const slotDriveUrl = slotAsset.url || String(meta.drive_url || "");\n\n'
        '      let actualSchedUtc = "";\n'
        '      if (step.sameDayAuto) {\n'
        '        let targetYmd = todayYmd;\n'
        '        let candUtc = kyivYmdTimeToUtcIso(targetYmd, step.fallbackTime);\n'
        '        if (candUtc <= nowIsoStr) {\n'
        '          targetYmd = addDaysYmd(targetYmd, 1);\n'
        '          candUtc = kyivYmdTimeToUtcIso(targetYmd, step.fallbackTime);\n'
        '        }\n'
        '        actualSchedUtc = candUtc;\n'
        '        const slotId = makeSlotId();\n'
        '        await env.DB.prepare(\n'
        '          `INSERT INTO calendar_slots (slot_id, brand_slug, scheduled_utc, platform, format, status, job_id, title, body_text, extra_text, drive_url, source)\n'
        '           VALUES (?, ?, ?, ?, ?, \'ready\', ?, ?, ?, ?, ?, \'spread\')`\n'
        '        ).bind(slotId, brandSlug, actualSchedUtc, step.platform, step.format, jobId, title, step.body, step.extra, slotDriveUrl).run();\n'
        '      } else {\n'
        '        while (usedManualYmds.has(minYmd)) {\n'
        '          minYmd = addDaysYmd(minYmd, 1);\n'
        '        }\n'
        '        const minStartUtc = kyivYmdTimeToUtcIso(minYmd, "00:00");\n'
        '        const searchFromUtc = minStartUtc > nowIsoStr ? minStartUtc : nowIsoStr;\n'
        '        const emptyRows = await env.DB.prepare(\n'
        '          `SELECT slot_id, scheduled_utc FROM calendar_slots\n'
        '           WHERE brand_slug = ? AND platform = ? AND format = ? AND status = \'empty\' AND scheduled_utc >= ?\n'
        '           ORDER BY scheduled_utc ASC LIMIT 10`\n'
        '        ).bind(brandSlug, step.platform, step.format, searchFromUtc).all();\n'
        '        const emptySlot = (emptyRows?.results || []).find(\n'
        '          (r) => !usedManualYmds.has(getKyivParts(new Date(r.scheduled_utc)).ymd)\n'
        '        );\n'
        '        if (emptySlot) {\n'
        '          actualSchedUtc = emptySlot.scheduled_utc;\n'
        '          await env.DB.prepare(\n'
        '            `UPDATE calendar_slots SET status = \'ready\', job_id = ?, title = ?, body_text = ?, extra_text = ?, drive_url = ?, reminder_sent = 0, updated_at = datetime(\'now\')\n'
        '             WHERE slot_id = ?`\n'
        '          ).bind(jobId, title, step.body, step.extra, slotDriveUrl, emptySlot.slot_id).run();\n'
        '        } else {\n'
        '          let targetYmd = minYmd;\n'
        '          let candUtc = kyivYmdTimeToUtcIso(targetYmd, step.fallbackTime);\n'
        '          if (candUtc <= nowIsoStr) {\n'
        '            targetYmd = addDaysYmd(targetYmd, 1);\n'
        '            while (usedManualYmds.has(targetYmd)) targetYmd = addDaysYmd(targetYmd, 1);\n'
        '            candUtc = kyivYmdTimeToUtcIso(targetYmd, step.fallbackTime);\n'
        '          }\n'
        '          actualSchedUtc = candUtc;\n'
        '          const slotId = makeSlotId();\n'
        '          await env.DB.prepare(\n'
        '            `INSERT INTO calendar_slots (slot_id, brand_slug, scheduled_utc, platform, format, status, job_id, title, body_text, extra_text, drive_url, source)\n'
        '             VALUES (?, ?, ?, ?, ?, \'ready\', ?, ?, ?, ?, ?, \'spread\')`\n'
        '          ).bind(slotId, brandSlug, actualSchedUtc, step.platform, step.format, jobId, title, step.body, step.extra, slotDriveUrl).run();\n'
        '        }\n'
        '        const placedYmd = getKyivParts(new Date(actualSchedUtc)).ymd;\n'
        '        usedManualYmds.add(placedYmd);\n'
        '        minYmd = addDaysYmd(placedYmd, 1);\n'
        '      }\n\n'
        '      if (actualSchedUtc && (!earliestUtc || actualSchedUtc < earliestUtc)) earliestUtc = actualSchedUtc;\n'
        '      const autoTag = step.sameDayAuto ? " <i>(авто)</i>" : "";\n'
        '      createdLines.push(`• 🟢 ${formatKyivLabel(actualSchedUtc)} · ${formatSlotTag(step.platform, step.format)}${autoTag}`);\n'
        '    }\n\n'
        '    if (ytBiweeklySkipped) {\n'
        '      createdLines.push("• ⏭ 📺 YT Допис — пропущен (лимит каруселей: 1×/2 нед)");\n'
        '    }\n\n'
        '    if (earliestUtc && String(j.status || "") !== "published") {\n'
        '      meta.scheduled_utc = earliestUtc;\n'
        '      meta.manual_reminder_sent = true;\n'
        '      await env.DB.prepare(\n'
        '        `UPDATE jobs SET status = \'scheduled\', video_meta_json = ?, updated_at = datetime(\'now\') WHERE job_id = ?`\n'
        '      ).bind(JSON.stringify(meta), jobId).run().catch(() => {});\n'
        '    }\n'
        '    const headNoun = isCar ? "Карусель разложена" : isCard ? "Карточка разложена" : "Видео разложено";\n'
        '    const headIcon = isCar ? "🎠" : isCard ? "🖼" : "🎬";\n'
        '    const footerRow =\n'
        '      (isCard || isCar)\n'
        '        ? [{ text: "📅 Календарь", callback_data: "cal_view:week" }]\n'
        '        : [\n'
        '            { text: "✍️ T0 Пост TH/X", callback_data: `cal_derive:${jobId}` },\n'
        '            { text: "📅 Календарь", callback_data: "cal_view:week" },\n'
        '          ];\n'
        '    await tgApi(token, "sendMessage", {\n'
        '      chat_id: chatId,\n'
        '      text: `🌐 <b>${headNoun} по умной сетке:</b>\\n${headIcon} <b>[${tierBadge}]</b> ${escapeHtml(title)}\\n\\n${createdLines.join("\\n")}\\n\\n<i>Авто-слоты выйдут сами; за 5 мин до ручных придёт карточка со ссылкой на нужный формат (9:16 / 4:5 / Clean) и 1-м комментом.</i>`,\n'
        '      parse_mode: "HTML",\n'
        '      reply_markup: { inline_keyboard: [footerRow] },\n'
        '    });\n'
        '    return true;\n'
        '  }\n\n'
        '  if (action === "cal_derive")',
        "rewrite cal_spread for full T0-T5 matrix, exact 9:16/4:5/Clean routing, IG anti-cannibalization, and YT bi-weekly gate",
    )

    # 11. worker/src/index.js — bump OS_VERSION to 6.1.0
    p = mark("worker/src/index.js")
    _replace_once(p, 'const OS_VERSION = "6.0.0";', 'const OS_VERSION = "6.1.0";', "bump OS_VERSION to 6.1.0")

    # 12. STATE.md — update to v6.1.0 (<50 lines)
    p = mark("STATE.md")
    p.write_text(
        "# MediaLoop OS — Current State\n\n"
        "- **Version:** v6.1.0 (2026-12-23)\n"
        "- **Architecture:** `$0` serverless, brand-agnostic content OS controlled from iPhone via Telegram Bot + Cloudflare Worker (`media-loop-os-hub`) + Cloudflare D1 (`media-loop-os-db`) + GitHub Actions + private Google Drive (`MediaLoop-OS/`).\n"
        "- **Live AI Stack:** `$0` Gemini Free Tier (`gemini-flash-latest` / `gemini-3.5-flash-lite` / `gemini-3.8-flash` in Worker; `gemini-4-hydrogen` / `gemini-3.8-flash` in Python via `x-goog-api-key`) + `$0` Cloudflare FLUX + `$0` Tavily Search API.\n"
        "- **Format Matrix (`T0–T5`):** `T0` (free-flow text/polls), `T1 / T1.1` (pure static PNG `9:16 + 4:5`; `T1.1` airy noir poster with 45% open photo window), `T2 / T2.1` (5-slide golden carousel `9:16 + 4:5 + cover_4x5.png` with diverse full-bleed noir scenes), `T3` (20–25s dynamic mini-film), `T4` (30–40s 2-voice Flow dialogue), `T5` (50–90s flagship mini-film).\n"
        "- **Cron Schedule (4/5 Free Tier):** `*/5 * * * *` (Smart Calendar 2.0 auto-publish TG/Threads + ideal 5-min manual reminders + T0 auto-fill), `30 4 * * *` (own-channel analytics sync), `40 4 * * *` (competitor radar + workflow dispatch + Sunday D1 backup), `0 5 * * *` (Morning Page + Weekly Playbook + Health/Token alerts).\n\n"
        "## Recent Releases\n"
        "- **v6.1.0 (2026-12-23):** Stage 2.3 Smart Calendar 2.0, Ideal 5-Min Reminders & Visual/UX Polish — airy `T1.1` poster layout (45% open photo, guaranteed `#D4B483` closing), 11% FLUX border trim + diverse non-silhouette `T2.1` visuals + dynamic swipe cues, strict «ти» & anti-academic Hook Gate + honest citation rules + `попередити біль` calque guard, collapsible `<blockquote expandable>` Telegram previews & `🏛 Разбор ИИ`, per-tier cascading `cal_spread` (exact `9:16/4:5/Clean/Master` routing, IG anti-cannibalization, YT Дописи 1×/2wk gate, TG+Threads auto-publish), and 2x faster `T1/T2` Actions (skip `ffmpeg` install, `timeout-minutes: 20`).\n"
        "- **v6.0.0 (2026-12-23):** Stage 2.2 Static & Carousel Architecture (`T1/T1.1`, `T2/T2.1`, dual `9:16+4:5`, Threads `IMAGE`/`CAROUSEL` API).\n"
        "- **v5.9.3 (2026-12-22):** Platform Connections Hub inside `📡 Режим публикаций` & Drive `_SYSTEM/` cleanup.\n",
        encoding="utf-8",
    )
    print("[v610] OK STATE.md :: updated to v6.1.0", flush=True)

    # 13. Expand guard tests
    p = mark("core/test_v59_guards.py")
    _replace_once(
        p,
        '        self.assertTrue(any("v6.0.0" in line for line in lines))',
        '        self.assertTrue(any("v6.1.0" in line for line in lines))',
        "update STATE.md version check to v6.1.0",
    )
    _replace_once(
        p,
        '            self.assertEqual(Image.open(t2_1["slides_9x16"][0]).size, (1080, 1920))',
        '            self.assertEqual(Image.open(t2_1["slides_9x16"][0]).size, (1080, 1920))\n'
        '            from core.uk_purity import audit_ukrainian_text\n'
        '            hits = audit_ukrainian_text("Ви зможете попередити можливий біль.")\n'
        '            self.assertTrue(any("попередити" in h["found"].lower() for h in hits))\n'
        '            from core.pipeline import _extract_preview_thumb_b64\n'
        '            self.assertTrue(len(_extract_preview_thumb_b64(t1_1["9x16"], td_p)) > 100)\n'
        '            th_src = (Path(__file__).resolve().parent / "telegram_handoff.py").read_text(encoding="utf-8")\n'
        '            self.assertIn("<blockquote expandable>", th_src)\n'
        '            self.assertIn("🏛 Разбор ИИ", th_src)',
        "add v6.1.0 unit checks for uk_purity, Pillow thumb, and collapsible previews",
    )

    p = mark("worker/tests/v59_guards.test.mjs")
    _replace_once(
        p,
        '  assert.ok(idxSrc.includes("/api/threads/publish"));\n'
        '});',
        '  assert.ok(idxSrc.includes("/api/threads/publish"));\n'
        '  assert.ok(idxSrc.includes(\'const OS_VERSION = "6.1.0"\'));\n'
        '  assert.ok(calSrc.includes("resolveAssetForSlot"));\n'
        '  assert.ok(calSrc.includes("ytBiweeklySkipped"));\n'
        '  assert.ok(calSrc.includes("thPayload.imageUrls"));\n'
        '  assert.ok(pitchSrc.includes("🏛 Разбор ИИ"));\n'
        '});',
        "add v6.1.0 worker guard assertions for Smart Calendar 2.0 and UI polish",
    )

    return changed


def _verify_all(root: Path, changed: list[str]) -> None:
    print("[v610] Running syntax, guard & live Pillow render verification...", flush=True)
    for rel in changed:
        if rel.endswith(".py"):
            subprocess.run([sys.executable, "-m", "py_compile", str(root / rel)], check=True)
        elif rel.endswith(".js") or rel.endswith(".mjs"):
            subprocess.run(["node", "--check", str(root / rel)], check=True)
    subprocess.run([sys.executable, "-m", "unittest", "core/test_v59_guards.py", "-v"], cwd=str(root), check=True)
    subprocess.run(["node", "--test", "worker/tests/v59_guards.test.mjs"], cwd=str(root), check=True)
    diff_stat = subprocess.run(["git", "diff", "--stat"], cwd=str(root), capture_output=True, text=True)
    print(diff_stat.stdout, flush=True)


def _upload_zip_to_drive_updates(zip_path: Path) -> str:
    body = urllib.parse.urlencode({
        "client_id": os.environ["GOOGLE_CLIENT_ID"].strip(),
        "client_secret": os.environ["GOOGLE_CLIENT_SECRET"].strip(),
        "refresh_token": os.environ["GOOGLE_REFRESH_TOKEN"].strip(),
        "grant_type": "refresh_token",
    }).encode("utf-8")
    req = urllib.request.Request("https://oauth2.googleapis.com/token", data=body)
    with urllib.request.urlopen(req, timeout=30) as resp:
        token = json.loads(resp.read().decode("utf-8"))["access_token"]

    def drive_json(url: str, data: bytes | None = None, ctype: str | None = None, method: str = "GET") -> dict:
        hdrs = {"Authorization": f"Bearer {token}"}
        if ctype:
            hdrs["Content-Type"] = ctype
        r = urllib.request.Request(url, data=data, headers=hdrs, method=method)
        with urllib.request.urlopen(r, timeout=60) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def find_folder(name: str, parent_id: str | None = None) -> str:
        q = f"name = '{name}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
        if parent_id:
            q += f" and '{parent_id}' in parents"
        url = "https://www.googleapis.com/drive/v3/files?" + urllib.parse.urlencode({"q": q, "fields": "files(id,name)", "pageSize": 5})
        files = drive_json(url).get("files") or []
        if not files:
            raise RuntimeError(f"Drive folder not found: {name}")
        return str(files[0]["id"])

    root_id = find_folder("MediaLoop-OS")
    sys_id = find_folder("_SYSTEM", root_id)
    upd_id = find_folder("updates", sys_id)

    boundary = f"medialoop_zip_{uuid.uuid4().hex}"
    meta = json.dumps({"name": zip_path.name, "parents": [upd_id]}).encode("utf-8")
    payload = (
        f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n".encode("utf-8")
        + meta
        + f"\r\n--{boundary}\r\nContent-Type: application/zip\r\n\r\n".encode("utf-8")
        + zip_path.read_bytes()
        + f"\r\n--{boundary}--\r\n".encode("utf-8")
    )
    info = drive_json(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name",
        data=payload,
        ctype=f"multipart/related; boundary={boundary}",
        method="POST",
    )
    print(f"[v610] Uploaded {info.get('name')} (id={info.get('id')}) to _SYSTEM/updates/", flush=True)
    return str(info.get("id") or "")


def run_patch_v610() -> int:
    root = Path(__file__).resolve().parent.parent
    changed = _patch_all(root)
    _verify_all(root, changed)
    zip_path = Path("/tmp") / ZIP_NAME
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for rel in changed:
            zf.write(root / rel, arcname=rel)
    print(f"[v610] Packed {len(changed)} verified files into {zip_path.name} ({zip_path.stat().st_size} bytes)", flush=True)
    _upload_zip_to_drive_updates(zip_path)
    return 0
