# MediaLoop OS — Current State

**Version:** `v5.0.9` (2026-12-21)
**Active Focus:** T5 Human Cinema & Recurring Cast integration, dynamic scene-adapted wardrobe, Veo 3.1 Simple Physics prompts, compact iPhone Flow Kit, and T5 music hierarchy.

## Changes in `v5.0.9`
- **Recurring Cast & Folders (`core/gdrive.py`, `core/brand_loader.py`):** Brand-agnostic parser for optional `Recurring Cinema Cast` + `Narrator Separation` / `Dynamic Wardrobe Rule` in `Brand Passport`, synced via D1 into `brand.cast` & `brand.cast_rules`. Auto-ensures `01-BRAND/cast/` and `04-MUSIC/t5/`.
- **T5 Human Cinema Director (`core/brain.py`, `core/tts.py`):** Injects `brand.cast` into T5 Pass 1 & Pass 2, enables natural close-up character faces on T5, adds `wardrobe_plan` (scene-adapted clothing + smart `*_face.jpg` vs `*_face.jpg + *_body.jpg` ref selection + continuity), enforces Veo 3.1 Simple Physics rule, and registers `Algieba` in `CINEMA_VOICES`.
- **Compact T5 Telegram Kit (`core/telegram_handoff.py`):** Adds 1-screen `01–12` shot cheat sheet with exact `cast_refs` badges, hides redundant `motion_prompt` blocks on photo-only shots in Telegram (kept in `DIRECTOR_SHOT_LIST.txt`), adds iPhone one-by-one upload tip.
- **T5 Critic & Music Priority (`core/critic.py`, `core/pipeline.py`):** Removes T3/T4 close-up AI-face penalty for `T5` (judges natural acting & artifact-free quality instead); T5 assembly checks `05-FLOW-INBOX/<job_id>/*.mp3|wav` -> `04-MUSIC/t5/` -> `04-MUSIC/<mood>/`.
