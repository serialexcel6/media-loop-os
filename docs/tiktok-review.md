# TikTok Studio reviews and photo drafts

## Private review from a phone

The owner opens Analytics → TikTok → Add insights or /ttstats. Select a post, or use /ttstats followed by its numeric TikTok ID. The list uses the active brand's synced posts. It prioritizes recent spikes without a recent snapshot or open review. A check means a snapshot exists. The ordinary spike notification links to the command.

Reply to the selected message with one uncropped Ukrainian light-mode iPhone **overview** (PNG/JPEG, up to 12 MB, reference size 1290 × 2796). Use Reply in Telegram, without an album. If compression changes the layout, send the original as a file. Check the post, date and all numbers before pressing Save. A screenshot alone cannot establish identity. Requests expire after 30 minutes. Cancel a stalled request before retrying.

The runner reads one Telegram image in memory and posts numbers to the authenticated Worker. A public Actions run receives only an opaque request ID as input. The runner uses existing repository secrets for the Worker and Telegram. No screenshots, file references, URLs or snapshots should appear in logs or artifacts. Telegram retains the original chat message. The temporary D1 file reference is cleared on claim. Expired requests are cleaned on use and during the daily sync.

Video measurements include average seconds and completion. Carousels use average photos and total count. Both include displayed views, likes, comments, shares, saves and follows. Historical Studio data uses the update day shown on the screen. Rounded counters stay textual. Identical or conflicting measurements for a day cannot replace existing history. API numbers, recommendations and training remain independent. The separate offline tool can estimate a retention curve from a second screenshot. It has no write access to production.

## Rollout and recovery

1. Merge the review workflow and apply the additive schema with the Worker deployment. Use the same release for the Python jobs. Confirm that the new workflow is available on main and that the existing dispatch token can launch it.
2. Keep the photo option off during the first review. Test one video and one carousel in the owner's private chat. Confirm that a repeated action cannot create another snapshot. A new format 3 backup contains history but excludes transient requests. Format 2 and unversioned exports remain readable.
3. Before photo activation check the exact verified HTTPS origin, video.upload grant and the dedicated KV namespace named media-loop-os-tt-photos. The deployment choice defaults to off. Never use analytics screenshots as slides. Verify a synthetic image on that origin before an owner-approved draft.
4. On an eligible scheduled carousel, the runner claims the ordered 9:16 list once. Each JPEG gets an opaque address with a two-hour expiry. The runner downloads every copy and checks its digest before sealing the request. The staging window is fifteen minutes from dispatch. TikTok receives a MEDIA_UPLOAD draft only. If delivery is uncertain, inspect Inbox before any further attempt.
5. For rollback disable the review workflow and deploy with the photo choice off. Reconcile in-flight deliveries and keep both additive tables. If rolling back the Worker to the previous release, restore the matching Python backup collector too.

## Instagram assessment

The current Drive video bridge revokes its temporary permission after ingestion. Some 4:5 image links are made readable at render time and cleaned up later when jobs are archived or deleted. A separate short-lived image route could reduce exposure. Stage it at publish time and test feed, Stories and retry timing before changing permissions. Existing Instagram delivery and video handling stay unchanged.

References: [TikTok photo upload](https://developers.tiktok.com/doc/content-posting-api-reference-photo-post/), [media transfer](https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide/), [KV consistency](https://developers.cloudflare.com/kv/concepts/how-kv-works/).
