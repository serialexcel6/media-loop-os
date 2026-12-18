# `core/` — Brand-Agnostic Engine

Rules for all code inside `core/`:
1. **Zero Brand Hardcoding:** Never hardcode channel names, niches, languages, prompts, or file IDs here. Always load from `brands/<brand_slug>/`.
2. **English Only:** All source code, comments, logs, schemas, and internal prompts are written in English.
3. **Hard Quota Guards:** Every external API client must enforce local rate/quota limits before making network calls.
4. **Safe HTTP:** Always bound response body reads and close/cancel unread streams.

## Planned Submodules
- `brain/` — Gemini API client (research, scripting, QA, analytics synthesis).
- `render/` — Selected Stage 0 video assembly engine + TTS + subtitle alignment.
- `publishers/` — Platform adapters (`telegram`, `youtube`, `instagram`, `x`, `tiktok_handoff`).
- `analytics/` — Metrics fetchers, KV TTL cache, Google Sheets sync.
- `guardrails/` — 8 Loop Interruption checks + free-tier quota manager.
- `worker/` — Cloudflare Worker (Telegram webhook, Morning Page 07:00, D1/KV).
