/**
 * MediaLoop OS — Stage 4.2 Closed Analytics Loop & Conveyor Slot Engine
 * Tracks per-video YouTube & TikTok metrics (basic + deep retention/watch-time/saves/FYP)
 * in Cloudflare D1, detects view spikes on older videos, feeds winning & losing patterns
 * directly back into /signals and /new prompts, and powers /analytics & /log_tt.
 */

import { RENDER_WORKFLOW, dispatchWorkflow, escapeHtml, makeJobId, sendText, tgApi } from "./telegram.js";
import { getActiveBrand, getBrandProfile } from "./brands.js";
import { getTikTokAccount, handleTikTokSetupCommand } from "./tiktok.js";
import { getInstagramConfig, getInstagramStats, syncInstagramAnalytics } from "./instagram.js";

const CONVEYOR_SLOTS = {
  1: {
    dayRu: "Понедельник",
    slotLabel: "🎬 Озвученный ролик (35–50с)",
    promptHint: "Today is Monday: prioritize a 35–50s voiced vertical video (T3/T4/T5) aligned strictly with this brand's Content Pillars.",
    preferredTier: "t4",
  },
  2: {
    dayRu: "Вторник",
    slotLabel: "🎠 Карусель (5–7 слайдов)",
    promptHint: "Today is Tuesday: prioritize a 5–7 slide Photo Carousel (T2) with structured, high-save takeaways for this brand's audience.",
    preferredTier: "t2",
  },
  3: {
    dayRu: "Среда",
    slotLabel: "🎬 Озвученный ролик (36–46с)",
    promptHint: "Today is Wednesday: prioritize a 36–46s voiced vertical video (T3/T4/T5) exploring a distinct pillar from this brand's passport.",
    preferredTier: "t4",
  },
  4: {
    dayRu: "Четверг",
    slotLabel: "🎬 Глубокий разбор (90–150с) / озвученный ролик",
    promptHint: "Today is Thursday: prioritize a deeper narrative or evidence-backed breakdown (voiced vertical video T4/T5, 45–150s) in this brand's niche.",
    preferredTier: "t4",
  },
  5: {
    dayRu: "Пятница",
    slotLabel: "🎠 Карусель (5–7 слайдов)",
    promptHint: "Today is Friday: prioritize a 5–7 slide Photo Carousel (T2) structured as a clear checklist, comparison, or step-by-step guide in this brand's niche.",
    preferredTier: "t2",
  },
  6: {
    dayRu: "Суббота",
    slotLabel: "🎬 Озвученный ролик (35–50с)",
    promptHint: "Today is Saturday: prioritize a sharp high-retention 35–50s voiced vertical video (T3/T4/T5) or teaser for this brand.",
    preferredTier: "t4",
  },
  0: {
    dayRu: "Воскресенье",
    slotLabel: "🎥 Флагман YouTube 16:9 / короткий ролик",
    promptHint: "Today is Sunday: prioritize either a deep long-form 16:9 flagship topic or a crisp 30–45s voiced vertical insight for this brand.",
    preferredTier: "t4",
  },
};

export function getTodayConveyorHint(now = new Date()) {
  const kyiv = new Date(now.getTime() + 2 * 3600 * 1000);
  const dow = kyiv.getUTCDay();
  return CONVEYOR_SLOTS[dow] || CONVEYOR_SLOTS[1];
}

