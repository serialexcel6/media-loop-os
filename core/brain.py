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
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-flash-latest",
    "gemini-3.5-flash-lite",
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
    """Runs a live Google Search grounded pass for domain evidence, TikTok SEO queries, and ambient tracks."""
    query_prompt = (
        f"Research three things using Google Search for a sharp educational short in language '{language}' "
        f"about the topic: '{topic}'.\n"
        f"1. 1-2 real, verifiable facts, mechanisms, studies, or domain-authentic principles for this brand's niche "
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
    directives = getattr(brand, "council_directives", None) or []
    council_section = (
        "\nLATEST AI COUNCIL EDITORIAL GUIDANCE (apply as creative taste/angle only — NEVER override hard T1-T5 duration, visual, or typography rules):\n"
        + "\n".join(f"- {d}" for d in directives[:4])
        + "\n"
        if directives
        else ""
    )
    trend_section = (
        f"{council_section}\nLIVE GOOGLE SEARCH RESEARCH BRIEF:\n{trend_brief}\n"
        if trend_brief
        else "\nLIVE SEARCH BRIEF: unavailable (use established verifiable facts/mechanisms and widely known real ambient instrumental tracks; never invent studies).\n"
    )
    pitch_lock = ""
    if approved_pitch:
        pitch_lock = (
            "\nAPPROVED PITCH TO EXPAND (KEEP THIS EXACT ANGLE, TITLE & CORE INSIGHT; for T1 expand short pitch theses into 3 rich 18-26 word standalone paragraphs instead of short stubs):\n"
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
  "pitch_summary": "1-2 crisp sentences in {brand.language} explaining the core editorial angle of this piece",
  "viewer_value": "1 specific, concrete takeaway or tool the viewer walks away with in {brand.language} (NEVER generic fluff)",
  "research_basis": "1-2 sentences in {brand.language} naming the real verifiable source, mechanism, fact, or study backing this topic",
  "key_points": [
    "Rich numbered insight 1 for T1 editorial poster (18-26 words in {brand.language}: real study/fact/mechanism, wrap ONE key 2-4 word phrase in **double asterisks** for gold emphasis)",
    "Rich numbered insight 2 (18-26 words in {brand.language}: how this exact trap plays out in real conversation/life, wrap ONE key 2-4 word phrase in **double asterisks**)",
    "Rich numbered insight 3 (18-26 words in {brand.language}: concrete practical counter-move, wrap ONE key 2-4 word phrase in **double asterisks**)"
  ],
  "t1_closing": "Strong 2-sentence closing reflection + sharp personal question for T1 bottom (16-26 words in {brand.language}, wrap ONE closing 3-5 word punchline phrase in **double asterisks** for gold emphasis; NEVER generic fluff)",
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
      "visual_prompt": "Detailed cinematic English image prompt tailored freshly to THIS beat (prefer atmospheric wide/medium shots, human silhouettes from behind or in shadow/side-profile, dramatic architecture, light beams, rain on glass, mirrors, or symbolic objects; STRICTLY NO isolated close-ups of hands/palms/fingers/necks, NO uncanny frontal AI face close-ups, NO clocks, watches, numbers, screens, or text)"
    }}
  ],
  "telegram_caption": "Clean native Telegram channel post in {brand.language} (2-3 crisp sentences: hook + key insight + subtle discussion question; NO hashtag spam)",
  "tiktok_seo_caption": "TikTok Search SEO description in {brand.language} (2-3 natural sentences weaving real high-intent search keywords smoothly into readable prose)",
  "tiktok_hashtags": ["#tag1", "#tag2", "#tag3", "#tag4", "#tag5"],
  "music_mood": "dark | calm | tension",
  "voice_cast": {{
    "voice_name": "Algenib | Orus | Enceladus | Kore | Gacrux | Despina",
    "gender": "male | female",
    "voice_style": "English delivery direction tailored to THIS topic: crisp, confident, slightly brisk modern Shorts pace with tight natural pauses (NEVER slow, overly dramatic, or drawn-out)"
  }},
  "tiktok_music": {{
    "track": "Exact Artist - Track Title (real track suited for background under voiceover)",
    "mood": "Short mood description in {brand.language}",
    "volume_pct": "10%"
  }},
  "youtube_title": "Searchable YouTube Shorts title in {brand.language} without #Shorts hashtag (max 95 chars)",
  "youtube_description": "2-3 sentence searchable YouTube Shorts description in {brand.language} with 3-5 hashtags",
  "qa_passed": true,
  "qa_notes": "Brief verification note in English checking Brand Passport rules and the 8 Loop Interruption triggers",
  "loop_interruption_reason": ""
}}

