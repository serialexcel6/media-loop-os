import { caption as nativeCopy } from "../captions.js";
import { getUiLang, t } from "../i18n.js";
import { ensureCalendarTables } from "./tables.js";

const KYIV_TZ = "Europe/Kyiv";

export const GEMINI_ATTEMPTS = [
  { model: "gemini-flash-latest", timeoutMs: 13000 },
  { model: "gemini-3.5-flash-lite", timeoutMs: 12000 },
  { model: "gemini-3.8-flash", timeoutMs: 9000 },
];

export const PLATFORMS = {
  youtube: { icon: "📺", name: "YouTube", short: "YT", formats: ["shorts", "post", "long"] },
  tiktok: { icon: "🎵", name: "TikTok", short: "TT", formats: ["video", "photo", "carousel", "stories"] },
  instagram: { icon: "📸", name: "Instagram", short: "IG", formats: ["reels", "carousel", "post", "stories"] },
  x: { icon: "𝕏", name: "X", short: "X", formats: ["text", "image", "thread", "video"] },
  telegram: { icon: "💬", name: "Telegram", short: "TG", formats: ["post", "photo", "carousel", "video"] },
  threads: { icon: "🧵", name: "Threads", short: "TH", formats: ["text", "image", "carousel"] },
};

export const FORMAT_LABELS = {
  shorts: "Shorts",
  long: "Long video",
  video: "Video",
  photo: "Photo / 8s",
  image: "Image 4:5",
  thread: "Cover + thread",
  reels: "Reels",
  carousel: "Carousel",
  stories: "Stories",
  post: "Post",
  text: "Text (T0)",
};

export const DOW_LABELS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const TEMPLATE_VERSION = 10;

export function prettyTier(tier) {
  const t = String(tier || "").trim().toLowerCase();
  if (t === "t0") return "T0";
  if (t === "t1") return "T1.1";
  if (t === "t1_1" || t === "t1_2") return "T1.2";
  if (t === "t2") return "T2.1";
  if (t === "t2_1" || t === "t2_2") return "T2.2";
  if (t === "t3") return "T3";
  if (t === "t4") return "T4";
  if (t === "t5") return "T5";
  if (t === "t5_alt") return "T5*";
  return t ? t.toUpperCase().replace("_", ".") : "T3";
}

export function isEvenIsoWeek(ymd) {
  const parts = String(ymd || "").split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return true;
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt - yearStart) / 86400000 + 1) / 7);
  return weekNo % 2 === 0;
}

export function resolveTemplateTier(tier, ymd) {
  const t = String(tier || "").trim().toLowerCase();
  if (t === "t5_alt") return isEvenIsoWeek(ymd) ? "t5" : "t4";
  return t;
}

export function isStaticTier(tier) {
  const t = String(tier || "").toLowerCase();
  return t === "t1" || t === "t1_1" || t === "t1_2";
}

export function isCarouselTier(tier) {
  const t = String(tier || "").toLowerCase();
  return t === "t2" || t === "t2_1" || t === "t2_2";
}

export function isMainFeedSlot(platform, format) {
  const p = String(platform || "").toLowerCase();
  const f = String(format || "").toLowerCase();
  if (p === "tiktok") return f === "video" || f === "carousel" || f === "photo";
  if (p === "instagram") return f === "reels" || f === "carousel" || f === "post";
  if (p === "x") return f === "text" || f === "image" || f === "thread" || f === "video";
  return false;
}

export function ensureSlotHashtags(platform, format, bodyText, script = {}) {
  return nativeCopy(platform,format,bodyText,script);
}

export const hasExternalReceiptForPlat = (metaObj, plat) => {
  if (!metaObj || typeof metaObj !== "object") return false;
  if (plat === "youtube" && metaObj.youtube_video_id) return true;
  if (plat === "tiktok" && (metaObj.tiktok_publish_id || metaObj.tiktok_photo_inbox_confirmed)) return true;
  if (plat === "instagram" && metaObj.instagram_media_id) return true;
  if (plat === "threads" && metaObj.threads_post_id) return true;
  if (plat === "telegram" && metaObj.telegram_message_id) return true;
  return false;
};

