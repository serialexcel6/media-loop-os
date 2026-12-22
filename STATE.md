# MediaLoop OS — Current State

- **Version:** v5.9.3 (2026-12-22)
- **Architecture:** `$0` serverless, brand-agnostic content OS controlled from iPhone via Telegram Bot + Cloudflare Worker (`media-loop-os-hub`) + Cloudflare D1 (`media-loop-os-db`) + GitHub Actions + private Google Drive (`MediaLoop-OS/`).
- **Live AI Stack:** `$0` Gemini Free Tier (`gemini-flash-latest` / `gemini-3.5-flash-lite` / `gemini-3.8-flash` in Worker with `thinkingBudget: 0`; `gemini-4-hydrogen` / `gemini-3.8-flash` / `gemini-flash-latest` / `gemini-3.5-flash-lite` in Python via `x-goog-api-key` + retries) + `$0` Tavily Search API (tracked on 2xx in D1).
- **Tiers:** `T1` (Editorial Card / 9s video, 28% music, auto-fit), `T2` (Carousel 5–7 slides), `T3` (20–25s short), `T4` (36–46s daily voiced vertical, lower-third `#D4B483` captions), `T5` (Flagship Human Cinema via Google Flow, auto-archiving unique inbox audio into `04-MUSIC/t5/`).
- **Cron Schedule (4/5 Free Tier):** `*/5 * * * *` (Calendar reminders + morning catch-up), `30 4 * * *` (own-channel analytics sync), `40 4 * * *` (competitor radar + workflow dispatch + Sunday D1 backup), `0 5 * * *` (Morning Page + Weekly Playbook + Health/Token alerts).

## Recent Releases
- **v5.9.3 (2026-12-22):** Platform Connections Polish — moved `TikTok OAuth` out of `⚙️ Система` into `📡 Режим публикаций → 🎵 TikTok`, added 1-tap `Threads OAuth` & `Telegram-канал` setup buttons inside their respective publish mode screens, cleaned `_SYSTEM/updates/` & `_SYSTEM/archive/`, synced Drive `repo-mirror`.
- **v5.9.2 (2026-12-22):** Telegram UX Lightening & Stability — 7-day drill-down Calendar Grid, 6-button video preview + collapsible `🎛 Правки / Звук` submenu, unified `/queue` & `/signals` with `calendar_slots`, `ctx.waitUntil` async callbacks, `x-goog-api-key` headers + retries.
- **v5.9.1 (2026-12-22):** Deep Audit Hotfix — fixed 3 P0 crashes (`publish.py`, `d1_backup`, `pitch.js`), restored `.ass` audit & 14-day spoken hooks in Council, eliminated double 5-min reminders, fixed T1 auto-fit & `#D4B483` captions, added `LIVE_Analytics.md` & `Saves: N/A`.
