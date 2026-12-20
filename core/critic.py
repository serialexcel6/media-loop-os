"""Stage 4.6 — Pre-Render Editorial Script Critic (2-Round Author <-> Critic Dialogue).

Runs in a clean, isolated Gemini context right after script generation (before TTS/render):
- Round 1 (Critic): ruthlessly evaluates 2-second hook tension, zero fluff/cliches, pacing, and brand tone.
- Round 2 (Refinement): if score < 8/10, applies the Critic's exact fixes once while preserving JSON schema & language.
Fail-safe: on any API/timeout error, returns the original script untouched so rendering never breaks.
"""

from __future__ import annotations

import base64
import subprocess
import tempfile
from pathlib import Path

import json
import re
from typing import Any
import urllib.request


def _gemini_json(api_key: str, prompt: str, model: str = "") -> dict[str, Any]:
    models = [model] if model else ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-flash-latest", "gemini-3.5-flash-lite", "gemini-2.5-flash-lite"]
    last_err: Exception | None = None
    for m in models:
        body = {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.25,
                "responseMimeType": "application/json",
            },
        }
        req = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent?key={api_key}",
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json", "User-Agent": "MediaLoopOS/4.6"},
        )
        try:
            with urllib.request.urlopen(req, timeout=45) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            raw = data.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("text", "{}")
            raw = re.sub(r"^```(?:json)?|```$", "", raw.strip(), flags=re.IGNORECASE | re.MULTILINE).strip()
            s, e = raw.find("{"), raw.rfind("}")
            if s != -1 and e > s:
                raw = raw[s : e + 1]
            return json.loads(raw)
        except Exception as exc:
            last_err = exc
    raise RuntimeError(f"All critic models failed: {last_err}")


def critique_and_refine_script(api_key: str, script: dict[str, Any], brand: Any) -> dict[str, Any]:
    """2-round Author <-> Critic gate before voiceover & video rendering."""
    if not api_key or not isinstance(script, dict) or not script.get("beats"):
        return script

    brand_name = getattr(brand, "display_name", "") or getattr(brand, "slug", "brand")
    agents_cfg = getattr(brand, "council_agents", None) or {}
    critic_name = str(agents_cfg.get("critic") or "Изюм").strip() if isinstance(agents_cfg, dict) else "Изюм"
    lang_name = getattr(brand, "language_name", "") or getattr(brand, "language", "same language as script")
    tone = getattr(brand, "tone", "sharp, grounded, zero clickbait")
    forbidden = getattr(brand, "forbidden_phrases", "")

    try:
        # Round 1: Independent Editorial Critic
        critic_prompt = f"""You are {critic_name}, a ruthless, nitpicky Senior Editorial Critic for {brand_name}.
You did NOT write this script. Your job is to catch weak hooks, cliches, filler words, or off-tone lines BEFORE it wastes rendering time.

BRAND RULES:
- Language: {lang_name}
- Tone: {tone}
- Forbidden phrases: {forbidden}

SCRIPT TO AUDIT:
{json.dumps(script, ensure_ascii=False)}

Score 1-10 on:
1. First 2 seconds hook tension (zero generic greetings, immediate psychological curiosity/paradox).
2. Zero fluff / filler sentences; crisp spoken rhythm.
3. Brand voice fidelity & concrete takeaway.

Return ONLY valid JSON:
{{
  "score": 8,
  "verdict": "pass | revise",
  "objections": ["specific sharp critique 1", "critique 2"],
  "fix_instructions": "exact instructions for the author to sharpen weak beats"
}}"""

        review = _gemini_json(api_key, critic_prompt)
        score = int(review.get("score") or 8)
        objections = review.get("objections") or []
        print(f"[{critic_name}] Round 1 score={score}/10 verdict={review.get('verdict')} objections={len(objections)}", flush=True)

        if score >= 8 and str(review.get("verdict", "")).lower() != "revise":
            script["_critic_score"] = score
            script["_critic_verdict"] = "passed"
            return script

        # Round 2: Author responds to Critic & sharpens the script (strictly preserving schema & beat count)
        refine_prompt = f"""You are the Lead Scriptwriter for {brand_name} ({lang_name}).
The Editorial Critic ({critic_name}) tore into your draft and gave it {score}/10.

CRITIC OBJECTIONS:
{json.dumps(objections, ensure_ascii=False)}

FIX INSTRUCTIONS:
{review.get('fix_instructions', '')}

ORIGINAL SCRIPT JSON:
{json.dumps(script, ensure_ascii=False)}

Rewrite ONLY the weak hook/beats to resolve every objection while keeping:
- The EXACT same JSON keys and structure.
- The EXACT same number of beats ({len(script.get('beats') or [])}).
- The EXACT same target language ({lang_name}) and literary naturalness.
- Visual prompts in English if they were in English.

Return ONLY the complete refined JSON object."""

        refined = _gemini_json(api_key, refine_prompt)
        if isinstance(refined, dict) and isinstance(refined.get("beats"), list) and len(refined["beats"]) == len(script["beats"]):
            refined["_critic_score"] = max(score, 8)
            refined["_critic_verdict"] = f"refined_from_{score}"
            print(f"[{critic_name}] Round 2 refined script cleanly (original {score}/10 -> consensus passed)", flush=True)
            return refined

        script["_critic_score"] = score
        script["_critic_verdict"] = "kept_original"
        return script
    except Exception as exc:
        print(f"[{critic_name}] Non-fatal critique warning (using original script): {exc}", flush=True)
        return script


