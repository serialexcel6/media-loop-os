# MediaLoop OS — Current State

**Version:** `v5.7.5` (2026-12-22)
**Active Focus:** T5 Human Cinema & Recurring Cast integration, dynamic scene-adapted wardrobe, Veo 3.1 Simple Physics prompts, compact iPhone Flow Kit, and T5 music hierarchy.

## Changes in `v5.0.9`
- **Recurring Cast & Folders (`core/gdrive.py`, `core/brand_loader.py`):** Brand-agnostic parser for optional `Recurring Cinema Cast` + `Narrator Separation` / `Dynamic Wardrobe Rule` in `Brand Passport`, synced via D1 into `brand.cast` & `brand.cast_rules`. Auto-ensures `01-BRAND/cast/` and `04-MUSIC/t5/`.
- **T5 Human Cinema Director (`core/brain.py`, `core/tts.py`):** Injects `brand.cast` into T5 Pass 1 & Pass 2, enables natural close-up character faces on T5, adds `wardrobe_plan` (scene-adapted clothing + smart `*_face.jpg` vs `*_face.jpg + *_body.jpg` ref selection + continuity), enforces Veo 3.1 Simple Physics rule, and registers `Algieba` in `CINEMA_VOICES`.
- **Compact T5 Telegram Kit (`core/telegram_handoff.py`):** Adds 1-screen `01–12` shot cheat sheet with exact `cast_refs` badges, hides redundant `motion_prompt` blocks on photo-only shots in Telegram (kept in `DIRECTOR_SHOT_LIST.txt`), adds iPhone one-by-one upload tip.
- **T5 Critic & Music Priority (`core/critic.py`, `core/pipeline.py`):** Removes T3/T4 close-up AI-face penalty for `T5` (judges natural acting & artifact-free quality instead); T5 assembly checks `05-FLOW-INBOX/<job_id>/*.mp3|wav` -> `04-MUSIC/t5/` -> `04-MUSIC/<mood>/`.

## Stage 5.2.0 — Manual Publish Mode & 5-Minute Calendar Reminders
- `worker/src/reports.js` & `worker/src/index.js`: Added 3rd option `🛑 Отключить автопостинг (Вручную)` (`manual`) to `📺 Режим YouTube` alongside `Unlisted` and `Public`, keeping all YouTube API code intact; updated `/health` stage to `5.2.0`.
- `worker/src/vault.js`: When YouTube and/or TikTok are in `manual` mode, the 5-minute cron sends a ready-to-copy Telegram reminder 5 minutes before the scheduled slot (title with `#shorts`, descriptions, hashtags, Drive link, plus `✅ Я опубликовал` and `⏳ +1 час` buttons) and skips API auto-publishing when both platforms are manual.
- `core/publish.py`: Respects `youtube_privacy == "manual"` during `only == "all"` publish runs so YouTube Data API is never called when auto-posting is disabled.

## Stage 5.1.1 — T5 Subtitle Sync Validator & Face-Safe Placement
- `core/subtitles.py`: Added strict `_validate_alignment()` guard across both Whisper and Gemini Audio layers (rejects false dead gaps over voiced speech, compressed `<0.085s` word bursts, tail overflow, and >15% pacing drift, falling back cleanly to FFmpeg speech-aligned timings). Added time-bounded anchor filtering in `_snap_to_narration()` and cleaned up Gemini Audio model list.
- `core/render.py`: Moved `T5CenterHero` from vertical center (`Alignment=5`, overlapping actor eyes/faces on close-ups) to cinema lower-third (`Alignment=2, MarginV=520, Fontsize=74`), fixed `\fad` escape bug in `BrandMark`, and widened smooth Veo `setpts` stretch cap from `1.45x` to `1.55x`.
- `core/critic.py` + `core/gdrive.py` + `core/pipeline.py`: Added objective `.ass` subtitle audit (`_audit_ass_subtitles`) with programmatic hard score cap (`<= 5.0`) on dead gaps, bursts, or dropped endings; hardened Dima/Vitya/Izyum prompts for 3-point subtitle/audio sync & scene-loop checks; fixed T5 duration norm (`50–78s`, no false `>52s` T4 penalty); blocked invalid FLUX `scene_fixes` on T5; enforced Russian future/infinitive tense in `fix_summary`; cleaned up dead Gemini model aliases.
- `worker/src/index.js`: Updated `/health` stage to `5.1.1`.