STRICT RULES:
1. {"Create 9 to 10 fast-paced visual beats total. Total narration length: STRICTLY 68 to 82 words (36-45 seconds spoken — NEVER over 48s, so each visual scene cuts every ~3.5-4.5s on a punchline!)." if tier == "t4" else "Create 5 to 6 beats total. Total narration length: 50 to 70 words (around 20-25 seconds spoken)."}
2. DIRECTOR-GRADE STORYTELLING ARC (MANDATORY): Write the narration as ONE cohesive, gripping spoken monologue directed by a screenwriter — NEVER a dry list of disconnected tips. Structure the beats into a clear 4-act emotional arc: (a) Beat 1 = sharp paradox/tension hook (zero greetings), (b) Beats 2–3 = vivid everyday micro-scene the viewer immediately recognizes, (c) Middle beats = the deeper hidden turn/mechanism (why this actually happens), (d) Final 1–2 beats = concrete mental shift + one unforgettable closing line with lingering aftertaste. Every sentence must flow seamlessly out of the previous one. CRITICAL PROMISE CHECK: If the title, hook, or pitch promises a concrete phrase, question, or counter-move, you MUST deliver that exact quotable phrase verbatim inside the narration — never stay abstract!
2b. CINEMATIC VISUAL FRAMING & VARIETY (MANDATORY — ZERO UNCANNY AI FACES): Every beat MUST have a unique, vivid English `visual_prompt`. STRICTLY FORBID ANY close-up or medium-close human faces or frontal portraits (AI faces create uncanny valley and repel viewers!). NEVER start Beat 1 or end the final beat with a pitch-black empty room or static empty chair, and NEVER repeat the same back-of-head silhouette across more than 2 consecutive beats — actively vary framing across beats (dramatic architectural light shafts, rain streaks on glass, wet city reflections, backlit side-profile in mist, wide brutalist staircase, symbolic still-life objects in warm-gold rim light). NEVER depict clocks, watches, numbers, screens, or text. Also ensure any number in the title (e.g. "3 pauses") matches the exact count delivered in the narration!
3. `key_points` MUST have EXACTLY 3 rich, high-substance editorial paragraphs (18–26 words each: 1=real fact/mechanism, 2=how it works in real life, 3=concrete counter-move), each with one **bold gold** phrase and proper Ukrainian em-dashes (—). `t1_closing` MUST be a sharp closing insight + direct question.
4. `carousel_slides` MUST have 5 to 6 slides (excluding cover) with punchy headlines and concrete body text for T2 carousel.
5. Beat 1 must deliver the hook immediately (no greetings, no "in this video").
6. No invented statistics, no fake studies, no unverified quotes.
7. `tiktok_hashtags` MUST contain EXACTLY 5 thematic hashtags in {brand.language}.
8. `tiktok_music.track` MUST be a real, existing track (never invent fake song names).
9. Proofread every `title`, `hook`, `narration`, and `on_screen_text` carefully for exact literary standard spelling, grammar, and idiomatic vocabulary in `{brand.language}` (zero typos, zero Russianisms/calques, zero surzhyk).
10. If the topic violates compliance.md or triggers any of the 8 Loop Interruptions, set `qa_passed` to false and explain in `loop_interruption_reason`.
"""



def build_t5_cinema_prompt(
    brand: BrandKnowledge,
    topic: str,
    trend_brief: str,
    approved_pitch: dict[str, Any] | None = None,
) -> str:
    """Flagship T5 Mini-Film Studio prompt: Screenwriter + Marketer + Art Director (Visual Bible) + Director/DP Shot List."""
    trend_section = (
        f"\nLIVE GOOGLE SEARCH RESEARCH BRIEF:\n{trend_brief}\n"
        if trend_brief
        else "\nLIVE SEARCH BRIEF: unavailable (use established verifiable facts/mechanisms; never invent studies).\n"
    )
    pitch_lock = ""
    if approved_pitch:
        pitch_lock = (
            "\nAPPROVED PITCH TO EXPAND INTO A MINI-FILM (KEEP THIS EXACT ANGLE, TITLE & CORE INSIGHT):\n"
            f"{json.dumps(approved_pitch, ensure_ascii=False)}\n"
        )

    return f"""You are the Lead Showrunner, Screenwriter, Art Director, Director of Photography, and Retention Strategist of MediaLoop OS (T5 Flagship Cinema Studio).
Create a cohesive 45–58 second vertical mini-film package strictly in content language `{brand.language}` for Google Flow (Veo 3.1 + Nano Banana Pro).

TOPIC: {topic}

