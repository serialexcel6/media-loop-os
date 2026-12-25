/**
 * MediaLoop OS — Stage 4.1.2 Brand-Agnostic Competitor Intelligence & 1-Tap Management UI
 * Tracks per-project competitors in D1, computes Outlier Scores, and injects top
 * breakthrough hook patterns into /signals and /new prompts.
 */

import { RENDER_WORKFLOW, dispatchWorkflow, escapeHtml, makeJobId, sendText, tgApi } from "./telegram.js";
import { getActiveBrand, getBrandProfile } from "./brands.js";
import { tavilySearch } from "./tavily.js";
import { getUiLang, t } from "./i18n.js";

const COMP_PLAT_ICONS = { youtube: "📺", tiktok: "🎵", instagram: "📸", telegram: "💬", threads: "🧵", x: "𝕏" };

const COMP_GEMINI_ATTEMPTS = [
  { model: "gemini-flash-latest", timeoutMs: 11000 },
  { model: "gemini-3.5-flash-lite", timeoutMs: 9500 },
  { model: "gemini-3.8-flash", timeoutMs: 7500 },
];

function parseCompetitorInput(raw, explicitPlatform = "") {
  let s = String(raw || "").trim();
  let platform = String(explicitPlatform || "").trim().toLowerCase();
  if (!s) return { platform: platform || "youtube", handle: "" };

  const prefMatch = s.match(/^(tg|telegram|th|threads|yt|youtube|tt|tiktok|ig|instagram|x|twitter):\s*(.+)$/i);
  if (prefMatch) {
    const p = prefMatch[1].toLowerCase();
    if (p === "tg" || p === "telegram") platform = "telegram";
    else if (p === "th" || p === "threads") platform = "threads";
    else if (p === "tt" || p === "tiktok") platform = "tiktok";
    else if (p === "ig" || p === "instagram") platform = "instagram";
    else if (p === "x" || p === "twitter") platform = "x";
    else platform = "youtube";
    s = prefMatch[2].trim();
  } else if (/^https?:\/\/(www\.)?(t\.me|telegram\.me)\//i.test(s)) {
    platform = "telegram";
    s = s.replace(/^https?:\/\/(www\.)?(t\.me|telegram\.me)\/(s\/)?/i, "").split(/[/?#]/)[0].trim();
  } else if (/^https?:\/\/(www\.)?threads\.(net|com)\//i.test(s)) {
    platform = "threads";
    s = s.replace(/^https?:\/\/(www\.)?threads\.(net|com)\//i, "").split(/[/?#]/)[0].trim();
  } else if (/^https?:\/\/(www\.)?tiktok\.com\//i.test(s)) {
    platform = "tiktok";
    s = s.replace(/^https?:\/\/(www\.)?tiktok\.com\//i, "").split(/[/?#]/)[0].trim();
  } else if (/^https?:\/\/(www\.)?instagram\.com\//i.test(s)) {
    platform = "instagram";
    s = s.replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").split(/[/?#]/)[0].trim();
  } else if (/^https?:\/\/(www\.)?(x\.com|twitter\.com)\//i.test(s)) {
    platform = "x";
    s = s.replace(/^https?:\/\/(www\.)?(x\.com|twitter\.com)\//i, "").split(/[/?#]/)[0].trim();
  } else if (/^https?:\/\/(www\.)?youtube\.com\//i.test(s)) {
    platform = "youtube";
    s = s.replace(/^https?:\/\/(www\.)?youtube\.com\//i, "").split(/[/?#]/)[0].trim();
  } else {
    s = s.split(/[/?#\s]/)[0].trim();
  }

  if (!platform) platform = "youtube";
  if (!s) return { platform, handle: "" };
  if (!s.startsWith("@")) s = `@${s}`;
  return { platform, handle: s.slice(0, 64) };
}

function normalizeHandle(raw) {
  return parseCompetitorInput(raw).handle;
}

function fmtNum(n) {
  return Number(n || 0).toLocaleString("ru-RU").replace(/\u00a0/g, " ");
}

function shortWordsLink(title, url, maxWords = 4, maxChars = 32) {
  const clean = String(title || "").replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim();
  const words = clean.split(" ").filter(Boolean);
  const picked = [];
  let len = 0;
  for (const w of words) {
    if (picked.length >= maxWords) break;
    const nextLen = len + (picked.length ? 1 : 0) + w.length;
    if (picked.length > 0 && nextLen > maxChars) break;
    picked.push(w);
    len = nextLen;
  }
  const label = picked.join(" ").replace(/[,:;\-–—]+$/, "").trim() || "Открыть";
  const u = String(url || "").trim();
  if (/^https?:\/\//i.test(u)) {
    return `<a href="${escapeHtml(u)}">${escapeHtml(label)} ↗</a>`;
  }
  return escapeHtml(label);
}

function parseCompactCount(str) {
  const s = String(str || "").trim().toUpperCase().replace(/\s+/g, "");
  if (!s) return 0;
  const m = s.match(/^([0-9]+(?:[.,][0-9]+)?)([KM]?)$/);
  if (!m) return Number(s.replace(/[^0-9]/g, "")) || 0;
  const num = parseFloat(m[1].replace(",", "."));
  if (m[2] === "M") return Math.round(num * 1_000_000);
  if (m[2] === "K") return Math.round(num * 1_000);
  return Math.round(num);
}

function medianOfNums(arr) {
  const nums = arr.filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!nums.length) return 0;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : Math.round((nums[mid - 1] + nums[mid]) / 2);
}

export async function listCompetitors(env, brandSlug) {
  try {
    const res = await env.DB.prepare(
      `SELECT platform, handle, channel_id, channel_title, subscribers, median_views, updated_at
       FROM competitors
       WHERE brand_slug = ? AND status = 'active'
       ORDER BY platform ASC, subscribers DESC, handle ASC`
    ).bind(brandSlug).all();
    return res?.results || [];
  } catch {
    return [];
  }
}

export async function addCompetitor(env, brandSlug, rawHandle, meta = {}) {
  const parsed = parseCompetitorInput(rawHandle, meta.platform || "");
  if (!parsed.handle) return null;
  await env.DB.prepare(
    `INSERT INTO competitors (brand_slug, platform, handle, channel_id, channel_title, subscribers, median_views, status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active', datetime('now'))
     ON CONFLICT(brand_slug, platform, handle) DO UPDATE SET
       channel_id = CASE WHEN excluded.channel_id != '' THEN excluded.channel_id ELSE competitors.channel_id END,
       channel_title = CASE WHEN excluded.channel_title != '' THEN excluded.channel_title ELSE competitors.channel_title END,
       subscribers = CASE WHEN excluded.subscribers > 0 THEN excluded.subscribers ELSE competitors.subscribers END,
       median_views = CASE WHEN excluded.median_views > 0 THEN excluded.median_views ELSE competitors.median_views END,
       status = 'active',
       updated_at = datetime('now')`
  )
    .bind(
      brandSlug,
      parsed.platform,
      parsed.handle,
      String(meta.channel_id || ""),
      String(meta.channel_title || ""),
      Math.max(0, Number(meta.subscribers) || 0),
      Math.max(0, Number(meta.median_views) || 0)
    )
    .run();
  return parsed.handle;
}

export async function removeCompetitor(env, brandSlug, rawHandle) {
  const raw = String(rawHandle || "").trim();
  if (raw.includes("|")) {
    const [plat, h] = raw.split("|");
    const handle = normalizeHandle(h);
    if (!handle) return false;
    const res = await env.DB.prepare(
      `DELETE FROM competitors WHERE brand_slug = ? AND lower(platform) = lower(?) AND lower(handle) = lower(?)`
    ).bind(brandSlug, plat, handle).run();
    return Boolean(res?.meta?.changes > 0);
  }
  const handle = normalizeHandle(raw);
  if (!handle) return false;
  const res = await env.DB.prepare(
    `DELETE FROM competitors WHERE brand_slug = ? AND lower(handle) = lower(?)`
  ).bind(brandSlug, handle).run();
  return Boolean(res?.meta?.changes > 0);
}

export async function scanTelegramCompetitors(env, brandSlug) {
  const comps = (await listCompetitors(env, brandSlug)).filter((c) => c.platform === "telegram");
  if (!comps.length) return { ok: true, scanned: 0, outliers: 0 };

  let scanned = 0;
  let savedOutliers = 0;
  const tgPreview = [];
  const failedHandles = [];
  for (const c of comps.slice(0, 10)) {
    const username = String(c.handle || "").replace(/^@+/, "").trim();
    if (!username) continue;
    try {
      const res = await fetch(`https://t.me/s/${encodeURIComponent(username)}`, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; MediaLoopOS/5.7)" },
      });
      if (!res.ok) {
        failedHandles.push(c.handle);
        continue;
      }
      const html = await res.text();
      const blocks = html.split('<div class="tgme_widget_message_wrap');
      const posts = [];
      for (const blk of blocks.slice(1)) {
        const postMatch = blk.match(/data-post="([^"]+)"/);
        const viewsMatch = blk.match(/tgme_widget_message_views">([^<]+)</);
        const textMatch = blk.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/);
        const timeMatch = blk.match(/datetime="([^"]+)"/);
        if (!postMatch || !viewsMatch) continue;
        const postKey = postMatch[1].trim();
        const postId = postKey.split("/").pop() || postKey;
        const views = parseCompactCount(viewsMatch[1]);
        const cleanText = textMatch
          ? textMatch[1].replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()
          : "";
        if (!views || !cleanText) continue;
        posts.push({
          video_id: `tgcomp_${username}_${postId}`,
          title: cleanText.slice(0, 140),
          url: `https://t.me/${postKey}`,
          views,
          published_at: timeMatch ? timeMatch[1].trim() : new Date().toISOString(),
        });
      }
      if (!posts.length) {
        failedHandles.push(c.handle);
        continue;
      }
      scanned += 1;
      const med = medianOfNums(posts.map((p) => p.views));
      await addCompetitor(env, brandSlug, c.handle, { platform: "telegram", median_views: med });
      const top = posts
        .filter((p) => med > 0 && p.views >= Math.max(50, Math.round(med * 1.35)))
        .sort((a, b) => b.views - a.views)
        .slice(0, 3);
      for (const p of top) {
        const score = med > 0 ? Number((p.views / med).toFixed(2)) : 1.5;
        await env.DB.prepare(
          `INSERT INTO competitor_outliers (
             brand_slug, platform, handle, video_id, title, url, published_at,
             duration_sec, views, likes, comments, median_views, outlier_score, analysis_json, updated_at
           ) VALUES (?, 'telegram', ?, ?, ?, ?, ?, 0, ?, 0, 0, ?, ?, '{}', datetime('now'))
           ON CONFLICT(brand_slug, platform, video_id) DO UPDATE SET
             views = excluded.views,
             median_views = excluded.median_views,
             outlier_score = excluded.outlier_score,
             updated_at = datetime('now')`
        ).bind(brandSlug, c.handle, p.video_id, p.title, p.url, p.published_at, p.views, med, score).run();
        savedOutliers += 1;
        tgPreview.push({
          platform: "telegram",
          handle: c.handle,
          title: p.title,
          url: p.url,
          hook: `${score.toFixed(1)}× от медианы (${fmtNum(p.views)} просм.)`,
          adaptation: "",
          score,
        });
      }
    } catch {
      failedHandles.push(c.handle);
    }
  }
  tgPreview.sort((a, b) => (b.score || 0) - (a.score || 0));
  return {
    ok: true,
    total_channels: comps.length,
    scanned,
    outliers: savedOutliers,
    preview: tgPreview.slice(0, 3),
    failed_handles: failedHandles,
  };
}

export async function scanThreadsTrendsAndCompetitors(env, brandSlug) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) return { ok: false, outliers: 0, by_platform: {}, preview: [], used_search: false, sources_count: 0, error: "GEMINI_API_KEY not set" };
  const profile = await getBrandProfile(env, brandSlug);
  const lang = profile?.language_name || profile?.language || "Ukrainian";
  const pillars = Array.isArray(profile?.content_pillars) && profile.content_pillars.length
    ? profile.content_pillars.slice(0, 4).join(", ")
    : "";
  const nicheCore = String(profile?.niche || profile?.editorial_persona || "creator media and audience growth").slice(0, 260);
  const today = new Date().toISOString().slice(0, 10);

  // Purge any old ungrounded radar items (empty URL)
  await env.DB.prepare(
    `DELETE FROM competitor_outliers WHERE brand_slug = ? AND video_id LIKE 'radar_%' AND (url IS NULL OR url = '')`
  ).bind(brandSlug).run().catch(() => {});

  function extractItemsJson(rawText) {
    const cleaned = String(rawText || "")
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    try {
      const obj = JSON.parse(cleaned);
      if (Array.isArray(obj?.items) && obj.items.length) return obj.items;
    } catch {}
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        const obj = JSON.parse(cleaned.slice(start, end + 1));
        if (Array.isArray(obj?.items) && obj.items.length) return obj.items;
      } catch {}
    }
    return [];
  }

  // Single compact Google Search call (1 RPM — prevents free-tier HTTP 429 bursts)
  const prompt = `Use Google Search RIGHT NOW (${today}) to find 4 REAL, publicly indexed trending posts, videos, or discussions (1 each for tiktok, instagram, threads, x) in this niche:
Niche: ${nicheCore}${pillars ? ` | Pillars: ${pillars}` : ""}
Language/Region: ${lang} (or English viral hits adaptable to ${lang})

STRICT RULE: Report ONLY real results returned by Google Search. Do NOT invent fake posts.
Return ONLY valid JSON (no markdown fences):
{
  "items": [
    {
      "platform": "tiktok" | "instagram" | "threads" | "x",
      "handle": "@author_or_source",
      "title": "Real topic/title in ${lang} (6-11 words)",
      "hook_pattern": "Why this hook/technique worked (short Russian phrase)",
      "adaptation_angle": "How to adapt for our brand (short Russian phrase)"
    }
  ]
}`;

  const allowedPlats = new Set(["tiktok", "instagram", "threads", "x"]);
  let groundedItems = [];
  let sourcesCount = 0;
  const attemptErrors = [];

  // Fetch recently seen radar URLs/titles (14d) so repeated scans NEVER replay identical topics
  const seenUrls = new Set();
  const seenTitles = [];
  try {
    const prevRows = await env.DB.prepare(
      `SELECT url, title FROM competitor_outliers WHERE brand_slug = ? AND updated_at >= datetime('now', '-14 days') ORDER BY updated_at DESC LIMIT 40`
    ).bind(brandSlug).all();
    for (const r of prevRows?.results || []) {
      if (r.url) seenUrls.add(String(r.url).trim());
      if (r.title) seenTitles.push(String(r.title).trim().slice(0, 70));
    }
  } catch {}

  // Rotate search angle across brand pillars on each scan for genuinely fresh results
  let angleIdx = 0;
  try {
    const idxRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(`radar_angle_idx_${brandSlug}`).first();
    angleIdx = (Number(idxRow?.value) || 0) + 1;
    await env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).bind(`radar_angle_idx_${brandSlug}`, String(angleIdx)).run();
  } catch {}

  const pillarArr = Array.isArray(profile?.content_pillars) && profile.content_pillars.length
    ? profile.content_pillars.map((x) => String(x || "").trim()).filter(Boolean)
    : [];
  const baseAngles = [
    ...pillarArr,
    `${nicheCore} viral reel hook`,
    `${nicheCore} unpopular opinion discussion`,
    `${nicheCore} real life story red flags`,
  ];
  const activeAngle = baseAngles[angleIdx % Math.max(1, baseAngles.length)] || nicheCore;

  function inferPlatformFromUrl(u, fallbackPlat) {
    const low = String(u || "").toLowerCase();
    if (low.includes("tiktok.com")) return "tiktok";
    if (low.includes("instagram.com")) return "instagram";
    if (low.includes("threads.net") || low.includes("threads.com")) return "threads";
    if (low.includes("x.com") || low.includes("twitter.com")) return "x";
    if (low.includes("youtube.com") || low.includes("youtu.be")) return "youtube";
    return allowedPlats.has(fallbackPlat) ? fallbackPlat : "threads";
  }

  // Path A ($0 Free Tier): Tavily Social-Domain Search (1,000 free/mo) -> Free Gemini JSON structuring
  if (env.TAVILY_API_KEY) {
    const socialDomains = ["tiktok.com", "instagram.com", "threads.net", "threads.com", "x.com", "reddit.com"];
    const tavilyQuery = `${activeAngle} ${lang} viral OR trending OR discussion ${today.slice(0, 7)}`;
    let tRes = await tavilySearch(env, tavilyQuery, { maxResults: 10, days: 30, includeDomains: socialDomains });
    let freshResults = (tRes.results || []).filter((r) => !seenUrls.has(r.url));

    // If social-only returned < 3 unseen posts, broaden with English social query (still social domains first)
    if (freshResults.length < 3) {
      const nicheHint = (pillars || nicheCore).split(/[.,;]/)[0].trim().slice(0, 40);
      const altQuery = `${activeAngle} viral hook ${nicheHint} ${today.slice(0, 4)}`;
      const tRes2 = await tavilySearch(env, altQuery, { maxResults: 10, days: 45, includeDomains: socialDomains });
      const seenNow = new Set(freshResults.map((r) => r.url));
      for (const r of tRes2.results || []) {
        if (!seenUrls.has(r.url) && !seenNow.has(r.url)) {
          freshResults.push(r);
          seenNow.add(r.url);
        }
      }
      if (!freshResults.length && (tRes.results?.length || tRes2.results?.length)) {
        freshResults = [...(tRes.results || []), ...(tRes2.results || [])].slice(0, 8);
      }
    }

    if (freshResults.length > 0) {
      tRes = { ok: true, results: freshResults.slice(0, 10) };
      sourcesCount = tRes.results.length;
      const webList = tRes.results
        .map((r, i) => `[${i + 1}] ${r.title}\nURL: ${r.url}\nSnippet: ${r.content}`)
        .join("\n\n");
      const avoidBlock = seenTitles.length
        ? `\nDO NOT repeat or paraphrase any of these already-shown topics:\n- ${seenTitles.slice(0, 12).join("\n- ")}\n`
        : "";
      const tavilyPrompt = `Analyze these REAL live social-media search results (${today}) for the angle "${activeAngle}" (niche: "${nicheCore}", target language: ${lang}):

${webList}
${avoidBlock}
Pick the 4 freshest, most distinct real social posts/discussions with strong emotional/viral hooks.
STRICT RULES:
- Use ONLY facts from the search results above.
- Include "source_index" (1..${tRes.results.length}) matching the exact source URL.
- Set "platform" honestly matching the source URL domain (tiktok / instagram / threads / x).
Return ONLY valid JSON:
{
  "items": [
    {
      "source_index": 1,
      "platform": "tiktok" | "instagram" | "threads" | "x",
      "handle": "@author_or_source",
      "title": "Fresh concrete topic/title in ${lang} (6-11 words)",
      "hook_pattern": "Why this hook worked (short Russian phrase)",
      "adaptation_angle": "Concrete angle for our brand (short Russian phrase)"
    }
  ]
}`;
      for (let idx = 0; idx < COMP_GEMINI_ATTEMPTS.length; idx++) {
        const att = COMP_GEMINI_ATTEMPTS[idx];
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), att.timeoutMs);
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${att.model}:generateContent`;
          const buildTavilyBody = (disableThinking) => JSON.stringify({
            contents: [{ role: "user", parts: [{ text: tavilyPrompt }] }],
            generationConfig: {
              temperature: 0.4,
              maxOutputTokens: 1000,
              responseMimeType: "application/json",
              ...(disableThinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
            },
          });
          let resp = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
            signal: controller.signal,
            body: buildTavilyBody(true),
          });
          if (resp.status === 400) {
            resp = await fetch(url, {
              method: "POST",
              headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
              signal: controller.signal,
              body: buildTavilyBody(false),
            });
          }
          clearTimeout(timer);
          if (!resp.ok) {
            attemptErrors.push(`tavily+${att.model}: HTTP ${resp.status}`);
            continue;
          }
          const data = await resp.json();
          const raw = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("").trim() || "";
          let parsedItems = extractItemsJson(raw).filter((it) => allowedPlats.has(String(it?.platform || "").toLowerCase()));
          if (!parsedItems.length) {
            const plats = ["tiktok", "instagram", "threads", "x"];
            parsedItems = tRes.results.slice(0, 4).map((r, i) => ({
              source_index: i + 1,
              platform: plats[i % plats.length],
              handle: `@${plats[i % plats.length]}_web`,
              title: r.title,
              hook_pattern: "Найдено через живой поиск Tavily",
              adaptation_angle: "",
            }));
          }
          const usedSrcIdx = new Set();
          groundedItems = parsedItems.slice(0, 4).map((it, i) => {
            let sIdx = Math.max(0, Math.min(tRes.results.length - 1, (Number(it.source_index) || (i + 1)) - 1));
            if (usedSrcIdx.has(sIdx)) {
              const nextFree = tRes.results.findIndex((_, idx2) => !usedSrcIdx.has(idx2));
              if (nextFree !== -1) sIdx = nextFree;
            }
            usedSrcIdx.add(sIdx);
            const src = tRes.results[sIdx] || tRes.results[0];
            const rawPlat = String(it.platform || "threads").toLowerCase();
            const plat = inferPlatformFromUrl(src.url, rawPlat);
            return {
              platform: allowedPlats.has(plat) ? plat : "threads",
              handle: normalizeHandle(it?.handle || `@${plat}_radar`) || `@${plat}_radar`,
              title: String(it?.title || src.title || "").trim(),
              hook_pattern: String(it?.hook_pattern || "").trim(),
              adaptation_angle: String(it?.adaptation_angle || "").trim(),
              url: src.url,
              source_title: src.title,
            };
          }).filter((x) => x.title && x.url);
          if (groundedItems.length) break;
        } catch (e) {
          clearTimeout(timer);
          attemptErrors.push(`tavily+${att.model}: ${String(e?.message || "timeout").slice(0, 45)}`);
        }
      }
    } else {
      attemptErrors.push(tRes.error || "Tavily: 0 results");
    }
  }

  // Path B (Fallback / Paid Tier): Gemini native Google Search grounding
  for (let idx = 0; idx < COMP_GEMINI_ATTEMPTS.length && !groundedItems.length; idx++) {
    const att = COMP_GEMINI_ATTEMPTS[idx];
    if (idx > 0) await new Promise((r) => setTimeout(r, 1200));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), att.timeoutMs + 8000);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${att.model}:generateContent`;
      const buildSearchBody = (disableThinking) => JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: 1000,
          ...(disableThinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
        },
        tools: [{ google_search: {} }],
      });
      let resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        signal: controller.signal,
        body: buildSearchBody(true),
      });
      if (resp.status === 400) {
        resp = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          signal: controller.signal,
          body: buildSearchBody(false),
        });
      }
      clearTimeout(timer);
      if (!resp.ok) {
        attemptErrors.push(`${att.model}: HTTP ${resp.status}`);
        continue;
      }
      const data = await resp.json();
      const cand = data?.candidates?.[0] || {};
      const chunks = (cand?.groundingMetadata?.groundingChunks || [])
        .map((ch) => ({
          uri: String(ch?.web?.uri || "").trim(),
          title: String(ch?.web?.title || "").trim(),
        }))
        .filter((ch) => /^https?:\/\//i.test(ch.uri));

      if (!chunks.length) {
        attemptErrors.push(`${att.model}: 0 источников Google Search`);
        continue;
      }

      sourcesCount = chunks.length;
      const raw = cand?.content?.parts?.map((p) => p.text || "").join("").trim() || "";
      let parsedItems = extractItemsJson(raw).filter((it) => allowedPlats.has(String(it?.platform || "").toLowerCase()));
      if (!parsedItems.length) {
        const plats = ["tiktok", "instagram", "threads", "x"];
        parsedItems = chunks.slice(0, 4).map((ch, i) => ({
          platform: plats[i % plats.length],
          handle: `@${plats[i % plats.length]}_web`,
          title: ch.title || "Trending topic",
          hook_pattern: "Найдено через живой поиск Google",
          adaptation_angle: "",
        }));
      }

      groundedItems = parsedItems.slice(0, 4).map((it, i) => {
        const chunk = chunks[i] || chunks[0];
        const plat = String(it.platform || "threads").toLowerCase();
        return {
          platform: allowedPlats.has(plat) ? plat : "threads",
          handle: normalizeHandle(it?.handle || `@${plat}_radar`) || `@${plat}_radar`,
          title: String(it?.title || chunk.title || "").trim(),
          hook_pattern: String(it?.hook_pattern || "").trim(),
          adaptation_angle: String(it?.adaptation_angle || "").trim(),
          url: chunk.uri,
          source_title: chunk.title,
        };
      }).filter((x) => x.title && x.url);

      if (groundedItems.length) break;
      attemptErrors.push(`${att.model}: пустой разбор`);
    } catch (e) {
      clearTimeout(timer);
      attemptErrors.push(`${att.model}: ${String(e?.message || "timeout").slice(0, 45)}`);
    }
  }

  let saved = 0;
  const byPlat = { tiktok: 0, instagram: 0, threads: 0, x: 0 };
  const preview = [];

  if (groundedItems.length) {
    await env.DB.prepare(
      `DELETE FROM competitor_outliers WHERE brand_slug = ? AND video_id LIKE 'radar_%'`
    ).bind(brandSlug).run().catch(() => {});

    for (let i = 0; i < groundedItems.length; i++) {
      const it = groundedItems[i];
      const vid = `radar_${it.platform}_${today.replace(/-/g, "")}_${i + 1}`;
      await env.DB.prepare(
        `INSERT INTO competitor_outliers (
           brand_slug, platform, handle, video_id, title, url, published_at,
           duration_sec, views, likes, comments, median_views, outlier_score, analysis_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, datetime('now'), 0, 0, 0, 0, 0, 0.0, ?, datetime('now'))
         ON CONFLICT(brand_slug, platform, video_id) DO UPDATE SET
           title = excluded.title,
           url = excluded.url,
           analysis_json = excluded.analysis_json,
           updated_at = datetime('now')`
      ).bind(
        brandSlug,
        it.platform,
        it.handle,
        vid,
        it.title.slice(0, 220),
        it.url.slice(0, 500),
        JSON.stringify({
          source_kind: "web_search_idea",
          views_measured: false,
          hook_pattern: it.hook_pattern.slice(0, 180),
          adaptation_angle: it.adaptation_angle.slice(0, 180),
          grounded_source: it.source_title.slice(0, 120),
        })
      ).run();
      saved += 1;
      byPlat[it.platform] = (byPlat[it.platform] || 0) + 1;
      preview.push({
        platform: it.platform,
        title: it.title.slice(0, 90),
        hook: it.hook_pattern.slice(0, 80),
        url: it.url,
      });
    }
  }

  return {
    ok: saved > 0,
    outliers: saved,
    by_platform: byPlat,
    preview,
    used_search: saved > 0,
    sources_count: sourcesCount,
    error: saved > 0 ? "" : (attemptErrors.join(" | ") || "Google Search не вернул источников"),
  };
}