## Stage 5.1.0 — AI Sound Design (Semantic SFX & Ambient Beds) + Audit Polish
- `core/gdrive.py`: Added `list_drive_sfx_catalog()` and selective `download_drive_sfx_by_names()` so AI sees all files in `04-MUSIC/sfx/` by name and only downloads tracks actually chosen for the video.
- `core/brain.py`: Injected brand-agnostic `AVAILABLE SOUND & AMBIENCE LIBRARY` into T3/T4 and T5 prompts; AI outputs optional `sound_design` (`ambient_bed`, `ambient_mode`: `layer` | `replace_music`, `ambient_volume_pct`, `sfx_cues`).
- `core/render.py`: Upgraded `mix_background_music()` to mix `ambient_bed` as a voice-ducked 3rd atmospheric layer OR full music replacement (`replace_music`), plus up to 3 timed, fade-trimmed `sfx_cues` (keeping classic `sfx_hook`/`sfx_whoosh` fallback).
- `core/tiktok_analytics.py` & `core/analytics.py`: Added `_fix_mojibake()` to repair double-encoded UTF-8 TikTok emojis without affecting Cyrillic.
- `worker/src/signals.js`: Excluded `archived` and `signal_pitch` from `getRecentTopicTitles` `avoidList` so unapproved pitches never block fresh `/signals`.
- `worker/src/index.js` & `worker/src/brands.js`: Updated `/health` stage to `5.1.0` and voice count label to 7 voices.

## Stage 5.2.1 — Unified YouTube & TikTok Mode Menus
- Unified YouTube and TikTok publish-mode menus (`worker/src/reports.js`, `worker/src/index.js`): matching full-width `🛑 Отключить автопостинг (Вручную)` button row (no text truncation), matching status text, and identical in-place `editMessageText` + toast confirmation on selection.

## Stage 5.3.0 — Smart Calendar 2.0, Format Generator, Morning Briefing 2.0 & BrandMark Safe Zone
- `core/render.py`: Lowered `BrandMark` to universal safe zone (`MarginV=275, Fontsize=28`) clear of TikTok LIVE, Instagram Reels, and YouTube Shorts top navigation overlays.
- `worker/src/calendar.js` + `worker/schema.sql`: Added `calendar_slots` table (auto-created in D1) with 5-platform multi-format support (YouTube Shorts/Long, TikTok Video/Carousel/Stories, Instagram Reels/Carousel/Post/Stories, X Text/Video/Carousel, Telegram Post/Video/Carousel), editable 7-day template grid, silent retirement of expired empty slots, Cross-Post Radar, 1-tap staggered vault spreading (`🌐 Разложить по сетке`), 1-tap X/Telegram derivatives (`✍️ Пост X / TG`), instant Gemini format generator (`🔥 Закрыть дыру`), and 5-minute reminders exclusively for ready (`🟢`) slots.
- `worker/src/reports.js` + `worker/src/index.js`: Upgraded Morning Briefing 2.0 (07:00 Kyiv) with quiet overnight trend scout saving 2 fresh ideas to `💡 Банк идей`, removed unrequested 3-pitch morning spam, and updated dynamic version to `v5.3.0`.

