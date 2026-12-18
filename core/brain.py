"""The Brain (Stage 2.4): live Google Search research + brand-aligned pitch, script, carousel & visual prompts."""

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
    """Runs a live Google Search grounded pass for psychological evidence, TikTok SEO queries, and ambient tracks."""
    query_prompt = (
        f"Research three things using Google Search for an intellectual psychology short in language '{language}' "
        f"about the topic: '{topic}'.\n"
        f"1. 1-2 real, verifiable psychological mechanisms, cognitive biases, or peer-reviewed concepts related to this topic "
        f"(name the exact effect/author/mechanism; NEVER invent statistics or fake studies).\n"
        f"2. Top 6-8 real search keywords/phrases people type into TikTok/YouTube search in '{language}' about this topic.\n"
        f"3. 2-3 real, well-known calm/intellectual/cinematic TikTok background audio tracks "
        f"(exact Artist - Track Name) that fit spoken voiceover shorts.\n"
        f"Return a concise plain-text brief. Never invent studies or track names."
    )
    payload = {
        "contents": [{"parts": [{"text": query_prompt}]}],
        "tools": [{"google_search": {}}],
        "generationConfig": {"temperature": 0.3},
    }
    url = f"{API_BASE}/models/{model_name}:generateContent?key={api_key}"
    try:
        print(f"[brain] Running live Google Search research ({model_name})...", flush=True)
        resp = _http_json(url, payload=payload, timeout=60)
        parts = resp["candidates"][0]["content"]["parts"]
        brief = "".join(p.get("text", "") for p in parts).strip()
        if brief:
            print(f"[brain] Live research gathered ({len(brief)} chars).", flush=True)
            return brief[:2400]
    except Exception as exc:
        print(f"[brain] Live search grounding skipped ({exc}); continuing with core knowledge.", flush=True)
    return ""


def _parse_json_response(raw_text: str) -> dict[str, Any]:
    text = raw_text.strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.lower().startswith("json"):
            text = text[4:].strip()
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end != -1 and end > start:
        text = text[start : end + 1]
    return json.loads(text)