export async function upsertCompetitorScan(env, payload) {
  const brandSlug = String(payload?.brand_slug || (await getActiveBrand(env))).trim();
  const channels = Array.isArray(payload?.channels) ? payload.channels : [];
  const outliers = Array.isArray(payload?.outliers) ? payload.outliers : [];

  const batchStmts = [];
  let updatedChannels = 0;
  for (const ch of channels) {
    if (!ch?.handle) continue;
    const parsed = parseCompetitorInput(ch.handle, ch.platform || "");
    if (!parsed.handle) continue;
    batchStmts.push(
      env.DB.prepare(
        `INSERT INTO competitors (brand_slug, platform, handle, channel_id, channel_title, subscribers, median_views, status, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', datetime('now'))
         ON CONFLICT(brand_slug, platform, handle) DO UPDATE SET
           channel_id = CASE WHEN excluded.channel_id != '' THEN excluded.channel_id ELSE competitors.channel_id END,
           channel_title = CASE WHEN excluded.channel_title != '' THEN excluded.channel_title ELSE competitors.channel_title END,
           subscribers = CASE WHEN excluded.subscribers > 0 THEN excluded.subscribers ELSE competitors.subscribers END,
           median_views = CASE WHEN excluded.median_views > 0 THEN excluded.median_views ELSE competitors.median_views END,
           status = 'active',
           updated_at = datetime('now')`
      ).bind(
        brandSlug,
        parsed.platform,
        parsed.handle,
        String(ch.channel_id || ""),
        String(ch.channel_title || ""),
        Math.max(0, Number(ch.subscribers) || 0),
        Math.max(0, Number(ch.median_views) || 0)
      )
    );
    updatedChannels += 1;
  }

  let savedOutliers = 0;
  for (const o of outliers) {
    const vid = String(o?.video_id || "").trim();
    if (!vid) continue;
    batchStmts.push(
      env.DB.prepare(
        `INSERT INTO competitor_outliers (
           brand_slug, platform, handle, video_id, title, url, published_at,
           duration_sec, views, likes, comments, median_views, outlier_score, analysis_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(brand_slug, platform, video_id) DO UPDATE SET
           views = excluded.views,
           likes = excluded.likes,
           comments = excluded.comments,
           median_views = excluded.median_views,
           outlier_score = excluded.outlier_score,
           analysis_json = CASE WHEN excluded.analysis_json != '{}' THEN excluded.analysis_json ELSE competitor_outliers.analysis_json END,
           updated_at = datetime('now')`
      ).bind(
        brandSlug,
        String(o.platform || "youtube"),
        normalizeHandle(o.handle || ""),
        vid,
        String(o.title || "").slice(0, 240),
        String(o.url || "").slice(0, 300),
        o.published_at ? String(o.published_at) : null,
        Math.max(0, Number(o.duration_sec) || 0),
        Math.max(0, Number(o.views) || 0),
        Math.max(0, Number(o.likes) || 0),
        Math.max(0, Number(o.comments) || 0),
        Math.max(0, Number(o.median_views) || 0),
        Number(o.outlier_score) || 1.0,
        JSON.stringify(o.analysis || {})
      )
    );
    savedOutliers += 1;
  }

  for (let i = 0; i < batchStmts.length; i += 40) {
    await env.DB.batch(batchStmts.slice(i, i + 40));
  }

  return { ok: true, brand_slug: brandSlug, updated_channels: updatedChannels, saved_outliers: savedOutliers };
}