// Old exports only have a generic link. Once variants exist, never substitute
// the other aspect ratio or a parent folder for the requested render.
function variantUrl(meta, vertical, carousel) {
  const key = vertical ? "9x16" : "4x5";
  const direct = String(meta["drive_url_"+key] || "").trim();
  if (direct) return direct;
  const id = carousel ? (!vertical && meta.carousel_folder_id) : meta["file_id_"+key];
  if (id && /^[A-Za-z0-9_-]+$/.test(id))
    return "https://drive.google.com/" + (carousel ? "drive/folders/"+id : "file/d/"+id+"/view");
  if (meta.drive_url_9x16 || meta.drive_url_4x5 || meta.file_id_9x16 || meta.file_id_4x5 || meta.carousel_folder_id) return "";
  return String((carousel && meta.carousel_drive_url) || meta.drive_url || "").trim();
}

export function resolveAssetForSlot(meta = {}, platform = "", format = "", lang = "en") {
  const tier = String(meta.tier || "t3").toLowerCase();
  const p = String(platform || "").toLowerCase();
  const f = String(format || "").toLowerCase();
  if (isStaticTier(tier)) {
    if (p === "tiktok" && f === "photo" && !meta.file_id_9x16 && !meta.drive_url_9x16 && meta.tiktok_file_id) {
      return {url:meta.tiktok_drive_url || "https://drive.google.com/file/d/"+meta.tiktok_file_id+"/view",label:t(lang,"cal_asset_clean_mp4"),legacyVideo:true};
    }
    if (p === "tiktok" || p === "youtube" || (p === "instagram" && (f === "reels" || f === "stories"))) {
      return { url: variantUrl(meta, true, false), label: t(lang, "cal_asset_9x16_png") };
    }
    return { url: variantUrl(meta, false, false), label: t(lang, "cal_asset_4x5_png"), publicUrl: String(meta.public_url_4x5 || "") };
  }
  if (isCarouselTier(tier)) {
    if (p === "tiktok") {
      return { url: variantUrl(meta, true, true), label: t(lang, "cal_asset_tt_slides") };
    }
    if (p === "x") {
      return { url: String(meta.cover_4x5_url || meta.drive_url_4x5 || meta.drive_url || ""), label: t(lang, "cal_asset_x_cover") };
    }
    return {
      url: variantUrl(meta, false, true),
      label: p === "youtube" ? t(lang, "cal_asset_yt_slides") : t(lang, "cal_asset_4x5_slides"),
      publicUrls: Array.isArray(meta.public_urls_4x5) ? meta.public_urls_4x5 : [],
    };
  }
  if (p === "tiktok" || (p === "instagram" && f === "reels")) {
    const cleanUrl = String(meta.tiktok_drive_url || "");
    if (cleanUrl) return { url: cleanUrl, label: t(lang, "cal_asset_clean_mp4") };
  }
  const master = String(meta.drive_url || "").trim() ||
    (meta.drive_file_id && /^[A-Za-z0-9_-]+$/.test(meta.drive_file_id) ? "https://drive.google.com/file/d/"+meta.drive_file_id+"/view" : "");
  return { url: master || String(meta.tiktok_drive_url || "").trim(), label: t(lang, "cal_asset_master_mp4") };
}

