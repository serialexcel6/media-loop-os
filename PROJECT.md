# MediaLoop OS — Architecture & Operating Charter

## 1. Mission
Build a reusable, brand-agnostic autonomous media operating system capable of running multi-platform channels (YouTube, TikTok, Instagram, Telegram, Threads, X) as a closed feedback loop (**LOOP**) managed from an iPhone with **$0 mandatory extra monthly subscriptions**.

**Core Principle:** *AI moves the information. The owner moves the brand and the budget.*

## 2. Production Architecture (v6.3.1 Serverless `$0` Stack)

| Layer | Role | Active Stack |
| :--- | :--- | :--- |
| **01 · Signals & Radar** | Live trend discovery, competitor outliers, micro-channel breakouts | Gemini Free Tier (`thinkingBudget: 0`) + Tavily Search API (1,000/mo `$0`, tracked in D1) + YouTube Data API v3 |
| **02 · System of Record** | Operational state, tiered calendar, analytics, backups | Cloudflare D1 (`media-loop-os-db`, 12 tables, weekly/manual Drive backups) + GitHub (`core/`, `worker/`) + private Google Drive (`MediaLoop-OS/`) |
| **03 · The Brain & Council** | Scripting, 5-agent Council debate, pre-render & preview QA | Gemini (`gemini-4-hydrogen` / `gemini-3.8-flash` / `gemini-flash-latest` / `gemini-3.5-flash-lite`, fast 503 failover on Pass 1 & Pass 2) + Ukrainian purity & `.ass` TV.709 subtitle guards |
| **04 · Knowledge Layer** | `Rules Once` per brand (private & cloneable) | `MediaLoop-OS/PROJECTS/<slug>/01-BRAND/` (`Brand Passport`, `Design Guide`, custom fonts, T4/T5 cast refs) synced to D1 via `/sync_brands`; public repo holds only `brands/_template/` |
| **05 · Render Server** | Voiceover, word-level subtitles, video/card assembly | GitHub Actions (`ubuntu-latest`, Python 3.12 stdlib, pip/Whisper cache, 20m timeout) + Gemini 3.8 TTS (single & 2-voice dialogue) + `faster-whisper` (PyAV-free) / Gemini Audio / FFmpeg + Pillow + Cloudflare FLUX + Google Flow (T4/T5) |
| **06 · Format Matrix (`T0–T5`)** | Symmetrical multi-tier production ladder | `T0` (text/interactive stories), `T1.1` (pure static PNG `9:16+4:5`), `T1.2` (+ noir photo), `T2.1` (5-slide pure carousel), `T2.2` (+ noir photo), `T3` (20–25s 2-pass Cinema Engine), `T4` (30–40s 2-voice dialogue), `T5` (50–90s biweekly flagship) |
| **07 · Distribution & Analytics** | Calendar 2.2 Tiered Matrix + closed self-learning loop | Unified Kyiv evening wave (`19:25 TT · 19:30 IG · 19:35 YT Shorts · 19:40 X · 19:45 alternating TT/IG T0 Stories`), strict 1 main post/day on TT & IG, autonomous Telegram (all tiers) & Threads (`T0` + `T1.1–T2.2`), `LIVE_Analytics.md` + `LIVE_Council.md`, tier A/B analytics |
| **08 · Human Handoff** | Mobile approvals, safe 1-tap repack, 07:00 Morning Page | Telegram Bot on Cloudflare Worker (`media-loop-os-hub`, zero npm deps, 4/5 Free Tier crons) |

## 3. Language Policy
- **Engine (`core/`, `worker/`), schemas, and repo docs:** English code; Telegram owner UI supports `en`/`uk`/`ru`.
- **Channel content:** Controlled strictly by each brand's `Brand Passport` (with automated Ukrainian literary purity guard `core/uk_purity.py` for `uk` brands).

## 4. What Interrupts The Loop (8 Mandatory Guardrails)
1. **Risky / unverified factual claim** flagged by editorial QA.
2. **Quota / free-tier threshold reached** (e.g., 85% Tavily monthly cap or 7-day OAuth token expiry alert).
3. **Unlicensed or vocal audio asset** detected (automatic instrumental filter).
4. **Viral spike** on a published post (>48h old surge alert in Telegram).
5. **High-risk or escalated comment** requiring owner judgment.
6. **Platform policy / API auth failure** (rate-limited cron failure alerts).
7. **Render or QA validation failure** (`volumedetect`, `blackdetect`, `.ass` TV.709 subtitle audit, duration/pacing guard).
8. **Any publish action without explicit owner approval** (fail-closed manual modes + atomic D1 claim locks).
