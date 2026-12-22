# MediaLoop OS — Current State

- **Version:** v5.9.1 (2026-12-22)
- **Architecture:** `$0` serverless, brand-agnostic content OS controlled from iPhone via Telegram Bot + Cloudflare Worker (`media-loop-os-hub`) + Cloudflare D1 (`media-loop-os-db`) + GitHub Actions + private Google Drive (`MediaLoop-OS/`).
- **Live AI Stack:** `$0` Gemini Free Tier (`gemini-flash-latest` / `gemini-3.5-flash-lite` / `gemini-3.8-flash` in Worker with `thinkingBudget: 0`; `gemini-4-hydrogen` / `gemini-3.8-flash` / `gemini-flash-latest` / `gemini-3.5-flash-lite` in Python) + `$0` Tavily Search API (`TAVILY_API_KEY`, tracked on 2xx in D1).
- **Tiers:** `T1` (Editorial Card / 9s video, 28% music, auto-fit), `T2` (Carousel 5–7 slides), `T3` (20–25s short), `T4` (36–46s daily voiced vertical, lower-third `#D4B483` captions), `T5` (Flagship Human Cinema via Google Flow, auto-archiving unique inbox audio into `04-MUSIC/t5/`).
- **Cron Schedule (4/5 Free Tier):** `*/5 * * * *` (Vault/Calendar reminders + 30-min capped morning catch-up), `30 4 * * *` (own-channel analytics sync), `40 4 * * *` (competitor radar + workflow dispatch + Sunday D1 backup), `0 5 * * *` (Morning Page + Weekly Playbook + Health/Token alerts).

## Recent Releases
- **v5.9.1 (2026-12-22):** Deep Audit Hotfix — fixed 3 P0 crashes (`publish.py` `tt_mode` UnboundLocalError + `inbox` check, `pipeline.py`/`gdrive.py` D1 backup `X-Worker-Secret` & `PROJECT_ROOT_FOLDER` -> `_SYSTEM/backups/`, `pitch.js` `existing.brand_slug`), restored `.ass` subtitle audit (`subtitles_file_id`) & 14-day spoken hooks in Python Council (`/api/strategy/context`), eliminated duplicate 5-min reminders, fixed `threads/text_am` autotime & `cal_clear_job` vaulted restore, moved `cal_gen`/`cal_derive`/`comp_social_scan` to `ctx.waitUntil`, fixed T1 lead auto-fit & `#D4B483` lower-third captions, added `LIVE_Analytics.md` & `Saves: N/A`, YouTube-only competitor filter, and System Hub `/backup` button.
- **v5.9.0 (2026-12-22):** Reliability & Self-Learning Upgrade — D1 backup, cron alerts, Tavily counter, 14-day hooks loop, Eternal Topic Memory, T5 audio archiving, JS/Python guard suites.
- **v5.8.1 (2026-12-22):** Full audit remediation across Worker, Python Core, GitHub Workflows, and Google Drive docs.