export async function getTopCompetitorOutliers(env, brandSlug, limit = 8) {
  try {
    const res = await env.DB.prepare(
      `SELECT platform, handle, video_id, title, url, duration_sec, views, likes, comments, median_views, outlier_score, analysis_json
       FROM competitor_outliers
       WHERE brand_slug = ?
       ORDER BY outlier_score DESC, views DESC
       LIMIT ?`
    ).bind(brandSlug, limit).all();
    return res?.results || [];
  } catch {
    return [];
  }
}

export async function getCompetitorInsightsForPrompt(env, brandSlug) {
  const rows = await getTopCompetitorOutliers(env, brandSlug, 5);
  if (!rows.length) return "";
  const lines = rows.map((r, i) => {
    let analysis = {};
    try {
      analysis = JSON.parse(r.analysis_json || "{}");
    } catch {}
    const hook = analysis.hook_pattern ? ` | Hook: ${analysis.hook_pattern}` : "";
    const adapt = analysis.adaptation_angle ? ` | Adapt: ${analysis.adaptation_angle}` : "";
    const isWebIdea = String(r.video_id || "").startsWith("radar_") || analysis.source_kind === "web_search_idea" || Number(r.views || 0) <= 0;
    if (isWebIdea) {
      return `${i + 1}. [web trend idea — views unmeasured] ${r.handle}: "${String(r.title).slice(0, 80)}"${hook}${adapt}`;
    }
    return `${i + 1}. [${Number(r.outlier_score).toFixed(1)}x outlier] ${r.handle}: "${String(r.title).slice(0, 80)}" (${r.views} views vs ${r.median_views} median)${hook}${adapt}`;
  });
  return [
    "COMPETITOR OUTLIER BREAKTHROUGHS (High-performing niche patterns — adapt the underlying mechanism & hook structure originally, NEVER copy verbatim):",
    ...lines,
  ].join("\n");
}

