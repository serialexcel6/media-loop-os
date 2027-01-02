import { ensureCalendarTables } from "./tables.js";
import { slotReceipt } from "./base.js";
import { actionValues, sameSlot, slotButtonId, validReceipt } from "./buttons.js";
import { resolveLateDelivery } from "./delivery.js";

// GitHub concurrency serializes runs but a queued replay must not send again.
// Move a fast runner out of publishing so the later dispatch ACK cannot erase its claim.
export async function claimCalendarRun(env, { slot_id, job_id, platform, brand, expected_meta, expected_script } = {}) {
  const keys = {youtube:"youtube_video_id",instagram:"instagram_media_id",
    tiktok:"tiktok_publish_id",telegram:"telegram_message_id"};
  if (!slot_id || !job_id || !brand || !Object.hasOwn(keys,platform)) return {ok:false};
  const row = await env.DB.prepare(`
    SELECT c.*, j.video_meta_json AS metadata, j.script_json AS script FROM calendar_slots c
    JOIN jobs j ON j.job_id=c.job_id AND j.brand_slug=c.brand_slug
    WHERE c.slot_id=? AND c.job_id=? AND c.platform=? AND c.brand_slug=?
      AND j.status NOT IN ('deleted','archived','rejected')
      AND c.status IN ('publishing','dispatched') AND c.external_id='' AND c.external_url=''
  `).bind(slot_id,job_id,platform,brand).first();
  if (!row) return {ok:false};
  let old, meta;
  try {
    old = JSON.parse(row.publish_receipt_json || "{}");
    meta = JSON.parse(row.metadata || "{}");
    const script = JSON.parse(row.script || "{}");
    if (![old, meta, script].every(value => value && typeof value === "object" && !Array.isArray(value))) {
      return { ok: false };
    }
  } catch {
    return { ok: false };
  }
  if (old.runner_claimed_at || (row.status === "dispatched" &&
      (old.stage !== "dispatched" || old.confirmed_status))) return {ok:false};
  const existing = meta[keys[platform]] || (platform === "tiktok" && meta.tiktok_photo_inbox_confirmed);
  const blocked = existing || meta.broken_link || meta.media_missing ||
    row.metadata !== expected_meta || row.script !== expected_script;
  const now = new Date().toISOString();
  const receipt = blocked ? {mode:existing ? "possible_duplicate" : "retry_changed",confirmed_status:"manual_required"} : {
    ...(row.status === "dispatched" ? old : {platform,stage:"dispatched",dispatched_at:now}),
    runner_claimed_at:now
  };
  const result = await env.DB.prepare(`
    UPDATE calendar_slots SET status='dispatched', reminder_sent=?, publish_receipt_json=?,updated_at=datetime('now')
    WHERE slot_id=? AND ${sameSlot} AND external_url=''
      AND EXISTS (SELECT 1 FROM jobs WHERE job_id=? AND brand_slug=? AND video_meta_json IS ? AND script_json IS ?
        AND status NOT IN ('deleted','archived','rejected'))
  `).bind(blocked ? 0 : 1,JSON.stringify(receipt),slot_id,...actionValues(row),job_id,brand,row.metadata,row.script).run();
  if (blocked || result.meta?.changes !== 1) return {ok:false};
  return {ok:true,format:row.format,body:row.body_text,extra:row.extra_text};
}

