# MediaLoop OS — Current State

**Version:** `v5.0.9` (2026-12-21)
**Active Focus:** T5 Human Cinema & Recurring Cast integration, dynamic scene-adapted wardrobe, Veo 3.1 Simple Physics prompts, compact iPhone Flow Kit, and T5 music hierarchy.

## Changes in `v5.0.9`
- **Recurring Cast & Folders (`core/gdrive.py`, `core/brand_loader.py`):** Brand-agnostic parser for optional `Recurring Cinema Cast` + `Narrator Separation` / `Dynamic Wardrobe Rule` in `Brand Passport`, synced via D1 into `brand.cast` & `brand.cast_rules`. Auto-ensures `01-BRAND/cast/` and `04-MUSIC/t5/`.
- **T5 Human Cinema Director (`core/brain.py`, `core/tts.py`):** Injects `brand.cast` into T5 Pass 1 & Pass 2, enables natural close-up character faces on T5, adds `wardrobe_plan` (scene-adapted clothing + smart `*_face.jpg` vs `*_face.jpg + *_body.jpg` ref selection + continuity), enforces Veo 3.1 Simple Physics rule, and registers `Algieba` in `CINEMA_VOICES`.
- **Compact T5 Telegram Kit (`core/telegram_handoff.py`):** Adds 1-screen `01–12` shot cheat sheet with exact `cast_refs` badges, hides redundant `motion_prompt` blocks on photo-only shots in Telegram (kept in `DIRECTOR_SHOT_LIST.txt`), adds iPhone one-by-one upload tip.
- **T5 Critic & Music Priority (`core/critic.py`, `core/pipeline.py`):** Removes T3/T4 close-up AI-face penalty for `T5` (judges natural acting & artifact-free quality instead); T5 assembly checks `05-FLOW-INBOX/<job_id>/*.mp3|wav` -> `04-MUSIC/t5/` -> `04-MUSIC/<mood>/`.

## Stage 5.1.0 — AI Sound Design (Semantic SFX & Ambient Beds) + Audit Polish
- `core/gdrive.py`: Added `list_drive_sfx_catalog()` and selective `download_drive_sfx_by_names()` so AI sees all files in `04-MUSIC/sfx/` by name and only downloads tracks actually chosen for the video.
- `core/brain.py`: Injected brand-agnostic `AVAILABLE SOUND & AMBIENCE LIBRARY` into T3/T4 and T5 prompts; AI outputs optional `sound_design` (`ambient_bed`, `ambient_mode`: `layer` | `replace_music`, `ambient_volume_pct`, `sfx_cues`).
- `core/render.py`: Upgraded `mix_background_music()` to mix `ambient_bed` as a voice-ducked 3rd atmospheric layer OR full music replacement (`replace_music`), plus up to 3 timed, fade-trimmed `sfx_cues` (keeping classic `sfx_hook`/`sfx_whoosh` fallback).
- `core/tiktok_analytics.py` & `core/analytics.py`: Added `_fix_mojibake()` to repair double-encoded UTF-8 TikTok emojis without affecting Cyrillic.
- `worker/src/signals.js`: Excluded `archived` and `signal_pitch` from `getRecentTopicTitles` `avoidList` so unapproved pitches never block fresh `/signals`.
- `worker/src/index.js` & `worker/src/brands.js`: Updated `/health` stage to `5.1.0` and voice count label to 7 voices.
