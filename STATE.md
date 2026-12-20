# MediaLoop OS — Current State

**Version:** `v4.9.10` (2026-12-20)
**Active Focus:** Signals/Pitch fast JSON timeouts (eliminating 429 Search & 5–6s aborts), Council `breakout_opportunities` surfaced in Telegram & Drive, Council anti-hallucination & `T1–T5` guardrail.

## Changes in `v4.9.10`
- **`worker/src/signals.js` & `worker/src/pitch.js`:** Dropped Search-grounded `gemini-3.8-flash+s` (was hitting HTTP 429), set realistic timeouts within Worker 30s limit (`gemini-flash-latest` 11s → `gemini-3.5-flash-lite` 11s → `gemini-3.8-flash` 6s), removed duplicate Council directives block in `signals.js`.
- **`worker/src/analytics.js`:** Softened `DEEP AI STRATEGIST DIRECTIVES (FOLLOW STRICTLY THIS WEEK)` to `AI COUNCIL EDITORIAL GUIDANCE` so Council brainstorms never override hard `T1–T5` format/duration rules.
- **`core/strategist.py`:** Surfaces `🚀 Идеи из малых прорывов` (`breakout_opportunities`) in both Telegram Council summary and Drive `council_debate_*.md` report; added explicit rule forbidding fabricated code bugs and `T1–T5` duration overrides.