export async function buildCompetitorsDashboard(env, brandSlug, lang) {
  const profile = await getBrandProfile(env, brandSlug);
  const comps = await listCompetitors(env, profile.slug);
  const outliers = await getTopCompetitorOutliers(env, profile.slug, 8);

  if (!comps.length) {
    return {
      count: 0,
      text: `🕵️ <b>${escapeHtml(t(lang, "comp_header"))}: ${escapeHtml(profile.display_name)}</b> (<code>${escapeHtml(profile.slug)}</code>)\n\n${escapeHtml(t(lang, "comp_empty"))}`,
    };
  }

  const lines = [
    `🕵️ <b>${escapeHtml(t(lang, "comp_header"))}: ${escapeHtml(profile.display_name)}</b> (<code>${escapeHtml(profile.slug)}</code>)`,
    "",
    `<b>${escapeHtml(t(lang, "comp_tracked"))} (${comps.length}):</b>`,
  ];
  for (const c of comps.slice(0, 15)) {
    const ico = COMP_PLAT_ICONS[c.platform] || "📺";
    const med = c.median_views > 0 ? ` • ${t(lang, "comp_median_short")} ~${fmtNum(c.median_views)}` : "";
    lines.push(`• ${ico} <code>${escapeHtml(c.handle)}</code>${med}`);
  }

  if (outliers.length) {
    lines.push("", `🔥 <b>${escapeHtml(t(lang, "comp_top_outliers"))}:</b>`);
    outliers.forEach((o, i) => {
      const ico = COMP_PLAT_ICONS[o.platform] || "📺";
      lines.push(
        `${i + 1}. ${ico} <b>${Number(o.outlier_score).toFixed(1)}×</b> ${escapeHtml(o.handle)} — ${shortWordsLink(o.title, o.url, 4, 30)}`
      );
    });
  }

  return { count: comps.length, text: lines.join("\n") };
}