function safeParseJson(raw, fallback = {}) {
  if (!raw) return fallback;
  if (typeof raw === "object") return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function mergeJsonObjects(existingRaw, incomingRaw) {
  const existing = safeParseJson(existingRaw, {});
  const incoming = safeParseJson(incomingRaw, {});
  const merged = { ...existing };
  for (const [k, v] of Object.entries(incoming)) {
    if (v === null || v === undefined || v === "") continue;
    if (Array.isArray(v) && v.length === 0) continue;
    if (typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0) continue;
    merged[k] = v;
  }
  return JSON.stringify(merged);
}


let analyticsSchemaEnsured = false;

export async function ensureAnalyticsSchema(env) {
  if (analyticsSchemaEnsured) return;
  const alters = [
    "ALTER TABLE analytics_videos ADD COLUMN avg_watch_sec REAL NOT NULL DEFAULT 0",
    "ALTER TABLE analytics_videos ADD COLUMN total_watch_sec REAL NOT NULL DEFAULT 0",
    "ALTER TABLE analytics_videos ADD COLUMN full_watch_rate REAL NOT NULL DEFAULT 0",
    "ALTER TABLE analytics_videos ADD COLUMN reach INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE analytics_videos ADD COLUMN retention_json TEXT NOT NULL DEFAULT '{}'",
    "ALTER TABLE analytics_videos ADD COLUMN traffic_sources_json TEXT NOT NULL DEFAULT '{}'",
    "ALTER TABLE analytics_videos ADD COLUMN demographics_json TEXT NOT NULL DEFAULT '{}'",
    "ALTER TABLE analytics_videos ADD COLUMN source TEXT NOT NULL DEFAULT 'api'",
    "ALTER TABLE analytics_videos ADD COLUMN prev_views INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE analytics_videos ADD COLUMN spike_alerted_at TEXT",
  ];
  for (const sql of alters) {
    try {
      await env.DB.prepare(sql).run();
    } catch {
      // Column already exists
    }
  }
  analyticsSchemaEnsured = true;
}

export async function upsertAnalytics(env, payload) {
  await ensureAnalyticsSchema(env);
  const brandSlug = String(payload?.brand_slug || (await getActiveBrand(env))).trim();
  const videos = Array.isArray(payload?.videos) ? payload.videos : [];
  let upsertedVideos = 0;
  const spikes = [];
  const nowMs = Date.now();

  for (const v of videos) {
    const platform = String(v?.platform || "youtube").trim().toLowerCase();
    const videoId = String(v?.video_id || "").trim();
    if (!videoId) continue;

    const existing = await env.DB.prepare(
      `SELECT views, prev_views, published_at, spike_alerted_at,
              retention_json, traffic_sources_json, demographics_json, source
       FROM analytics_videos WHERE brand_slug = ? AND platform = ? AND video_id = ?`
    )
      .bind(brandSlug, platform, videoId)
      .first()
      .catch(() => null);

    const newViews = Math.max(0, Number(v.views) || 0);
    const oldViews = existing ? Math.max(0, Number(existing.views) || 0) : 0;
    const prevViews = existing ? (newViews > oldViews ? oldViews : Math.max(0, Number(existing.prev_views) || 0)) : newViews;

    // Spike detection for older TikTok/YouTube videos (>48h old) that suddenly surge in views
    let spikeAlertedAt = existing?.spike_alerted_at || null;
    if (existing && platform === "tiktok" && oldViews > 0 && newViews > oldViews) {
      const delta = newViews - oldViews;
      const pct = (delta / oldViews) * 100;
      const pubMs = existing.published_at ? Date.parse(existing.published_at) : 0;
      const ageHours = pubMs ? (nowMs - pubMs) / 3600000 : 999;
      const lastAlertMs = spikeAlertedAt ? Date.parse(String(spikeAlertedAt).replace(" ", "T") + "Z") : 0;
      const hoursSinceAlert = lastAlertMs ? (nowMs - lastAlertMs) / 3600000 : 999;

      if (ageHours >= 48 && hoursSinceAlert >= 48 && ((delta >= 500 && pct >= 25) || delta >= 2000)) {
        spikeAlertedAt = new Date(nowMs).toISOString();
        spikes.push({
          video_id: videoId,
          title: String(v.title || "").slice(0, 100),
          old_views: oldViews,
          new_views: newViews,
          delta,
          pct: Math.round(pct),
        });
      }
    }

    const retentionStr = mergeJsonObjects(existing?.retention_json, v.retention_json);
    const trafficStr = mergeJsonObjects(existing?.traffic_sources_json, v.traffic_sources_json);
    const demoStr = mergeJsonObjects(existing?.demographics_json, v.demographics_json);
    const incomingSource = String(v.source || "api").trim();
    const mergedSource =
      existing?.source && existing.source !== incomingSource ? "hybrid" : incomingSource;

    await env.DB.prepare(
      `INSERT INTO analytics_videos (
         brand_slug, platform, video_id, title, url, published_at,
         duration_sec, views, likes, comments, shares, saves, voice, tier,
         avg_watch_sec, total_watch_sec, full_watch_rate, reach,
         retention_json, traffic_sources_json, demographics_json,
         source, prev_views, spike_alerted_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(brand_slug, platform, video_id) DO UPDATE SET
         title = CASE WHEN excluded.title != '' THEN excluded.title ELSE analytics_videos.title END,
         url = CASE WHEN excluded.url != '' THEN excluded.url ELSE analytics_videos.url END,
         published_at = COALESCE(excluded.published_at, analytics_videos.published_at),
         duration_sec = CASE WHEN excluded.duration_sec > 0 THEN excluded.duration_sec ELSE analytics_videos.duration_sec END,
         views = CASE WHEN excluded.views > 0 THEN MAX(excluded.views, analytics_videos.views) ELSE analytics_videos.views END,
         likes = CASE WHEN excluded.likes > 0 THEN MAX(excluded.likes, analytics_videos.likes) ELSE analytics_videos.likes END,
         comments = CASE WHEN excluded.comments > 0 THEN MAX(excluded.comments, analytics_videos.comments) ELSE analytics_videos.comments END,
         shares = CASE WHEN excluded.shares > 0 THEN MAX(excluded.shares, analytics_videos.shares) ELSE analytics_videos.shares END,
         saves = CASE WHEN excluded.saves > 0 THEN MAX(excluded.saves, analytics_videos.saves) ELSE analytics_videos.saves END,
         avg_watch_sec = CASE WHEN excluded.avg_watch_sec > 0 THEN excluded.avg_watch_sec ELSE analytics_videos.avg_watch_sec END,
         total_watch_sec = CASE WHEN excluded.total_watch_sec > 0 THEN MAX(excluded.total_watch_sec, analytics_videos.total_watch_sec) ELSE analytics_videos.total_watch_sec END,
         full_watch_rate = CASE WHEN excluded.full_watch_rate > 0 THEN excluded.full_watch_rate ELSE analytics_videos.full_watch_rate END,
         reach = CASE WHEN excluded.reach > 0 THEN MAX(excluded.reach, analytics_videos.reach) ELSE analytics_videos.reach END,
         retention_json = excluded.retention_json,
         traffic_sources_json = excluded.traffic_sources_json,
         demographics_json = excluded.demographics_json,
         source = excluded.source,
         prev_views = excluded.prev_views,
         spike_alerted_at = COALESCE(excluded.spike_alerted_at, analytics_videos.spike_alerted_at),
         updated_at = datetime('now')`
    )
      .bind(
        brandSlug,
        platform,
        videoId,
        String(v.title || "").slice(0, 240),
        String(v.url || "").slice(0, 300),
        v.published_at ? String(v.published_at) : null,
        Math.max(0, Number(v.duration_sec) || 0),
        newViews,
        Math.max(0, Number(v.likes) || 0),
        Math.max(0, Number(v.comments) || 0),
        Math.max(0, Number(v.shares) || 0),
        Math.max(0, Number(v.saves) || 0),
        String(v.voice || ""),
        String(v.tier || ""),
        Math.max(0, Number(v.avg_watch_sec) || 0),
        Math.max(0, Number(v.total_watch_sec) || 0),
        Math.max(0, Number(v.full_watch_rate) || 0),
        Math.max(0, Number(v.reach) || 0),
        retentionStr,
        trafficStr,
        demoStr,
        mergedSource,
        prevViews,
        spikeAlertedAt
      )
      .run();
    upsertedVideos += 1;
  }

  const daily = payload?.daily;
  if (daily && typeof daily === "object") {
    const platform = String(daily.platform || "youtube").trim().toLowerCase();
    const metricDate = String(daily.metric_date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    await env.DB.prepare(
      `INSERT INTO analytics_daily (brand_slug, platform, metric_date, views, likes, shares, comments, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(brand_slug, platform, metric_date) DO UPDATE SET
         views = excluded.views,
         likes = excluded.likes,
         shares = excluded.shares,
         comments = excluded.comments,
         updated_at = datetime('now')`
    )
      .bind(
        brandSlug,
        platform,
        metricDate,
        Math.max(0, Number(daily.views) || 0),
        Math.max(0, Number(daily.likes) || 0),
        Math.max(0, Number(daily.shares) || 0),
        Math.max(0, Number(daily.comments) || 0)
      )
      .run();
  }

  const aud = payload?.audience_profile;
  if (aud && typeof aud === "object" && Object.keys(aud).length > 0) {
    let existingAud = {};
    try {
      const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
        .bind(`audience_profile:${brandSlug}`)
        .first();
      if (row?.value) existingAud = safeParseJson(row.value, {});
    } catch {}
    const mergedAud = { ...existingAud, ...aud, updated_at: new Date().toISOString() };
    await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    )
      .bind(`audience_profile:${brandSlug}`, JSON.stringify(mergedAud))
      .run();
  }

  return { ok: true, brand_slug: brandSlug, upserted_videos: upsertedVideos, spikes };
}

export async function getTopAnalyticsVideos(env, brandSlug, limit = 15, platform = "") {
  await ensureAnalyticsSchema(env);
  try {
    if (platform) {
      const res = await env.DB.prepare(
        `SELECT platform, video_id, title, url, published_at, duration_sec, views, likes, comments, shares, saves,
                avg_watch_sec, total_watch_sec, full_watch_rate, reach, retention_json, traffic_sources_json, source, updated_at
         FROM analytics_videos
         WHERE brand_slug = ? AND platform = ?
         ORDER BY views DESC, likes DESC
         LIMIT ?`
      )
        .bind(brandSlug, platform, limit)
        .all();
      return res?.results || [];
    }
    const res = await env.DB.prepare(
      `SELECT platform, video_id, title, url, published_at, duration_sec, views, likes, comments, shares, saves,
              avg_watch_sec, total_watch_sec, full_watch_rate, reach, retention_json, traffic_sources_json, source, updated_at
       FROM analytics_videos
       WHERE brand_slug = ?
       ORDER BY views DESC, likes DESC
       LIMIT ?`
    )
      .bind(brandSlug, limit)
      .all();
    return res?.results || [];
  } catch {
    return [];
  }
}

function formatDeepMetricsTag(r) {
  const extras = [];
  if (Number(r.avg_watch_sec) > 0) extras.push(`avg_watch=${Number(r.avg_watch_sec).toFixed(1)}s`);
  if (Number(r.full_watch_rate) > 0) extras.push(`full_watch=${Number(r.full_watch_rate).toFixed(1)}%`);
  if (Number(r.saves) > 0) extras.push(`saves=${r.saves}`);
  const traffic = safeParseJson(r.traffic_sources_json, {});
  if (Number(traffic.for_you) > 0) extras.push(`FYP=${Number(traffic.for_you).toFixed(0)}%`);
  const ret = safeParseJson(r.retention_json, {});
  if (ret.summary) extras.push(`retention="${String(ret.summary).slice(0, 75)}"`);
  return extras.length ? ` | ${extras.join(", ")}` : "";
}

async function getAudienceProfile(env, brandSlug) {
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
      .bind(`audience_profile:${brandSlug}`)
      .first();
    return row?.value ? safeParseJson(row.value, null) : null;
  } catch {
    return null;
  }
}