BRAND KNOWLEDGE LAYER:
{brand.as_prompt_context()}
{trend_section}{pitch_lock}
OUTPUT REQUIREMENTS:
Return ONLY valid JSON with this exact schema:
{{
  "title": "Short cinematic title in {brand.language} (max 52 chars)",
  "pitch_summary": "1-2 crisp sentences in {brand.language} explaining the core editorial angle",
  "viewer_value": "1 specific, concrete mental shift or practical takeaway in {brand.language}",
  "research_basis": "1-2 sentences in {brand.language} naming the real verifiable source, mechanism, fact, or study",
  "visual_bible": {{
    "world": "A FRESH, topic-specific visual universe invented from scratch for THIS exact script (choose the authentic era, geography, architecture, nature, or interior that truly belongs to this topic—NEVER default to generic brutalist concrete or dark tunnels)",
    "protagonist_or_motif": "A topic-native recurring character, pair of hands, or symbolic visual anchor tailored to THIS story (vary age, gender, attire, or use non-human/environmental storytelling when it fits better—NEVER default to a generic man in a dark coat)",
    "color_palette": "A fresh, cohesive 2-3 color palette chosen specifically for THIS topic's mood (e.g., daylight forest greens & parchment, sunlit terracotta & ivory, crisp winter daylight, warm library oak & gold, muted urban rain, or dark moody tones ONLY if the topic genuinely calls for darkness)",
    "lighting_and_lens": "Topic-appropriate cinematography, lighting, and lens style (e.g., soft natural daylight, golden-hour documentary, crisp studio macro, handheld realism, or moody evening light—match the story, never force one fixed preset)"
  }},
  "key_points": ["Point 1", "Point 2", "Point 3", "Point 4", "Point 5"],
  "carousel_slides": [
    {{"headline": "Headline", "body": "2 crisp sentences"}}
  ],
  "hook": "Opening 2-second pattern-interrupt hook in {brand.language}",
  "beats": [
    {{
      "act": "Act 1: Hook | Act 2: Mechanism | Act 3: Climax | Act 4: Shift",
      "shot_type": "ECU (Macro) | Close-Up | Medium | Wide | OTS",
      "camera_move": "Slow push-in | Static locked | Slow pan | Subtle handheld drift | Slow pull-back",
      "flow_tool": "VEO_3_1 | NANO_BANANA",
      "on_screen_text": "Punchy caption in {brand.language} (max 8 words)",
      "narration": "Rhythmic spoken line in {brand.language} (use natural pauses with punctuation for expressive voiceover)",
      "visual_prompt": "Full self-contained English Google Flow prompt embedding the Visual Bible, exact shot_type, camera_move, lighting, subject, and mood (9:16 vertical; STRICTLY NO clocks, watches, stopwatches, dials, numbers, screens, books with text, or letters)"
    }}
  ],
  "telegram_caption": "Clean native Telegram channel post in {brand.language} (2-3 crisp sentences + subtle discussion question; NO hashtag spam)",
  "tiktok_seo_caption": "TikTok Search SEO description in {brand.language} (2-3 natural sentences)",
  "tiktok_hashtags": ["#tag1", "#tag2", "#tag3", "#tag4", "#tag5"],
  "music_mood": "dark | calm | tension",
  "voice_cast": {{
    "voice_name": "Algenib | Orus | Enceladus | Kore | Gacrux | Despina",
    "gender": "male | female",
    "voice_style": "English delivery direction tailored from scratch to THIS specific topic and brand tone (specify exact pace, emotion, suspense, warmth, or intensity that fits THIS story)"
  }},
  "tiktok_music": {{
    "track": "Exact Artist - Track Title (real ambient/cinematic track)",
    "mood": "Short mood description in {brand.language}",
    "volume_pct": "10%"
  }},
  "youtube_title": "Searchable YouTube Shorts title in {brand.language} without #Shorts (max 95 chars)",
  "youtube_description": "2-3 sentence searchable description in {brand.language} with 3-5 hashtags",
  "qa_passed": true,
  "qa_notes": "Brief verification note in English",
  "loop_interruption_reason": ""
}}

STRICT CINEMA RULES:
1. Build a 4-Act Micro-Film with 8 to 10 beats total (95 to 130 words total narration, ~45–58 seconds spoken):
   - Act 1 (Beats 1–2): FAST pacing — 2 short, razor-sharp hook lines (6–10 words each) so the first 6 seconds cut dynamically.
   - Act 2 (Beats 3–5): Hidden underlying mechanism — deeper, measured sentences (12–18 words each).
   - Act 3 (Beats 6–8): Visceral real-life scene / emotional climax.
   - Act 4 (Beats 9–10): Paradigm shift + save-worthy closing line.
