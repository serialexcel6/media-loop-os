# MediaLoop OS — Current State

**Version:** `v4.9.9` (2026-12-20)
**Active Focus:** Complete system wiring ("Связывание всех узлов"), retired `gemini-2.5-flash-lite` HTTP 404 fix, breakout spam/channel-dedup filter, canonical `T1–T5` taxonomy.

## Changes in `v4.9.9`
- **Signals & Pitch 404 Fix (`worker/src/signals.js`, `worker/src/pitch.js`, `core/*.py`):** Removed deprecated `gemini-2.5-flash-lite` (HTTP 404), fixed `AbortSignal.timeout(timeoutMs)` in `pitch.js`, added `gemini-3.8-flash` non-search fallback inside 30s Worker budget, and report all attempt errors compactly.
- **Breakout Hunter Spam Filter (`core/strategist.py`):** Filters hashtag-spam titles (`>=50%` hashtags or `<3` real words) and enforces max **1 video per channel** so no spammer can monopolize breakouts.
- **BrandKnowledge & Critic Wiring (`core/brand_loader.py`, `core/critic.py`, `core/pipeline.py`):** Added `@property` getters (`tone`, `forbidden_phrases`, `forbidden_topics`, `niche`, `editorial_persona`, `hook_style`, `council_agents`, `council_directives`); passed `tier` into `critique_and_refine_script()` with `T1`/`T2` gold-highlight preservation.
- **AI Council Feedback Loop (`worker/src/index.js`, `worker/src/signals.js`, `core/brain.py`):** Feeds latest `next_week_directives` as editorial guidance (never overriding hard `T1–T5` rules).
- **100% Brand-Agnostic & Canonical Taxonomy (`core/*.py`, `worker/src/queue.js`, `brands/channel-01-uk/`):** Removed remaining hardcoded `psychology` leaks, updated `voice.md` (`Algenib`), updated `formats.md` (`T1–T5` + future `F1–F5`), removed outdated `Minimize T1` prompt line, upgraded `queue.js` format mapping.
