import { remoteChecks } from "./remoteChecks.js";
import { getTelegramChannelConfig } from "../analytics.js";
import { tgApi } from "../telegram.js";
import { t } from "../i18n.js";
import { igSlidesEligible, photoEligible } from "../tiktok_photos.js";
import {
  PLATFORMS, formatKyivLabel, isStaticTier, isCarouselTier, resolveAssetForSlot,
  hasExternalReceiptForPlat, deliveryLabel, slotReceipt,
} from "./base.js";
import { sameSlot, actionValues, templateRevision } from "./buttons.js";

function publicImage(value) {
  if (typeof value !== "string" || !/^https:\/\/[^\s]+$/i.test(value)) return false;
  try {
    const url = new URL(value);
    return Boolean(url.hostname && !url.username && !url.password);
  } catch {
    return false;
  }
}

export function completePublicSlides(meta) {
  const urls = meta.public_urls_4x5;
  return Array.isArray(urls) && urls.length >= 2 && urls.length <= 10 &&
    urls.every(publicImage) && new Set(urls.map(url => url.split("#")[0])).size === urls.length &&
    (meta.slide_count == null || meta.slide_count === urls.length) &&
    (!meta.carousel_file_ids?.length || meta.carousel_file_ids.length === urls.length);
}

// Both calendar entry points must agree on the explicit media format.
export function threadsPayload(slot, meta) {
  const payload = { text: slot.body_text };
  if (slot.format === "carousel") {
    if (!completePublicSlides(meta)) return null;
    payload.imageUrls = meta.public_urls_4x5;
  } else if (slot.format === "image") {
    if (!publicImage(meta.public_url_4x5)) return null;
    payload.imageUrl = meta.public_url_4x5;
  } else if (slot.format !== "text") return null;
  return payload;
}