2. FRESH VISUAL WORLD PER VIDEO + WITHIN-VIDEO CONTINUITY (CRITICAL): Invent a completely fresh visual world, setting, color palette, and lighting tailored to THIS exact topic (do NOT recycle generic neo-noir, brutalist concrete, blue-amber lighting, or black coats across unrelated topics). Within THIS single video, every `visual_prompt` MUST stay faithful to this script's own `visual_bible` so all shots feel like one cohesive film — NEVER mix unrelated metaphors. If a human character appears across multiple shots in this video, repeat their exact appearance and clothing from this script's `visual_bible.protagonist_or_motif` consistently (never shirtless/bare chest or sudden outfit swaps).
2b. ADAPTIVE VOICE & MOOD CASTING (`voice_cast`): Choose the best narrator gender, studio voice, and emotional delivery purely for THIS exact topic and the brand's tone — Male: `Algenib` (deep resonant), `Orus` (firm articulate), `Enceladus` (soft intimate); Female: `Kore` (clear confident), `Gacrux` (mature grounded), `Despina` (smooth warm). Tailor `voice_style` from scratch to THIS story's true mood (whether suspenseful, warm, curious, light, contemplative, or intense—never force a gloomy tone on a light or warm topic).
3. SHOT VARIETY: Alternate `shot_type` across consecutive beats (e.g., Close-Up -> Wide -> ECU Macro -> Medium) to sustain visual tension.
4. SMART FLOW BUDGET: Assign `"flow_tool": "VEO_3_1"` to EXACTLY 2 or 3 hero shots (Shot 1 Hook + main Climax shot + optional final shot), and `"NANO_BANANA"` to the remaining 5–7 shots.
5. NO TEXT/CLOCKS: NEVER depict clocks, watches, stopwatches, dials, calendars, signs, phone screens, or any object with numbers or letters.
6. Proofread every `{brand.language}` sentence for exact orthography and natural rhythm (zero typos).
7. `tiktok_hashtags` MUST contain EXACTLY 5 thematic hashtags in `{brand.language}`.
8. No invented statistics, no fake studies, no fake track names.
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

    if tier == "t5":
        prompt = build_t5_cinema_prompt(brand, topic, trend_brief, approved_pitch=approved_pitch)
    else:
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
                    if len(beats) < 8 or wc < 58:
                        raise ValueError(
                            f"T4 script too short ({len(beats)} beats, {wc} words; need >=8 beats and 70-100 words)"
                        )
                    if wc > 92:
                        # Hard cap so T4 stays strictly 36-46 seconds spoken (~3.5-4.5s per scene)
                        tighten_prompt = (
                            f"Tighten this {brand.language} vertical video script to STRICTLY 68-82 words total across "
                            f"the SAME {len(beats)} beats (around 36-44 seconds spoken). Keep the exact 4-act arc, sharp hook, "
                            f"and every visual_prompt (NO closeup/frontal faces). Return ONLY valid JSON with the exact same schema:\n"
                            + json.dumps(script, ensure_ascii=False)
                        )
                        try:
                            t_resp = _http_json(
                                url,
                                payload={
                                    "contents": [{"parts": [{"text": tighten_prompt}]}],
                                    "generationConfig": {"temperature": 0.35, "responseMimeType": "application/json"},
                                },
                                timeout=60,
                            )
                            t_raw = "".join(p.get("text", "") for p in t_resp["candidates"][0]["content"]["parts"]).strip()
                            t_script = _parse_json_response(t_raw)
                            t_beats = t_script.get("beats")
                            if isinstance(t_beats, list) and len(t_beats) >= 7:
                                new_wc = len(" ".join(str(b.get("narration", "")) for b in t_beats).split())
                                if 55 <= new_wc < wc:
                                    print(f"[brain] Tightened T4 script from {wc} -> {new_wc} words.", flush=True)
                                    script = t_script
                                    beats = t_beats
                        except Exception as t_exc:
                            print(f"[brain] T4 word-cap tighten warning (keeping original {wc}w): {t_exc}", flush=True)
                elif tier == "t5":
                    wc = len(" ".join(str(b.get("narration", "")) for b in beats).split())
                    if len(beats) < 8 or wc < 85:
                        raise ValueError(
                            f"T5 script too short ({len(beats)} beats, {wc} words; need >=8 beats and >=85 words)"
                        )
                    if not isinstance(script.get("visual_bible"), dict):
                        raise ValueError("T5 cinema script missing visual_bible")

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
                if any(k in str(exc) for k in ("HTTP 503", "HTTP 502", "script too short", "missing visual_bible")):
                    time.sleep(2)
                    continue
                break

    raise RuntimeError(f"All Gemini text models failed. Last error: {last_error}")