export async function sendCompetitorsManager(env, chatId, lang) {
  const active = await getActiveBrand(env);
  const comps = await listCompetitors(env, active);
  const header = `📋 <b>${escapeHtml(t(lang, "comp_manage_title"))}</b> (<code>${escapeHtml(active)}</code>)`;
  if (!comps.length) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: `${header}\n\n${escapeHtml(t(lang, "comp_manage_empty"))}`,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [
            { text: t(lang, "btn_discover_comp"), callback_data: "comp_discover:run" },
            { text: t(lang, "btn_add_comp_manual"), callback_data: "comp_add_help:show" },
          ],
          [{ text: t(lang, "btn_back_comp"), callback_data: "comp_open:dashboard" }],
        ],
      },
    });
    return;
  }

  const keyboard = comps.slice(0, 15).map((c) => [
    {
      text: `${t(lang, "btn_del_prefix")} ${COMP_PLAT_ICONS[c.platform] || "📺"} ${c.handle}`,
      callback_data: `comp_del:${String(c.platform || "yt").slice(0, 10)}|${String(c.handle || "").slice(0, 42)}`,
    },
  ]);
  keyboard.push([
    { text: t(lang, "btn_add_comp_manual"), callback_data: "comp_add_help:show" },
    { text: t(lang, "btn_discover_comp"), callback_data: "comp_discover:run" },
  ]);
  keyboard.push([{ text: t(lang, "btn_back_comp"), callback_data: "comp_open:dashboard" }]);

  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `${header}\n\n${escapeHtml(t(lang, "comp_manage_hint"))}`,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: keyboard },
  });
}

