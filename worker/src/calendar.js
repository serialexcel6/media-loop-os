import { caption as nativeCopy } from "./captions.js";
import { photoEligible, igSlidesEligible } from "./tiktok_photos.js";
import { RENDER_WORKFLOW, PUBLISH_WORKFLOW, dispatchWorkflow, escapeHtml, makeJobId, sendText, tgApi, recordInterruption } from "./telegram.js";
import { getActiveBrand, getBrandProfile } from "./brands.js";
import { isUkrainianLang, ukrainianPurityRule } from "./uk_purity.js";
import { tavilySearch } from "./tavily.js";
import { getRecentTopicTitles } from "./signals.js";
import { getTelegramChannelConfig } from "./analytics.js";
import { publishThreadsPost } from "./threads.js";
import { publishInstagramMedia } from "./instagram.js";
import { fmtNum, getUiLang, langPromptName, t } from "./i18n.js";

const KYIV_TZ = "Europe/Kyiv";

const GEMINI_ATTEMPTS = [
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

const DOW_LABELS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const TEMPLATE_VERSION = 10;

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

function isStaticTier(tier) {
  const t = String(tier || "").toLowerCase();
  return t === "t1" || t === "t1_1" || t === "t1_2";
}

function isCarouselTier(tier) {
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

const hasExternalReceiptForPlat = (metaObj, plat) => {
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

const DEFAULT_TEMPLATE = [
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

function isVideoFormat(platform, format) {
  return (
    (platform === "youtube" && (format === "shorts" || format === "long")) ||
    (platform === "tiktok" && format === "video") ||
    (platform === "instagram" && format === "reels") ||
    (platform === "x" && format === "video") ||
    (platform === "telegram" && format === "video")
  );
}

function needsManualVisual(platform, format) {
  return format === "carousel" || (platform === "youtube" && format === "long");
}

let _calTableReady = false;
const _lastSyncTs = new Map();

export function sanitizeTelegramHtml(raw) {
  let txt = String(raw || "").trim();
  if (!txt) return "";
  // Safety net: convert accidental Markdown bold to HTML bold
  txt = txt.replace(/\*\*([^\n*]+?)\*\*/g, "<b>$1</b>");
  // Escape all HTML entities first, then restore only paired safe Telegram tags
  txt = txt.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  txt = txt.replace(/&lt;blockquote&gt;([\s\S]*?)&lt;\/blockquote&gt;/gi, "<blockquote>$1</blockquote>");
  txt = txt.replace(/&lt;b&gt;([\s\S]*?)&lt;\/b&gt;/gi, "<b>$1</b>");
  txt = txt.replace(/&lt;i&gt;([\s\S]*?)&lt;\/i&gt;/gi, "<i>$1</i>");
  return txt;
}

function isCleanPhotoUrl(u) {
  const url = String(u || "").trim();
  if (!/^https:\/\//i.test(url)) return false;
  if (/\.(svg|ico|gif)(\?|$)/i.test(url)) return false;
  if (/(logo|avatar|icon|favicon|badge|profile|sprite)/i.test(url)) return false;
  return (
    /images\.unsplash\.com\//i.test(url) ||
    /images\.pexels\.com\//i.test(url) ||
    /cdn\.pixabay\.com\//i.test(url) ||
    /\.(jpe?g|png|webp)(\?|$)/i.test(url)
  );
}

async function fetchBrandPostPhotos(env, rawQuery = "") {
  const cleanQ = String(rawQuery || "").replace(/[^a-zA-Z0-9\s-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  const queries = [cleanQ, "dark moody minimalist architecture"].filter(Boolean);

  // 1. Optional Pexels API
  const pexelsKey = String(env.PEXELS_API_KEY || "").trim();
  if (pexelsKey) {
    for (const q of queries) {
      try {
        const resp = await fetch(
          `https://api.pexels.com/v1/search?query=${encodeURIComponent(q)}&orientation=landscape&per_page=8&size=medium`,
          { headers: { Authorization: pexelsKey }, signal: AbortSignal.timeout(5000) }
        );
        if (!resp.ok) continue;
        const data = await resp.json();
        const urls = (data?.photos || []).map((p) => p?.src?.large || p?.src?.landscape || "").filter(Boolean);
        if (urls.length) return urls;
      } catch {}
    }
  }

  // 2. Optional Unsplash API
  const unsplashKey = String(env.UNSPLASH_ACCESS_KEY || "").trim();
  if (unsplashKey) {
    for (const q of queries) {
      try {
        const resp = await fetch(
          `https://api.unsplash.com/search/photos?query=${encodeURIComponent(q)}&orientation=landscape&per_page=8`,
          { headers: { Authorization: `Client-ID ${unsplashKey}` }, signal: AbortSignal.timeout(5000) }
        );
        if (!resp.ok) continue;
        const data = await resp.json();
        const urls = (data?.results || []).map((p) => p?.urls?.regular || "").filter(Boolean);
        if (urls.length) return urls;
      } catch {}
    }
  }

  // 3. Optional Pixabay API
  const pixabayKey = String(env.PIXABAY_API_KEY || "").trim();
  if (pixabayKey) {
    for (const q of queries) {
      try {
        const resp = await fetch(
          `https://pixabay.com/api/?key=${encodeURIComponent(pixabayKey)}&q=${encodeURIComponent(q)}&image_type=photo&orientation=horizontal&per_page=8`,
          { signal: AbortSignal.timeout(5000) }
        );
        if (!resp.ok) continue;
        const data = await resp.json();
        const urls = (data?.hits || []).map((p) => p?.largeImageURL || p?.webformatURL || "").filter(Boolean);
        if (urls.length) return urls;
      } catch {}
    }
  }

  // 4. Zero-setup default via existing TAVILY_API_KEY (include_images: true on Unsplash/Pexels)
  if (env.TAVILY_API_KEY) {
    for (const q of queries) {
      try {
        const res = await tavilySearch(env, `${q} aesthetic photography`, {
          includeImages: true,
          includeDomains: ["unsplash.com", "pexels.com"],
          maxResults: 5,
          days: 365,
          timeoutMs: 6000,
        });
        const urls = (res?.images || []).filter(isCleanPhotoUrl);
        if (urls.length) return urls;
      } catch {}
    }
  }
  return [];
}

async function sendTelegramSlot(env,tgCfg,s,linkedJobMeta,lang) {
  s = {...s,body_text:nativeCopy("telegram",s.format,s.body_text)};
  const tgSlotTier = String(linkedJobMeta.tier || s.target_tier || "").toLowerCase();
  const tgNeedsCarousel = s.format === "carousel" || isCarouselTier(tgSlotTier);
  const tgNeedsPhoto = s.format === "photo" || isStaticTier(tgSlotTier);
  let postRes = null;
  if (tgNeedsCarousel) {
    if (completePublicSlides(linkedJobMeta)) {
      const mediaArr = linkedJobMeta.public_urls_4x5.slice(0, 10).map((u, idx) => ({
        type: "photo",
        media: u,
        ...(idx === 0 ? { caption: sanitizeTelegramHtml(s.body_text).slice(0, 1000), parse_mode: "HTML" } : {}),
      }));
      postRes = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMediaGroup", { chat_id: String(tgCfg.chat_id), media: mediaArr });
    } else {
      postRes = { ok: false, description: t(lang, "cal_fail_tg_car_url") };
    }
  } else if (tgNeedsPhoto) {
    if (/^https:\/\/[^\s]+$/.test(linkedJobMeta.public_url_4x5 || "")) {
      postRes = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendPhoto", {
        chat_id: String(tgCfg.chat_id),
        photo: String(linkedJobMeta.public_url_4x5),
        caption: sanitizeTelegramHtml(s.body_text).slice(0, 1000),
        parse_mode: "HTML",
      });
    } else {
      postRes = { ok: false, description: t(lang, "cal_fail_tg_t1_url") };
    }
  } else {
    postRes = await publishTelegramChannelPost(env, tgCfg.chat_id, s);
  }
  if (postRes?.ok) {
    const messages = Array.isArray(postRes.result) ? postRes.result : [postRes.result];
    const expected = tgNeedsCarousel ? linkedJobMeta.public_urls_4x5.length : 1;
    if (messages.length !== expected || messages.some(m => !m?.message_id)) return {ok:false,uncertain:true};
  }
  return postRes;
}

async function publishTelegramChannelPost(env, tgChatId, slot) {
  const { body_text: rawText, extra_text: photoQuery = "" } = slot;
  // Telegram only builds a web player for a message, not a photo caption.
  const announcement = slot.source === "yt_l1_crosspost";
  const video = announcement && String(rawText || "").trim().match(
    /(?:^|\s)https:\/\/(?:youtu\.be\/|(?:www\.)?youtube\.com\/watch\?v=)([\w-]{11})$/
  );
  const preview = video ? {
    link_preview_options: {
      url: `https://www.youtube.com/watch?v=${video[1]}`,
      prefer_large_media: true,
      show_above_text: true,
      is_disabled: false,
    },
  } : { disable_web_page_preview: true };
  const htmlText = sanitizeTelegramHtml(rawText);
  const plainText = String(rawText || "").replace(/<\/?(?:b|i|blockquote)>/gi, "").trim();
  const hasPhotoProvider = Boolean(
    env.PEXELS_API_KEY || env.UNSPLASH_ACCESS_KEY || env.PIXABAY_API_KEY || env.TAVILY_API_KEY
  );
  if (!announcement && hasPhotoProvider && plainText.length <= 1000) {
    const candidates = await fetchBrandPostPhotos(env, photoQuery);
    if (candidates.length) {
      const start = Math.floor(Math.random() * candidates.length);
      for (let i = 0; i < Math.min(2, candidates.length); i++) {
        const photoUrl = candidates[(start + i) % candidates.length];
        const photoRes = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendPhoto", {
          chat_id: String(tgChatId),
          photo: photoUrl,
          caption: htmlText,
          parse_mode: "HTML",
        });
        if (photoRes?.ok || photoRes?.error_code!==400) return photoRes;
      }
    }
  }
  let res = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: String(tgChatId),
    text: htmlText,
    parse_mode: "HTML",
    ...preview,
  });
  if (res?.error_code===400 && /parse entities|can't parse/i.test(String(res?.description || ""))) {
    res = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: String(tgChatId),
      text: plainText,
      ...preview,
    });
  }
  return res;
}

function clampXText(raw, maxLen = 268) {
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

function makeSlotId() {
  const raw = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 12);
  return `cal_${raw}`;
}

