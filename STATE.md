# MediaLoop OS — Current State

- **Version:** v6.2.2 (2026-12-23)
- **Architecture:** `$0` serverless, brand-agnostic content OS controlled from iPhone via Telegram Bot + Cloudflare Worker (`media-loop-os-hub`) + Cloudflare D1 (`media-loop-os-db`) + GitHub Actions + private Google Drive (`MediaLoop-OS/`).
- **Live AI Stack:** `$0` Gemini Free Tier (`gemini-flash-latest` / `gemini-3.5-flash-lite` / `gemini-3.8-flash` in Worker; `gemini-4-hydrogen` / `gemini-3.8-flash` / `gemini-flash-latest` / `gemini-3.5-flash-lite` in Python with fast 503 failover via `x-goog-api-key`) + `$0` Gemini 3.8 TTS (single & 2-voice dialogue) + `$0` Cloudflare FLUX + `$0` Tavily Search API.
- **Format Matrix (`T0–T5`):** `T0` (free-flow text/polls), `T1 / T1.1` (pure static PNG `9:16 + 4:5`; `T1.1` airy noir poster), `T2 / T2.1` (5-slide golden carousel `9:16 + 4:5 + cover_4x5.png`), `T3` (20–25s 2-pass Cinema Engine with 45–58 word cap, `atempo` pacing guard, max-2-silhouette visual diversity, beat-separated subtitles & PyAV-free Whisper alignment), `T4` (30–40s 2-voice domestic dialogue with Google Flow OTS/Reaction Kit + turn-locked alignment + Clean/Master), `T5` (50–90s flagship mini-film).
- **Cron Schedule (4/5 Free Tier):** `*/5 * * * *` (Smart Calendar 2.0 auto-publish TG/Threads + ideal 5-min manual reminders + T0 auto-fill), `30 4 * * *` (own-channel analytics sync), `40 4 * * *` (competitor radar + workflow dispatch + Sunday D1 backup), `0 5 * * *` (Morning Page + Weekly Playbook + Health/Token alerts).

## Recent Releases
- **v6.2.2 (2026-12-23):** T3 Polish — removed forced silhouette from `QUALITY_GUARD_SUFFIX` + hard max-2 silhouette cap in `generate_scene_images`, tightened `T3` to 45–58 words + pitch-preserving `atempo` pacing guard (`<=24.5s`), anti-essay gate, and automatic beat-boundary punctuation/chunk splits (`join_beats_narration`).
- **v6.2.1 (2026-12-23):** PyAV-free 16kHz float32 Whisper decode & fast Gemini 503 failover.
- **v6.2.0 (2026-12-23):** Stage 2.4 T3 Cinema Engine & T4 2-Voice Dialogue Flow Workflow.
