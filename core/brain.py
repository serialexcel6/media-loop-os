"""The Brain: generates brand-aligned short-form scripts via Gemini REST API."""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from typing import Any

from core.brand_loader import BrandKnowledge

API_BASE = "https://generativelanguage.googleapis.com/v1beta"
PREFERRED_TEXT_MODELS = (
    "gemini-3.8-flash",
    "gemini-3.5-flash-lite",
    "gemini-flash-latest",
    "gemini-flash-lite-latest",
)


def _http_json(url: str, payload: dict[str, Any] | None = None, timeout: int = 90) -> dict[str, Any]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Gemini API HTTP {exc.code}: {body[:600]}") from exc


def discover_text_models(api_key: str) -> list[str]:
    candidates = list(PREFERRED_TEXT_MODELS)
    try:
        data = _http_json(f"{API_BASE}/models?key={api_key}", timeout=30)
        for model in data.get("models", []):
            name = model.get("name", "").replace("models/", "")
            methods = model.get("supportedGenerationMethods", [])
            if (
                "generateContent" in methods
                and "flash" in name.lower()
                and "tts" not in name.lower()
                and "image" not in name.lower()
                and "audio" not in name.lower()
                and "2.0" not in name
                and "2.5" not in name
                and name not in candidates
            ):
                candidates.append(name)
    except Exception as exc:
        print(f"[brain] Model discovery warning (using defaults): {exc}", flush=True)
    return candidates


def build_script_prompt(brand: BrandKnowledge, topic: str) -> str:
    return f"""You are The Brain of MediaLoop OS.
Generate a high-retention vertical short video script (Format A, 20-35 seconds) strictly in content language `{brand.language}` based ONLY on the brand Knowledge Layer below and the requested topic.

TOPIC: {topic}

BRAND KNOWLEDGE LAYER:
{brand.as_prompt_context()}

OUTPUT REQUIREMENTS:
Return ONLY valid JSON with this exact schema:
{{
  "title": "Short compelling title in {brand.language} (max 55 chars)",
  "hook": "Opening 2-second hook line in {brand.language}",
  "beats": [
    {{
      "on_screen_text": "Punchy kinetic caption for screen (max 9 words, {brand.language})",
      "narration": "Natural spoken sentence for TTS voiceover ({brand.language})"
    }}
  ],
  "caption": "2-3 sentence social post caption in {brand.language}",
  "hashtags": ["#tag1", "#tag2", "#tag3", "#tag4"],
  "qa_passed": true,
  "qa_notes": "Brief verification note in English checking rules.md and the 8 Loop Interruption triggers",
  "loop_interruption_reason": ""
}}

STRICT RULES:
1. Create 5 to 6 beats total. Total narration length: 45 to 70 words (around 22-32 seconds spoken).
2. Beat 1 must deliver the hook immediately (no greetings, no "in this video").
3. No invented statistics, no fake studies, no unverified quotes.
4. Write natural, clean spoken {brand.language} in `narration` (avoid stage directions, brackets, or English notes).
5. If the topic violates compliance.md or triggers any of the 8 Loop Interruptions (medical/legal advice, unverified factual claim, etc.), set `qa_passed` to false and explain in `loop_interruption_reason`.
"""


def generate_script(api_key: str, brand: BrandKnowledge, topic: str) -> dict[str, Any]:
    prompt = build_script_prompt(brand, topic)
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.65,
            "responseMimeType": "application/json",
        },
    }

    last_error: Exception | None = None
    for model_name in discover_text_models(api_key):
        url = f"{API_BASE}/models/{model_name}:generateContent?key={api_key}"
        for attempt in range(2):
            try:
                print(f"[brain] Generating script with {model_name}...", flush=True)
                resp = _http_json(url, payload=payload, timeout=90)
                parts = resp["candidates"][0]["content"]["parts"]
                raw_text = "".join(p.get("text", "") for p in parts).strip()
                if raw_text.startswith("```"):
                    raw_text = raw_text.strip("`")
                    if raw_text.lower().startswith("json"):
                        raw_text = raw_text[4:].strip()
                script = json.loads(raw_text)
                if not script.get("beats") or not isinstance(script["beats"], list):
                    raise ValueError("Model returned JSON without a valid 'beats' list")
                script["_model"] = model_name
                return script
            except Exception as exc:
                print(f"[brain] {model_name} attempt {attempt + 1} failed: {exc}", flush=True)
                last_error = exc
                if "HTTP 503" in str(exc) or "HTTP 502" in str(exc):
                    time.sleep(2)
                    continue
                break

    raise RuntimeError(f"All Gemini text models failed. Last error: {last_error}")