export const DEFAULT_TEMPLATE = [
  // Calendar 2.3 Matrix (Kyiv Wave: 11:30 TH AM · 19:00 TG · 19:25 TT · 19:30 IG · 19:35 YT Shorts · 19:40 X Text · 20:30 TH PM)
  // Internal tier codes -> UI labels: t1=T1.1, t1_1=T1.2, t2=T2.1, t2_1=T2.2, t3=T3, t4=T4, t5_alt=biweekly T5/T4, t0=T0
  // TikTok (7/wk): 1x T1.1, 1x T1.2, 1x T2.1, 1x T2.2, 1x T3, 1x T4, 1x T5* (strict 1 main post/day)
  // Instagram (7/wk): 1x T1.1, 1x T1.2, 1x T2.1, 1x T2.2, 1x T3, 1x T4, 1x T5* (strict 1 main post/day)
  // YouTube Shorts (7/wk): 2x T1.1, 2x T1.2, 1x T3, 1x T4, 1x T5* (no YT Community posts, no carousels)
  // X (7/wk): pure human text T0 at 19:40 (manual reminder with pre-generated text)
  // Autopilot: Telegram (7/7 daily T0 + all media crossposts + YT L1 links) & Threads (2x/day human T0: 11:30 & 20:30)

  // Monday
  { id: "mon_tg", dow: 1, time: "19:00", platform: "telegram", format: "post", tier: "t0", enabled: true },
  { id: "mon_tt", dow: 1, time: "19:25", platform: "tiktok", format: "video", tier: "t3", enabled: true },
  { id: "mon_ig", dow: 1, time: "19:30", platform: "instagram", format: "reels", tier: "t1_1", enabled: true },
  { id: "mon_yt", dow: 1, time: "19:35", platform: "youtube", format: "shorts", tier: "t1", enabled: true },
  { id: "mon_x", dow: 1, time: "19:40", platform: "x", format: "text", tier: "t0", enabled: true },
  // Tuesday
  { id: "tue_tg", dow: 2, time: "19:00", platform: "telegram", format: "post", tier: "t0", enabled: true },
  { id: "tue_tt_car", dow: 2, time: "19:25", platform: "tiktok", format: "carousel", tier: "t2", enabled: true },
  { id: "tue_ig", dow: 2, time: "19:30", platform: "instagram", format: "reels", tier: "t3", enabled: true },
  { id: "tue_yt", dow: 2, time: "19:35", platform: "youtube", format: "shorts", tier: "t1_1", enabled: true },
  { id: "tue_x", dow: 2, time: "19:40", platform: "x", format: "text", tier: "t0", enabled: true },
  // Wednesday
  { id: "wed_tg", dow: 3, time: "19:00", platform: "telegram", format: "post", tier: "t0", enabled: true },
  { id: "wed_tt", dow: 3, time: "19:25", platform: "tiktok", format: "photo", tier: "t1", enabled: true },
  { id: "wed_ig_car", dow: 3, time: "19:30", platform: "instagram", format: "carousel", tier: "t2", enabled: true },
  { id: "wed_yt", dow: 3, time: "19:35", platform: "youtube", format: "shorts", tier: "t3", enabled: true },
  { id: "wed_x", dow: 3, time: "19:40", platform: "x", format: "text", tier: "t0", enabled: true },
  // Thursday
  { id: "thu_tg", dow: 4, time: "19:00", platform: "telegram", format: "post", tier: "t0", enabled: true },
  { id: "thu_tt", dow: 4, time: "19:25", platform: "tiktok", format: "video", tier: "t4", enabled: true },
  { id: "thu_ig", dow: 4, time: "19:30", platform: "instagram", format: "reels", tier: "t1", enabled: true },
  { id: "thu_yt", dow: 4, time: "19:35", platform: "youtube", format: "shorts", tier: "t1", enabled: true },
  { id: "thu_x", dow: 4, time: "19:40", platform: "x", format: "text", tier: "t0", enabled: true },
  // Friday
  { id: "fri_tg", dow: 5, time: "19:00", platform: "telegram", format: "post", tier: "t0", enabled: true },
  { id: "fri_tt_car", dow: 5, time: "19:25", platform: "tiktok", format: "carousel", tier: "t2_1", enabled: true },
  { id: "fri_ig", dow: 5, time: "19:30", platform: "instagram", format: "reels", tier: "t4", enabled: true },
  { id: "fri_yt", dow: 5, time: "19:35", platform: "youtube", format: "shorts", tier: "t1_1", enabled: true },
  { id: "fri_x", dow: 5, time: "19:40", platform: "x", format: "text", tier: "t0", enabled: true },
  // Saturday
  { id: "sat_tg", dow: 6, time: "19:00", platform: "telegram", format: "post", tier: "t0", enabled: true },
  { id: "sat_tt", dow: 6, time: "19:25", platform: "tiktok", format: "photo", tier: "t1_1", enabled: true },
  { id: "sat_ig_car", dow: 6, time: "19:30", platform: "instagram", format: "carousel", tier: "t2_1", enabled: true },
  { id: "sat_yt", dow: 6, time: "19:35", platform: "youtube", format: "shorts", tier: "t4", enabled: true },
  { id: "sat_x", dow: 6, time: "19:40", platform: "x", format: "text", tier: "t0", enabled: true },
  // Sunday (Biweekly Flagship T5 / T4)
  { id: "sun_tg", dow: 7, time: "19:00", platform: "telegram", format: "post", tier: "t0", enabled: true },
  { id: "sun_tt", dow: 7, time: "19:25", platform: "tiktok", format: "video", tier: "t5_alt", enabled: true },
  { id: "sun_ig", dow: 7, time: "19:30", platform: "instagram", format: "reels", tier: "t5_alt", enabled: true },
  { id: "sun_yt", dow: 7, time: "19:35", platform: "youtube", format: "shorts", tier: "t5_alt", enabled: true },
  { id: "sun_x", dow: 7, time: "19:40", platform: "x", format: "text", tier: "t0", enabled: true },
  // Daily Threads Autopilot (2x/day T0: 11:30 reflection from yesterday's IG + 20:30 question from today's IG)
  { id: "mon_th_am", dow: 1, time: "11:30", platform: "threads", format: "text", tier: "t0", enabled: true },
  { id: "mon_th_pm", dow: 1, time: "20:30", platform: "threads", format: "text", tier: "t0", enabled: true },
  { id: "tue_th_am", dow: 2, time: "11:30", platform: "threads", format: "text", tier: "t0", enabled: true },
  { id: "tue_th_pm", dow: 2, time: "20:30", platform: "threads", format: "text", tier: "t0", enabled: true },
  { id: "wed_th_am", dow: 3, time: "11:30", platform: "threads", format: "text", tier: "t0", enabled: true },
  { id: "wed_th_pm", dow: 3, time: "20:30", platform: "threads", format: "text", tier: "t0", enabled: true },
  { id: "thu_th_am", dow: 4, time: "11:30", platform: "threads", format: "text", tier: "t0", enabled: true },
  { id: "thu_th_pm", dow: 4, time: "20:30", platform: "threads", format: "text", tier: "t0", enabled: true },
  { id: "fri_th_am", dow: 5, time: "11:30", platform: "threads", format: "text", tier: "t0", enabled: true },
  { id: "fri_th_pm", dow: 5, time: "20:30", platform: "threads", format: "text", tier: "t0", enabled: true },
  { id: "sat_th_am", dow: 6, time: "11:30", platform: "threads", format: "text", tier: "t0", enabled: true },
  { id: "sat_th_pm", dow: 6, time: "20:30", platform: "threads", format: "text", tier: "t0", enabled: true },
  { id: "sun_th_am", dow: 7, time: "11:30", platform: "threads", format: "text", tier: "t0", enabled: true },
  { id: "sun_th_pm", dow: 7, time: "20:30", platform: "threads", format: "text", tier: "t0", enabled: true },
];