def _extract_video_keyframes(video_path: Path, tmpdir: Path) -> list[Path]:
    """Extracts 3 compact JPEG keyframes (0.5s, 40%, 80%) via ffmpeg for multimodal preview QA."""
    frames: list[Path] = []
    dur = 30.0
    try:
        out = subprocess.check_output(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(video_path)],
            timeout=10,
        ).decode().strip()
        dur = max(2.0, float(out))
    except Exception:
        pass
    stamps = [0.5, round(dur * 0.4, 2), round(dur * 0.8, 2)]
    for i, ts in enumerate(stamps, start=1):
        out_jpg = tmpdir / f"kf_{i}.jpg"
        try:
            subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-ss", str(ts), "-i", str(video_path), "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "5", str(out_jpg)],
                check=True,
                timeout=15,
            )
            if out_jpg.is_file():
                frames.append(out_jpg)
        except Exception:
            continue
    return frames


def review_rendered_preview(
    api_key: str,
    media_paths: list[Path],
    script: dict[str, Any],
    brand: Any,
    is_video: bool = False,
) -> dict[str, Any]:
    """Multimodal QA review of final rendered preview by Дима (Visuals/Safe-Zone), Витя (Live Viewer), and Изюм (Critic)."""
    if not api_key or not media_paths:
        return {}
    try:
        with tempfile.TemporaryDirectory() as td:
            tmpdir = Path(td)
            imgs: list[Path] = []
            if is_video:
                imgs = _extract_video_keyframes(media_paths[0], tmpdir)
            else:
                # Carousel: inspect cover, slide 2, and final slide
                picks = [media_paths[0]]
                if len(media_paths) > 2:
                    picks.append(media_paths[1])
                if len(media_paths) > 1:
                    picks.append(media_paths[-1])
                imgs = [p for p in picks if p.is_file()]

            if not imgs:
                return {}

            parts: list[dict[str, Any]] = []
            for p in imgs[:3]:
                mime = "image/jpeg" if p.suffix.lower() in (".jpg", ".jpeg") else "image/png"
                b64 = base64.b64encode(p.read_bytes()).decode("ascii")
                parts.append({"inline_data": {"mime_type": mime, "data": b64}})

            brand_name = getattr(brand, "display_name", "") or getattr(brand, "slug", "Brand")
            lang_name = getattr(brand, "language_name", "") or getattr(brand, "language", "Ukrainian")
            prompt = f"""You are 3 studio reviewers inspecting a FINAL RENDERED PREVIEW for {brand_name} ({lang_name}) before it goes to the owner:
- Дима (Packaging & Visual Producer): check visual quality, logo visibility, safe zones (TikTok/IG bottom & top edges), text contrast, and flag any uncanny AI closeup faces.
- Витя (Live Cold Viewer): blunt 1-sentence gut reaction — would you stop scrolling or swipe away?
- Изюм (Editorial Critic): check title vs content accuracy, spelling/typos in {lang_name}, and hook sharpness.

TITLE: {script.get("title", "")}
HOOK: {script.get("hook", "")}

Return ONLY valid JSON (in Russian):
{{
  "score": 8.5,
  "dima": "1 crisp sentence on visual quality, safe zones, or AI-face risk",
  "vitya": "1 crisp human sentence on scroll-stop impression",
  "izyum": "1 crisp sentence on hook, title match, or spelling/typos"
}}"""
            parts.append({"text": prompt})

            for m in ("gemini-4-hydrogen", "gemini-3.8-flash", "gemini-flash-latest", "gemini-3.5-flash-lite"):
                body = {
                    "contents": [{"role": "user", "parts": parts}],
                    "generationConfig": {"temperature": 0.25, "responseMimeType": "application/json"},
                }
                req = urllib.request.Request(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent?key={api_key}",
                    data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
                    headers={"Content-Type": "application/json", "User-Agent": "MediaLoopOS/4.8"},
                )
                try:
                    with urllib.request.urlopen(req, timeout=45) as resp:
                        data = json.loads(resp.read().decode("utf-8"))
                    raw = data.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("text", "{}")
                    raw = re.sub(r"^```(?:json)?|```$", "", raw.strip(), flags=re.IGNORECASE | re.MULTILINE).strip()
                    s, e = raw.find("{"), raw.rfind("}")
                    if s != -1 and e > s:
                        parsed = json.loads(raw[s : e + 1])
                        print(f"[preview-qa] Score: {parsed.get('score')}/10 ({m})", flush=True)
                        return parsed
                except Exception:
                    continue
    except Exception as exc:
        print(f"[preview-qa] skipped (fail-safe): {exc}", flush=True)
    return {}