function formatAudienceLines(aud) {
  if (!aud || typeof aud !== "object") return [];
  const lines = [];
  const g = aud.gender_pct || {};
  const fPct = Number(g.Female || g.female || 0);
  const mPct = Number(g.Male || g.male || 0);
  if (fPct > 0 || mPct > 0) {
    lines.push(`• Пол: ${Math.round(fPct)}% Ж / ${Math.round(mPct)}% М`);
  }
  const terr = Array.isArray(aud.top_territories) ? aud.top_territories : [];
  const realTerr = terr.filter((t) => String(t.code || "").toLowerCase() !== "others");
  const useTerr = realTerr.length ? realTerr : terr;
  if (useTerr.length) {
    lines.push(
      "• Страны: " +
        useTerr
          .slice(0, 3)
          .map((t) => `${t.code} ${Math.round(Number(t.pct || 0))}%`)
          .join(", ")
    );
  }
  const peaks = Array.isArray(aud.peak_hours) ? aud.peak_hours : [];
  if (peaks.length) {
    const hrs = peaks
      .slice(0, 3)
      .map((p) => Number(p.hour))
      .sort((a, b) => a - b);
    if (hrs.length >= 2 && hrs[hrs.length - 1] - hrs[0] === hrs.length - 1) {
      lines.push(`• Пик: ${String(hrs[0]).padStart(2, "0")}:00 – ${String(hrs[hrs.length - 1]).padStart(2, "0")}:00`);
    } else {
      lines.push("• Пик: " + hrs.map((h) => `${String(h).padStart(2, "0")}:00`).join(", "));
    }
  }
  return lines;
}

