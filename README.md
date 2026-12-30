# MediaLoop OS (`media-loop-os`)

A brand-agnostic, cloneable autonomous AI media operating system built for solo founders managing from an iPhone with **$0 mandatory extra infrastructure cost**.

Modeled on a closed-loop architecture:
**Signals → Brain (Gemini) → Knowledge Layer (`01-BRAND/` in Drive → D1) → Render Server (GitHub Actions) → Human Handoff (Telegram) → Distribution (Calendar 2.3) → Analytics Loop**.

## Repository Map
- `PROJECT.md` — Canonical architecture, stack decisions, and the 8 Loop Interruption rules.
- `STATE.md` — Compact, overwritable checkpoint showing current production version and recent releases.
- `ROADMAP.md` — Stage-by-stage checklist from Stage 0 through Stage 5.
- `core/` — Topic-agnostic Python 3.12 engine (rendering, TTS, subtitles, QA, analytics, publishing, backups).
- `worker/` — Cloudflare Worker (`media-loop-os-hub`), D1 schema (`schema.sql`), Telegram hub, Calendar 2.3, and behavioral tests.
- `brands/_template/` — Reference 8-file Knowledge Layer template for onboarding a new brand.

## Launching a New Channel
1. Create `MediaLoop-OS/PROJECTS/<your-brand-slug>/01-BRAND/` in your private Google Drive with `Brand Passport` and `Design Guide` Google Docs (use `brands/_template/` as a structural guide).
2. Add optional custom fonts (`01-BRAND/fonts/`), cast references (`01-BRAND/cast/`), and instrumental music (`04-MUSIC/`).
3. Run `/sync_brands` in the Telegram bot to load the brand profile into Cloudflare D1, then configure platform OAuth/modes in `⚙️ Система`.

## Mobile analytics

See [TikTok Studio review and photo delivery](docs/tiktok-review.md) for the proposed release, prerequisites, scope and rollback. Check the live Worker version before using new commands.
