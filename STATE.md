# MediaLoop OS — Current State

- **Version:** v6.2.5 (2026-12-23)
- **Architecture:** `$0` serverless, brand-agnostic content OS controlled from iPhone via Telegram Bot + Cloudflare Worker (`media-loop-os-hub`) + Cloudflare D1 (`media-loop-os-db`) + GitHub Actions + private Google Drive (`MediaLoop-OS/`).
- **Live AI Stack:** `$0` Gemini Free Tier (`gemini-flash-latest` / `gemini-3.5-flash-lite` / `gemini-3.8-flash` in Worker; `gemini-4-hydrogen` / `gemini-3.8-flash` / `gemini-flash-latest` / `gemini-3.5-flash-lite` in Python with fast 503 failover on Pass 1 & Pass 2 via `x-goog-api-key`) + `$0` Gemini 3.8 TTS (single & 2-voice dialogue) + `$0` Cloudflare FLUX + `$0` Tavily Search API.
- **Format Matrix (`T0–T5`):** `T0` (free-flow text/polls), `T1 / T1.1` (pure static PNG `9:16 + 4:5`; `T1.1` airy noir poster), `T2 / T2.1` (5-slide golden carousel `9:16 + 4:5 + cover_4x5.png`), `T3` (20–25s 2-pass Cinema Engine with 45–58 word cap, `atempo` pacing guard, non-consecutive max-2 silhouette diversity, TV.709 `#D4B483`/`#FFFFFF` subtitles & PyAV-free Whisper alignment), `T4` (30–40s 2-voice domestic dialogue with Google Flow OTS/Reaction Kit + turn-locked alignment + Clean/Master), `T5` (50–90s flagship mini-film).
- **Calendar 2.1 & Cron (4/5 Free Tier):** Unified evening manual wave (`19:25 TT · 19:30 IG · 19:35 YT Shorts · 19:40 X/YT Допис · 19:45 IG Stories`), strict max-1 main-feed post/day on TikTok & Instagram, 1-tap safe repack of unpublished slots (`cal_repack`, never touching published items), and autonomous Telegram + Threads (2×/day). Crons: `*/5 * * * *`, `30 4 * * *`, `40 4 * * *`, `0 5 * * *`.

## Recent Releases
- **v6.2.5 (2026-12-23):** Calendar 2.1 Evening Wave & Safe Repack — unified manual wave (`19:25 TT → 19:30 IG → 19:35 YT Shorts`, `+19:40 X/YT Допис`, `+19:45 IG Stories`), strict 1 main-feed post/day guard on TikTok & Instagram (`isMainFeedSlot`), 1-tap `♻️ Переразложить невышедшее` (`repackUnpublishedCalendar`, zero duplicates of published slots), and wave-preserving adaptive timing.
- **v6.2.4 (2026-12-23):** TG video auto-publish in calendar, guaranteed IG/TT hashtags, Pass-2 Gemini model failover.
- **v6.2.3 (2026-12-23):** `TV.709` color-accurate subtitles, non-consecutive silhouettes, quote punctuation fix & upgraded `[Изюм]`.