## Stage 5.3.1 — Adaptive Timing Engine & Daily 7/7 Cross-Platform Grid
- `worker/src/calendar.js`: Added `computeOptimalPublishTimes()` (self-learning Kyiv publish-hour optimizer powered by D1 `analytics_videos` medians & breakout hits, filtering `<30`-view API anomalies) + `🧠 Авто-время (из аналитики)` screen & 1-tap apply inside `⚙️ Сетка`.
- Upgraded default weekly grid to daily 7/7 YouTube Shorts (`19:30`), daily 7/7 TikTok (5 Video at `18:30` + 2 Carousel at `11:00`, strictly 1/day), daily 7/7 Instagram Reels (`19:45`), 2x IG Carousels (`13:30`), 3x IG Stories (`20:15`), 4x X Text (`21:00`), 3x Telegram (`13:30`/`19:00`/`18:45`), and optional Sunday YouTube Long (`17:00`).
- Prevented duplicate empty `🔴` template slots on days that already have a filled `🟢` slot for the same platform/format.

## Stage 5.3.2 — Tier-Aware Cross-Post Calendar, Strict +1 Day Stagger & Vault Sync
- `worker/src/calendar.js`: Made `cal_spread`, `cal_pick_vid`, `sendSlotCard`, and legacy migration strictly tier-aware (`T1` post card -> IG Post/TG/X, `T2` carousel -> TT Carousel + IG Carousel, `T3–T5` video -> YT Shorts -> +1d TT Video -> +1d IG Reels); fixed `cal_spread` to strictly enforce +1 day staggering per job, use template times as fallback, and print the actual placed slot date; upgraded `cal_derive` to reuse empty X/TG template slots without duplicates; added one-time `TEMPLATE_VERSION = 3` hygiene cleanup removing mismatched `T1`/`T2` jobs from non-published video slots.
- `worker/src/vault.js`: Synced `vault_unschedule` and `vault_trash` with `calendar_slots` so removed/trashed items never fire stale reminders; upgraded `sendVaultList` to show live `📅 В календаре (🟢): N` count; shortened iPhone 2-column button labels (`🌐 По сетке`, `⏰ В 1 слот`, `✍️ Пост X + TG`, `📅 Календарь`) to eliminate `...` truncation.

## Stage 5.3.3 — YouTube Radar Archive Guard & 1-Tap Slot Reset
- `worker/src/calendar.js`: Prevented `cal_pick_vid` from offering already-`published` legacy videos for YouTube Shorts slots, sorted fresh `vaulted` jobs strictly ahead of `published` archive videos (marked `♻️` vs `📦`) on other platforms, and added `cal_clear_job` to clear non-published slots for a job in 1 tap.
- `worker/src/vault.js`: Added `🧹 Сбросить слоты` button on ready Vault cards.

## Stage 5.3.4 — Full 7-Day Calendar Rendering (Mon–Sun)
- `worker/src/calendar.js`: Raised 7-day / gaps view cap from 18 to 40 slots with a 3,750-char Telegram safety guard and compact 24-char titles in week mode so all 7 days (Mon–Sun) render completely.

## Stage 5.3.5 — All-Platform Mode Toggles (IG / TG / X) & Structured Publish Reminders
- `worker/src/reports.js` + `worker/src/index.js`: Added unified publish mode toggles (`🚀 Автопубликация` / `🛑 Отключить автопостинг (Вручную)`) for Instagram, Telegram, and X right inside `⚙️ Система` alongside YouTube & TikTok, plus live 5-platform status summary.
- `worker/src/calendar.js`: Redesigned 5-minute publish reminders (`runCalendarReminders`) with numbered platform-specific steps (file link, 1-tap copy blocks, format-aware checklist tip, quick `📅 Календарь` button) and optional Telegram channel auto-posting when `tg_publish_mode = 'auto'` and `TELEGRAM_CHANNEL_ID` is set.