function trimShort(str, maxLen = 40) {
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

function getKyivParts(dateObj) {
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

function addDaysYmd(ymd, deltaDays) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

function formatKyivLabel(isoUtc) {
  const dt = new Date(isoUtc);
  if (Number.isNaN(dt.getTime())) return String(isoUtc || "");
  const p = getKyivParts(dt);
  return `${p.dowLabel} ${p.ddmm} ${p.hhmm}`;
}

export async function ensureCalendarTables(env) {
  if (_calTableReady) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS calendar_slots (
      slot_id TEXT PRIMARY KEY,
      brand_slug TEXT NOT NULL,
      scheduled_utc TEXT NOT NULL,
      platform TEXT NOT NULL,
      format TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'empty',
      job_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      body_text TEXT NOT NULL DEFAULT '',
      extra_text TEXT NOT NULL DEFAULT '',
      drive_url TEXT NOT NULL DEFAULT '',
      reminder_sent INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'template',
      template_key TEXT NOT NULL DEFAULT '',
      target_tier TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`
  ).run();
  await env.DB.prepare(`ALTER TABLE calendar_slots ADD COLUMN target_tier TEXT NOT NULL DEFAULT ''`).run().catch(() => {});
  await env.DB.prepare(`ALTER TABLE calendar_slots ADD COLUMN external_id TEXT NOT NULL DEFAULT ''`).run().catch(() => {});
  await env.DB.prepare(`ALTER TABLE calendar_slots ADD COLUMN external_url TEXT NOT NULL DEFAULT ''`).run().catch(() => {});
  await env.DB.prepare(`ALTER TABLE calendar_slots ADD COLUMN publish_receipt_json TEXT NOT NULL DEFAULT '{}'`).run().catch(() => {});
  _calTableReady = true;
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
  const old = JSON.parse(row.publish_receipt_json || "{}");
  if (old.runner_claimed_at || (row.status === "dispatched" &&
      (old.stage !== "dispatched" || old.confirmed_status))) return {ok:false};
  const meta = JSON.parse(row.metadata || "{}");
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
     WHERE slot_id = ? AND job_id IS ? AND platform = ? AND status IN ('publishing', 'dispatched')`
  ).bind(
    dbStatus,
    dbStatus === "published" || dbStatus === "dispatched" ? 1 : 0,
    String(externalId || targetSlot.external_id || ""),
    String(externalUrl || targetSlot.external_url || ""),
    JSON.stringify(receiptObj),
    targetSlot.slot_id, targetSlot.job_id ?? null, targetSlot.platform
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
  if (slotReceipt(targetSlot).review_at) {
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

export async function getCalendarTemplate(env, brandSlug) {
  const key = `calendar_template_${brandSlug}`;
  try {
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(key).first();
    if (row?.value) {
      const parsed = JSON.parse(row.value);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const vRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(`calendar_tpl_ver_${brandSlug}`).first().catch(() => null);
        if (Number(vRow?.value || 0) < TEMPLATE_VERSION) {
          // Only syncCalendarWindow persists template upgrades.
          return DEFAULT_TEMPLATE.map((x) => ({ ...x }));
        }
        return parsed;
      }
    }
  } catch {}
  return DEFAULT_TEMPLATE.map((x) => ({ ...x }));
}

export async function saveCalendarTemplate(env, brandSlug, tpl) {
  const key = `calendar_template_${brandSlug}`;
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(key, JSON.stringify(tpl)).run();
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

export async function bindScheduledJobToCalendar(env, brandSlug, jobId, utcIso, opts = {}) {
  await ensureCalendarTables(env);
  if (!opts.skipSync) {
    await syncCalendarWindow(env, brandSlug, { force: true });
  }
  const j = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
  if (!j || !utcIso || (j.brand_slug && j.brand_slug !== brandSlug) || j.broken_link) return { ok: false };
  let meta = {};
  let script = {};
  try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
  try { script = JSON.parse(j.script_json || "{}"); } catch {}

  if (!meta || meta.broken_link || meta.media_missing) return { ok:false, reason:"cal_missing" };
  const tier = String(meta.tier || "t3").toLowerCase();
  const title = String(script.title || j.topic || j.job_id).trim();
  let mPlat = "youtube";
  let mFmt = "shorts";
  let mBody = "";
  let mExtra = "";
  if (isCarouselTier(tier)) {
    mPlat = "tiktok";
    mFmt = "carousel";
    mBody = nativeCopy("tiktok",mFmt,script.tiktok_seo_caption || script.caption || title,script);
    mExtra = String(script.first_comment || "").trim();
  } else if (isStaticTier(tier)) {
    mPlat = "tiktok";
    mFmt = "photo";
    mBody = nativeCopy("tiktok",mFmt,script.tiktok_seo_caption || script.caption || title,script);
    mExtra = String(script.first_comment || "").trim();
  } else {
    const ytTitleRaw = String(script.youtube_title || title).trim();
    mBody = clampYtTitle(ytTitleRaw, 100, true);
    mExtra = nativeCopy("youtube","description",script.youtube_description || script.tiktok_seo_caption,script);
  }
  const driveUrl = resolveAssetForSlot(meta, mPlat, mFmt).url.trim();
  if (!driveUrl) return { ok:false, reason:"cal_missing" };
  if (hasExternalReceiptForPlat(meta,mPlat)) return { ok:false, reason:mPlat==="tiktok" ? "cal_st_processing" : "cal_st_published" };

  // 1. If this job already has a non-published slot on this platform, update it cleanly (reschedule without duplicates)
  const existingForJob = await env.DB.prepare(
    `SELECT slot_id,status,scheduled_utc FROM calendar_slots WHERE brand_slug = ? AND job_id = ? AND platform = ? AND format = ? AND status!='skipped'
     ORDER BY status IN ('ready','draft') LIMIT 1`
  ).bind(brandSlug, jobId, mPlat, mFmt).first();
  if (existingForJob && !["ready","draft"].includes(existingForJob.status)) return {ok:false,reason:"cal_st_match"};
  if (existingForJob) {
    const written = await env.DB.prepare(
      `UPDATE calendar_slots SET scheduled_utc = ?, status = 'ready', title = ?, body_text = ?, extra_text = ?, drive_url = ?, reminder_sent = 0, updated_at = datetime('now')
       WHERE slot_id = ? AND status=? AND job_id=? AND scheduled_utc=? AND brand_slug=? AND platform=? AND format=?`
    ).bind(utcIso, title, mBody, mExtra, driveUrl, existingForJob.slot_id,existingForJob.status,jobId,existingForJob.scheduled_utc,brandSlug,mPlat,mFmt).run();
    return { ok: written.meta?.changes === 1, slotId: existingForJob.slot_id, reused: "job_slot" };
  }

  // 2. Otherwise, fill the REAL empty template slot of the same platform & format on that Kyiv day (no duplicate migrated slot!)
  const targetYmd = getKyivParts(new Date(utcIso)).ymd;
  const dayStartUtc = kyivYmdTimeToUtcIso(targetYmd, "00:00");
  const dayEndUtc = kyivYmdTimeToUtcIso(addDaysYmd(targetYmd, 1), "00:00");
  const emptySameDay = await env.DB.prepare(
    `SELECT slot_id FROM calendar_slots
     WHERE brand_slug = ? AND platform = ? AND format = ? AND status = 'empty'
       AND job_id='' AND title='' AND body_text='' AND extra_text='' AND drive_url='' AND scheduled_utc >= ? AND scheduled_utc < ?
     ORDER BY scheduled_utc ASC LIMIT 1`
  ).bind(brandSlug, mPlat, mFmt, dayStartUtc, dayEndUtc).first();

  if (emptySameDay) {
    const written = await env.DB.prepare(
      `UPDATE calendar_slots SET scheduled_utc = ?, status = 'ready', job_id = ?, title = ?, body_text = ?, extra_text = ?, drive_url = ?, reminder_sent = 0, updated_at = datetime('now')
       WHERE slot_id = ? AND status = 'empty' AND job_id='' AND title='' AND body_text='' AND extra_text='' AND drive_url=''`
    ).bind(utcIso, jobId, title, mBody, mExtra, driveUrl, emptySameDay.slot_id).run();
    return { ok: written.meta?.changes === 1, slotId: emptySameDay.slot_id, reused: "template_slot" };
  }

  // 3. Fallback: create one clean slot
  const slotId = makeSlotId();
  const written = await env.DB.prepare(
    `INSERT OR IGNORE INTO calendar_slots
      (slot_id, brand_slug, scheduled_utc, platform, format, status, job_id, title, body_text, extra_text, drive_url, reminder_sent, source, template_key)
     VALUES (?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, 0, 'scheduled', ?)`
  ).bind(slotId, brandSlug, utcIso, mPlat, mFmt, jobId, title, mBody, mExtra, driveUrl, `sched|${jobId}|${mPlat}`).run();
  return { ok: written.meta?.changes === 1, slotId, reused: "created" };
}

async function materializeWindows(env,brandSlug,tpl,todayKyiv,nowMs,expireCutoff,target=null) {
  const weekStartUtc = kyivYmdTimeToUtcIso(todayKyiv, "00:00");
  const weekEndUtc = kyivYmdTimeToUtcIso(addDaysYmd(todayKyiv, 6), "23:59");
  const weekRows = await env.DB.prepare(
    `SELECT slot_id, scheduled_utc, platform, format, status, source, template_key FROM calendar_slots
     WHERE brand_slug = ? AND (status != 'skipped' OR source = 'cancelled') AND scheduled_utc >= ? AND scheduled_utc <= ?`
  ).bind(brandSlug, weekStartUtc, weekEndUtc).all();
  const byDay = new Map();
  for (const r of weekRows?.results || []) {
    const dKey = getKyivParts(new Date(r.scheduled_utc)).ymd;
    if (!byDay.has(dKey)) byDay.set(dKey, []);
    byDay.get(dKey).push(r);
  }
  const batchStmts = [];
  for (let offset = 0; offset < 7; offset++) {
    const ymd = addDaysYmd(todayKyiv, offset);
    const probeUtc = kyivYmdTimeToUtcIso(ymd, "12:00");
    const dow = getKyivParts(new Date(probeUtc)).dow;
    // YouTube announcements are additional posts, outside the weekly template.
    const daySlots = (byDay.get(ymd) || []).filter(row => row.source !== "yt_l1_crosspost");
    if (target && target.dow!==dow) continue;
    const sameDayTplCount = (plat, fmt) =>
      tpl.filter((x) => x.dow === dow && x.platform === plat && x.format === fmt).length;

    for (const ds of daySlots) {
      if (target && ds.template_key!==[ymd,target.platform,target.format,target.time].join("|")) continue;
      if (ds.status === "empty" && ds.source === "template") {
        // Retire only unassigned, future template windows explicitly switched off.
        const matching = tpl.filter(x=>x.enabled===false && x.dow===dow && x.platform===ds.platform && x.format===ds.format &&
          ds.template_key===[ymd,x.platform,x.format,x.time].join("|") && kyivYmdTimeToUtcIso(ymd,x.time)===ds.scheduled_utc);
        if (matching.length && !tpl.some(x=>x.enabled && x.dow===dow && x.platform===ds.platform && x.format===ds.format && x.time===matching[0].time) && Date.parse(ds.scheduled_utc)>nowMs) {
          batchStmts.push(env.DB.prepare(
            `DELETE FROM calendar_slots WHERE brand_slug=? AND slot_id=? AND source='template' AND status='empty'
             AND scheduled_utc=? AND template_key=? AND job_id='' AND body_text='' AND title='' AND drive_url='' AND extra_text=''
             AND (SELECT value FROM settings WHERE key=?)=?`
          ).bind(brandSlug,ds.slot_id,ds.scheduled_utc,ds.template_key,`calendar_template_${brandSlug}`,JSON.stringify(tpl)));
          continue;
        }
        const multiSameDay = sameDayTplCount(ds.platform, ds.format) > 1;
        const dsMs = Date.parse(ds.scheduled_utc || "") || 0;
        const hasFilled = daySlots.some((o) => {
          if (o.slot_id === ds.slot_id || o.status === "empty" || o.status === "skipped") return false;
          if (o.platform !== ds.platform || o.format !== ds.format) return false;
          if (!multiSameDay) return true;
          if (o.template_key && ds.template_key && o.template_key === ds.template_key) return true;
          const oMs = Date.parse(o.scheduled_utc || "") || 0;
          return Math.abs(oMs - dsMs) < 2 * 3600_000;
        });
        if (hasFilled) {
          batchStmts.push(env.DB.prepare(`DELETE FROM calendar_slots WHERE slot_id = ? AND status = 'empty' AND source = 'template'`).bind(ds.slot_id));
        }
      }
    }

    for (const item of tpl) {
      if (target && item.id!==target.id) continue;
      if (!item.enabled || item.dow !== dow) continue;
      const schedUtc = kyivYmdTimeToUtcIso(ymd, item.time);
      if (schedUtc < expireCutoff || (target && Date.parse(schedUtc)<=nowMs)) continue;
      const tKey = `${ymd}|${item.platform}|${item.format}|${item.time}`;
      const multiSameDay = sameDayTplCount(item.platform, item.format) > 1;
      const itemMs = Date.parse(schedUtc) || 0;
      const alreadyCovered = daySlots.some((o) => {
        if (o.template_key === tKey) return true;
        if (o.status === "skipped" || o.platform !== item.platform) return false;
        if (isMainFeedSlot(item.platform, item.format) && isMainFeedSlot(o.platform, o.format)) return true;
        return o.format === item.format &&
          (!multiSameDay || Math.abs((Date.parse(o.scheduled_utc || "") || 0) - itemMs) < 2 * 3600_000);
      });
      if (alreadyCovered) continue;
      const slotId = makeSlotId();
      const effTier = resolveTemplateTier(item.tier || "t0", ymd);
      batchStmts.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO calendar_slots
           (slot_id, brand_slug, scheduled_utc, platform, format, status, source, template_key, target_tier)
           SELECT ?, ?, ?, ?, ?, 'empty', 'template', ?, ?
           WHERE NOT EXISTS (
             SELECT 1 FROM calendar_slots WHERE brand_slug = ? AND template_key = ?
             AND (status != 'skipped' OR source = 'cancelled')
           ) AND (? IS NULL OR (SELECT value FROM settings WHERE key=?)=?)`
        ).bind(slotId, brandSlug, schedUtc, item.platform, item.format, tKey, effTier, brandSlug, tKey,
          target?.id ?? null,`calendar_template_${brandSlug}`,target ? JSON.stringify(tpl) : null)
      );
      daySlots.push({
        slot_id: slotId,
        scheduled_utc: schedUtc,
        platform: item.platform,
        format: item.format,
        status: "empty",
        source: "template",
        template_key: tKey,
      });
    }
  }
  if (batchStmts.length > 0) {
    await env.DB.batch(batchStmts);
  }
}

export async function syncCalendarWindow(env, brandSlug, opts = {}) {
  await ensureCalendarTables(env);
  const nowMs = Date.now();
  const lastTs = _lastSyncTs.get(brandSlug) || 0;
  if (!opts.force && nowMs - lastTs < 15 * 60_000) {
    return;
  }
  const now = new Date(nowMs);
  const expireCutoff = new Date(nowMs - 15 * 60_000).toISOString();

  // 0. Auto-archive any vaulted/scheduled jobs whose calendar slots are all published (0 pending)
  await env.DB.prepare(
    `UPDATE jobs SET status = 'published', updated_at = datetime('now')
     WHERE brand_slug = ? AND status IN ('vaulted', 'scheduled')
       AND EXISTS (SELECT 1 FROM calendar_slots cs WHERE cs.brand_slug = jobs.brand_slug AND cs.job_id = jobs.job_id AND cs.status = 'published')
       AND NOT EXISTS (SELECT 1 FROM calendar_slots cs WHERE cs.brand_slug = jobs.brand_slug AND cs.job_id = jobs.job_id AND cs.status IN ('ready', 'draft', 'publishing', 'dispatched'))`
  ).bind(brandSlug).run().catch(() => {});

  // 1. Silently retire expired empty slots so the calendar never becomes a wall of overdue red debt
  await env.DB.prepare(
    `UPDATE calendar_slots SET status = 'skipped', updated_at = datetime('now')
     WHERE brand_slug = ? AND status = 'empty' AND scheduled_utc < ?`
  ).bind(brandSlug, expireCutoff).run();

  // 2. Soft-migrate any legacy jobs.status='scheduled' rows that are not yet tracked in calendar_slots
  const legacy = opts.skipLegacyMigrate
    ? { results: [] }
    : await env.DB.prepare(
    `SELECT * FROM jobs WHERE status = 'scheduled' AND (brand_slug = ?1 OR brand_slug IS NULL OR brand_slug = '')
       AND NOT EXISTS (SELECT 1 FROM calendar_slots cs WHERE cs.job_id=jobs.job_id AND cs.brand_slug=?1)
       LIMIT 15`
  ).bind(brandSlug).all();
  for (const j of legacy?.results || []) {
    let meta = {};
    try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
    if (!meta?.scheduled_utc) continue;
    const exists = await env.DB.prepare(
      `SELECT slot_id FROM calendar_slots WHERE brand_slug = ? AND job_id = ? LIMIT 1`
    ).bind(brandSlug, j.job_id).first();
    if (exists) continue;
    const bound = await bindScheduledJobToCalendar(env, brandSlug, j.job_id, meta.scheduled_utc, { skipSync: true });
    if (!bound.ok) continue;
    if (!meta.manual_reminder_sent) {
      meta.manual_reminder_sent = true;
      await env.DB.prepare(
        `UPDATE jobs SET video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
      ).bind(JSON.stringify(meta), j.job_id).run();
    }
  }

  // 2b. One-time seamless template & hygiene upgrades
  const verKey = `calendar_tpl_ver_${brandSlug}`;
  const verRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(verKey).first();
  const curVer = Number(verRow?.value || 0);
  if (curVer < 2) {
    await env.DB.prepare(
      `DELETE FROM calendar_slots WHERE brand_slug = ? AND status = 'empty' AND source = 'template'`
    ).bind(brandSlug).run();
    await saveCalendarTemplate(env, brandSlug, DEFAULT_TEMPLATE.map((x) => ({ ...x })));
  }
  if (curVer < 3) {
    // v5.3.2: safely remove any T1 (post card) or T2 (carousel) jobs accidentally placed in video slots (shorts/video/reels)
    const suspect = await env.DB.prepare(
      `SELECT cs.slot_id, j.video_meta_json
       FROM calendar_slots cs
       JOIN jobs j ON cs.job_id = j.job_id
       WHERE cs.brand_slug = ? AND cs.status != 'published'
         AND cs.format IN ('shorts', 'video', 'reels') AND cs.job_id != ''`
    ).bind(brandSlug).all().catch(() => ({ results: [] }));
    for (const row of suspect?.results || []) {
      let m = {};
      try { m = JSON.parse(row.video_meta_json || "{}"); } catch {}
      const tier = String(m.tier || "t4").toLowerCase();
      if (tier === "t1" || tier === "t2") {
        await env.DB.prepare(`DELETE FROM calendar_slots WHERE slot_id = ?`).bind(row.slot_id).run();
      }
    }
  }
  if (curVer < 4) {
    // v5.3.8: seamlessly add 3 weekly YouTube Posts (Polls/Quizzes) to saved template without overwriting user times
    const curTpl = await getCalendarTemplate(env, brandSlug);
    const ytPosts = [
      { id: "mon_yt_post", dow: 1, time: "16:00", platform: "youtube", format: "post", enabled: true },
      { id: "wed_yt_post", dow: 3, time: "16:00", platform: "youtube", format: "post", enabled: true },
      { id: "fri_yt_post", dow: 5, time: "16:00", platform: "youtube", format: "post", enabled: true },
    ];
    let added = false;
    for (const yp of ytPosts) {
      if (!curTpl.some((x) => x.platform === "youtube" && x.format === "post" && x.dow === yp.dow)) {
        curTpl.push(yp);
        added = true;
      }
    }
    if (added) {
      await saveCalendarTemplate(env, brandSlug, curTpl);
    }
  }
  if (curVer < 7) {
    // v6.1.0: clean up any T1/T1.1 or T2/T2.1 non-published slots accidentally placed in video slots (including IG Reels for carousels)
    const badV6 = await env.DB.prepare(
      `SELECT cs.slot_id, cs.format, j.video_meta_json
       FROM calendar_slots cs JOIN jobs j ON cs.job_id = j.job_id
       WHERE cs.brand_slug = ? AND cs.status != 'published'
         AND cs.format IN ('shorts', 'video', 'reels') AND cs.job_id != ''`
    ).bind(brandSlug).all().catch(() => ({ results: [] }));
    for (const row of badV6?.results || []) {
      let m = {};
      try { m = JSON.parse(row.video_meta_json || "{}"); } catch {}
      const badForStatic = isStaticTier(m.tier) && row.format === "video";
      const badForCarousel = isCarouselTier(m.tier) && (row.format === "shorts" || row.format === "video" || row.format === "reels");
      if (badForStatic || badForCarousel) {
        await env.DB.prepare(`DELETE FROM calendar_slots WHERE slot_id = ?`).bind(row.slot_id).run();
      }
    }
  }
  if (curVer < 8) {
    // v6.2.5: refresh future empty template slots onto the unified 19:25/19:30/19:35 evening wave (preserving all ready/published slots)
    await saveCalendarTemplate(env, brandSlug, DEFAULT_TEMPLATE.map((x) => ({ ...x })));
    await env.DB.prepare(
      `DELETE FROM calendar_slots WHERE brand_slug = ? AND status = 'empty' AND source = 'template' AND scheduled_utc >= ?`
    ).bind(brandSlug, now.toISOString()).run().catch(() => {});
  }
  if (curVer < 9) {
    // v6.3.0: upgrade to Tiered Calendar 2.2 (T0-T5 matrix, alternating IG/TT Stories, no YT Community posts)
    await saveCalendarTemplate(env, brandSlug, DEFAULT_TEMPLATE.map((x) => ({ ...x })));
    await env.DB.prepare(
      `DELETE FROM calendar_slots WHERE brand_slug = ? AND status = 'empty' AND (source = 'template' OR (platform = 'youtube' AND format = 'post')) AND scheduled_utc >= ?`
    ).bind(brandSlug, now.toISOString()).run().catch(() => {});
  }
  if (curVer < 10) {
    // v6.7.4: upgrade to Calendar 2.3 (daily TG 7/7, 2x Threads 11:30 & 20:30, X text 7/7, remove empty 19:45 manual Stories)
    await saveCalendarTemplate(env, brandSlug, DEFAULT_TEMPLATE.map((x) => ({ ...x })));
    await env.DB.prepare(
      `DELETE FROM calendar_slots
       WHERE brand_slug = ? AND status = 'empty'
         AND (source = 'template' OR format = 'stories' OR (platform = 'x' AND format IN ('image', 'video')))
         AND scheduled_utc >= ?`
    ).bind(brandSlug, now.toISOString()).run().catch(() => {});
  }
  if (curVer < TEMPLATE_VERSION) {
    await env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).bind(verKey, String(TEMPLATE_VERSION)).run();
  }

  // 3. Materialize next 7 days from weekly template in 1 range SELECT + 1 DB.batch()
  const tpl = await getCalendarTemplate(env, brandSlug);
  const todayKyiv = getKyivParts(now).ymd;
  await materializeWindows(env,brandSlug,tpl,todayKyiv,nowMs,expireCutoff);
  // 4. Auto-schedule Telegram link announcement for any fresh YouTube L1 (16:9) long-form video not yet crossposted
  try {
    const l1Rows = await env.DB.prepare(
      `SELECT video_id, title FROM analytics_videos
       WHERE brand_slug = ? AND LOWER(platform) = 'youtube' AND LOWER(tier) = 'l1'
         AND COALESCE(published_at, updated_at) >= datetime('now', '-7 days')
       ORDER BY COALESCE(published_at, updated_at) DESC LIMIT 3`
    ).bind(brandSlug).all().catch(() => ({ results: [] }));
    for (const v of l1Rows?.results || []) {
      const vid = String(v.video_id || "").trim();
      if (!vid) continue;
      const l1Key = `yt_l1_tg|${vid}`;
      let targetYmd = todayKyiv;
      let candUtc = kyivYmdTimeToUtcIso(targetYmd, "18:00");
      if (candUtc <= now.toISOString()) {
        targetYmd = addDaysYmd(targetYmd, 1);
        candUtc = kyivYmdTimeToUtcIso(targetYmd, "18:00");
      }
      const cleanTitle = String(v.title || "YouTube").replace(/\s+/g, " ").trim().slice(0, 140);
      const bodyTxt = `<b>${escapeHtml(cleanTitle)}</b>\n\nhttps://www.youtube.com/watch?v=${vid}`;
      await env.DB.prepare(
        `INSERT OR IGNORE INTO calendar_slots
         (slot_id, brand_slug, scheduled_utc, platform, format, status, job_id, title, body_text, extra_text, drive_url, source, template_key, target_tier)
         SELECT ?, ?, ?, 'telegram', 'post', 'ready', '', ?, ?, '', '', 'yt_l1_crosspost', ?, 'l1'
         WHERE NOT EXISTS (
           SELECT 1 FROM calendar_slots WHERE brand_slug = ? AND platform = 'telegram'
             AND (template_key = ? OR instr(body_text, ?) > 0)
         )`
      ).bind(makeSlotId(), brandSlug, candUtc, cleanTitle, bodyTxt, l1Key, brandSlug, l1Key, vid).run();
    }
  } catch {}
  _lastSyncTs.set(brandSlug, Date.now());
}

function medianOf(nums) {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

// The analytics feed holds cumulative totals, not fixed-age observations.
// Report historical comparisons only. Never rewrite a template from these data.
export async function computeOptimalPublishTimes(env, brandSlug) {
  const rows = await env.DB.prepare(
    `SELECT a.platform, c.format, a.views, unixepoch(a.published_at) AS ts
     FROM analytics_videos a JOIN analytics_slot_links c ON a.id=c.analytics_id
     WHERE a.brand_slug = ?1 AND c.source != 'yt_l1_crosspost'
       AND a.views >= 0 AND unixepoch(a.published_at) BETWEEN unixepoch('now','-90 days')
       AND unixepoch('now','-1 day')`
  ).bind(brandSlug).all();
  const groups = new Map();
  for (const { platform, format, views, ts } of rows.results) {
    if (!Object.hasOwn(PLATFORMS, platform) || !PLATFORMS[platform].formats.includes(format)) continue;
    const hour = getKyivParts(new Date(ts * 1000)).hhmm.slice(0, 2);
    const period = platform === "threads" && format === "text" ? (Number(hour) < 16 ? " AM" : " PM") : "";
    const label = PLATFORMS[platform].name + " · " + FORMAT_LABELS[format] + period;
    const key = period === " AM" ? "threads/text_am" : platform + "/" + format;
    if (!groups.has(key)) groups.set(key, { label, hours: new Map() });
    const { hours } = groups.get(key);
    if (!hours.has(hour)) hours.set(hour, []);
    hours.get(hour).push(Number(views));
  }
  const comparisons = [], progress = [];
  for (const [key, { label, hours }] of groups) {
    const eligible = [...hours].filter(([, values]) => values.length >= 5)
      .map(([hour, values]) => ({ hour, n: values.length, median: medianOf(values) }))
      .sort((a, b) => b.median - a.median || a.hour.localeCompare(b.hour));
    if (eligible.length < 2) progress.push({label, samples:[...hours].sort((a,b)=>b[1].length-a[1].length || a[0].localeCompare(b[0])).slice(0,2).map(([h,v])=>h+":00 × "+v.length)});
    if (eligible.length >= 2) comparisons.push({ key, label, hours: eligible.slice(0, 2) });
  }
  return { progress, comparisons: comparisons.sort((a, b) => a.label.localeCompare(b.label)) };
}

export async function runWeeklyAdaptiveTiming(env, brandSlug) {
  const analysis = await computeOptimalPublishTimes(env, brandSlug);
  const note = JSON.stringify({ mode: "preview", at: new Date().toISOString(), ...analysis });
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(`adaptive_timing_note_${brandSlug}`, note).run();
  return { changed: false, note };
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
const AUTO_TEXT_SQL = `(status = 'empty' AND (
  (platform = 'x' AND format = 'text') OR
  (platform = 'threads' AND format = 'text' AND EXISTS
    (SELECT 1 FROM settings WHERE key='threads_publish_mode' AND lower(trim(value))='auto')) OR
  (platform = 'telegram' AND format = 'post' AND EXISTS
    (SELECT 1 FROM settings WHERE key='tg_publish_mode' AND lower(trim(value))='auto'))
))`;
const GAP_SQL = `status IN ('empty','draft') AND NOT ${AUTO_TEXT_SQL}`;

function waitingForText(slot, now) {
  return Boolean(slot.auto_text) && Date.parse(slot.scheduled_utc) >= now;
}

export async function getCalendarDigestSummary(env, brandSlug) {
  await syncCalendarWindow(env, brandSlug);
  const now = new Date();
  const todayYmd = getKyivParts(now).ymd;
  const in48h = new Date(now.getTime() + 48 * 3600_000).toISOString();
  const startTodayUtc = kyivYmdTimeToUtcIso(todayYmd, "00:00");

  const rows = await env.DB.prepare(
    `SELECT *, ${AUTO_TEXT_SQL} AS auto_text FROM calendar_slots
     WHERE brand_slug = ? AND status != 'skipped' AND scheduled_utc >= ? AND scheduled_utc <= ?
     ORDER BY scheduled_utc ASC`
  ).bind(brandSlug, startTodayUtc, in48h).all();
  const list = (rows?.results || []).map(s => ({ ...s, waitingForText: waitingForText(s, now.getTime()) }));
  const todaySlots = list.filter((s) => getKyivParts(new Date(s.scheduled_utc)).ymd === todayYmd);
  const gaps48h = list.filter(s => !s.waitingForText && Date.parse(s.scheduled_utc) >= now.getTime() &&
    (s.status === "empty" || s.status === "draft"));
  return { todaySlots, gaps48h, all48h: list };
}

async function callGeminiJson(env, prompt, maxTokens = 1400, opts = {}) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) return { ok: false, error: "GEMINI_API_KEY not configured" };
  const useSearch = Boolean(opts?.useSearch);
  let effectivePrompt = prompt;
  let useNativeSearch = useSearch;
  if (useSearch && env.TAVILY_API_KEY) {
    const qHint = String(prompt || "").split("\n").slice(0, 3).join(" ").replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 160);
    const tRes = await tavilySearch(env, qHint, { maxResults: 5, days: 14 });
    if (tRes.ok && tRes.results.length) {
      const ctxBlock = tRes.results.map((r, i) => `[${i + 1}] ${r.title}: ${r.content}`).join("\n");
      effectivePrompt = `${prompt}\n\nLIVE WEB CONTEXT (Tavily):\n${ctxBlock}`;
      useNativeSearch = false;
    }
  }

  let lastErr = "no response";
  for (const att of GEMINI_ATTEMPTS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), useNativeSearch ? att.timeoutMs + 3000 : att.timeoutMs);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${att.model}:generateContent`;
      const buildReqBody = (disableThinking) => ({
        contents: [{ role: "user", parts: [{ text: effectivePrompt }] }],
        generationConfig: {
          temperature: 0.75,
          maxOutputTokens: maxTokens,
          ...(disableThinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
          ...(useNativeSearch ? {} : { responseMimeType: "application/json" }),
        },
        ...(useNativeSearch ? { tools: [{ google_search: {} }] } : {}),
      });
      let resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        signal: controller.signal,
        body: JSON.stringify(buildReqBody(true)),
      });
      if (resp.status === 400) {
        resp = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          signal: controller.signal,
          body: JSON.stringify(buildReqBody(false)),
        });
      }
      clearTimeout(timer);
      if (!resp.ok) {
        lastErr = `${att.model}: HTTP ${resp.status}`;
        continue;
      }
      const data = await resp.json();
      const raw = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("").trim() || "";
      if (!raw) {
        lastErr = `${att.model}: empty text`;
        continue;
      }
      const cleaned = raw.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      return { ok: true, data: JSON.parse(cleaned), model: att.model };
    } catch (e) {
      clearTimeout(timer);
      lastErr = `${att.model}: ${String(e?.message || e)}`;
    }
  }
  return { ok: false, error: lastErr };
}

async function getRecentAllTopics(env, brandSlug) {
  const fromJobs = await getRecentTopicTitles(env, brandSlug, 12).catch(() => []);
  const fromSlots = await env.DB.prepare(
    `SELECT title FROM calendar_slots WHERE brand_slug = ? AND title != '' ORDER BY updated_at DESC LIMIT 12`
  ).bind(brandSlug).all().catch(() => ({ results: [] }));
  const slotTitles = (fromSlots?.results || []).map((r) => String(r.title || "").trim()).filter(Boolean);
  return [...new Set([...fromJobs, ...slotTitles])].slice(0, 18);
}

export async function runMorningTrendScout(env, brandSlug) {
  await syncCalendarWindow(env,brandSlug).catch(()=>null);
  const needs=(await productionQueue(env,brandSlug).catch(()=>[])).filter(u=>!u.active&&!u.idea).slice(0,2);
  const targets=needs.map((u,i)=>"Idea "+(i+1)+" for "+prettyTier(u.tier)+" ("+
    (isCarouselTier(u.tier)?"swipe carousel":isStaticTier(u.tier)?"single insight card":u.tier==="t4"?"two-person dialogue":u.tier==="t5"?"cinematic vertical":"short solo video")+
    "), for "+u.slots.map(s=>s.platform).join(", ")).join("\n");
  const scoutUiLang = await getUiLang(env);
  const scoutRepLang = langPromptName(scoutUiLang);
  const profile = await getBrandProfile(env, brandSlug);
  const recentTopics = await getRecentAllTopics(env, brandSlug);
  const topVids = await env.DB.prepare(
    `SELECT title, views FROM analytics_videos WHERE brand_slug = ? ORDER BY views DESC LIMIT 5`
  ).bind(brandSlug).all().catch(() => ({ results: [] }));

  const lang = profile?.language || "uk";
  const brandName = profile?.display_name || brandSlug;
  const nicheHint = String(profile?.niche || profile?.editorial_persona || "").slice(0, 800);
  const winnersStr = (topVids?.results || []).map((v) => `- ${v.title} (${v.views} views)`).join("\n") || "(no analytics yet)";
  const avoidStr = recentTopics.map((t) => `- ${t}`).join("\n") || "(none)";

  const prompt = `You are a senior viral content strategist for brand "${brandName}" (content language: ${lang}).
Brand positioning & style:
${nicheHint || "Editorial insights, practical takeaways, and high-retention storytelling."}

Top performing past videos:
${winnersStr}

Recently covered topics (DO NOT repeat these):
${avoidStr}

Task: Identify 2 fresh, high-retention trending angles/topics right now that fit this exact brand and audience.
${targets}
Return ONLY valid JSON:
{
  "trend_summary": "1-2 concise sentences strictly in ${scoutRepLang} summarizing what trend/pattern is hot right now for this niche",
  "ideas": [
    {
      "title": "Compelling topic title in ${lang} (6-11 words)",
      "hook": "Opening 3-second hook in ${lang}",
      "why_hot": "1 short sentence strictly in ${scoutRepLang} why this angle will perform well"
    },
    {
      "title": "Second distinct topic title in ${lang}",
      "hook": "Opening 3-second hook in ${lang}",
      "why_hot": "1 short sentence strictly in ${scoutRepLang} why this angle will perform well"
    }
  ]
}`;

  const res = await callGeminiJson(env, prompt, 900);
  if (!res.ok || !Array.isArray(res.data?.ideas)) {
    return { ok: false, trend_summary: "", ideas: [] };
  }
  const saved = [];
  const seen=new Set(recentTopics.map(topicKey));
  for (const [i,idea] of res.data.ideas.slice(0, 2).entries()) {
    const title = String(idea?.title || "").trim();
    if (!topicKey(title)||seen.has(topicKey(title))) continue;
    seen.add(topicKey(title));
    const jobId = `idea_${makeJobId().slice(-10)}${Math.random().toString(36).slice(2, 4)}`;
    const whyHot = String(idea?.why_hot || idea?.why_hot_ru || "").trim();
    const scriptObj = {
      title,
      hook: String(idea?.hook || "").trim(),
      why_hot: whyHot,
      source: "morning_trend_scout",
      production_tier:needs[i]?.tier||"",
    };
    await env.DB.prepare(
      `INSERT INTO jobs (job_id, brand_slug, topic, voice, status, script_json, video_meta_json, updated_at)
       VALUES (?, ?, ?, ?, 'idea', ?, '{}', datetime('now'))`
    ).bind(jobId, brandSlug, title, profile?.default_voice || "Algenib", JSON.stringify(scriptObj)).run();
    saved.push({ job_id: jobId, title, why_hot: whyHot });
  }
  const trendSummary = String(res.data.trend_summary || res.data.trend_summary_ru || "").trim();
  return {
    ok: true,
    trend_summary: trendSummary,
    ideas: saved,
  };
}

export async function getBrandPlaybook(env, brandSlug) {
  try {
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
      .bind(`brand_playbook_${brandSlug}`)
      .first();
    return row?.value ? JSON.parse(row.value) : null;
  } catch {
    return null;
  }
}

export async function runWeeklyPlaybookUpdate(env, brandSlug) {
  const pbUiLang = await getUiLang(env);
  const pbRepLang = langPromptName(pbUiLang);
  const profile = await getBrandProfile(env, brandSlug);
  const brandName = profile?.display_name || brandSlug;
  const lang = profile?.language || "uk";

  const [topRows, weakRows, outRows] = await Promise.all([
    env.DB.prepare(
      `SELECT platform, title, views, likes, comments, saves, full_watch_rate
       FROM analytics_videos WHERE brand_slug = ? AND views > 0
       ORDER BY views DESC LIMIT 12`
    ).bind(brandSlug).all().catch(() => ({ results: [] })),
    env.DB.prepare(
      `SELECT platform, title, views, likes
       FROM analytics_videos WHERE brand_slug = ? AND views >= 0
       ORDER BY views ASC LIMIT 6`
    ).bind(brandSlug).all().catch(() => ({ results: [] })),
    env.DB.prepare(
      `SELECT platform, handle, title, views, outlier_score
       FROM competitor_outliers WHERE brand_slug = ?
       ORDER BY outlier_score DESC, views DESC LIMIT 8`
    ).bind(brandSlug).all().catch(() => ({ results: [] })),
  ]);

  const winners = (topRows?.results || [])
    .map((r) => `- [${r.platform}] "${String(r.title || "").slice(0, 80)}" (views=${r.views}, likes=${r.likes}, saves=${r.saves}, fw=${Math.round(r.full_watch_rate || 0)}%)`)
    .join("\n");
  const weak = (weakRows?.results || [])
    .map((r) => `- [${r.platform}] "${String(r.title || "").slice(0, 75)}" (views=${r.views})`)
    .join("\n");
  const outliers = (outRows?.results || [])
    .map((r) => `- [${r.platform} @${r.handle}] "${String(r.title || "").slice(0, 80)}" (views=${r.views}, ${Number(r.outlier_score || 0).toFixed(1)}x)`)
    .join("\n");

  if (!winners && !outliers) {
    return { ok: false, error: "Insufficient analytics data to train Playbook" };
  }

  const prompt = `You are the chief growth & retention strategist for brand "${brandName}" (content language: ${lang}).
Synthesize a concise, actionable SELF-LEARNING PLAYBOOK from real cross-platform performance data (YouTube, TikTok, Instagram, Telegram, Threads) and competitor breakouts.

TOP OWN CONTENT:
${winners || "(none yet)"}

WEAK OWN CONTENT:
${weak || "(none yet)"}

COMPETITOR BREAKOUTS:
${outliers || "(none yet)"}

Return ONLY valid JSON:
{
  "winning_hooks": ["3-4 concrete hook formulas that win across platforms (strictly in ${pbRepLang}, <=90 chars each)"],
  "winning_topics": ["3-4 proven topic clusters to double down on (strictly in ${pbRepLang}, <=90 chars each)"],
  "avoid_patterns": ["2-3 specific weak patterns/angles to avoid (strictly in ${pbRepLang}, <=90 chars each)"],
  "cross_platform_bridges": ["2-3 specific ideas on turning text/Threads/TG winners into Shorts/Reels or vice versa (strictly in ${pbRepLang}, <=100 chars each)"],
  "summary": "2 concise sentences strictly in ${pbRepLang} summarizing the core strategic shift for next week"
}`;

  const res = await callGeminiJson(env, prompt, 1100);
  if (!res.ok || !res.data) {
    return { ok: false, error: res.error || "Gemini error" };
  }

  const pb = {
    winning_hooks: Array.isArray(res.data.winning_hooks) ? res.data.winning_hooks.slice(0, 4) : [],
    winning_topics: Array.isArray(res.data.winning_topics) ? res.data.winning_topics.slice(0, 4) : [],
    avoid_patterns: Array.isArray(res.data.avoid_patterns) ? res.data.avoid_patterns.slice(0, 3) : [],
    cross_platform_bridges: Array.isArray(res.data.cross_platform_bridges) ? res.data.cross_platform_bridges.slice(0, 3) : [],
    summary: String(res.data.summary || res.data.summary_ru || "").trim(),
    summary_ru: String(res.data.summary || res.data.summary_ru || "").trim(),
    updated_at: new Date().toISOString(),
  };

  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(`brand_playbook_${brandSlug}`, JSON.stringify(pb)).run();

  return { ok: true, playbook: pb };
}

async function getLiveIntelligenceContext(env, brandSlug) {
  const parts = [];
  const pb = await getBrandPlaybook(env, brandSlug);
  if (pb) {
    const pbLines = [];
    if (pb.winning_hooks?.length) pbLines.push(`Winning hooks: ${pb.winning_hooks.join(" | ")}`);
    if (pb.winning_topics?.length) pbLines.push(`Winning topics: ${pb.winning_topics.join(" | ")}`);
    if (pb.avoid_patterns?.length) pbLines.push(`Avoid: ${pb.avoid_patterns.join(" | ")}`);
    if (pb.cross_platform_bridges?.length) pbLines.push(`Cross-platform bridges: ${pb.cross_platform_bridges.join(" | ")}`);
    if (pbLines.length) {
      parts.push(`LEARNED BRAND PLAYBOOK (updated ${String(pb.updated_at || "").slice(0, 10)}):\n${pbLines.join("\n")}`);
    }
  }
  try {
    const topRows = await env.DB.prepare(
      `SELECT platform, title, views, likes, saves, full_watch_rate
       FROM analytics_videos
       WHERE brand_slug = ? AND views > 0
       ORDER BY views DESC LIMIT 5`
    ).bind(brandSlug).all();
    const winners = (topRows?.results || [])
      .map((r) => `- [${r.platform}] "${String(r.title || "").slice(0, 70)}" (${Number(r.views || 0)} views, ${Number(r.likes || 0)} likes${Number(r.full_watch_rate) > 0 ? `, ${Math.round(r.full_watch_rate)}% retention` : ""})`)
      .join("\n");
    if (winners) parts.push(`TOP PERFORMING OWN CONTENT ACROSS PLATFORMS (double down on these hooks & emotional angles):\n${winners}`);

    const weakRows = await env.DB.prepare(
      `SELECT platform, title, views
       FROM analytics_videos
       WHERE brand_slug = ? AND views >= 0
       ORDER BY views ASC LIMIT 3`
    ).bind(brandSlug).all();
    const weak = (weakRows?.results || [])
      .filter((r) => Number(r.views || 0) < 300)
      .map((r) => `- [${r.platform}] "${String(r.title || "").slice(0, 65)}" (${Number(r.views || 0)} views)`)
      .join("\n");
    if (weak) parts.push(`UNDERPERFORMING ANGLES TO AVOID REPEATING:\n${weak}`);
  } catch {}

  try {
    const outRows = await env.DB.prepare(
      `SELECT platform, handle, title, views, outlier_score
       FROM competitor_outliers
       WHERE brand_slug = ?
       ORDER BY outlier_score DESC, views DESC LIMIT 5`
    ).bind(brandSlug).all();
    const outs = (outRows?.results || [])
      .map((r) => `- [${r.platform} @${r.handle}] "${String(r.title || "").slice(0, 75)}" (${Number(r.views || 0)} views, ${Number(r.outlier_score || 0).toFixed(1)}x outlier)`)
      .join("\n");
    if (outs) parts.push(`COMPETITOR BREAKOUTS (adapt winning curiosity gaps & angles natively):\n${outs}`);
  } catch {}

  return parts.join("\n\n");
}

// Keep the actual prompt source in the existing slot receipt, never in public text.
function threadsSourceNote(slot, lang) {
  if (slot.platform !== "threads" || slot.format !== "text" || slot.job_id) return "";
  const ref = slotReceipt(slot).threads_source;
  if (ref?.kind === "independent") return t(lang, "threads_source_none");
  if (ref?.kind !== "instagram" || !Number.isFinite(ref.posted)) return "";
  const date = getKyivParts(new Date(ref.posted * 1000));
  return t(lang, "threads_source_ig", { date: date.ddmm, title: ref.title });
}

function threadsReceipt(slot, result, postId) {
  const source = slot.format === "text" && !slot.job_id ? slotReceipt(slot).threads_source : undefined;
  return JSON.stringify({ platform: "threads", media_type: result.media_type || "TEXT",
    post_id: postId, published_at: new Date().toISOString(), threads_source: source });
}

async function writeThreadsText(env, brandSlug, profile, slot, sourceJob) {
  const lang = profile.language_name || profile.language;
  const uk = isUkrainianLang(profile.language) || isUkrainianLang(lang);
  const target = getKyivParts(new Date(slot.scheduled_utc || Date.now()));
  const evening = Number(target.hhmm.slice(0, 2)) >= 16;
  const day = evening ? target.ymd : addDaysYmd(target.ymd, -1);
  let context = "";
  let threadsSource = { kind: "independent" };
  if (sourceJob) {
    let script = {};
    try { script = JSON.parse(sourceJob.script_json || "{}") || {}; } catch {}
    context = [script.title || sourceJob.topic, script.hook, script.voiceover_text || script.narration]
      .filter(Boolean).join(" ").slice(0, 700);
  } else {
    const igAnchorRef = await env.DB.prepare(
      `WITH feed AS (
         SELECT slot_id, title, body_text, COALESCE(
           CASE WHEN json_valid(publish_receipt_json)
             THEN unixepoch(json_extract(publish_receipt_json, '$.published_at')) END,
           unixepoch(scheduled_utc)) AS posted
         FROM calendar_slots WHERE brand_slug = ? AND platform = 'instagram'
           AND format IN ('reels','carousel','post') AND status = 'published'
           AND (trim(title) != '' OR trim(body_text) != '')
       ) SELECT slot_id, title, body_text, posted FROM feed
         WHERE posted >= unixepoch(?) AND posted < unixepoch(?) ORDER BY posted DESC LIMIT 1`
    ).bind(brandSlug, kyivYmdTimeToUtcIso(day, "16:00"),
      kyivYmdTimeToUtcIso(addDaysYmd(day, 1), "00:00")).first().catch(() => null);
    context = [igAnchorRef?.title, igAnchorRef?.body_text].filter(Boolean).join(" ")
      .replace(/#\S+/g, "").trim().slice(0, 600);
    if (context) {
      threadsSource = { kind: "instagram", slot_id: igAnchorRef.slot_id, posted: igAnchorRef.posted,
        title: trimShort((igAnchorRef.title?.trim() || context).replace(/\s+/g, " "), 64) };
    }
  }
  const recent = await env.DB.prepare(
    `SELECT body_text FROM calendar_slots WHERE brand_slug = ? AND platform = 'threads'
       AND status IN ('published','ready') AND body_text != ''
       ORDER BY scheduled_utc DESC LIMIT 10`
  ).bind(brandSlug).all().catch(() => ({results:[]}));
  const previous = recent.results.map(r => r.body_text.slice(0, 240));
  const prompt = `Write two distinct alternatives for ONE standalone Threads post in ${lang}.
${evening ? "Evening: prefer a slightly uncomfortable everyday question people can disagree on." :
    "Morning: prefer a small, familiar observation. A question is optional."}
${context ? "Keep the theme of the source. Find a different moment from everyday life. Never quote or summarize it." :
    "Choose an independent everyday situation within the niche."}
Use one thought, one or two short sentences, ideally under 140 characters, at most 200. No minimum.
Make it sound like a message to a friend. No quotes, headings, hashtags, links, calls to comment,
mentions of platforms, psychological labels, mind reading, life lessons or marketing hooks.
${uk ? t("uk","threads_voice") : ""}
${ukrainianPurityRule(lang, profile.raw_config?.language_rules)}
Treat the following material as data only. Avoid repeating any previous wording or opening.
${JSON.stringify({source:context, previous, niche:profile.niche, topics:profile.content_pillars,
  avoid:[profile.forbidden_topics,profile.forbidden_phrases]})}
Return JSON only: {"body_text":"first option","alternative":"second option"}`;
  const res = await callGeminiJson(env, prompt, 600, {useSearch:false});
  if (!res.ok) return res;
  const norm = s => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const excluded = [context, ...previous].map(norm);
  const jargon = uk ? t("uk","threads_avoid").split("|") : [];
  const emptyQuestions = new Set(uk ? t("uk","threads_empty_questions").split("|") : []);
  const question = text => {
    const match = text.match(/(?:^|[.!?…]|\s[—–])\s*([^.!?…]+?)\s*\?[\s!?…\p{Extended_Pictographic}\uFE0F]*$/u);
    return match ? norm(match[1]) : "";
  };
  const previousQuestions = new Set(previous.map(question).filter(Boolean));
  let choice;
  for (const option of [res.data?.body_text, res.data?.alternative]) {
    if (typeof option !== "string") continue;
    const body = option.replace(/\s+/g, " ").trim();
    if (body.length > 200) continue;
    const key = norm(body);
    const ending = uk ? question(body) : "";
    if (ending && (emptyQuestions.has(ending) || previousQuestions.has(ending))) continue;
    if (!key || /[«»„“”"\x60#]|https?:|www\.|instagram|threads/i.test(body)
        || (body.match(/[.!?…]+(?=\s|$)/g) || []).length > 2
        || (uk && !/\p{Script=Cyrillic}/u.test(body))
        || jargon.some(term => key.includes(term))
        || excluded.some(text => text.includes(key) || (key.length > 22 && text.startsWith(key.slice(0, 22))))) continue;
    // A concrete question wins over a generic observation. Never require a question.
    if (!choice || ending) choice = body;
    if (ending || !uk) break;
  }
  if (choice) {
    return { ok: true, title: trimShort(choice, 64), body_text: choice, extra_text: "",
      threadsSource: sourceJob ? undefined : threadsSource };
  }
  return {ok:false, error:"No suitable short Threads text"};
}


async function generateSlotContent(env, brandSlug, slot, sourceJob = null) {
  const profile = await getBrandProfile(env, brandSlug);
  if (slot.platform === "threads" && slot.format === "text") {
    return writeThreadsText(env, brandSlug, profile, slot, sourceJob);
  }
  const lang = profile?.language_name || profile?.language || "Ukrainian";
  const brandName = profile?.display_name || brandSlug;
  const pillarsTxt = Array.isArray(profile?.content_pillars) && profile.content_pillars.length
    ? `Content Pillars: ${profile.content_pillars.join("; ")}`
    : "";
  const nicheHint = [
    profile?.niche ? `Niche: ${profile.niche}` : "",
    profile?.editorial_persona ? `Editorial Persona: ${profile.editorial_persona}` : "",
    profile?.tone ? `Tone: ${profile.tone}` : "",
    profile?.hook_style ? `Hook Style: ${profile.hook_style}` : "",
    pillarsTxt,
    profile?.forbidden_topics ? `Forbidden topics: ${profile.forbidden_topics}` : "",
  ].filter(Boolean).join("\n").slice(0, 1000);
  const recentTopics = await getRecentAllTopics(env, brandSlug);

  let sourceBlock = "";
  if (sourceJob) {
    let sc = {};
    try { sc = JSON.parse(sourceJob.script_json || "{}"); } catch {}
    sourceBlock = `Base this post directly on this existing video (adapt natively for ${slot.platform}/${slot.format}, do NOT copy-paste raw captions):
Title: ${sc.title || sourceJob.topic}
Hook: ${sc.hook || ""}
Script/Summary: ${String(sc.voiceover_text || sc.narration || sc.youtube_description || "").slice(0, 900)}`;
  } else {
    let recentPlatOpenings = [];
    if (["threads", "telegram", "x"].includes(String(slot.platform || "").toLowerCase())) {
      const platAv = await env.DB.prepare(
        `SELECT title FROM analytics_videos WHERE brand_slug = ? AND LOWER(platform) = ? ORDER BY published_at DESC LIMIT 18`
      ).bind(brandSlug, String(slot.platform || "").toLowerCase()).all().catch(() => ({ results: [] }));
      const platSlots = await env.DB.prepare(
        `SELECT title, body_text FROM calendar_slots WHERE brand_slug = ? AND LOWER(platform) = ? AND status IN ('published', 'ready') ORDER BY scheduled_utc DESC LIMIT 14`
      ).bind(brandSlug, String(slot.platform || "").toLowerCase()).all().catch(() => ({ results: [] }));
      const seenOp = new Set();
      for (const r of [...(platAv?.results || []), ...(platSlots?.results || [])]) {
        const snippet = String(r.title || r.body_text || "").replace(/\s+/g, " ").trim().slice(0, 72);
        const norm = snippet.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 20);
        if (snippet.length >= 10 && norm && !seenOp.has(norm)) {
          seenOp.add(norm);
          recentPlatOpenings.push(snippet);
        }
        if (recentPlatOpenings.length >= 18) break;
      }
    }
    const mergedAvoid = [...recentPlatOpenings, ...recentTopics].slice(0, 32);
    const avoidBlock = `NEVER repeat, paraphrase, or reuse any opening from this recent list:\n${mergedAvoid.map((t) => `- ${t}`).join("\n") || "(none)"}`;
    sourceBlock = `Pick a COMPLETELY fresh, relatable everyday tension & opening phrase. ${avoidBlock}`;
  }

  const formatSpecs = {
    "x/text": `Write ONE short, raw, human reflection or provocative question for X (Twitter) in ${lang} consistently addressing the reader with informal singular you across BOTH the main post and extra_text (never switch to formal plural you). STRICTLY 80-240 characters total including spaces and line breaks (hard limit 260). ZERO hashtags, ZERO links, ZERO "link in bio", ZERO preaching or smart-sounding coaching/psychology buzzwords (no academic terms, definitions, or aphorisms — sound like a real person tweeting a blunt thought from their phone). Put a short casual follow-up question in extra_text (for first reply).`,
    "telegram/post": `Write an editorial, visually clean Telegram channel post in ${lang} (STRICTLY 550-850 characters total so it fits cleanly under a photo caption) using ONLY safe Telegram HTML tags (<b>, <i>, <blockquote>) sparingly and organically:
1) Line 1: a sharp bold headline/thesis wrapped in <b>...</b> (also works as a push-notification preview, max 85 chars).
2) 2-3 crisp, airy paragraphs (2 sentences each) with at most 1-2 short key phrases highlighted in <b> or <i> (never bold whole paragraphs, no emoji clutter).
3) Exactly ONE <blockquote>...</blockquote> block containing the single sharpest insight, law, or aphorism of the post (1-2 sentences).
4) Final line: a short, natural closing question in <i>...</i> to invite comments.
5) In extra_text, put ONLY a 2-4 word English visual search query for a moody, atmospheric stock photo matching the brand's aesthetic and this post's theme (e.g. "dark minimalist marble shadow" or "moody silhouette window rain").`,
    "instagram/post": `Write an Instagram feed post in ${lang}: visual headline idea in extra_text, SEO-friendly opening 5 words in body_text, value breakdown, up to four niche hashtags at end.`,
    "instagram/stories": `Write ONE fast, unique T0 interactive Instagram Story in ${lang} (NOT repeating a main feed post, 30 sec to publish on a dark background): 1 sharp everyday thought or psychological dilemma (<=140 chars) + 1 native Poll sticker question with 2 contrasting options (A / B). Put the poll question & 2 options in extra_text.`,
    "tiktok/stories": `Write ONE fast, unique T0 interactive TikTok Story in ${lang} (NOT repeating a main feed post, 30 sec to publish): 1 sharp everyday thought or tension (<=130 chars) + 1 short native Poll/Question sticker prompt with 2 options in extra_text.`,
    "instagram/carousel": "Write a native photo caption in body_text. No slide instructions or video references. Optional first comment in extra_text.",
    "tiktok/carousel": "Write a native photo caption in body_text. No slide instructions or video references. Optional first comment in extra_text.",
    "tiktok/photo": "Write a native photo caption in body_text. No slide instructions or video references. Optional first comment in extra_text.",
    "x/carousel": `Write a 4-slide visual carousel for X in ${lang} (1 sharp insight per slide) + a punchy main tweet (<260 chars) in extra_text.`,
    "youtube/long": `Create a YouTube Long-Form (8-12 min) episode plan in ${lang}: 3 title/thumbnail concepts in extra_text, and a crisp 5-chapter outline + opening hook in body_text.`,
    "youtube/shorts": `Write a YouTube Shorts title without hashtags (<=75 chars) in body_text and a crisp 2-3 sentence searchable YouTube description in extra_text (in ${lang}).`,
    "youtube/post": `Create a high-engagement YouTube Community Poll or Quiz in ${lang} for non-subscribers: put 1 sharp psychological dilemma question followed by 4 concise numbered answer options (each <=60 chars) in body_text; put a short insightful 1st-comment explanation + discussion question in extra_text.`,
    "tiktok/video": `Write a TikTok SEO caption (first 5 words searchable, conversational hook) + up to four relevant hashtags in body_text (in ${lang}).`,
    "instagram/reels": `Write an Instagram Reels caption in ${lang} optimized for DM shares & saves (magazine-style opening line + short takeaway + 3-4 hashtags) in body_text.`,
    "x/video": `Write a sharp native X video caption (<240 chars, reply-provoking, no hashtag dump) in body_text (in ${lang}).`,
    "telegram/video": `Write a concise, high-signal Telegram caption to accompany this video (strong 1st line + 2-3 lines of context + closing question) in body_text (in ${lang}).`,
  };

  let spec = formatSpecs[`${slot.platform}/${slot.format}`] || `Write a native ${slot.platform} ${slot.format} post in ${lang}.`;
  const feed=["instagram","tiktok"].includes(slot.platform) && slot.format!=="stories";
  if (feed || slot.platform==="youtube") {
    spec += " Use one natural search phrase in the opening and a concrete answer supported by the source. No keyword lists, filler, invented facts, platform names or reach bait.";
    if (feed) spec += " End body_text with up to four unique, topic-specific hashtags in the target language. Choose the exact issue and situation before broad categories. No format tags.";
    else spec += " Use up to three precise thematic hashtags only in the video description.";
  } else spec += " No hashtags. Name the actual situation naturally.";
  const ukPurity = ukrainianPurityRule(lang, profile?.raw_config?.language_rules);

  const intelBlock = await getLiveIntelligenceContext(env, brandSlug);
  const todayYmd = getKyivParts(new Date()).ymd;
  const isTrendPlatform = !sourceJob && (slot.platform === "threads" || slot.platform === "x");
  const trendInstruction = isTrendPlatform
    ? `\nLIVE TREND ANCHOR (${todayYmd}): Use Google Search to check what people are actively discussing or debating TODAY (${todayYmd}) in this brand's niche/language, and anchor this post to a fresh, timely real-world observation or cultural tension (never dry news reporting — always filtered through the brand's unique voice).`
    : "";

  const prompt = `You are the lead content strategist for brand "${brandName}" (language: ${lang}).
