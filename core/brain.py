"""The Brain (Stage 2.2): live Google Search trend/SEO/music research + brand-aligned script generation."""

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


def research_trends_and_music(api_key: str, model_name: str, topic: str, language: str) -> str:
    """Runs a live Google Search grounded pass for TikTok Search SEO queries and trending ambient tracks."""
    query_prompt = (
        f"Research two things using Google Search for a short vertical video in language '{language}' "
        f"about the topic: '{topic}'.\n"
        f"1. Top 6-8 real search keywords/phrases people type into TikTok/YouTube search in '{language}' "
        f"about this topic.\n"
        f"2. 2-3 real, well-known calm/intellectual/cinematic TikTok background audio tracks "
        f"(exact Artist - Track Name) that fit spoken voiceover shorts (no lyrics overpowering speech).\n"
        f"Return a concise plain-text brief. Never invent track names; list only real verified tracks."
    )
    payload = {
        "contents": [{"parts": [{"text": query_prompt}]}],
        "tools": [{"google_search": {}}],
        "generationConfig": {"temperature": 0.3},
    }
    url = f"{API_BASE}/models/{model_name}:generateContent?key={api_key}"
    try:
        print(f"[brain] Running live Google Search SEO & music research ({model_name})...", flush=True)
        resp = _http_json(url, payload=payload, timeout=60)
        parts = resp["candidates"][0]["content"]["parts"]
        brief = "".join(p.get("text", "") for p in parts).strip()
        if brief:
            print(f"[brain] Live SEO/music research gathered ({len(brief)} chars).", flush=True)
            return brief[:2000]
    except Exception as exc:
        print(f"[brain] Live search grounding skipped ({exc}); continuing with core knowledge.", flush=True)
    return ""


def build_script_prompt(brand: BrandKnowledge, topic: str, trend_brief: str) -> str:
    trend_section = (
        f"\nLIVE SEARCH SEO & MUSIC RESEARCH BRIEF:\n{trend_brief}\n"
        if trend_brief
        else "\nLIVE SEARCH BRIEF: unavailable (use natural search phrases and only widely known real ambient instrumental tracks).\n"
    )
    return f"""You are The Brain of MediaLoop OS.
Generate a high-retention vertical short video script (Format A, 20-35 seconds) AND platform-native publishing metadata strictly in content language `{brand.language}` based ONLY on the brand Knowledge Layer below, the topic, and the live research brief.

TOPIC: {topic}

BRAND KNOWLEDGE LAYER:
{brand.as_prompt_context()}
{trend_section}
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
  "telegram_caption": "Clean native Telegram channel post in {brand.language} (2-3 crisp sentences: hook + key insight + subtle discussion question; NO hashtag spam)",
  "tiktok_seo_caption": "TikTok Search SEO description in {brand.language} (2-3 natural sentences weaving real high-intent search keywords smoothly into readable prose)",
  "tiktok_hashtags": ["#tag1", "#tag2", "#tag3", "#tag4", "#tag5"],
  "music_mood": "dark | calm | tension",
  "tiktok_music": {{
    "track": "Exact Artist - Track Title (real track suited for background under voiceover)",
    "mood": "Short mood description in {brand.language}",
    "volume_pct": "5-8%"
  }},
  "youtube_title": "Searchable YouTube Shorts title in {brand.language} without #Shorts hashtag (max 95 chars)",
  "youtube_description": "2-3 sentence searchable YouTube Shorts description in {brand.language} with 3-5 hashtags",
  "qa_passed": true,
  "qa_notes": "Brief verification note in English checking rules.md and the 8 Loop Interruption triggers",
  "loop_interruption_reason": ""
}}

STRICT RULES:
1. Create 5 to 6 beats total. Total narration length: 45 to 70 words (around 22-32 seconds spoken).
2. Beat 1 must deliver the hook immediately (no greetings, no "in this video").
3. No invented statistics, no fake studies, no unverified quotes.
4. `tiktok_hashtags` MUST contain EXACTLY 5 thematic hashtags in {brand.language} (mix of 2 broad niche + 2 specific topic + 1 local/format tag).
5. `tiktok_music.track` MUST be a real, existing track (never invent fake song names).
6. If the topic violates compliance.md or triggers any of the 8 Loop Interruptions, set `qa_passed` to false and explain in `loop_interruption_reason`.
"""


def generate_script(api_key: str, brand: BrandKnowledge, topic: str) -> dict[str, Any]:
    models = discover_text_models(api_key)
    trend_brief = ""
    if models:
        trend_brief = research_trends_and_music(api_key, models[0], topic, brand.language)

    prompt = build_script_prompt(brand, topic, trend_brief)
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.65,
            "responseMimeType": "application/json",
        },
    }

    last_error: Exception | None = None
    for model_name in models:
        url = f"{API_BASE}/models/{model_name}:generateContent?key={api_key}"
        for attempt in range(2):
            try:
                print(f"[brain] Generating script & SEO kit with {model_name}...", flush=True)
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
                # Normalize backward-compatible fields
                hashtags = [str(h).strip() for h in script.get("tiktok_hashtags", []) if str(h).strip()][:5]
                script["tiktok_hashtags"] = hashtags
                script["hashtags"] = hashtags
                script["caption"] = script.get("telegram_caption") or script.get("tiktok_seo_caption") or ""
                script["_model"] = model_name
                script["_has_live_research"] = bool(trend_brief)
                return script
            except Exception as exc:
                print(f"[brain] {model_name} attempt {attempt + 1} failed: {exc}", flush=True)
                last_error = exc
                if "HTTP 503" in str(exc) or "HTTP 502" in str(exc):
                    time.sleep(2)
                    continue
                break

    raise RuntimeError(f"All Gemini text models failed. Last error: {last_error}")
