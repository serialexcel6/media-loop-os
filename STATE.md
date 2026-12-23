# MediaLoop OS — Current State

- **Version:** v6.1.0 (2026-12-23)
- **Architecture:** `$0` serverless, brand-agnostic content OS controlled from iPhone via Telegram Bot + Cloudflare Worker (`media-loop-os-hub`) + Cloudflare D1 (`media-loop-os-db`) + GitHub Actions + private Google Drive (`MediaLoop-OS/`).
- **Live AI Stack:** `$0` Gemini Free Tier (`gemini-flash-latest` / `gemini-3.5-flash-lite` / `gemini-3.8-flash` in Worker; `gemini-4-hydrogen` / `gemini-3.8-flash` in Python via `x-goog-api-key`) + `$0` Cloudflare FLUX + `$0` Tavily Search API.
- **Format Matrix (`T0–T5`):** `T0` (free-flow text/polls), `T1 / T1.1` (pure static PNG `9:16 + 4:5`; `T1.1` airy noir poster with 45% open photo window), `T2 / T2.1` (5-slide golden carousel `9:16 + 4:5 + cover_4x5.png` with diverse full-bleed noir scenes), `T3` (20–25s dynamic mini-film), `T4` (30–40s 2-voice Flow dialogue), `T5` (50–90s flagship mini-film).
- **Cron Schedule (4/5 Free Tier):** `*/5 * * * *` (Smart Calendar 2.0 auto-publish TG/Threads + ideal 5-min manual reminders + T0 auto-fill), `30 4 * * *` (own-channel analytics sync), `40 4 * * *` (competitor radar + workflow dispatch + Sunday D1 backup), `0 5 * * *` (Morning Page + Weekly Playbook + Health/Token alerts).

## Recent Releases
- **v6.1.0 (2026-12-23):** Stage 2.3 Smart Calendar 2.0, Ideal 5-Min Reminders & Visual/UX Polish — airy `T1.1` poster layout (45% open photo, guaranteed `#D4B483` closing), 11% FLUX border trim + diverse non-silhouette `T2.1` visuals + dynamic swipe cues, strict «ти» & anti-academic Hook Gate + honest citation rules + `попередити біль` calque guard, collapsible `<blockquote expandable>` Telegram previews & `🏛 Разбор ИИ`, per-tier cascading `cal_spread` (exact `9:16/4:5/Clean/Master` routing, IG anti-cannibalization, YT Дописи 1×/2wk gate, TG+Threads auto-publish), and 2x faster `T1/T2` Actions (skip `ffmpeg` install, `timeout-minutes: 20`).
- **v6.0.0 (2026-12-23):** Stage 2.2 Static & Carousel Architecture (`T1/T1.1`, `T2/T2.1`, dual `9:16+4:5`, Threads `IMAGE`/`CAROUSEL` API).
- **v5.9.3 (2026-12-22):** Platform Connections Hub inside `📡 Режим публикаций` & Drive `_SYSTEM/` cleanup.