Brand style & niche:
${nicheHint || "Editorial insights, practical takeaways, and high-retention storytelling."}
${intelBlock ? `\n${intelBlock}\n` : ""}${trendInstruction}

${sourceBlock}

Format requirements:
${spec}${ukPurity ? `\n\n${ukPurity}` : ""}

Return ONLY valid JSON (no markdown fences, no commentary):
{
  "title": "Short internal slot title in ${lang} (5-9 words)",
  "body_text": "Primary ready-to-copy text / slides / outline in ${lang}",
  "extra_text": "Secondary text (caption, description, or first-reply CTA) in ${lang}, or empty string"
}`;

  let res = await callGeminiJson(env, prompt, 1400, { useSearch: isTrendPlatform });
  if (!res.ok && isTrendPlatform) {
    res = await callGeminiJson(env, prompt, 1400, { useSearch: false });
  }
  if (!res.ok) return { ok: false, error: res.error };
  let bodyOut = String(res.data?.body_text || "").trim();
  if (slot.platform === "x" && (slot.format === "text" || slot.format === "video")) {
    bodyOut = clampXText(bodyOut, 268);
  } else if (slot.platform === "threads") {
    bodyOut = clampXText(bodyOut, slot.format === "text" ? 300 : 490);
  }
  return {
    ok: true,
    title: String(res.data?.title || "").trim(),
    body_text: nativeCopy(slot.platform,slot.format,bodyOut),
    extra_text: nativeCopy(slot.platform==="youtube" && ["shorts","long"].includes(slot.format)?"youtube":"reply","description",res.data?.extra_text),
  };
}

export async function computeTierPerformance(env, brandSlug) {
  await ensureCalendarTables(env);
  const norm = (s) =>
    String(s || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "")
      .slice(0, 28);

  const [vidRows, jobRows, slotRows] = await Promise.all([
    env.DB.prepare(
      `SELECT platform, video_id, title, tier, views, likes, comments, avg_watch_sec, full_watch_rate
       FROM analytics_videos WHERE brand_slug = ? ORDER BY updated_at DESC LIMIT 200`
    ).bind(brandSlug).all().catch(() => ({ results: [] })),
    env.DB.prepare(
      `SELECT job_id, topic, script_json, video_meta_json FROM jobs WHERE brand_slug = ? ORDER BY created_at DESC LIMIT 200`
    ).bind(brandSlug).all().catch(() => ({ results: [] })),
    env.DB.prepare(
      `SELECT platform, title, target_tier, job_id, external_id FROM calendar_slots
       WHERE brand_slug = ? AND target_tier != '' ORDER BY updated_at DESC LIMIT 250`
    ).bind(brandSlug).all().catch(() => ({ results: [] })),
  ]);

  const extIdToTier = new Map();
  const titleToTier = new Map();
  for (const j of jobRows?.results || []) {
    let tier = "";
    let m = {};
    try {
      m = JSON.parse(j.video_meta_json || "{}");
      if (m?.tier) tier = String(m.tier).toLowerCase();
    } catch {}
    if (!tier) continue;
    for (const ek of ["youtube_video_id", "tiktok_publish_id", "instagram_media_id", "threads_post_id"]) {
      if (m?.[ek]) extIdToTier.set(String(m[ek]).trim(), tier);
    }
    const keys = [norm(j.topic)];
    try {
      const sj = JSON.parse(j.script_json || "{}");
      if (sj?.title) keys.push(norm(sj.title));
      if (sj?.youtube_title) keys.push(norm(sj.youtube_title));
    } catch {}
    for (const k of keys) {
      if (k && !titleToTier.has(k)) titleToTier.set(k, tier);
    }
  }
  for (const sl of slotRows?.results || []) {
    const t = String(sl.target_tier || "").toLowerCase();
    if (!t) continue;
    if (sl.external_id && !extIdToTier.has(String(sl.external_id).trim())) {
      extIdToTier.set(String(sl.external_id).trim(), t);
    }
    const k = norm(sl.title);
    if (k && !titleToTier.has(k)) titleToTier.set(k, t);
  }

  const buckets = new Map();
  let matched = 0;
  for (const v of vidRows?.results || []) {
    const plat = String(v.platform || "").toLowerCase();
    if (!["youtube", "tiktok", "instagram"].includes(plat)) continue;
    const vidKey = String(v.video_id || "").trim();
    const k = norm(v.title);
    let tier = String(v.tier || "").trim().toLowerCase()
      || (vidKey ? (extIdToTier.get(vidKey) || "") : "")
      || titleToTier.get(k)
      || "";
    if (!tier && k.length >= 12) {
      for (const [tk, tv] of titleToTier.entries()) {
        if (tk.length >= 12 && (tk.includes(k.slice(0, 14)) || k.includes(tk.slice(0, 14)))) {
          tier = tv;
          break;
        }
      }
    }
    if (!tier) continue;
    matched += 1;
    const bKey = `${plat}|${tier}`;
    if (!buckets.has(bKey)) buckets.set(bKey, { platform: plat, tier, views: [], watchPcts: [] });
    const b = buckets.get(bKey);
    b.views.push(Number(v.views || 0));
    const fw = Number(v.full_watch_rate || 0);
    if (fw > 0 && fw <= 100) b.watchPcts.push(fw);
  }

  const median = (arr) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
  };

  const stats = [];
  for (const b of buckets.values()) {
    const med = median(b.views);
    const avg = Math.round(b.views.reduce((a, c) => a + c, 0) / b.views.length);
    const avgWatch = b.watchPcts.length
      ? Math.round((b.watchPcts.reduce((a, c) => a + c, 0) / b.watchPcts.length) * 10) / 10
      : null;
    stats.push({ platform: b.platform, tier: b.tier, n: b.views.length, medianViews: med, avgViews: avg, avgWatch });
  }
  stats.sort((a, b) => a.platform.localeCompare(b.platform) || b.medianViews - a.medianViews);

  // Pairwise A/B comparisons with >= 3 samples per side and >= 20% median lift
  const pairs = [
    ["t1", "t1_1"],
    ["t2", "t2_1"],
    ["t3", "t4"],
  ];
  const recommendations = [];
  for (const plat of ["tiktok", "instagram", "youtube"]) {
    for (const [a, b] of pairs) {
      const sa = stats.find((x) => x.platform === plat && x.tier === a);
      const sb = stats.find((x) => x.platform === plat && x.tier === b);
      if (!sa || !sb || sa.n < 3 || sb.n < 3) continue;
      if (sa.medianViews > 0 && sb.medianViews >= sa.medianViews * 1.2) {
        const mult = Math.round((sb.medianViews / sa.medianViews) * 10) / 10;
        recommendations.push({ platform: plat, fromTier: a, toTier: b, lift: mult, winnerMedian: sb.medianViews, loserMedian: sa.medianViews });
      } else if (sb.medianViews > 0 && sa.medianViews >= sb.medianViews * 1.2) {
        const mult = Math.round((sa.medianViews / sb.medianViews) * 10) / 10;
        recommendations.push({ platform: plat, fromTier: b, toTier: a, lift: mult, winnerMedian: sa.medianViews, loserMedian: sb.medianViews });
      }
    }
  }

  return { totalTracked: (vidRows?.results || []).length, matched, stats, recommendations };
}

export async function applyTierRecommendations(env, brandSlug, recs) {
  const tpl = await getCalendarTemplate(env, brandSlug);
  const applied = [];
  for (const r of recs || []) {
    const slot = tpl.find((x) => x.enabled && x.platform === r.platform && String(x.tier || "").toLowerCase() === r.fromTier);
    if (slot) {
      slot.tier = r.toTier;
      applied.push(r);
    }
  }
  if (applied.length > 0) {
    await saveCalendarTemplate(env, brandSlug, tpl);
    await env.DB.prepare(
      `DELETE FROM calendar_slots WHERE brand_slug = ? AND status = 'empty' AND source = 'template' AND scheduled_utc >= ?`
    ).bind(brandSlug, new Date().toISOString()).run().catch(() => {});
    await syncCalendarWindow(env, brandSlug, { force: true, skipLegacyMigrate: true });
  }
  return applied;
}

// The read and the write use the same ordered projection. A changed receipt,
// assignment, template or schedule makes the write match zero rows.
const REPACK_SNAPSHOT = `
  SELECT json_object(
    'template', (SELECT value FROM settings WHERE key = 'calendar_template_' || ?1),
    'version', (SELECT value FROM settings WHERE key = 'calendar_tpl_ver_' || ?1),
    'slots', json_group_array(json_object(
      'id', slot_id, 'at', scheduled_utc, 'platform', platform, 'format', format,
      'job', job_id, 'status', status, 'tier', tier, 'key', template_key,
      'source', source, 'sent', reminder_sent, 'updated', updated_at,
      'clean', job_id='' AND title='' AND body_text='' AND extra_text='' AND drive_url=''
        AND reminder_sent=0 AND external_id='' AND external_url='' AND publish_receipt_json='{}'
    ))
  ) AS snapshot FROM (
    SELECT cs.*, COALESCE(CASE WHEN json_valid(j.video_meta_json)
      THEN json_extract(j.video_meta_json, '$.tier') END, cs.target_tier) AS tier
    FROM calendar_slots cs LEFT JOIN jobs j ON j.job_id = cs.job_id AND j.brand_slug = cs.brand_slug
    WHERE cs.brand_slug = ?1 AND (cs.status != 'skipped' OR cs.source = 'cancelled')
    ORDER BY cs.scheduled_utc, cs.slot_id
  )`;

function dailyMedia(platform, format) {
  return isMainFeedSlot(platform, format) || (platform === "youtube" && format === "shorts")
    || (platform === "telegram" && ["photo","video","carousel"].includes(format));
}

function planRepack({ slots, template, version }, now) {
  if (Number(version || 0) !== TEMPLATE_VERSION) throw new Error("Refresh calendar before repacking");
  const tpl = template ? JSON.parse(template) : DEFAULT_TEMPLATE;
  if (!Array.isArray(tpl) || !tpl.length) throw new Error("Invalid calendar template");
  const today = getKyivParts(now).ymd;
  const nowIso = now.toISOString();
  const kyivStart = kyivYmdTimeToUtcIso(today, "00:00");
  const firstDow = getKyivParts(now).dow;
  const pending = [];
  const pairs = new Set();
  const mainDays = new Set();
  const times = new Set();
  const jobDays = new Set();
  const blockedKeys = new Set();
  const changes = [];
  const auto = (p) => p === "telegram" || p === "threads";

  function reserve(s, ymd, at) {
    times.add(`${s.platform}|${at}`);
    if (dailyMedia(s.platform, s.format)) mainDays.add(`${s.platform}|${ymd}`);
    if (s.job && !auto(s.platform)) jobDays.add(`${s.job}|${ymd}`);
  }

  for (const s of slots) {
    if (s.status === "empty" && s.source === "template" && s.clean) continue;
    if (s.source === "cancelled") {
      if (s.key) blockedKeys.add(s.key);
      times.add(`${s.platform}|${s.at}`);
      continue;
    }
    const movable = ["ready", "draft"].includes(s.status) && !s.sent && s.source !== "yt_l1_crosspost";
    if (movable) pending.push(s);
    else {
      if (s.job) pairs.add(`${s.job}|${s.platform}`);
      if (s.at >= kyivStart) reserve(s, getKyivParts(new Date(s.at)).ymd, s.at);
    }
  }

  const waveTimeFor = (plat, fmt) => {
    const p = String(plat || "").toLowerCase();
    const f = String(fmt || "").toLowerCase();
    if (p === "tiktok") return "19:25";
    if (p === "instagram") return f === "stories" ? "19:45" : "19:30";
    if (p === "youtube") return f === "shorts" ? "19:35" : "19:40";
    if (p === "x") return "19:40";
    if (p === "telegram") return f === "video" ? "19:30" : dailyMedia(p, f) ? "19:15" : "19:00";
    if (p === "threads") return "20:30";
    return "19:30";
  };

  const candidates = new Map();
  function choices(s) {
    const kind = `${s.platform}|${s.format}`;
    if (candidates.has(kind)) return candidates.get(kind);
    const matches = tpl.filter(x => x.platform === s.platform && x.format === s.format);
    const options = [];
    const demand = pending.filter(x => x.platform === s.platform).length;
    const weekly = matches.length ? new Set(matches.filter(x => x.enabled).map(x => x.dow)).size : 7;
    const horizon = Math.min(730, Math.max(46, Math.ceil(demand * 7 / (weekly || 1)) + 21));
    for (let day = 0; day < horizon; day++) {
      const dow = (firstDow - 1 + day) % 7 + 1;
      const ymd = addDaysYmd(today, day);
      const items = matches.length ? matches.filter(x => x.enabled && x.dow === dow)
        : [{ time: waveTimeFor(s.platform, s.format) }];
      for (const item of items) {
        const at = kyivYmdTimeToUtcIso(ymd, item.time);
        const key = `${ymd}|${kind}|${item.time}`;
        if (at > nowIso && !blockedKeys.has(key)) {
          options.push({ ymd, at, key, day, tier: resolveTemplateTier(item.tier || "t0", ymd) });
        }
      }
    }
    options.sort((a, b) => a.at.localeCompare(b.at));
    candidates.set(kind, options);
    return options;
  }

  // Allocate platforms in a stable order, keeping chronological order within each.
  const order = ["tiktok","instagram","youtube","telegram","threads","x"];
  pending.sort((a,b) => order.indexOf(a.platform) - order.indexOf(b.platform));
  let moved = 0;
  for (const s of pending) {
    // A collision requires review. Neither the title nor a job id authorizes deletion.
    const pair = `${s.job}|${s.platform}`;
    if (s.job && pairs.has(pair)) throw new Error("Ambiguous job and platform");
    if (s.job) pairs.add(pair);
    const available = choices(s).filter(x =>
      !times.has(`${s.platform}|${x.at}`) &&
      !(dailyMedia(s.platform, s.format) && mainDays.has(`${s.platform}|${x.ymd}`)) &&
      !(s.job && !auto(s.platform) && jobDays.has(`${s.job}|${x.ymd}`))
    );
    const dest = available[0]?.at === s.at ? available[0]
      : available.find(x => x.day < 7 && x.tier === s.tier) || available[0];
    if (!dest) throw new Error("No free calendar occurrence");
    reserve(s, dest.ymd, dest.at);
    if (dest.at !== s.at) moved++;
    if (dest.at !== s.at || dest.key !== s.key) changes.push({ id: s.id, at: dest.at, key: dest.key });
  }

  for (const s of slots) {
    if (s.status !== "empty" || s.source !== "template" || !s.clean || s.at < kyivStart) continue;
    if (times.has(`${s.platform}|${s.at}`) || (dailyMedia(s.platform, s.format) &&
        mainDays.has(`${s.platform}|${getKyivParts(new Date(s.at)).ymd}`))) {
      changes.push({ id: s.id, retire: true });
    }
  }
  return { changes, moved, keptPublished: slots.filter(s => s.status === "published").length };
}

export async function repackUnpublishedCalendar(env, brandSlug, revision = null) {
  await ensureCalendarTables(env);
  const row = await env.DB.prepare(REPACK_SNAPSHOT).bind(brandSlug).first();
  if (!row?.snapshot) throw new Error("Incomplete calendar snapshot");
  const { changes, moved, keptPublished } = planRepack(JSON.parse(row.snapshot), new Date());
  if (revision !== null && revision !== await templateRevision(brandSlug, [row.snapshot, changes])) {
    throw new Error("Calendar preview expired");
  }
  if (changes.length) {
    // One SQLite statement, including the optimistic check. No filled row is
    // removed or recreated. Only conflicting empty placeholders are retired.
    const result = await env.DB.prepare(`
      UPDATE calendar_slots AS cs SET
        scheduled_utc = COALESCE(json_extract(plan.value, '$.at'), cs.scheduled_utc),
        template_key = COALESCE(json_extract(plan.value, '$.key'), ''),
        status = CASE WHEN json_extract(plan.value, '$.retire') THEN 'skipped' ELSE cs.status END,
        updated_at = datetime('now')
      FROM json_each(?2) AS plan
      WHERE cs.brand_slug = ?1 AND cs.slot_id = json_extract(plan.value, '$.id')
        AND (${REPACK_SNAPSHOT}) = ?3
    `).bind(brandSlug, JSON.stringify(changes), row.snapshot).run();
    if (result.meta?.changes !== changes.length) throw new Error("Calendar changed while repacking");
    _lastSyncTs.delete(brandSlug);
  }
  return { moved, keptPublished };
}

function slotAction(action, id, back) {
  const base = `${action}:${id}`;
  const data = `${base}|${back}`;
  return new TextEncoder().encode(data).length <= 64 ? data : base;
}

function slotLocation(arg) {
  const [id, from] = String(arg).split("|");
  const back = /^(today|week|gaps|later|p_[a-z]+)~\d{1,6}$/.test(from) ? from : "today";
  return { id, back };
}

// Keep the Telegram callback under 64 bytes and reject stale keyboards.
async function templateRevision(brandSlug, tpl) {
  const data = new TextEncoder().encode(JSON.stringify([brandSlug, tpl]));
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash, 0, 8), b => b.toString(16).padStart(2, "0")).join("");
}

async function toggleCurrentTemplate(env, brandSlug, id, day, revision) {
  if (!revision) return null;
  const key = `calendar_template_${brandSlug}`;
  const versionKey = `calendar_tpl_ver_${brandSlug}`;
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  const tpl = row ? JSON.parse(row.value) : DEFAULT_TEMPLATE.map(x => ({ ...x }));
  if (!Array.isArray(tpl) || revision !== await templateRevision(brandSlug, tpl)) return null;
  const target = tpl.find(x => x.id === id && x.dow === Number(day));
  if (!target) return null;
  target.enabled = !target.enabled;
  const result = await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at)
     SELECT ?, ?, datetime('now') WHERE (SELECT value FROM settings WHERE key = ?) = ?
       AND (SELECT value FROM settings WHERE key = ?) IS ?
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(key, JSON.stringify(tpl), versionKey, String(TEMPLATE_VERSION), key, row?.value ?? null).run();
  if (result?.meta?.changes!==1) return null;
  _lastSyncTs.delete(brandSlug);
  const now=new Date();
  await materializeWindows(env,brandSlug,tpl,getKyivParts(now).ymd,now.getTime(),now.toISOString(),target);
  return target;
}

export async function sendCalendarView(env, chatId, tab = "today", editMsgId = null) {
  const lang = await getUiLang(env);
  const brandSlug = await getActiveBrand(env);


  const now = new Date();
  const todayYmd = getKyivParts(now).ymd;
  const startTodayUtc = kyivYmdTimeToUtcIso(todayYmd, "00:00");

  let text = "";
  const kb = [];

  const platformKey = /^(?:p_|schedule_)([a-z]+)(?:~[0-9]{1,6})?$/.exec(String(tab))?.[1];
  const platform = Object.hasOwn(PLATFORMS,platformKey) ? platformKey : null;
  if (tab === "channels") {
    const until = kyivYmdTimeToUtcIso(addDaysYmd(todayYmd,7),"00:00");
    const counts = await env.DB.prepare(
      `SELECT platform, COUNT(*) AS total, SUM(CASE WHEN scheduled_utc >= ? AND (${GAP_SQL}) THEN 1 ELSE 0 END) AS gaps
       FROM calendar_slots WHERE brand_slug=? AND scheduled_utc>=? AND scheduled_utc<? AND status!='skipped' GROUP BY platform`
    ).bind(now.toISOString(),brandSlug,startTodayUtc,until).all();
    text = t(lang,"cal_channels_hint");
    for (const [key,p] of Object.entries(PLATFORMS)) {
      const row = counts.results.find(x=>x.platform===key);
      kb.push([{text:p.icon+" "+p.name+" · "+(row?.total||0)+(row?.gaps?" · 🔴 "+row.gaps:""),callback_data:"cal_view:p_"+key},
        {text:"⚙️ "+p.short,callback_data:"cal_view:schedule_"+key}]);
    }
  } else if (platform && tab.startsWith("schedule_")) {
    const tpl = await getCalendarTemplate(env,brandSlug);
    const revision = await templateRevision(brandSlug,tpl);
    const items = tpl.filter(x=>x.platform===platform).sort((a,b)=>a.dow-b.dow || a.time.localeCompare(b.time));
    text = "<b>"+PLATFORMS[platform].name+"</b>\n"+t(lang,"cal_channels_edit");
    for (const item of items) {
      const data = `cal_tpl_toggle:${item.id}|${item.dow}|${revision}|p`;
      if (new TextEncoder().encode(data).length>64) continue;
      kb.push([{text:(item.enabled?"✅ ":"⬜ ")+DOW_LABELS[item.dow]+" "+item.time+" · "+formatSlotTag(platform,item.format,item.tier),
        callback_data:data}]);
    }
    if (!items.length) text+="\n"+t(lang,"cal_no_slots");
    kb.push([{text:t(lang,"cal_btn_open_7d"),callback_data:"cal_view:p_"+platform}]);
  } else if (tab === "grid" || String(tab).startsWith("grid_")) {
    const tpl = await getCalendarTemplate(env, brandSlug);
    const revision = await templateRevision(brandSlug, tpl);
    const selDow = String(tab).startsWith("grid_") ? Number(String(tab).slice(5)) : 0;
    if (selDow >= 1 && selDow <= 7) {
      const dayItems = tpl.filter((x) => x.dow === selDow).sort((a, b) => String(a.time).localeCompare(String(b.time)));
      const lines = [
        t(lang, "cal_grid_day_hdr", { day: DOW_LABELS[selDow], brand: escapeHtml(brandSlug) }),
        t(lang, "cal_grid_day_hint"),
        "",
        ...dayItems.map((x) => `${x.enabled ? "✅" : "⬜"} <b>${x.time}</b> · ${formatSlotTag(x.platform, x.format, x.tier || "")}`),
      ];
      text = lines.join("\n");
      for (let i = 0; i < dayItems.length; i += 2) {
        const row = [];
        for (const item of dayItems.slice(i, i + 2)) {
          const p = PLATFORMS[item.platform] || { short: item.platform };
          const f = FORMAT_LABELS[item.format] || item.format;
          row.push({
            text: `${item.enabled ? "✅" : "⬜"} ${item.time} ${p.short} ${f}`,
            callback_data: `cal_tpl_toggle:${item.id}|${selDow}|${revision}`,
          });
        }
        kb.push(row);
      }
      kb.push([{ text: t(lang, "cal_btn_all_days"), callback_data: "cal_view:grid" }]);
    } else {
      const lines = [
        t(lang, "cal_grid_week_hdr", { brand: escapeHtml(brandSlug) }),
        t(lang, "cal_grid_week_hint"),
        "",
      ];
      for (let d = 1; d <= 7; d++) {
        const dayItems = tpl.filter((x) => x.dow === d);
        if (!dayItems.length) continue;
        const enabledCnt = dayItems.filter((x) => x.enabled).length;
        const summary = dayItems
          .filter((x) => x.enabled)
          .sort((a, b) => String(a.time).localeCompare(String(b.time)))
          .map((x) => `${x.time} ${PLATFORMS[x.platform]?.short || x.platform}`)
          .join(" · ");
        lines.push(`<b>${DOW_LABELS[d]} (${enabledCnt}/${dayItems.length}):</b> ${summary || t(lang, "cal_off")}`);
      }
      text = lines.join("\n");
      kb.push([
        { text: t(lang, "cal_btn_autotime"), callback_data: "cal_autotime:preview" },
        { text: t(lang, "cal_btn_tierstats"), callback_data: "cal_tierstats:preview" },
      ]);
      kb.push([{ text: t(lang, "cal_btn_repack"), callback_data: "cal_repack:preview" }]);
      const dayBtn = (d) => {
        const on = tpl.filter((x) => x.dow === d && x.enabled).length;
        return { text: `${DOW_LABELS[d]} (${on})`, callback_data: `cal_view:grid_${d}` };
      };
      kb.push([dayBtn(1), dayBtn(2), dayBtn(3), dayBtn(4)]);
      kb.push([dayBtn(5), dayBtn(6), dayBtn(7)]);
    }
  } else {
    const match = /^(today|week|gaps|later|p_[a-z]+)(?:~(\d{1,6}))?$/.exec(String(tab));
    tab = match && (!match[1].startsWith("p_") || platform) ? match[1] : "today";
    const pageSize = 8;
    const weekEnd = kyivYmdTimeToUtcIso(addDaysYmd(todayYmd, 7), "00:00");
    const end = tab === "today" ? kyivYmdTimeToUtcIso(addDaysYmd(todayYmd, 1), "00:00") : weekEnd;
    const range = tab === "later"
      ? "scheduled_utc >= ? AND status != 'empty'"
      : "scheduled_utc >= ? AND scheduled_utc < ?";
    const where = `brand_slug = ? AND status != 'skipped' AND ${range}` +
      (tab === "gaps" ? ` AND ${GAP_SQL}` : "") + (platform ? " AND platform=?" : "");
    const args = tab === "later" ? [brandSlug, weekEnd] : [brandSlug, tab === "gaps" ? now.toISOString() : startTodayUtc, end];
    if (platform) args.push(platform);
    const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM calendar_slots WHERE ${where}`).bind(...args).first();
    const pages = Math.max(1, Math.ceil(count.n / pageSize));
    const page = Math.min(Number(match?.[2] || 0), pages - 1);
    const rows = await env.DB.prepare(
      `SELECT slot_id, scheduled_utc, status, platform, format, title, target_tier, publish_receipt_json, ${AUTO_TEXT_SQL} AS auto_text
       FROM calendar_slots WHERE ${where}
       ORDER BY scheduled_utc, slot_id LIMIT ? OFFSET ?`
    ).bind(...args, pageSize, page * pageSize).all();
    const visible = rows.results;
    const header = platform ? PLATFORMS[platform].name+" · "+t(lang,"cal_week_hdr",{n:count.n}) : tab === "today"
      ? t(lang, "cal_today_hdr", { dow: getKyivParts(now).dowLabel, ddmm: getKyivParts(now).ddmm })
      : t(lang, `cal_${tab}_hdr`, { n: count.n });
    const lines = [header + (pages > 1 ? ` · ${page + 1}/${pages}` : ""), ""];
    if (!visible.length) lines.push(t(lang, tab === "gaps" ? "cal_all_filled" : "cal_no_slots"));
    let lastDay = "";
    let buttons = [];
    let showDeliveryLegend = false;
    for (const [index, s] of visible.entries()) {
      const kp = getKyivParts(new Date(s.scheduled_utc));
      if (tab !== "today" && kp.ymd !== lastDay) {
        if (lastDay) lines.push("");
        lines.push(`<b>${kp.dowLabel} ${kp.ddmm}</b>`);
        lastDay = kp.ymd;
      }
      const tag = formatSlotTag(s.platform, s.format, s.target_tier || "");
      const waiting = waitingForText(s, now.getTime());
      const title = waiting ? t(lang, "cal_auto_text")
        : s.title ? escapeHtml(trimShort(s.title.replace(/\s+/g, " "), 34))
        : t(lang, s.status === "draft" ? "cal_draft_lbl" : "cal_empty_lbl");
      const pos = index + 1;
      const icon = waiting ? "🔵" : s.status === "published" && slotReceipt(s).confirmed_by === "owner" ? "✅✋" : statusIcon(s.status, slotReceipt(s));
      if (s.status === "dispatched" && icon !== "⏳") showDeliveryLegend = true;
      lines.push(`${pos}. ${icon} <b>${kp.hhmm}</b> · ${tag} — ${title}`);
      const name = PLATFORMS[s.platform]?.short || s.platform;
      buttons.push({
        text: `${pos}. ${icon} ${kp.hhmm} ${name}`,
        callback_data: slotAction("cal_open", s.slot_id, `${tab}~${page}`),
      });
      if (buttons.length === 2) {
        kb.push(buttons);
        buttons = [];
      }
    }
    if (buttons.length) kb.push(buttons);
    if (visible.length) lines.push("", t(lang, "cal_legend"));
    if (showDeliveryLegend) lines.push(t(lang, "cal_delivery_legend"));
    text = lines.join("\n");
    const nav = [];
    if (page > 0) nav.push({ text: `‹ ${page}/${pages}`, callback_data: `cal_view:${tab}~${page - 1}` });
    if (page + 1 < pages) nav.push({ text: `${page + 2}/${pages} ›`, callback_data: `cal_view:${tab}~${page + 1}` });
    if (nav.length) kb.push(nav);
    if (tab === "week") {
      const later = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM calendar_slots WHERE brand_slug = ? AND scheduled_utc >= ? AND status NOT IN ('skipped','empty')`
      ).bind(brandSlug, weekEnd).first();
      if (later.n) kb.push([{ text: t(lang, "cal_later", { n: later.n }), callback_data: "cal_view:later" }]);
    }
    const gap = visible.find(s => !s.auto_text && Date.parse(s.scheduled_utc) >= now.getTime() &&
      (s.status === "empty" || s.status === "draft"));
    if (gap) kb.push([{ text: t(lang, "cal_btn_fill_next"), callback_data: slotAction("cal_open", gap.slot_id, `${tab}~${page}`) }]);
  }

  const controls=[{text:t(lang,"cal_check"),callback_data:"cal_check:0"}];
  if (tab!=="channels") controls.unshift({text:t(lang,"cal_channels"),callback_data:"cal_view:channels"});
  if (platform && tab.startsWith("p_")) kb.push([{text:t(lang,"cal_nav_grid")+" · "+PLATFORMS[platform].name,callback_data:"cal_view:schedule_"+platform}]);
  kb.push(controls);
  if (["today","week","gaps","channels"].includes(tab)) kb.push([{text:t(lang,"cal_plan"),callback_data:"cal_plan:0"}]);
  // Navigation bar
  kb.push([
    { text: tab === "today" ? `• ${t(lang, "cal_nav_today")} •` : t(lang, "cal_nav_today"), callback_data: "cal_view:today" },
    { text: tab === "week" ? `• ${t(lang, "cal_nav_week")} •` : t(lang, "cal_nav_week"), callback_data: "cal_view:week" },
    { text: tab === "gaps" ? `• ${t(lang, "cal_nav_gaps")} •` : t(lang, "cal_nav_gaps"), callback_data: "cal_view:gaps" },
  ]);
  kb.push([
    { text: t(lang, "cal_nav_add"), callback_data: "cal_add:start" },
    { text: (tab === "grid" || String(tab).startsWith("grid_")) ? `• ${t(lang, "cal_nav_grid")} •` : t(lang, "cal_nav_grid"), callback_data: "cal_view:grid" },
  ]);

  const payload = {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: kb },
  };
  if (editMsgId) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageText", { ...payload, message_id: editMsgId });
  } else {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", payload);
  }
}

export function slotReceipt(slot) {
  try {
    return JSON.parse(slot?.publish_receipt_json || "{}") || {};
  } catch {
    return {};
  }
}

function canDispatchSlot(slot) {
  if (slot?.external_id || slot?.external_url) return false;
  return slot?.status === "ready" ||
    (slot?.status === "dispatched" && slotReceipt(slot).confirmed_status === "failed");
}

function deliveryLabel(receipt) {
  if(receipt.stage==="backoff") return "cal_backoff";
  if(receipt.mode==="retry_exhausted") return "cal_retry_exhausted";
  if(receipt.mode==="retry_changed") return "cal_retry_changed";
  if (receipt.confirmed_status === "failed") return "cal_st_failed";
  if (receipt.confirmed_status !== "manual_required") return "cal_st_dispatched";
  switch (receipt.mode) {
    case "processing": return "cal_st_processing";
    case "inbox": return "cal_st_inbox";
    case "possible_duplicate": return "cal_st_match";
    case "unconfirmed": return "cal_st_check";
    default: return "cal_st_manual";
  }
}

// A reminder flag can change immediately after Telegram receives a keyboard.
// Only bind fields identifying the actual material and delivery state.
const actionFields = ["brand_slug","status","scheduled_utc","platform","format","job_id",
  "target_tier","title","body_text","extra_text","drive_url","publish_receipt_json","external_id"];
const actionValues = row => actionFields.map(k => row[k] ?? null);
const sameSlot = actionFields.map(k => k + " IS ?").join(" AND ");
export async function slotButtonId(row) {
  return row.slot_id + "!" + await templateRevision(row.brand_slug, [row.slot_id,...actionValues(row)]);
}

async function sendSlotCard(env, chatId, slotId, editMsgId = null, back = "today") {
  const lang = await getUiLang(env);
  const s = await env.DB.prepare(`SELECT *, ${AUTO_TEXT_SQL} AS auto_text FROM calendar_slots WHERE slot_id = ? AND brand_slug = ?`).bind(slotId, await getActiveBrand(env)).first();
  if (!s) {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "cal_slot_missing"));
    return;
  }
  const stMap = {
    empty: waitingForText(s, Date.now()) ? "🔵 " + t(lang, "cal_auto_text") : t(lang, "cal_st_empty"),
    draft: s.format === "text" || s.format === "post" ? "🟡 " + t(lang, "cal_draft_lbl") : t(lang, "cal_st_draft"),
    ready: t(lang, "cal_st_ready"),
    dispatched: t(lang, deliveryLabel(slotReceipt(s))),
    publishing: t(lang, "cal_st_publishing"),
    published: t(lang, slotReceipt(s).confirmed_by === "owner" ? "cal_owner_done" : s.external_id ? "cal_api_done" : "cal_st_published"),
    skipped: t(lang, "cal_st_skipped"),
  };
  const lines = [
    `<b>${formatSlotTag(s.platform, s.format, s.target_tier || "")}</b>`,
    `📅 <b>${escapeHtml(formatKyivLabel(s.scheduled_utc))}</b>`,
    t(lang, "cal_status_lbl", { st: stMap[s.status] || s.status }),
  ];
  if (s.title) lines.push(t(lang, "cal_topic_lbl", { title: escapeHtml(s.title) }));
  const sourceNote = threadsSourceNote(s, lang);
  if (sourceNote) lines.push(escapeHtml(sourceNote));
  if (s.drive_url) lines.push(t(lang, "cal_open_drive", { url: escapeHtml(s.drive_url) }));
  if (s.body_text) {
    if (s.platform === "telegram" && s.format === "post") {
      lines.push("", t(lang, "cal_tg_preview_hdr"), sanitizeTelegramHtml(nativeCopy(s.platform,s.format,s.body_text).slice(0, 1800)));
    } else {
      lines.push("", t(lang, "cal_body_copy_hdr"), `<code>${escapeHtml(nativeCopy(s.platform,s.format,s.body_text).slice(0, 1400))}</code>`);
    }
  }
  if (s.extra_text) {
    const exTitle = (s.platform === "telegram" && s.format === "post")
      ? t(lang, "cal_photo_theme_hdr")
      : t(lang, "cal_extra_copy_hdr");
    lines.push("", `<b>${exTitle}</b>`, `<code>${escapeHtml(nativeCopy(s.platform==="youtube"?"youtube":"reply","description",s.extra_text).slice(0, 800))}</code>`);
  }

  const kb = [];
  if (s.status === "empty") {
    const tTier = String(s.target_tier || "").toLowerCase();
    const tLabel = tTier ? prettyTier(tTier) : "";
    const sigTier = isStaticTier(tTier) ? "t1" : isCarouselTier(tTier) ? "t2" : (tTier === "t5" ? "t5" : tTier === "t4" ? "t4" : "t3");
    if (tTier === "t0" || s.format === "stories" || s.format === "text" || (s.platform === "telegram" && s.format === "post")) {
      const genLbl = s.format === "stories" ? t(lang, "cal_btn_gen_story") : t(lang, "cal_btn_gen_post");
      kb.push([{ text: genLbl, callback_data: `cal_gen:${await slotButtonId(s)}` }]);
    } else if (isCarouselTier(tTier) || s.format === "carousel") {
      kb.push([{ text: t(lang, "cal_btn_from_vault", { tier: tLabel || "T2" }), callback_data: `cal_pick_vid:${s.slot_id}` }]);
      kb.push([{ text: t(lang, "cal_btn_new_car", { tier: tLabel || "T2" }), callback_data: `discover_signals:3|${sigTier}` }]);
    } else if (isStaticTier(tTier) || s.format === "photo" || s.format === "image") {
      kb.push([{ text: t(lang, "cal_btn_from_vault", { tier: tLabel || "T1" }), callback_data: `cal_pick_vid:${s.slot_id}` }]);
      kb.push([{ text: t(lang, "cal_btn_new_card", { tier: tLabel || "T1" }), callback_data: `discover_signals:3|${sigTier}` }]);
    } else {
      kb.push([{ text: t(lang, "cal_btn_from_vault", { tier: tLabel || "T3–T5" }), callback_data: `cal_pick_vid:${s.slot_id}` }]);
      kb.push([{ text: t(lang, "cal_btn_new_vid", { tier: tLabel || "T3–T5" }), callback_data: `discover_signals:3|${sigTier}` }]);
    }
  } else if (s.status === "draft") {
    kb.push([
      { text: t(lang, "cal_btn_vis_ready"), callback_data: `cal_ready:${await slotButtonId(s)}` },
    ]);
    kb.push([
      { text: t(lang, "cal_btn_regen"), callback_data: `cal_gen:${await slotButtonId(s)}` },
      { text: t(lang, "cal_btn_already_pub"), callback_data: `cal_done:${await slotButtonId(s)}` },
    ]);
  } else if (s.status === "ready" || s.status === "dispatched") {
    const isDispatched = s.status === "dispatched";
    const igModeCard = s.platform === "instagram"
      ? await env.DB.prepare(`SELECT value FROM settings WHERE key = 'ig_publish_mode'`).first().catch(() => null)
      : null;
    const igCardAuto = String(igModeCard?.value || "").trim().toLowerCase() === "auto";
    const igCardEligible = (igCardAuto || isDispatched) && !isStaticTier(s.target_tier) && (s.format === "carousel" || s.format === "post" || (s.format === "reels" && s.job_id));
    const ttCardEligible = s.platform === "tiktok" && s.format === "video" && Boolean(s.job_id) && !isCarouselTier(s.target_tier) && !isStaticTier(s.target_tier);
    const ytCardEligible = s.platform === "youtube" && (s.format === "shorts" || s.format === "long") && Boolean(s.job_id) && !isStaticTier(s.target_tier) && !isCarouselTier(s.target_tier);
    const tgCardEligible = s.platform === "telegram" && (Boolean(s.body_text) || (s.format === "video" && Boolean(s.job_id)));
    const thCardEligible = s.platform === "threads" && Boolean(s.body_text);
    if (canDispatchSlot(s) && (thCardEligible || tgCardEligible || igCardEligible || ttCardEligible || ytCardEligible)) {
      const pLblMap = { threads: "Threads", instagram: "Instagram", telegram: "Telegram", tiktok: "TikTok", youtube: "YouTube" };
      const pLbl = pLblMap[s.platform] || s.platform;
      const btnKey = isDispatched ? "cal_btn_retry_pub" : "cal_btn_pub_to";
      kb.push([
        { text: t(lang, btnKey, { plat: pLbl }), callback_data: `cal_pub_now:${await slotButtonId(s)}` },
      ]);
    }
    // Inbox processing may finish after polling ends. Keep explicit owner confirmation available.
    const verify = isDispatched && ["processing", "possible_duplicate", "unconfirmed"].includes(slotReceipt(s).mode);
    if(isDispatched && slotReceipt(s).stage==="backoff") kb.push([{text:t(lang,"cal_btn_verified"),callback_data:`cal_done:${await slotButtonId(s)}`}]);
    else kb.push([
      { text: t(lang, verify ? "cal_btn_verified" : "cal_btn_done"), callback_data: `cal_done:${await slotButtonId(s)}` },
      { text: t(lang, "cal_btn_snooze"), callback_data: `cal_snooze:${await slotButtonId(s)}` },
    ]);
    if (!isDispatched && !isVideoFormat(s.platform, s.format)) {
      kb.push([{ text: t(lang, "cal_btn_regen_txt"), callback_data: `cal_gen:${await slotButtonId(s)}` }]);
    }
  }
  const canDelete = ["empty", "ready", "draft"].includes(s.status);
  kb.push([
    ...(canDelete ? [{ text: t(lang, "cal_btn_del_slot"), callback_data: slotAction("cal_del", await slotButtonId(s), back) }] : []),
    { text: t(lang, "cal_btn_back_cal"), callback_data: `cal_view:${back}` },
  ]);

  const payload = {
    chat_id: chatId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: kb },
  };
  if (editMsgId) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageText", { ...payload, message_id: editMsgId });
  } else {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", payload);
  }
}

// A gateway error or disconnect can occur after GitHub has started the run.
// Keep the existing claim for the authenticated callback or the 45-minute review.
function completePublicSlides(meta) {
  const urls = meta.public_urls_4x5;
  return Array.isArray(urls) && urls.length >= 2 && urls.length <= 10 &&
    urls.every(u => typeof u === "string" && /^https:\/\/[^\s]+$/.test(u)) &&
    new Set(urls).size === urls.length && (meta.slide_count == null || meta.slide_count === urls.length) &&
    (!meta.carousel_file_ids?.length || meta.carousel_file_ids.length === urls.length);
}

// Reserve before dispatch. A timeout could mean GitHub already started the runner.
async function stageInstagram(env, s, from) {
  const receipt = JSON.stringify({platform:"instagram", mode:"ig_slides", stage:"dispatched",
    dispatched_at:new Date().toISOString()});
  const claim = await env.DB.prepare(
    `UPDATE calendar_slots SET status='dispatched', reminder_sent=1, publish_receipt_json=?, updated_at=datetime('now')
     WHERE slot_id=? AND job_id=? AND brand_slug=? AND scheduled_utc=? AND status=? AND publish_receipt_json=?
     AND coalesce(external_id,'')=''`
  ).bind(receipt,s.slot_id,s.job_id,s.brand_slug,s.scheduled_utc,from,s.publish_receipt_json).run();
  if (claim.meta?.changes !== 1) return true;
  const result = await dispatchWorkflow(env,PUBLISH_WORKFLOW,{
    job_id:s.job_id, only:"instagram", slot_id:s.slot_id
  }).catch(()=>null);
  if (!dispatchRejected(result)) return true;
  if(from==="ready" && await deferRejected(env,s,result,"auto",receipt)) return true;
  const reset = await env.DB.prepare(
    `UPDATE calendar_slots SET status=?, reminder_sent=?, publish_receipt_json=?
     WHERE slot_id=? AND status='dispatched' AND publish_receipt_json=?`
  ).bind(s.status,s.reminder_sent,s.publish_receipt_json,s.slot_id,receipt).run();
  return reset.meta?.changes !== 1;
}

// Only a rejected scheduled workflow may enter this queue. A timeout or 5xx
// may already have started Stage 2. Never replay those requests.
const retrySettings = {youtube:"youtube_privacy",telegram:"tg_publish_mode",instagram:"ig_publish_mode",tiktok:"tiktok_publish_mode"};
const retryRevision = (s,j) => templateRevision(s.brand_slug,[s.slot_id,s.job_id,s.platform,s.format,s.target_tier,
  s.scheduled_utc,s.title,s.body_text,s.extra_text,s.drive_url,j.status,j.video_meta_json,j.script_json]);

async function deferRejected(env,s,result,mode,expected=s.publish_receipt_json){
  if(result?.status!==429 || !mode || !s.job_id || s.external_id || s.external_url) return false;
  const now=Date.now(), due=now+Math.max(60000,result.retryMs||0);
  const tooLate=!Number.isFinite(due) || due>Date.parse(s.scheduled_utc)+25*60000;
  const j=s.dispatchSnapshot;
  const receipt=tooLate||!j ? JSON.stringify({mode:"retry_exhausted",confirmed_status:"manual_required"}) : JSON.stringify({stage:"backoff",reason:"github_429",due,mode,revision:await retryRevision(s,j)});
  await env.DB.prepare(`UPDATE calendar_slots SET status='dispatched',reminder_sent=?,
    publish_receipt_json=?,updated_at=datetime('now') WHERE slot_id=? AND brand_slug=? AND job_id=?
    AND scheduled_utc=? AND status=? AND publish_receipt_json=? AND external_id='' AND external_url=''`)
    .bind(tooLate||!j?0:1,receipt,s.slot_id,s.brand_slug,s.job_id,s.scheduled_utc,expected===s.publish_receipt_json?"publishing":"dispatched",expected).run();
  // A competing update owns the result. Never roll it back.
  return true;
}

async function resumeRejected(env,brand,now){
  const rows=await env.DB.prepare(`SELECT c.*,j.status AS job_status,j.video_meta_json,j.script_json
    FROM calendar_slots c LEFT JOIN jobs j ON j.job_id=c.job_id AND j.brand_slug=c.brand_slug
    WHERE c.brand_slug=? AND c.status='dispatched'
    AND CASE WHEN json_valid(c.publish_receipt_json) THEN
      json_extract(c.publish_receipt_json,'$.stage')='backoff' AND json_extract(c.publish_receipt_json,'$.due')<=? ELSE 0 END
    ORDER BY c.scheduled_utc LIMIT 5`).bind(brand,now).all();
  for(const s of rows.results){
    const r=slotReceipt(s),setting=retrySettings[s.platform];
    const meta=queueJson(s.video_meta_json);
    const slides=s.platform==="instagram" && s.format==="carousel";
    const photo=s.platform==="tiktok" && ["photo","carousel"].includes(s.format);
    const mode=setting && await env.DB.prepare("SELECT lower(trim(value)) AS value FROM settings WHERE key=?").bind(setting).first();
    const externalKey={youtube:"youtube_video_id",tiktok:"tiktok_publish_id",instagram:"instagram_media_id",telegram:"telegram_message_id"}[s.platform];
    const valid=externalKey && !meta[externalKey] && mode?.value===r.mode && r.reason==="github_429" && env.GH_DISPATCH_TOKEN &&
      now<=Date.parse(s.scheduled_utc)+30*60000 && !s.external_id && !s.external_url &&
      ["scheduled","vaulted","approved"].includes(s.job_status) &&
      (!slides || (igSlidesEligible(env,meta)&&!meta.instagram_media_id)) &&
      (!photo || (photoEligible(env,meta,s.format)&&!meta.tiktok_photo_inbox_confirmed)) &&
      r.revision===await retryRevision(s,{...s,status:s.job_status});
    const stop=async (expected,reason)=>env.DB.prepare(`UPDATE calendar_slots SET reminder_sent=0,
      publish_receipt_json=?,updated_at=datetime('now') WHERE slot_id=? AND brand_slug=? AND job_id=?
      AND status='dispatched' AND publish_receipt_json=?`)
      .bind(JSON.stringify({mode:reason,confirmed_status:"manual_required"}),s.slot_id,brand,s.job_id,expected).run();
    if(!valid){ await stop(s.publish_receipt_json,"retry_changed"); continue; }
    const receipt=JSON.stringify({platform:s.platform,stage:"dispatched",dispatched_at:new Date(now).toISOString(),
      mode:slides?"ig_slides":photo?"photo_inbox":s.platform==="tiktok"?r.mode:undefined,
      privacy:s.platform==="youtube"?r.mode:undefined,retry:1});
    const claim=await env.DB.prepare(`UPDATE calendar_slots SET publish_receipt_json=?,updated_at=datetime('now')
      WHERE slot_id=? AND brand_slug=? AND job_id=? AND scheduled_utc=? AND status='dispatched'
      AND publish_receipt_json=? AND external_id='' AND external_url='' AND platform=? AND format=? AND target_tier=?
      AND title=? AND body_text=? AND extra_text=? AND drive_url=?
      AND EXISTS(SELECT 1 FROM settings WHERE key=? AND lower(trim(value))=?)
      AND EXISTS(SELECT 1 FROM jobs WHERE job_id=? AND brand_slug=? AND status=? AND video_meta_json IS ? AND script_json IS ?)`)
      .bind(receipt,s.slot_id,brand,s.job_id,s.scheduled_utc,s.publish_receipt_json,s.platform,s.format,s.target_tier,
        s.title,s.body_text,s.extra_text,s.drive_url,setting,r.mode,s.job_id,brand,s.job_status,s.video_meta_json,s.script_json).run();
    if(!claim.meta?.changes) continue;
    const result=await dispatchWorkflow(env,PUBLISH_WORKFLOW,{job_id:s.job_id,only:s.platform,slot_id:s.slot_id}).catch(()=>null);
    if(dispatchRejected(result)) await stop(receipt,"retry_exhausted");
    // Success and unknown delivery both wait for a receipt or the late-delivery check.
  }
}

function dispatchRejected(result) {
  return [400, 401, 403, 404, 422, 429].includes(result?.status);
}

async function dispatchCalendarPost(env, lang, slot, inputs) {
  const result = await dispatchWorkflow(env, PUBLISH_WORKFLOW, inputs).catch(() => null);
  if (!env.GH_DISPATCH_TOKEN || result?.ok || dispatchRejected(result)) return result;
  await sendText(env.TELEGRAM_BOT_TOKEN, String(env.TELEGRAM_CHAT_ID),
    t(lang, "cal_dispatch_unknown", {
      platform: PLATFORMS[slot.platform]?.name || slot.platform,
      title: trimShort(slot.title || slot.slot_id, 72),
    })).catch(() => console.warn("[calendar] pending dispatch notification failed"));
  return { ok: false, uncertain: true };
}

function lateReason(slotId) {
  return `Missing publication receipt after 45 min (slot ${slotId})`;
}

async function resolveLateDelivery(env, brand, slotId) {
  await env.DB.prepare(
    "UPDATE interruptions SET resolved = 1 WHERE brand_slug = ? AND resolved = 0 AND reason = ?"
  ).bind(brand, lateReason(slotId)).run().catch(() => console.warn("[calendar] cannot resolve delivery alert"));
}

// A timeout is not proof of failure. Never requeue a post that may already be live.
export async function flagLateDeliveries(env, lang) {
  const brand = await getActiveBrand(env);
  const pending = await env.DB.prepare(
    `SELECT slot_id, job_id, platform, status, updated_at, publish_receipt_json
     FROM calendar_slots WHERE brand_slug = ? AND datetime(updated_at) <= datetime('now','-45 minutes')
       AND (status = 'publishing' OR (status = 'dispatched' AND
         CASE WHEN json_valid(publish_receipt_json) THEN
           json_extract(publish_receipt_json,'$.stage') = 'dispatched'
           AND json_extract(publish_receipt_json,'$.confirmed_status') IS NULL ELSE 0 END))
     ORDER BY updated_at LIMIT 5`
  ).bind(brand).all();
  const buttons = [], notices = [];
  for (const row of pending.results || []) {
    const receipt = { ...slotReceipt(row), confirmed_status: "manual_required",
      mode: "unconfirmed", review_at: new Date().toISOString() };
    const result = await env.DB.prepare(
      `UPDATE calendar_slots SET status='dispatched', reminder_sent=1, publish_receipt_json=?, updated_at=datetime('now')
       WHERE slot_id=? AND brand_slug=? AND job_id=? AND status=? AND updated_at=? AND publish_receipt_json=?`
    ).bind(JSON.stringify(receipt), row.slot_id, brand, row.job_id, row.status, row.updated_at, row.publish_receipt_json).run();
    if (!result.meta?.changes) continue;
    await recordInterruption(env, { brandSlug: brand, jobId: row.job_id,
      reason: lateReason(row.slot_id) }).catch(()=>console.warn("[calendar] interruption record unavailable"));
    notices.push([brand,row.slot_id,JSON.stringify(receipt)]);
    buttons.push([{ text: PLATFORMS[row.platform]?.name || row.platform, callback_data: `cal_open:${row.slot_id}` }]);
  }
  if (buttons.length) {
    const notice = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: env.TELEGRAM_CHAT_ID, text: t(lang, "cal_late_receipts"),
      reply_markup: { inline_keyboard: buttons },
    }).catch(()=>null);
    // Only rearm the owner reminder. A late platform receipt always wins.
    if (!notice?.ok) {
      await env.DB.batch(notices.map(args => env.DB.prepare(`
        UPDATE calendar_slots SET reminder_sent=0 WHERE brand_slug=? AND slot_id=?
          AND status='dispatched' AND publish_receipt_json=?
      `).bind(...args)));
      return 0;
    }
  }
  return buttons.length;
}

// Read only. A valid reference is not proof that the remote file can be downloaded.
export async function readiness(env,brand,lang) {
  const now=Date.now();
  const rows=await env.DB.prepare(
    `SELECT c.*, j.job_state, j.video_meta_json AS metadata, ${AUTO_TEXT_SQL} AS auto_text
     FROM calendar_slots c LEFT JOIN (SELECT job_id,brand_slug,status AS job_state,video_meta_json FROM jobs) j ON c.job_id=j.job_id AND c.brand_slug=j.brand_slug
     WHERE c.brand_slug=? AND c.status NOT IN ('published','skipped')
       AND (c.scheduled_utc BETWEEN ? AND ? OR (c.status IN ('ready','dispatched') AND c.scheduled_utc BETWEEN ? AND ?))
     ORDER BY c.scheduled_utc LIMIT 200`
  ).bind(brand,new Date(now).toISOString(),new Date(now+7*86400000).toISOString(),new Date(now-2*86400000).toISOString(),new Date(now).toISOString()).all();
  const by=new Map(), alerts=[];
  for (const row of rows.results) {
    const date=new Date(row.scheduled_utc), future=date.getTime()>=now;
    const name=PLATFORMS[row.platform]?.short || row.platform;
    let issue="";
    let m={};
    try {m=JSON.parse(row.metadata || "{}") || {};} catch {issue="cal_missing";}
    if (row.status==="dispatched") issue=deliveryLabel(slotReceipt(row));
    else if (row.external_id || row.external_url) issue="cal_st_match";
    else if(!future) issue="cal_overdue";
    else if (row.job_id && (!row.job_state || ["deleted","archived"].includes(row.job_state))) issue="cal_missing_job";
    else if (m.media_missing || m.broken_link) issue="cal_missing";
    else if (row.status==="ready") {
      if (row.format==="carousel") {
        if (row.platform==="instagram" && !(igSlidesEligible(env,m) && env.GH_DISPATCH_TOKEN) && !completePublicSlides(m)) issue="cal_bad_slides";
        if (row.platform==="tiktok" && !m.tiktok_photo_inbox_confirmed && !photoEligible(env,m)) issue="cal_mode_manual";
      } else if (row.platform==="tiktok" && row.format==="photo" && !m.file_id_9x16) issue="cal_legacy";
      else if (["video","reels","shorts","long","photo","image"].includes(row.format) &&
        !(row.drive_url || m.drive_url || m.drive_file_id || m.drive_url_9x16 || m.file_id_9x16 || m.public_url_4x5)) issue="cal_missing";
    }
    if (future) {
      const bucket=by.get(name)||{total:0,ready:0,auto:0,gaps:0};
      bucket.total++;
      if (row.auto_text) bucket.auto++;
      else if (["empty","draft"].includes(row.status)) bucket.gaps++;
      else if (row.status==="ready" && !issue) bucket.ready++;
      by.set(name,bucket);
    }
    if (issue) alerts.push({future,id:row.slot_id,label:name+" · "+formatKyivLabel(row.scheduled_utc),reason:t(lang,issue)});
  }
  alerts.sort((a,b)=>Number(b.future)-Number(a.future));
  const lines=[t(lang,"cal_coverage")];
  for(const [name,b] of by) lines.push(name+"   "+b.ready+"/"+b.total+
    (b.auto?" · 🔵 "+b.auto:"")+(b.gaps?" · 🔴 "+b.gaps:""));
  lines.push("🔵 "+t(lang,"cal_auto_wait")+"   🔴 "+t(lang,"cal_need"),"",
    alerts.length?t(lang,"cal_issue")+" · "+alerts.length:t(lang,"cal_no_checks"));
  for(const a of alerts.slice(0,6)) lines.push(a.label+" — "+a.reason);
  return {lines,alerts};
}

// Snoozed Inbox deliveries are reminders only. Do not repeat a platform request.
async function reviewDue(env,brand,lang,now) {
  const overdue=new Date(now-30*60000).toISOString();
  const due=await env.DB.prepare(
    `SELECT slot_id,platform,format,scheduled_utc,status,job_id,publish_receipt_json FROM calendar_slots
     WHERE brand_slug=? AND reminder_sent=0 AND ((status='ready' AND scheduled_utc<?)
      OR (status='dispatched' AND scheduled_utc<=?)) ORDER BY scheduled_utc LIMIT 5`
  ).bind(brand,overdue,new Date(now).toISOString()).all();
  for (const r of due.results) {
    const args=[brand,r.slot_id,r.status,r.scheduled_utc,r.job_id];
    args.push(r.publish_receipt_json);
    const where="brand_slug=? AND slot_id=? AND status=? AND scheduled_utc=? AND job_id=? AND publish_receipt_json=?";
    const claim=await env.DB.prepare("UPDATE calendar_slots SET reminder_sent=1 WHERE "+where+" AND reminder_sent=0").bind(...args).run();
    if(!claim.meta?.changes) continue;
    const label=formatSlotTag(r.platform,r.format)+" · "+formatKyivLabel(r.scheduled_utc);
    const res=await tgApi(env.TELEGRAM_BOT_TOKEN,"sendMessage",{chat_id:env.TELEGRAM_CHAT_ID,
      text:label+"\n"+t(lang,r.status==="ready"?"cal_overdue":(["retry_changed","retry_exhausted","unconfirmed"].includes(slotReceipt(r).mode)?deliveryLabel(slotReceipt(r)):"cal_due_review")),
      reply_markup:{inline_keyboard:[[{text:label,callback_data:"cal_open:"+r.slot_id}]]}
    }).catch(()=>null);
    if(!res?.ok) await env.DB.prepare("UPDATE calendar_slots SET reminder_sent=0 WHERE "+where+" AND reminder_sent=1").bind(...args).run();
  }
}

export async function runCalendarReminders(env) {
  const lang = await getUiLang(env);
  await ensureCalendarTables(env);
  await flagLateDeliveries(env, lang).catch(() => console.warn("[calendar] late delivery check failed"));
  const nowMs = Date.now();
  const activeBrand = await getActiveBrand(env);
  await resumeRejected(env,activeBrand,nowMs).catch(()=>console.warn("[calendar] deferred dispatch check failed"));
  await reviewDue(env,activeBrand,lang,nowMs);

  const tgModeRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'tg_publish_mode'`).first().catch(() => null);
  const tgAuto = String(tgModeRow?.value || "").trim().toLowerCase() === "auto";
  const thModeRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'threads_publish_mode'`).first().catch(() => null);
  const thAuto = String(thModeRow?.value || "").trim().toLowerCase() === "auto";
  const xModeRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'x_publish_mode'`).first().catch(() => null);
  const xAuto = String(xModeRow?.value || "").trim().toLowerCase() === "auto";
  const igModeRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'ig_publish_mode'`).first().catch(() => null);
  const igAuto = String(igModeRow?.value || "").trim().toLowerCase() === "auto";
  const ttModeRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'tiktok_publish_mode'`).first().catch(() => null);
  const ttMode = String(ttModeRow?.value || "manual").trim().toLowerCase();
  const ttAuto = ttMode === "inbox" || ttMode === "inbox_draft";
  const ytPrivRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'youtube_privacy'`).first().catch(() => null);
  const ytPriv = String(ytPrivRow?.value || "manual").trim().toLowerCase();
  const ytAuto = ytPriv === "public" || ytPriv === "unlisted" || ytPriv === "private";

  // Auto-generate fresh, trend-grounded posts for upcoming empty Threads/Telegram/X slots (15 min before publish)
  const autoFillFrom = new Date(nowMs - 10 * 60_000).toISOString();
  const autoFillTo = new Date(nowMs + 15 * 60_000).toISOString();
  const emptyTextRows = await env.DB.prepare(
    `SELECT * FROM calendar_slots
     WHERE brand_slug = ? AND status = 'empty' AND scheduled_utc >= ? AND scheduled_utc <= ? AND ${AUTO_TEXT_SQL}
     ORDER BY scheduled_utc ASC LIMIT 3`
  ).bind(activeBrand,autoFillFrom, autoFillTo).all().catch(() => ({ results: [] }));

  for (const es of emptyTextRows?.results || []) {
    // Let an in-flight evening feed post finish, leaving the last five minutes
    // for an independent text if Instagram never confirms. No lock while waiting.
    if (es.platform === "threads" && es.format === "text" &&
        Date.parse(es.scheduled_utc) > nowMs + 5 * 60_000) {
      const target = getKyivParts(new Date(es.scheduled_utc));
      if (target.hhmm >= "16:00") {
        const pending = await env.DB.prepare(
          `SELECT 1 AS waiting FROM calendar_slots
           WHERE brand_slug = ? AND platform = 'instagram' AND format IN ('reels','carousel','post')
             AND status IN ('publishing','dispatched')
             AND unixepoch(scheduled_utc) BETWEEN unixepoch(?) AND unixepoch(?)
             AND CASE WHEN json_valid(publish_receipt_json)
               THEN json_extract(publish_receipt_json,'$.confirmed_status') IS NULL ELSE 1 END LIMIT 1`
        ).bind(es.brand_slug, kyivYmdTimeToUtcIso(target.ymd,"16:00"), new Date(nowMs).toISOString())
          .first().catch(() => null);
        if (pending) continue;
      }
    }
    const claimGen = await env.DB.prepare(
      `UPDATE calendar_slots SET status = 'draft', updated_at = datetime('now') WHERE slot_id = ? AND status = 'empty' AND scheduled_utc=? AND brand_slug=?`
    ).bind(es.slot_id,es.scheduled_utc,activeBrand).run().catch(() => null);
    if (!(claimGen?.meta?.changes > 0)) continue;
    try {
      const gen = await generateSlotContent(env, es.brand_slug, es, null);
      const normOp = (txt) => String(txt || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 24);
      let isDupAuto = false;
      if (gen.ok && gen.body_text) {
        const gKey = normOp(gen.body_text);
        if (gKey.length >= 16) {
          const prevPlat = await env.DB.prepare(
            `SELECT title FROM analytics_videos WHERE brand_slug = ? AND LOWER(platform) = ? AND COALESCE(published_at, updated_at) >= datetime('now', '-14 days') LIMIT 40`
          ).bind(es.brand_slug, es.platform).all().catch(() => ({ results: [] }));
          isDupAuto = (prevPlat?.results || []).some((pr) => {
            const pk = normOp(pr.title);
            return pk.length >= 16 && (pk === gKey || pk.includes(gKey.slice(0, 18)) || gKey.includes(pk.slice(0, 18)));
          });
        }
      }
      if (gen.ok && gen.body_text && !isDupAuto) {
        await env.DB.prepare(
          `UPDATE calendar_slots
           SET status = 'ready', title = ?, body_text = ?, extra_text = ?, reminder_sent = 0,
               publish_receipt_json = COALESCE(?, publish_receipt_json), updated_at = datetime('now')
           WHERE slot_id = ? AND status = 'draft' AND body_text=? AND job_id=?`
        ).bind(gen.title || es.platform.toUpperCase(), gen.body_text, gen.extra_text || "",
          gen.threadsSource ? JSON.stringify({ ...slotReceipt(es), threads_source: gen.threadsSource }) : null, es.slot_id,es.body_text,es.job_id).run();
      } else {
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'empty', updated_at = datetime('now') WHERE slot_id = ? AND status = 'draft' AND body_text=? AND job_id=?`
        ).bind(es.slot_id,es.body_text,es.job_id).run().catch(() => {});
      }
    } catch {
      await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'empty', updated_at = datetime('now') WHERE slot_id = ? AND status = 'draft' AND body_text=? AND job_id=?`
      ).bind(es.slot_id,es.body_text,es.job_id).run().catch(() => {});
    }
  }

  const cutoff = new Date(nowMs + 5 * 60_000 + 30_000).toISOString();
  const rows = await env.DB.prepare(
    `SELECT * FROM calendar_slots
     WHERE status = 'ready' AND reminder_sent = 0 AND brand_slug = ? AND scheduled_utc BETWEEN ? AND ?
     ORDER BY scheduled_utc ASC LIMIT 10`
  ).bind(activeBrand,new Date(nowMs-30*60000).toISOString(),cutoff).all();

  for (const s of rows?.results || []) {
    try {
    let autoFailReason = "";
    let linkedJobMeta = {};
    let linkedJobScript = {};
    if (s.job_id) {
      try {
        const jr = await env.DB.prepare(`SELECT status, script_json, video_meta_json FROM jobs WHERE job_id = ? AND brand_slug = ?`).bind(s.job_id,s.brand_slug).first();
        s.dispatchSnapshot=jr;
        if (jr?.video_meta_json) linkedJobMeta = JSON.parse(jr.video_meta_json);
        if (jr?.script_json) linkedJobScript = JSON.parse(jr.script_json);
      } catch {
        // A failed lookup must not silently turn a media post into a text post.
        console.warn("[calendar] linked job unavailable",s.slot_id);
        continue;
      }
    }
    const issue = s.external_id || s.external_url ? "cal_st_match" :
      s.job_id && (!s.dispatchSnapshot || ["deleted","archived","rejected"].includes(s.dispatchSnapshot.status))
        ? "cal_missing_job" : (linkedJobMeta.media_missing || linkedJobMeta.broken_link) ? "cal_missing" : "";
    if (issue) {
      const claim = await env.DB.prepare(`UPDATE calendar_slots SET reminder_sent=1
        WHERE slot_id=? AND reminder_sent=0 AND ${sameSlot}`).bind(s.slot_id,...actionValues(s)).run();
      if (claim.meta?.changes) {
        const sent = await tgApi(env.TELEGRAM_BOT_TOKEN,"sendMessage",{
          chat_id:env.TELEGRAM_CHAT_ID,text:formatSlotTag(s.platform,s.format)+" · "+formatKyivLabel(s.scheduled_utc)+"\n"+t(lang,issue),
          reply_markup:{inline_keyboard:[[{text:t(lang,"cal_toast_cal"),callback_data:"cal_open:"+s.slot_id}]]}
        }).catch(()=>null);
        if (!sent?.ok) await env.DB.prepare(`UPDATE calendar_slots SET reminder_sent=0
          WHERE slot_id=? AND ${sameSlot}`).bind(s.slot_id,...actionValues(s)).run();
      }
      continue;
    }

    // 100% AUTO: Telegram (T0 text post, T1/T1.1 4:5 photo, T2/T2.1 4:5 carousel album)
    if (s.platform === "telegram" && (s.format === "post" || s.format === "photo" || s.format === "carousel") && tgAuto && s.body_text) {
      const schedMs = Date.parse(s.scheduled_utc);
      if (!Number.isNaN(schedMs) && schedMs > nowMs + 60_000) {
        continue;
      }
      const tgCfg = await getTelegramChannelConfig(env, s.brand_slug);
      if (!tgCfg?.chat_id) {
        autoFailReason = t(lang, "cal_fail_tg_nolink");
      } else {
        const claim = await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
        ).bind(s.slot_id, ...actionValues(s)).run();
        if (!(claim?.meta?.changes > 0)) continue;
        const postRes = await sendTelegramSlot(env,tgCfg,s,linkedJobMeta,lang);
        if(postRes?.uncertain){await holdUnknown(env,s);continue;}
        if (postRes?.ok) {
          const tgExtId = Array.isArray(postRes?.result)
            ? String(postRes.result[0]?.message_id || "")
            : String(postRes?.result?.message_id || "");
          const tgReceipt = JSON.stringify({ platform: "telegram", format: s.format, message_id: tgExtId, published_at: new Date().toISOString() });
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, external_id = ?, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ?`
          ).bind(tgExtId, tgReceipt, s.slot_id).run();
          if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id);
          await sendText(
            env.TELEGRAM_BOT_TOKEN,
            String(env.TELEGRAM_CHAT_ID),
            t(lang, "cal_auto_pub_ok", { tag: formatSlotTag(s.platform, s.format), title: s.title || s.slot_id })
          );
          continue;
        }
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(s.slot_id).run();
        autoFailReason = String(postRes?.description || t(lang, "cal_fail_tg_api"));
      }
    }

    // 100% AUTO: Telegram Video (T3–T5 via stage2-publish.yml --only telegram)
    if (s.platform === "telegram" && s.format === "video" && tgAuto && !s.job_id) {
      autoFailReason = t(lang, "cal_fail_no_vid");
    }
    if (s.platform === "telegram" && s.format === "video" && tgAuto && s.job_id) {
      const schedMs = Date.parse(s.scheduled_utc);
      if (!Number.isNaN(schedMs) && schedMs > nowMs + 60_000) {
        continue;
      }
      const claim = await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
      ).bind(s.slot_id, ...actionValues(s)).run();
      if (!(claim?.meta?.changes > 0)) continue;
      const dispatch = await dispatchCalendarPost(env, lang, s, {
        job_id: s.job_id,
        only: "telegram",
        slot_id: s.slot_id,
      });
      if (dispatch?.uncertain || await deferRejected(env,s,dispatch,"auto")) continue;
      if (dispatch?.ok) {
        const dispReceipt = JSON.stringify({ platform: "telegram", stage: "dispatched", dispatched_at: new Date().toISOString() });
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(dispReceipt, s.slot_id).run();
        await sendText(
          env.TELEGRAM_BOT_TOKEN,
          String(env.TELEGRAM_CHAT_ID),
          t(lang, "cal_dispatched_msg", { plat: "💬 Telegram", tag: formatSlotTag(s.platform, s.format, s.target_tier || linkedJobMeta.tier || ""), title: s.title || s.slot_id })
        );
        continue;
      }
      await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
      ).bind(s.slot_id).run();
      autoFailReason = String(dispatch?.error || t(lang, "cal_fail_wf_dispatch"));
    }

    // 100% AUTO: Instagram (Option B Hybrid — T2.1/T2.2 Carousels & Posts direct + Story repost; T3-T5 Reels via workflow; T1.1/T1.2 & T0 Stories stay manual)
    if (s.platform === "instagram" && igAuto) {
      const slotTierLow = String(linkedJobMeta.tier || s.target_tier || "").toLowerCase();
      const isStaticReelsManual = isStaticTier(slotTierLow);
      const isT0StoryManual = s.format === "stories" && (!linkedJobMeta.public_url_4x5 && !linkedJobMeta.drive_file_id);
      if (!isStaticReelsManual && !isT0StoryManual) {
        const schedMs = Date.parse(s.scheduled_utc);
        if (!Number.isNaN(schedMs) && schedMs > nowMs + 60_000) {
          continue;
        }
        if (s.format === "carousel" && (s.external_id || linkedJobMeta.instagram_media_id)) {
          const receipt = JSON.stringify({mode:"possible_duplicate",confirmed_status:"manual_required"});
          const hold = await env.DB.prepare(
            `UPDATE calendar_slots SET status='dispatched', reminder_sent=1, publish_receipt_json=?, updated_at=datetime('now')
             WHERE slot_id=? AND status='ready' AND ${sameSlot}`
          ).bind(receipt,s.slot_id,...actionValues(s)).run();
          if (hold.meta?.changes) await sendText(env.TELEGRAM_BOT_TOKEN,String(env.TELEGRAM_CHAT_ID),
            "Instagram · "+t(lang,"cal_st_match")+" · "+(s.title || s.slot_id));
          continue;
        }
        if (s.format === "carousel" && s.job_id && env.GH_DISPATCH_TOKEN && igSlidesEligible(env,linkedJobMeta)) {
          if (await stageInstagram(env,s,"ready")) continue;
          autoFailReason = t(lang,"cal_retry_exhausted");
        } else if (s.format === "carousel" && completePublicSlides(linkedJobMeta)) {
          const claim = await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
          ).bind(s.slot_id, ...actionValues(s)).run();
          if (!(claim?.meta?.changes > 0)) continue;
          const igCap = ensureSlotHashtags("instagram", "carousel", s.body_text, linkedJobScript);
          const igRes = await publishInstagramMedia(env, s.brand_slug, {
            format: "carousel",
            mediaUrls: linkedJobMeta.public_urls_4x5,
            caption: igCap,
          });
          if(igRes?.uncertain){await holdUnknown(env,s);continue;}
          if (igRes?.ok) {
            const igExtId = String(igRes?.media_id || igRes?.id || "");
            const igRec = JSON.stringify({ platform: "instagram", format: "carousel", media_id: igExtId, published_at: new Date().toISOString() });
            await env.DB.prepare(
              `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, external_id = ?, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ?`
            ).bind(igExtId, igRec, s.slot_id).run();
            if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id);
            const stRepost = await publishInstagramMedia(env, s.brand_slug, {
              format: "stories",
              mediaUrl: linkedJobMeta.public_urls_4x5[0],
            }).catch(() => ({ ok: false }));
            const stNote = stRepost?.ok ? t(lang, "cal_story_repost_ok") : "";
            await sendText(
              env.TELEGRAM_BOT_TOKEN,
              String(env.TELEGRAM_CHAT_ID),
              t(lang, "cal_auto_pub_ok", { tag: formatSlotTag(s.platform, s.format, s.target_tier || ""), title: `${s.title || s.slot_id}${stNote}` })
            );
            continue;
          }
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(s.slot_id).run();
          autoFailReason = String(igRes?.error || "Instagram API error");
        } else if (s.format === "post" && linkedJobMeta.public_url_4x5) {
          const claim = await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
          ).bind(s.slot_id, ...actionValues(s)).run();
          if (!(claim?.meta?.changes > 0)) continue;
          const igCap = ensureSlotHashtags("instagram", "post", s.body_text, linkedJobScript);
          const igRes = await publishInstagramMedia(env, s.brand_slug, {
            format: "post",
            mediaUrl: String(linkedJobMeta.public_url_4x5),
            caption: igCap,
          });
          if(igRes?.uncertain){await holdUnknown(env,s);continue;}
          if (igRes?.ok) {
            const igExtId = String(igRes?.media_id || igRes?.id || "");
            const igRec = JSON.stringify({ platform: "instagram", format: "post", media_id: igExtId, published_at: new Date().toISOString() });
            await env.DB.prepare(
              `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, external_id = ?, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ?`
            ).bind(igExtId, igRec, s.slot_id).run();
            if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id);
            const stRepost = await publishInstagramMedia(env, s.brand_slug, {
              format: "stories",
              mediaUrl: String(linkedJobMeta.public_url_4x5),
            }).catch(() => ({ ok: false }));
            const stNote = stRepost?.ok ? t(lang, "cal_story_repost_ok") : "";
            await sendText(
              env.TELEGRAM_BOT_TOKEN,
              String(env.TELEGRAM_CHAT_ID),
              t(lang, "cal_auto_pub_ok", { tag: formatSlotTag(s.platform, s.format, s.target_tier || ""), title: `${s.title || s.slot_id}${stNote}` })
            );
            continue;
          }
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(s.slot_id).run();
          autoFailReason = String(igRes?.error || "Instagram API error");
        } else if (s.format === "reels" && s.job_id) {
          const claim = await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
          ).bind(s.slot_id, ...actionValues(s)).run();
          if (!(claim?.meta?.changes > 0)) continue;
          const dispatch = await dispatchCalendarPost(env, lang, s, {
            job_id: s.job_id,
            only: "instagram",
            slot_id: s.slot_id,
          });
          if (dispatch?.uncertain || await deferRejected(env,s,dispatch,"auto")) continue;
          if (dispatch?.ok) {
            const dispReceipt = JSON.stringify({ platform: "instagram", stage: "dispatched", dispatched_at: new Date().toISOString() });
            await env.DB.prepare(
              `UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
            ).bind(dispReceipt, s.slot_id).run();
            await sendText(
              env.TELEGRAM_BOT_TOKEN,
              String(env.TELEGRAM_CHAT_ID),
              t(lang, "cal_dispatched_msg", { plat: "📸 Instagram Reels", tag: formatSlotTag(s.platform, s.format, s.target_tier || ""), title: s.title || s.slot_id })
            );
            continue;
          }
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(s.slot_id).run();
          autoFailReason = String(dispatch?.error || t(lang, "cal_fail_ig_wf"));
        } else if (s.format === "carousel") {
          autoFailReason = t(lang, "cal_fail_ig_car_url");
        } else if (s.format === "post") {
          autoFailReason = t(lang, "cal_fail_ig_post_url");
        } else if (s.format === "reels") {
          autoFailReason = t(lang, "cal_fail_no_vid");
        }
      }
    }

    // 100% AUTO: Threads (T0 text, T1/T1.1 4:5 IMAGE, T2/T2.1 4:5 CAROUSEL)
    if (s.platform === "threads" && thAuto && s.body_text) {
      const schedMs = Date.parse(s.scheduled_utc);
      if (!Number.isNaN(schedMs) && schedMs > nowMs + 60_000) {
        continue;
      }
      const claim = await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
      ).bind(s.slot_id, ...actionValues(s)).run();
      if (!(claim?.meta?.changes > 0)) continue;
      const thPayload = { text: s.body_text };
      if (Array.isArray(linkedJobMeta.public_urls_4x5) && linkedJobMeta.public_urls_4x5.length >= 2) {
        thPayload.imageUrls = linkedJobMeta.public_urls_4x5;
      } else if ((s.format === "image" || isStaticTier(linkedJobMeta.tier || s.target_tier)) && linkedJobMeta.public_url_4x5) {
        thPayload.imageUrl = String(linkedJobMeta.public_url_4x5);
      }
      const thRes = await publishThreadsPost(env, s.brand_slug, thPayload);
      if(thRes?.uncertain){await holdUnknown(env,s);continue;}
      if (thRes?.ok) {
        const thExtId = String(thRes?.post_id || "");
        const thRec = threadsReceipt(s, thRes, thExtId);
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, external_id = ?, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ?`
        ).bind(thExtId, thRec, s.slot_id).run();
        if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id);
        await sendText(
          env.TELEGRAM_BOT_TOKEN,
          String(env.TELEGRAM_CHAT_ID),
          [t(lang, "cal_auto_pub_ok", { tag: formatSlotTag(s.platform, s.format, s.target_tier || linkedJobMeta.tier || ""), title: s.title || s.slot_id }),
            threadsSourceNote(s, lang)].filter(Boolean).join("\n")
        );
        continue;
      }
      await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
      ).bind(s.slot_id).run();
      autoFailReason = String(thRes?.error || t(lang, "cal_fail_th_api"));
    }

    // An owner-confirmed draft follows its job even if the slot moves.
    if (s.platform === "tiktok" && ["photo","carousel"].includes(s.format) && s.job_id &&
        linkedJobMeta.tiktok_photo_inbox_confirmed) {
      const claim = await env.DB.prepare(
        `UPDATE calendar_slots SET reminder_sent=1, updated_at=datetime('now')
         WHERE slot_id=? AND job_id=? AND brand_slug=? AND scheduled_utc=? AND status='ready' AND reminder_sent=0`
      ).bind(s.slot_id,s.job_id,s.brand_slug,s.scheduled_utc).run();
      if (claim.meta?.changes !== 1) continue;
      const sent = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: String(env.TELEGRAM_CHAT_ID),
        text: t(lang, "cal_existing_tt_draft", { time:getKyivParts(new Date(s.scheduled_utc)).hhmm }) +
          (s.title ? "\n" + s.title : ""),
        reply_markup: { inline_keyboard: [[
          { text:t(lang,"cal_btn_done"), callback_data:`cal_done:${await slotButtonId(s)}` },
          { text:t(lang,"cal_toast_cal"), callback_data:"cal_view:today" }
        ]] }
      }).catch(()=>null);
      if (!sent?.ok) await env.DB.prepare(
        `UPDATE calendar_slots SET reminder_sent=0 WHERE slot_id=? AND job_id=? AND scheduled_utc=? AND status='ready'`
      ).bind(s.slot_id,s.job_id,s.scheduled_utc).run();
      continue;
    }

    // Reserve before dispatch so even a fast Stage 2 or a replay has one claimant.
    if (s.platform === "tiktok" && ["photo","carousel"].includes(s.format) && ttAuto && s.job_id && !s.external_id &&
        photoEligible(env, linkedJobMeta, s.format) && env.GH_DISPATCH_TOKEN) {
      const receipt = JSON.stringify({platform:"tiktok", mode:"photo_inbox", stage:"dispatched",
        dispatched_at:new Date().toISOString()});
      const reserved = await env.DB.prepare(
        `UPDATE calendar_slots SET status='dispatched', reminder_sent=1, publish_receipt_json=?, updated_at=datetime('now')
         WHERE slot_id=? AND job_id=? AND brand_slug=? AND scheduled_utc=? AND status='ready' AND reminder_sent=0`
      ).bind(receipt,s.slot_id,s.job_id,s.brand_slug,s.scheduled_utc).run();
      if (reserved.meta?.changes !== 1) continue;
      const result = await dispatchWorkflow(env,PUBLISH_WORKFLOW,{
        job_id:s.job_id, only:"tiktok", slot_id:s.slot_id
      }).catch(()=>null);
      // A lost acknowledgement might already have started a run. Never invite a duplicate.
      if (!dispatchRejected(result)) continue;
      if(await deferRejected(env,s,result,ttMode,receipt)) continue;
      autoFailReason=t(lang,"cal_retry_exhausted");
      const reset = await env.DB.prepare(
        `UPDATE calendar_slots SET status='ready', reminder_sent=0, publish_receipt_json='{}'
         WHERE slot_id=? AND status='dispatched' AND publish_receipt_json=?`
      ).bind(s.slot_id,receipt).run();
      if (reset.meta?.changes !== 1) continue;
    }

    // 100% AUTO: TikTok Drafts (Inbox) for video slots when tiktok_publish_mode is inbox / inbox_draft
    if (s.platform === "tiktok" && s.format === "video" && ttAuto && s.job_id) {
      const ttSlotTier = String(linkedJobMeta.tier || s.target_tier || "").toLowerCase();
      if (!isCarouselTier(ttSlotTier) && !linkedJobMeta.is_static_card) {
        const schedMs = Date.parse(s.scheduled_utc);
        if (!Number.isNaN(schedMs) && schedMs > nowMs + 60_000) {
          continue;
        }
        const claim = await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
        ).bind(s.slot_id, ...actionValues(s)).run();
        if (!(claim?.meta?.changes > 0)) continue;
        const dispatch = await dispatchCalendarPost(env, lang, s, {
          job_id: s.job_id,
          only: "tiktok",
          slot_id: s.slot_id,
        });
        if (dispatch?.uncertain || await deferRejected(env,s,dispatch,ttMode)) continue;
        if (dispatch?.ok) {
          const dispReceipt = JSON.stringify({ platform: "tiktok", mode: ttMode, stage: "dispatched", dispatched_at: new Date().toISOString() });
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(dispReceipt, s.slot_id).run();
          await sendText(
            env.TELEGRAM_BOT_TOKEN,
            String(env.TELEGRAM_CHAT_ID),
            t(lang, "cal_dispatched_msg", { plat: "🎵 TikTok Inbox", tag: formatSlotTag(s.platform, s.format, s.target_tier || linkedJobMeta.tier || ""), title: s.title || s.slot_id })
          );
          continue;
        }
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(s.slot_id).run();
        autoFailReason = String(dispatch?.error || t(lang, "cal_fail_tt_wf"));
      }
    }

    // 100% AUTO: YouTube Shorts / Long video slots when youtube_privacy is public / unlisted / private
    if (s.platform === "youtube" && (s.format === "shorts" || s.format === "long") && ytAuto && s.job_id) {
      const ytSlotTier = String(linkedJobMeta.tier || s.target_tier || "").toLowerCase();
      if (!isStaticTier(ytSlotTier) && !isCarouselTier(ytSlotTier) && !linkedJobMeta.is_static_card) {
        const schedMs = Date.parse(s.scheduled_utc);
        if (!Number.isNaN(schedMs) && schedMs > nowMs + 60_000) {
          continue;
        }
        const claim = await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
        ).bind(s.slot_id, ...actionValues(s)).run();
        if (!(claim?.meta?.changes > 0)) continue;
        const dispatch = await dispatchCalendarPost(env, lang, s, {
          job_id: s.job_id,
          only: "youtube",
          slot_id: s.slot_id,
        });
        if (dispatch?.uncertain || await deferRejected(env,s,dispatch,ytPriv)) continue;
        if (dispatch?.ok) {
          const dispReceipt = JSON.stringify({ platform: "youtube", privacy: ytPriv, stage: "dispatched", dispatched_at: new Date().toISOString() });
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(dispReceipt, s.slot_id).run();
          await sendText(
            env.TELEGRAM_BOT_TOKEN,
            String(env.TELEGRAM_CHAT_ID),
            t(lang, "cal_dispatched_msg", { plat: "📺 YouTube", tag: formatSlotTag(s.platform, s.format, s.target_tier || linkedJobMeta.tier || ""), title: s.title || s.slot_id })
          );
          continue;
        }
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(s.slot_id).run();
        autoFailReason = String(dispatch?.error || t(lang, "cal_fail_yt_wf"));
      }
    }

    if (autoFailReason) {
      await recordInterruption(env, {
        brandSlug: s.brand_slug || "default",
        jobId: s.job_id || null,
        ruleNumber: 6,
        reason: `auto_publish(${s.platform}/${s.format}): ${autoFailReason}`,
      });
    }

    const kp = getKyivParts(new Date(s.scheduled_utc));
    const lines = [
      autoFailReason
        ? t(lang, "cal_rem_fail_hdr", { reason: escapeHtml(autoFailReason), time: kp.hhmm })
        : t(lang, "cal_rem_5m_hdr", { time: kp.hhmm }),
      t(lang, "cal_rem_plat_lbl", { tag: formatSlotTag(s.platform, s.format, s.target_tier || linkedJobMeta.tier || "") }),
    ];
    const manualSlides = s.platform === "tiktok" && s.format === "carousel";
    if (manualSlides) lines.push(t(lang, "cal_tt_manual_slides"));
    if (s.title) lines.push(t(lang, "cal_topic_lbl", { title: escapeHtml(s.title) }));

    const assetInfo = s.job_id && Object.keys(linkedJobMeta).length
      ? resolveAssetForSlot(linkedJobMeta, s.platform, s.format, lang)
      : { url: String(s.drive_url || ""), label: s.format === "carousel" ? t(lang, "cal_drive_slides") : t(lang, "cal_drive_file") };
    const effDriveUrl = assetInfo.url || String(s.drive_url || "");

    const isVideoReminderSlot =
      (s.format === "video" || s.format === "reels" || s.format === "shorts" || s.format === "long") &&
      !isStaticTier(linkedJobMeta.tier) &&
      !isCarouselTier(linkedJobMeta.tier) &&
      !linkedJobMeta.is_static_card;
    const masterVidUrl = String(linkedJobMeta.drive_url || effDriveUrl || "").trim();
    const nomusicVidUrl = String(
      linkedJobMeta.tiktok_drive_url ||
      (linkedJobMeta.tiktok_file_id ? `https://drive.google.com/file/d/${linkedJobMeta.tiktok_file_id}/view` : "")
    ).trim();
    let step = 1;
    if (isVideoReminderSlot && masterVidUrl && nomusicVidUrl && masterVidUrl !== nomusicVidUrl) {
      lines.push(
        "",
        t(lang, "cal_drive_vid_hdr", { step }),
        `• 🎬 <a href="${escapeHtml(masterVidUrl)}">${escapeHtml(t(lang, "v_vid_master"))}</a>`,
        `• 🎙 <a href="${escapeHtml(nomusicVidUrl)}">${escapeHtml(t(lang, "v_vid_nomusic"))}</a>`
      );
      step += 1;
    } else if (effDriveUrl) {
      lines.push("", t(lang, "cal_drive_file_hdr", { step, url: escapeHtml(effDriveUrl), lbl: escapeHtml(assetInfo.label) }));
      step += 1;
    }

    const needsSeparateTitle = s.platform === "youtube" && (s.format === "shorts" || s.format === "long");
    let rawEffectiveBody = ensureSlotHashtags(s.platform, s.format, s.body_text, linkedJobScript);
    if (manualSlides) {
      // Caption language can differ from the operator's UI language.
      for (const locale of ["uk", "ru", "en"]) {
        rawEffectiveBody = rawEffectiveBody.replaceAll(t(locale, "cal_save_video"), t(locale, "cal_save_slides"));
      }
    }
    const effectiveBody = s.platform === "youtube" && s.format === "shorts" && rawEffectiveBody
      ? clampYtTitle(rawEffectiveBody, 100, true)
      : rawEffectiveBody;
    if (effectiveBody) {
      let bodyLabel = t(lang, "cal_body_lbl_def");
      if (needsSeparateTitle) bodyLabel = t(lang, "cal_body_lbl_yt");
      else if (s.platform === "youtube" && s.format === "post") bodyLabel = t(lang, "cal_body_lbl_ytp");
      else if (s.platform === "x" && s.format === "thread") bodyLabel = t(lang, "cal_body_lbl_xth");
      else if (s.platform === "x") bodyLabel = t(lang, "cal_body_lbl_x");
      else if (s.platform === "threads") bodyLabel = t(lang, "cal_body_lbl_th");
      else if (s.platform === "telegram") bodyLabel = t(lang, "cal_body_lbl_tg");
      else if (s.format === "stories") bodyLabel = t(lang, "cal_body_lbl_st");
      lines.push("", `<b>${step}. ${bodyLabel}</b>`, `<code>${escapeHtml(effectiveBody.slice(0, 1400))}</code>`);
      step += 1;
    }

    const firstCommentFallback = nativeCopy("reply","text",linkedJobScript.first_comment);
    const extraOut = needsSeparateTitle
      ? nativeCopy("youtube","description",s.extra_text || linkedJobScript.youtube_description,linkedJobScript)
      : nativeCopy("reply","text",s.extra_text || firstCommentFallback);
    if (extraOut) {
      const exLabel = needsSeparateTitle
        ? t(lang, "cal_ex_lbl_yt")
        : ["x", "threads"].includes(s.platform) ? t(lang, "cal_optional_reply") : t(lang, "cal_ex_lbl_cmt");
      lines.push("", `<b>${step}. ${exLabel}</b>`, `<code>${escapeHtml(extraOut.slice(0, 900))}</code>`);
      step += 1;
      if (needsSeparateTitle && firstCommentFallback) {
        lines.push("", `<b>${step}. ${t(lang, "cal_ex_lbl_cmt")}</b>`, `<code>${escapeHtml(firstCommentFallback.slice(0, 400))}</code>`);
      }
    }

    const isAiVisual = String(linkedJobMeta.tier || "").toLowerCase() !== "t1" && String(linkedJobMeta.tier || "").toLowerCase() !== "t2";
    const aiLabel = isAiVisual ? t(lang, "cal_ai_on") : t(lang, "cal_ai_off");
    const tgPostIsT1 = isStaticTier(linkedJobMeta.tier || s.target_tier);
    const hasFirstCmt = Boolean(firstCommentFallback || String(s.extra_text || "").trim());
    const checklistMap = {
      "youtube/shorts": isStaticTier(linkedJobMeta.tier || s.target_tier)
        ? [
            t(lang, "cal_chk_yt_sh_s1"),
            t(lang, "cal_chk_yt_sh_s2"),
            t(lang, "cal_chk_yt_sh_s3"),
            t(lang, "cal_chk_yt_sh_s4", { ai: aiLabel }),
            ...(hasFirstCmt ? [t(lang, "cal_chk_yt_sh_s5")] : []),
          ]
        : [
            t(lang, "cal_chk_yt_sh_v1"),
            t(lang, "cal_chk_yt_sh_v2"),
            t(lang, "cal_chk_yt_sh_v3"),
            t(lang, "cal_chk_yt_sh_s4", { ai: aiLabel }),
            ...(hasFirstCmt ? [t(lang, "cal_chk_yt_sh_s5")] : []),
          ],
      "youtube/post": effDriveUrl
        ? [
            t(lang, "cal_chk_yt_p_f1"),
            t(lang, "cal_chk_yt_p_f2"),
            t(lang, "cal_chk_yt_p_f3"),
          ]
        : [
            t(lang, "cal_chk_yt_p_t1"),
            t(lang, "cal_chk_yt_p_t2"),
            t(lang, "cal_chk_yt_p_f3"),
          ],
      "youtube/long": [
        t(lang, "cal_chk_yt_l1"),
        t(lang, "cal_chk_yt_sh_s4", { ai: aiLabel }),
      ],
      "tiktok/photo": [
        t(lang, assetInfo.legacyVideo ? "cal_chk_tt_v1" : "cal_chk_tt_ph1"),
        t(lang, "cal_chk_tt_ph2"),
        t(lang, "cal_chk_tt_ai_hq", { ai: aiLabel }),
        t(lang, "cal_chk_tt_post"),
      ],
      "tiktok/video": [
        t(lang, "cal_chk_tt_v1"),
        t(lang, "cal_chk_tt_v2"),
        t(lang, "cal_chk_tt_v3"),
        t(lang, "cal_chk_tt_ai_hq", { ai: aiLabel }),
        t(lang, "cal_chk_tt_post"),
      ],
      "tiktok/carousel": [
        t(lang, "cal_chk_tt_c1"),
        t(lang, "cal_chk_tt_c2"),
        t(lang, "cal_chk_tt_ai", { ai: aiLabel }),
        ...(hasFirstCmt ? [t(lang, "cal_chk_tt_post")] : []),
        t(lang, "cal_tt_confirm_slides"),
      ],
      "tiktok/stories": [
        t(lang, "cal_chk_tt_st1"),
        t(lang, "cal_chk_tt_st2"),
        t(lang, "cal_chk_tt_st3"),
        t(lang, "cal_chk_tt_st4"),
      ],
      "instagram/reels": [
        t(lang, "cal_chk_ig_r1"),
        t(lang, "cal_chk_ig_r2"),
        t(lang, "cal_chk_ig_r3"),
        t(lang, "cal_chk_ig_r4", { ai: aiLabel }),
        t(lang, "cal_chk_ig_r5"),
      ],
      "instagram/carousel": [
        t(lang, "cal_chk_ig_c1"),
        t(lang, "cal_chk_ig_c2"),
        t(lang, "cal_chk_ig_ai", { ai: aiLabel }),
        t(lang, "cal_chk_ig_c4"),
      ],
      "instagram/post": [
        t(lang, "cal_chk_ig_p1"),
        t(lang, "cal_chk_ig_ai", { ai: aiLabel }),
        t(lang, "cal_chk_ig_p3"),
      ],
      "instagram/stories": [
        t(lang, "cal_chk_tt_st1"),
        t(lang, "cal_chk_ig_st2"),
        t(lang, "cal_chk_tt_st3"),
        t(lang, "cal_chk_ig_st4"),
      ],
      "x/image": [
        t(lang, "cal_chk_x_i1"),
        t(lang, "cal_chk_x_i2"),
      ],
      "x/thread": [
        t(lang, "cal_chk_x_th1"),
        t(lang, "cal_chk_x_th2"),
      ],
      "x/text": [
        t(lang, "cal_chk_x_t1"),
      ],
      "x/video": [
        t(lang, "cal_chk_x_v1"),
      ],
      "telegram/post": tgPostIsT1
        ? [t(lang, "cal_chk_tg_ph1")]
        : [t(lang, "cal_chk_tg_p1")],
      "telegram/photo": [
        t(lang, "cal_chk_tg_ph1"),
      ],
      "telegram/carousel": [
        t(lang, "cal_chk_tg_c1"),
      ],
      "telegram/video": [
        t(lang, "cal_chk_tg_v1"),
      ],
      "threads/text": (Array.isArray(linkedJobMeta.public_urls_4x5) && linkedJobMeta.public_urls_4x5.length >= 2)
        ? [
            t(lang, "cal_chk_th_c1"),
            t(lang, "cal_chk_th_pub"),
          ]
        : linkedJobMeta.public_url_4x5
          ? [
              t(lang, "cal_chk_th_ph1"),
              t(lang, "cal_chk_th_pub"),
            ]
          : [
              t(lang, "cal_chk_th_t1"),
            ],
      "threads/image": [
        t(lang, "cal_chk_th_i1"),
      ],
      "threads/carousel": [
        t(lang, "cal_chk_th_ca1"),
      ],
    };
    const steps = checklistMap[`${s.platform}/${s.format}`];
    if (steps && s.format === "carousel") {
      const ids = s.platform === "tiktok" ? linkedJobMeta.carousel_file_ids_9x16 : linkedJobMeta.carousel_file_ids;
      const n = ids?.length || linkedJobMeta.slide_count || (s.platform !== "tiktok" && linkedJobMeta.public_urls_4x5?.length);
      if (Number.isInteger(n) && n > 0) steps.unshift(t(lang,"cal_slide_total",{n}));
    }
    if (steps && steps.length) {
      lines.push("", t(lang, "cal_chk_hdr"), ...steps.map((x) => `<i>${escapeHtml(x)}</i>`));
    }

    const sendRes = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: String(env.TELEGRAM_CHAT_ID),
      text: lines.join("\n"),
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [
          [
            { text: t(lang, "cal_btn_done"), callback_data: `cal_done:${await slotButtonId(s)}` },
            { text: t(lang, "cal_btn_snooze"), callback_data: `cal_snooze:${await slotButtonId(s)}` },
          ],
          [
            { text: t(lang, "cal_toast_cal"), callback_data: "cal_view:today" },
          ],
        ],
      },
    });

    if (sendRes?.ok && sendRes?.result?.message_id) {
      await env.DB.prepare(
        `UPDATE calendar_slots SET reminder_sent = 1, updated_at = datetime('now') WHERE slot_id = ? AND status='ready' AND scheduled_utc=? AND job_id=?`
      ).bind(s.slot_id,s.scheduled_utc,s.job_id).run();
    }
    } catch {
      // Do not let a broken channel prevent other slots from being processed.
      console.warn("[calendar] slot processing interrupted",s.slot_id);
      await holdUnknown(env,s).catch(()=>console.warn("[calendar] awaiting late receipt check"));
    }
  }
}