export function isVideoFormat(platform, format) {
  return (
    (platform === "youtube" && (format === "shorts" || format === "long")) ||
    (platform === "tiktok" && format === "video") ||
    (platform === "instagram" && format === "reels") ||
    (platform === "x" && format === "video") ||
    (platform === "telegram" && format === "video")
  );
}

export function needsManualVisual(platform, format) {
  return format === "carousel" || (platform === "youtube" && format === "long");
}
export const _lastSyncTs = new Map();

export function clampXText(raw, maxLen = 268) {
  const txt = String(raw || "").trim();
  if (txt.length <= maxLen) return txt;
  const cut = txt.slice(0, maxLen);
  const lastStop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "), cut.lastIndexOf("\n"));
  if (lastStop > maxLen * 0.55) return cut.slice(0, lastStop + 1).trim();
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > maxLen * 0.6 ? cut.slice(0, lastSpace) : cut).trim() + "…";
}

export function statusIcon(status, receipt = {}) {
  if (status === "dispatched") {
    switch (deliveryLabel(receipt)) {
      case "cal_st_failed": return "⚠️";
      case "cal_st_inbox": return "📥";
      case "cal_st_manual": return "✋";
      case "cal_st_check":
      case "cal_st_match": return "🔎";
    }
  }
  if (status === "published") return "✅";
  if (status === "dispatched" || status === "publishing") return "⏳";
  if (status === "ready") return "🟢";
  if (status === "draft") return "🟡";
  if (status === "skipped") return "⚪";
  return "🔴";
}