function record(raw) {
  if (raw == null || raw === "") return {};
  try {
    const data = JSON.parse(raw);
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

export async function readModes(env) {
  const rows = await env.DB.prepare(`SELECT key,value FROM settings WHERE key IN
    ('tg_publish_mode','threads_publish_mode','ig_publish_mode','tiktok_publish_mode','youtube_privacy')`).all();
  const modes = Object.fromEntries(rows.results.map(row => [row.key, String(row.value || "").trim().toLowerCase()]));
  return {
    tgAuto: modes.tg_publish_mode === "auto",
    thAuto: modes.threads_publish_mode === "auto",
    igAuto: modes.ig_publish_mode === "auto",
    ttAuto: ["inbox","inbox_draft"].includes(modes.tiktok_publish_mode),
    ytAuto: ["unlisted","private","public"].includes(modes.youtube_privacy),
    ttMode: modes.tiktok_publish_mode || "manual",
    ytPriv: modes.youtube_privacy || "manual",
  };
}

export async function inspectSlot(env, row, now, modes) {
  const { platform, format, status } = row;
  const age = now - Date.parse(row.scheduled_utc);
  if (status === "publishing") return age >= 1800000 ? "cal_st_check" : "";
  if (status === "dispatched") return deliveryLabel(slotReceipt(row));
  if (row.external_id || row.external_url) return "cal_st_match";
  if (age > 0) return "cal_overdue";
  if (row.job_id && (!row.job_state || ["archived","deleted","rejected"].includes(row.job_state))) return "cal_missing_job";
  if (status !== "ready") return "";
  const meta = record(row.metadata);
  if (!meta || !record(row.script_json)) return "cal_invalid_job";
  const photos = platform === "tiktok" && ["photo","carousel"].includes(format);
  if (photos && meta.tiktok_photo_inbox_confirmed) return "";
  if (hasExternalReceiptForPlat(meta, platform)) return "cal_st_match";
  if (meta.media_missing || meta.broken_link) return "cal_missing";
  if (platform === "telegram" && modes.tgAuto && !await getTelegramChannelConfig(env, row.brand_slug))
    return "cal_fail_tg_nolink";
  if (platform === "threads" && modes.thAuto && !threadsPayload(row, meta))
    return format === "carousel" ? "cal_bad_slides" : "cal_image_url";
  if (platform === "instagram" && format === "carousel") {
    if (completePublicSlides(meta)) return "";
    if (!igSlidesEligible(env, meta)) return "cal_bad_slides";
    return env.GH_DISPATCH_TOKEN ? "" : "cal_no_runner";
  }
  if (photos && modes.ttAuto && photoEligible(env, meta, format))
    return env.GH_DISPATCH_TOKEN ? "" : "cal_no_runner";
  if (((platform === "threads" && modes.thAuto) || (platform === "telegram" && modes.tgAuto && format !== "video")) &&
      !row.body_text?.trim()) return "cal_slot_txt_missing";
  const tier = meta.tier || row.target_tier;
  const runner = (platform === "youtube" && modes.ytAuto && ["shorts","long"].includes(format)) ||
    (platform === "tiktok" && modes.ttAuto && format === "video") ||
    (platform === "instagram" && modes.igAuto && format === "reels" && !isStaticTier(tier)) ||
    (platform === "telegram" && modes.tgAuto && format === "video");
  if (runner && !row.job_id) return "cal_fail_no_vid";
  if (runner && !env.GH_DISPATCH_TOKEN) return "cal_no_runner";
  if (platform === "instagram" && modes.igAuto && format === "post" && !isStaticTier(tier) &&
      !publicImage(meta.public_url_4x5)) return "cal_fail_ig_post_url";
  if (["video","shorts","long","photo","image","carousel","reels"].includes(format)) {
    const asset = resolveAssetForSlot({ ...meta, tier }, platform, format);
    if (platform === "threads" && threadsPayload(row, meta)) return "";
    if (asset.legacyVideo) return "cal_legacy";
    if (!asset.url && !(row.drive_url && !isStaticTier(tier) && !isCarouselTier(tier)))
      return photos && format === "carousel" ? "cal_bad_slides" : "cal_missing";
  }
  return "";
}

// Only the notice is claimed. Never reserve the slot or change its reminder.
async function claimNotice(env, row, reason) {
  if (!row.slot_id) return null;
  const key = "preflight:" + JSON.stringify([row.brand_slug, row.slot_id]);
  const value = await templateRevision(row.brand_slug, [row.scheduled_utc, row.job_id, reason]);
  const result = await env.DB.prepare(`INSERT INTO settings(key,value)
    SELECT ?,? FROM calendar_slots c WHERE slot_id=? AND reminder_sent=0 AND ${sameSlot}
      AND external_url IS ? AND COALESCE((SELECT NULLIF(trim(value),'') FROM settings WHERE key='active_brand'),'default')=c.brand_slug
      AND (SELECT video_meta_json FROM jobs WHERE job_id=c.job_id AND brand_slug=c.brand_slug) IS ?
      AND (SELECT script_json FROM jobs WHERE job_id=c.job_id AND brand_slug=c.brand_slug) IS ?
      AND (SELECT status FROM jobs WHERE job_id=c.job_id AND brand_slug=c.brand_slug) IS ?
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')
      WHERE settings.value<>excluded.value`).bind(key, value, row.slot_id, ...actionValues(row),
    row.external_url, row.metadata, row.script_json, row.job_state).run();
  return result.meta.changes ? { key, value } : null;
}

export async function checkUpcoming(env, brand, lang, now, modes) {
  if (!env.TELEGRAM_CHAT_ID || !env.TELEGRAM_BOT_TOKEN) return;
  const time = minutes => new Date(now + minutes * 60000).toISOString();
  const rows = await env.DB.prepare(`SELECT c.*, j.status AS job_state, j.video_meta_json AS metadata, j.script_json
    FROM calendar_slots c LEFT JOIN jobs j ON c.job_id=j.job_id AND c.brand_slug=j.brand_slug
    WHERE c.brand_slug=? AND c.reminder_sent=0 AND (c.status='ready' OR
      (c.status='empty' AND c.job_id='' AND ((?=1 AND c.platform='threads' AND c.format='text') OR
      (?=1 AND c.platform='telegram' AND c.format='post'))))
      AND c.scheduled_utc>? AND c.scheduled_utc<=? ORDER BY c.scheduled_utc LIMIT 50`)
    .bind(brand, Number(Boolean(modes.thAuto)), Number(Boolean(modes.tgAuto)), time(15), time(60)).all();
  const issues = new Map();
  const candidates = [];
  for (const row of rows.results) {
    const issue = await inspectSlot(env, row, now, modes);
    if (issue) issues.set(row.slot_id, issue);
    else candidates.push(row);
  }
  try {
    const remote = await remoteChecks(env, brand, candidates, modes, now);
    for (const [id, issue] of remote) issues.set(id, issue);
  } catch {
    console.warn("[calendar] remote checks incomplete");
  }
  const claims = [];
  const lines = [t(lang,"cal_preflight")];
  const buttons = [];
  for (const row of rows.results) {
    const reason = issues.get(row.slot_id);
    if (!reason) continue;
    const claim = await claimNotice(env, row, reason);
    if (!claim) continue;
    claims.push(claim);
    const label = (PLATFORMS[row.platform]?.short || "…") + " · " + formatKyivLabel(row.scheduled_utc);
    lines.push(label + " — " + t(lang, reason));
    const data = "cal_open:" + row.slot_id;
    if (new TextEncoder().encode(data).length <= 64) buttons.push([{ text: label, callback_data: data }]);
    if (claims.length === 6) break;
  }
  if (!claims.length) return;
  buttons.push([{ text: t(lang, "cal_check"), callback_data: "cal_check:0" }]);
  const result = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: String(env.TELEGRAM_CHAT_ID), text: lines.join("\n"), reply_markup: { inline_keyboard: buttons },
  });
  if (result.ok === false && !result.uncertain) {
    for (const claim of claims) {
      await env.DB.prepare("DELETE FROM settings WHERE key=? AND value=?").bind(claim.key, claim.value).run();
    }
  }
  await env.DB.prepare("DELETE FROM settings WHERE key GLOB 'preflight:*' AND updated_at<datetime('now','-7 days')").run();
}