function formatAudienceBriefLine(aud) {
  return formatAudienceLines(aud)
    .map((l) => l.replace(/^•\s*/, ""))
    .join(" | ");
}

export async function getWeeklyStrategy(env, brandSlug) {
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
      .bind(`weekly_strategy:${brandSlug}`)
      .first();
    if (row?.value) return safeParseJson(row.value, null);
  } catch {}
  return null;
}

export async function getTopInsightsForPrompt(env, brandSlug) {
  const rows = await getTopAnalyticsVideos(env, brandSlug, 25);
  if (!rows.length) {
    return "No live analytics synced yet. Rely on the Brand Passport patterns.";
  }

  const top6 = rows.slice(0, 6);
  const recentTitles = rows.map((r) => `- [${r.platform}] ${String(r.title || "").trim()}`).slice(0, 18);
  const topLines = top6.map((r, i) => {
    const eng =
      r.views > 0
        ? (((Number(r.likes) + Number(r.saves) + Number(r.comments)) / Number(r.views)) * 100).toFixed(1)
        : "0.0";
    const dur = r.duration_sec > 0 ? `${r.duration_sec}s` : "";
    return `${i + 1}. "${String(r.title || "").slice(0, 85)}" (${r.platform}${dur ? `, ${dur}` : ""}) — ${r.views} views, ${r.likes} likes (${eng}% eng)${formatDeepMetricsTag(r)}`;
  });

  const blocks = [
    "LIVE CHANNEL ANALYTICS (Double down on high-retention, high-save hook structures & pacing; DO NOT repeat already-published titles):",
    "Top Performers:",
    ...topLines,
  ];

  if (rows.length >= 8) {
    const bottom3 = rows.slice(-3);
    blocks.push(
      "Lower Performers (avoid similar weak hooks / drop-off patterns):",
      ...bottom3.map(
        (r) =>
          `- "${String(r.title || "").slice(0, 80)}" (${r.platform}) — ${r.views} views${formatDeepMetricsTag(r)}`
      )
    );
  }

  const aud = await getAudienceProfile(env, brandSlug);
  const audLine = formatAudienceBriefLine(aud);
  if (audLine) {
    blocks.push(`Audience Profile (TikTok Studio): ${audLine}`);
  }
  const strat = await getWeeklyStrategy(env, brandSlug);
  if (strat && typeof strat === "object") {
    const dirs = Array.isArray(strat.next_week_directives) ? strat.next_week_directives : [];
    const exps = Array.isArray(strat.audience_experiments) ? strat.audience_experiments : [];
    const opps = Array.isArray(strat.breakout_opportunities) ? strat.breakout_opportunities : [];
    if (dirs.length || exps.length || opps.length) {
      blocks.push("AI COUNCIL EDITORIAL GUIDANCE (creative angle only — NEVER override T1-T5 format/duration rules or invent technical bugs):");
      for (const d of dirs.slice(0, 5)) blocks.push(`- Directive: ${d}`);
      for (const e of exps.slice(0, 3)) {
        blocks.push(`- Audience A/B Test [${e.segment || ""} | ${e.format || ""}]: ${e.hypothesis || ""}`);
      }
      for (const o of opps.slice(0, 3)) {
        blocks.push(`- Micro-Channel Breakout Angle: ${o.our_angle || ""}`);
      }
    }
  }
  blocks.push("Already Published (avoid verbatim overlap):", ...recentTitles);
  return blocks.join("\n");
}

