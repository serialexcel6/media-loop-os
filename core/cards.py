"""Editorial Card & Carousel Renderer (T1 & T2) using Pillow with clean Cyrillic typography.

Brand-agnostic design system:
- Matte graphite canvas (#101113 -> #15171A), pure white (#FFFFFF), muted gold (#D4B483)
- Supports brand-downloaded Montserrat fonts (falls back to DejaVu/Noto/Liberation)
- Top-left brand mark + top-right slide counter inside universal safe zone
- Automatic muted-gold keyword highlighting inside body copy
- Bottom navigation lifted into universal IG/TikTok safe zone
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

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

# Matte Graphite + Pure White + Muted Gold editorial palette
BG_TOP = (16, 17, 19)        # #101113
BG_BOTTOM = (21, 23, 27)     # #15171B
WHITE = (255, 255, 255)      # #FFFFFF
GOLD = (212, 180, 131)       # #D4B483
MUTED = (188, 192, 198)      # #BCC0C6
SUBTLE = (130, 136, 146)     # #828892
CARD_BG = (23, 25, 30)       # #17191E
CARD_BORDER = (52, 48, 42)   # subtle warm graphite border


def _load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = FONT_BOLD_CANDIDATES if bold else FONT_REG_CANDIDATES
    for path in candidates:
        if Path(path).is_file():
            try:
                return ImageFont.truetype(path, size)
            except Exception:
                continue
    for root in (Path("/tmp"), Path("/usr/share/fonts/truetype"), Path("/usr/share/fonts")):
        if root.is_dir():
            pattern = "*Bold*.ttf" if bold else "*.ttf"
            for found in root.rglob(pattern):
                if any(k in found.name.lower() for k in ("montserrat", "dejavu", "liberation", "notosans-")):
                    try:
                        return ImageFont.truetype(str(found), size)
                    except Exception:
                        continue
    return ImageFont.load_default()


def _wrap_text(draw: ImageDraw.ImageDraw, text: str, font: Any, max_width: int) -> list[str]:
    words = str(text or "").split()
    if not words:
        return []
    lines: list[str] = []
    cur = words[0]
    for w in words[1:]:
        test = f"{cur} {w}"
        bbox = draw.textbbox((0, 0), test, font=font)
        if (bbox[2] - bbox[0]) <= max_width:
            cur = test
        else:
            lines.append(cur)
            cur = w
    lines.append(cur)
    return lines


_PUNCT = '.,!?:;«»"\'()—–-'


def _pick_highlight_tokens(text: str) -> set[str]:
    """Picks explicit **marked** words or the single strongest long conceptual word to accent in gold."""
    explicit = {w.strip(_PUNCT).lower() for m in re.findall(r"\*\*(.+?)\*\*", text) for w in m.split() if len(w) >= 3}
    if explicit:
        return explicit
    clean_words = [w.strip(_PUNCT) for w in text.split()]
    candidates = [w for w in clean_words if len(w) >= 8 and w.isalpha()]
    if candidates:
        # Pick longest conceptual word (usually the psychological term)
        best = max(candidates, key=len)
        return {best.lower()}
    return set()


def _draw_rich_body(
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    text: str,
    reg_font: Any,
    bold_font: Any,
    max_width: int,
    line_height: int,
    max_lines: int = 8,
    base_color: tuple[int, int, int] = WHITE,
    accent_color: tuple[int, int, int] = GOLD,
) -> int:
    """Draws wrapped body text while highlighting key terms in bold muted gold."""
    highlights = _pick_highlight_tokens(text)
    clean_text = re.sub(r"\*\*(.+?)\*\*", r"\1", str(text or "").strip())
    lines = _wrap_text(draw, clean_text, reg_font, max_width)[:max_lines]
    cur_y = y
    for line in lines:
        cur_x = x
        words = line.split(" ")
        for idx, word in enumerate(words):
            norm = word.strip(_PUNCT).lower()
            is_hi = norm in highlights
            fnt = bold_font if is_hi else reg_font
            col = accent_color if is_hi else base_color
            suffix = " " if idx < len(words) - 1 else ""
            piece = word + suffix
            draw.text((cur_x, cur_y), piece, font=fnt, fill=col)
            bbox = draw.textbbox((0, 0), piece, font=fnt)
            cur_x += bbox[2] - bbox[0]
        cur_y += line_height
    return cur_y


def _make_backdrop(width: int, height: int, bg_image: Path | None = None, scrim_alpha: int = 198) -> Image.Image:
    if bg_image and bg_image.is_file():
        img = Image.open(bg_image).convert("RGB")
        src_ratio = img.width / max(1, img.height)
        dst_ratio = width / max(1, height)
        if src_ratio > dst_ratio:
            new_h = height
            new_w = int(round(height * src_ratio))
        else:
            new_w = width
            new_h = int(round(width / src_ratio))
        img = img.resize((new_w, new_h), Image.Resampling.LANCZOS)
        left = (new_w - width) // 2
        top = (new_h - height) // 2
        img = img.crop((left, top, left + width, top + height)).convert("RGBA")
        # Matte graphite scrim (#101113) so visuals stay moody and editorial
        overlay = Image.new("RGBA", (width, height), (16, 17, 19, scrim_alpha))
        return Image.alpha_composite(img, overlay).convert("RGB")

    # Clean matte graphite gradient (#101113 -> #15171B)
    base = Image.new("RGB", (width, height), BG_TOP)
    draw = ImageDraw.Draw(base)
    for y in range(height):
        t = y / max(1, height - 1)
        r = int(BG_TOP[0] + (BG_BOTTOM[0] - BG_TOP[0]) * t)
        g = int(BG_TOP[1] + (BG_BOTTOM[1] - BG_TOP[1]) * t)
        b = int(BG_TOP[2] + (BG_BOTTOM[2] - BG_TOP[2]) * t)
        draw.line([(0, y), (width, y)], fill=(r, g, b))
    return base


def _draw_brand_header(
    draw: ImageDraw.ImageDraw,
    width: int,
    margin_x: int,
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
        draw.text((width - margin_x - cw, top_y), counter_text, font=badge_font, fill=SUBTLE)


def render_t1_editorial_card(
    script: dict[str, Any],
    output_png: Path,
    bg_image: Path | None = None,
    brand_label: str = "",
) -> Path:
    """Renders a 1080x1920 T1 static vertical editorial card with brand palette + TikTok/IG safe zones."""
    width, height = 1080, 1920
    canvas = _make_backdrop(width, height, bg_image=bg_image, scrim_alpha=205)
    draw = ImageDraw.Draw(canvas)

    margin_x = 92
    max_w = width - margin_x * 2
    badge_font = _load_font(28, bold=True)
    _draw_brand_header(draw, width, margin_x, 165, brand_label, "", badge_font)

    y = 240
    draw.rounded_rectangle([margin_x, y, margin_x + 96, y + 7], radius=4, fill=GOLD)
    y += 32

    title_font = _load_font(60, bold=True)
    title_text = str(script.get("title") or "MediaLoop OS").strip().upper()
    for line in _wrap_text(draw, title_text, title_font, max_w)[:3]:
        draw.text((margin_x, y), line, font=title_font, fill=GOLD)
        y += 74
    y += 16

    hook_font = _load_font(34, bold=True)
    hook_text = str(script.get("hook") or script.get("pitch_summary") or "").strip()
    if hook_text:
        for line in _wrap_text(draw, hook_text, hook_font, max_w)[:2]:
            draw.text((margin_x, y), line, font=hook_font, fill=WHITE)
            y += 46
        y += 28

    points = [str(p).strip() for p in (script.get("key_points") or []) if str(p).strip()][:5]
    if not points:
        points = [
            str(b.get("on_screen_text") or b.get("narration") or "").strip()
            for b in (script.get("beats") or [])
            if str(b.get("on_screen_text") or b.get("narration") or "").strip()
        ][:5]

    num_font = _load_font(36, bold=True)
    pt_font = _load_font(36, bold=False)
    pt_bold = _load_font(36, bold=True)
    text_indent = margin_x + 100
    pt_max_w = width - text_indent - margin_x - 24

    for idx, pt in enumerate(points, start=1):
        lines = _wrap_text(draw, pt, pt_font, pt_max_w)[:3]
        box_h = max(106, 44 + len(lines) * 48)
        if y + box_h > height - 480:
            break
        draw.rounded_rectangle(
            [margin_x, y, width - margin_x, y + box_h],
            radius=20,
            fill=CARD_BG,
            outline=CARD_BORDER,
            width=2,
        )
        draw.text((margin_x + 28, y + 26), f"{idx:02d}", font=num_font, fill=GOLD)
        _draw_rich_body(draw, text_indent, y + 24, pt, pt_font, pt_bold, pt_max_w, 48, max_lines=3)
        y += box_h + 20

    # Keep bottom 25-30% (~480px) clear for TikTok/Reels UI
    takeaway = str(script.get("viewer_value") or "").strip()
    if takeaway:
        foot_font = _load_font(32, bold=True)
        fy = min(height - 430, max(y + 24, height - 460))
        for line in _wrap_text(draw, f"→ {takeaway}", foot_font, max_w)[:2]:
            draw.text((margin_x, fy), line, font=foot_font, fill=GOLD)
            fy += 44

    output_png.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(output_png, format="PNG", optimize=True)
    return output_png


def render_t2_carousel(
    script: dict[str, Any],
    out_dir: Path,
    bg_image: Path | None = None,
    brand_label: str = "",
) -> list[Path]:
    """Renders 5-7 crisp 1080x1350 (4:5) editorial carousel slides with brand mark, gold accents & safe zones."""
    out_dir.mkdir(parents=True, exist_ok=True)
    width, height = 1080, 1350
    margin_x = 96
    max_w = width - margin_x * 2
    top_safe_y = 96
    bottom_safe_y = height - 215  # Safe above IG/TikTok UI chrome

    raw_slides = list(script.get("carousel_slides") or [])
    if not raw_slides:
        pts = [str(p).strip() for p in (script.get("key_points") or []) if str(p).strip()]
        if pts:
            raw_slides = [{"headline": f"Принцип {i}", "body": p} for i, p in enumerate(pts[:5], start=1)]
        else:
            raw_slides = [
                {
                    "headline": str(b.get("on_screen_text") or f"Крок {i}"),
                    "body": str(b.get("narration") or ""),
                }
                for i, b in enumerate((script.get("beats") or [])[:5], start=1)
            ]

    raw_slides = raw_slides[:5]
    total_slides = len(raw_slides) + 2
    paths: list[Path] = []

    badge_font = _load_font(28, bold=True)
    cover_title_font = _load_font(70, bold=True)
    cover_hook_font = _load_font(38, bold=False)
    head_font = _load_font(56, bold=True)
    body_font = _load_font(40, bold=False)
    body_bold_font = _load_font(40, bold=True)
    num_big_font = _load_font(78, bold=True)
    foot_font = _load_font(30, bold=True)

    # Slide 1: Cover
    img = _make_backdrop(width, height, bg_image=bg_image, scrim_alpha=185)
    draw = ImageDraw.Draw(img)
    _draw_brand_header(draw, width, margin_x, top_safe_y, brand_label, f"1 / {total_slides}", badge_font)
    draw.rounded_rectangle([margin_x, 340, margin_x + 110, 348], radius=4, fill=GOLD)

    y = 392
    title = str(script.get("title") or "MediaLoop OS").strip().upper()
    for line in _wrap_text(draw, title, cover_title_font, max_w)[:4]:
        draw.text((margin_x, y), line, font=cover_title_font, fill=GOLD)
        y += 86
    y += 34
    hook = str(script.get("hook") or script.get("pitch_summary") or "").strip()
    for line in _wrap_text(draw, hook, cover_hook_font, max_w)[:4]:
        draw.text((margin_x, y), line, font=cover_hook_font, fill=WHITE)
        y += 54

    draw.text((margin_x, bottom_safe_y), "Гортай далі  →", font=foot_font, fill=GOLD)
    cover_path = out_dir / "slide_01_cover.png"
    img.save(cover_path, format="PNG", optimize=True)
    paths.append(cover_path)

    # Content slides (subtle dark atmospheric backdrop if available + vertically balanced editorial layout)
    for idx, slide in enumerate(raw_slides, start=1):
        slide_no = idx + 1
        img = _make_backdrop(width, height, bg_image=bg_image, scrim_alpha=232)
        draw = ImageDraw.Draw(img)
        _draw_brand_header(draw, width, margin_x, top_safe_y, brand_label, f"{slide_no} / {total_slides}", badge_font)

        # Balanced vertical start (not crammed at top, leaves safe bottom)
        draw.text((margin_x, 260), f"{idx:02d}", font=num_big_font, fill=GOLD)
        draw.rounded_rectangle([margin_x, 368, margin_x + 88, 375], radius=4, fill=GOLD)

        y = 420
        headline = str(slide.get("headline") or f"Пункт {idx}").strip()
        for line in _wrap_text(draw, headline, head_font, max_w)[:3]:
            draw.text((margin_x, y), line, font=head_font, fill=WHITE)
            y += 72
        y += 36

        body = str(slide.get("body") or "").strip()
        _draw_rich_body(draw, margin_x, y, body, body_font, body_bold_font, max_w, 58, max_lines=7, base_color=MUTED, accent_color=GOLD)

        draw.text((margin_x, bottom_safe_y), "→", font=foot_font, fill=GOLD)
        p = out_dir / f"slide_{slide_no:02d}.png"
        img.save(p, format="PNG", optimize=True)
        paths.append(p)

    # Final Slide: Takeaway + Research Basis
    img = _make_backdrop(width, height, bg_image=bg_image, scrim_alpha=195)
    draw = ImageDraw.Draw(img)
    _draw_brand_header(draw, width, margin_x, top_safe_y, brand_label, f"{total_slides} / {total_slides}", badge_font)
    draw.rounded_rectangle([margin_x, 290, margin_x + 110, 298], radius=4, fill=GOLD)

    y = 340
    draw.text((margin_x, y), "ГОЛОВНИЙ ВИСНОВОК", font=head_font, fill=GOLD)
    y += 90
    takeaway = str(script.get("viewer_value") or script.get("pitch_summary") or "").strip()
    y = _draw_rich_body(draw, margin_x, y, takeaway, body_font, body_bold_font, max_w, 58, max_lines=6, base_color=WHITE, accent_color=GOLD)

    research = str(script.get("research_basis") or "").strip()
    if research:
        y += 36
        res_font = _load_font(30, bold=False)
        for line in _wrap_text(draw, research, res_font, max_w)[:4]:
            draw.text((margin_x, y), line, font=res_font, fill=MUTED)
            y += 44

    draw.text((margin_x, bottom_safe_y), "Збережи, щоб не загубити", font=foot_font, fill=GOLD)
    end_path = out_dir / f"slide_{total_slides:02d}_summary.png"
    img.save(end_path, format="PNG", optimize=True)
    paths.append(end_path)

    return paths
