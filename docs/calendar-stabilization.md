# Calendar stabilization proposal

## Candidate behavior

Weekly timing and the Telegram preview use the same historical comparison. Only the weekly job stores an aggregate summary in settings. Neither path changes the template or slots. Old apply buttons open the preview. Other calendar actions, including manual template edits and repacking, are outside this guard.

Use the last 90 days of confirmed posts older than one day. Match exactly one published slot by brand, platform and external ID. Exclude supplemental YouTube announcements. Separate formats and split Threads text at 16:00 Kyiv. Show the two highest median hours only when both have five or more observations. The threshold is a display rule. Cumulative views cannot establish a causal timing benefit.

## Proposed calendar model

- A library item owns the master and its derivatives. A publication references a specific variant, destination, delivery mode and target time.
- An available window carries no publication obligation. An explicit assignment creates one. Show empty windows separately from failed deliveries.
- Identify an occurrence by brand, local date and stable template ID. Keep a supplemental announcement independent of the editorial post.
- Cancel or move only the selected occurrence. Preserve its siblings, the shared source and all external receipts. Require an explicit separate action to cancel all outstanding releases.
- Separate automatic, assisted and manual deliveries in the daily view. Show manual tasks with their deadlines. Report uncertain sends for verification before allowing another attempt.
- Render the full day and group the next 48 hours by required action. Opening a view must not initiate a schedule rebuild.

## Before enabling automatic timing

Collect timestamped observations close to 24 hours after confirmed publication. Keep actual publication time separate from scheduled and ingestion times. Mark missing observations explicitly. Compare comparable formats and weekdays with enough data, then trial one window at a time. Never move assigned, cancelled, locked or near-term occurrences. Record the original time and the reason for each proposed change. Require a reversible preview and a separate activation decision.

## Release checks

Compare before and after snapshots of assigned IDs, scheduled times, template settings and receipts. Check a legacy apply callback, a normal preview and a weekly run. Verify both Telegram occurrences and both Threads occurrences in the next briefing. If assignments change unexpectedly, stop rollout, restore the previous Worker and reconcile receipts before retrying. Rolling back code alone cannot restore data.

## 6.7.5 release candidate

The release covers calendar and delivery reliability. Production rendering, asset permissions, Drive cleanup eligibility and scheduling, and Instagram media hosting retain their existing behavior. The separate screenshot importer and Python strategy experiments are excluded.

### Offline checks

- Run `node --test worker/tests/v59_guards.test.mjs` and `python -m unittest core.test_v59_guards`. The calendar suite uses SQLite, a simulated clock and stubbed service responses.
- Inspect a private backup with `python -m core.d1_backup /path/to/export.json`. This rebuilds application tables in memory. Verify row counts, unmatched slots and schema compatibility. An export does not include credentials, media or a guaranteed point-in-time snapshot.
- The backup client needs the new Worker's table counts. Between switching the publishing branch and deploying the Worker, keep backup and publishing runs out of the transition window. A missing count stops the export before Drive cleanup.

### Controlled rollout

1. Check the currently active version and the seven-day calendar. Record pending deliveries, platform IDs, manual reminders and assigned times privately. Confirm a recovery point. Wait for active publishing runs to finish.
2. After release approval, promote the reviewed tree and deploy the matching Worker. The existing deploy workflow applies the schema and registers the Telegram webhook. Check the health version and all scheduled triggers. Do not run a repack to validate the upgrade.
3. Compare the same assignments and receipts. Visit Today and the weekly view twice. Verify that manual tasks remain actionable and automatic text windows are distinguished from unfilled manual slots. Confirm a single Telegram message with a YouTube preview on the next eligible long-form release. Check inline playback on the target device.
4. Check that the next morning Threads text reflects the previous evening feed item. For the evening text, an in-flight feed item can delay generation until five minutes before the slot. If unconfirmed, expect a standalone text. Existing prepared texts are preserved.
5. Keep TikTok photo drafts off until the Worker URL is verified for the app, the deploy token can list KV namespaces, and the runner can convert PNG to JPEG. The deployment input `tiktok_photo_inbox` defaults to false on each run. Selecting it binds the dedicated namespace by name. It affects all eligible Inbox carousels on that deployment. Check the queue first. Use one approved carousel and verify slide order, caption, cover, Inbox delivery and manual confirmation. Temporary JPEG links can be read by anyone who has them for up to two hours. Keep links out of tickets and logs.
6. On an uncertain result, inspect the destination and pending receipts before retrying. On regression, restore the prior Worker and matching publishing code, then reconcile any intervening deliveries. Do not replay completed slots or restore the database over newer receipts.