export async function getAnalyticsBriefLine(env, brandSlug) {
  try {
    const agg = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(views), 0) AS total_views, COALESCE(SUM(likes), 0) AS total_likes,
              COALESCE(SUM(saves), 0) AS total_saves
       FROM analytics_videos WHERE brand_slug = ?`
    )
      .bind(brandSlug)
      .first();
    if (!agg || !agg.cnt) {
      return "• Аналитика: пока нет данных (нажми /analytics → Синхронизировать)";
    }
    const top = await env.DB.prepare(
      `SELECT title, views FROM analytics_videos WHERE brand_slug = ? ORDER BY views DESC LIMIT 1`
    )
      .bind(brandSlug)
      .first();
    const topStr = top ? ` | Топ: «${String(top.title).slice(0, 32)}…» (${top.views})` : "";
    const saveStr = agg.total_saves > 0 ? `, 🔖${agg.total_saves}` : "";
    return `• Аналитика (${agg.cnt} видео): ${Number(agg.total_views).toLocaleString("ru-RU")} просм., ❤️${agg.total_likes}${saveStr}${topStr}`;
  } catch {
    return "• Аналитика: не синхронизирована (/analytics)";
  }
}


// ── Telegram Channel Binding & $0 Public Analytics (v5.4.0) ─────────────────

function normalizeTgChannelInput(raw) {
  let s = String(raw || "").trim();
  if (!s) return null;
  s = s.replace(/^https?:\/\/(?:t\.me|telegram\.me)\//i, "");
  s = s.replace(/^(?:t\.me|telegram\.me)\//i, "");
  s = s.split(/[?#/]/)[0].trim();
  if (!s) return null;
  if (/^-100\d{5,}$/.test(s) || /^-\d{5,}$/.test(s)) {
    return { chat_id: s, username: "" };
  }
  const uname = s.replace(/^@+/, "").trim();
  if (!/^[a-zA-Z0-9_]{4,64}$/.test(uname)) return null;
  return { chat_id: `@${uname}`, username: uname };
}

export async function getTelegramChannelConfig(env, brandSlug) {
  try {
    const slug = String(brandSlug || "").trim();
    if (slug) {
      const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
        .bind(`tg_channel_${slug}`)
        .first();
      if (row?.value) {
        const parsed = JSON.parse(row.value);
        if (parsed?.chat_id) return parsed;
      }
    }
  } catch {}
  if (env.TELEGRAM_CHANNEL_ID) {
    return normalizeTgChannelInput(env.TELEGRAM_CHANNEL_ID) || {
      chat_id: String(env.TELEGRAM_CHANNEL_ID).trim(),
      username: "",
    };
  }
  return null;
}

export async function getTelegramChannelStats(env, brandSlug) {
  try {
    const slug = String(brandSlug || "").trim();
    if (!slug) return null;
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
      .bind(`tg_stats_${slug}`)
      .first();
    return row?.value ? JSON.parse(row.value) : null;
  } catch {
    return null;
  }
}

function parseTgCount(raw) {
  const s = String(raw || "").trim().toUpperCase().replace(/\s+/g, "");
  if (!s) return 0;
  const m = s.match(/^([0-9]+(?:[.,][0-9]+)?)([KM]?)$/);
  if (!m) return parseInt(s.replace(/[^0-9]/g, ""), 10) || 0;
  const num = parseFloat(m[1].replace(",", "."));
  if (m[2] === "M") return Math.round(num * 1_000_000);
  if (m[2] === "K") return Math.round(num * 1_000);
  return Math.round(num);
}

function decodeHtmlBasic(str) {
  return String(str || "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchTelegramPublicPosts(username, limit = 20) {
  const uname = String(username || "").replace(/^@+/, "").trim();
  if (!uname) return [];
  try {
    const res = await fetch(`https://t.me/s/${encodeURIComponent(uname)}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MediaLoopOS/5.4)",
        Accept: "text/html",
      },
    });
    if (!res.ok) return [];
    const html = await res.text();
    const parts = html.split('data-post="');
    const posts = [];
    for (let i = 1; i < parts.length; i++) {
      const chunk = parts[i];
      const postIdMatch = chunk.match(/^([^"]+)"/);
      if (!postIdMatch) continue;
      const postSlug = postIdMatch[1].trim(); // e.g. channel/42
      const numId = postSlug.split("/")[1];
      if (!numId || !/^\d+$/.test(numId)) continue;

      const viewsMatch = chunk.match(/class="tgme_widget_message_views"[^>]*>([^<]+)</i);
      const views = viewsMatch ? parseTgCount(viewsMatch[1]) : 0;

      const timeMatch = chunk.match(/datetime="([^"]+)"/i);
      const published_at = timeMatch ? timeMatch[1].trim() : new Date().toISOString();

      const textMatch = chunk.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
      const cleanText = textMatch ? decodeHtmlBasic(textMatch[1]) : "";
      const title = (cleanText || `Telegram post #${numId}`).slice(0, 90);

      posts.push({
        platform: "telegram",
        video_id: `tg_${postSlug.replace(/[^a-zA-Z0-9_-]/g, "_")}`,
        title,
        views,
        likes: 0,
        comments: 0,
        saves: 0,
        published_at,
        source: "tg_public",
      });
    }
    return posts.slice(-limit);
  } catch {
    return [];
  }
}

export async function syncTelegramAnalytics(env, brandSlug) {
  const slug = String(brandSlug || "").trim() || (await getActiveBrand(env));
  const cfg = await getTelegramChannelConfig(env, slug);
  if (!cfg?.chat_id) {
    return { ok: false, reason: "no_channel" };
  }

  const chatRes = await tgApi(env.TELEGRAM_BOT_TOKEN, "getChat", { chat_id: cfg.chat_id });
  const cntRes = await tgApi(env.TELEGRAM_BOT_TOKEN, "getChatMemberCount", { chat_id: cfg.chat_id });

  const username = String(chatRes?.result?.username || cfg.username || "").replace(/^@+/, "").trim();
  const title = String(chatRes?.result?.title || cfg.title || (username ? `@${username}` : cfg.chat_id)).trim();
  const members = cntRes?.ok ? Number(cntRes.result || 0) : 0;

  let posts = [];
  if (username) {
    posts = await fetchTelegramPublicPosts(username, 20);
    if (posts.length) {
      await upsertAnalytics(env, { brand_slug: slug, videos: posts });
    }
  }

  const statsObj = {
    chat_id: cfg.chat_id,
    username,
    title,
    members,
    posts_synced: posts.length,
    updated_at: new Date().toISOString(),
  };

  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(`tg_stats_${slug}`, JSON.stringify(statsObj)).run();

  if (chatRes?.ok && (username !== cfg.username || title !== cfg.title)) {
    const updatedCfg = { ...cfg, username, title };
    await env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).bind(`tg_channel_${slug}`, JSON.stringify(updatedCfg)).run();
  }

  return { ok: Boolean(chatRes?.ok || cntRes?.ok || posts.length), ...statsObj };
}

