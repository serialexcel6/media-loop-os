"""Editorial Card & Carousel Renderer (T1 & T2) using Pillow with clean Cyrillic typography."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

FONT_BOLD_CANDIDATES = (
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf",
)
FONT_REG_CANDIDATES = (
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
)


def _load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = FONT_BOLD_CANDIDATES if bold else FONT_REG_CANDIDATES
    for path in candidates:
        if Path(path).is_file():
            return ImageFont.truetype(path, size)
    # Fallback search
    for root in (Path("/usr/share/fonts/truetype"), Path("/usr/share/fonts")):
        if root.is_dir():
            pattern = "*Bold*.ttf" if bold else "*.ttf"
            for found in root.rglob(pattern):
                if any(k in found.name.lower() for k in ("dejavu", "liberation", "notosans-")):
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


def _make_backdrop(width: int, height: int, bg_image: Path | None = None) -> Image.Image:
    if bg_image and bg_image.is_file():
        img = Image.open(bg_image).convert("RGB")
        # Cover crop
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
        # Dark atmospheric scrim for crisp editorial legibility
        overlay = Image.new("RGBA", (width, height), (8, 12, 22, 185))
        return Image.alpha_composite(img, overlay).convert("RGB")

    # Subtle vertical slate gradient (#090D16 -> #11192C)
    base = Image.new("RGB", (width, height), (10, 14, 23))
    draw = ImageDraw.Draw(base)
    for y in range(height):
        t = y / max(1, height - 1)
        r = int(9 + (18 - 9) * t)
        g = int(13 + (26 - 13) * t)
        b = int(22 + (44 - 22) * t)
        draw.line([(0, y), (width, y)], fill=(r, g, b))
    return base


def render_t1_editorial_card(
    script: dict[str, Any],
    output_png: Path,
    bg_image: Path | None = None,
) -> Path:
    """Renders a 1080x1920 T1 static vertical editorial card with all key points + safe zones."""
    width, height = 1080, 1920
    canvas = _make_backdrop(width, height, bg_image=bg_image)
    draw = ImageDraw.Draw(canvas)

    margin_x = 92
    max_w = width - margin_x * 2
    gold = (255, 209, 102)
    white = (248, 250, 252)
    muted = (176, 190, 214)
    card_bg = (16, 23, 38)
    card_border = (44, 58, 86)

    y = 210
    # Accent gold bar
    draw.rounded_rectangle([margin_x, y, margin_x + 96, y + 8], radius=4, fill=gold)
    y += 32

    # Title
    title_font = _load_font(62, bold=True)
    title_text = str(script.get("title") or "Психологія мислення").strip()
    title_lines = _wrap_text(draw, title_text, title_font, max_w)[:3]
    for line in title_lines:
        draw.text((margin_x, y), line, font=title_font, fill=white)
        y += 76
    y += 16

    # Subtitle / Hook
    hook_font = _load_font(34, bold=False)
    hook_text = str(script.get("hook") or script.get("pitch_summary") or "").strip()
    if hook_text:
        for line in _wrap_text(draw, hook_text, hook_font, max_w)[:2]:
            draw.text((margin_x, y), line, font=hook_font, fill=muted)
            y += 46
        y += 28

    # Extract 4-5 key points
    points = [str(p).strip() for p in (script.get("key_points") or []) if str(p).strip()][:5]
    if not points:
        points = [
            str(b.get("on_screen_text") or b.get("narration") or "").strip()
            for b in (script.get("beats") or [])
            if str(b.get("on_screen_text") or b.get("narration") or "").strip()
        ][:5]

    num_font = _load_font(36, bold=True)
    pt_font = _load_font(38, bold=False)
    text_indent = margin_x + 104
    pt_max_w = width - text_indent - margin_x - 24

    for idx, pt in enumerate(points, start=1):
        lines = _wrap_text(draw, pt, pt_font, pt_max_w)[:3]
        box_h = max(110, 44 + len(lines) * 50)
        if y + box_h > height - 360:
            break
        draw.rounded_rectangle(
            [margin_x, y, width - margin_x, y + box_h],
            radius=22,
            fill=card_bg,
            outline=card_border,
            width=2,
        )
        draw.text((margin_x + 28, y + 28), f"{idx:02d}", font=num_font, fill=gold)
        ty = y + 24
        for line in lines:
            draw.text((text_indent, ty), line, font=pt_font, fill=white)
            ty += 50
        y += box_h + 22

    # Bottom takeaway strip (above Shorts/TikTok bottom UI safe zone ~320px)
    takeaway = str(script.get("viewer_value") or "").strip()
    if takeaway:
        foot_font = _load_font(32, bold=True)
        foot_lines = _wrap_text(draw, f"→ {takeaway}", foot_font, max_w)[:2]
        fy = min(height - 310, max(y + 24, height - 350))
        for line in foot_lines:
            draw.text((margin_x, fy), line, font=foot_font, fill=gold)
            fy += 44

    output_png.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(output_png, format="PNG", optimize=True)
    return output_png


def render_t2_carousel(
    script: dict[str, Any],
    out_dir: Path,
    bg_image: Path | None = None,
) -> list[Path]:
    """Renders 5-7 crisp 1080x1350 (4:5) editorial carousel slides for Telegram album + TikTok/IG."""
    out_dir.mkdir(parents=True, exist_ok=True)
    width, height = 1080, 1350
    margin_x = 90
    max_w = width - margin_x * 2
    gold = (255, 209, 102)
    white = (248, 250, 252)
    muted = (176, 190, 214)

    raw_slides = list(script.get("carousel_slides") or [])
    if not raw_slides:
        # Build from key_points or beats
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
    total_slides = len(raw_slides) + 2  # Cover + content slides + takeaway slide
    paths: list[Path] = []

    badge_font = _load_font(30, bold=True)
    cover_title_font = _load_font(74, bold=True)
    cover_hook_font = _load_font(40, bold=False)
    head_font = _load_font(58, bold=True)
    body_font = _load_font(42, bold=False)
    num_big_font = _load_font(84, bold=True)
    foot_font = _load_font(32, bold=True)

    # Slide 1: Cover
    img = _make_backdrop(width, height, bg_image=bg_image)
    draw = ImageDraw.Draw(img)
    draw.text((width - margin_x - 95, 76), f"1 / {total_slides}", font=badge_font, fill=muted)
    draw.rounded_rectangle([margin_x, 310, margin_x + 110, 320], radius=5, fill=gold)

    y = 365
    title = str(script.get("title") or "Психологія мислення").strip()
    for line in _wrap_text(draw, title, cover_title_font, max_w)[:4]:
        draw.text((margin_x, y), line, font=cover_title_font, fill=white)
        y += 92
    y += 36
    hook = str(script.get("hook") or script.get("pitch_summary") or "").strip()
    for line in _wrap_text(draw, hook, cover_hook_font, max_w)[:4]:
        draw.text((margin_x, y), line, font=cover_hook_font, fill=muted)
        y += 56

    draw.text((margin_x, height - 135), "Гортай далі  →", font=foot_font, fill=gold)
    cover_path = out_dir / "slide_01_cover.png"
    img.save(cover_path, format="PNG", optimize=True)
    paths.append(cover_path)

    # Content slides
    for idx, slide in enumerate(raw_slides, start=1):
        slide_no = idx + 1
        img = _make_backdrop(width, height, bg_image=None)
        draw = ImageDraw.Draw(img)
        draw.text((width - margin_x - 95, 76), f"{slide_no} / {total_slides}", font=badge_font, fill=muted)
        draw.text((margin_x, 180), f"{idx:02d}", font=num_big_font, fill=gold)
        draw.rounded_rectangle([margin_x, 295, margin_x + 90, 303], radius=4, fill=gold)

        y = 350
        headline = str(slide.get("headline") or f"Пункт {idx}").strip()
        for line in _wrap_text(draw, headline, head_font, max_w)[:3]:
            draw.text((margin_x, y), line, font=head_font, fill=white)
            y += 74
        y += 38

        body = str(slide.get("body") or "").strip()
        for line in _wrap_text(draw, body, body_font, max_w)[:8]:
            draw.text((margin_x, y), line, font=body_font, fill=muted)
            y += 60

        draw.text((margin_x, height - 135), "→", font=foot_font, fill=gold)
        p = out_dir / f"slide_{slide_no:02d}.png"
        img.save(p, format="PNG", optimize=True)
        paths.append(p)

    # Final Slide: Takeaway + Research Basis
    img = _make_backdrop(width, height, bg_image=bg_image)
    draw = ImageDraw.Draw(img)
    draw.text((width - margin_x - 95, 76), f"{total_slides} / {total_slides}", font=badge_font, fill=muted)
    draw.rounded_rectangle([margin_x, 250, margin_x + 110, 260], radius=5, fill=gold)

    y = 300
    draw.text((margin_x, y), "Головний висновок", font=head_font, fill=gold)
    y += 96
    takeaway = str(script.get("viewer_value") or script.get("pitch_summary") or "").strip()
    for line in _wrap_text(draw, takeaway, body_font, max_w)[:6]:
        draw.text((margin_x, y), line, font=body_font, fill=white)
        y += 60

    research = str(script.get("research_basis") or "").strip()
    if research:
        y += 40
        res_font = _load_font(32, bold=False)
        for line in _wrap_text(draw, research, res_font, max_w)[:4]:
            draw.text((margin_x, y), line, font=res_font, fill=muted)
            y += 46

    draw.text((margin_x, height - 135), "Збережи, щоб не загубити", font=foot_font, fill=gold)
    end_path = out_dir / f"slide_{total_slides:02d}_summary.png"
    img.save(end_path, format="PNG", optimize=True)
    paths.append(end_path)

    return paths