export async function handleCompetitorsCommand(env, chatId) {
  const lang = await getUiLang(env);
  const active = await getActiveBrand(env);
  const { count, text } = await buildCompetitorsDashboard(env, active, lang);
  const manageLabel = count > 0 ? `📋 Список (${count})` : "📋 Список";
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [
        [
          { text: "🔍 Скан YouTube", callback_data: "comp_scan:run" },
          { text: "🌐 Радар соцсетей", callback_data: "comp_social_scan:run" },
        ],
        [
          { text: t(lang, "btn_discover_comp"), callback_data: "comp_discover:run" },
          { text: manageLabel, callback_data: "comp_manage:list" },
        ],
        [
          { text: t(lang, "btn_add_comp_manual"), callback_data: "comp_add_help:show" },
        ],
      ],
    },
  });
}

export async function handleAddCompetitorCommand(env, chatId, trimmed) {
  const lang = await getUiLang(env);
  const arg = trimmed.replace(/^\/add_comp(@\S+)?\s*/i, "").trim();
  const parsed = parseCompetitorInput(arg);
  if (!parsed.handle) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: `${t(lang, "comp_usage")}\n\n<i>Поддерживаются: YouTube (<code>@канал</code>), Telegram (<code>https://t.me/канал</code> или <code>tg:@канал</code>) и Threads (<code>th:@аккаунт</code>).</i>`,
      parse_mode: "HTML",
    });
    return;
  }
  const active = await getActiveBrand(env);
  await addCompetitor(env, active, arg);
  const ico = COMP_PLAT_ICONS[parsed.platform] || "📺";
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `✅ ${escapeHtml(t(lang, "comp_added"))} <b>${escapeHtml(active)}</b>: ${ico} <code>${escapeHtml(parsed.handle)}</code>`,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          { text: t(lang, "btn_scan_comp"), callback_data: "comp_scan:run" },
          { text: t(lang, "btn_manage_comp"), callback_data: "comp_manage:list" },
        ],
      ],
    },
  });
}

