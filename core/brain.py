"""The Brain (Stage 2.4): live Google Search research + brand-aligned pitch, script, carousel & visual prompts."""

from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
from typing import Any

from core.brand_loader import BrandKnowledge
from core.http_retry import urlopen_with_retry
from core.uk_purity import audit_script_ukrainian, is_ukrainian_lang, ukrainian_purity_prompt_block

API_BASE = "https://generativelanguage.googleapis.com/v1beta"
PREFERRED_TEXT_MODELS = (
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-flash-latest",
    "gemini-3.5-flash-lite",
)


def _http_json(
    url: str,
    payload: dict[str, Any] | None = None,
    timeout: int = 45,
    api_key: str = "",
    max_attempts: int = 1,
) -> dict[str, Any]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers: dict[str, str] = {"Content-Type": "application/json"} if data is not None else {}
    if api_key:
        headers["x-goog-api-key"] = api_key
    req = urllib.request.Request(url, data=data, headers=headers)
    try:
        with urlopen_with_retry(req, timeout=timeout, max_attempts=max_attempts) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Gemini API HTTP {exc.code}: {body[:600]}") from exc


def discover_text_models(api_key: str) -> list[str]:
    candidates = list(PREFERRED_TEXT_MODELS)
    try:
        data = _http_json(f"{API_BASE}/models", timeout=15, api_key=api_key, max_attempts=1)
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
    url = f"{API_BASE}/models/{model_name}:generateContent"
    try:
        print(f"[brain] Running live Google Search research ({model_name})...", flush=True)
        resp = _http_json(url, payload=payload, timeout=25, api_key=api_key, max_attempts=1)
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


def _sanitize_youtube_title(raw_title: str, fallback: str = "") -> str:
    """Strips #Shorts tags and textbook pipe ('|') subtitles so YouTube Shorts titles stay punchy <=72 chars."""
    txt = str(raw_title or fallback or "").strip()
    if not txt:
        return ""
    txt = re.sub(r"#shorts\b", "", txt, flags=re.IGNORECASE).strip()
    if "|" in txt:
        left = txt.split("|", 1)[0].strip(" —–-:")
        if len(left) >= 12:
            txt = left
        else:
            txt = re.sub(r"\s*\|\s*", " — ", txt).strip()
    txt = re.sub(r"\s+", " ", txt).strip(" —–-|")
    if len(txt) > 72:
        cut = txt[:72].rsplit(" ", 1)[0].strip(" ,;—–-:")
        txt = cut if len(cut) >= 24 else txt[:72].strip()
    return txt or str(fallback or "").strip()[:72]


def _build_sfx_prompt_block(sfx_catalog: list[str] | None) -> tuple[str, str]:
    """Returns (prompt_section, json_schema_snippet) for full grouped AI Sound Design from 04-MUSIC/sfx/."""
    names = sorted({str(n).strip() for n in (sfx_catalog or []) if str(n).strip()})
    if not names:
        return "", ""
    groups: dict[str, list[str]] = {
        "Impacts/Hits": [],
        "Whooshes/Transitions": [],
        "Risers/Tension": [],
        "Heartbeats/Clicks": [],
        "Ambience/Other": [],
    }
    for nm in names[:120]:
        low = nm.lower()
        if any(k in low for k in ("riser", "suspense", "build")):
            groups["Risers/Tension"].append(nm)
        elif any(k in low for k in ("impact", "boom", "hit", "thud", "crash", "drop")):
            groups["Impacts/Hits"].append(nm)
        elif any(k in low for k in ("whoosh", "swoosh", "swish", "swipe", "rewind", "breath", "pulse")):
            groups["Whooshes/Transitions"].append(nm)
        elif any(k in low for k in ("heartbeat", "click", "shutter", "snap", "clock", "tick", "flick")):
            groups["Heartbeats/Clicks"].append(nm)
        else:
            groups["Ambience/Other"].append(nm)
    group_lines = [
        f"  - {cat}: [" + ", ".join(f'"{x}"' for x in items) + "]"
        for cat, items in groups.items()
        if items
    ]
    listed_block = "\n".join(group_lines)
    section = (
        f"\nAVAILABLE SOUND & AMBIENCE LIBRARY (`04-MUSIC/sfx/`, {len(names)} files):\n{listed_block}\n"
        "AI SOUND DESIGN RULES (OPTIONAL — USE ONLY WHEN IT GENUINELY SERVES THE STORY/SCENE):\n"
        "- Pick filenames STRICTLY VERBATIM from the library above (NEVER invent filenames).\n"
        "- `ambient_bed`: Pick an atmospheric track (e.g., rain, wind, thunder, dark tunnel, static) ONLY if the story setting or mood truly benefits from it. Leave empty string if clean music fits better.\n"
        "- `ambient_mode`: Use `layer` to blend it softly as a 3rd atmospheric layer under voice + music, OR `replace_music` to replace background music completely with raw atmosphere when weather/ambience hits harder.\n"
        "- `sfx_cues`: 0 to 3 sharp, motivated sound cues timed to `hook`, `scene_2`..`scene_N`, `climax`, or `ending` (exact cut timestamps are synced automatically; `riser_*` swells INTO the target cut and lands right on the beat). Never spam unrelated sounds.\n"
    )
    schema = (
        '  "sound_design": {\n'
        '    "ambient_bed": "Exact filename from library or empty string",\n'
        '    "ambient_mode": "layer | replace_music",\n'
        '    "ambient_volume_pct": 12,\n'
        '    "sfx_cues": [{"file": "Exact filename from library", "at": "hook | scene_2 | climax | ending", "duration_sec": 1.4}]\n'
        '  },\n'
    )
    return section, schema


