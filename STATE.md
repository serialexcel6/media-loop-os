# MediaLoop OS — Current State

- **Version:** v5.9.2 (2026-12-22)
- **Architecture:** `$0` serverless, brand-agnostic content OS controlled from iPhone via Telegram Bot + Cloudflare Worker (`media-loop-os-hub`) + Cloudflare D1 (`media-loop-os-db`) + GitHub Actions + private Google Drive (`MediaLoop-OS/`).
- **Live AI Stack:** `$0` Gemini Free Tier (`gemini-flash-latest` / `gemini-3.5-flash-lite` / `gemini-3.8-flash` in Worker with `thinkingBudget: 0`; `gemini-4-hydrogen` / `gemini-3.8-flash` / `gemini-flash-latest` / `gemini-3.5-flash-lite` in Python via `x-goog-api-key` + retries) + `$0` Tavily Search API (tracked on 2xx in D1).
- **Tiers:** `T1` (Editorial Card / 9s video, 28% music, auto-fit), `T2` (Carousel 5–7 slides), `T3` (20–25s short), `T4` (36–46s daily voiced vertical, lower-third `#D4B483` captions), `T5` (Flagship Human Cinema via Google Flow, auto-archiving unique inbox audio into `04-MUSIC/t5/`).
- **Cron Schedule (4/5 Free Tier):** `*/5 * * * *` (Calendar reminders + morning catch-up), `30 4 * * *` (own-channel analytics sync), `40 4 * * *` (competitor radar + workflow dispatch + Sunday D1 backup), `0 5 * * *` (Morning Page + Weekly Playbook + Health/Token alerts).

## Recent Releases
- **v5.9.2 (2026-12-22):** Telegram UX Lightening & Stability — collapsed 55-button Calendar Grid into 7 day drill-down buttons (`grid_1..7`), reduced video preview cards from 11 buttons to 6 + in-place `🎛 Правки / Звук` submenu, unified `/queue` & `/signals` gaps with Calendar 2.0 (`calendar_slots`) + legacy reminder dedup guard, moved `cal_attach`/`comp_scan`/`council_playbook` into `ctx.waitUntil`, hardened `brain.py`/`critic.py` (`x-goog-api-key` + retries) & `tiktok.js` fallback URL, synced `PROJECT.md`/`ROADMAP.md`.
- **v5.9.1 (2026-12-22):** Deep Audit Hotfix — fixed 3 P0 crashes (`publish.py`, `d1_backup`, `pitch.js`), restored `.ass` audit & 14-day spoken hooks in Council, eliminated double 5-min reminders, fixed T1 auto-fit & `#D4B483` captions, added `LIVE_Analytics.md` & `Saves: N/A`.
- **v5.9.0 (2026-12-22):** Reliability & Self-Learning Upgrade — D1 backup, cron alerts, Tavily counter, 14-day hooks loop, Eternal Topic Memory, T5 audio archiving, JS/Python guard suites.