export async function handleSetTgChannelCommand(env, chatId, trimmed) {
  const active = await getActiveBrand(env);
  const arg = String(trimmed || "").replace(/^\/set_tg_channel(@\S+)?\s*/i, "").trim();
  if (!arg) {
    const cur = await getTelegramChannelConfig(env, active);
    const curLine = cur?.chat_id
      ? `Сейчас привязан: <b>${escapeHtml(cur.username ? `@${cur.username}` : cur.chat_id)}</b>`
      : "Сейчас канал не привязан.";
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: [
        `💬 <b>Telegram-канал для ${escapeHtml(active)}</b>`,
        curLine,
        "",
        "Как привязать:",
        "<code>/set_tg_channel @username</code>",
        "или для приватного канала:",
        "<code>/set_tg_channel -1001234567890</code>",
        "",
        "Отвязать: <code>/set_tg_channel off</code>",
      ].join("\n"),
      parse_mode: "HTML",
    });
    return;
  }

  if (arg.toLowerCase() === "off" || arg.toLowerCase() === "clear") {
    await env.DB.prepare(`DELETE FROM settings WHERE key IN (?, ?)`).bind(`tg_channel_${active}`, `tg_stats_${active}`).run();
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `✅ Привязка Telegram-канала для ${active} сброшена.`);
    return;
  }

  const parsed = normalizeTgChannelInput(arg);
  if (!parsed) {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, "⚠️ Неверный формат. Пример: /set_tg_channel @my_channel или /set_tg_channel -1001234567890");
    return;
  }

  const chatRes = await tgApi(env.TELEGRAM_BOT_TOKEN, "getChat", { chat_id: parsed.chat_id });
  if (!chatRes?.ok) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: [
        `⚠️ Бот не видит канал <code>${escapeHtml(parsed.chat_id)}</code>.`,
        `Причина: <i>${escapeHtml(String(chatRes?.description || "chat not found"))}</i>`,
        "",
        "Проверь, что бот добавлен в администраторы канала (с правом публикации), и повтори команду.",
      ].join("\n"),
      parse_mode: "HTML",
    });
    return;
  }

  const savedCfg = {
    chat_id: parsed.chat_id,
    username: String(chatRes.result?.username || parsed.username || "").replace(/^@+/, ""),
    title: String(chatRes.result?.title || parsed.chat_id),
  };

  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(`tg_channel_${active}`, JSON.stringify(savedCfg)).run();

  const sync = await syncTelegramAnalytics(env, active);
  const label = savedCfg.username ? `@${savedCfg.username}` : savedCfg.chat_id;
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: [
      `✅ <b>Telegram-канал подключён для ${escapeHtml(active)}!</b>`,
      `• Канал: <b>${escapeHtml(savedCfg.title)}</b> (<code>${escapeHtml(label)}</code>)`,
      `• Подписчиков: <b>${Number(sync.members || 0).toLocaleString("ru-RU")}</b>`,
      `• Считано постов: <b>${Number(sync.posts_synced || 0)}</b>`,
      "",
      "<i>Теперь автопостинг и аналитика Telegram работают с этим каналом.</i>",
    ].join("\n"),
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[
        { text: "📈 Моя аналитика", callback_data: "analytics_open:dashboard" },
        { text: "📡 Режим публикаций", callback_data: "sys_open:pub_modes" },
      ]],
    },
  });
}

