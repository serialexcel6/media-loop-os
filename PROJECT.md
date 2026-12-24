# MediaLoop OS — Architecture & Operating Charter

## 1. Mission
Build a reusable, brand-agnostic autonomous media operating system capable of running multi-platform channels (YouTube, TikTok, Instagram, Telegram, Threads, X) as a closed feedback loop (**LOOP**) managed from an iPhone with **$0 mandatory extra monthly subscriptions**.

**Core Principle:** *AI moves the information. The owner moves the brand and the budget.*

## 2. Production Architecture (v6.5.2 Serverless `$0` Stack)

| Layer | Role | Active Stack |
| :--- | :--- | :--- |
| **01 · Signals & Radar** | Live trend discovery, competitor outliers, micro-channel breakouts | Gemini Free Tier (`thinkingBudget: 0`) + Tavily Search API (1,000/mo `$0`, tracked in D1) + YouTube Data API v3 (web ideas separated from measured outliers) |
| **02 · System of Record** | Operational state, tiered calendar, honest publish receipts, backups | Cloudflare D1 (`media-loop-os-db`, 13 tables incl. `webhook_dedup` & `interruptions`, weekly/manual Drive backups) + GitHub (`core/`, `worker/`) + private Google Drive (`MediaLoop-OS/`) |
| **03 · The Brain & Council** | Scripting, 5-agent Council debate (Mon/Thu after fresh analytics), preview QA | Gemini (`gemini-4-hydrogen` / `gemini-3.8-flash` / `gemini-flash-latest` / `gemini-3.5-flash-lite`, fast 503 failover) + Ukrainian purity & `.ass` TV.709 subtitle guards |
| **04 · Knowledge Layer** | `Rules Once` per brand (private & cloneable) | `MediaLoop-OS/PROJECTS/<slug>/01-BRAND/` (`Brand Passport`, `Design Guide`, custom fonts, T4/T5 cast refs) synced to D1 via `/sync_brands`; repo holds only `brands/_template/` |
| **05 · Render Server** | Voiceover, word-level subtitles, video/card assembly, loudness QA | GitHub Actions (`ubuntu-latest`, Python 3.12 stdlib, pip/Whisper cache, 20m timeout) + Gemini 3.8 TTS + `faster-whisper` / FFmpeg (`mean_volume` + `blackdetect` QA) + Pillow + Cloudflare FLUX + Google Flow (T4/T5) |
| **06 · Format Matrix (`T0–T5`)** | Symmetrical multi-tier production ladder | `T0` (text/interactive stories), `T1.1` (pure static PNG `9:16+4:5`), `T1.2` (+ noir photo), `T2.1` (5-slide pure carousel), `T2.2` (+ noir photo), `T3` (20–25s Cinema Engine), `T4` (30–40s 2-voice dialogue), `T5` (50–90s biweekly flagship) |
| **07 · Distribution & Analytics** | Single-scheduler Calendar 2.2 + honest receipt loop | Unified Kyiv evening wave (`19:25 TT · 19:30 IG · 19:35 YT Shorts · 19:40 X · 19:45 alternating TT/IG T0 Stories`), `dispatched` → `published` receipt confirmation with external IDs, `04:30 UTC` analytics sync ahead of `04:40 UTC` Mon/Thu strategy, direct tier/ID attribution |
| **08 · Human Handoff** | Mobile approvals, webhook dedup, Workers Logs, 07:00 Morning Page | Telegram Bot on Cloudflare Worker (`media-loop-os-hub`, `[observability]` enabled, zero npm deps, 4/5 Free Tier crons) |

## 3. Language Policy
- **Engine (`core/`, `worker/`), schemas, and repo docs:** English code; Telegram owner UI supports `en`/`uk`/`ru`.
- **Channel content:** Controlled strictly by each brand's `Brand Passport` (with automated Ukrainian literary purity guard `core/uk_purity.py` for `uk` brands).

## 4. What Interrupts The Loop (8 Mandatory Guardrails)
1. **Risky / unverified factual claim** flagged by editorial QA (logged to D1 `interruptions` + Telegram alert).
2. **Quota / free-tier threshold reached** (85% Tavily cap or <=7-day OAuth token expiry — logged to `interruptions` + Telegram alert).
3. **Unlicensed or vocal audio asset** detected (automatic instrumental filter).
4. **Viral spike** on a published post (>48h old surge alert in Telegram).
5. **High-risk or escalated comment** requiring owner judgment.
6. **Platform policy / API auth / publish failure** (cron errors, auto-publish failures, Stage 2 errors — logged to `interruptions` + rate-limited Telegram alerts).
7. **Render or QA validation failure** (`volumedetect` peak + `mean_volume`, `blackdetect`, `.ass` TV.709 subtitle audit, duration/pacing guard).
8. **Any publish action without explicit owner approval** (fail-closed `manual` modes, stale-button guard, webhook `update_id` dedup, atomic D1 claim locks).