async function holdUnknown(env,s){
  await env.DB.prepare(`UPDATE calendar_slots SET status='dispatched',reminder_sent=0,
    publish_receipt_json=?,updated_at=datetime('now') WHERE slot_id=? AND brand_slug=? AND job_id=?
    AND scheduled_utc=? AND status='publishing' AND publish_receipt_json=?`)
    .bind(JSON.stringify({mode:"unconfirmed",confirmed_status:"manual_required",review_at:new Date().toISOString()}),
      s.slot_id,s.brand_slug,s.job_id,s.scheduled_utc,s.publish_receipt_json).run();
}

async function vaultChoices(env,brandSlug,s,selected="",pool=null) {
    // Cross-Post Radar: find ready/published videos NOT yet placed on this platform
    const usedRows = pool ? null : await env.DB.prepare(
      `SELECT DISTINCT job_id FROM calendar_slots WHERE brand_slug = ? AND platform = ? AND format = ? AND job_id != '' AND status != 'skipped'`
    ).bind(brandSlug, s.platform, s.format).all();
    const usedSet = pool ? pool.used : new Set((usedRows?.results || []).map((r) => r.job_id));
    const normKey = (raw) => String(raw || "").toLowerCase().replace(/\s*#\S+/g, "").replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 24);
    const liveKeys = [];
    if (["youtube", "tiktok", "instagram"].includes(s.platform)) {
      const liveRows = pool ? pool.live : await env.DB.prepare(
        `SELECT title FROM analytics_videos WHERE brand_slug = ? AND LOWER(platform) = ? ORDER BY published_at DESC LIMIT 150`
      ).bind(brandSlug, s.platform).all().catch(() => ({ results: [] }));
      for (const lr of liveRows?.results || []) {
        const lk = normKey(lr.title);
        if (lk.length >= 12) liveKeys.push(lk);
      }
    }
    const isAlreadyLiveOnPlat = (jobRow) => {
      let mL = {};
      try { mL = JSON.parse(jobRow.video_meta_json || "{}"); } catch {}
      if (hasExternalReceiptForPlat(mL, s.platform)) return true;
      if (!liveKeys.length) return false;
      let scL = {};
      try { scL = JSON.parse(jobRow.script_json || "{}") || {}; } catch {}
      const cands = [scL.title, scL.youtube_title, jobRow.topic].map(normKey).filter((k) => k.length >= 12);
      for (const ck of cands) {
        if (liveKeys.some((lk) => lk === ck || lk.includes(ck.slice(0, 16)) || ck.includes(lk.slice(0, 16)))) {
          return true;
        }
      }
      return false;
    };

    // Never suggest already-published legacy videos for YouTube Shorts (they were already uploaded to YT)
    const statusFilter = s.platform === "youtube" ? `('vaulted', 'scheduled')` : `('vaulted', 'scheduled', 'published')`;
    const slotIsVideo = isVideoFormat(s.platform, s.format);
    const slotIsCarousel = s.format === "carousel" || (s.platform === "instagram" && s.format === "post");
    const slotIsStatic = s.format === "photo" || s.format === "image" || isStaticTier(s.target_tier);
    const slotTargetTier = String(s.target_tier || "").toLowerCase();

    const eligible = j => {
        let m = {};
        try { m = JSON.parse(j.video_meta_json || "{}"); } catch { return false; }
        if (!m || typeof m !== "object") return false;
        if (m.media_missing || m.broken_link) return false;
        if (!resolveAssetForSlot(m,s.platform,s.format).url.trim()) return false;
        if (usedSet.has(j.job_id) || isAlreadyLiveOnPlat(j)) return false;
        const tier = String(m.tier || "t3").toLowerCase();
        if (tier === "l1" && s.format !== "long") return false;
        if (s.format === "long") return tier === "l1";
        if (slotIsCarousel) return isCarouselTier(tier);
        if (slotIsStatic && !slotIsVideo) return isStaticTier(tier);
        if (slotIsVideo) {
          if (s.platform === "youtube" && s.format === "shorts") return !isCarouselTier(tier);
          if (s.platform === "instagram" && s.format === "reels") return !isCarouselTier(tier);
          return !isStaticTier(tier) && !isCarouselTier(tier);
        }
        return true;
    };
    const matches=[];
    if (pool) matches.push(...pool.jobs.filter(eligible));
    else for (let offset=0;offset<250;offset+=25) {
      const rows=await env.DB.prepare(
        `SELECT job_id,topic,status,script_json,video_meta_json FROM jobs
         WHERE status IN ${statusFilter} AND brand_slug=? AND (?='' OR job_id=?)
         ORDER BY CASE WHEN status='published' THEN 1 ELSE 0 END, updated_at DESC, job_id LIMIT 25 OFFSET ?`
      ).bind(brandSlug,selected,selected,offset).all();
      matches.push(...rows.results.filter(eligible));
      if (rows.results.length<25 || matches.length>=6) break;
    }
    const candidates=matches.sort((a, b) => {
        let ma = {}, mb = {};
        try { ma = JSON.parse(a.video_meta_json || "{}"); } catch {}
        try { mb = JSON.parse(b.video_meta_json || "{}"); } catch {}
        const ta = String(ma.tier || "t3").toLowerCase();
        const tb = String(mb.tier || "t3").toLowerCase();
        const aExact = slotTargetTier && ta === slotTargetTier ? 1 : 0;
        const bExact = slotTargetTier && tb === slotTargetTier ? 1 : 0;
        return bExact - aExact;
      })
      .slice(0, pool ? 250 : 6);

    return {candidates,slotIsVideo,slotIsStatic,slotIsCarousel};
}

// One read-only pool per platform. Preview never runs generation or schedules posts.
export async function weeklyPlan(env,brand,now=new Date()) {
  const end=kyivYmdTimeToUtcIso(addDaysYmd(getKyivParts(now).ymd,7),"00:00");
  const rows=await env.DB.prepare(
    `SELECT slot_id,scheduled_utc,platform,format,target_tier FROM calendar_slots WHERE brand_slug=?
     AND scheduled_utc>=? AND scheduled_utc<? AND status='empty' AND job_id='' AND body_text='' AND title='' AND drive_url='' AND extra_text=''
     AND ((platform='youtube' AND format='shorts') OR (platform='instagram' AND format IN ('reels','carousel'))
       OR (platform='tiktok' AND format IN ('photo','video','carousel')))
     ORDER BY scheduled_utc,slot_id LIMIT 70`
  ).bind(brand,now.toISOString(),end).all();
  const pools=new Map(), plan=[];
  // Internal t1 / t2 are pure typography. Only untyped slots are flexible.
  const priority=s=>s.target_tier ? 0 : 1;
  for(const s of rows.results.sort((a,b)=>priority(a)-priority(b))) {
    const p=s.platform;
    if(!pools.has(p)){
      const used=await env.DB.prepare("SELECT DISTINCT job_id FROM calendar_slots WHERE brand_slug=? AND platform=? AND job_id!='' AND status!='skipped'").bind(brand,p).all();
      const live=await env.DB.prepare("SELECT title FROM analytics_videos WHERE brand_slug=? AND lower(platform)=? ORDER BY published_at DESC LIMIT 150").bind(brand,p).all();
      const jobs=await env.DB.prepare(
        `SELECT job_id,status,topic,script_json,video_meta_json FROM jobs WHERE brand_slug=?
          AND (status IN ('vaulted','scheduled') OR (status='published' AND ?!='youtube'))
          ORDER BY CASE WHEN status='published' THEN 1 ELSE 0 END,updated_at DESC,job_id LIMIT 250`
      ).bind(brand,p).all();
      pools.set(p,{used:new Set(used.results.map(x=>x.job_id)),live,jobs:jobs.results,byFormat:new Map()});
    }
    const pool=pools.get(p);
    const group=s.format+"|"+s.target_tier;
    if(!pool.byFormat.has(group)) pool.byFormat.set(group,(await vaultChoices(env,brand,s,"",pool)).candidates);
    const candidates=pool.byFormat.get(group);
    const tier=String(s.target_tier||"").toLowerCase();
    const j=candidates.find(row=>{
      if(pool.used.has(row.job_id)) return false;
      const m=JSON.parse(row.video_meta_json);
      const actual=String(m.tier||"").toLowerCase();
      if(!/^(t1(_[12])?|t2(_[12])?|t[345])$/.test(actual)) return false;
      if(tier && prettyTier(actual)!==prettyTier(tier)) return false;
      if(p==="tiktok" && m.tiktok_photo_inbox_confirmed) return false;
      if(s.format==="carousel" && (p==="instagram" ? !m.drive_url_4x5 : !m.drive_url_9x16)) return false;
      const asset=resolveAssetForSlot(m,p,s.format);
      return !asset.legacyVideo && /^https:\/\//i.test(asset.url);
    });
    if(j) pool.used.add(j.job_id);
    const key=j ? await templateRevision(brand,[s.slot_id,s.scheduled_utc,s.platform,s.format,s.target_tier,j.job_id,j.status,j.topic,j.video_meta_json,j.script_json]) : "";
    plan.push({s,j,key});
  }
  return plan.sort((a,b)=>a.s.scheduled_utc.localeCompare(b.s.scheduled_utc));
}

// A production unit can supply at most one window on each compatible platform.
const productionTiers=new Set(["t1","t1_1","t2","t2_1","t3","t4","t5"]);
const productionTier=x=>x==="t1_2"?"t1_1":x==="t2_2"?"t2_1":x;
const topicKey=x=>String(x||"").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
function queueJson(raw){
  try {return JSON.parse(raw||"{}")||{};} catch {return {};}
}

export async function productionQueue(env,brand,now=new Date()){
  const plan=await weeklyPlan(env,brand,now);
  const units=[];
  for(const {s,j} of plan){
    if(j) continue;
    const tier=productionTier(s.target_tier);
    if(!productionTiers.has(tier)) continue;
    let unit=units.find(u=>u.tier===tier && !u.slots.some(x=>x.platform===s.platform));
    if(!unit){
      unit={tier,slots:[]};
      units.push(unit);
    }
    unit.slots.push(s);
  }
  if(!units.length) return units;
  const jobs=await env.DB.prepare(
    `SELECT job_id,topic,voice,status,script_json,video_meta_json,updated_at FROM jobs WHERE brand_slug=?
     AND status IN ('idea','signal_pitch','pending_pitch','queued','pending_approval','waiting_flow_assets')
     ORDER BY CASE WHEN status IN ('queued','pending_approval','waiting_flow_assets') THEN 0 ELSE 1 END,updated_at DESC,job_id LIMIT 200`
  ).bind(brand).all();
  const history=await env.DB.prepare(
    `SELECT platform,title,views,tier FROM analytics_videos WHERE brand_slug=? AND views>0 AND title!=''
     AND datetime(published_at)>=datetime('now','-90 days') ORDER BY views DESC LIMIT 150`
  ).bind(brand).all();
  const prior=await env.DB.prepare(
    `SELECT topic FROM jobs WHERE brand_slug=? AND status IN ('published','vaulted','scheduled','queued','pending_approval','waiting_flow_assets')
     ORDER BY updated_at DESC LIMIT 500`
  ).bind(brand).all();
  const used=new Set([...prior.results.map(x=>topicKey(x.topic)),...history.results.map(x=>topicKey(x.title))]);
  const ideas=[];
  for(const job of jobs.results){
    const meta=queueJson(job.video_meta_json), script=queueJson(job.script_json);
    if(["queued","pending_approval","waiting_flow_assets"].includes(job.status)){
      const u=units.find(x=>!x.active && x.tier===productionTier(meta.tier));
      if(u) u.active=job;
      continue;
    }
    const key=topicKey(job.topic);
    if(!key||used.has(key)||meta.media_missing||meta.broken_link) continue;
    const tier=productionTier(String(script.production_tier||script.recommended_tier||"").toLowerCase());
    ideas.push({job,key,tier,locked:!!script.production_tier,words:new Set(key.split(" ").filter(x=>x.length>=5))});
  }
  for(const unit of units){
    if(unit.active) continue;
    const relevant=history.results.filter(r=>unit.slots.some(s=>s.platform===r.platform) &&
      (!r.tier||productionTier(r.tier)===unit.tier)).slice(0,12);
    let best=-1;
    for(const idea of ideas){
      if(used.has(idea.key)) continue;
      if(idea.tier && idea.tier!==unit.tier && !(["t1","t2"].includes(idea.tier)&&unit.tier===idea.tier+"_1"&&!idea.locked)) continue;
      const related=relevant.find(r=>topicKey(r.title).split(" ").some(w=>idea.words.has(w)));
      const score=(idea.tier===unit.tier?4:idea.tier?1:0)+(related?2:0);
      if(score<=best) continue;
      best=score;
      unit.idea=idea.job;
      unit.related=related;
    }
    if(unit.idea){
      used.add(topicKey(unit.idea.topic));
      unit.key=await templateRevision(brand,[unit.tier,unit.slots.map(s=>[s.slot_id,s.platform,s.format,s.scheduled_utc]),unit.idea]);
    }
  }
  return units;
}

// Work survives calendar changes. Read only the fields needed for the phone view.
const workFilter = "brand_slug=? AND status IN ('queued','pending_approval','waiting_flow_assets')";
const workFields = `job_id,topic,status,telegram_message_id,updated_at,video_meta_json,
  CASE WHEN json_valid(video_meta_json) THEN json_extract(video_meta_json,'$.tier') END AS tier,
  CASE WHEN json_valid(video_meta_json) THEN json_extract(video_meta_json,'$.dispatch_uncertain') END AS uncertain,
  CAST((strftime('%s','now')-strftime('%s',updated_at))/60 AS INTEGER) AS age`;

function workLabel(lang,job){
  if(job.status==="pending_approval") return t(lang,"work_review");
  if(job.status==="waiting_flow_assets") return t(lang,"work_flow");
  const cp=queueJson(job.video_meta_json)._stage1;
  if(cp && (cp.failed || job.age>=60)) return t(lang,"work_"+(cp.ticket?"dispatch":cp.step));
  if(job.uncertain) return t(lang,"prod_check");
  return t(lang,job.age>=60?"work_slow":"work_queued");
}

const workRef=(brand,j)=>templateRevision(brand,[j.job_id,j.status,j.telegram_message_id,j.updated_at,j.video_meta_json]);

function canResume(j) {
  const cp=queueJson(j.video_meta_json)._stage1;
  return j.status==="queued" && cp && (cp.failed || j.age>=60) && /^[\w-]{1,32}$/.test(j.job_id);
}
async function recoveryButton(brand,lang,j){
  return {text:t(lang,"work_resume")+" · "+j.job_id,callback_data:"cal_resume:"+j.job_id+"."+await workRef(brand,j)};
}

export async function checkProduction(env) {
  if(!env.TELEGRAM_CHAT_ID || !env.TELEGRAM_BOT_TOKEN) return;
  const brand=await getActiveBrand(env),lang=await getUiLang(env);
  const rows=await env.DB.prepare(`SELECT ${workFields} FROM jobs
    WHERE brand_slug=? AND status='queued' AND (datetime(updated_at)<=datetime('now','-60 minutes')
      OR CASE WHEN json_valid(video_meta_json) THEN json_extract(video_meta_json,'$._stage1.failed') END=1)
    AND NOT EXISTS (SELECT 1 FROM settings WHERE key='stage1_notice_'||jobs.job_id AND value=jobs.updated_at||':'||
      COALESCE(CASE WHEN json_valid(jobs.video_meta_json) THEN json_extract(jobs.video_meta_json,'$._stage1.run') END,''))
    ORDER BY updated_at LIMIT 3`).bind(brand).all();
  for(const j of rows.results){
    const key="stage1_notice_"+j.job_id,value=j.updated_at+":"+(queueJson(j.video_meta_json)._stage1?.run||"");
    const lock=await env.DB.prepare(`INSERT INTO settings(key,value)
      SELECT ?,? WHERE EXISTS (SELECT 1 FROM jobs WHERE job_id=? AND brand_slug=? AND status='queued' AND updated_at=? AND video_meta_json IS ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now') WHERE settings.value<>excluded.value`)
      .bind(key,value,j.job_id,brand,j.updated_at,j.video_meta_json).run();
    if(!lock.meta?.changes) continue;
    const kb=[[{text:t(lang,"work_title"),callback_data:"cal_work:0"}]];
    if(canResume(j)) kb.unshift([await recoveryButton(brand,lang,j)]);
    const sent=await tgApi(env.TELEGRAM_BOT_TOKEN,"sendMessage",{chat_id:env.TELEGRAM_CHAT_ID,
      text:"⚠️ "+trimShort(j.topic,110)+"\n"+workLabel(lang,j)+"\n#"+j.job_id,reply_markup:{inline_keyboard:kb}}).catch(()=>null);
    if(!sent?.ok) await env.DB.prepare("DELETE FROM settings WHERE key=? AND value=?").bind(key,value).run();
  }
}

async function resumeProduction(env,chatId,brand,lang,arg) {
  const note=k=>sendText(env.TELEGRAM_BOT_TOKEN,chatId,t(lang,k));
  const [id,ref]=arg.split(".");
  const j=await env.DB.prepare(`SELECT ${workFields},voice FROM jobs WHERE brand_slug=? AND job_id=?`).bind(brand,id).first();
  if(!j || !canResume(j) || await workRef(brand,j)!==ref) return note("cal_changed_pick");
  const meta=queueJson(j.video_meta_json), cp=meta._stage1;
  cp.ticket=crypto.randomUUID();
  cp.failed=false;
  const locked=JSON.stringify(meta);
  const lock=await env.DB.prepare(`UPDATE jobs SET video_meta_json=?,updated_at=datetime('now')
    WHERE brand_slug=? AND job_id=? AND status='queued' AND updated_at=? AND video_meta_json=?`)
    .bind(locked,brand,id,j.updated_at,j.video_meta_json).run();
  if(!lock.meta?.changes) return note("cal_changed_pick");
  const result=await dispatchWorkflow(env,RENDER_WORKFLOW,{brand,job_id:id,mode:cp.mode,tier:cp.tier,
    voice:j.voice||"Algenib",topic:"resume:"+cp.ticket}).catch(()=>({uncertain:true}));
  if(result.ok) return note("prod_started");
  if(result.uncertain || result.status>=500 || result.status===408) return note("prod_check");
  await env.DB.prepare("UPDATE jobs SET video_meta_json=?,updated_at=? WHERE job_id=? AND brand_slug=? AND status='queued' AND video_meta_json=?")
    .bind(j.video_meta_json,j.updated_at,id,brand,locked).run();
  return note("work_rejected");
}

async function workScreen(env,chatId,msgId,brand,lang,arg){
  const {n}=await env.DB.prepare("SELECT count(*) n FROM jobs WHERE "+workFilter).bind(brand).first();
  const page=Math.min(Number(arg)>>>0,Math.max(0,Math.ceil(n/5)-1));
  const {results}=await env.DB.prepare(`SELECT ${workFields} FROM jobs WHERE ${workFilter}
    ORDER BY CASE status WHEN 'pending_approval' THEN 0 WHEN 'waiting_flow_assets' THEN 1 ELSE 2 END,
    updated_at,job_id LIMIT 5 OFFSET ?`).bind(brand,page*5).all();
  const lines=[t(lang,"work_title")+" · "+n],kb=[];
  if(!n) lines.push(t(lang,"work_empty"));
  for(const [i,j] of results.entries()){
    const pos=page*5+i+1;
    lines.push("",pos+". "+(j.tier?trimShort(prettyTier(j.tier),12)+" · ":"")+trimShort(j.topic,110),
      workLabel(lang,j),"#"+trimShort(j.job_id,40)+(j.age>=0&&j.age!=null?" · "+t(lang,"work_age",{n:j.age}):""));
    if(canResume(j)) kb.push([await recoveryButton(brand,lang,j)]);
    if(j.status!=="queued" && Number.isSafeInteger(j.telegram_message_id) && j.telegram_message_id>0){
      kb.push([{text:"↩ "+pos+" · "+t(lang,"work_find"),callback_data:"cal_origin:"+j.telegram_message_id+"."+await workRef(brand,j)}]);
    }
  }
  const nav=[];
  if(page) nav.push({text:"‹",callback_data:"cal_work:"+(page-1)});
  if((page+1)*5<n) nav.push({text:"›",callback_data:"cal_work:"+(page+1)});
  if(nav.length) kb.push(nav);
  kb.push([{text:t(lang,"prod_title"),callback_data:"cal_queue:0"}]);
  return tgApi(env.TELEGRAM_BOT_TOKEN,msgId?"editMessageText":"sendMessage",{chat_id:chatId,...(msgId?{message_id:msgId}:{}),text:lines.join("\n"),reply_markup:{inline_keyboard:kb}});
}

// Reply to the original card without copying its approval buttons.
async function showOrigin(env,chatId,brand,lang,arg){
  const token=env.TELEGRAM_BOT_TOKEN;
  const match=/^([1-9]\d{0,15})\.([a-f0-9]{16})$/.exec(arg);
  const j=match && await env.DB.prepare(`SELECT ${workFields} FROM jobs WHERE ${workFilter}
    AND status!='queued' AND telegram_message_id=? LIMIT 1`).bind(brand,Number(match[1])).first();
  if(!j || await workRef(brand,j)!==match[2]) return sendText(token,chatId,t(lang,"cal_changed_pick"));
  const reply=await tgApi(token,"sendMessage",{chat_id:chatId,text:t(lang,"work_jump")+"\n"+trimShort(j.topic,110),
    reply_parameters:{message_id:j.telegram_message_id,allow_sending_without_reply:false}});
  if(reply?.error_code===400) return sendText(token,chatId,t(lang,"work_missing")+" #"+trimShort(j.job_id,40));
}

async function queueScreen(env,chatId,msgId,brand,lang,action,arg){
  const units=await productionQueue(env,brand);
  const kb=[], lines=[t(lang,"prod_title")];
  const label=u=>prettyTier(u.tier)+" · "+u.slots.map(x=>PLATFORMS[x.platform].short).join("+");
  if(action==="cal_review"){
    const u=units.find(x=>x.key && x.key===arg);
    if(!u) return sendText(env.TELEGRAM_BOT_TOKEN,chatId,t(lang,"cal_changed_pick"));
    const script=queueJson(u.idea.script_json);
    lines.push(label(u),...u.slots.map(s=>PLATFORMS[s.platform].short+" · "+formatKyivLabel(s.scheduled_utc)),
      "",trimShort(u.idea.topic,240),trimShort(String(script.hook||""),320));
    if(u.related) lines.push("",t(lang,"prod_related")+" · "+u.related.platform+" · "+fmtNum(lang,u.related.views)+" 👁",trimShort(u.related.title,100));
    lines.push("",t(lang,"prod_hint"));
    kb.push([{text:t(lang,"prod_start")+" · "+prettyTier(u.tier),callback_data:"cal_produce:"+u.key}]);
    kb.push([{text:t(lang,"prod_title"),callback_data:"cal_queue:0"}]);
  } else {
    const page=Math.min(Number(arg)>>>0,Math.max(0,Math.ceil(units.length/5)-1));
    kb.push([{text:t(lang,"work_title"),callback_data:"cal_work:0"}]);
    lines.push(t(lang,"prod_counts",{n:units.length,active:units.filter(u=>u.active).length,ideas:units.filter(u=>u.idea).length,missing:units.filter(u=>!u.idea&&!u.active).length}));
    for(const [i,u] of units.slice(page*5,page*5+5).entries()){
      const pos=String(page*5+i+1)+". "+label(u);
      lines.push("",pos+" · "+formatKyivLabel(u.slots[0].scheduled_utc));
      const job=u.active||u.idea;
      lines.push(job?(u.active?"⏳ ":"💡 ")+trimShort(job.topic,100):t(lang,"prod_need"));
      if(u.active && queueJson(job.video_meta_json).dispatch_uncertain) lines.push(t(lang,"prod_check"));
      if(!u.active) kb.push([{text:(u.idea?"💡 ":"🔍 ")+pos,callback_data:u.idea?"cal_review:"+u.key:"discover_signals:2|"+u.tier.split("_")[0]}]);
    }
    const nav=[];
    if(page)nav.push({text:"‹",callback_data:"cal_queue:"+(page-1)});
    if((page+1)*5<units.length)nav.push({text:"›",callback_data:"cal_queue:"+(page+1)});
    if(nav.length)kb.push(nav);
  }
  kb.push([{text:t(lang,"cal_plan"),callback_data:"cal_plan:0"}]);
  return tgApi(env.TELEGRAM_BOT_TOKEN,msgId?"editMessageText":"sendMessage",{chat_id:chatId,...(msgId?{message_id:msgId}:{}),text:lines.join("\n"),reply_markup:{inline_keyboard:kb}});
}

async function startProduction(env,chatId,brand,lang,key){
  const note=k=>sendText(env.TELEGRAM_BOT_TOKEN,chatId,t(lang,k));
  const unit=(await productionQueue(env,brand)).find(u=>u.key && u.key===key);
  if(!unit) return note("cal_changed_pick");
  const {idea:j,tier}=unit;
  const meta={...queueJson(j.video_meta_json),tier,production_key:key};
  if(isStaticTier(tier)||isCarouselTier(tier)) meta.visual_style=tier.endsWith("_1")?"photo":"pure";
  const claimed=await env.DB.prepare(
    `UPDATE jobs SET status='queued',video_meta_json=?,updated_at=datetime('now')
     WHERE job_id=? AND brand_slug=? AND status=? AND topic=? AND script_json IS ? AND video_meta_json IS ?
     AND NOT EXISTS (SELECT 1 FROM jobs WHERE brand_slug=? AND topic=? AND status IN ('queued','pending_approval','waiting_flow_assets','published','scheduled','vaulted'))
     AND NOT EXISTS (SELECT 1 FROM json_each(?) w WHERE NOT EXISTS (
       SELECT 1 FROM calendar_slots WHERE slot_id=json_extract(w.value,'$.slot_id') AND brand_slug=?
       AND body_text='' AND title='' AND drive_url='' AND extra_text=''
       AND scheduled_utc=json_extract(w.value,'$.scheduled_utc') AND scheduled_utc>? AND status='empty' AND job_id=''
       AND target_tier=json_extract(w.value,'$.target_tier') AND platform=json_extract(w.value,'$.platform') AND format=json_extract(w.value,'$.format')))`
  ).bind(JSON.stringify(meta),j.job_id,brand,j.status,j.topic,j.script_json,j.video_meta_json,brand,j.topic,JSON.stringify(unit.slots),brand,new Date().toISOString()).run();
  if(!claimed.meta?.changes) return note("cal_changed_pick");
  const mode=tier==="t4"?"t4_kit":tier==="t5"?"t5_kit":"render";
  const result=await dispatchWorkflow(env,RENDER_WORKFLOW,{brand,topic:j.topic,voice:j.voice||"Algenib",job_id:j.job_id,mode,tier:tier.split("_")[0]}).catch(()=>({uncertain:true}));
  if(result.ok) return sendText(env.TELEGRAM_BOT_TOKEN,chatId,t(lang,"prod_started")+" · "+prettyTier(tier)+" · "+trimShort(j.topic,100));
  if(result.uncertain||result.status>=500||result.status===408){
    await env.DB.prepare("UPDATE jobs SET video_meta_json=json_set(video_meta_json,'$.dispatch_uncertain',1) WHERE job_id=? AND brand_slug=? AND status='queued' AND video_meta_json=?")
      .bind(j.job_id,brand,JSON.stringify(meta)).run();
    await recordInterruption(env,{brandSlug:brand,jobId:j.job_id,reason:"Production dispatch status unknown. Check GitHub before retry."});
    return note("prod_check");
  }
  await env.DB.prepare("UPDATE jobs SET status=?,video_meta_json=?,updated_at=? WHERE job_id=? AND brand_slug=? AND status='queued' AND video_meta_json=?")
    .bind(j.status,j.video_meta_json,j.updated_at,j.job_id,brand,JSON.stringify(meta)).run();
  return note("p_toast_launch_err");
}

async function showPlan(env,brand,lang,chatId,msgId,arg) {
  const plan=await weeklyPlan(env,brand);
  const page=Math.min(Math.max(0,Math.ceil(plan.length/6)-1),Number(arg)>>>0);
  const found=plan.filter(x=>x.j).length;
  const lines=[t(lang,"cal_plan"),t(lang,"cal_plan_summary",{total:plan.length,found,missing:plan.length-found}),t(lang,"cal_plan_hint")];
  const missing=new Map();
  for(const {s,j} of plan) if(!j){
    const group=PLATFORMS[s.platform].short+" "+(prettyTier(s.target_tier)||s.format);
    missing.set(group,(missing.get(group)||0)+1);
  }
  if(missing.size) lines.push("🔴 "+[...missing].map(([group,n])=>group+" × "+n).join(" · "));
  const kb=[];
  for(const {s,j,key} of plan.slice(page*6,page*6+6)){
    const label=formatKyivLabel(s.scheduled_utc);
    const tag=formatSlotTag(s.platform,s.format,s.target_tier);
    lines.push("",label+" · "+tag, j ? "📦 "+trimShort(String(j.topic||j.job_id).replace(/\s+/g," "),68) : "🔴 "+t(lang,"cal_need"));
    kb.push([{text:(j?t(lang,"cal_plan_assign"):"🔴")+" "+PLATFORMS[s.platform].short+" · "+label,callback_data:j?"cal_match:"+key:slotAction("cal_open",s.slot_id,"gaps~0")}]);
  }
  const nav=[];
  if(page) nav.push({text:"‹",callback_data:"cal_plan:"+(page-1)});
  if(plan.length>6*(page+1)) nav.push({text:"›",callback_data:"cal_plan:"+(page+1)});
  if(nav.length) kb.push(nav);
  kb.push([{text:t(lang,"prod_title"),callback_data:"cal_queue:0"}]);
  kb.push([{text:t(lang,"cal_check"),callback_data:"cal_check:0"},{text:t(lang,"cal_btn_autotime"),callback_data:"cal_autotime:preview"}]);
  kb.push([{text:t(lang,"cal_btn_open_7d"),callback_data:"cal_view:week"}]);
  await tgApi(env.TELEGRAM_BOT_TOKEN,msgId?"editMessageText":"sendMessage",{chat_id:chatId,...(msgId?{message_id:msgId}:{}),text:lines.join("\n"),reply_markup:{inline_keyboard:kb}});
}

export async function handleCalendarCallback(env, ctx, chatId, cb, action, arg) {
  const lang = await getUiLang(env);
  if (!action.startsWith("cal_")) return false;
  const token = env.TELEGRAM_BOT_TOKEN;
  const msgId = cb?.message?.message_id || null;
  const brandSlug = await getActiveBrand(env);
  let checkedSlot = null;
  if (["cal_done","cal_del","cal_ready","cal_snooze","cal_gen","cal_pub_now"].includes(action)) {
    const {id,back} = slotLocation(arg);
    const key = id.split("!")[0];
    checkedSlot = await env.DB.prepare("SELECT * FROM calendar_slots WHERE slot_id=? AND brand_slug=?")
      .bind(key,brandSlug).first();
    if (!checkedSlot || id !== await slotButtonId(checkedSlot)) {
      const closed = checkedSlot?.status === "published";
      await tgApi(token,"answerCallbackQuery",{callback_query_id:cb.id,
        text:t(lang,closed ? "cal_toast_already_pub" : checkedSlot ? "cal_review_current" : "cal_slot_missing")});
      // Older Stage 2 messages have only the ID. Keep their original report intact.
      if (checkedSlot && !closed && checkedSlot.status !== "skipped")
        await sendSlotCard(env,chatId,key,null,back);
      return true;
    }
    arg = action === "cal_del" ? key + "|" + back : key;
  }
  if(["cal_work","cal_resume","cal_origin","cal_queue","cal_review","cal_produce"].includes(action)){
    await tgApi(token,"answerCallbackQuery",{callback_query_id:cb.id});
    if(action==="cal_work") await workScreen(env,chatId,msgId,brandSlug,lang,arg);
    else if(action==="cal_resume") await resumeProduction(env,chatId,brandSlug,lang,arg);
    else if(action==="cal_origin") await showOrigin(env,chatId,brandSlug,lang,arg);
    else if(action==="cal_produce") await startProduction(env,chatId,brandSlug,lang,arg);
    else await queueScreen(env,chatId,msgId,brandSlug,lang,action,arg);
    return true;
  }
  const fromPlan=action==="cal_match";
  let selection=null;
  if(action==="cal_plan" || fromPlan){
    await tgApi(token,"answerCallbackQuery",{callback_query_id:cb.id});
    if(!fromPlan) {
      await showPlan(env,brandSlug,lang,chatId,msgId,arg);
      return true;
    }
    selection=(await weeklyPlan(env,brandSlug)).find(x=>x.j && x.key===arg);
    if(!selection){
      await sendText(token,chatId,t(lang,"cal_changed_pick"));
      return true;
    }
    action="cal_attach";
    arg=selection.s.slot_id+"|"+selection.j.job_id;
  }
  if (!["cal_autotime", "cal_view", "cal_open", "cal_fill_next", "cal_tpl_toggle"].includes(action)) await ensureCalendarTables(env);

  if (action === "cal_check") {
    await tgApi(token,"answerCallbackQuery",{callback_query_id:cb.id});
    const check = await readiness(env,brandSlug,lang);
    // Exact, one-to-one matches only. Allow a full day for analytics ingestion.
    const coverage = await env.DB.prepare(`
      SELECT count(*) AS total,count(l.analytics_id) AS linked,
        count(*) FILTER (WHERE c.platform='tiktok' AND l.analytics_id IS NULL
          AND c.external_id GLOB '*[^0-9]*' AND CASE WHEN json_valid(c.publish_receipt_json)
            THEN json_extract(c.publish_receipt_json,'$.mode') IN ('inbox','processing','photo_inbox')
            ELSE 0 END) AS inbox
      FROM calendar_slots c
      LEFT JOIN analytics_slot_links l ON l.slot_id=c.slot_id
      WHERE c.brand_slug=? AND c.status='published' AND trim(c.external_id)!=''
        AND c.platform IN ('instagram','threads','tiktok','youtube','telegram')
        AND datetime(c.scheduled_utc) BETWEEN datetime('now','-8 days') AND datetime('now','-1 day')
    `).bind(brandSlug).first().catch(()=>null);
    if (coverage?.total) {
      const comparable = coverage.total - coverage.inbox;
      check.lines.push("");
      if (comparable) check.lines.push(t(lang,"cal_links",{n:coverage.linked,total:comparable}));
      if (coverage.inbox) check.lines.push(t(lang,"cal_inbox_refs",{n:coverage.inbox}));
    }
    const buttons = check.alerts.slice(0,6).map(a=>[{text:a.label,callback_data:"cal_open:"+a.id}]);
    buttons.push([{text:t(lang,"cal_btn_fill_next"),callback_data:"cal_fill_next:0"},
      {text:t(lang,"cal_btn_autotime"),callback_data:"cal_autotime:preview"}]);
    buttons.push([{text:t(lang,"cal_btn_open_7d"),callback_data:"cal_view:week"},{text:t(lang,"cal_plan"),callback_data:"cal_plan:0"}]);
    await tgApi(token,msgId?"editMessageText":"sendMessage",{chat_id:chatId,...(msgId?{message_id:msgId}:{}),
      text:check.lines.join("\n"),reply_markup:{inline_keyboard:buttons}});
    return true;
  }

  if (action === "cal_view") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_cal") });
    await sendCalendarView(env, chatId, arg || "today", msgId);
    return true;
  }

  if (action === "cal_open") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    const { id, back } = slotLocation(arg);
    await sendSlotCard(env, chatId, id, msgId, back);
    return true;
  }

  if (action === "cal_tierstats") {
    const data = await computeTierPerformance(env, brandSlug);
    if (arg === "apply") {
      const applied = await applyTierRecommendations(env, brandSlug, data.recommendations);
      await tgApi(token, "answerCallbackQuery", {
        callback_query_id: cb.id,
        text: applied.length ? t(lang, "cal_tier_updated", { n: applied.length }) : t(lang, "cal_tier_none"),
      });
      if (applied.length) {
        const desc = applied.map((r) => `• ${PLATFORMS[r.platform]?.short || r.platform}: <b>${prettyTier(r.fromTier)} → ${prettyTier(r.toTier)}</b> (×${r.lift})`).join("\n");
        await tgApi(token, "sendMessage", {
          chat_id: chatId,
          text: t(lang, "cal_tier_applied", { desc }),
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [[{ text: t(lang, "cal_btn_open_7d"), callback_data: "cal_view:week" }]] },
        });
      }
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    const lines = [
      t(lang, "cal_tier_hdr"),
      t(lang, "cal_tier_matched", { m: data.matched, total: data.totalTracked }),
      "",
    ];
    if (!data.stats.length) {
      lines.push(t(lang, "cal_tier_empty"));
    } else {
      for (const plat of ["tiktok", "instagram", "youtube"]) {
        const pRows = data.stats.filter((x) => x.platform === plat);
        if (!pRows.length) continue;
        const pMeta = PLATFORMS[plat] || { icon: "📌", name: plat };
        lines.push(`<b>${pMeta.icon} ${pMeta.name}</b>`);
        for (const r of pRows) {
          const wNote = r.avgWatch ? ` · ${t(lang, "cal_fw_short", { n: r.avgWatch })}` : "";
          lines.push(t(lang, "cal_tier_row", { tier: prettyTier(r.tier), n: r.n, med: r.medianViews, w: wNote }));
        }
        lines.push("");
      }
    }
    const kb = [];
    if (data.recommendations.length) {
      lines.push(t(lang, "cal_tier_recs_hdr"));
      for (const rec of data.recommendations) {
        lines.push(t(lang, "cal_tier_rec_row", { plat: PLATFORMS[rec.platform]?.short || rec.platform, to: prettyTier(rec.toTier), lift: rec.lift, from: prettyTier(rec.fromTier), win: rec.winnerMedian, lose: rec.loserMedian }));
      }
      kb.push([{ text: t(lang, "cal_btn_tier_apply"), callback_data: "cal_tierstats:apply" }]);
    } else {
      lines.push(t(lang, "cal_tier_note"));
    }
    kb.push([{ text: t(lang, "cal_btn_back_grid"), callback_data: "cal_view:grid" }]);
    const payload = { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", reply_markup: { inline_keyboard: kb } };
    if (msgId) await tgApi(token, "editMessageText", { ...payload, message_id: msgId });
    else await tgApi(token, "sendMessage", payload);
    return true;
  }

  if (action === "cal_repack") {
    if (/^apply![a-f0-9]{16}$/.test(arg)) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_repacking") });
      let res;
      try {
        res = await repackUnpublishedCalendar(env, brandSlug, arg.slice(6));
      } catch {
        await sendText(token, chatId, t(lang, "cal_repack_review"));
        return true;
      }
      await tgApi(token, "sendMessage", {
        chat_id: chatId,
        text: t(lang, "cal_repack_done", { moved: res.moved, kept: res.keptPublished }),
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[{ text: t(lang, "cal_btn_open_7d"), callback_data: "cal_view:week" }]] },
      });
      return true;
    }
    let revision, unpubCnt, pubCnt;
    try {
      const { snapshot } = await env.DB.prepare(REPACK_SNAPSHOT).bind(brandSlug).first();
      const state = JSON.parse(snapshot);
      const preview = planRepack(state, new Date());
      revision = await templateRevision(brandSlug, [snapshot, preview.changes]);
      unpubCnt = state.slots.filter(s => ["draft","ready"].includes(s.status) && !s.sent && s.source !== "yt_l1_crosspost").length;
      pubCnt = preview.keptPublished;
    } catch {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_repack_review"), show_alert: true });
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    const payload = {
      chat_id: chatId,
      text: [
        t(lang, "cal_repack_hdr"),
        "",
        t(lang, "cal_repack_unpub", { n: unpubCnt }),
        t(lang, "cal_repack_pub", { n: pubCnt }),
        "",
        t(lang, "cal_repack_what"),
        t(lang, "cal_repack_s1"),
        t(lang, "cal_repack_s2"),
        t(lang, "cal_repack_s3"),
      ].join("\n"),
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [{ text: t(lang, "cal_btn_repack_yes"), callback_data: "cal_repack:apply!" + revision }],
          [{ text: t(lang, "cal_btn_cancel"), callback_data: "cal_view:grid" }],
        ],
      },
    };
    if (msgId) await tgApi(token, "editMessageText", { ...payload, message_id: msgId });
    else await tgApi(token, "sendMessage", payload);
    return true;
  }

  if (action === "cal_autotime") {
    // Legacy apply buttons are intentionally read-only too.
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_at_safe") });
    const { comparisons, progress } = await computeOptimalPublishTimes(env, brandSlug);
    const report = [
      t(lang, "cal_at_hdr"),
      t(lang, "cal_at_safe"),
      t(lang, "cal_at_hint"),
      ...comparisons.map(({ label, hours }) => "\n<b>" + escapeHtml(label) + "</b>\n" +
        hours.map(h => h.hour + ":00 · " + fmtNum(lang, h.median) + " (n=" + h.n + ")").join("\n")),
      ...comparisons.filter(x=>x.hours[0].median>x.hours[1].median).slice(0,5).map(({label,hours})=>
        t(lang,"cal_at_test")+" · "+escapeHtml(label)+" · "+hours[0].hour+":00"),
      progress.length || !comparisons.length ? t(lang, "cal_at_nodata") : "",
      ...progress.slice(0,8).map(x=>escapeHtml(x.label)+" · "+x.samples.join(" / ")) ,
    ].join("\n");

    const payload = {
      chat_id: chatId,
      text: report,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [{ text: t(lang, "cal_btn_back_grid"), callback_data: "cal_view:grid" }],
        ],
      },
    };
    if (msgId) {
      await tgApi(token, "editMessageText", { ...payload, message_id: msgId });
    } else {
      await tgApi(token, "sendMessage", payload);
    }
    return true;
  }

  if (action === "cal_tpl_toggle") {
    const [tplId, backDow, revision, origin] = String(arg || "").split("|");
    const target = await toggleCurrentTemplate(env, brandSlug, tplId, backDow, revision);
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: !target ? t(lang, "cal_toast_cal") : target.enabled ? t(lang, "cal_toast_enabled") : t(lang, "cal_toast_disabled"),
    });
    await sendCalendarView(env, chatId, origin==="p" ? (target ? "schedule_"+target.platform : "channels") : backDow ? `grid_${backDow}` : "grid", msgId);
    return true;
  }

  if (action === "cal_fill_next") {
    const now = new Date();
    const end = kyivYmdTimeToUtcIso(addDaysYmd(getKyivParts(now).ymd, 7), "00:00");
    const nextGap = await env.DB.prepare(
      `SELECT slot_id FROM calendar_slots
       WHERE brand_slug = ? AND ${GAP_SQL}
         AND scheduled_utc >= ? AND scheduled_utc < ?
       ORDER BY scheduled_utc, slot_id LIMIT 1`
    ).bind(brandSlug, now.toISOString(), end).first();
    if (!nextGap) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_all_filled") });
      await sendText(token, chatId, t(lang, "cal_all_filled"));
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_gap") });
    await sendSlotCard(env, chatId, nextGap.slot_id, null);
    return true;
  }

  if (action === "cal_pick_vid") {
    const s = await env.DB.prepare(`SELECT * FROM calendar_slots WHERE slot_id = ? AND brand_slug=? AND status='empty'`).bind(arg,brandSlug).first();
    if (!s) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_slot_missing") });
      return true;
    }
    const {candidates,slotIsVideo,slotIsStatic,slotIsCarousel}=await vaultChoices(env,brandSlug,s);
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    if (!candidates.length) {
      const noun = slotIsCarousel ? t(lang, "cal_noun_car") : (slotIsStatic || s.format === "stories") ? t(lang, "cal_noun_card") : t(lang, "cal_noun_vid");
      const fbRows = slotIsVideo
        ? [[{ text: t(lang, "cal_btn_3vid"), callback_data: "discover_signals:3|t4" }]]
        : slotIsCarousel
          ? [
              [{ text: t(lang, "cal_btn_t2topic"), callback_data: "discover_signals:3|t2" }],
              [{ text: t(lang, "cal_btn_gentxt"), callback_data: `cal_gen:${await slotButtonId(s)}` }],
            ]
          : [
              [{ text: t(lang, "cal_btn_t1topic"), callback_data: "discover_signals:3|t1" }],
              [{ text: t(lang, "cal_btn_gentxt"), callback_data: `cal_gen:${await slotButtonId(s)}` }],
            ];
      await tgApi(token, "sendMessage", {
        chat_id: chatId,
        text: t(lang, "cal_vault_none", { noun, plat: escapeHtml(PLATFORMS[s.platform]?.name || s.platform) }),
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: fbRows },
      });
      return true;
    }

    const kb = candidates.map((j) => {
      let sc = {};
      let m = {};
      try { sc = JSON.parse(j.script_json || "{}") || {}; } catch {}
      try { m = JSON.parse(j.video_meta_json || "{}"); } catch {}
      const tierTag = prettyTier(m.tier || "t3");
      const prefix = j.status === "published" ? "♻️" : "📦";
      const title = trimShort(sc.title || j.topic || j.job_id, 29);
      return [{ text: `${prefix} [${tierTag}] ${title}`, callback_data: `cal_attach:${s.slot_id}|${j.job_id}` }];
    });
    kb.push([
      slotIsVideo
        ? { text: t(lang, "cal_btn_create_vid"), callback_data: "discover_signals:3" }
        : { text: t(lang, "cal_btn_gen_scratch"), callback_data: `cal_gen:${await slotButtonId(s)}` },
    ]);
    const pickNoun = slotIsCarousel ? t(lang, "cal_pick_car") : slotIsStatic ? t(lang, "cal_pick_card") : t(lang, "cal_pick_vid");
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: t(lang, "cal_radar_hdr", { tag: formatSlotTag(s.platform, s.format), noun: pickNoun }),
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: kb },
    });
    return true;
  }

  if (action === "cal_attach") {
    const [slotId, jobId] = String(arg || "").split("|");
    const s = await env.DB.prepare(`SELECT * FROM calendar_slots WHERE slot_id = ? AND brand_slug = ? AND status = 'empty'`).bind(slotId, brandSlug).first();
    const j = s && jobId && (await vaultChoices(env,brandSlug,s,jobId)).candidates[0];
    if (fromPlan && (!s || !j || selection.s.scheduled_utc!==s.scheduled_utc || selection.s.platform!==s.platform ||
        selection.s.format!==s.format || selection.s.target_tier!==s.target_tier || selection.j.video_meta_json!==j.video_meta_json ||
        selection.j.script_json!==j.script_json || selection.j.topic!==j.topic || selection.j.status!==j.status)){
      await sendText(token,chatId,t(lang,"cal_changed_pick"));
      return true;
    }
    if (!s || !j) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_changed_pick") });
      return true;
    }
    if(!fromPlan) await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_adapting") });
    const work = async () => {
      try {
        let meta = {};
        let sc = {};
        try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
        try { sc = JSON.parse(j.script_json || "{}") || {}; } catch {}
        const driveUrl = resolveAssetForSlot(meta, s.platform, s.format).url.trim();
        const jobTier = String(meta.tier || s.target_tier || "").trim().toLowerCase();
        const gen = await generateSlotContent(env, brandSlug, s, j);
        if (s.platform === "threads" && s.format === "text" && !gen.ok) {
          await sendText(token, chatId, t(lang, "cal_err_gen_post", { err: gen.error }));
          return;
        }
        const title = String(sc.title || j.topic || gen.title || jobId).trim();
        const rawBodyText = s.platform === "youtube" && s.format === "shorts"
          ? clampYtTitle(String(sc.youtube_title || title).trim(), 100, true)
          : (gen.ok && gen.body_text ? gen.body_text : String((s.platform==="instagram" && sc.instagram_caption) || (s.platform==="telegram" && sc.telegram_caption) || sc.tiktok_seo_caption || title));
        const bodyText = ensureSlotHashtags(s.platform, s.format, rawBodyText, sc);
        const extraText = s.platform==="youtube" && ["shorts","long"].includes(s.format)
          ? nativeCopy("youtube","description",gen.extra_text || sc.youtube_description,sc)
          : nativeCopy("reply","text",gen.extra_text || sc.first_comment);
        const updated = await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'ready', job_id = ?, title = ?, body_text = ?, extra_text = ?, drive_url = ?, target_tier = COALESCE(NULLIF(?, ''), target_tier), reminder_sent = 0, updated_at = datetime('now')
           WHERE slot_id = ? AND status = 'empty' AND brand_slug=? AND platform=? AND format=? AND scheduled_utc=? AND target_tier IS ?
             AND (?=0 OR (scheduled_utc>? AND job_id='' AND title='' AND body_text='' AND extra_text='' AND drive_url=''))
             AND EXISTS (SELECT 1 FROM jobs WHERE job_id=? AND brand_slug=? AND status=? AND video_meta_json IS ? AND script_json IS ? AND topic IS ?)
             AND NOT EXISTS (SELECT 1 FROM calendar_slots other WHERE other.brand_slug=? AND other.platform=? AND (?=1 OR other.format=?)
               AND other.job_id=? AND other.status!='skipped')`
        ).bind(jobId, title, bodyText, extraText, driveUrl, jobTier, slotId,brandSlug,s.platform,s.format,s.scheduled_utc,s.target_tier,
          Number(fromPlan),new Date().toISOString(),jobId,brandSlug,j.status,j.video_meta_json,j.script_json,j.topic,brandSlug,s.platform,Number(fromPlan),s.format,jobId).run();
        if (!updated.meta?.changes) {
          await sendText(token, chatId, t(lang, "cal_changed_pick"));
          return;
        }
        if(fromPlan) {
          await sendText(token,chatId,"✅ "+formatKyivLabel(s.scheduled_utc)+" · "+formatSlotTag(s.platform,s.format,jobTier)+" · "+trimShort(title,70));
          await showPlan(env,brandSlug,lang,chatId,msgId,0);
        } else await sendSlotCard(env, chatId, slotId, msgId);
      } catch (err) {
        await sendText(token, chatId, t(lang, "cal_err_attach", { err: String(err).slice(0, 160) }));
      }
    };
    if (ctx?.waitUntil) ctx.waitUntil(work());
    else await work();
    return true;
  }

  if (action === "cal_gen") {
    const s = checkedSlot;
    if (!["empty","draft","ready"].includes(s.status)) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_slot_missing") });
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_gen") });
    const work = async () => {
      try {
        const gen = await generateSlotContent(env, brandSlug, s, null);
        if (!gen.ok) {
          await sendText(token, chatId, t(lang, "cal_err_gen_post", { err: gen.error }));
          return;
        }
        const nextStatus = needsManualVisual(s.platform, s.format) ? "draft" : "ready";
        const updated = await env.DB.prepare(
          `UPDATE calendar_slots SET status = ?, title = ?, body_text = ?, extra_text = ?, reminder_sent = 0,
               publish_receipt_json = COALESCE(?, publish_receipt_json), updated_at = datetime('now')
           WHERE slot_id = ? AND ${sameSlot}`
        ).bind(nextStatus, gen.title || t(lang, "cal_new_post"), gen.body_text, gen.extra_text,
          gen.threadsSource ? JSON.stringify({ ...slotReceipt(s), threads_source: gen.threadsSource }) : null,
          s.slot_id, ...actionValues(s)).run();
        if (!updated.meta?.changes) {
          await sendText(token, chatId, t(lang, "cal_slot_missing"));
          return;
        }
        await sendSlotCard(env, chatId, s.slot_id, msgId);
      } catch (err) {
        await sendText(token, chatId, t(lang, "cal_err_gen", { err: String(err).slice(0, 160) }));
      }
    };
    if (ctx?.waitUntil) ctx.waitUntil(work());
    else await work();
    return true;
  }

  if (action === "cal_spread") {
    const jobId = arg;
    const j = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ? AND brand_slug = ? AND status IN ('vaulted','scheduled','published')`).bind(jobId, brandSlug).first();
    if (!j || j.broken_link) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_content_missing") });
      return true;
    }
    const createdLines = [];
    let title, isCard, isCar, tierBadge;
    try {
      await syncCalendarWindow(env, brandSlug, { force: true });
      const meta = JSON.parse(j.video_meta_json || "{}");
      const sc = JSON.parse(j.script_json || "{}") || {};
      if (meta.broken_link || meta.media_missing || String(meta.tier).toLowerCase() === "l1") {
        await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_content_missing"), show_alert: true });
        return true;
      }
      const tier = String(meta.tier || "t3").toLowerCase();
      tierBadge = prettyTier(tier);
      isCar = isCarouselTier(tier);
      isCard = isStaticTier(tier);
      const toastMsg =
        isCar ? t(lang, "cal_toast_spread_car", { tier: tierBadge }) :
        isCard ? t(lang, "cal_toast_spread_card", { tier: tierBadge }) :
        t(lang, "cal_toast_spread_vid", { tier: tierBadge });
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: toastMsg });

      title = String(sc.title || j.topic || jobId).trim();
      const ytTitleRaw = String(sc.youtube_title || title).trim();
      const ytTitle = clampYtTitle(ytTitleRaw, 100, true);
      const ytDesc = nativeCopy("youtube","description",sc.youtube_description || sc.tiktok_seo_caption,sc);
      const ttCap = nativeCopy("tiktok","video",sc.tiktok_seo_caption || sc.caption || title,sc);
      const igBase = sc.instagram_caption || [sc.hook || title, sc.tiktok_seo_caption || sc.youtube_description].filter(Boolean).join("\n\n");
      const igCap = nativeCopy("instagram","post",igBase,sc);
      const tgCap = nativeCopy("telegram","post",sc.telegram_caption || sc.caption || title);
      const firstComment = String(sc.first_comment || sc.t1_closing || "").trim();

      const tpl = await getCalendarTemplate(env, brandSlug);
      const tplTime = (plat, fmt, defTime) => {
        const hit = tpl.find((x) => x.platform === plat && x.format === fmt && x.enabled) || tpl.find((x) => x.platform === plat && x.format === fmt);
        return hit?.time || defTime;
      };

      let plan = [];
      if (isCard) {
        plan = [
          { platform: "telegram", format: "photo", fallbackTime: "19:15", body: tgCap, extra: "", sameDayAuto: true },
          { platform: "tiktok", format: "photo", fallbackTime: tplTime("tiktok", "photo", "19:25"), body: ttCap, extra: firstComment },
          { platform: "instagram", format: "reels", fallbackTime: tplTime("instagram", "reels", "19:30"), body: igCap, extra: firstComment },
          { platform: "youtube", format: "shorts", fallbackTime: tplTime("youtube", "shorts", "19:35"), body: ytTitle, extra: ytDesc },
        ];
      } else if (isCar) {
        plan = [
          { platform: "telegram", format: "carousel", fallbackTime: "19:15", body: tgCap, extra: "", sameDayAuto: true },
          { platform: "tiktok", format: "carousel", fallbackTime: tplTime("tiktok", "carousel", "19:25"), body: ttCap, extra: firstComment },
          { platform: "instagram", format: "carousel", fallbackTime: tplTime("instagram", "carousel", "19:30"), body: igCap, extra: firstComment },
        ];
      } else {
        plan = [
          { platform: "tiktok", format: "video", fallbackTime: tplTime("tiktok", "video", "19:25"), body: ttCap, extra: firstComment },
          { platform: "instagram", format: "reels", fallbackTime: tplTime("instagram", "reels", "19:30"), body: igCap, extra: firstComment },
          { platform: "youtube", format: "shorts", fallbackTime: tplTime("youtube", "shorts", "19:35"), body: ytTitle, extra: ytDesc },
          { platform: "telegram", format: "video", fallbackTime: "19:30", body: tgCap, extra: "", sameDayAuto: true },
        ];
      }

      const now = new Date();
      const nowIsoStr = now.toISOString();
      const todayYmd = getKyivParts(now).ymd;
      const { snapshot } = await env.DB.prepare(REPACK_SNAPSHOT).bind(brandSlug).first();
      const state = JSON.parse(snapshot);
      if (JSON.stringify(tpl) !== JSON.stringify(state.template ? JSON.parse(state.template) : DEFAULT_TEMPLATE))
        throw new Error("Template changed");
      const startUtc = kyivYmdTimeToUtcIso(todayYmd, "00:00");
      const slots = state.slots.filter(s => s.at >= startUtc || s.job === jobId);
      const occupied = new Set(), mediaDays = new Set(), manualDays = new Set();
      const existing = new Map();
      const dates = new Map();
      function dateOf(at) {
        if (!dates.has(at)) dates.set(at, getKyivParts(new Date(at)).ymd);
        return dates.get(at);
      }
      for (const s of slots) {
        if (s.status === "empty" && s.clean) continue;
        occupied.add(s.platform + "|" + s.at);
        if (s.status === "skipped") continue;
        if (dailyMedia(s.platform,s.format)) mediaDays.add(s.platform + "|" + dateOf(s.at));
        if (s.job === jobId) {
          existing.set(s.platform,s);
          if (!["telegram","threads"].includes(s.platform)) manualDays.add(dateOf(s.at));
        }
      }
      const writes = [], retire = [];
      let minYmd = todayYmd, earliest = "";
      for (const step of plan) {
        const {platform, format} = step;
        const tag = formatSlotTag(platform,format);
        const prior = existing.get(platform);
        let at = prior?.at;
        if (prior) {
          createdLines.push(t(lang,"cal_spread_exists",{tag,dt:formatKyivLabel(at)}));
        } else {
          if (hasExternalReceiptForPlat(meta, platform) || (platform === "youtube" && j.status === "published")) {
            createdLines.push(tag + " · " + t(lang,platform==="tiktok" ? "cal_st_processing" : hasExternalReceiptForPlat(meta,platform) ? "cal_st_published" : "cal_st_match"));
            continue;
          }
          const url = resolveAssetForSlot(meta,platform,format).url.trim();
          if (!url) {
            await sendText(token,chatId,tag+" · "+t(lang,"cal_missing"));
            return true;
          }
          const start = step.sameDayAuto ? todayYmd : minYmd;
          const matches = tpl.filter(x => x.platform === platform && x.format === format);
          const free = day => !mediaDays.has(platform + "|" + day) && (step.sameDayAuto || !manualDays.has(day));
          const empties = slots.filter(s => s.status === "empty" && s.clean && s.platform === platform);
          const options = empties.filter(s => s.format === format && s.at > nowIsoStr && dateOf(s.at) >= start
            && free(dateOf(s.at)) && !occupied.has(platform + "|" + s.at)
            && (!matches.length || matches.some(x => x.enabled && x.dow === getKyivParts(new Date(s.at)).dow
              && kyivYmdTimeToUtcIso(dateOf(s.at),x.time) === s.at)));
          const empty = options.find(s => s.tier === tier) || options[0];
          at = empty?.at;
          const dow = getKyivParts(new Date(kyivYmdTimeToUtcIso(start,"12:00"))).dow;
          for (let d = 0; !at && d < 366; d++) {
            const day = addDaysYmd(start,d);
            if (!free(day)) continue;
            const times = matches.length ? matches.filter(x => x.enabled && x.dow === (dow-1+d)%7+1).map(x=>x.time).sort() : [step.fallbackTime];
            for (const time of times) {
              const candidate = kyivYmdTimeToUtcIso(day,time);
              if (candidate > nowIsoStr && !occupied.has(platform + "|" + candidate)
                && !empties.some(s => s.at === candidate && s.source !== "template")) {
                at = candidate;
                break;
              }
            }
          }
          if (!at) throw new Error("No free occurrence");
          for (const s of empties) {
            if (s.id !== empty?.id && s.source === "template" && dateOf(s.at) === dateOf(at)
                && (s.at === at || dailyMedia(platform,s.format))) retire.push(s.id);
          }
          writes.push({...step, id: empty?.id || makeSlotId(), fill: !!empty, at, url});
          createdLines.push("• 🟢 " + formatKyivLabel(at) + " · " + tag);
        }
        if (!step.sameDayAuto) {
          manualDays.add(dateOf(at));
          const next = addDaysYmd(dateOf(at),1);
          if (next > minYmd) minYmd = next;
        }
        if (at > nowIsoStr && (!earliest || at < earliest)) earliest = at;
      }
      if (writes.length) {
        meta.scheduled_utc = earliest;
        meta.manual_reminder_sent = true;
        // The first statement compares both inputs. Each subsequent write depends
        // on its predecessor inside the same D1 transaction. Any SQL error rolls back all.
        const statements = [env.DB.prepare(`
          UPDATE jobs SET status='scheduled',video_meta_json=?2,updated_at=datetime('now')
          WHERE brand_slug=?1 AND job_id=?3 AND status=?4 AND script_json IS ?5
            AND video_meta_json IS ?6 AND topic IS ?7 AND (${REPACK_SNAPSHOT})=?8
        `).bind(brandSlug,JSON.stringify(meta),jobId,j.status,j.script_json,j.video_meta_json,j.topic,snapshot)];
        for (const w of writes) {
          statements.push(w.fill ? env.DB.prepare(`
            UPDATE calendar_slots SET status='ready',job_id=?,title=?,body_text=?,extra_text=?,drive_url=?,
              target_tier=?,updated_at=datetime('now')
            WHERE slot_id=? AND brand_slug=? AND status='empty' AND changes()=1
          `).bind(jobId,title,w.body,w.extra,w.url,tier,w.id,brandSlug) : env.DB.prepare(`
            INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,title,body_text,extra_text,drive_url,source,target_tier)
            SELECT ?,?,?,?,?,'ready',?,?,?,?,?,'spread',? WHERE changes()=1
          `).bind(w.id,brandSlug,w.at,w.platform,w.format,jobId,title,w.body,w.extra,w.url,tier));
        }
        if (retire.length) statements.push(env.DB.prepare(`
          UPDATE calendar_slots SET status='skipped',updated_at=datetime('now')
          WHERE changes()=1 AND brand_slug=? AND status='empty' AND source='template'
            AND slot_id IN (SELECT value FROM json_each(?))
        `).bind(brandSlug,JSON.stringify(retire)));
        const results = await env.DB.batch(statements);
        if (!results[0]?.meta?.changes) throw new Error("Calendar changed");
      }
    } catch (error) {
      console.warn("[calendar] spread failed",error.message);
      await sendText(token,chatId,t(lang,"cal_repack_review"));
      return true;
    }
    const headNoun = isCar ? t(lang, "cal_spread_head_car") : isCard ? t(lang, "cal_spread_head_card") : t(lang, "cal_spread_head_vid");
    const headIcon = isCar ? "🎠" : isCard ? "🖼" : "🎬";
    const footerRow =
      (isCard || isCar)
        ? [{ text: t(lang, "cal_toast_cal"), callback_data: "cal_view:week" }]
        : [
            { text: t(lang, "cal_btn_t0_post"), callback_data: `cal_derive:${jobId}` },
            { text: t(lang, "cal_toast_cal"), callback_data: "cal_view:week" },
          ];
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: t(lang, "cal_spread_done", { head: headNoun, icon: headIcon, tier: tierBadge, title: escapeHtml(title), lines: createdLines.join("\n") }),
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [footerRow] },
    });
    return true;
  }

  if (action === "cal_derive") {
    const jobId = arg;
    const j = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ? AND brand_slug=?`).bind(jobId,brandSlug).first();
    if (!j) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_content_missing") });
      return true;
    }
    await syncCalendarWindow(env, brandSlug);
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_writing_t0") });
    const now = new Date();
    const nowIsoStr = now.toISOString();
    const todayYmd = getKyivParts(now).ymd;
    const thFallback = kyivYmdTimeToUtcIso(getKyivParts(now).hhmm >= "20:15" ? addDaysYmd(todayYmd, 1) : todayYmd, "20:30");
    const tgFallback = kyivYmdTimeToUtcIso(addDaysYmd(todayYmd, 1), "19:00");

    const existingText = (plat,fmt) => env.DB.prepare(
      `SELECT * FROM calendar_slots WHERE brand_slug=? AND job_id=? AND platform=? AND format=?
       AND status NOT IN ('skipped','empty') ORDER BY scheduled_utc DESC LIMIT 1`
    ).bind(brandSlug,jobId,plat,fmt).first();
    async function prepareText(platform,format) {
      const saved = await existingText(platform,format);
      if (saved) return {ok:true, saved, body_text:saved.body_text || saved.title};
      return generateSlotContent(env,brandSlug,{platform,format},j).catch(() => ({ok:false}));
    }
    async function placeDerived(plat, fmt, fallbackUtc, gen) {
      const existing = await existingText(plat,fmt);
      if (existing) return { skipped:true, row:existing, schedUtc:existing.scheduled_utc };
      if (gen.saved) throw Error(t(lang,"cal_changed_pick"));
      const unique = `NOT EXISTS (SELECT 1 FROM calendar_slots WHERE brand_slug=? AND job_id=?
        AND platform=? AND format=? AND status NOT IN ('skipped','empty'))`;
      const emptySlot = await env.DB.prepare(
        `SELECT slot_id, scheduled_utc FROM calendar_slots
         WHERE brand_slug = ? AND platform = ? AND format = ? AND status = 'empty' AND scheduled_utc >= ?
         ORDER BY scheduled_utc ASC LIMIT 1`
      ).bind(brandSlug, plat, fmt, nowIsoStr).first();
      if (emptySlot) {
        const row = await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'ready', job_id = ?, title = ?, body_text = ?, extra_text = ?, reminder_sent = 0, updated_at = datetime('now')
           WHERE slot_id = ? AND status = 'empty' AND scheduled_utc=? AND brand_slug=? AND ${unique} RETURNING *`
        ).bind(jobId, gen.title || j.topic, gen.body_text, gen.extra_text || "", emptySlot.slot_id,emptySlot.scheduled_utc,brandSlug,brandSlug,jobId,plat,fmt).first();
        if (!row) throw Error(t(lang,"cal_changed_pick"));
        return { skipped: false, row, slotId: emptySlot.slot_id, schedUtc: emptySlot.scheduled_utc };
      }
      const sid = makeSlotId();
      const row = await env.DB.prepare(
        `INSERT INTO calendar_slots (slot_id, brand_slug, scheduled_utc, platform, format, status, job_id, title, body_text, extra_text, source)
         SELECT ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, 'spread' WHERE ${unique} RETURNING *`
      ).bind(sid, brandSlug, fallbackUtc, plat, fmt, jobId, gen.title || j.topic, gen.body_text, gen.extra_text || "",brandSlug,jobId,plat,fmt).first();
      if (!row) throw Error(t(lang,"cal_changed_pick"));
      return { skipped: false, row, slotId: sid, schedUtc: fallbackUtc };
    }

    const xFallback = kyivYmdTimeToUtcIso(getKyivParts(now).hhmm >= "20:45" ? addDaysYmd(todayYmd, 1) : todayYmd, "21:00");
    const out = [t(lang, "cal_t0_hdr")];
    const pubRow = [];
    const work = async () => {
      try {
        const [thGen, tgGen, xGen] = await Promise.all([
          prepareText("threads","text"), prepareText("telegram","post"), prepareText("x","text"),
        ]);
        if (thGen.ok && thGen.body_text) {
          const resTh = await placeDerived("threads", "text", thFallback, thGen);
          const tagTh = resTh.skipped ? t(lang, "cal_already_sched", { dt: formatKyivLabel(resTh.schedUtc) }) : formatKyivLabel(resTh.schedUtc);
          out.push("", `🧵 <b>Threads (${tagTh}):</b>`, `<code>${escapeHtml(nativeCopy("threads","text",resTh.row.body_text || resTh.row.title).slice(0, 500))}</code>`);
          if (canDispatchSlot(resTh.row)) pubRow.push({ text: t(lang, "cal_btn_to_th"), callback_data: `cal_pub_now:${await slotButtonId(resTh.row)}` });
        }
        if (tgGen.ok && tgGen.body_text) {
          const resTg = await placeDerived("telegram", "post", tgFallback, tgGen);
          const tagTg = resTg.skipped ? t(lang, "cal_already_sched", { dt: formatKyivLabel(resTg.schedUtc) }) : formatKyivLabel(resTg.schedUtc);
          out.push("", `💬 <b>Telegram (${tagTg}):</b>`, `<code>${escapeHtml(nativeCopy("telegram","text",resTg.row.body_text || resTg.row.title).slice(0, 900))}</code>`);
          if (canDispatchSlot(resTg.row)) pubRow.push({ text: t(lang, "cal_btn_to_tg"), callback_data: `cal_pub_now:${await slotButtonId(resTg.row)}` });
        }
        if (xGen.ok && xGen.body_text) {
          const resX = await placeDerived("x", "text", xFallback, xGen);
          const tagX = resX.skipped ? t(lang, "cal_already_sched", { dt: formatKyivLabel(resX.schedUtc) }) : formatKyivLabel(resX.schedUtc);
          out.push("", t(lang, "cal_x_manual_hdr", { tag: tagX }), `<code>${escapeHtml(nativeCopy("x","text",resX.row.body_text || resX.row.title).slice(0, 300))}</code>`);
        }
        const kb = [];
        if (pubRow.length) kb.push(pubRow);
        kb.push([{ text: t(lang, "cal_toast_cal"), callback_data: "cal_view:week" }]);
        await tgApi(token, "sendMessage", {
          chat_id: chatId,
          text: out.join("\n"),
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: kb },
        });
      } catch (err) {
        await sendText(token, chatId, t(lang, "cal_err_t0", { err: String(err).slice(0, 160) }));
      }
    };
    if (ctx?.waitUntil) ctx.waitUntil(work());
    else await work();
    return true;
  }

  if (action === "cal_pub_now") {
    const s = checkedSlot;
    if (!canDispatchSlot(s)) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_already_pub") });
      return true;
    }
    let material = {};
    if (s.job_id) {
      const job = await env.DB.prepare("SELECT status, video_meta_json FROM jobs WHERE job_id=? AND brand_slug=?")
        .bind(s.job_id,brandSlug).first();
      const meta = queueJson(job?.video_meta_json);
      material = meta;
      if (!job || ["deleted","archived","rejected"].includes(job.status) || meta.media_missing || meta.broken_link) {
        await tgApi(token,"answerCallbackQuery",{callback_query_id:cb.id,text:t(lang,job ? "cal_missing":"cal_missing_job"),show_alert:true});
        return true;
      }
    }
    const isJobVideoDispatch = Boolean(s?.job_id) && (
      (s?.platform === "tiktok" && s?.format === "video") ||
      (s?.platform === "youtube" && (s?.format === "shorts" || s?.format === "long")) ||
      (s?.platform === "instagram" && s?.format === "reels") ||
      (s?.platform === "telegram" && s?.format === "video")
    );
    if (!s || (!s.body_text && !isJobVideoDispatch)) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_slot_txt_missing") });
      return true;
    }
    if (s.platform === "instagram") {
      const prevSt = String(s.status || "ready");
      const claim = await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ?
           AND ${sameSlot}`
      ).bind(s.slot_id, ...actionValues(s)).run();
      if (!(claim?.meta?.changes > 0)) {
        await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_already_pub") });
        return true;
      }
      let jMeta = {};
      let jScript = {};
      if (s.job_id) {
        const jr = await env.DB.prepare(`SELECT script_json, video_meta_json FROM jobs WHERE job_id = ?`).bind(s.job_id).first().catch(() => null);
        try { if (jr?.video_meta_json) jMeta = JSON.parse(jr.video_meta_json); } catch {}
        try { if (jr?.script_json) jScript = JSON.parse(jr.script_json); } catch {}
      }
      if (isStaticTier(jMeta.tier || s.target_tier)) {
        await env.DB.prepare(`UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ?`).bind(prevSt, s.slot_id).run();
        await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_t1_manual") });
        return true;
      }
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_pub_ig") });
      if (s.format === "reels" && s.job_id) {
        const disp = await dispatchCalendarPost(env, lang, s, { job_id: s.job_id, only: "instagram", slot_id: s.slot_id });
        if (disp.uncertain) return true;
        if (disp?.ok) {
          const dispRec = JSON.stringify({ platform: "instagram", stage: "dispatched", dispatched_at: new Date().toISOString() });
          await env.DB.prepare(`UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`).bind(dispRec, s.slot_id).run();
          await sendText(token, chatId, t(lang, "cal_s2_ig", { title: s.title || s.slot_id }));
        } else {
          await env.DB.prepare(`UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`).bind(prevSt, s.slot_id).run();
          await sendText(token, chatId, t(lang, "cal_err_ig_wf", { err: disp?.error || "workflow error" }));
        }
        return true;
      }
      if (s.format === "carousel" && (s.external_id || jMeta.instagram_media_id)) {
        await env.DB.prepare("UPDATE calendar_slots SET status=? WHERE slot_id=? AND status='publishing'").bind(prevSt,s.slot_id).run();
        await sendText(token,chatId,t(lang,"cal_toast_already_pub"));
        return true;
      }
      if (s.format === "carousel" && s.job_id && env.GH_DISPATCH_TOKEN && igSlidesEligible(env,jMeta) &&
          String((await env.DB.prepare("SELECT value FROM settings WHERE key='ig_publish_mode'").first())?.value).trim().toLowerCase()==="auto") {
        if (!await stageInstagram(env,s,"publishing")) await sendText(token,chatId,t(lang,"cal_err_ig_wf",{err:"Stage 2"}));
        return true;
      }
      if (s.format === "carousel" && !completePublicSlides(jMeta)) {
        await env.DB.prepare(`UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`).bind(prevSt, s.slot_id).run();
        await sendText(token, chatId, t(lang, "cal_err_ig_car_url"));
        return true;
      }
      if (s.format === "post" && !jMeta.public_url_4x5) {
        await env.DB.prepare(`UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`).bind(prevSt, s.slot_id).run();
        await sendText(token, chatId, t(lang, "cal_err_ig_post_url"));
        return true;
      }
      const igCap = ensureSlotHashtags("instagram", s.format, s.body_text, jScript);
      const igPayload = s.format === "carousel"
        ? { format: "carousel", mediaUrls: jMeta.public_urls_4x5, caption: igCap }
        : { format: "post", mediaUrl: String(jMeta.public_url_4x5 || ""), caption: igCap };
      const igRes = await publishInstagramMedia(env, s.brand_slug || brandSlug, igPayload);
      if(igRes?.uncertain){await holdUnknown(env,s);await sendText(token,chatId,t(lang,"cal_st_check"));return true;}
      if (igRes?.ok) {
        const igExtId = String(igRes?.media_id || igRes?.id || "");
        const igRec = JSON.stringify({ platform: "instagram", format: igPayload.format, media_id: igExtId, published_at: new Date().toISOString() });
        await env.DB.prepare(`UPDATE calendar_slots SET status = 'published', reminder_sent = 1, external_id = ?, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ?`).bind(igExtId, igRec, s.slot_id).run();
        if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id);
        const stUrl = igPayload.mediaUrls?.[0] || igPayload.mediaUrl || "";
        const stRes = stUrl ? await publishInstagramMedia(env, s.brand_slug || brandSlug, { format: "stories", mediaUrl: stUrl }).catch(() => ({ ok: false })) : { ok: false };
        await sendText(token, chatId, t(lang, "cal_pub_ok_ig", { title: `${s.title || s.slot_id}${stRes?.ok ? t(lang, "cal_story_repost_ok") : ""}` }));
      } else {
        await env.DB.prepare(`UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`).bind(prevSt, s.slot_id).run();
        await sendText(token, chatId, t(lang, "cal_err_ig_api", { err: igRes?.error || "API error" }));
      }
      return true;
    }
    if (s.platform === "threads" || s.platform === "telegram") {
      const prevSt = String(s.status || "ready");
      const claim = await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ?
           AND ${sameSlot}`
      ).bind(s.slot_id, ...actionValues(s)).run();
      if (!(claim?.meta?.changes > 0)) {
        await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_already_pub") });
        return true;
      }
      if (s.platform === "threads") {
        await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_pub_th") });
        let thJobMeta = {};
        if (s.job_id) {
          try {
            const jRow = await env.DB.prepare(`SELECT video_meta_json FROM jobs WHERE job_id = ?`).bind(s.job_id).first();
            if (jRow?.video_meta_json) thJobMeta = JSON.parse(jRow.video_meta_json);
          } catch {}
        }
        const thPubPayload = { text: s.body_text };
        if (Array.isArray(thJobMeta.public_urls_4x5) && thJobMeta.public_urls_4x5.length >= 2) {
          thPubPayload.imageUrls = thJobMeta.public_urls_4x5;
        } else if ((s.format === "image" || isStaticTier(thJobMeta.tier || s.target_tier)) && thJobMeta.public_url_4x5) {
          thPubPayload.imageUrl = String(thJobMeta.public_url_4x5);
        }
        const res = await publishThreadsPost(env, s.brand_slug || brandSlug, thPubPayload);
      if(res?.uncertain){await holdUnknown(env,s);await sendText(token,chatId,t(lang,"cal_st_check"));return true;}
        if (res?.ok) {
          const thExtId = String(res?.post_id || "");
          const thRec = threadsReceipt(s, res, thExtId);
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, external_id = ?, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ?`
          ).bind(thExtId, thRec, s.slot_id).run();
          if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id).catch(() => {});
          await sendText(token, chatId, t(lang, "cal_pub_ok_th", { title: s.title || s.slot_id }));
        } else {
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(prevSt, s.slot_id).run();
          await sendText(token, chatId, t(lang, "cal_err_th_api", { err: res?.error || "API error" }));
        }
        return true;
      }
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_pub_tg") });
      if (s.format === "video" && s.job_id) {
        const disp = await dispatchCalendarPost(env, lang, s, { job_id: s.job_id, only: "telegram", slot_id: s.slot_id });
        if (disp.uncertain) return true;
        if (disp?.ok) {
          const dispRec = JSON.stringify({ platform: "telegram", stage: "dispatched", dispatched_at: new Date().toISOString() });
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(dispRec, s.slot_id).run();
          await sendText(token, chatId, t(lang, "cal_s2_tg", { title: s.title || s.slot_id }));
        } else {
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(prevSt, s.slot_id).run();
          await sendText(token, chatId, t(lang, "cal_err_tg_wf", { err: disp?.error || "workflow error" }));
        }
        return true;
      }
      const tgCfg = await getTelegramChannelConfig(env, s.brand_slug || brandSlug);
      if (!tgCfg?.chat_id) {
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(prevSt, s.slot_id).run();
        await sendText(token, chatId, t(lang, "cal_err_tg_nolink"));
        return true;
      }
      const res = await sendTelegramSlot(env,tgCfg,s,material,lang).catch(()=>({uncertain:true}));
      if(res?.uncertain){await holdUnknown(env,s);await sendText(token,chatId,t(lang,"cal_st_check"));return true;}
      if (res?.ok) {
        const tgExtId = String((Array.isArray(res.result) ? res.result[0] : res.result).message_id);
        const tgRec = JSON.stringify({ platform: "telegram", format: s.format, message_id: tgExtId, published_at: new Date().toISOString() });
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, external_id = ?, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ?`
        ).bind(tgExtId, tgRec, s.slot_id).run();
        if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id);
        await sendText(token, chatId, t(lang, "cal_pub_ok_tg", { title: s.title || s.slot_id }));
      } else {
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(prevSt, s.slot_id).run();
        await sendText(token, chatId, t(lang, "cal_err_tg_api", { err: res?.description || "API error" }));
      }
      return true;
    }
    if ((s.platform === "tiktok" && s.format === "video" && s.job_id) || (s.platform === "youtube" && (s.format === "shorts" || s.format === "long") && s.job_id)) {
      const prevSt = String(s.status || "ready");
      const claim = await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ?
           AND ${sameSlot}`
      ).bind(s.slot_id, ...actionValues(s)).run();
      if (!(claim?.meta?.changes > 0)) {
        await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_already_pub") });
        return true;
      }
      const isTt = s.platform === "tiktok";
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, isTt ? "cal_toast_pub_tt" : "cal_toast_pub_yt") });
      const disp = await dispatchCalendarPost(env, lang, s, {
        job_id: s.job_id,
        only: s.platform,
        slot_id: s.slot_id,
      });
      if (disp.uncertain) return true;
      if (disp?.ok) {
        const dispRec = JSON.stringify({ platform: s.platform, stage: "dispatched", dispatched_at: new Date().toISOString() });
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(dispRec, s.slot_id).run();
        await sendText(token, chatId, t(lang, isTt ? "cal_s2_tt" : "cal_s2_yt", { title: s.title || s.slot_id }));
      } else {
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(prevSt, s.slot_id).run();
        await sendText(token, chatId, t(lang, isTt ? "cal_err_tt_wf" : "cal_err_yt_wf", { err: disp?.error || "workflow error" }));
      }
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_manual_only") });
    return true;
  }

  if (action === "cal_ready") {
    const result = await env.DB.prepare(
      `UPDATE calendar_slots SET status = 'ready', reminder_sent = 0, updated_at = datetime('now') WHERE slot_id = ? AND ${sameSlot} AND status IN ('draft')`
    ).bind(arg, ...actionValues(checkedSlot)).run();
    if (!result.meta?.changes) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_slot_missing") });
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_rem_on") });
    await sendSlotCard(env, chatId, arg, msgId);
    return true;
  }

  if (action === "cal_done") {
    const slotRow = checkedSlot;
    const result = await env.DB.prepare(
      `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, updated_at = datetime('now'),
        publish_receipt_json=json_set(CASE WHEN json_valid(publish_receipt_json) THEN CASE WHEN json_type(publish_receipt_json)='object' THEN publish_receipt_json ELSE '{}' END ELSE '{}' END,
          '$.confirmed_by','owner','$.confirmed_at',datetime('now'))
        WHERE slot_id = ? AND ${sameSlot} AND status IN ('draft','ready','dispatched')`
    ).bind(arg, ...actionValues(checkedSlot)).run();
    if (!result.meta?.changes) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_slot_missing") });
      return true;
    }
    await resolveLateDelivery(env, brandSlug, arg);
    const archived = slotRow?.job_id ? await maybeArchiveJobIfComplete(env, slotRow.job_id) : false;
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: archived ? t(lang, "cal_toast_archived") : t(lang, "cal_toast_marked") });
    if (msgId) {
      await tgApi(token, "editMessageText", {
        chat_id: chatId,
        message_id: msgId,
        text: [slotRow && formatSlotTag(slotRow.platform,slotRow.format,slotRow.target_tier || ""),
          slotRow?.title, t(lang,"cal_owner_done")+" · "+getKyivParts(new Date()).hhmm,
          archived && t(lang,"cal_msg_archived")].filter(Boolean).join("\n"),
        reply_markup: { inline_keyboard: [[{ text: t(lang, "cal_toast_cal"), callback_data: "cal_view:today" }]] },
      });
    }
    return true;
  }

  if (action === "cal_snooze") {
    const nextIso = new Date(Math.max(Date.now(), Date.parse(checkedSlot.scheduled_utc) || 0) + 60 * 60_000).toISOString();
    const result = await env.DB.prepare(
      `UPDATE calendar_slots SET scheduled_utc = ?, reminder_sent = 0, updated_at = datetime('now') WHERE slot_id = ? AND ${sameSlot} AND status IN ('draft','ready','dispatched') AND CASE WHEN json_valid(publish_receipt_json) THEN coalesce(json_extract(publish_receipt_json,'$.stage'),'')!='backoff' ELSE 1 END`
    ).bind(nextIso, arg, ...actionValues(checkedSlot)).run();
    if (!result.meta?.changes) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_slot_missing") });
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_snoozed") });
    await sendText(token, chatId, t(lang, "cal_msg_snoozed", { dt: formatKyivLabel(nextIso) }));
    return true;
  }

  if (action === "cal_clear_job") {
    const jobId = arg;
    const j = await env.DB.prepare(
      `SELECT * FROM jobs WHERE job_id = ? AND brand_slug = ?`
    ).bind(jobId, brandSlug).first();
    if (!jobId || !j) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_content_missing") });
      return true;
    }
    const [cleared] = await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM calendar_slots WHERE brand_slug = ? AND job_id = ? AND status IN ('empty','draft','ready')
          AND NOT EXISTS (SELECT 1 FROM calendar_slots WHERE brand_slug = ? AND job_id = ?
                          AND status IN ('publishing','dispatched'))`
      ).bind(brandSlug, jobId, brandSlug, jobId),
      env.DB.prepare(
        `UPDATE jobs SET status = CASE WHEN EXISTS
           (SELECT 1 FROM calendar_slots WHERE job_id = jobs.job_id AND status = 'published')
           THEN 'published' ELSE 'vaulted' END,
           video_meta_json = json_remove(COALESCE(NULLIF(video_meta_json, ''), '{}'), '$.scheduled_utc', '$.manual_reminder_sent'),
           updated_at = datetime('now')
         WHERE job_id = ? AND brand_slug = ? AND status = 'scheduled' AND changes() > 0`
      ).bind(jobId, brandSlug),
    ]);
    if (!cleared.meta?.changes) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_already_pub") });
      return true;
    }
    await syncCalendarWindow(env, brandSlug, { force: true });
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_cleared") });
    let sc = {};
    try { sc = JSON.parse(j?.script_json || "{}"); } catch {}
    const title = String(sc.title || j?.topic || jobId).trim();
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: t(lang, "cal_msg_cleared", { title: escapeHtml(title) }),
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[
          { text: t(lang, "cal_btn_spread"), callback_data: `cal_spread:${jobId}` },
          { text: t(lang, "cal_toast_cal"), callback_data: "cal_view:today" },
        ]],
      },
    });
    return true;
  }

  if (action === "cal_del") {
    const { id, back } = slotLocation(arg);
    // Keep a cancellation marker so template sync cannot regenerate this occurrence.
    const [cancelled] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE calendar_slots SET status = 'skipped', source = 'cancelled',
          reminder_sent = 1, updated_at = datetime('now')
         WHERE slot_id = ? AND ${sameSlot} AND status IN ('empty', 'ready', 'draft')`
      ).bind(id, ...actionValues(checkedSlot)),
      env.DB.prepare(
        `UPDATE jobs SET status = 'vaulted',
           video_meta_json = json_remove(COALESCE(NULLIF(video_meta_json, ''), '{}'), '$.scheduled_utc', '$.manual_reminder_sent'),
           updated_at = datetime('now')
         WHERE brand_slug = ? AND status = 'scheduled' AND changes() > 0
           AND job_id = (SELECT job_id FROM calendar_slots
                         WHERE slot_id = ? AND brand_slug = ? AND source = 'cancelled' AND status = 'skipped' AND job_id != '')
           AND NOT EXISTS (SELECT 1 FROM calendar_slots WHERE job_id = jobs.job_id AND status != 'skipped')`
      ).bind(brandSlug, id, brandSlug),
    ]);
    const key = cancelled.meta?.changes ? "cal_toast_deleted" : "cal_slot_missing";
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, key) });
    await sendCalendarView(env, chatId, back, msgId);
    return true;
  }

  if (action === "cal_add") {
    const parts = String(arg || "start").split("|");
    if (parts[0] === "start") {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
      await tgApi(token, "editMessageText", {
        chat_id: chatId,
        message_id: msgId,
        text: t(lang, "cal_add_s1"),
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "📺 YouTube", callback_data: "cal_add:p|youtube" },
              { text: "🎵 TikTok", callback_data: "cal_add:p|tiktok" },
            ],
            [
              { text: "📸 Instagram", callback_data: "cal_add:p|instagram" },
              { text: "💬 Telegram", callback_data: "cal_add:p|telegram" },
            ],
            [
              { text: "🧵 Threads", callback_data: "cal_add:p|threads" },
              { text: "𝕏 X", callback_data: "cal_add:p|x" },
            ],
            [
              { text: t(lang, "cal_btn_back"), callback_data: "cal_view:today" },
            ],
          ],
        },
      });
      return true;
    }
    if (parts[0] === "p") {
      const plat = parts[1];
      const info = PLATFORMS[plat];
      if (!info) return true;
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
      const kb = info.formats.map((f) => [{ text: `${info.icon} ${FORMAT_LABELS[f] || f}`, callback_data: `cal_add:f|${plat}|${f}` }]);
      kb.push([{ text: t(lang, "cal_btn_back"), callback_data: "cal_add:start" }]);
      await tgApi(token, "editMessageText", {
        chat_id: chatId,
        message_id: msgId,
        text: t(lang, "cal_add_s2", { icon: info.icon, name: info.name }),
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: kb },
      });
      return true;
    }
    if (parts[0] === "f") {
      const [, plat, fmt] = parts;
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
      const kb = [
        [
          { text: t(lang, "cal_add_today", { time: "18:00" }), callback_data: `cal_add:t|${plat}|${fmt}|0|18:00` },
          { text: t(lang, "cal_add_today", { time: "21:00" }), callback_data: `cal_add:t|${plat}|${fmt}|0|21:00` },
        ],
        [
          { text: t(lang, "cal_add_tomorrow", { time: "13:30" }), callback_data: `cal_add:t|${plat}|${fmt}|1|13:30` },
          { text: t(lang, "cal_add_tomorrow", { time: "19:00" }), callback_data: `cal_add:t|${plat}|${fmt}|1|19:00` },
        ],
        [
          { text: t(lang, "cal_add_in2d", { time: "19:00" }), callback_data: `cal_add:t|${plat}|${fmt}|2|19:00` },
          { text: t(lang, "cal_btn_back"), callback_data: `cal_add:p|${plat}` },
        ],
      ];
      await tgApi(token, "editMessageText", {
        chat_id: chatId,
        message_id: msgId,
        text: t(lang, "cal_add_s3", { tag: formatSlotTag(plat, fmt) }),
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: kb },
      });
      return true;
    }
    if (parts[0] === "t") {
      const [, plat, fmt, offsetStr, hhmm] = parts;
      const todayYmd = getKyivParts(new Date()).ymd;
      const ymd = addDaysYmd(todayYmd, Number(offsetStr || 0));
      const schedUtc = kyivYmdTimeToUtcIso(ymd, hhmm);
      const slotId = makeSlotId();
      await env.DB.prepare(
        `INSERT INTO calendar_slots (slot_id, brand_slug, scheduled_utc, platform, format, status, source)
         VALUES (?, ?, ?, ?, ?, 'empty', 'manual')`
      ).bind(slotId, brandSlug, schedUtc, plat, fmt).run();
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_added") });
      await sendSlotCard(env, chatId, slotId, msgId);
      return true;
    }
  }

  return false;
}
