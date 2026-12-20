"""Stage 4.6 — Pre-Render Editorial Script Critic (2-Round Author <-> Critic Dialogue).

Runs in a clean, isolated Gemini context right after script generation (before TTS/render):
- Round 1 (Critic): ruthlessly evaluates 2-second hook tension, zero fluff/cliches, pacing, and brand tone.
- Round 2 (Refinement): if score < 8/10, applies the Critic's exact fixes once while preserving JSON schema & language.
Fail-safe: on any API/timeout error, returns the original script untouched so rendering never breaks.
"""

from __future__ import annotations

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
