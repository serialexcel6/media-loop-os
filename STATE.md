# MediaLoop OS — Current State

**Version:** `v5.0.9` (2026-12-21)
**Active Focus:** T5 Human Cinema & Recurring Cast integration, dynamic scene-adapted wardrobe, Veo 3.1 Simple Physics prompts, compact iPhone Flow Kit, and T5 music hierarchy.

## Changes in `v5.0.9`
- **Recurring Cast & Folders (`core/gdrive.py`, `core/brand_loader.py`):** Brand-agnostic parser for optional `Recurring Cinema Cast` + `Narrator Separation` / `Dynamic Wardrobe Rule` in `Brand Passport`, synced via D1 into `brand.cast` & `brand.cast_rules`. Auto-ensures `01-BRAND/cast/` and `04-MUSIC/t5/`.
- **T5 Human Cinema Director (`core/brain.py`, `core/tts.py`):** Injects `brand.cast` into T5 Pass 1 & Pass 2, enables natural close-up character faces on T5, adds `wardrobe_plan` (scene-adapted clothing + smart `*_face.jpg` vs `*_face.jpg + *_body.jpg` ref selection + continuity), enforces Veo 3.1 Simple Physics rule, and registers `Algieba` in `CINEMA_VOICES`.
- **Compact T5 Telegram Kit (`core/telegram_handoff.py`):** Adds 1-screen `01–12` shot cheat sheet with exact `cast_refs` badges, hides redundant `motion_prompt` blocks on photo-only shots in Telegram (kept in `DIRECTOR_SHOT_LIST.txt`), adds iPhone one-by-one upload tip.
- **T5 Critic & Music Priority (`core/critic.py`, `core/pipeline.py`):** Removes T3/T4 close-up AI-face penalty for `T5` (judges natural acting & artifact-free quality instead); T5 assembly checks `05-FLOW-INBOX/<job_id>/*.mp3|wav` -> `04-MUSIC/t5/` -> `04-MUSIC/<mood>/`.

## Stage 5.2.0 — Manual Publish Mode & 5-Minute Calendar Reminders
- `worker/src/reports.js` & `worker/src/index.js`: Added 3rd option `🛑 Отключить автопостинг (Вручную)` (`manual`) to `📺 Режим YouTube` alongside `Unlisted` and `Public`, keeping all YouTube API code intact; updated `/health` stage to `5.2.0`.
- `worker/src/vault.js`: When YouTube and/or TikTok are in `manual` mode, the 5-minute cron sends a ready-to-copy Telegram reminder 5 minutes before the scheduled slot (title with `#shorts`, descriptions, hashtags, Drive link, plus `✅ Я опубликовал` and `⏳ +1 час` buttons) and skips API auto-publishing when both platforms are manual.
- `core/publish.py`: Respects `youtube_privacy == "manual"` during `only == "all"` publish runs so YouTube Data API is never called when auto-posting is disabled.

## Stage 5.1.1 — T5 Subtitle Sync Validator & Face-Safe Placement
- `core/subtitles.py`: Added strict `_validate_alignment()` guard across both Whisper and Gemini Audio layers (rejects false dead gaps over voiced speech, compressed `<0.085s` word bursts, tail overflow, and >15% pacing drift, falling back cleanly to FFmpeg speech-aligned timings). Added time-bounded anchor filtering in `_snap_to_narration()` and cleaned up Gemini Audio model list.
- `core/render.py`: Moved `T5CenterHero` from vertical center (`Alignment=5`, overlapping actor eyes/faces on close-ups) to cinema lower-third (`Alignment=2, MarginV=520, Fontsize=74`), fixed `\fad` escape bug in `BrandMark`, and widened smooth Veo `setpts` stretch cap from `1.45x` to `1.55x`.
- `core/critic.py` + `core/gdrive.py` + `core/pipeline.py`: Added objective `.ass` subtitle audit (`_audit_ass_subtitles`) with programmatic hard score cap (`<= 5.0`) on dead gaps, bursts, or dropped endings; hardened Dima/Vitya/Izyum prompts for 3-point subtitle/audio sync & scene-loop checks; fixed T5 duration norm (`50–78s`, no false `>52s` T4 penalty); blocked invalid FLUX `scene_fixes` on T5; enforced Russian future/infinitive tense in `fix_summary`; cleaned up dead Gemini model aliases.
- `worker/src/index.js`: Updated `/health` stage to `5.1.1`.

## Stage 5.1.0 — AI Sound Design (Semantic SFX & Ambient Beds) + Audit Polish
- `core/gdrive.py`: Added `list_drive_sfx_catalog()` and selective `download_drive_sfx_by_names()` so AI sees all files in `04-MUSIC/sfx/` by name and only downloads tracks actually chosen for the video.
- `core/brain.py`: Injected brand-agnostic `AVAILABLE SOUND & AMBIENCE LIBRARY` into T3/T4 and T5 prompts; AI outputs optional `sound_design` (`ambient_bed`, `ambient_mode`: `layer` | `replace_music`, `ambient_volume_pct`, `sfx_cues`).
- `core/render.py`: Upgraded `mix_background_music()` to mix `ambient_bed` as a voice-ducked 3rd atmospheric layer OR full music replacement (`replace_music`), plus up to 3 timed, fade-trimmed `sfx_cues` (keeping classic `sfx_hook`/`sfx_whoosh` fallback).
- `core/tiktok_analytics.py` & `core/analytics.py`: Added `_fix_mojibake()` to repair double-encoded UTF-8 TikTok emojis without affecting Cyrillic.
- `worker/src/signals.js`: Excluded `archived` and `signal_pitch` from `getRecentTopicTitles` `avoidList` so unapproved pitches never block fresh `/signals`.
- `worker/src/index.js` & `worker/src/brands.js`: Updated `/health` stage to `5.1.0` and voice count label to 7 voices.

## Stage 5.2.1 — Unified YouTube & TikTok Mode Menus
- Unified YouTube and TikTok publish-mode menus (`worker/src/reports.js`, `worker/src/index.js`): matching full-width `🛑 Отключить автопостинг (Вручную)` button row (no text truncation), matching status text, and identical in-place `editMessageText` + toast confirmation on selection.
