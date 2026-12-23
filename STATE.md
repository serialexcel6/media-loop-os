# MediaLoop OS — Current State

- **Version:** v6.3.0 (2026-12-23)
- **Architecture:** `$0` serverless, brand-agnostic content OS controlled from iPhone via Telegram Bot + Cloudflare Worker (`media-loop-os-hub`) + Cloudflare D1 (`media-loop-os-db`) + GitHub Actions + private Google Drive (`MediaLoop-OS/`).
- **Live AI Stack:** `$0` Gemini Free Tier (`gemini-flash-latest` / `gemini-3.5-flash-lite` / `gemini-3.8-flash` in Worker; `gemini-4-hydrogen` / `gemini-3.8-flash` / `gemini-flash-latest` / `gemini-3.5-flash-lite` in Python with fast 503 failover on Pass 1 & Pass 2 via `x-goog-api-key`) + `$0` Gemini 3.8 TTS (single & 2-voice dialogue) + `$0` Cloudflare FLUX + `$0` Tavily Search API.
- **Symmetrical Format Matrix (`T0–T5`):** `T0` (text/interactive stories), `T1.1` (pure static PNG `9:16+4:5`), `T1.2` (static PNG + noir photo), `T2.1` (5-slide pure carousel), `T2.2` (5-slide carousel + noir photo), `T3` (20–25s solo mini-film), `T4` (30–40s 2-voice dialogue), `T5` (50–90s biweekly flagship).
- **Calendar 2.2 Tiered Matrix & Cron (4/5 Free Tier):** Unified evening wave (`19:25 TT · 19:30 IG · 19:35 YT Shorts · 19:40 X · 19:45 alternating TT/IG T0 Stories`). TT & IG: `1×T1.1 + 1×T1.2 + 1×T2.1 + 1×T2.2 + 1×T3 + 1×T4 + 1×T5*` (strict 1 main post/day). YT Shorts only: `2×T1.1 + 2×T1.2 + 1×T3 + 1×T4 + 1×T5*`. Autopilot: Telegram (all tiers) + Threads (`T0` + `T1.1–T2.2`). Crons: `*/5 * * * *`, `30 4 * * *`, `40 4 * * *`, `0 5 * * *`.

## Recent Releases
- **v6.3.0 (2026-12-23):** Calendar 2.2 Tiered Matrix — per-slot `target_tier` (`T0–T5`), symmetrical `T1.1/T1.2` & `T2.1/T2.2` UI labels, alternating `19:45` `TT Stories [T0]` (Mon/Wed/Fri) & `IG Stories [T0]` (Tue/Thu/Sun), YouTube Shorts-only grid with 8s PNG cards (`2×T1.1 + 2×T1.2`), Story repost checklists on TT/IG, and tier-aware Vault picking, `cal_spread` & `cal_repack`.
- **v6.2.6 (2026-12-23):** Safe Repack Clean Fix (`skipLegacyMigrate: true` + template-slot claiming).
- **v6.2.5 (2026-12-23):** Calendar 2.1 Evening Wave (`19:25/19:30/19:35`) & 1 main-feed post/day guard on TT/IG.
