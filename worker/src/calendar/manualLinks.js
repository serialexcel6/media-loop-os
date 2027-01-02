import { actionValues, sameSlot } from "./buttons.js";

const sources = {
  instagram: ["ig_graph"],
  telegram: ["tg_public"],
  tiktok: ["api", "hybrid", "api+deep"],
  youtube: ["api", "hybrid", "api+deep"]
};

function normalize(text) {
  return text.normalize("NFKC").toLowerCase()
    .replace(/#[\p{L}\p{N}_]+/gu, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function matches(row) {
  const title = normalize(row.post_title);
  const body = normalize(row.body_text);
  if (row.platform === "youtube") {
    return title.length >= 22 && (title === body || title === normalize(row.title));
  }
  if (title.length < 36) return false;
  // Collectors can truncate the caption. Never accept a short generic lead.
  return title === body || (title.length >= 65 && body.startsWith(title));
}

function publicId(row) {
  if (!sources[row.platform].includes(row.origin)) return;
  const id = row.video_id;
  if (row.platform === "youtube") return /^[\w-]{11}$/.test(id) && id;
  if (row.platform === "instagram") return /^ig_(\d+)$/.exec(id)?.[1];
  if (row.platform === "tiktok") return /^\d+$/.test(id) && id;
  const parts = /^tg_(\w+)_(\d+)$/.exec(id);
  return parts && parts[1] === row.username && parts[2];
}

function eligible(row) {
  let receipt;
  try {
    receipt = JSON.parse(row.publish_receipt_json);
  } catch {
    return false;
  }
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) || receipt.analytics_link) return false;
  if (!Object.keys(receipt).length) return !row.external_id;
  if (receipt.confirmed_by !== "owner") return false;
  if (["inbox", "photo_inbox"].includes(receipt.mode)) {
    return row.platform === "tiktok" && receipt.confirmed_status === "manual_required" &&
      !/^\d+$/.test(row.external_id) && (!row.external_id || receipt.external_id === row.external_id);
  }
  return !row.external_id && !receipt.external_id && !receipt.mode && !receipt.confirmed_status;
}

// Re-evaluate both directions inside the write. Count competing posts and slots
// even when their captions differ, including slots already linked elsewhere.
const candidates = `
  SELECT c.*, a.id AS record_id, a.video_id, a.title AS post_title,
    a.source AS origin, a.published_at,
    CASE WHEN json_valid(k.value) THEN json_extract(k.value,'$.username') END AS username
  FROM calendar_slots c
  JOIN analytics_videos a ON a.platform=c.platform AND a.brand_slug=c.brand_slug
  LEFT JOIN settings k ON k.key='tg_channel_'||c.brand_slug
  WHERE c.brand_slug=? AND c.platform=? AND c.status='published'
    AND (c.platform!='youtube' OR c.format IN ('shorts','long','video'))
    AND c.format NOT IN ('story','stories') AND c.external_url=''
    AND (c.external_id='' OR c.platform='tiktok')
    AND datetime(c.scheduled_utc) BETWEEN datetime('now','-14 days') AND datetime('now','+1 hour')
    AND abs(unixepoch(a.published_at)-unixepoch(c.scheduled_utc))<=3600
    AND NOT EXISTS (
      SELECT 1 FROM analytics_videos b WHERE b.brand_slug=c.brand_slug AND b.platform=c.platform
        AND b.id<>a.id AND abs(unixepoch(b.published_at)-unixepoch(c.scheduled_utc))<=3600)
    AND NOT EXISTS (
      SELECT 1 FROM calendar_slots d WHERE d.brand_slug=c.brand_slug AND d.platform=c.platform
        AND d.slot_id<>c.slot_id AND d.status='published' AND d.format NOT IN ('story','stories')
        AND abs(unixepoch(d.scheduled_utc)-unixepoch(a.published_at))<=3600)`;

async function reconcile(env, brand, platform, slotId) {
  const query = candidates + (slotId ? " AND c.slot_id=?" : "");
  const params = slotId ? [brand, platform, slotId] : [brand, platform];
  const { results } = await env.DB.prepare(query).bind(...params).all();
  const updates = [];
  for (const row of results) {
    const id = publicId(row);
    if (!id || !eligible(row) || !matches(row)) continue;
    updates.push(env.DB.prepare(`
      UPDATE calendar_slots SET external_id=?,
        publish_receipt_json=json_set(publish_receipt_json,'$.analytics_link',
          json_object('method','caption_time','video_id',?,'previous_id',external_id,'at',datetime('now')))
      WHERE slot_id=? AND ${sameSlot}
        AND EXISTS (SELECT 1 FROM (${candidates} AND c.slot_id=?) fresh
          WHERE record_id=? AND video_id=? AND post_title=? AND origin=? AND published_at=? AND username IS ?)
        AND NOT EXISTS (SELECT 1 FROM calendar_slots other
          WHERE other.brand_slug=? AND other.platform=? AND other.external_id IN (?,?))
    `).bind(id, row.video_id, row.slot_id, ...actionValues(row),
      brand, platform, row.slot_id, row.record_id, row.video_id, row.post_title,
      row.origin, row.published_at, row.username, brand, platform, id, row.video_id));
    if (updates.length === 14) break;
  }
  if (updates.length) await env.DB.batch(updates);
}

// An import or owner confirmation has already succeeded. A reconciliation
// failure can wait for the next import and must never cause a publication retry.
export async function linkManual(env, brand, platforms, slotId = null) {
  let complete = true;
  for (const platform of new Set(platforms)) {
    if (!Object.hasOwn(sources, platform)) continue;
    try {
      await reconcile(env, brand, platform, slotId);
    } catch {
      complete = false;
      console.error("Manual analytics link deferred", platform);
    }
  }
  return complete;
}

// Catch up from stored analytics after rollout, then once per collection day.
// Concurrent workers can safely compete because the writes revalidate the slot.
export async function reconcileRecent(env, brand) {
  const key = "manual_link_day_" + brand;
  const day = new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10);
  const previous = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first();
  if (previous?.value >= day) return;
  if (await linkManual(env, brand, Object.keys(sources))) {
    await env.DB.prepare(`INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
      WHERE settings.value < excluded.value`).bind(key, day).run();
  }
}