export function formatSlotTag(platform, format, targetTier = "") {
  const p = PLATFORMS[platform] || { icon: "📌", name: platform, short: platform.toUpperCase() };
  const tBadge = targetTier ? ` [${prettyTier(targetTier)}]` : "";
  if (format === "stories") return `${p.icon} ${p.short} Stories${tBadge || " [T0]"}`;
  let f = FORMAT_LABELS[format] || format;
  if (format === "text" && targetTier) f = "Text";
  if (platform === "youtube" && format === "post") f = "Post";
  else if (platform === "instagram" && format === "post") f = "Post 4:5";
  else if (platform === "telegram" && format === "post") f = "Post";
  return `${p.icon} ${p.short} ${f}${tBadge}`;
}

export function makeSlotId() {
  const raw = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 12);
  return `cal_${raw}`;
}

export function trimShort(str, maxLen = 40) {
  const s = String(str || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 1).trimEnd() + "…";
}

const kyivDateFormatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: KYIV_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  });

export function getKyivParts(dateObj) {
  const map = {};
  for (const p of kyivDateFormatter.formatToParts(dateObj)) {
    map[p.type] = p.value;
  }
  const dowMap = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  return {
    ymd: `${map.year}-${map.month}-${map.day}`,
    ddmm: `${map.day}.${map.month}`,
    hhmm: `${map.hour === "24" ? "00" : map.hour}:${map.minute}`,
    dow: dowMap[map.weekday] || 1,
    dowLabel: DOW_LABELS[dowMap[map.weekday] || 1] || "",
  };
}

const kyivOffsetFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: KYIV_TZ,
    timeZoneName: "shortOffset",
  });

function kyivOffsetMinutes(approxUtcDate) {
  const parts = kyivOffsetFormatter.formatToParts(approxUtcDate);
  const tzPart = parts.find((p) => p.type === "timeZoneName")?.value || "GMT+2";
  const m = tzPart.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/i);
  if (!m) return 120;
  const sign = m[1] === "-" ? -1 : 1;
  return sign * (parseInt(m[2], 10) * 60 + parseInt(m[3] || "0", 10));
}

export function kyivYmdTimeToUtcIso(ymd, hhmm) {
  const [y, m, d] = ymd.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d, hh, mm, 0));
  const offsetMin = kyivOffsetMinutes(guess);
  const actual = new Date(guess.getTime() - offsetMin * 60_000);
  return actual.toISOString();
}

export function addDaysYmd(ymd, deltaDays) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

export function formatKyivLabel(isoUtc) {
  const dt = new Date(isoUtc);
  if (Number.isNaN(dt.getTime())) return String(isoUtc || "");
  const p = getKyivParts(dt);
  return `${p.dowLabel} ${p.ddmm} ${p.hhmm}`;
}

