"""Visual Engine: generates cohesive 9:16 vertical scenes via Cloudflare Workers AI (flux-1-schnell)."""

from __future__ import annotations

import base64
import json
import os
import time
from pathlib import Path
import urllib.error
import urllib.request
from typing import Any

CF_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell"

STYLE_LOCK_SUFFIX = (
    ", vertical 9:16 cinematic neo-noir editorial photography, moody dark slate blue and subtle warm amber rim light, "
    "atmospheric depth, shallow depth of field, 35mm film aesthetic, ultra clean minimalist composition, "
    "no text, no letters, no numbers, no clocks, no watches, no stopwatches, no dials, no screens with text, "
    "no watermark, no logos, no distorted hands, no cluttered crowds"
)


def _generate_cf_flux_image(
    account_id: str,
    api_token: str,
    prompt: str,
    output_path: Path,
) -> Path:
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/{CF_IMAGE_MODEL}"
    payload = json.dumps(
        {
            "prompt": f"{prompt.strip()[:380]}{STYLE_LOCK_SUFFIX}",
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
        with urllib.request.urlopen(req, timeout=90) as resp:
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
            output_path.parent.mkdir(parents=True, exist_ok=True)
            output_path.write_bytes(img_bytes)
            return output_path
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Workers AI HTTP {exc.code}: {body[:300]}") from exc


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
    generated: list[Path] = []
    for idx, beat in enumerate(beats, start=1):
        prompt = str(beat.get("visual_prompt") or "").strip()
        if not prompt:
            prompt = (
                f"Atmospheric symbolic minimalist scene representing human psychology and focus, "
                f"scene {idx}, quiet moody urban night interior with soft light beam"
            )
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
    """Regenerates a single 9:16 scene image via Cloudflare FLUX (60 Neurons) with 1x retry."""
    account_id = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip()
    api_token = os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()
    if not (account_id and api_token):
        raise RuntimeError("Missing CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN")
    last_exc: Exception | None = None
    for attempt in range(2):
        try:
            return _generate_cf_flux_image(account_id, api_token, prompt, output_path)
        except Exception as exc:
            last_exc = exc
            if attempt == 0:
                time.sleep(2)
    raise RuntimeError(f"Single scene regeneration failed: {last_exc}")
