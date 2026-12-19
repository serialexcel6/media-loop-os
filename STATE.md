# MediaLoop OS — Project State

- **Active Stage:** Stage 2.5 (Verified & Audited Production Engine — ready for Stage 3 Signals)
- **Repository:** `serialexcel6/media-loop-os` (Public Serverless, $0)
- **Last Verified Live:** 2026-12-19
- **Production Ladder (T1–T5):**
  - **T1:** 9s static vertical editorial card (1080×1920) + 38% Drive music (no voiceover).
  - **T2:** 5–7 slide Carousel (1080×1350); native TG album + Drive folder/SEO kit; skips YouTube.
  - **T3:** Basic 25–35s auto-video (up to 4 FLUX scenes + 76px subtitles + 8% music).
  - **T4 (Auto-Cinema):** 45–60s 4-Act Cinema screenplay, 8–9 unique topic-native FLUX scenes, adaptive voice, beat-synced edit.
  - **T5 (Google Flow Cinema Studio):** 45–58s 4-Act Micro-Film (`Veo 3.1` + `Nano Banana`), multi-message TG Shot List, `flow-inbox/<job_id>/` assembly.
- **Core Capabilities Live:**
  - **Adaptive Voice Engine (`core/tts.py`):** 6 studio voices (`Algenib`, `Orus`, `Enceladus`, `Kore`, `Gacrux`, `Despina`), 200ms lead / 300ms tail silence pads, strict 0dBFS static filter, `/fix_voice`.
  - **Fresh Per-Video Visuals & Tone:** Zero hardcoded noir/mood locks; every script invents its own visual world and emotional pacing from scratch.
  - **Vault, Trash, Scheduler & Repair Kit:** `/vault`, `/trash`, `/schedule` (15-minute Cloudflare Worker cron), `/yt_mode` (`unlisted` / `public` toggle), `±2%` music volume, `🛠 Пересобрать монтаж`, 48MB Telegram auto-compression.
