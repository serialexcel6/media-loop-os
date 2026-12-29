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