def build_script_prompt(
    brand: BrandKnowledge,
    topic: str,
    trend_brief: str,
    approved_pitch: dict[str, Any] | None = None,
    tier: str = "t3",
) -> str:
    trend_section = (
        f"\nLIVE GOOGLE SEARCH RESEARCH BRIEF:\n{trend_brief}\n"
        if trend_brief
        else "\nLIVE SEARCH BRIEF: unavailable (use established psychological mechanisms and widely known real ambient instrumental tracks; never invent studies).\n"
    )
    pitch_lock = ""
    if approved_pitch:
        pitch_lock = (
            "\nAPPROVED PITCH TO EXPAND (KEEP THIS EXACT ANGLE, TITLE, VALUE & KEY POINTS):\n"
            f"{json.dumps(approved_pitch, ensure_ascii=False)}\n"
        )

    return f"""You are The Brain of MediaLoop OS.
Generate a complete, research-grounded vertical content package (for T1 static card, T2 carousel, T3 auto-video, and T5 Google Flow studio) strictly in content language `{brand.language}` based ONLY on the brand Knowledge Layer below, the topic, and the live research brief.

TOPIC: {topic}

BRAND KNOWLEDGE LAYER:
{brand.as_prompt_context()}
{trend_section}{pitch_lock}
OUTPUT REQUIREMENTS:
Return ONLY valid JSON with this exact schema:
{{
  "title": "Short compelling title in {brand.language} (max 52 chars)",
  "pitch_summary": "1-2 crisp sentences in {brand.language} explaining the core psychological angle of this piece",
  "viewer_value": "1 specific, concrete takeaway or tool the viewer walks away with in {brand.language} (NEVER generic fluff)",
  "research_basis": "1-2 sentences in {brand.language} naming the real psychological mechanism, cognitive effect, or study backing this topic",
  "key_points": [
    "Concise point 1 for T1 static card (max 9 words, {brand.language})",
    "Concise point 2 (max 9 words, {brand.language})",
    "Concise point 3 (max 9 words, {brand.language})",
    "Concise point 4 (max 9 words, {brand.language})",
    "Concise point 5 (max 9 words, {brand.language})"
  ],
  "carousel_slides": [
    {{
      "headline": "Slide headline in {brand.language} (max 7 words)",
      "body": "2 crisp sentences explaining this slide's insight in {brand.language} (max 28 words)"
    }}
  ],
  "hook": "Opening 2-second hook line in {brand.language}",
  "beats": [
    {{
      "on_screen_text": "Punchy kinetic caption for screen (max 9 words, {brand.language})",
      "narration": "Natural spoken sentence for TTS voiceover ({brand.language})",
      "visual_prompt": "Detailed cinematic English image/video prompt for this specific beat (symbolic neo-noir psychology visual, lighting, subject, framing; STRICTLY NO clocks, watches, stopwatches, dials, numbers, screens, books with text, or letters)"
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
1. {"Create 8 to 10 deep analytical beats total. Total narration length: 95 to 125 words (around 42-55 seconds spoken), diving deeper into the psychological mechanism and real-world example." if tier == "t4" else "Create 5 to 6 beats total. Total narration length: 50 to 75 words (around 24-35 seconds spoken)."}
2. Every beat MUST have a unique, vivid English `visual_prompt` matching that exact sentence (never repeat the same scene; NEVER depict clocks, watches, stopwatches, dials, calendars, signs, or any object with numbers/letters — use hourglasses, light beams, architecture, shadows, chess pieces, nature, or silhouettes instead).
3. `key_points` MUST have 4 to 5 sharp, self-contained points suitable for an 8-10s T1 editorial card.
4. `carousel_slides` MUST have 5 to 6 slides (excluding cover) with punchy headlines and concrete body text for T2 carousel.
5. Beat 1 must deliver the hook immediately (no greetings, no "in this video").
6. No invented statistics, no fake studies, no unverified quotes.
7. `tiktok_hashtags` MUST contain EXACTLY 5 thematic hashtags in {brand.language}.
8. `tiktok_music.track` MUST be a real, existing track (never invent fake song names).
9. Proofread every `narration` and `on_screen_text` carefully for exact spelling and grammar in `{brand.language}` (zero typos).
10. If the topic violates compliance.md or triggers any of the 8 Loop Interruptions, set `qa_passed` to false and explain in `loop_interruption_reason`.
"""


def generate_script(
    api_key: str,
    brand: BrandKnowledge,
    topic: str,
    approved_pitch: dict[str, Any] | None = None,
    tier: str = "t3",
) -> dict[str, Any]:
    models = discover_text_models(api_key)
    trend_brief = ""
    if models:
        trend_brief = research_trends_and_music(api_key, models[0], topic, brand.language)

    prompt = build_script_prompt(brand, topic, trend_brief, approved_pitch=approved_pitch, tier=tier)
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
                print(f"[brain] Generating full package with {model_name}...", flush=True)
                resp = _http_json(url, payload=payload, timeout=90)
                parts = resp["candidates"][0]["content"]["parts"]
                raw_text = "".join(p.get("text", "") for p in parts).strip()
                script = _parse_json_response(raw_text)
                beats = script.get("beats")
                if not beats or not isinstance(beats, list):
                    raise ValueError("Model returned JSON without a valid 'beats' list")
                if tier == "t4":
                    wc = len(" ".join(str(b.get("narration", "")) for b in beats).split())
                    if len(beats) < 8 or wc < 85:
                        raise ValueError(
                            f"T4 script too short ({len(beats)} beats, {wc} words; need >=8 beats and >=85 words)"
                        )

                # Preserve approved pitch fields if present
                if approved_pitch:
                    for key in ("title", "pitch_summary", "viewer_value", "research_basis", "hook"):
                        if approved_pitch.get(key) and not script.get(key):
                            script[key] = approved_pitch[key]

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
                if any(k in str(exc) for k in ("HTTP 503", "HTTP 502", "T4 script too short")):
                    time.sleep(2)
                    continue
                break

    raise RuntimeError(f"All Gemini text models failed. Last error: {last_error}")
