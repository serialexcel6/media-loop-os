# MediaLoop OS — Current State

- **Version:** v6.4.0 (2026-12-23)
- **Architecture:** `$0` serverless, brand-agnostic content OS controlled from iPhone via Telegram Bot + Cloudflare Worker (`media-loop-os-hub`) + Cloudflare D1 (`media-loop-os-db`) + GitHub Actions + private Google Drive (`MediaLoop-OS/`).
- **Live AI Stack:** `$0` Gemini Free Tier (`gemini-flash-latest` / `gemini-3.5-flash-lite` / `gemini-3.8-flash` in Worker; `gemini-4-hydrogen` / `gemini-3.8-flash` / `gemini-flash-latest` / `gemini-3.5-flash-lite` in Python with fast 503 failover on Pass 1 & Pass 2 via `x-goog-api-key`) + `$0` Gemini 3.8 TTS (single & 2-voice dialogue) + `$0` Cloudflare FLUX + `$0` Tavily Search API.
- **Symmetrical Format Matrix (`T0–T5`):** `T0` (text/interactive stories), `T1.1` (pure static PNG `9:16+4:5`), `T1.2` (static PNG + noir photo), `T2.1` (5-slide pure carousel), `T2.2` (5-slide carousel + noir photo), `T3` (20–25s solo mini-film), `T4` (30–40s 2-voice dialogue), `T5` (50–90s biweekly flagship).
- **Calendar 2.2 & Publishing (`4/5` Free Tier Crons):** Unified evening wave (`19:25 TT · 19:30 IG · 19:35 YT Shorts · 19:40 X · 19:45 alternating TT/IG T0 Stories`), strict max-1 main post/day on TT & IG, YouTube Shorts-only (`2×T1.1 + 2×T1.2 + 1×T3 + 1×T4 + 1×T5*`), 1-tap safe repack, tier A/B analytics (`cal_tierstats`), autonomous Telegram + Threads, and toggle-ready Instagram Auto-Publish (`ig_publish_mode`, default `manual`; Option B hybrid: Reels `T3–T5` + Carousels `T2.1/T2.2` + Story auto-repost via auto-revoked Drive bridge, while `T1.1/T1.2` & `T0` Stories remain manual).

## Recent Releases
- **v6.4.0 (2026-12-23):** Stage 4.6 Instagram Auto-Publish Wiring — full `CAROUSEL` / `REELS` / `STORIES` Graph API pipeline (`publishInstagramMedia`, `finishInstagramContainer`, temporary auto-revoked Drive video bridge, Option B hybrid guard, fail-closed `manual` toggle default) + fixed `cal_pick_vid` `slotIsPost` ReferenceError & `cal_spread` `target_tier` persistence.
- **v6.3.1 (2026-12-23):** Tier A/B Analytics in Calendar Grid, AI Council hygiene (`_fix_mojibake`, `Saves: N/A`, `LIVE_Council.md`), refreshed `PROJECT.md` & `ROADMAP.md`.
- **v6.3.0 (2026-12-23):** Calendar 2.2 Tiered Matrix (`target_tier`, symmetrical `T1.1/T1.2` & `T2.1/T2.2`, alternating `19:45` TT/IG `T0` Stories).
