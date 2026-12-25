"""Editorial Card & Carousel Renderer (T1/T1.1 & T2/T2.1) — Dual 9:16 + 4:5 PNG System (v6.1.0).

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
    "a", "an", "in", "on", "at", "to", "of", "by", "or", "is", "as", "be",
}

_DEFAULT_CARD_LABELS: dict[str, Any] = {
    "cover_cta": "SWIPE →",
    "swipe_hooks": [
        "KEEP SWIPING →",
        "HERE IS THE CATCH →",
        "NOW THE KEY SHIFT →",
        "NEXT — THE CORE POINT →",
    ],
    "final_label": "KEY TAKEAWAY",
    "save_cta": "SAVE FOR LATER",
    "basis_prefix": "Basis",
    "fallback_point": "Point",
    "fallback_step": "Step",
}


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
    bbox = draw.textbbox((0, 0), "AgQp", font=font)
    return int(bbox[3] - bbox[1])


def _wrap_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: Any,
    max_width: int,
    max_lines: int = 8,
    prefer_colon_break: bool = False,
) -> list[str]:
    cleaned = re.sub(r"\s+", " ", str(text or "").strip())
    if not cleaned:
        return []

    raw_words = cleaned.split(" ")
    tokens: list[str] = []
    i = 0
    while i < len(raw_words):
        w = raw_words[i]
        clean_w = w.lower().rstrip(".,:")
        if (w.isdigit() or len(clean_w) <= 2 or clean_w in _SHORT_UNBREAKABLE) and i + 1 < len(raw_words):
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
    raw = re.sub(r"\s+", " ", str(text or "").strip())
    if not raw:
        return []

    if "**" in raw:
        tokens: list[tuple[str, bool]] = []
        parts = re.split(r"(\*\*[^*]+\*\*)", raw)
        for part in parts:
            if not part:
                continue
            is_gold = part.startswith("**") and part.endswith("**") and len(part) > 4
            inner = part[2:-2].strip() if is_gold else part.strip()
            for w in inner.split():
                if tokens and re.match(r"^[.,!?;:»\)]+$", w):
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
        if idx == 0 and re.match(r"^\d+[\.\)]$", w):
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
    s = re.sub(r"\*\*", "", str(text or "")).strip()
    return re.sub(r"(?<=\S)\s-\s(?=\S)", " — ", s)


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
    lead_sents = re.split(r"(?<=[.!?])\s+", lead)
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
    raw_points = [re.sub(r"^\d+[\.\)]\s*", "", p).strip() for p in raw_points if p]

    m_num = re.match(r"^\s*([2-4])\s+\w+", title, flags=re.UNICODE)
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

    labels = dict(_DEFAULT_CARD_LABELS)
    custom_lbls = script.get("_card_labels") if isinstance(script.get("_card_labels"), dict) else {}
    for lk, lv in custom_lbls.items():
        if lv:
            labels[lk] = lv
    swipe_hooks = labels.get("swipe_hooks") or _DEFAULT_CARD_LABELS["swipe_hooks"]
    raw_slides = list(script.get("carousel_slides") or [])
    if not raw_slides:
        pts = [str(p).strip() for p in (script.get("key_points") or []) if str(p).strip()]
        fp_lbl = str(labels.get("fallback_point") or "Point")
        raw_slides = [{"headline": f"{fp_lbl} {i}", "body": p} for i, p in enumerate(pts[:max_body_slides], start=1)]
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

    draw.text((margin_x, cta_y), str(labels.get("cover_cta") or "SWIPE →"), font=cta_font, fill=GOLD)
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
        fs_lbl = str(labels.get("fallback_step") or "Step")
        head = _strip_md(str(slide.get("headline") or f"{fs_lbl} {idx - 1}"))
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
        swipe_cue = str(swipe_hooks[(idx - 2) % len(swipe_hooks)])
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
    basis_pref = str(labels.get("basis_prefix") or "Basis")
    basis_lines = _wrap_text(probe_f, f"{basis_pref}: {basis}", source_font, max_w, max_lines=4) if basis else []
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
    df.text((margin_x, label_y), str(labels.get("final_label") or "KEY TAKEAWAY"), font=cta_font, fill=GOLD)
    fy = _draw_rich_lines(df, margin_x, fy_start, v_lines, val_font, val_font, WHITE, GOLD, _line_height(df, val_font) + 12)

    if basis_lines:
        fy += 38
        for line in basis_lines:
            if fy + _line_height(df, source_font) > max_fin_y:
                break
            df.text((margin_x, fy), line, font=source_font, fill=MUTED)
            fy += _line_height(df, source_font) + 10

    df.text((margin_x, cta_y), str(labels.get("save_cta") or "SAVE FOR LATER"), font=cta_font, fill=GOLD)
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
