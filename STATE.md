# MediaLoop OS — Current State

- **Version:** v6.0.0 (2026-12-23)
- **Architecture:** `$0` serverless, brand-agnostic content OS controlled from iPhone via Telegram Bot + Cloudflare Worker (`media-loop-os-hub`) + Cloudflare D1 (`media-loop-os-db`) + GitHub Actions + private Google Drive (`MediaLoop-OS/`).
- **Live AI Stack:** `$0` Gemini Free Tier (`gemini-flash-latest` / `gemini-3.5-flash-lite` / `gemini-3.8-flash` in Worker; `gemini-4-hydrogen` / `gemini-3.8-flash` in Python via `x-goog-api-key`) + `$0` Cloudflare FLUX + `$0` Tavily Search API.
- **Format Matrix (`T0–T5`):** `T0` (free-flow text/polls), `T1 / T1.1` (pure static PNG `9:16 + 4:5`, optional feathered noir photo, zero video/music), `T2 / T2.1` (5-slide golden carousel `9:16 + 4:5 + cover_4x5.png`), `T3` (20–25s dynamic mini-film), `T4` (30–40s 2-voice Flow dialogue), `T5` (50–90s flagship mini-film).
- **Cron Schedule (4/5 Free Tier):** `*/5 * * * *` (Calendar reminders + morning catch-up), `30 4 * * *` (own-channel analytics sync), `40 4 * * *` (competitor radar + workflow dispatch + Sunday D1 backup), `0 5 * * *` (Morning Page + Weekly Playbook + Health/Token alerts).

## Recent Releases
- **v6.0.0 (2026-12-23):** Stage 2.2 Static & Carousel Architecture — converted `T1` to pure dual PNG (`9:16 + 4:5`), added `T1.1` & `T2.1` organic noir photo blending (22% smoothstep feather + dark text scrim), standardized 5-slide `T2/T2.1` dual export + `cover_4x5.png`, tier-aware 6-button Telegram preview menus (`T1 ↔ T1.1`, `T2 ↔ T2.1`, `Новый фон`, `Ссылки 9:16/4:5`), and official Threads API `IMAGE` & `CAROUSEL` auto-publishing.
- **v5.9.3 (2026-12-22):** Platform Connections Polish — consolidated TikTok OAuth, Threads OAuth, and Telegram channel setup inside `📡 Режим публикаций`, cleaned Drive `_SYSTEM/`.
- **v5.9.2 (2026-12-22):** Telegram UX Lightening — 7-day drill-down Calendar Grid, 6-button video previews, unified `calendar_slots`, `ctx.waitUntil` async callbacks.
