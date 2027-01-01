import { caption as nativeCopy } from "../captions.js";
import { tgApi } from "../telegram.js";
import { tavilySearch } from "../tavily.js";
import { t } from "../i18n.js";
import { isStaticTier, isCarouselTier } from "./base.js";
import { completePublicSlides } from "./delivery.js";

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

export async function sendTelegramSlot(env,tgCfg,s,linkedJobMeta,lang) {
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