export async function buildAnalyticsDashboard(env, brandSlug) {
  const profile = await getBrandProfile(env, brandSlug);
  const slot = getTodayConveyorHint();
  const rows = await getTopAnalyticsVideos(env, profile.slug, 200);
  const aud = await getAudienceProfile(env, profile.slug);
  const ttAcc = await getTikTokAccount(env, profile.slug);
  const ttBadge = ttAcc?.access_token
    ? `✅ TikTok: ${escapeHtml(ttAcc.display_name || "Personal")} (👥 ${Number(ttAcc.follower_count || 0).toLocaleString("ru-RU")})`
    : "⚪ TikTok не подключён (/tiktok)";
  const tgCfg = await getTelegramChannelConfig(env, profile.slug);
  const tgStats = await getTelegramChannelStats(env, profile.slug);
  const tgLabel = tgCfg?.username ? `@${tgCfg.username}` : (tgCfg?.title || tgCfg?.chat_id || "");
  const tgBadge = tgCfg?.chat_id
    ? `✅ Telegram: ${escapeHtml(tgLabel)} (👥 ${Number(tgStats?.members || 0).toLocaleString("ru-RU")})`
    : "⚪ Telegram не подключён (/set_tg_channel)";
  const igCfg = await getInstagramConfig(env, profile.slug);
  const igStats = await getInstagramStats(env, profile.slug);
  const igUser = igStats?.username || igCfg?.username || "";
  const igBadge = igCfg?.access_token
    ? (igUser
        ? `✅ Instagram: @${escapeHtml(igUser)} (👥 ${Number(igStats?.followers || 0).toLocaleString("ru-RU")})`
        : "✅ Instagram: Secret подключён (нажми 🔄 Синхр.)")
    : "⚪ Instagram не подключён (Secret INSTAGRAM_ACCESS_TOKEN)";

  if (!rows.length) {
    return [
      `📈 <b>${escapeHtml(profile.display_name)}</b>`,
      `📅 ${slot.dayRu}: ${escapeHtml(slot.slotLabel)}`,
      `🎵 ${ttBadge}`,
      `💬 ${tgBadge}`,
      `📸 ${igBadge}`,
      "",
      "В базе пока нет метрик. Нажми <b>🔄 Синхр. аналитику</b>.",
    ].join("\n");
  }

  let totalViews = 0;
  let totalLikes = 0;
  let totalSaves = 0;
  let ytCount = 0;
  let ttCount = 0;
  let tgCount = 0;
  let igCount = 0;
  let deepCount = 0;
  let fullWatchSum = 0;
  let fullWatchCnt = 0;

  for (const r of rows) {
    totalViews += Number(r.views || 0);
    totalLikes += Number(r.likes || 0);
    totalSaves += Number(r.saves || 0);
    if (r.platform === "tiktok") ttCount += 1;
    else if (r.platform === "telegram") tgCount += 1;
    else if (r.platform === "instagram") igCount += 1;
    else ytCount += 1;
    if (Number(r.full_watch_rate) > 0 || Number(r.avg_watch_sec) > 0) {
      deepCount += 1;
    }
    if (Number(r.full_watch_rate) > 0) {
      fullWatchSum += Number(r.full_watch_rate);
      fullWatchCnt += 1;
    }
  }
  const avgViews = Math.round(totalViews / rows.length);
  const top5 = rows.slice(0, 5);

  const blocks = [];
  blocks.push(
    [
      `📈 <b>${escapeHtml(profile.display_name)}</b>`,
      `📅 ${slot.dayRu}: ${escapeHtml(slot.slotLabel)}`,
      `🎵 ${ttBadge}`,
      `💬 ${tgBadge}`,
      `📸 ${igBadge}`,
    ].join("\n")
  );

  const statsLines = [
    `📊 <b>Сводка (${rows.length} публ.)</b>`,
    `• YT: ${ytCount} | TT: ${ttCount}` + (igCount > 0 ? ` | IG: ${igCount}` : "") + (tgCount > 0 ? ` | TG: ${tgCount}` : ""),
    `• Просмотры: <b>${totalViews.toLocaleString("ru-RU")}</b> (ср. ${avgViews.toLocaleString("ru-RU")})`,
    `• Лайки: ${totalLikes.toLocaleString("ru-RU")}` + (totalSaves > 0 ? ` | Сохр.: ${totalSaves}` : ""),
  ];
  if (deepCount > 0) {
    const fwPart = fullWatchCnt > 0 ? ` (ср. досмотр ${(fullWatchSum / fullWatchCnt).toFixed(0)}%)` : "";
    statsLines.push(`• С глубинкой: ${deepCount}${fwPart}`);
  }
  blocks.push(statsLines.join("\n"));

  const audLines = formatAudienceLines(aud);
  if (audLines.length) {
    blocks.push(["👥 <b>Аудитория</b>", ...audLines].join("\n"));
  }

  const topLines = ["🏆 <b>Топ-5 роликов</b>"];
  top5.forEach((r, idx) => {
    const icon = r.platform === "tiktok" ? "🎵" : (r.platform === "telegram" ? "💬" : (r.platform === "instagram" ? "📸" : "▶️"));
    const dur = r.duration_sec > 0 ? ` • ${r.duration_sec}с` : "";
    const fw = Number(r.full_watch_rate) > 0 ? ` • ${Number(r.full_watch_rate).toFixed(0)}%` : "";
    const cleanTitle = String(r.title || "").replace(/\s+/g, " ").trim().slice(0, 48);
    topLines.push(
      `${idx + 1}. ${icon} <b>${Number(r.views).toLocaleString("ru-RU")}</b> • ❤️ ${r.likes}${fw}${dur}\n   <i>${escapeHtml(cleanTitle)}</i>`
    );
  });
  blocks.push(topLines.join("\n"));

  blocks.push("<i>💡 Выгрузки TikTok Studio (.zip / .csv) → Drive / 06-ANALYTICS/inbox/</i>");
  return blocks.join("\n\n");
}

export async function handleAnalyticsCommand(env, chatId) {
  const active = await getActiveBrand(env);
  const text = await buildAnalyticsDashboard(env, active);
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          { text: "🔄 Синхр. аналитику", callback_data: "analytics_sync:all" },
          { text: "🏛 Совет ИИ (5 агентов)", callback_data: "council_hub:open" },
        ],
        [
          { text: "🕵️ Конкуренты", callback_data: "comp_open:dashboard" },
          { text: "🚀 Малые прорывы", callback_data: "comp_breakouts:run" },
        ],
      ],
    },
  });
}

