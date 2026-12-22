# MediaLoop OS — Current State

- **Version:** v5.8.1 (2026-12-22)
- **Architecture:** `$0` serverless, brand-agnostic content OS controlled from iPhone via Telegram Bot + Cloudflare Worker (`media-loop-os-hub`) + Cloudflare D1 (`media-loop-os-db`) + GitHub Actions + private Google Drive (`MediaLoop-OS/`).
- **Live AI Stack:** `$0` Gemini Free Tier (`gemini-flash-latest` / `gemini-3.5-flash-lite` / `gemini-3.8-flash` in Worker with `thinkingBudget: 0`; `gemini-4-hydrogen` / `gemini-3.8-flash` / `gemini-flash-latest` / `gemini-3.5-flash-lite` in Python) + `$0` Tavily Search API (`TAVILY_API_KEY`).
- **Tiers:** `T1` (Editorial Card / 9s video), `T2` (Carousel 5–7 slides, auto-fit guard), `T3` (20–25s short), `T4` (36–46s daily voiced vertical), `T5` (Flagship Human Cinema via Google Flow).
- **Cron Schedule (4/5 Free Tier):** `*/5 * * * *` (Vault/Calendar reminders + 30-min capped morning catch-up), `30 4 * * *` (own-channel analytics sync), `40 4 * * *` (competitor radar + workflow dispatch), `0 5 * * *` (Morning Page + Weekly Playbook).

## Recent Releases
- **v5.8.1 (2026-12-22):** Full audit remediation — TikTok Privacy/ToS `video.upload` compliance & fail-closed timing-safe OAuth state, split `04:30`/`04:40` crons under CF 50-subrequest cap, fixed `vault_sched_set` manual reminder flag & `/limits` TikTok check, multi-brand Vault isolation, DST-aware Kyiv schedule offset, IG container `FINISHED` guard, Threads `cal_pub_now` auto-archive, T5 repair `t5_cinema_mode` & nested Drive lookup, T2 7-slide cap + auto-fit guard, canonical Python Gemini chains + Drive pagination, workflow `pillow`/secret sync hardening.
- **v5.8.0 (2026-12-22):** Live Tavily research in Signals & Pitch, format-aware calendar slot creation, unified `thinkingBudget: 0` + 400-retry across all 4 Worker Gemini callers, deterministic `TELEGRAM_WEBHOOK_SECRET` in `deploy-worker.yml`.
- **v5.7.17 (2026-12-22):** Zero-key Telegram post photos via `TAVILY_API_KEY`.
