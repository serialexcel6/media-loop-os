# MediaLoop OS — Current State

- **Version:** v6.2.4 (2026-12-23)
- **Architecture:** `$0` serverless, brand-agnostic content OS controlled from iPhone via Telegram Bot + Cloudflare Worker (`media-loop-os-hub`) + Cloudflare D1 (`media-loop-os-db`) + GitHub Actions + private Google Drive (`MediaLoop-OS/`).
- **Live AI Stack:** `$0` Gemini Free Tier (`gemini-flash-latest` / `gemini-3.5-flash-lite` / `gemini-3.8-flash` in Worker; `gemini-4-hydrogen` / `gemini-3.8-flash` / `gemini-flash-latest` / `gemini-3.5-flash-lite` in Python with fast 503 failover on both Pass 1 and Pass 2 via `x-goog-api-key`) + `$0` Gemini 3.8 TTS (single & 2-voice dialogue) + `$0` Cloudflare FLUX + `$0` Tavily Search API.
- **Format Matrix (`T0–T5`):** `T0` (free-flow text/polls), `T1 / T1.1` (pure static PNG `9:16 + 4:5`; `T1.1` airy noir poster), `T2 / T2.1` (5-slide golden carousel `9:16 + 4:5 + cover_4x5.png`), `T3` (20–25s 2-pass Cinema Engine with 45–58 word cap, `atempo` pacing guard, non-consecutive max-2 silhouette diversity, TV.709 `#D4B483`/`#FFFFFF` subtitles & PyAV-free Whisper alignment), `T4` (30–40s 2-voice domestic dialogue with Google Flow OTS/Reaction Kit + turn-locked alignment + Clean/Master), `T5` (50–90s flagship mini-film).
- **Cron Schedule (4/5 Free Tier):** `*/5 * * * *` (Smart Calendar 2.0 auto-publish TG post/photo/carousel/video + Threads + ideal 5-min manual reminders with guaranteed IG/TT hashtags + T0 auto-fill), `30 4 * * *` (own-channel analytics sync), `40 4 * * *` (competitor radar + workflow dispatch + Sunday D1 backup), `0 5 * * *` (Morning Page + Weekly Playbook + Health/Token alerts).

## Recent Releases
- **v6.2.4 (2026-12-23):** Calendar & Pass-2 Reliability Hotfix — added `telegram/video` auto-publish dispatch (`stage2-publish.yml --only telegram`) in `runCalendarReminders` & `cal_pub_now` (preserving `scheduled` status for other platforms), guaranteed IG/TT hashtags via `ensureSlotHashtags`, and added multi-model Gemini failover (`_call_pass2_with_failover`) for `T3`/`T4`/`T5` Pass 2 directing.
- **v6.2.3 (2026-12-23):** `TV.709` color-accurate subtitles, non-consecutive silhouettes, quote punctuation fix & upgraded `[Изюм]`.
- **v6.2.2 (2026-12-23):** T3 visual diversity, strict 20–25s pacing & beat-boundary subtitle splits.