export async function handleSyncAnalyticsCommand(env, chatId) {
  const active = await getActiveBrand(env);
  const [tgSync, igSync] = await Promise.all([
    syncTelegramAnalytics(env, active).catch(() => null),
    syncInstagramAnalytics(env, active).catch(() => null),
  ]);
  const jobId = makeJobId();
  const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
    brand: active,
    topic: "sync_analytics",
    voice: env.DEFAULT_VOICE || "Algenib",
    job_id: jobId,
    mode: "sync_analytics",
    tier: "t4",
  });
  const extraNotes = [];
  if (tgSync?.ok) {
    extraNotes.push(`💬 Telegram: 👥 ${Number(tgSync.members || 0).toLocaleString("ru-RU")}, постов: ${Number(tgSync.posts_synced || 0)}`);
  }
  if (igSync?.ok) {
    extraNotes.push(`📸 Instagram: 👥 ${Number(igSync.followers || 0).toLocaleString("ru-RU")}, публ.: ${Number(igSync.posts_synced || 0)}`);
  } else if (igSync?.reason && igSync.reason !== "no_token") {
    extraNotes.push(`⚠️ Instagram: ${igSync.reason}`);
  }
  const extraText = extraNotes.length ? `\n${extraNotes.join("\n")}` : "";
  if (!dispatch.ok) {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⚠️ Не удалось запустить сбор аналитики YT/TT: ${dispatch.error}${extraText}`);
    return;
  }
  await sendText(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    `🔄 Запустил синхронизацию аналитики для ${active}: YouTube + TikTok + 06-ANALYTICS/inbox/ (15–40 сек)...${extraText}`
  );
}

export async function handleLogTikTokCommand(env, chatId, trimmed) {
  // Format: /log_tt <views> <likes> [saves] <title>
  const raw = trimmed.replace(/^\/log_tt(@\S+)?\s*/i, "").trim();
  const m = raw.match(/^(\d+)\s+(\d+)(?:\s+(\d+))?\s+(.+)$/);
  if (!m) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: "Формат команды:\n<code>/log_tt просмотры лайки сохранения Название ролика</code>",
      parse_mode: "HTML",
    });
    return;
  }

  const views = Number(m[1]);
  const likes = Number(m[2]);
  const saves = m[3] ? Number(m[3]) : 0;
  const title = m[4].trim();
  const active = await getActiveBrand(env);
  const slugId = `tt_${title.toLowerCase().replace(/[^a-zа-яіїєґ0-9]+/gi, "_").slice(0, 40)}`;

  await upsertAnalytics(env, {
    brand_slug: active,
    videos: [
      {
        platform: "tiktok",
        video_id: slugId,
        title,
        views,
        likes,
        saves,
        source: "manual",
        published_at: new Date().toISOString(),
      },
    ],
  });

  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `✅ Записано в аналитику <b>${escapeHtml(active)}</b> (TikTok):\n🎵 <b>${escapeHtml(title)}</b>\n👁 ${views.toLocaleString("ru-RU")} • ❤️ ${likes} • 🔖 ${saves}\n\nТеперь этот ролик учитывается в /signals и /new.`,
    parse_mode: "HTML",
  });
}

export async function handleAnalyticsCallback(env, chatId, cb, action, arg) {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (action === "analytics_sync") {
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: "🔄 Запускаю синхронизацию аналитики...",
    });
    await handleSyncAnalyticsCommand(env, chatId);
    return true;
  }
  if (action === "analytics_open") {
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: "📈 Аналитика",
    });
    await handleAnalyticsCommand(env, chatId);
    return true;
  }
  if (action === "tiktok_setup") {
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: "🎵 TikTok API",
    });
    await handleTikTokSetupCommand(env, chatId);
    return true;
  }
  if (action === "council_hub") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    await sendCouncilHub(env, chatId);
    return true;
  }
  if (action === "council_run") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🏛 Собираю всех 5 агентов..." });
    await handleStrategyCommand(env, chatId);
    return true;
  }
  if (action === "council_agent") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "⚡ Вызываю агента..." });
    await handleSingleAgentCommand(env, chatId, arg);
    return true;
  }
  return false;
}

export async function sendCouncilHub(env, chatId) {
  const active = await getActiveBrand(env);
  const text = [
    `🏛 <b>Совет ИИ</b> (<code>${escapeHtml(active)}</code>)`,
    "",
    "Запусти общий спор всех 5 агентов или вызови любого специалиста отдельно для быстрого отчёта и действий:",
    "• <b>🧠 Стратег</b> — цифры, тренды, малые прорывы",
    "• <b>🔎 Коля</b> — аудит воронки, дубли, контроль цикла",
    "• <b>✂️ Изюм</b> — жёсткий разбор хуков, клише и удержания",
    "• <b>👁️ Витя</b> — живой зритель + комментарии YouTube",
    "• <b>🎬 Дима</b> — упаковка, визуальный ритм и форматы",
  ].join("\n");
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [{ text: "🏛 Общий Совет (все 5 агентов)", callback_data: "council_run:all" }],
        [
          { text: "🧠 Стратег", callback_data: "council_agent:strategist" },
          { text: "🔎 Коля • Аудит", callback_data: "council_agent:auditor" },
        ],
        [
          { text: "✂️ Изюм • Критик", callback_data: "council_agent:critic" },
          { text: "👁️ Витя • Зритель", callback_data: "council_agent:viewer" },
        ],
        [
          { text: "🎬 Дима • Упаковка", callback_data: "council_agent:producer" },
          { text: "🚀 Малые прорывы", callback_data: "comp_breakouts:run" },
        ],
        [
          { text: "📈 Моя аналитика", callback_data: "analytics_open:dashboard" },
          { text: "📡 3 темы по консенсусу", callback_data: "discover_signals:3" },
        ],
      ],
    },
  });
}

export async function handleSingleAgentCommand(env, chatId, agentKey) {
  const active = await getActiveBrand(env);
  const labels = {
    strategist: "🧠 Стратег (цифры, тренды, гипотезы)",
    auditor: "🔎 Коля (аудит воронки и дублей)",
    critic: "✂️ Изюм (жёсткий разбор хуков и качества)",
    viewer: "👁️ Витя (живой зритель + комментарии YouTube)",
    producer: "🎬 Дима (визуал, ритм и упаковка под платформы)",
  };
  const key = labels[agentKey] ? agentKey : "strategist";
  const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
    brand: active,
    topic: key,
    voice: "Algenib",
    job_id: makeJobId(),
    mode: "agent_report",
    tier: "t4",
  });
  if (dispatch.ok) {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⚡ Вызываю: ${labels[key]} (${active})... Отчёт и кнопки действий придут через ~25–40 сек.`);
  } else {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⚠️ Не удалось вызвать агента: ${dispatch.error}`);
  }
}

export async function handleStrategyCommand(env, chatId) {
  const active = await getActiveBrand(env);
  const jobId = makeJobId();
  const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
    brand: active,
    topic: "weekly_strategy",
    voice: "Algenib",
    job_id: jobId,
    mode: "weekly_strategy",
    tier: "t4",
  });
  if (dispatch.ok) {
    await sendText(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      `🏛 Запускаю Совет ИИ (${active})...
Идёт дискуссия 5 агентов: 🧠 Стратег ↔ 🔎 Коля ↔ ✂️ Изюм ↔ 👁️ Витя ↔ 🎬 Дима (аналитика, Ж/М-тесты, малые прорывы и проверка выполнения прошлых решений). Отчёт придёт через ~60–90 сек.`
    );
  } else {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⚠️ Не удалось запустить Совет ИИ: ${dispatch.error}`);
  }
}
