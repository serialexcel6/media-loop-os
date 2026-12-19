# MediaLoop OS (`media-loop-os`)

A brand-agnostic, cloneable autonomous AI media operating system built for solo founders managing from an iPhone with **$0 mandatory extra infrastructure cost**.

Modeled on a closed-loop architecture:
**Signals → Brain (Gemini) → Knowledge Layer (`brands/<slug>/`) → Render Server → Human Handoff (Telegram) → Distribution → Analytics Loop**.

## Repository Map
- `PROJECT.md` — Canonical architecture, stack decisions, and the 8 Loop Interruption rules.
- `STATE.md` — Compact, overwritable checkpoint showing exactly where we stopped and the next step.
- `ROADMAP.md` — Stage-by-stage checklist with acceptance criteria.
- `core/` — Topic-agnostic engine code (English only, zero hardcoded brand/topic logic).
- `brands/_template/` — Cloneable 8-file Knowledge Layer template. Copy this folder to launch a new channel.
- `brands/<slug>/` — Per-channel Knowledge Layer workspace (stored privately in Google Drive or locally; never committed to the public repo).

## Launching a New Channel
1. Copy `brands/_template/` to `brands/<your-channel-slug>/`.
2. Fill out the 8 Knowledge Layer files (`voice.md`, `audience.md`, `offer.md`, `rules.md`, `formats.md`, `channels.yaml`, `compliance.md`, `reporting.md`).
3. Add channel credentials to GitHub Secrets / Cloudflare Secrets Store.
