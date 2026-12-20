# MediaLoop OS — Current State

**Version:** `v5.0.0` (2026-12-20)
**Active Focus:** Full end-to-end stabilization of video production, subtitle sync, Cloudflare Worker cron/queue/timeouts, security hardening, and Google Drive alignment.

## Changes in `v5.0.0`
- **Subtitle & Sync Core (`core/subtitles.py`, `core/render.py`):** Non-monotonic outlier rejection in Gemini Audio Alignment, fallback to Gemini Audio when Whisper snap match is `<30%` (never raw corrupted transcript), `vad_filter=True` with safe fallback, 200ms lead-pad alignment, unique per-job temp `.ass` paths (no concurrent clobber).
- **Visuals, T1/T2/T3 & T5 (`core/visuals.py`, `core/cards.py`, `core/pipeline.py`, `core/gdrive.py`, `core/brain.py`, `core/critic.py`):** Magic-byte image validation & Telegram alert on empty FLUX, stronger hands/clock scrub, T1 uploads static `t1_card.png` alongside 9s MP4 + fixes digit regex & bullet highlight bugs + critic checks `key_points`, T2 unlocks 6th slide & drops wasted FLUX in repair, T3 aligned to `20–25s` & 4–7 scenes, T5 natural numeric file sorting, `0.0` score falsy fix.
- **Cloudflare Worker Stability & Security (`worker/src/index.js`, `queue.js`, `pitch.js`, `signals.js`, `reports.js`):** Fixed odd-day cron crash (imported `makeJobId`), unlocked `card`/`short`/`flagship` in `queue.js` grid & `/queue` UI, wrapped `JSON.parse` & `scheduled()` safely, safe 2h cutoff on `/clean_pitches`, 22s Gemini timeout budget (`9s+8s+5s`), added `t3` to `signals.js` schema, scoped morning digest to active brand, constant-time secret comparison, `x-goog-api-key` headers, version bumped to `5.0.0`.
