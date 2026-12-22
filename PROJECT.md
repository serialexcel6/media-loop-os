# MediaLoop OS — Architecture & Operating Charter

## 1. Mission
Build a reusable, brand-agnostic autonomous media operating system capable of running multi-platform channels (YouTube, TikTok, Instagram, Telegram, Threads, X) as a closed feedback loop (**LOOP**) managed from an iPhone with **$0 mandatory extra monthly subscriptions**.

**Core Principle:** *AI moves the information. The owner moves the brand and the budget.*

## 2. Production Architecture (v5.9.2 Serverless `$0` Stack)

| Layer | Role | Active Stack |
| :--- | :--- | :--- |
| **01 · Signals & Radar** | Live trend discovery, competitor outliers, micro-channel breakouts | Gemini Free Tier (`thinkingBudget: 0`) + Tavily Search API (1,000/mo `$0`, tracked in D1) + YouTube Data API v3 |
| **02 · System of Record** | Operational state, calendar, analytics, backups | Cloudflare D1 (`media-loop-os-db`, 12 tables, weekly/manual Drive backups) + GitHub (`core/`, `worker/`) + private Google Drive (`MediaLoop-OS/`) |
| **03 · The Brain & Council** | Scripting, 5-agent Council debate, pre-render & preview QA | Gemini (`gemini-4-hydrogen` / `gemini-3.8-flash` / `gemini-flash-latest` / `gemini-3.5-flash-lite`) + programmatic Ukrainian purity & `.ass` subtitle guards |
| **04 · Knowledge Layer** | `Rules Once` per brand (private & cloneable) | `MediaLoop-OS/PROJECTS/<slug>/01-BRAND/` (`Brand Passport`, `Design Guide`, custom fonts, T5 cast refs) synced to D1 via `/sync_brands`; public repo holds only `brands/_template/` |
| **05 · Render Server** | Voiceover, word-level subtitles, video/card assembly | GitHub Actions (`ubuntu-latest`, Python 3.12 stdlib) + Gemini 3.8 TTS (7-voice adaptive cast) + `faster-whisper` / Gemini Audio / FFmpeg `silencedetect` + FFmpeg + Pillow + Cloudflare Workers AI FLUX + Google Flow (T5) |
| **06 · Distribution & Analytics** | Multi-platform publishing + closed self-learning loop | Telegram Bot API, Threads API (OAuth auto-refresh), YouTube Data/Analytics v2, TikTok Display & Content Posting API (Inbox drafts + Studio `.zip`/`.csv`), Instagram Graph API Insights, X API v2 |
| **07 · Human Handoff** | Mobile approvals, unified Calendar 2.0, 07:00 Morning Page | Telegram Bot on Cloudflare Worker (`media-loop-os-hub`, zero npm deps, 4/5 Free Tier crons) |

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
7. **Render or QA validation failure** (`volumedetect`, `blackdetect`, `.ass` subtitle audit, duration mismatch).
8. **Any publish action without explicit owner approval** (fail-closed manual modes + atomic D1 claim locks).
