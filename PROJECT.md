# MediaLoop OS — Architecture & Operating Charter

## 1. Mission
Build a reusable, topic-agnostic autonomous media operating system capable of running multi-platform faceless channels (YouTube, TikTok, Telegram, Instagram, X) as a closed feedback loop (**LOOP**) with minimal daily owner involvement from an iPhone and **$0 mandatory extra monthly subscriptions**.

**Core Principle:** *AI moves the information. The owner moves the brand and the budget.*

## 2. System Architecture (Serverless, 0-USD Equivalent of ReStructure AI Loop)

| Layer | Role | Approved Stack |
| :--- | :--- | :--- |
| **01 · Signals** | Trends, audience questions, competitor research | Gemini API (Google Search Grounding) + YouTube Trends + Reddit/Google Trends |
| **02 · System of Record** | Operational state, tasks, experiments, audit | Cloudflare D1 (minimal schema: 6–8 tables) + GitHub (code & Knowledge Layer) + Google Drive (media & backups) |
| **03 · The Brain** | Strategy, scripting, QA, loop analysis | Gemini (interactive strategy in chat + autonomous Gemini API Free Tier in backend) |
| **04 · Knowledge Layer** | `Rules Once` per brand (cloneable) | `brands/<slug>/` — 8 compact Markdown/YAML files + NotebookLM per brand |
| **05 · Render Server** | Voiceover, word-level subtitles, video assembly | GitHub Actions (2,000 free min/mo, $0 cap) + Google Cloud TTS (free tier 1–4M chars/mo) + TBD Render Engine (Stage 0 benchmark: HyperFrames vs Revideo vs FFmpeg) |
| **06 · Distribution & Analytics** | Publishing + metrics loop without D1 Time Travel conflict | Official APIs (Phase 1: Telegram + YouTube Shorts; Phase 2: Instagram, X, TikTok 2-tap handoff until API audit) + Cloudflare KV (24h TTL raw cache) + Google Sheets dashboard |
| **07 · Human Handoff** | Mobile approvals, Morning Page (07:00), alerts | Telegram Bot via Cloudflare Worker (`Approve / Skip` + MP4 preview) |

## 3. Language Policy
- **Engine (`core/`), code, schemas, prompts, and repo docs:** English only.
- **Channel content:** Controlled strictly by `language` and `voice` settings inside `brands/<slug>/`. UTF-8 fonts supporting both Cyrillic and Latin are mandatory in all render templates.

## 4. What Interrupts The Loop (8 Mandatory Guardrails)
The autonomous loop MUST pause and send an immediate alert to Telegram whenever any of these 8 conditions occur:
1. **Risky / unverified factual claim** flagged by editorial QA.
2. **Quota / free-tier threshold reached** (e.g., 80% of Google Cloud TTS free tier, GitHub Actions minutes, or Gemini API limits).
3. **Unlicensed audio / visual asset** detected or missing provenance metadata.
4. **Viral spike** on a published post (manual engagement / follow-up opportunity).
5. **High-risk or escalated comment / DM** requiring owner judgment.
6. **Platform policy / copyright strike / API auth failure** (OAuth revoked or 401/403).
7. **Render or QA validation failure** (audio clipping, subtitle overflow, missing frames, broken MP4).
8. **Any publish action without explicit owner approval** (`Approve` tap in Telegram is mandatory unless explicitly toggled to auto for a specific format).

## 5. Engineering Discipline
- **No Premature Complexity:** Prove 1 end-to-end vertical slice before adding more platforms or agents.
- **No Bloated Logs:** Keep `STATE.md` under 50 lines (overwrite on each milestone; never turn it into an append-only diary).
- **Evidence First:** Choose render engines, TTS voices, and publishing tools by running real benchmarks, not assumptions.
- **Zero Surprise Billing:** Every Google Cloud / API integration must enforce hard local quota caps below free-tier limits.