## Stage 5.3.6 — Platform-Specific Pre-Publish Arrow Checklists
- `worker/src/calendar.js`: Replaced 1-line tips in 5-minute publish reminders with crisp arrow-step pre-publish checklists tailored to each platform & format (covering AI-content labels in TikTok/Instagram/YouTube, 'Not made for kids', high-quality upload toggle, IG 'Share to feed', and X first-reply rule).
## Stage 5.7.0 — P0 Publish Safety, Atomic Locks & Threads OAuth Hardening (2026-12-22)
- `core/publish.py` & `core/tiktok_publish.py`: Preserved YouTube `manual`/`off`, added fail-closed `/api/settings/telegram_mode`, flagged missing `master_mp4` on `only=telegram`, fixed `vault` -> `vaulted` typo, required TikTok `SEND_TO_USER_INBOX`/`PUBLISH_COMPLETE` for `ok=True`, returned non-zero exit code on errors.
- `worker/src/vault.js`, `worker/src/pitch.js`, `worker/src/calendar.js`: Added atomic D1 claim-before-dispatch/send locks with rollback on failure to eliminate duplicate publishing.
- `worker/src/threads.js` & `worker/src/analytics.js`: Signed SHA-256 OAuth `state` (30m TTL) against CSRF, `escapeHtml` on HTML responses against XSS, UTF-8 byte-aware `clampThreadsText` for 4-byte emojis, 1x/day Telegram alert on Threads token refresh failure, unified `TG_CHANNEL_ID || TELEGRAM_CHANNEL_ID`.

## Stage 5.7.1 — P1 Calendar UUIDs, D1 Batching, Europe/Kyiv DST & Morning Cron Split (2026-12-22)
- `worker/wrangler.toml` & `worker/src/index.js`: Split heavy morning sync (`30 4 * * *`) from Morning Page (`0 5 * * *`) to stay safely under Cloudflare Free Plan's 50-subrequest/invocation cap; added `🧵 TH` mode status in `sendSystemHub`.
- `worker/src/analytics.js` & `worker/src/competitors.js`: Batched `upsertAnalytics` and `upsertCompetitorScan` via `env.DB.batch()` (40/chunk) + single pre-SELECT; moved `answerCallbackQuery` to start of `comp_scan`.
- `worker/src/calendar.js`, `worker/src/vault.js`, `worker/src/telegram.js`: UUID `slot_id`, `reminder_sent=1` only on `ok && message_id`, `threads/text` checklist, due-time Vault sorting without premature `LIMIT 10`, unified dynamic `Europe/Kyiv` DST helpers (EET +2 / EEST +3).

## Stage 5.7.2 — P1 Analytics Fidelity, Render QC, Shared HTTP Retries & 2026 Limits/Version UI (2026-12-22)
- `worker/src/index.js` & `worker/src/reports.js`: Exposed unified `OS_VERSION` (`v5.7.2`) in `⚙️ Система` and `/health`; upgraded `📊 Лимиты` to 2026 quotas (YouTube v3 100/day, Gemini Search Grounding 5,000/mo, Threads 250/24h + token days left, Instagram 200 req/h, TikTok OAuth, Cloudflare Free).
- `worker/src/analytics.js`, `worker/src/instagram.js`, `core/analytics.py`, `core/tiktok_analytics.py`: Fixed `spikeAlertedAt` double-`Z` parsing, linked `voice`/`tier` to `analytics_videos`, added Instagram `permalink` + `shares`, separated YouTube `average_view_pct` from `full_watch_rate`, moved TikTok inbox files to `processed/` only after Worker `ok`.
- `core/render.py` & `core/http_retry.py`: Added `volumedetect` silence and `blackdetect` black-frame QC checks in `verify_render_qa()`; added shared `urlopen_with_retry()` across 9 Python network modules.

## Stage 5.7.3 — $0 Tavily Web Search Grounding for Free-Tier Radar & Calendar (2026-12-22)
- `worker/src/tavily.js`: Added lightweight Tavily Search API helper (1,000 free basic searches/month, no credit card required, secret via `env.TAVILY_API_KEY`).
- `worker/src/competitors.js` & `worker/src/calendar.js`: Routed 6-platform Radar and live Calendar search through Tavily + free Gemini JSON structuring when `TAVILY_API_KEY` is configured (falling back cleanly to Gemini native grounding otherwise).
- `worker/src/reports.js` & `worker/src/index.js`: Added `Tavily Web` to `📊 Лимиты` and bumped `OS_VERSION` to `5.7.3`.