export async function finalizeCalendarSlotResult(env, { slotId = "", jobId = "", platform = "", status = "", externalId = "", externalUrl = "", receipt = null, error = "" } = {}) {
  await ensureCalendarTables(env);
  let targetSlot = null;
  if (slotId) {
    targetSlot = await env.DB.prepare(`SELECT * FROM calendar_slots WHERE slot_id = ?`).bind(String(slotId)).first();
  } else if (jobId && platform) {
    targetSlot = await env.DB.prepare(
      `SELECT * FROM calendar_slots WHERE job_id = ? AND platform = ? AND status IN ('dispatched', 'publishing')
         AND (SELECT COUNT(*) FROM calendar_slots WHERE job_id = ?1 AND platform = ?2
              AND status IN ('dispatched', 'publishing')) = 1`
    ).bind(String(jobId), String(platform).toLowerCase()).first();
  }
  if (!targetSlot) {
    return { ok: false, error: "slot_not_found" };
  }
  if ((jobId && targetSlot.job_id !== String(jobId)) ||
      (platform && targetSlot.platform !== String(platform).toLowerCase())) {
    return { ok: false, error: "slot_mismatch" };
  }
  const cleanStatus = String(status || "").trim().toLowerCase();
  if (!["published", "ready", "manual_required", "failed"].includes(cleanStatus)) {
    return { ok: false, error: "invalid_status" };
  }
  // A delivery acknowledgment can arrive after an Inbox confirmation.
  // Only a public result may advance a confirmed draft, never a retry or failure.
  if (!validReceipt(targetSlot)) return { ok: false, error: "invalid_stored_receipt" };
  const previous = slotReceipt(targetSlot);
  // A delayed reset must never recreate an automatic send after an uncertain upload.
  if (targetSlot.status === "dispatched" && previous.mode === "unconfirmed" && cleanStatus === "ready") {
    return { ok: true, ignored: true, status: "dispatched", slot_id: targetSlot.slot_id };
  }
  if (targetSlot.platform === "tiktok" && targetSlot.status === "dispatched" &&
      ["inbox", "photo_inbox"].includes(previous.mode) && previous.confirmed_status === "manual_required" &&
      cleanStatus !== "published") {
    return { ok: true, ignored: true, status: "dispatched", slot_id: targetSlot.slot_id,
      external_id: targetSlot.external_id, button_id: await slotButtonId(targetSlot) };
  }
  const dbStatus = cleanStatus === "published"
    ? "published"
    : (cleanStatus === "failed" || cleanStatus === "manual_required" ? "dispatched" : "ready");
  const receiptObj = {
    ...(receipt && typeof receipt === "object" ? receipt : {}),
    confirmed_status: cleanStatus,
    external_id: String(externalId || ""),
    external_url: String(externalUrl || ""),
    error: String(error || ""),
    recorded_at: new Date().toISOString(),
  };
  const write = await env.DB.prepare(
    `UPDATE calendar_slots
     SET status = ?, reminder_sent = ?, external_id = ?, external_url = ?, publish_receipt_json = ?, updated_at = datetime('now')
     WHERE slot_id = ? AND job_id IS ? AND platform = ? AND status IN ('publishing', 'dispatched')
       AND brand_slug=? AND (publish_receipt_json IS ? OR ?='published')`
  ).bind(
    dbStatus,
    dbStatus === "published" || dbStatus === "dispatched" ? 1 : 0,
    String(externalId || targetSlot.external_id || ""),
    String(externalUrl || targetSlot.external_url || ""),
    JSON.stringify(receiptObj),
    targetSlot.slot_id, targetSlot.job_id ?? null, targetSlot.platform,
    targetSlot.brand_slug, targetSlot.publish_receipt_json, cleanStatus
  ).run();
  if (!write.meta?.changes) {
    const current = await env.DB.prepare(
      `SELECT status, external_id, job_id, platform FROM calendar_slots WHERE slot_id = ?`
    ).bind(targetSlot.slot_id).first();
    if (current?.status !== "published" || current.job_id !== targetSlot.job_id || current.platform !== targetSlot.platform) {
      return { ok: false, error: "inactive_slot" };
    }
    if (cleanStatus === "published" && externalId && current.external_id && current.external_id !== String(externalId)) {
      return { ok: false, error: "receipt_conflict" };
    }
    return { ok: true, slot_id: targetSlot.slot_id, status: current.status, external_id: current.external_id, ignored: true };
  }
  if (previous.review_at || cleanStatus === "published") {
    await resolveLateDelivery(env, targetSlot.brand_slug, targetSlot.slot_id);
  }
  if (dbStatus === "published" && targetSlot.job_id) {
    await maybeArchiveJobIfComplete(env, targetSlot.job_id).catch(() => {});
  }
  const button_id = dbStatus === "dispatched" ? await slotButtonId({...targetSlot,
    status:dbStatus,external_id:String(externalId || targetSlot.external_id || ""),
    publish_receipt_json:JSON.stringify(receiptObj)}) : undefined;
  return { ok: true, slot_id: targetSlot.slot_id, status: dbStatus, external_id: String(externalId || ""), button_id };
}

export async function maybeArchiveJobIfComplete(env, jobId) {
  const jid = String(jobId || "").trim();
  if (!jid) return false;
  try {
    const counts = await env.DB.prepare(
      `SELECT
         SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) AS pub_cnt,
         SUM(CASE WHEN status IN ('ready', 'draft', 'publishing', 'dispatched') THEN 1 ELSE 0 END) AS pend_cnt
       FROM calendar_slots WHERE job_id = ?`
    ).bind(jid).first();
    const pubCnt = Number(counts?.pub_cnt || 0);
    const pendCnt = Number(counts?.pend_cnt || 0);
    if (pubCnt > 0 && pendCnt === 0) {
      const upd = await env.DB.prepare(
        `UPDATE jobs SET status = 'published', updated_at = datetime('now')
         WHERE job_id = ? AND status IN ('vaulted', 'scheduled')`
      ).bind(jid).run();
      return Boolean(upd?.meta?.changes > 0);
    }
  } catch {}
  return false;
}

// Stage 2 transport receipts are distinct from a public post ID.
// Owner confirmations use the revision-bound calendar action instead.
export async function receiveResult(env, request, pathSlot = "") {
  const body = await request.json().catch(() => null);
  const reject = error => Response.json({ ok: false, error }, { status: 400 });
  if (!body || typeof body !== "object" || Array.isArray(body)) return reject("invalid_result");
  const slotId = pathSlot || String(body.slot_id || "");
  const jobId = String(body.job_id || "");
  const platform = String(body.platform || "").trim().toLowerCase();
  const status = String(body.status || "").trim().toLowerCase();
  const receipt = body.receipt ?? {};
  if (typeof body.job_id !== "string" || !jobId.trim() || !platform || (pathSlot && body.slot_id && pathSlot !== body.slot_id))
    return reject("missing_or_mismatched_target");
  if (typeof receipt !== "object" || Array.isArray(receipt) ||
      (receipt.status && receipt.status !== status)) return reject("invalid_receipt");
  const externalId = String(body.external_id ?? "").trim();
  if (status === "published" && platform !== "threads") {
    if (!["string","number"].includes(typeof body.external_id) ||
        !externalId || /^(0|null|undefined|none|false)$/i.test(externalId) ||
        (receipt.external_id != null && String(receipt.external_id).trim() !== externalId))
      return reject("invalid_post_id");
    if (platform === "tiktok" && (!/^\d+$/.test(externalId) ||
        ["inbox","photo_inbox","processing","unconfirmed"].includes(receipt.mode)))
      return reject("draft_not_public");
  }
  const result = await finalizeCalendarSlotResult(env, {
    slotId, jobId, platform, status, externalId, receipt,
    externalUrl: String(body.external_url || ""), error: String(body.error || ""),
  });
  return Response.json(result, { status: result.ok ? 200 : 404 });
}
