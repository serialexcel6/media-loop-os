# MediaLoop OS — Roadmap & Acceptance Criteria

## Stage 0 — Tool Benchmark & Stack Lock (Current)
- [ ] Benchmark **HyperFrames (HTML/CSS/GSAP)** vs **Revideo (MIT/TS)** vs **FFmpeg** on:
  - Format A: Dynamic text/graphic reel with word-level subtitles.
  - Format B: Multi-scene video (AI/stock scenes + voiceover + music + subtitles).
- [ ] Test Ukrainian voice quality & intonation on **Google Cloud TTS** (within free tier) + subtitle timing via `whisper.cpp` / `faster-whisper`.
- [ ] Lock winning render + TTS stack in `PROJECT.md` and `STATE.md`.
- **Acceptance:** Side-by-side rendered test MP4s (both formats) verified on iPhone for readability, subtitle sync, and Ukrainian pronunciation.

## Stage 1 — Core Skeleton & Mobile Control (Telegram + Cloudflare)
- [ ] Create minimal D1 schema (6–8 tables: `brands`, `topics`, `scripts`, `assets`, `publications`, `metrics_summary`, `knowledge`, `audit_log`).
- [ ] Deploy Cloudflare Worker Telegram Bot (`Approve / Skip`, status command, 8 loop-interruption alerts, Morning Page 07:00).
- [ ] Connect unified Google Drive folder structure (`01-BACKUPS`, `02-MEDIA`, `03-RECOVERY`, `04-WORKSPACE`, `05-ARCHIVE`).
- **Acceptance:** Send 1 command from iPhone in Telegram -> Worker logs task in D1 -> triggers GitHub Actions -> returns confirmation in Telegram.

## Stage 2 — First End-to-End Vertical Slice (1 Video, Hands-Free)
- [ ] Build GitHub Actions `render-video.yml` using the Stage 0 winning engine + Google Cloud TTS (with hard 80% free-tier quota guard).
- [ ] Upload rendered MP4 to Google Drive + send playable preview + `Approve / Skip` buttons to Telegram.
- [ ] Connect **Phase 1 Publishers**: Telegram Channel + YouTube Shorts (YouTube Data API v3).
- **Acceptance:** From 1 script input on iPhone -> cloud renders MP4 -> owner taps `Approve` -> live YouTube Short + Telegram post published automatically.

## Stage 3 — Brain & Research Automation (Gemini API)
- [ ] Implement `core/brain/` using Gemini API Free Tier + Google Search Grounding.
- [ ] Automated weekly trend/topic discovery -> script drafting using `brands/<slug>/` Knowledge Layer -> independent QA check against `rules.md` & `compliance.md`.
- **Acceptance:** System generates a verified 5-video batch draft from `brands/channel-01-uk/` with zero manual copy-pasting.

## Stage 4 — Multi-Platform Expansion (Instagram, X, TikTok)
- [ ] Add Instagram Graph API adapter (Reels/Carousels).
- [ ] Add X (Twitter) API v2 write adapter.
- [ ] Add TikTok handoff flow (ready MP4 + caption + hashtags delivered to Telegram for 2-tap publish; upgrade to auto-publish once TikTok Content Posting API audit passes).
- **Acceptance:** 1 approved content unit distributes cleanly across all 5 channels.

## Stage 5 — Analytics Loop (LOOP Closure) & Cloning
- [ ] Automated metrics collection (YouTube Analytics API + Telegram stats + manual/Sheets TikTok import) stored in **Cloudflare KV (24h TTL)** + **Google Sheets** dashboard.
- [ ] Weekly Gemini analysis updates `knowledge` in D1 and feeds next week's content plan + Morning Page 07:00.
- [ ] Clone `brands/_template/` into `brands/channel-02/` to prove multi-brand repeatability.
- **Acceptance:** Next week's content plan explicitly references validated performance insights from prior week; 2nd brand launches without touching `core/`.