def build_script_prompt(
    brand: BrandKnowledge,
    topic: str,
    trend_brief: str,
    approved_pitch: dict[str, Any] | None = None,
    tier: str = "t3",
    sfx_catalog: list[str] | None = None,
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

    sfx_section, sfx_schema = _build_sfx_prompt_block(sfx_catalog)
    return f"""You are The Brain of MediaLoop OS.
Generate a complete, research-grounded vertical content package (for T1 static card, T2 carousel, T3 auto-video, and T5 Google Flow studio) strictly in content language `{brand.language}` based ONLY on the brand Knowledge Layer below, the topic, and the live research brief.

TOPIC: {topic}

BRAND KNOWLEDGE LAYER:
{brand.as_prompt_context()}
{trend_section}{pitch_lock}{sfx_section}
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
      "headline": "Slide headline in {brand.language} (max 6 words, everyday human tension — NO academic jargon)",
      "body": "2 crisp sentences using direct 2nd-person singular address explaining this slide's insight in {brand.language} (max 26 words, wrap ONE key 2-4 word phrase in **double asterisks**)",
      "visual_prompt": "Unique atmospheric dark-noir English photo prompt for THIS slide (mix architectural spaces, light beams, rain on glass, symbolic objects, shadows — ZERO people or faces, NO repeated silhouettes, NO text/clocks)"
    }}
  ],
  "first_comment": "Short polarizing pinned first comment in {brand.language} using direct 2nd-person singular address (1-2 sentences inviting viewers to share their experience in comments)",
  "hook": "Opening 2-second hook line in {brand.language}",
  "beats": [
    {{
      "on_screen_text": "Punchy kinetic caption for screen (max 9 words, {brand.language})",
      "narration": "Natural spoken sentence for TTS voiceover ({brand.language})",
      "visual_prompt": "Detailed cinematic English image prompt tailored freshly to THIS beat (prefer atmospheric wide/medium shots, human silhouettes from behind or in shadow/side-profile, dramatic architecture, light beams, rain on glass, mirrors, or symbolic objects; STRICTLY NO isolated close-ups of hands/palms/fingers/necks, NO uncanny frontal AI face close-ups, NO clocks, watches, numbers, screens, or text)"
    }}
  ],
  "telegram_caption": "Clean native Telegram channel post in {brand.language} (2-3 crisp sentences: hook + key insight + subtle discussion question; no hashtags)",
  "tiktok_seo_caption": "In {brand.language}, write 1-2 short conversational sentences about a concrete everyday moment. Use one relevant search phrase naturally. No lecture, clinical labels, video references or summary of what the reader will learn.",
  "tiktok_hashtags": ["2-5 distinct niche hashtags in {brand.language} as separate strings, most specific first, anchored in the situation and search intent"],
  "instagram_caption": "Write an original caption in {brand.language}. Start with an everyday situation or a question people search for, then one concrete takeaway from this story. Two short paragraphs. No summary, platform names, format labels or inline hashtags.",
  "instagram_hashtags": ["2-4 distinct topic hashtags in {brand.language} as separate strings. Match the exact problem, behaviour and practical response. No engagement bait, platform or format tags."],
  "youtube_keywords": ["2-4 natural phrases a viewer would type in {brand.language}, each a separate string without #, closely matching the title and spoken content"],
  "youtube_hashtags": ["1-3 precise subject hashtags in {brand.language} as separate strings. Avoid platform, format, viral and generic reach tags."],
  "music_mood": "dark | calm | tension",
{sfx_schema}  "voice_cast": {{
    "voice_name": "Algenib | Orus | Enceladus | Algieba | Kore | Gacrux | Despina",
    "gender": "male | female",
    "voice_style": "English delivery direction tailored to THIS topic: brisk, crisp, slightly fast modern Shorts cadence (~2.6 words/sec) with tight natural pauses (NEVER slow, contemplative, overly dramatic, or drawn-out)"
  }},
  "tiktok_music": {{
    "track": "Exact Artist - Track Title (real track suited for background under voiceover)",
    "mood": "Short mood description in {brand.language}",
    "volume_pct": "10%"
  }},
  "youtube_title": "Punchy, scroll-stopping YouTube Shorts title in {brand.language} without #Shorts and WITHOUT vertical pipe '|' (max 70 chars; open first 3-4 words with a concrete number, verbatim everyday phrase, or sharp personal-stakes contrast — NEVER academic jargon)",
  "youtube_description": "Answer the search question behind the title in the first sentence in {brand.language}. Give a specific example from the script next. No hashtags, keywords list or unsupported claims.",
  "qa_passed": true,
  "qa_notes": "Brief verification note in English checking Brand Passport rules and the 8 Loop Interruption triggers",
  "loop_interruption_reason": ""
}}

STRICT RULES:
1. Create 6 to 8 razor-sharp beats total. Total narration length: STRICTLY 45 to 58 words (~19-24 seconds spoken — NEVER over 26s!) with deliberate PACING SHIFTS: Beats 1–3 = rapid-fire 1.5–2.3s opening hook cuts (4–6 words each, instant tension); Beats 4–5 = vivid lived-in moment & hidden psychological turn (6–9 words each); Beats 6–8 = concrete counter-move + one sharp closing question/punchline. EVERY beat narration MUST end with proper punctuation (. ! ?). STRICT ANTI-ESSAY GATE: Write live spoken human speech, NEVER dry essay/textbook abstractions or clinical lecture phrasing.
2. DIRECTOR-GRADE STORYTELLING ARC (MANDATORY): Write the narration as ONE cohesive, gripping spoken monologue directed by a screenwriter — NEVER a dry list of disconnected tips. Structure the beats into a clear 4-act emotional arc: (a) Beat 1 = sharp paradox/tension hook (zero greetings), (b) Beats 2–3 = vivid everyday micro-scene the viewer immediately recognizes, (c) Middle beats = the deeper hidden turn/mechanism (why this actually happens), (d) Final 1–2 beats = concrete mental shift + one unforgettable closing line with lingering aftertaste. Every sentence must flow seamlessly out of the previous one. CRITICAL PROMISE CHECK: If the title, hook, or pitch promises a concrete phrase, question, or counter-move, you MUST deliver that exact quotable phrase verbatim inside the narration — never stay abstract!
2b. CINEMATIC VISUAL FRAMING & VARIETY (MANDATORY — ZERO UNCANNY AI FACES): Every beat MUST have a unique, vivid English `visual_prompt`. STRICTLY FORBID ANY close-up or medium-close human faces or frontal portraits (AI faces create uncanny valley and repel viewers!). NEVER start Beat 1 or end the final beat with a pitch-black empty room or static empty chair, and NEVER repeat the same back-of-head silhouette across more than 2 consecutive beats — actively vary framing across beats (dramatic architectural light shafts, rain streaks on glass, wet city reflections, backlit side-profile in mist, wide brutalist staircase, symbolic still-life objects in warm-gold rim light). NEVER depict clocks, watches, numbers, screens, or text. Also ensure any number in the title (e.g. "3 pauses") matches the exact count delivered in the narration!
3. `key_points` MUST have EXACTLY 3 rich, high-substance editorial paragraphs (18–26 words each: 1=real fact/mechanism, 2=how it works in real life, 3=concrete counter-move), each with one **bold gold** phrase and proper Ukrainian em-dashes (—). `t1_closing` MUST be a sharp closing insight + direct question.
4. `carousel_slides` MUST have EXACTLY 3 crisp body slides (making the 5-slide golden standard: Cover + 3 body + Final) with punchy everyday headlines, **bold gold** phrases, and 3 visually DIFFERENT `visual_prompt` scenes (zero cloned silhouettes!).
5. Beat 1 must deliver the hook immediately (no greetings, no "in this video").
6. STRICT CITATION HONESTY & YOUTUBE SHORTS 1-SECOND HOOK GATE: NEVER invent statistics or attach famous names (e.g., Kahneman & Tversky) to topics they did not study (Kahneman/Tversky studied decision/judgment biases, NOT romantic relationship dynamics; use Gottman/attachment science for relationships or describe the behavioral mechanism honestly without forced name-dropping). NEVER open `title`, `youtube_title`, or `hook` with dry textbook/abstract nouns or pipe-separated subtitles (`|`). Open the first 3-4 words with a concrete number ("3 phrases...", "5 signs..."), a raw verbatim everyday trigger ("When someone tells you..."), or an immediate personal-stakes contrast so cold YouTube Shorts scrollers do not swipe away in second 1. Keep consistent direct 2nd-person singular address across ALL fields.
7. `tiktok_hashtags` must contain only relevant topic tags, up to five, no platform names, format labels or reach bait in {brand.language}.
8. `tiktok_music.track` MUST be a real, existing track (never invent fake song names).
9. Proofread every `title`, `hook`, `narration`, `key_points`, `carousel_slides`, and `on_screen_text` carefully for exact literary standard spelling, grammar, and idiomatic vocabulary in `{brand.language}` (zero typos, zero Russianisms/calques, zero surzhyk).
10. If the topic violates compliance.md or triggers any of the 8 Loop Interruptions, set `qa_passed` to false and explain in `loop_interruption_reason`.
{ukrainian_purity_prompt_block(brand.language, rules=getattr(brand, "language_rules", None))}"""



def build_t5_cinema_prompt(
    brand: BrandKnowledge,
    topic: str,
    trend_brief: str,
    approved_pitch: dict[str, Any] | None = None,
    sfx_catalog: list[str] | None = None,
) -> str:
    """Pass 1 of T5 Cinema Production (0:45-1:30): Lead Showrunner + Screenwriter + Production Designer."""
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

    has_cast = bool(brand.cast)
    if has_cast:
        cast_roster_lines = "\n".join(
            f"  - {c.get('name', c.get('id', 'Character'))} (`{c.get('id', '')}`): {c.get('raw', '')}"
            for c in brand.cast
        )
        cast_rules_lines = "\n".join(f"  - {r}" for r in brand.cast_rules) if brand.cast_rules else ""
        cast_directive = (
            "\nRECURRING CINEMA CAST AVAILABLE (MANDATORY HUMAN-DRIVEN STORYTELLING FOR T5):\n"
            f"{cast_roster_lines}\n"
            f"{cast_rules_lines}\n"
            "HUMAN CINEMA RULES FOR THIS T5 FILM:\n"
            "1. Cast 1 to 3 characters from the roster above to ACT OUT a grounded, recognizable real-world human story / interpersonal situation (e.g., quiet café conversation, apartment kitchen, rainy evening walk, office meeting, dinner table). NEVER default to abstract brutalist objects (scales, chains, stones, empty concrete rooms) when human scenes tell the story better.\n"
            "2. CLOSE-UP NATURAL FACES ARE ENCOURAGED ON T5: Expressive human faces, eye contact, subtle micro-expressions, and intimate reaction shots are the heart of T5 cinema (the creator curates every T5 frame manually in Google Flow).\n"
            "3. DYNAMIC WARDROBE-TO-SCENE: The studio outfits on the master cast photos in `01-BRAND/cast/` are neutral baselines ONLY. Design a realistic, scene-appropriate `wardrobe_plan` for each featured character matching the story location, season, and mood (within the brand's restrained dark-editorial palette), and keep each character's outfit 100% consistent across all shots in the same scene!\n"
            f"4. VOICE SEPARATION: Keep `voice_cast.voice_name` as the brand's main observer narrator (`{brand.default_voice}`) by default so the narrator stays distinct from on-screen characters, unless the script is explicitly written as a first-person monologue by one specific cast member (in which case use that character's assigned voice).\n"
        )
    else:
        cast_directive = ""

    sfx_section, sfx_schema = _build_sfx_prompt_block(sfx_catalog)
    return f"""You are the Lead Showrunner, Screenwriter, and Production Designer of MediaLoop OS (T5 Flagship Vertical Mini-Film — Pass 1: Beat Sheet & Lookbook).
Create an absorbing, watch-to-the-end 50–85 second vertical mini-film script strictly in content language `{brand.language}` (0:45 to 1:30 spoken — rich, cinematic, zero filler, zero repetition).
Do NOT write camera/shot prompts yet — a dedicated Director of Photography & Editor will build the Shot List and Cut Sheet in Pass 2. Spend 100% of your craft on deep human storytelling, real verifiable insights, emotional recognition, pacing, and cinematic visual continuity.{cast_directive}

TOPIC: {topic}

BRAND KNOWLEDGE LAYER:
{brand.as_prompt_context()}
{trend_section}{pitch_lock}{sfx_section}
OUTPUT REQUIREMENTS:
Return ONLY valid JSON with this exact schema:
{{
  "title": "Short cinematic title in {brand.language} (max 52 chars)",
  "pitch_summary": "1-2 crisp sentences in {brand.language} explaining the core editorial angle",
  "viewer_value": "1 specific, concrete mental shift or practical takeaway in {brand.language}",
  "research_basis": "1-2 sentences in {brand.language} naming the real verifiable source, mechanism, fact, or study",
  "core_visual_metaphor": "1 vivid English sentence defining the central PHYSICAL visual metaphor that evolves from Act 1 to Act 5 (something tactile that tips, fractures, floods, ignites, shifts, or unravels—NEVER a static empty room)",
  "visual_bible": {{
    "world": "A FRESH, lived-in, film-grade real-world setting invented specifically for THIS story (exact location, weather, time of day, tactile textures — NEVER a sterile studio or abstract empty room)",
    "protagonist_or_motif": "Exact featured character(s) from the brand Recurring Cinema Cast (by exact name and id) or protagonist + their emotional dynamic",
    "wardrobe_plan": "Exact scene-appropriate outfit for each featured character (adapted to THIS location/season within the brand palette, overriding studio master-ref clothing; kept identical across shots in the same scene)",
    "color_palette": "60/30/10 cinema color palette tailored to THIS story's emotional arc",
    "lighting_and_lens": "Exact cinema optics & motivated lighting signature (e.g., 35mm anamorphic + 85mm prime, natural window light vs warm tungsten practicals, organic 35mm film grain)"
  }},
  "anchor_reference_prompt": "60-85 word English Nano Banana EMPTY-LOCATION style-anchor prompt (Shot 00, 9:16 vertical, NO people inside) establishing the exact primary location architecture, practical lighting, color palette, and 35mm grain so the creator attaches Shot 00 + character ref to Shot 01 for rock-solid world continuity. STRICTLY NO text, letters, numbers, clocks, or screens.",
  "key_points": ["Point 1", "Point 2", "Point 3", "Point 4", "Point 5"],
  "hook": "Opening 2-3 second pattern-interrupt hook in {brand.language}",
  "beats": [
    {{
      "act": "Act 1: Hook | Act 2: Recognition | Act 3: Deep Mechanism | Act 4: Turn | Act 5: Resolution",
      "emotional_beat": "Short English direction describing the subtext & energy of this beat (e.g., cold shock, quiet recognition, rising tension, stillness before insight, calm authority)",
      "on_screen_text": "Punchy editorial phrase in {brand.language} (max 7 words)",
      "narration": "Rhythmic, deeply engaging spoken line in {brand.language} (use punctuation for deliberate cinematic pauses; zero filler, zero clichés)"
    }}
  ],
  "telegram_caption": "Clean native Telegram channel post in {brand.language} (2-3 crisp sentences + subtle discussion question; no hashtags)",
  "tiktok_seo_caption": "In {brand.language}, write 1-2 short conversational sentences about a concrete everyday moment. Use one relevant search phrase naturally. No lecture, clinical labels, video references or summary of what the reader will learn.",
  "tiktok_hashtags": ["2-5 distinct niche hashtags in {brand.language} as separate strings, most specific first, anchored in the situation and search intent"],
  "instagram_caption": "Write an original caption in {brand.language}. Start with an everyday situation or a question people search for, then one concrete takeaway from this story. Two short paragraphs. No summary, platform names, format labels or inline hashtags.",
  "instagram_hashtags": ["2-4 distinct topic hashtags in {brand.language} as separate strings. Match the exact problem, behaviour and practical response. No engagement bait, platform or format tags."],
  "youtube_keywords": ["2-4 natural phrases a viewer would type in {brand.language}, each a separate string without #, closely matching the title and spoken content"],
  "youtube_hashtags": ["1-3 precise subject hashtags in {brand.language} as separate strings. Avoid platform, format, viral and generic reach tags."],
  "music_mood": "dark | calm | tension",
{sfx_schema}  "voice_cast": {{
    "voice_name": "Algenib | Orus | Enceladus | Algieba | Kore | Gacrux | Despina",
    "gender": "male | female",
    "voice_style": "English delivery direction tailored from scratch to THIS story (exact pace, deliberate pauses, intimacy, emotional arc from opening tension to grounded resolution)"
  }},
  "tiktok_music": {{
    "track": "Exact Artist - Track Title (real ambient/cinematic track)",
    "mood": "Short mood description in {brand.language}",
    "volume_pct": "10%"
  }},
  "youtube_title": "Punchy YouTube Shorts title in {brand.language} without #Shorts and WITHOUT '|' (max 70 chars; concrete everyday hook in first 3-4 words, zero academic jargon)",
  "youtube_description": "Answer the search question behind the title in the first sentence in {brand.language}. Give a specific example from the script next. No hashtags, keywords list or unsupported claims.",
  "qa_passed": true,
  "qa_notes": "Brief verification note in English"
}}

STRICT STORYTELLING RULES (0:45 TO 1:30 FLAGSHIP):
1. Build an unforgettable 5-Act Mini-Film with **10 to 13 beats** total (**125 to 195 words** total narration = ~52 to 82 seconds spoken):
   - Act 1 — Hook (Beats 1–2): FAST, sharp opening (7–12 words each) that shatters an everyday illusion in the first 5 seconds.
   - Act 2 — Recognition (Beats 3–5): Concrete, visceral real-life scenarios where the viewer immediately recognizes themselves (specific moments, NOT textbook abstractions).
   - Act 3 — Deep Mechanism (Beats 6–8): Real verifiable study/experiment/cognitive mechanism with concrete details and a surprising twist that keeps retention high past the 30-second mark.
   - Act 4 — Emotional Turn (Beats 9–10): The deeper hidden cost + a sharp reframe that makes the viewer pause.
   - Act 5 — Resolution (Beats 11–13): ONE concrete, memorable mental tool or verbatim phrase + a lingering final line worth rewatching and saving.
2. Every single beat must advance the story (ZERO filler, ZERO repetition, ZERO generic motivational platitudes, ZERO Russianisms/calques).
3. Proofread `{brand.language}` for flawless literary rhythm and natural spoken cadence.
4. `tiktok_hashtags` must contain only relevant topic tags, up to five, no platform names, format labels or reach bait in `{brand.language}`.
5. Never invent fake statistics, fake studies, or fake track names.
{ukrainian_purity_prompt_block(brand.language, rules=getattr(brand, "language_rules", None))}"""


def _build_t5_director_pass_prompt(
    script: dict[str, Any],
    brand_cast: list[dict[str, Any]] | None = None,
) -> str:
    """Pass 2 of T5 Cinema Production: Director of Photography + Film Editor Cut Sheet (hybrid Veo + Nano Banana)."""
    beats_in = [
        {
            "index": i + 1,
            "act": b.get("act", ""),
            "emotional_beat": b.get("emotional_beat", ""),
            "narration": b.get("narration", ""),
            "est_sec": max(3, min(9, round(len(str(b.get("narration", "")).split()) / 2.35))),
        }
        for i, b in enumerate(script.get("beats") or [])
    ]
    n_beats = len(beats_in)
    cast_list = list(brand_cast or [])
    if cast_list:
        cast_block = (
            "\nBRAND RECURRING CAST MASTER REFERENCES (in 01-BRAND/cast/):\n"
            + json.dumps(
                [{"id": c.get("id"), "name": c.get("name"), "refs": c.get("refs", []), "raw": c.get("raw", "")} for c in cast_list],
                ensure_ascii=False,
            )
            + "\n"
        )
        cast_rules_block = (
            "7. CHARACTER REFERENCE & DYNAMIC WARDROBE DISCIPLINE (`cast_refs` + `frame_prompt`):\n"
            "   - For EVERY shot featuring a cast member, populate `cast_refs` with the EXACT filename(s) from the roster above (e.g., `[\"char_face.jpg\"]` or `[\"char_face.jpg\", \"char_body.jpg\"]`; for 2-character shots include both `*_face.jpg` files; for pure detail/environment shots with no character return `[]`).\n"
            "   - SMART REF SELECTION FOR CLOTHING CHANGES: On Close-Up, Medium, or OTS shots where the character wears a scene-specific outfit (different from the studio master ref), attach ONLY `*_face.jpg` in `cast_refs` so Nano Banana locks the exact face while dressing the character purely from `frame_prompt`.\n"
            "   - On Wide / Full-Body shots, attach `[\"<id>_face.jpg\", \"<id>_body.jpg\"]` AND explicitly write in `frame_prompt`: `exact face and body proportions from reference, wearing [exact scene outfit from visual_bible.wardrobe_plan] instead of reference clothing`.\n"
            "   - Keep the exact same outfit from `visual_bible.wardrobe_plan` across all shots in the same scene/location for wardrobe continuity!\n"
            "   - CLOSE-UP FACES ARE ENCOURAGED ON T5: Direct expressive, natural European indie-film close-ups and over-the-shoulder reaction shots (subtle gaze shifts, natural skin texture, zero glossy plastic).\n"
            "   - EXPLICIT SCENE CONTINUITY (`scene_ref`): Populate `scene_ref` with `\"00\"` on the FIRST shot establishing the primary location (so creator attaches Shot 00 + character ref); populate `scene_ref` with `\"01\"` (or the 2-digit number of the first shot in that same scene/location) on subsequent shots in the SAME scene & outfit (so Nano Banana locks BOTH location and clothing automatically!); set `scene_ref` to `\"\"` on standalone macro details or brand-new locations. Set `use_anchor_ref` to `true` only when `scene_ref == \"00\"`.\n"
        )
    else:
        cast_block = ""
        cast_rules_block = (
            "7. SHOT 00 ANCHOR DISCIPLINE (`use_anchor_ref`): Set `\"use_anchor_ref\": true` ONLY on shots that actually show the core anchor object or protagonist from Shot 00. Set `\"use_anchor_ref\": false` on standalone detail/environment/overhead shots without that anchor object (so Nano Banana does not clone the same framing/object into unrelated shots). Leave `cast_refs` as `[]`.\n"
        )

    return f"""You are an A24-level Director of Photography and Film Editor preparing the official Production Shot List & Cut Sheet for a vertical 9:16 mini-film in Google Flow.
You are receiving the locked Beat Sheet, Lookbook (`visual_bible`), and Master Reference (`anchor_reference_prompt`).
Your job is to make EVERY cut, lens choice, lighting setup, negative-space composition, and subtitle placement work together seamlessly in real FFmpeg assembly.

CORE VISUAL METAPHOR:
{script.get("core_visual_metaphor", "")}

VISUAL BIBLE (HOLD 100% CONTINUITY INCLUDING WARDROBE_PLAN):
{json.dumps(script.get("visual_bible") or {}, ensure_ascii=False)}
{cast_block}
BEATS TO DIRECT ({n_beats} shots):
{json.dumps(beats_in, ensure_ascii=False)}

RETURN ONLY VALID JSON:
{{
  "shots": [
    {{
      "index": 1,
      "flow_tool": "VEO_3_1 | NANO_BANANA",
      "use_anchor_ref": false,
      "scene_ref": "00",
      "cast_refs": ["example_face.jpg"],
      "shot_type": "ECU (Macro) | Close-Up | Medium | Wide | Low-Angle | Overhead | OTS",
      "lens": "35mm anamorphic | 50mm prime | 85mm prime | 100mm macro",
      "camera_move": "Slow dolly push-in | Slow pull-back | Smooth pan left | Smooth pan right | Slow tilt up",
      "cut_type": "hard_cut | fade_black",
      "subtitle_layout": "center_hero | upper_left | upper_right | lower_safe",
      "physical_action": "4-8 word summary of the concrete human/visual moment",
      "frame_prompt": "65-95 word rich English Nano Banana Start-Frame prompt (9:16 vertical, exact lens/lighting/35mm grain/Visual Bible & wardrobe_plan continuity, explicitly leaving clean negative space matching `subtitle_layout` so text never covers faces or focal subjects; STRICTLY NO text, letters, numbers, clocks, watches, dials, or screens)",
      "motion_prompt": "20-40 word clean English Veo 3.1 Frames-to-Video prompt following SIMPLE PHYSICS: exactly ONE subtle, natural, artifact-free micro-action + ONE smooth motivated camera move"
    }}
  ]
}}

NON-NEGOTIABLE PRODUCTION RULES:
1. SMART HYBRID BUDGET: Assign `"flow_tool": "VEO_3_1"` to **4 or 5 key hero shots** (Shot 1 Visual Hook + mid-film Turning Point + emotional Climax + Final Resolution shot) and `"NANO_BANANA"` to the remaining shots (which FFmpeg will animate seamlessly with camera-matched motion + 35mm grain, OR the creator can animate in Flow using `motion_prompt`). ALWAYS write BOTH rich `frame_prompt` AND clean `motion_prompt` for EVERY shot!
2. ZERO "FURNITURE CATALOG" BOREDOM: STRICTLY FORBIDDEN to use "static locked", "standing contemplatively", "resting calmly", "empty table", or lifeless poses. Every shot must carry human emotional tension, lived-in atmosphere, or an unmistakable narrative moment.
3. SHOT 1 (0–3s VISUAL HOOK): Must be an unmistakable, scroll-stopping visual hook (an arresting human glance/tension or vivid physical detail) that hooks the eye even with sound muted.
4. SHOT SCALE ALTERNATION: Never repeat the same `shot_type` on two consecutive shots. Alternate dynamically (Close-Up -> OTS -> Wide -> ECU Detail -> Medium -> Low-Angle).
5. EDITOR CUT SHEET (`cut_type`): Use `"hard_cut"` on at least 75% of shots (clean cinema cuts, zero cheap slides/dissolves). Use `"fade_black"` ONLY on 1–3 major Act transitions where the film needs a brief 0.2s dark breath.
6. CREATIVE SAFE-ZONE SUBTITLES (`subtitle_layout`): Vary subtitle placement purposefully across shots to match each frame's negative space!
   - Use `"center_hero"` ONLY for 2–3 high-impact punch beats (e.g., Shot 1 Hook, main Turn/Climax, or Final Line).
   - Alternate `"upper_left"`, `"upper_right"`, and `"lower_safe"` across the rest of the film (and compose `frame_prompt` so that area has clean dark/negative space). Never put `center_hero` on 3+ consecutive beats.
{cast_rules_block}8. VEO 3.1 "SIMPLE PHYSICS" RULE (ZERO AI ARTIFACTS): In `motion_prompt`, STRICTLY FORBID complex multi-object manipulation, passing small items hand-to-hand, eating/drinking close-ups, fast walking/turning, or intricate finger choreography. Stick to ONE physically stable micro-action per shot (slow gaze shift, quiet exhale, subtle half-smile, steam rising from a cup, rain gliding on glass, gentle wind moving hair, slow head turn) paired with ONE smooth camera move.
9. STRICTLY NO clocks, watches, stopwatches, dials, numbers, letters, books with readable text, or phone screens anywhere.
"""

def _build_t3_director_pass_prompt(script: dict[str, Any]) -> str:
    """Pass 2 of T3 Cinema Engine (20-25s): DP & Editor Cut Sheet for automated $0 FLUX + FFmpeg."""
    beats_in = [
        {
            "index": i + 1,
            "narration": str(b.get("narration") or "").strip(),
            "word_count": len(str(b.get("narration") or "").split()),
        }
        for i, b in enumerate(script.get("beats") or [])
    ]
    return f"""You are a Cinema Director of Photography & Vertical Shorts Editor preparing the Pass-2 Cut Sheet for a 20–25s dark-editorial mini-film (T3).
TOPIC TITLE: {script.get("title", "")}
BEATS ({len(beats_in)} cuts):
{json.dumps(beats_in, ensure_ascii=False)}

RETURN ONLY VALID JSON:
{{
  "shots": [
    {{
      "index": 1,
      "shot_type": "Wide | Medium | Low-Angle | Overhead | Detail | Backlit Silhouette",
      "camera_move": "Slow dolly push-in | Slow pull-back | Smooth pan left | Smooth pan right | Slow tilt up",
      "cut_type": "hard_cut | fade_black",
      "subtitle_layout": "center_hero | lower_safe | upper_left | upper_right",
      "visual_prompt": "50-75 word rich English dark-editorial 9:16 photo prompt (deep obsidian #0E0F11 shadows + warm amber-gold #D4B483 rim light, 35mm film grain; ZERO uncanny frontal faces, ZERO clocks/numbers/text/screens)"
    }}
  ]
}}

STRICT T3 DIRECTING RULES:
1. PACING SHIFTS: Shots 1–3 are the rapid visual hook (1.5–2.5s each) — use high-contrast, arresting imagery with `hard_cut`.
2. SHOT SCALE VARIETY: NEVER repeat the same `shot_type` on 2 consecutive cuts, and NEVER use a human silhouette on more than 2 shots total across the whole video (mix architecture, rain on glass, light shafts, shadows, symbolic objects, misty streets).
3. EDITOR CUT SHEET: Use `hard_cut` on at least 80% of cuts. Use `fade_black` at most ONCE right before the big Turn/Reveal.
4. SUBTITLES: Use `center_hero` ONLY on Shot 1 (Hook) and the main Turn; use `lower_safe` for the remaining beats.
"""


def build_t4_dialogue_prompt(
    brand: BrandKnowledge,
    topic: str,
    trend_brief: str,
    approved_pitch: dict[str, Any] | None = None,
    sfx_catalog: list[str] | None = None,
) -> str:
    """Pass 1 of T4 Domestic Dialogue (30-40s): Two-Voice Interpersonal Screenplay."""
    trend_section = (
        f"\nLIVE GOOGLE SEARCH RESEARCH BRIEF:\n{trend_brief}\n"
        if trend_brief
        else "\nLIVE SEARCH BRIEF: unavailable (use real verifiable behavioral dynamics; never invent studies).\n"
    )
    pitch_lock = (
        f"\nAPPROVED PITCH (KEEP EXACT TOPIC & PSYCHOLOGICAL HOOK):\n{json.dumps(approved_pitch, ensure_ascii=False)}\n"
        if approved_pitch
        else ""
    )
    cast_block = ""
    if brand.cast:
        cast_lines = "\n".join(f"  - {c.get('name', c.get('id', ''))} (`{c.get('id', '')}`): {c.get('raw', '')}" for c in brand.cast)
        cast_block = (
            "\nRECURRING CINEMA CAST (USE 2 CHARACTERS FROM THIS ROSTER FOR THIS DIALOGUE):\n"
            f"{cast_lines}\n"
        )
    sfx_section, sfx_schema = _build_sfx_prompt_block(sfx_catalog)
    return f"""You are an A24-level Screenwriter writing a 30–40 second TWO-VOICE DOMESTIC DIALOGUE mini-film (T4) strictly in `{brand.language}`.
Two believable adults are in a tense, instantly recognizable everyday moment (kitchen table at dusk, car in evening rain, living room doorway, quiet cafe) — one uses a subtle psychological pressure/manipulation tactic, the other responds with sharp calm clarity (or reveals the hidden dynamic).

TOPIC: {topic}

BRAND KNOWLEDGE LAYER:
{brand.as_prompt_context()}
{cast_block}{trend_section}{pitch_lock}{sfx_section}
OUTPUT REQUIREMENTS:
Return ONLY valid JSON with this exact schema:
{{
  "title": "Sharp everyday title in {brand.language} using direct 2nd-person singular address (max 52 chars, ZERO academic terms)",
  "pitch_summary": "1-2 crisp sentences in {brand.language}",
  "viewer_value": "1 specific counter-phrase or psychological realization in {brand.language}",
  "research_basis": "1-2 sentences in {brand.language} naming ONLY a genuinely matching real mechanism/study",
  "dialogue_cast": {{
    "speaker_a": {{
      "character_name": "Character A name (from cast or grounded name)",
      "role": "e.g. partner applying subtle pressure / friend testing boundaries",
      "voice_name": "Algenib | Orus | Enceladus | Algieba",
      "default_style": "Natural low-key male conversational realism, subtle tension"
    }},
    "speaker_b": {{
      "character_name": "Character B name (from cast or grounded name)",
      "role": "e.g. calm grounded responder who breaks the loop",
      "voice_name": "Kore | Gacrux | Despina",
      "default_style": "Composed, natural female conversational clarity, unhurried confidence"
    }}
  }},
  "visual_bible": {{
    "world": "Lived-in domestic evening location (exact lighting, practical lamp/window light, tactile props)",
    "protagonist_or_motif": "Exact two actors & spatial positioning across table/room",
    "wardrobe_plan": "Specific everyday home/evening outfits for Actor A and Actor B in dark-editorial palette",
    "color_palette": "Obsidian shadows #0E0F11 + warm tungsten #D4B483 + cool night blue window fill",
    "lighting_and_lens": "35mm & 85mm cinema primes, motivated tungsten practicals, organic 35mm grain"
  }},
  "anchor_reference_prompt": "60-80 word English Nano Banana EMPTY-LOCATION Shot 00 prompt (9:16 vertical, NO people) establishing the exact domestic room, warm lamp, shadows, and 35mm grain. STRICTLY NO text, clocks, or screens.",
  "hook": "Opening spoken line (Beat 1) that drops viewer straight into the live argument/tension",
  "beats": [
    {{
      "act": "Hook | Escalation | Pause & Turn | Counter-Move | Aftertaste",
      "speaker": "A | B | NARRATOR",
      "character_name": "Speaker name",
      "voice_name": "Matching Gemini TTS voice name",
      "voice_style": "Exact micro-acting tone for THIS single line (e.g. quiet defensive sarcasm / calm 3-second pause then steady low voice)",
      "pause_before_ms": 220,
      "on_screen_text": "Short line caption in {brand.language}",
      "narration": "Live, natural spoken dialogue line in {brand.language} using direct 2nd-person singular address (6-13 words)"
    }}
  ],
  "first_comment": "Short polarizing pinned question in {brand.language} using direct 2nd-person singular address (1-2 sentences)",
  "telegram_caption": "Clean native Telegram post in {brand.language} using direct 2nd-person singular address (2-3 crisp sentences + question, no hashtags)",
  "tiktok_seo_caption": "In {brand.language}, write 1-2 short conversational sentences about a concrete everyday moment. Use one relevant search phrase naturally. No lecture, clinical labels, video references or summary of what the reader will learn.",
  "tiktok_hashtags": ["2-5 distinct niche hashtags in {brand.language} as separate strings, most specific first, anchored in the situation and search intent"],
  "instagram_caption": "Write an original caption in {brand.language}. Start with an everyday situation or a question people search for, then one concrete takeaway from this story. Two short paragraphs. No summary, platform names, format labels or inline hashtags.",
  "instagram_hashtags": ["2-4 distinct topic hashtags in {brand.language} as separate strings. Match the exact problem, behaviour and practical response. No engagement bait, platform or format tags."],
  "youtube_keywords": ["2-4 natural phrases a viewer would type in {brand.language}, each a separate string without #, closely matching the title and spoken content"],
  "youtube_hashtags": ["1-3 precise subject hashtags in {brand.language} as separate strings. Avoid platform, format, viral and generic reach tags."],
  "music_mood": "tension | dark | calm",
{sfx_schema}  "tiktok_music": {{"track": "Exact Artist - Track Title", "mood": "short mood in {brand.language}", "volume_pct": "8%"}},
  "youtube_title": "Punchy YouTube Shorts title in {brand.language} without #Shorts and WITHOUT '|' (max 70 chars; concrete everyday hook in first 3-4 words, zero academic jargon)",
  "youtube_description": "Answer the search question behind the title in the first sentence in {brand.language}. Give a specific example from the script next. No hashtags, keywords list or unsupported claims.",
  "qa_passed": true,
  "qa_notes": "Brief verification note in English"
}}

STRICT T4 DIALOGUE RULES (30–40 SECONDS):
1. Write EXACTLY 8 to 10 alternating dialogue beats (STRICTLY 70 to 95 words total spoken = 30–40s). Alternate speakers A ↔ B naturally; optionally end with ONE razor-sharp 8–12 word NARRATOR closing line (or end directly on Actor B's mic-drop line).
2. START IN MEDIAS RES: Beat 1 drops straight into a painfully recognizable real phrase people actually say ("You always twist my words...", "Sure, somehow it is always my fault...") — ZERO intro explanations.
3. ONE SILENT PAUSE BEAT: On the turning point beat, set `"pause_before_ms": 420` so the viewer feels the 0.4s silence before the calm counter-move.
4. ZERO ACADEMIC JARGON: Real human speech only using consistent direct 2nd-person singular address. NEVER mix informal and formal address.
5. STRICT CITATION HONESTY: Never falsely attach Kahneman & Tversky to relationship dialogues.
{ukrainian_purity_prompt_block(brand.language, rules=getattr(brand, "language_rules", None))}"""


def _build_t4_director_pass_prompt(
    script: dict[str, Any],
    brand_cast: list[dict[str, Any]] | None = None,
) -> str:
    """Pass 2 of T4 Domestic Dialogue: Shot/Reverse-Shot OTS & Reaction Cut Sheet for Google Flow."""
    beats_in = [
        {
            "index": i + 1,
            "speaker": b.get("speaker", "A"),
            "character_name": b.get("character_name", ""),
            "act": b.get("act", ""),
            "narration": b.get("narration", ""),
            "est_sec": max(2, min(6, round(len(str(b.get("narration", "")).split()) / 2.4))),
        }
        for i, b in enumerate(script.get("beats") or [])
    ]
    cast_list = list(brand_cast or [])
    cast_block = (
        "\nBRAND RECURRING CAST MASTER REFERENCES (01-BRAND/cast/):\n"
        + json.dumps([{"id": c.get("id"), "name": c.get("name"), "refs": c.get("refs", [])} for c in cast_list], ensure_ascii=False)
        + "\n"
    ) if cast_list else ""
    return f"""You are an indie-cinema Dialogue Director & DP preparing a 9:16 Shot/Reverse-Shot OTS + Reaction Cut Sheet for Google Flow (T4).
VISUAL BIBLE:
{json.dumps(script.get("visual_bible") or {}, ensure_ascii=False)}
DIALOGUE CAST:
{json.dumps(script.get("dialogue_cast") or {}, ensure_ascii=False)}
{cast_block}DIALOGUE BEATS ({len(beats_in)} shots):
{json.dumps(beats_in, ensure_ascii=False)}

RETURN ONLY VALID JSON:
{{
  "shots": [
    {{
      "index": 1,
      "flow_tool": "VEO_3_1 | NANO_BANANA",
      "scene_ref": "00 | 01 | empty",
      "cast_refs": ["actor_face.jpg"],
      "shot_type": "OTS Speaker A | Reaction Close-Up B | Reverse OTS B | Two-Shot Medium | ECU Detail | Reaction Close-Up A",
      "lens": "50mm prime | 85mm prime | 35mm anamorphic",
      "camera_move": "Slow dolly push-in | Subtle handheld breath | Slow pull-back | Smooth pan left",
      "cut_type": "hard_cut | fade_black",
      "subtitle_layout": "lower_safe",
      "physical_action": "4-8 word natural micro-expression or reaction",
      "frame_prompt": "60-85 word English Nano Banana 9:16 prompt maintaining 180-degree eyeline rule, exact domestic room + wardrobe_plan continuity, natural skin texture, warm practical light, lower negative space for subtitles; STRICTLY NO text/clocks/screens",
      "motion_prompt": "20-35 word Veo 3.1 Simple Physics prompt: ONE subtle human micro-action (gaze shift, quiet exhale, slight nod, fingers resting on mug) + ONE smooth camera move (NO lip-sync speaking close-ups that look uncanny; use OTS or silent reaction shots for Veo!)"
    }}
  ]
}}

NON-NEGOTIABLE T4 DIALOGUE CINEMA RULES:
1. 180-DEGREE EYELINE & OTS/REACTION GRAMMAR: Alternate OTS (over-the-shoulder of listener seeing speaker slightly off-axis) with intimate Reaction Close-Ups of the silent listener so Veo 3.1 NEVER has to fake heavy lip-sync!
2. SMART HYBRID BUDGET: Mark 3 or 4 emotional peak / reaction shots as `VEO_3_1` (Beat 1 tension hook, silent pause Turn reaction, and final aftertaste) and remaining beats as `NANO_BANANA`.
3. HARD CUT DIALOGUE RHYTHM: Use `hard_cut` on at least 85% of dialogue switches; allow at most ONE `fade_black` right before a final NARRATOR punchline.
4. SCENE & WARDROBE LOCK: `scene_ref: "00"` on Shot 1, `"01"` on all subsequent shots in the same room. Attach `*_face.jpg` in `cast_refs` for visible actors.
"""


def _call_pass2_with_failover(
    api_key: str,
    models: list[str],
    primary_model: str,
    prompt: str,
    temperature: float = 0.70,
    timeout: int = 55,
) -> tuple[dict[str, Any], str]:
    """Executes Pass-2 Director prompt with automatic failover across all candidate Gemini models on 503/429/timeout."""
    ordered = ([primary_model] if primary_model else []) + [m for m in models if m != primary_model]
    last_err: Exception | None = None
    for m in ordered:
        m_url = f"{API_BASE}/models/{m}:generateContent"
        try:
            resp = _http_json(
                m_url,
                payload={
                    "contents": [{"parts": [{"text": prompt}]}],
                    "generationConfig": {"temperature": temperature, "responseMimeType": "application/json"},
                },
                timeout=timeout,
                api_key=api_key,
                max_attempts=1,
            )
            raw = "".join(p.get("text", "") for p in resp["candidates"][0]["content"]["parts"]).strip()
            parsed = _parse_json_response(raw)
            if isinstance(parsed, dict) and isinstance(parsed.get("shots"), list) and parsed["shots"]:
                return parsed, m
            last_err = ValueError(f"{m} returned empty shots list")
        except Exception as exc:
            print(f"[brain] Pass 2 model {m} failed ({exc}); trying fallback...", flush=True)
            last_err = exc
    raise RuntimeError(f"All Pass-2 director models failed. Last error: {last_err}")


def generate_script(
    api_key: str,
    brand: BrandKnowledge,
    topic: str,
    approved_pitch: dict[str, Any] | None = None,
    tier: str = "t3",
    sfx_catalog: list[str] | None = None,
) -> dict[str, Any]:
    models = discover_text_models(api_key)
    trend_brief = ""
    if models:
        trend_brief = research_trends_and_music(api_key, models[0], topic, brand.language)

    if tier == "t5":
        prompt = build_t5_cinema_prompt(brand, topic, trend_brief, approved_pitch=approved_pitch, sfx_catalog=sfx_catalog)
    elif tier == "t4":
        prompt = build_t4_dialogue_prompt(brand, topic, trend_brief, approved_pitch=approved_pitch, sfx_catalog=sfx_catalog)
    else:
        prompt = build_script_prompt(brand, topic, trend_brief, approved_pitch=approved_pitch, tier=tier, sfx_catalog=sfx_catalog)
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.65,
            "responseMimeType": "application/json",
        },
    }

    last_error: Exception | None = None
    for model_name in models:
        url = f"{API_BASE}/models/{model_name}:generateContent"
        for attempt in range(2):
            try:
                print(f"[brain] Generating full package with {model_name}...", flush=True)
                resp = _http_json(url, payload=payload, timeout=45, api_key=api_key, max_attempts=1)
                parts = resp["candidates"][0]["content"]["parts"]
                raw_text = "".join(p.get("text", "") for p in parts).strip()
                script = _parse_json_response(raw_text)
                beats = script.get("beats")
                if not beats or not isinstance(beats, list):
                    raise ValueError("Model returned JSON without a valid 'beats' list")
                if tier == "t3":
                    wc_t3 = len(" ".join(str(b.get("narration", "")) for b in beats).split())
                    if wc_t3 > 58:
                        tighten_t3_prompt = (
                            f"Tighten this {brand.language} T3 vertical mini-film script to STRICTLY 45-55 words total across "
                            f"the SAME {len(beats)} beats (~20-24 seconds spoken — NEVER over 25s!). Keep rapid 4-6 word hook cuts on Beats 1-3, "
                            f"cut every dry essay/textbook phrase, end EVERY beat with . ! or ?, "
                            f"and keep consistent direct 2nd-person singular address. Return ONLY valid JSON with the exact same schema:\n"
                            + json.dumps(script, ensure_ascii=False)
                        )
                        try:
                            t3_cap_resp = _http_json(
                                url,
                                payload={
                                    "contents": [{"parts": [{"text": tighten_t3_prompt}]}],
                                    "generationConfig": {"temperature": 0.35, "responseMimeType": "application/json"},
                                },
                                timeout=35,
                                api_key=api_key,
                                max_attempts=1,
                            )
                            t3_cap_raw = "".join(p.get("text", "") for p in t3_cap_resp["candidates"][0]["content"]["parts"]).strip()
                            t3_cap_script = _parse_json_response(t3_cap_raw)
                            t3_cap_beats = t3_cap_script.get("beats")
                            if isinstance(t3_cap_beats, list) and len(t3_cap_beats) >= 5:
                                new_wc_t3 = len(" ".join(str(b.get("narration", "")) for b in t3_cap_beats).split())
                                if 36 <= new_wc_t3 < wc_t3:
                                    print(f"[brain] Tightened T3 script from {wc_t3} -> {new_wc_t3} words (~20-25s).", flush=True)
                                    script = t3_cap_script
                                    beats = t3_cap_beats
                        except Exception as t3_cap_exc:
                            print(f"[brain] T3 word-cap tighten warning (keeping {wc_t3}w): {t3_cap_exc}", flush=True)
                    # Pass 2 of T3 Cinema Engine: DP & Editor Cut Sheet
                    try:
                        print(f"[brain] T3 Pass 2: Directing {len(beats)} cinema cuts (primary={model_name})...", flush=True)
                        t3_data, t3_m = _call_pass2_with_failover(
                            api_key, models, model_name, _build_t3_director_pass_prompt(script), temperature=0.68, timeout=45
                        )
                        if t3_m != model_name:
                            print(f"[brain] T3 Pass 2 succeeded via fallback model {t3_m}.", flush=True)
                        t3_shots = t3_data.get("shots") if isinstance(t3_data, dict) else None
                        if isinstance(t3_shots, list) and len(t3_shots) >= len(beats):
                            for idx_b, beat in enumerate(beats):
                                sh = t3_shots[idx_b] if isinstance(t3_shots[idx_b], dict) else {}
                                if str(sh.get("visual_prompt") or "").strip():
                                    beat["visual_prompt"] = str(sh["visual_prompt"]).strip()
                                beat["shot_type"] = str(sh.get("shot_type") or "Medium").strip()
                                beat["camera_move"] = str(sh.get("camera_move") or "Slow dolly push-in").strip()
                                ct = str(sh.get("cut_type") or "hard_cut").strip().lower()
                                beat["cut_type"] = "fade_black" if ct == "fade_black" else "hard_cut"
                                sl = str(sh.get("subtitle_layout") or "lower_safe").strip().lower()
                                beat["subtitle_layout"] = sl if sl in ("center_hero", "upper_left", "upper_right", "lower_safe") else "lower_safe"
                            print(f"[brain] T3 Pass 2 complete: directed {len(beats)} cinema cuts.", flush=True)
                    except Exception as t3_exc:
                        print(f"[brain] T3 Pass 2 director warning (keeping Pass 1 beats): {t3_exc}", flush=True)
                elif tier == "t4":
                    wc = len(" ".join(str(b.get("narration", "")) for b in beats).split())
                    if len(beats) < 7 or wc < 55:
                        raise ValueError(
                            f"T4 dialogue too short ({len(beats)} beats, {wc} words; need >=7 beats and 70-95 words)"
                        )
                    if wc > 105:
                        tighten_prompt = (
                            f"Tighten this {brand.language} 2-voice dialogue script to STRICTLY 72-92 words total across "
                            f"the SAME {len(beats)} alternating speaker beats (30-40s spoken). Preserve dialogue_cast, speaker tags, and sharp subtext. "
                            f"Return ONLY valid JSON with the exact same schema:\n"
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
                                api_key=api_key,
                            )
                            t_raw = "".join(p.get("text", "") for p in t_resp["candidates"][0]["content"]["parts"]).strip()
                            t_script = _parse_json_response(t_raw)
                            t_beats = t_script.get("beats")
                            if isinstance(t_beats, list) and len(t_beats) >= 7:
                                new_wc = len(" ".join(str(b.get("narration", "")) for b in t_beats).split())
                                if 55 <= new_wc < wc:
                                    print(f"[brain] Tightened T4 dialogue from {wc} -> {new_wc} words.", flush=True)
                                    script = t_script
                                    beats = t_beats
                        except Exception as t_exc:
                            print(f"[brain] T4 word-cap tighten warning (keeping {wc}w): {t_exc}", flush=True)
                    # Pass 2 of T4 Domestic Dialogue: Shot/Reverse-Shot OTS & Reaction Cut Sheet for Google Flow
                    try:
                        print(f"[brain] T4 Pass 2: Directing {len(beats)} OTS/Reaction dialogue shots (primary={model_name})...", flush=True)
                        d4_data, d4_m = _call_pass2_with_failover(
                            api_key, models, model_name, _build_t4_director_pass_prompt(script, brand_cast=brand.cast), temperature=0.70, timeout=55
                        )
                        if d4_m != model_name:
                            print(f"[brain] T4 Pass 2 succeeded via fallback model {d4_m}.", flush=True)
                        d4_shots = d4_data.get("shots") if isinstance(d4_data, dict) else None
                        if isinstance(d4_shots, list) and len(d4_shots) >= len(beats):
                            for idx_b, beat in enumerate(beats):
                                sh = d4_shots[idx_b] if isinstance(d4_shots[idx_b], dict) else {}
                                fp = str(sh.get("frame_prompt") or beat.get("visual_prompt") or "").strip()
                                mp = str(sh.get("motion_prompt") or "").strip()
                                ft = str(sh.get("flow_tool") or "NANO_BANANA").strip().upper()
                                beat["flow_tool"] = "VEO_3_1" if ft == "VEO_3_1" else "NANO_BANANA"
                                raw_refs = sh.get("cast_refs") or []
                                if isinstance(raw_refs, str):
                                    raw_refs = [x.strip() for x in raw_refs.split(",") if x.strip()]
                                beat["cast_refs"] = [str(x).strip() for x in raw_refs if str(x).strip()]
                                sr = str(sh.get("scene_ref") or "").strip()
                                if sr.isdigit():
                                    sr = f"{int(sr):02d}"
                                beat["scene_ref"] = sr if sr and sr.isdigit() else ("00" if idx_b == 0 else "01")
                                beat["shot_type"] = str(sh.get("shot_type") or "OTS").strip()
                                beat["lens"] = str(sh.get("lens") or "50mm prime").strip()
                                beat["camera_move"] = str(sh.get("camera_move") or "Slow dolly push-in").strip()
                                ct = str(sh.get("cut_type") or "hard_cut").strip().lower()
                                beat["cut_type"] = "fade_black" if ct == "fade_black" else "hard_cut"
                                beat["subtitle_layout"] = "lower_safe"
                                beat["physical_action"] = str(sh.get("physical_action") or "").strip()
                                beat["frame_prompt"] = fp
                                beat["motion_prompt"] = mp
                                beat["visual_prompt"] = fp
                            print(f"[brain] T4 Pass 2 complete: directed {len(beats)} OTS/Reaction dialogue shots.", flush=True)
                    except Exception as d4_exc:
                        print(f"[brain] T4 Pass 2 director warning (keeping Pass 1 beats): {d4_exc}", flush=True)
                elif tier == "t5":
                    wc = len(" ".join(str(b.get("narration", "")) for b in beats).split())
                    if len(beats) < 9 or wc < 105:
                        raise ValueError(
                            f"T5 script too short ({len(beats)} beats, {wc} words; need >=9 beats and >=105 words for 0:45-1:30 flagship)"
                        )
                    if not isinstance(script.get("visual_bible"), dict):
                        raise ValueError("T5 cinema script missing visual_bible")
                    # Pass 2: Dedicated Director + DP pass for rich Nano Banana + Veo 3.1 dual prompts
                    try:
                        print(f"[brain] T5 Pass 2: Directing {len(beats)} Cinema Studio shots (primary={model_name})...", flush=True)
                        dir_prompt = _build_t5_director_pass_prompt(script, brand_cast=brand.cast)
                        dir_data, d5_m = _call_pass2_with_failover(
                            api_key, models, model_name, dir_prompt, temperature=0.72, timeout=60
                        )
                        if d5_m != model_name:
                            print(f"[brain] T5 Pass 2 succeeded via fallback model {d5_m}.", flush=True)
                        shots = dir_data.get("shots") if isinstance(dir_data, dict) else None
                        if isinstance(shots, list) and len(shots) >= len(beats):
                            for idx_b, beat in enumerate(beats):
                                sh = shots[idx_b] if idx_b < len(shots) and isinstance(shots[idx_b], dict) else {}
                                fp = str(sh.get("frame_prompt") or beat.get("visual_prompt") or "").strip()
                                mp = str(sh.get("motion_prompt") or "").strip()
                                ft = str(sh.get("flow_tool") or "NANO_BANANA").strip().upper()
                                beat["flow_tool"] = "VEO_3_1" if ft == "VEO_3_1" else "NANO_BANANA"
                                beat["use_anchor_ref"] = bool(sh.get("use_anchor_ref", False))
                                raw_refs = sh.get("cast_refs") or []
                                if isinstance(raw_refs, str):
                                    raw_refs = [x.strip() for x in raw_refs.split(",") if x.strip()]
                                beat["cast_refs"] = [str(x).strip() for x in raw_refs if str(x).strip()]
                                sr = str(sh.get("scene_ref") or "").strip()
                                if sr.isdigit():
                                    sr = f"{int(sr):02d}"
                                beat["scene_ref"] = sr if sr and sr.isdigit() else ("00" if beat["use_anchor_ref"] else "")
                                beat["shot_type"] = str(sh.get("shot_type") or beat.get("shot_type") or "Close-Up").strip()
                                beat["lens"] = str(sh.get("lens") or "50mm prime").strip()
                                beat["camera_move"] = str(sh.get("camera_move") or beat.get("camera_move") or "Slow dolly push-in").strip()
                                ct = str(sh.get("cut_type") or "hard_cut").strip().lower()
                                beat["cut_type"] = "fade_black" if ct == "fade_black" else "hard_cut"
                                sl = str(sh.get("subtitle_layout") or "lower_safe").strip().lower()
                                beat["subtitle_layout"] = sl if sl in ("center_hero", "upper_left", "upper_right", "lower_safe") else "lower_safe"
                                beat["physical_action"] = str(sh.get("physical_action") or "").strip()
                                beat["frame_prompt"] = fp
                                beat["motion_prompt"] = mp
                                beat["visual_prompt"] = fp
                            print(f"[brain] T5 Pass 2 complete: directed {len(beats)} dual-prompt Veo 3.1 shots.", flush=True)
                        else:
                            print("[brain] T5 Pass 2 returned incomplete shots list; keeping Pass 1 beats.", flush=True)
                    except Exception as dir_exc:
                        print(f"[brain] T5 Pass 2 director warning (keeping Pass 1 beats): {dir_exc}", flush=True)

                # Preserve approved pitch fields if present
                if approved_pitch:
                    for key in ("title", "pitch_summary", "viewer_value", "research_basis", "hook"):
                        if approved_pitch.get(key) and not script.get(key):
                            script[key] = approved_pitch[key]

                # v5.7.6: Programmatic Ukrainian literary purity gate (brand-agnostic, only for uk/Ukrainian brands)
                if is_ukrainian_lang(brand.language):
                    uk_findings = audit_script_ukrainian(script, brand.language, rules=getattr(brand, "language_rules", None))
                    if uk_findings:
                        findings_txt = "\n".join(
                            f"- {f['field']}: found «{f['found']}» ({f['note']}) -> replace with: {f['suggestion']}"
                            for f in uk_findings[:15]
                        )
                        print(f"[brain] UK purity audit caught {len(uk_findings)} Russism/calque(s); running 1-pass literary proofread...", flush=True)
                        proof_prompt = (
                            "You are a senior Ukrainian literary editor (2019 standard orthography). "
                            "Fix ALL Russianisms, surzhyk, and Russian calques in the Ukrainian text fields of this JSON script.\n\n"
                            f"DETECTED VIOLATIONS TO FIX:\n{findings_txt}\n"
                            f"{ukrainian_purity_prompt_block(brand.language, rules=getattr(brand, 'language_rules', None))}\n"
                            "STRICT CONSTRAINTS:\n"
                            "- Keep the EXACT same JSON keys, structure, beat count, carousel_slides count, and **bold** markers.\n"
                            "- Do NOT touch English visual_prompt / frame_prompt / motion_prompt / voice_style / tiktok_music.track.\n"
                            "- Preserve exact meaning, emotional punch, and word budget while making every Ukrainian phrase 100% idiomatic literary Ukrainian.\n"
                            f"\nINPUT JSON:\n{json.dumps(script, ensure_ascii=False)}\n\nReturn ONLY the corrected JSON object."
                        )
                        try:
                            p_resp = _http_json(
                                url,
                                payload={
                                    "contents": [{"parts": [{"text": proof_prompt}]}],
                                    "generationConfig": {"temperature": 0.2, "responseMimeType": "application/json"},
                                },
                                timeout=70,
                                api_key=api_key,
                            )
                            p_raw = "".join(p.get("text", "") for p in p_resp["candidates"][0]["content"]["parts"]).strip()
                            p_script = _parse_json_response(p_raw)
                            if isinstance(p_script, dict) and isinstance(p_script.get("beats"), list) and len(p_script["beats"]) == len(beats):
                                orig_slides = script.get("carousel_slides")
                                new_slides = p_script.get("carousel_slides")
                                if not isinstance(orig_slides, list) or (isinstance(new_slides, list) and len(new_slides) == len(orig_slides)):
                                    rem = audit_script_ukrainian(p_script, brand.language, rules=getattr(brand, "language_rules", None))
                                    print(f"[brain] UK purity proofread complete: {len(uk_findings)} -> {len(rem)} remaining.", flush=True)
                                    script = p_script
                                    beats = p_script["beats"]
                                    script["_uk_purity_fixes"] = max(0, len(uk_findings) - len(rem))
                                    script["_uk_purity_remaining"] = len(rem)
                        except Exception as p_exc:
                            print(f"[brain] UK purity proofread warning (keeping original): {p_exc}", flush=True)

                # Normalize backward-compatible fields
                raw = script.get("tiktok_hashtags") or []
                hashtags = raw if isinstance(raw, list) else str(raw).split()
                script["tiktok_hashtags"] = hashtags
                script["hashtags"] = hashtags
                script["caption"] = script.get("telegram_caption") or script.get("tiktok_seo_caption") or ""
                script["youtube_title"] = _sanitize_youtube_title(
                    str(script.get("youtube_title") or ""),
                    fallback=str(script.get("title") or ""),
                )
                script["_model"] = model_name
                script["_has_live_research"] = bool(trend_brief)
                return script
            except Exception as exc:
                print(f"[brain] {model_name} attempt {attempt + 1} failed: {exc}", flush=True)
                last_error = exc
                # Immediately fail over to next Gemini model on 503/429/timeout; only retry same model on validation errors
                if any(k in str(exc) for k in ("script too short", "dialogue too short", "missing visual_bible", "without a valid")) and attempt == 0:
                    time.sleep(1)
                    continue
                break

    raise RuntimeError(f"All Gemini text models failed. Last error: {last_error}")
