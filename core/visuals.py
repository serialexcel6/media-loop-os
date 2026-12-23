"""Visual Engine: generates cohesive 9:16 vertical scenes via Cloudflare Workers AI (flux-1-schnell)."""

from __future__ import annotations

import base64
import json
import os
import re
import time
from pathlib import Path
import urllib.error
import urllib.request
from typing import Any

CF_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell"

QUALITY_GUARD_SUFFIX = (
    ", vertical 9:16 high-craft editorial cinematography, 35mm film grain, rich atmospheric lighting with visible architectural detail (never pitch-black empty frames), "
    "cinematic wide or medium atmospheric framing, "
    "no isolated close-up of hands or palms or fingers, no close-up necks, no frontal portraits, no human faces, "
    "no eyes looking at camera, no text, no letters, no numbers, no clocks, no watches, no stopwatches, no dials, "
    "no screens with text, no watermark, no logos"
)

_FACE_REPLACEMENTS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\b(?:extreme\s+)?close[\s-]?up(?:\s+shot)?\s+of\s+(?:a\s+)?(?:man'?s|woman'?s|person'?s|human|his|her|their)?\s*(?:face|eyes|portrait|head|expression)\b", re.I),
     "wide atmospheric shot of a dark backlit silhouette seen from behind, face completely hidden in shadow"),
    (re.compile(r"\b(?:frontal\s+)?portrait(?:\s+of)?\b", re.I),
     "atmospheric wide shot of a silhouetted figure from behind"),
    (re.compile(r"\b(?:man'?s|woman'?s|person'?s|human|his|her|their)\s+face\b", re.I),
     "shadowed back-lit silhouette seen from behind with no visible face"),
    (re.compile(r"\b(?:piercing|intense|sad|tired|anxious|expressive|haunting)?\s*(?:eyes|gaze|staring\s+into\s+the?\s*camera|looking\s+(?:directly\s+)?at\s+the?\s*camera|facial\s+expression)\b", re.I),
     "dramatic chiaroscuro shadow across a distant silhouette turned away from camera"),
    (re.compile(r"\bclose[\s-]?up(?:\s+shot)?\b", re.I), "medium-wide atmospheric shot"),
    (re.compile(r"\bmedium[\s-]?close\b", re.I), "medium-wide shot from behind"),
    (re.compile(r"\bface\b", re.I), "shadowed silhouette from behind"),
    (re.compile(r"\b(?:human\s+)?(?:hands|palms|fingers|wrist|clock|wristwatch|stopwatch|phone\s+screen)\b", re.I), "dramatic shadow geometry on dark stone"),
]

_HUMAN_RE = re.compile(r"\b(man|woman|person|people|couple|figure|human|protagonist|character|stranger|silhouette)\b", re.I)
_SAFE_FRAMING_RE = re.compile(r"\b(from behind|back view|over the shoulder|silhouette|face hidden|turned away|no visible face)\b", re.I)


def sanitize_flux_prompt(prompt: str) -> str:
    """Programmatically strips closeup/portrait/face triggers so FLUX never renders uncanny AI faces."""
    cleaned = str(prompt or "").strip()
    if not cleaned:
        return "Atmospheric moody architectural corridor, dramatic light beams and rain shadows, no people"
    for pattern, repl in _FACE_REPLACEMENTS:
        cleaned = pattern.sub(repl, cleaned)
    cleaned = re.sub(r"\s{2,}", " ", cleaned).strip(" ,.")
    if _HUMAN_RE.search(cleaned) and not _SAFE_FRAMING_RE.search(cleaned):
        cleaned = f"Wide atmospheric rear-view shot, dark backlit silhouette seen strictly from behind with face hidden in shadow, {cleaned}"
    return cleaned


