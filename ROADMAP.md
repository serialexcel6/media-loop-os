# MediaLoop OS — Roadmap

- [x] **Stage 0:** FFmpeg 1080x1920 Cyrillic/Latin benchmark + Gemini TTS verification
- [x] **Stage 1:** Brand-agnostic Knowledge Layer (`brands/_template/`), Cloudflare Worker + D1 + Telegram Webhook + `07:00` Morning Page
- [x] **Stage 2:** Google Drive sync, YouTube Shorts + Telegram + TikTok Publish Kit, Pitch Gate, T1–T5 ladder, Adaptive 6-Voice Engine, Vault (`/vault`), Trash (`/trash`), Scheduler (`/schedule`), Repair Kit, `/yt_mode`, `Limits`
- [x] **Stage 3 & 3.1:** Autonomous Daily Signals (`/signals`) + Private Brand Cartridges (`PROJECTS/<slug>/01-BRAND/` Google Docs + custom fonts -> Cloudflare D1 via `/sync_brands`) + Project-Centric Drive (`_SYSTEM/` + `PROJECTS/`)
- [x] **Stage 4.0:** Closed Analytics Loop (`core/analytics.py` + `worker/src/analytics.js`, YouTube Data API v3 -> D1 + `06-ANALYTICS/` self-learning archive, `/analytics`, `/log_tt`, conveyor slot engine, 1-click Drive Auto-Updater)
- [x] **Stage 4.1:** Competitor Intelligence & Outlier Score Engine (`core/competitors.py` + `worker/src/competitors.js`, `/competitors`, `/add_comp`, auto-discovery, Gemini hook deconstruction -> D1 + `06-ANALYTICS/`), `/update_os` 1-click Telegram updater, `i18n` (`en`/`uk`/`ru` via `/lang`), 100% brand-agnostic defaults
- [ ] **Stage 4.2:** Official TikTok Display API v2 analytics sync (`video.list` + `user.info.stats`)
- [ ] **Stage 5:** Multi-channel scaling (`Channel 02+`), Deep Vertical (90–150s) & Flagship YouTube 16:9 (6–8 min) chapter builder

## Stage 4.3 — Smart 14-Day Content Queue (Planned)
- **Brand-Aware Format Grid:** Reads each project's weekly/bi-weekly format cadence from `Brand Passport` (e.g., voiced video slots vs carousel `T2` slots vs long-form slots) and places approved assets into the next matching format slot automatically.
- **Topic & Pillar Balancing:** Checks adjacent scheduled days in D1 to prevent back-to-back overlapping rubrics or themes.
- **Per-Brand Timezone & Analytics Prime Time:** Uses each brand's configured timezone and peak window, progressively tuned by `06-ANALYTICS/` retention/view performance.
- **14-Day Calendar View (`📅 Queue`):** Compact 2-week schedule overview showing filled slots and open gaps at a glance.