export async function handleDelCompetitorCommand(env, chatId, trimmed) {
  const lang = await getUiLang(env);
  const arg = trimmed.replace(/^\/del_comp(@\S+)?\s*/i, "").trim();
  const active = await getActiveBrand(env);
  const ok = await removeCompetitor(env, active, arg);
  await sendText(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    ok ? `🗑 ${t(lang, "comp_removed")}: ${normalizeHandle(arg)}` : `⚠️ ${t(lang, "comp_not_found")}`
  );
}

export async function handleCompetitorsCallback(env, ctx, chatId, cb, action, arg) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  const active = await getActiveBrand(env);

  if (action === "comp_open") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "btn_competitors") });
    await handleCompetitorsCommand(env, chatId);
    return true;
  }

  if (action === "comp_manage") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    await sendCompetitorsManager(env, chatId, lang);
    return true;
  }

  if (action === "comp_add_help") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: `${t(lang, "comp_usage")}\n\n<i>Примеры для всех площадок:</i>\n• YouTube: <code>/add_comp @channel</code>\n• TikTok: <code>/add_comp tt:@account</code>\n• Instagram: <code>/add_comp ig:@account</code>\n• Telegram: <code>/add_comp https://t.me/channel</code>\n• Threads: <code>/add_comp th:@account</code>\n• X: <code>/add_comp x:@account</code>`,
      parse_mode: "HTML",
    });
    return true;
  }

  if (action === "comp_add") {
    const saved = await addCompetitor(env, active, arg);
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: saved ? `✅ ${saved}` : "Invalid" });
    if (saved) {
      await sendText(token, chatId, `✅ ${t(lang, "comp_added")} ${active}: ${saved}`);
    }
    return true;
  }

  if (action === "comp_del") {
    const ok = await removeCompetitor(env, active, arg);
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: ok ? `🗑 ${arg}` : t(lang, "comp_not_found"),
    });
    await sendCompetitorsManager(env, chatId, lang);
    return true;
  }

  if (action === "comp_social_scan") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🌐 Ищу свежие прорывы..." });
    const work = async () => {
    const [tgRes, radarRes] = await Promise.all([
      scanTelegramCompetitors(env, active).catch(() => ({ total_channels: 0, scanned: 0, outliers: 0, preview: [], failed_handles: [] })),
      scanThreadsTrendsAndCompetitors(env, active).catch(() => ({ outliers: 0, by_platform: {}, preview: [] })),
    ]);
    const bp = radarRes.by_platform || {};
    const tgTotal = tgRes.total_channels || tgRes.scanned || 0;
    const tgNote = tgTotal === 0 ? " (добавь через /add_comp https://t.me/канал)" : "";
    const lines = [
      radarRes.outliers > 0 || (tgRes.outliers || 0) > 0
        ? `✅ <b>Радар прорывов завершён</b> (живых источников: ${radarRes.sources_count || 0}):`
        : "⚠️ <b>Радар вернул 0 прорывов:</b>",
      `• 💬 Telegram: рабочих ${tgRes.scanned || 0}/${tgTotal}, прорывов ${tgRes.outliers || 0}${tgNote}`,
      `• 🎵 TikTok: ${bp.tiktok || 0} · 📸 Instagram: ${bp.instagram || 0}`,
      `• 🧵 Threads: ${bp.threads || 0} · 𝕏 X: ${bp.x || 0}`,
    ];
    if (Array.isArray(tgRes.failed_handles) && tgRes.failed_handles.length) {
      lines.push(`⚠️ Без t.me/s превью: <code>${escapeHtml(tgRes.failed_handles.slice(0, 6).join(", "))}</code>`);
    }
    if (radarRes.error) {
      lines.push(`⚠️ Детали: <code>${escapeHtml(radarRes.error)}</code>`);
    }

    const combinedPreview = [
      ...(Array.isArray(tgRes.preview) ? tgRes.preview : []),
      ...(Array.isArray(radarRes.preview) ? radarRes.preview : []),
    ].slice(0, 6);

    if (combinedPreview.length) {
      await env.DB.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
      ).bind(`radar_preview:${active}`, JSON.stringify(combinedPreview)).run().catch(() => {});

      lines.push("", "🔥 <b>Свежие темы и прорывы:</b>");
      combinedPreview.forEach((p, idx) => {
        const ico = COMP_PLAT_ICONS[p.platform] || "🌐";
        const h = p.hook ? ` — <i>${escapeHtml(p.hook)}</i>` : "";
        lines.push(`${idx + 1}. ${ico} ${shortWordsLink(p.title, p.url, 5, 36)}${h}`);
      });
    }
    if (combinedPreview.length) {
      lines.push("", "<i>Жми «⚡ Питч #N», чтобы сразу превратить тему в готовый сценарий/пост.</i>");
    }

    const kb = [];
    for (let i = 0; i < combinedPreview.length; i += 2) {
      const row = [{ text: `⚡ Питч #${i + 1}`, callback_data: `radar_pitch:${i + 1}` }];
      if (combinedPreview[i + 1]) {
        row.push({ text: `⚡ Питч #${i + 2}`, callback_data: `radar_pitch:${i + 2}` });
      }
      kb.push(row);
    }
    kb.push([
      { text: "🔄 Ещё темы", callback_data: "comp_social_scan:fresh" },
      { text: "🕵️ Конкуренты", callback_data: "comp_open:dashboard" },
    ]);

    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      text: lines.join("\n"),
      reply_markup: { inline_keyboard: kb },
    });
    };
    if (ctx?.waitUntil) ctx.waitUntil(work());
    else await work();
    return true;
  }

  if (action === "comp_scan" || action === "comp_discover") {
    const mode = action === "comp_scan" ? "sync_competitors" : "discover_competitors";
    const msgKey = action === "comp_scan" ? "comp_scan_started" : "comp_discover_started";
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: action === "comp_scan" ? "🔍 Сканирую конкурентов..." : "🔭 Ищу конкурентов...",
    });
    const work = async () => {
      if (action === "comp_scan") {
        await Promise.all([
          scanTelegramCompetitors(env, active).catch(() => null),
          scanThreadsTrendsAndCompetitors(env, active).catch(() => null),
        ]);
      }
      const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
        brand: active,
        topic: mode,
        voice: env.DEFAULT_VOICE || "Algenib",
        job_id: makeJobId(),
        mode,
        tier: "t4",
      });
      if (!dispatch.ok) {
        await sendText(token, chatId, `⚠️ Dispatch failed: ${dispatch.error}`);
        return;
      }
      await sendText(token, chatId, `🔄 ${t(lang, msgKey)}`);
    };
    if (ctx?.waitUntil) ctx.waitUntil(work());
    else await work();
    return true;
  }

  if (action === "comp_breakouts") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🚀 Ищу малые прорывы..." });
    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand: active,
      topic: "breakout_hunter",
      voice: env.DEFAULT_VOICE || "Algenib",
      job_id: makeJobId(),
      mode: "breakout_hunter",
      tier: "t4",
    });
    if (!dispatch.ok) {
      await sendText(token, chatId, `⚠️ Не удалось запустить поиск прорывов: ${dispatch.error}`);
      return true;
    }
    await sendText(token, chatId, `🚀 Запустил охоту за прорывными роликами на малых каналах для ${active} (~20–40 сек)...`);
    return true;
  }

  return false;
}
