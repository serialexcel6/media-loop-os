# `core/` — Brand-Agnostic Engine

Rules for all code inside `core/`:
1. **Zero Brand Hardcoding:** Never hardcode channel names, niches, languages, prompts, or file IDs here. Use private brand profiles synced from Drive.
2. **English Only:** All source code, comments, logs, schemas, and internal prompts are written in English.
3. **Hard Quota Guards:** Every external API client must enforce local rate/quota limits before making network calls.
4. **Safe HTTP:** Always bound response body reads and close/cancel unread streams.

## Current entry points

- `pipeline.py` dispatches rendering, repair, analytics and backup jobs.
- `publish.py` handles Stage 2 platform receipts. `tiktok_photos.py` only submits drafts after all staged copies match.
- `analytics.py` and `tiktok_analytics.py` sync normal collectors. [Studio reviews](../docs/tiktok-review.md) have a separate history.
- `d1_backup.py` verifies paginated exports by restoring locally.

Run `python -m unittest core.test_v59_guards core.test_tiktok_screens` at repository root. No social account is needed for these tests.
