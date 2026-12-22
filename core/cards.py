"""Editorial Card & Carousel Renderer (T1 & T2) using Pillow with Swiss-minimalist Cyrillic typography.

Brand-agnostic design system (matches pure editorial poster standard):
- Pure matte obsidian canvas (#0E0F11), pure white (#FFFFFF), muted gold (#D4B483)
- Zero AI background clutter, zero card boxes/borders on T1 — pure typographic hierarchy
- Supports brand-downloaded Montserrat fonts from ~/.local/share/fonts (falls back to DejaVu/Noto/Liberation)
- Inline **gold bold** phrase highlighting inside flowing paragraphs + dynamic auto-fit (NEVER clips text!)
- Universal IG/TikTok/Shorts safe zones (right 165px clear, bottom clear)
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

# Matte Obsidian + Pure White + Muted Gold editorial palette (1:1 editorial standard)
BG_SOLID = (14, 15, 17)      # #0E0F11
BG_TOP = (14, 15, 17)        # #0E0F11
BG_BOTTOM = (18, 20, 23)     # #121417
WHITE = (255, 255, 255)      # #FFFFFF
BODY_TEXT = (232, 234, 238)  # #E8EAEE
GOLD = (212, 180, 131)       # #D4B483
MUTED = (182, 186, 194)      # #B6BAC2
SUBTLE = (126, 132, 142)     # #7E848E
CARD_BG = (21, 23, 27)       # #15171B
CARD_BORDER = (52, 48, 42)

_SHORT_UNBREAKABLE = {
    "в", "у", "з", "із", "зі", "і", "й", "та", "а", "на", "до", "від", "про", "по", "не", "ні",
    "що", "як", "чи", "це", "ти", "ви", "ми", "він", "вона", "вони", "їх", "її", "його",
    "к", "о", "с", "из", "от", "за", "для", "без", "при", "под", "над", "об", "или", "но",
    "a", "an", "in", "on", "at", "to", "of", "by", "or", "is", "as", "be",
}


def _find_custom_brand_font(bold: bool) -> str | None:
    """Finds brand-downloaded TTF/OTF fonts in ~/.local/share/fonts or /tmp/medialoop_fonts."""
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
    """Typographic word-wrap avoiding orphan digits/prepositions."""
    cleaned = re.sub(r"\s+", " ", str(text or "").strip())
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


def _parse_rich_tokens(text: str, auto_highlight: bool = True) -> list[tuple[str, bool]]:
    """Parses inline **bold gold** markers into (word, is_gold) tokens.

    If no **...** markers exist and auto_highlight=True, highlights one strong 2-3 word phrase near the end.
    """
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
        return tokens

    words = raw.split()
    if not auto_highlight or len(words) < 6:
        return [(w, False) for w in words]

    # Auto-highlight a 2-3 word phrase with digits or quotes, else the last 3 meaningful words
    hl_indices: set[int] = set()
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
    """Wraps rich (word, is_gold) tokens cleanly without clipping."""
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
    """Draws wrapped rich lines with inline bold gold emphasis and returns ending y."""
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


def _make_backdrop(width: int, height: int, bg_image: Path | None = None, scrim_alpha: int = 210) -> Image.Image:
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
        overlay = Image.new("RGBA", (width, height), (14, 15, 17, scrim_alpha))
        return Image.alpha_composite(img, overlay).convert("RGB")

    return Image.new("RGB", (width, height), BG_SOLID)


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


def _strip_md(text: str) -> str:
    s = re.sub(r"\*\*", "", str(text or "")).strip()
    return re.sub(r"(?<=\S)\s-\s(?=\S)", " — ", s)


def render_t1_editorial_card(
    script: dict[str, Any],
    output_png: Path,
    bg_image: Path | None = None,
    brand_label: str = "",
) -> Path:
    """Renders a 1080x1920 T1 Swiss-editorial poster card (pure matte obsidian, zero boxes/AI clutter, auto-fit)."""
    width, height = 1080, 1920
    # Pure matte obsidian canvas — intentionally NO AI background image for clean luxury editorial look
    canvas = Image.new("RGB", (width, height), BG_SOLID)
    draw = ImageDraw.Draw(canvas)

    # Asymmetric safe zones: right 165px clear for TikTok/Reels action icons, bottom clear above 1540px
    margin_l = 84
    margin_r = 165
    max_w = width - margin_l - margin_r
    top_y = 205
    max_bottom_y = 1525

    title = _strip_md(str(script.get("title") or "Untitled")).upper()
    lead = _strip_md(str(script.get("pitch_summary") or script.get("hook") or ""))
    # Avoid duplicating title inside lead
    if lead and title and lead.lower().startswith(title.lower()[:18]):
        lead = _strip_md(str(script.get("hook") or ""))

    raw_points = [str(p).strip() for p in (script.get("key_points") or []) if str(p).strip()]
    if not raw_points:
        raw_points = [str(b.get("narration") or b.get("on_screen_text") or "").strip() for b in (script.get("beats") or [])[:3]]
    raw_points = [re.sub(r"^\d+[\.\)]\s*", "", p).strip() for p in raw_points if p]

    # Default to 3 rich paragraphs; only cap to 2 or 4 if title explicitly starts with a list count (e.g. "2 правила:")
    m_num = re.match(r"^\s*([2-4])\s+(?:правил|причин|ознак|крок|фраз|спосіб|способи|принцип|секрет|помил)", title, flags=re.I)
    target_pts = int(m_num.group(1)) if m_num else 3
    points = raw_points[:max(target_pts, min(3, len(raw_points)))]

    closing = str(script.get("t1_closing") or script.get("viewer_value") or "").strip()

    # Dynamic vertical fit loop: try full editorial sizes first, step down gently if text is long — NEVER clip!
    chosen_layout: dict[str, Any] | None = None
    for scale in (1.0, 0.93, 0.87, 0.81, 0.75, 0.69, 0.64):
        f_brand = _load_font(int(round(30 * scale)), bold=True)
        f_title = _load_font(int(round(56 * scale)), bold=True)
        f_lead = _load_font(int(round(40 * scale)), bold=True)
        f_body_reg = _load_font(int(round(33 * scale)), bold=False)
        f_body_bold = _load_font(int(round(33 * scale)), bold=True)
        f_close_bold = _load_font(int(round(39 * scale)), bold=True)

        title_lines = _wrap_text(draw, title, f_title, max_w, max_lines=0, prefer_colon_break=False)
        lead_lines = _wrap_text(draw, lead, f_lead, max_w, max_lines=0) if lead else []

        pt_blocks: list[list[list[tuple[str, bool]]]] = []
        for idx, pt in enumerate(points, start=1):
            toks = _parse_rich_tokens(f"{idx}. {pt}", auto_highlight=True)
            pt_blocks.append(_wrap_rich_tokens(draw, toks, f_body_reg, f_body_bold, max_w))

        close_lines: list[list[tuple[str, bool]]] = []
        if closing:
            c_toks = _parse_rich_tokens(closing, auto_highlight=True)
            close_lines = _wrap_rich_tokens(draw, c_toks, f_close_bold, f_close_bold, max_w)

        lh_title = _line_height(draw, f_title) + int(round(12 * scale))
        lh_lead = _line_height(draw, f_lead) + int(round(11 * scale))
        lh_body = _line_height(draw, f_body_reg) + int(round(11 * scale))
        lh_close = _line_height(draw, f_close_bold) + int(round(11 * scale))

        y = top_y
        if brand_label and brand_label.strip().upper() not in ("DEFAULT", "NONE"):
            y += _line_height(draw, f_brand) + int(round(34 * scale))
        y += len(title_lines) * lh_title + int(round(38 * scale))
        if lead_lines:
            y += len(lead_lines) * lh_lead + int(round(42 * scale))
        for blk in pt_blocks:
            y += len(blk) * lh_body + int(round(28 * scale))
        if close_lines:
            y += int(round(18 * scale)) + len(close_lines) * lh_close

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
    sc = chosen_layout["scale"]
    y = top_y

    # 1. Top-left Brand Mark (gold bold, clean)
    clean_brand = str(brand_label or "").strip().upper()
    if clean_brand and clean_brand not in ("DEFAULT", "NONE"):
        draw.text((margin_l, y), clean_brand, font=chosen_layout["f_brand"], fill=GOLD)
        y += _line_height(draw, chosen_layout["f_brand"]) + int(round(34 * sc))

    # 2. ALL-CAPS GOLD Headline
    for line in chosen_layout["title_lines"]:
        draw.text((margin_l, y), line, font=chosen_layout["f_title"], fill=GOLD)
        y += chosen_layout["lh_title"]
    y += int(round(38 * sc))

    # 3. Bold White Lead
    if chosen_layout["lead_lines"]:
        for line in chosen_layout["lead_lines"]:
            draw.text((margin_l, y), line, font=chosen_layout["f_lead"], fill=WHITE)
            y += chosen_layout["lh_lead"]
        y += int(round(42 * sc))

    # 4. Numbered Rich Paragraphs (NO boxes, NO borders — inline bold gold phrases!)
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
        y += int(round(28 * sc))

    # 5. Bold White Closing Reflection / Question (inline bold gold phrase — NEVER truncated!)
    if chosen_layout["close_lines"]:
        y += int(round(18 * sc))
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


def render_t2_carousel(
    script: dict[str, Any],
    output_dir: Path,
    bg_image: Path | None = None,
    brand_label: str = "",
) -> list[Path]:
    """Renders 5-7 clean 1080x1350 (4:5) Swiss-editorial slides matching the T1 brand standard."""
    output_dir.mkdir(parents=True, exist_ok=True)
    width, height = 1080, 1350
    margin_x = 92
    max_w = width - 2 * margin_x

    badge_font = _load_font(26, bold=True)
    cover_title_font = _load_font(62, bold=True)
    cover_hook_font = _load_font(36, bold=True)
    slide_num_font = _load_font(84, bold=True)
    slide_head_font = _load_font(50, bold=True)
    slide_body_reg = _load_font(35, bold=False)
    slide_body_bold = _load_font(35, bold=True)
    cta_font = _load_font(28, bold=True)
    source_font = _load_font(27, bold=False)

    raw_slides = list(script.get("carousel_slides") or [])
    if not raw_slides:
        pts = [str(p).strip() for p in (script.get("key_points") or []) if str(p).strip()]
        raw_slides = [{"headline": f"Теза {i}", "body": p} for i, p in enumerate(pts[:5], start=1)]
    raw_slides = raw_slides[:5]  # Strictly 5–7 slides total (1 cover + up to 5 body + 1 final)
    total_slides = len(raw_slides) + 2

    saved: list[Path] = []

    # Slide 1: Cover (pure matte obsidian, Swiss editorial typography)
    cover = Image.new("RGB", (width, height), BG_SOLID)
    draw = ImageDraw.Draw(cover)
    _draw_brand_header(draw, width, margin_x, 96, brand_label, f"01 / {total_slides:02d}", badge_font)

    title_lines = _wrap_text(draw, _strip_md(str(script.get("title") or "Untitled")).upper(), cover_title_font, max_w, max_lines=5)
    y = 250
    for line in title_lines:
        draw.text((margin_x, y), line, font=cover_title_font, fill=GOLD)
        y += _line_height(draw, cover_title_font) + 14

    hook_text = str(script.get("hook") or script.get("pitch_summary") or "").strip()
    if hook_text:
        y += 42
        h_toks = _parse_rich_tokens(hook_text, auto_highlight=True)
        h_lines = _wrap_rich_tokens(draw, h_toks, cover_hook_font, cover_hook_font, max_w)
        _draw_rich_lines(draw, margin_x, y, h_lines, cover_hook_font, cover_hook_font, WHITE, GOLD, _line_height(draw, cover_hook_font) + 12)

    draw.text((margin_x, height - 175), "ГОРТАЙ ДАЛІ  →", font=cta_font, fill=GOLD)
    p1 = output_dir / "slide_01_cover.png"
    cover.save(p1, format="PNG")
    saved.append(p1)

    # Slides 2..N-1: Content slides (pure matte obsidian, zero boxes, inline bold gold highlights)
    for idx, slide in enumerate(raw_slides, start=2):
        img = Image.new("RGB", (width, height), BG_SOLID)
        d = ImageDraw.Draw(img)
        _draw_brand_header(d, width, margin_x, 96, brand_label, f"{idx:02d} / {total_slides:02d}", badge_font)

        d.text((margin_x, 220), f"{idx - 1:02d}", font=slide_num_font, fill=GOLD)
        head = _strip_md(str(slide.get("headline") or f"Крок {idx - 1}"))
        body = str(slide.get("body") or "").strip()

        hy = 345
        for line in _wrap_text(d, head, slide_head_font, max_w, max_lines=3):
            d.text((margin_x, hy), line, font=slide_head_font, fill=WHITE)
            hy += _line_height(d, slide_head_font) + 12

        by = hy + 42
        max_body_y = height - 215
        b_toks = _parse_rich_tokens(body, auto_highlight=True)
        reg_f, bold_f = slide_body_reg, slide_body_bold
        for sz in (35, 32, 29, 26):
            reg_f = _load_font(sz, bold=False)
            bold_f = _load_font(sz, bold=True)
            b_lines = _wrap_rich_tokens(d, b_toks, reg_f, bold_f, max_w)
            lh = _line_height(d, reg_f) + 12
            if by + len(b_lines) * lh <= max_body_y:
                break
        _draw_rich_lines(d, margin_x, by, b_lines, reg_f, bold_f, BODY_TEXT, GOLD, _line_height(d, reg_f) + 12)

        d.text((margin_x, height - 175), f"{idx:02d} / {total_slides:02d}  →", font=badge_font, fill=SUBTLE)
        sp = output_dir / f"slide_{idx:02d}.png"
        img.save(sp, format="PNG")
        saved.append(sp)

    # Final Slide: Takeaway + Research Basis (pure matte obsidian, zero boxes, never clipped)
    fin = Image.new("RGB", (width, height), BG_SOLID)
    df = ImageDraw.Draw(fin)
    _draw_brand_header(df, width, margin_x, 96, brand_label, f"{total_slides:02d} / {total_slides:02d}", badge_font)
    df.text((margin_x, 240), "ГОЛОВНИЙ ВИСНОВОК", font=cta_font, fill=GOLD)

    val_text = str(script.get("t1_closing") or script.get("viewer_value") or script.get("pitch_summary") or "").strip()
    basis = _strip_md(str(script.get("research_basis") or ""))
    fy = 310
    max_fin_y = height - 215
    v_toks = _parse_rich_tokens(val_text, auto_highlight=True)
    val_font = slide_head_font
    basis_lines = _wrap_text(df, f"Опора: {basis}", source_font, max_w, max_lines=4) if basis else []
    basis_h = (46 + len(basis_lines) * (_line_height(df, source_font) + 10)) if basis_lines else 0
    for sz in (50, 44, 38, 34):
        val_font = _load_font(sz, bold=True)
        v_lines = _wrap_rich_tokens(df, v_toks, val_font, val_font, max_w)
        lh = _line_height(df, val_font) + 12
        if fy + len(v_lines) * lh + basis_h <= max_fin_y:
            break
    fy = _draw_rich_lines(df, margin_x, fy, v_lines, val_font, val_font, WHITE, GOLD, _line_height(df, val_font) + 12)

    if basis_lines:
        fy += 40
        for line in basis_lines:
            if fy + _line_height(df, source_font) > max_fin_y:
                break
            df.text((margin_x, fy), line, font=source_font, fill=MUTED)
            fy += _line_height(df, source_font) + 10

    df.text((margin_x, height - 175), "ЗБЕРЕЖИ, ЩОБ НЕ ЗАГУБИТИ", font=cta_font, fill=GOLD)
    pf = output_dir / f"slide_{total_slides:02d}_final.png"
    fin.save(pf, format="PNG")
    saved.append(pf)
    return saved