def _generate_cf_flux_image(
    account_id: str,
    api_token: str,
    prompt: str,
    output_path: Path,
    suffix_override: str | None = None,
) -> Path:
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/{CF_IMAGE_MODEL}"
    safe_prompt = sanitize_flux_prompt(prompt)
    eff_suffix = QUALITY_GUARD_SUFFIX if suffix_override is None else suffix_override
    payload = json.dumps(
        {
            "prompt": f"{(safe_prompt[:480].rsplit(' ', 1)[0] if len(safe_prompt) > 480 else safe_prompt)}{eff_suffix}",
            "steps": 4,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        headers={
            "Authorization": f"Bearer {api_token}",
            "Content-Type": "application/json",
            "User-Agent": "MediaLoopOS/2.3",
        },
    )
    try:
        from core.http_retry import urlopen_with_retry
        with urlopen_with_retry(req, timeout=90) as resp:
            raw = resp.read()
            ctype = resp.headers.get("Content-Type", "")
            if "application/json" in ctype:
                data = json.loads(raw.decode("utf-8"))
                b64_img = (data.get("result") or {}).get("image")
                if not b64_img:
                    raise RuntimeError(f"Workers AI JSON missing image: {str(data)[:250]}")
                img_bytes = base64.b64decode(b64_img)
            else:
                img_bytes = raw
            if len(img_bytes) < 2048 or not (
                img_bytes[:3] == b"\xff\xd8\xff"
                or img_bytes[:8] == b"\x89PNG\r\n\x1a\n"
                or img_bytes[:4] == b"RIFF"
            ):
                raise RuntimeError(f"Workers AI returned invalid image payload ({len(img_bytes)} bytes)")
            output_path.parent.mkdir(parents=True, exist_ok=True)
            output_path.write_bytes(img_bytes)
            return output_path
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Workers AI HTTP {exc.code}: {body[:300]}") from exc


NON_HUMAN_NOIR_FALLBACKS = (
    "Raindrops sliding down dark window glass at night with warm amber city bokeh outside, quiet moody atmosphere, zero people",
    "Narrow shaft of warm champagne-gold light cutting across a dark brutalist stone corridor and empty doorway, zero people",
    "Concentric ripples expanding across still dark obsidian water under subtle warm rim reflection, cinematic minimalism, zero people",
    "Fractured dark glass reflecting warm amber tungsten light against deep matte shadows, crisp editorial macro still life, zero people",
    "Wet dark cobblestone street at night with blurred warm gold streetlights reflecting in puddles, quiet cinematic stillness, zero people",
    "Empty wooden table beside a tall dark window with dramatic slanted evening light beams and dust motes, zero people",
)
_SILHOUETTE_RE = re.compile(
    r"\b(silhouette|from behind|back view|man standing|woman standing|figure standing|lonely figure|shadowed figure)\b",
    re.I,
)


def enforce_scene_prompt_diversity(raw_prompts: list[str], max_human: int = 2) -> list[str]:
    """Enforces max_human total human/silhouette scenes AND forbids two human/silhouette scenes back-to-back."""
    out: list[str] = []
    human_count = 0
    prev_was_human = False
    fb_idx = 0
    for idx, raw in enumerate(raw_prompts, start=1):
        prompt = str(raw or "").strip()
        if not prompt:
            out.append(NON_HUMAN_NOIR_FALLBACKS[fb_idx % len(NON_HUMAN_NOIR_FALLBACKS)])
            fb_idx += 1
            prev_was_human = False
            continue
        is_human = bool(_SILHOUETTE_RE.search(prompt) or _HUMAN_RE.search(prompt))
        if is_human:
            if human_count >= max_human or prev_was_human:
                reason = "consecutive" if prev_was_human else f"excess (#{human_count + 1})"
                print(f"[visuals] Scene {idx}: swapping {reason} silhouette for non-human noir variety.", flush=True)
                out.append(NON_HUMAN_NOIR_FALLBACKS[fb_idx % len(NON_HUMAN_NOIR_FALLBACKS)])
                fb_idx += 1
                prev_was_human = False
            else:
                human_count += 1
                prev_was_human = True
                out.append(prompt)
        else:
            prev_was_human = False
            out.append(prompt)
    return out


def generate_scene_images(
    script: dict[str, Any],
    scenes_dir: Path,
    max_scenes: int = 8,
) -> list[Path]:
    """Generates 1 vertical scene image per beat via Cloudflare Workers AI ($0 free tier).

    Returns an empty list if credentials are absent or Workers AI permission is missing,
    so the renderer can fall back cleanly to the editorial dark canvas.
    """
    account_id = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip()
    api_token = os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()
    if not (account_id and api_token):
        print("[visuals] CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN not set; skipping scene generation.", flush=True)
        return []

    beats = list(script.get("beats") or [])[:max_scenes]
    if not beats:
        return []

    scenes_dir.mkdir(parents=True, exist_ok=True)
    resolved_prompts = enforce_scene_prompt_diversity(
        [str(b.get("visual_prompt") or "").strip() for b in beats]
    )
    generated: list[Path] = []
    for idx, prompt in enumerate(resolved_prompts, start=1):
        out_path = scenes_dir / f"scene_{idx:02d}.jpg"
        for attempt in range(2):
            try:
                _generate_cf_flux_image(account_id, api_token, prompt, out_path)
                print(f"[visuals] Generated scene {idx}/{len(beats)}: {out_path.name}", flush=True)
                generated.append(out_path)
                break
            except Exception as exc:
                print(f"[visuals] Scene {idx} attempt {attempt + 1} warning: {exc}", flush=True)
                if idx == 1 and ("401" in str(exc) or "403" in str(exc) or "Authentication" in str(exc)):
                    print(
                        "[visuals] Hint: enable 'Workers AI: Read' permission on CLOUDFLARE_API_TOKEN.",
                        flush=True,
                    )
                    return []
                if attempt == 0:
                    time.sleep(2)

    return generated


def regenerate_single_scene(prompt: str, output_path: Path) -> Path:
    """Regenerates a single 9:16 scene image via Cloudflare FLUX (60 Neurons) with 3x retry + safe fallback prompt."""
    account_id = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip()
    api_token = os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()
    if not (account_id and api_token):
        raise RuntimeError("Missing CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN")
    last_exc: Exception | None = None
    for attempt in range(3):
        eff_prompt = (
            prompt
            if attempt < 2
            else "Atmospheric minimalist architectural hall with warm golden sunbeams cutting through glass, cinematic silhouette from behind, high contrast"
        )
        try:
            return _generate_cf_flux_image(account_id, api_token, eff_prompt, output_path)
        except Exception as exc:
            last_exc = exc
            print(f"[visuals] regenerate_single_scene try {attempt + 1}/3 warn: {exc}", flush=True)
            if attempt < 2:
                time.sleep(2 if attempt == 0 else 5)
    raise RuntimeError(f"Single scene regeneration failed: {last_exc}")


NOIR_CARD_SUFFIX = (
    ", edge-to-edge full-bleed dark editorial photography, deep obsidian shadows with warm subtle amber-gold light accent, "
    "35mm film grain, rich atmospheric depth, strictly NO borders, NO picture frames, NO inner margins, "
    "NO text, NO letters, NO numbers, NO clocks, NO frontal faces staring at camera, NO watermark"
)


def generate_noir_card_backdrop(prompt: str, output_path: Path) -> Path | None:
    """Generates 1 full-bleed atmospheric noir photo via Cloudflare FLUX ($0) without forcing silhouettes."""
    account_id = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip()
    api_token = os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()
    if not (account_id and api_token):
        print("[visuals] Missing Cloudflare credentials for noir card backdrop; falling back to pure obsidian.", flush=True)
        return None
    for attempt in range(2):
        try:
            return _generate_cf_flux_image(account_id, api_token, prompt, output_path, suffix_override=NOIR_CARD_SUFFIX)
        except Exception as exc:
            print(f"[visuals] Noir card backdrop attempt {attempt + 1} warning: {exc}", flush=True)
            if attempt == 0:
                time.sleep(2)
    return None


def generate_carousel_backdrops(
    script: dict[str, Any],
    dest_dir: Path,
    count: int = 5,
) -> list[Path | None]:
    """Generates `count` visually DIVERSE dark-noir photos for T2.1 slides (architecture, light, objects, rain — not cloned silhouettes)."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    slides = list(script.get("carousel_slides") or [])
    title = str(script.get("title") or "psychological tension").strip()
    diverse_anchors = [
        f"Narrow vertical shaft of warm champagne-gold light slicing through a slightly open dark obsidian door into a shadowed hall, symbolic of {title}, zero people",
        "Moody dimly lit empty architectural corridor at night with subtle cool reflections on matte stone floor, cinematic depth, zero people",
        "Raindrops glistening on dark window glass at night with blurred distant warm amber city bokeh, quiet atmospheric tension, zero people",
        "Atmospheric tabletop still life of scattered dark-toned vintage monochrome photographs under soft warm tungsten rim light, shallow depth of field, zero people",
        "Quiet empty wooden park bench beneath a lone dark tree silhouette in soft silver-amber twilight mist, serene contemplative solitude, zero people",
    ]
    results: list[Path | None] = []
    for idx in range(count):
        prompt = ""
        if 1 <= idx <= len(slides) and str(slides[idx - 1].get("visual_prompt") or "").strip():
            cand = str(slides[idx - 1]["visual_prompt"]).strip()
            if idx > 0 and re.search(r"\b(silhouette|from behind|man standing)\b", cand, re.I):
                prompt = diverse_anchors[idx % len(diverse_anchors)]
            else:
                prompt = cand
        else:
            prompt = diverse_anchors[idx % len(diverse_anchors)]
        out_p = dest_dir / f"bg_{idx + 1:02d}.jpg"
        res = generate_noir_card_backdrop(prompt, out_p)
        results.append(res)
    return results
