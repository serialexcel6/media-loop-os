# TikTok Studio offline pilot

Local analysis only. This module has no webhook, cloud storage, alert sender,
training integration or access to production analytics. It requires Python 3.10+,
Pillow, NumPy and Tesseract 5 with eng data. Run on a trusted machine.
Keep screenshots, manifests, review output and SQLite files outside the repository.

Use one uncropped light-mode Ukrainian iPhone overview per post, optionally
paired with a full retention screen including the rightmost axis label.
The reference layout is 1290 × 2796. Other layouts and long videos are unverified.
The order of a pair does not matter. A like chart is not a retention chart.

Prepare a private JSON array, one request per item. Example with synthetic values

```json
[{"target":{"brand":"demo","post_id":"123","published":"2025-03-01",
"received":"2025-03-05","kind":"carousel","axis_end":4},
"screens":["overview.png","chart.png"]}]
```

Run `python -m core.tiktok_screens /private/batch.json` to preview.
Use the platform post ID as a string. For video use kind video and the last
whole second displayed on the axis (1–100). For carousel use the actual
number of photos (2–100). Publication and receipt dates use local calendar days.
The request must come from trusted records. Images alone do not prove identity.
Check both thumbnails, publication timestamp, metrics and target before approval.
Two posts of equal length can pass the same chart checks.

For each verified item copy its token to the item's top-level confirm field.
Run `python -m core.tiktok_screens /private/batch.json --history /private/pilot.sqlite`.
Tokens bind preview to inputs and are not authentication. Inspect each result.
A missing token previews only. Matching day and post allow exact duplicates
and adding a missing chart. Conflicting results require manual review.
The day comes from the overview's update label. Chart values are estimates in
percent from second zero or slide one. Keep them separate from video completion.
Rounded view counts stay textual and cannot replace exact API counters.

The Telegram overview flow is separate. Before using charts online, bind each album to an authenticated reply and a specific post,
expire stale requests, and validate more layouts and real messaging compression.
Reuse the existing spike detector and suppress requests when a recent measurement
or a pending request exists. Keep archive snapshots separate from fixed-age cohorts.