export function clampYtTitle(raw, maxLen = 100, withShortsTag = true) {
  const base = nativeCopy("youtube","title",raw)
    .replace(/\s+/g, " ")
    .trim();
  const suffix = withShortsTag ? " #shorts" : "";
  const limit = Math.max(10, Number(maxLen || 100) - suffix.length);
  if (!base) return suffix.trim();
  if (base.length <= limit) return `${base}${suffix}`;
  const cut = base.slice(0, limit).trim();
  const lastSpace = cut.lastIndexOf(" ");
  const clean = lastSpace > Math.floor(limit * 0.6) ? cut.slice(0, lastSpace).trim() : cut;
  return `${clean.replace(/[,:;\-–—]+$/u, "").trim()}${suffix}`;
}

export async function getJobCrossPostLine(env, jobId) {
  try {
    await ensureCalendarTables(env);
    const rows = await env.DB.prepare(
      `SELECT platform, status FROM calendar_slots WHERE job_id = ? AND status != 'skipped'`
    ).bind(jobId).all();
    const map = {};
    for (const r of rows?.results || []) {
      const prev = map[r.platform];
      if (r.status === "published" || prev !== "published") {
        map[r.platform] = r.status;
      }
    }
    const order = ["youtube", "tiktok", "instagram", "telegram", "threads", "x"];
    const parts = order.map((p) => {
      const st = map[p];
      const ico = st === "published" ? "✅" : st === "ready" ? "🟢" : st === "draft" ? "🟡" : "⬜";
      return `${PLATFORMS[p].short} ${ico}`;
    });
    const lang = await getUiLang(env);
    return t(lang, "cal_crosspost_line", { parts: parts.join(" · ") });
  } catch {
    return "";
  }
}

// Used by the scheduler, gap filters and previews. X prepares text even for manual delivery.
export const AUTO_TEXT_SQL = `(status = 'empty' AND (
  (platform = 'x' AND format = 'text') OR
  (platform = 'threads' AND format = 'text' AND EXISTS
    (SELECT 1 FROM settings WHERE key='threads_publish_mode' AND lower(trim(value))='auto')) OR
  (platform = 'telegram' AND format = 'post' AND EXISTS
    (SELECT 1 FROM settings WHERE key='tg_publish_mode' AND lower(trim(value))='auto'))
))`;
export const GAP_SQL = `status IN ('empty','draft') AND NOT ${AUTO_TEXT_SQL}`;

export function waitingForText(slot, now) {
  return Boolean(slot.auto_text) && Date.parse(slot.scheduled_utc) >= now;
}

export function slotReceipt(slot) {
  try {
    return JSON.parse(slot?.publish_receipt_json || "{}") || {};
  } catch {
    return {};
  }
}

export function canDispatchSlot(slot) {
  if (slot?.external_id || slot?.external_url) return false;
  return slot?.status === "ready" ||
    (slot?.status === "dispatched" && slotReceipt(slot).confirmed_status === "failed");
}

export function deliveryLabel(receipt) {
  if(receipt.stage==="backoff") return "cal_backoff";
  if(receipt.mode==="retry_exhausted") return "cal_retry_exhausted";
  if(receipt.mode==="retry_changed") return "cal_retry_changed";
  if (receipt.confirmed_status === "failed") return "cal_st_failed";
  if (receipt.confirmed_status !== "manual_required") return "cal_st_dispatched";
  switch (receipt.mode) {
    case "processing": return "cal_st_processing";
    case "photo_inbox":
    case "inbox": return "cal_st_inbox";
    case "possible_duplicate": return "cal_st_match";
    case "unconfirmed": return "cal_st_check";
    default: return "cal_st_manual";
  }
}
export function queueJson(raw){
  try {return JSON.parse(raw||"{}")||{};} catch {return {};}
}