## Stage 5.7.4 — P2 Automated Test Suite, Brand-Agnostic Guard & D1 Indexes (2026-12-22)
- `tests/worker.test.mjs`, `tests/test_core.py`, `scripts/verify.sh`: Added zero-dependency Node + Python automated test suite covering all Worker JS & Core PY syntax checks, Europe/Kyiv DST, Tavily search, Threads UTF-8/XSS/OAuth guards, HTTP retries, publish safety invariants, D1 schema checks, and a strict brand-agnosticism guard.
- `worker/schema.sql`: Added `idx_analytics_videos_brand_plat` and `idx_jobs_brand_status` D1 indexes and updated schema header to 12 tables (Stage 5.7).
- `worker/src/index.js`: Bumped `OS_VERSION` to `5.7.4`.

## Stage 5.7.5 — Actionable Social-Domain Radar, Fresh Rotation & 1-Tap Pitch Buttons (2026-12-22)
- `worker/src/tavily.js` & `worker/src/competitors.js`: Restricted Radar Tavily search to real social domains (`tiktok.com`, `instagram.com`, `threads.net`, `threads.com`, `x.com`, `reddit.com`), added 14-day URL/title deduplication + rotating pillar search angles so repeated scans return fresh topics, inferred honest platform icons from actual URLs, exposed Telegram breakthroughs + failed `t.me/s/` handles directly in the report, and added 1-tap `⚡ Питч #N`, `🔄 Ещё темы`, and `🕵️ Конкуренты` inline buttons.
- `worker/src/index.js`: Added `radar_pitch` callback handler routing Radar items straight into `/new` pitch generation; bumped `OS_VERSION` to `5.7.5`.

- **v5.7.6 (Ukrainian Literary Purity Guard):** Brand-agnostic language-gated anti-Russism & anti-calque guard (`core/uk_purity.py`, `worker/src/uk_purity.js`) injected into `brain.py`, `critic.py` (hard Round-2 gate + Izium review), `calendar.js`, `pitch.js`, and `signals.js`; 1-pass automatic Ukrainian literary proofread in `brain.py` before render; carousel/card wording fix in `vault.js`.
- **v5.7.7 (Unified Calendar & Format-Aware Auto-Scheduling):** Unified `vault_sched_menu`/`vault_sched_set` with `calendar_slots` via `bindScheduledJobToCalendar` (reuses real empty template slots instead of creating duplicate `migrated` slots), promoted 1-tap `🌐 Авто-раскладка` (`cal_spread`) to top button in `📅 В календарь`, synced `jobs.status='scheduled'` inside `cal_spread`, and made `pickBestSlotForJob` format-aware (`11:00` for T2 carousels, `20:15` for T1 cards, `primeTime` for video).
- **v5.7.8 (Bulletproof Self-Healing Morning Briefing):** Extracted `deliverMorningBriefing` in `worker/src/index.js` with Kyiv-date idempotency lock, 12s Trend Scout timeout guard, HTML-to-plain-text fallback on Telegram error, and automatic `*/5` catch-up window (`07:00–13:59` Kyiv) so missed/timed-out `0 5 * * *` morning briefings self-heal within 5 minutes; removed stale `v5.3.8` label in `reports.js`.
- **v5.7.9 (Zero-Spam 4-Shelf Vault & Auto-Archive):** Removed legacy «Старая очередь» from Vault menu; separated 4 clean shelves (Календарь / Новые / Идеи / Архив); replaced 10-video burst spam with 1 compact list message + 1-card-per-click (`vault_open`, `idea_open`, `trash_open`); auto-archived jobs to `published` via `maybeArchiveJobIfComplete` when all calendar slots are published; tightened Ukrainian/Russian 5-char root topic collision detector.
