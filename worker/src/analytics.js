/**
 * MediaLoop OS — Stage 4.2 Closed Analytics Loop & Conveyor Slot Engine
 * Tracks per-video YouTube & TikTok metrics (basic + deep retention/watch-time/saves/FYP)
 * in Cloudflare D1, detects view spikes on older videos, feeds winning & losing patterns
 * directly back into /signals and /new prompts, and powers /analytics & /log_tt.
 */

import { RENDER_WORKFLOW, dispatchWorkflow, escapeHtml, getKyivDateParts, makeJobId, sendText, tgApi } from "./telegram.js";
import { getActiveBrand, getBrandProfile } from "./brands.js";
import { getTikTokAccount, handleTikTokSetupCommand } from "./tiktok.js";
import { getInstagramConfig, getInstagramStats, syncInstagramAnalytics } from "./instagram.js";
import { getThreadsConfig, getThreadsStats, syncThreadsAnalytics } from "./threads.js";
import { getBrandPlaybook, runWeeklyPlaybookUpdate } from "./calendar.js";
import { getXConfig, getXStats, syncXAnalytics } from "./x.js";
import { fmtNum as fmtLocaleNum, getUiLang, t } from "./i18n.js";

const CONVEYOR_PROMPTS = {
  1: { promptHint: "Today is Monday: prioritize a 35–50s voiced vertical video (T3/T4/T5) aligned strictly with this brand's Content Pillars.", preferredTier: "t4" },
  2: { promptHint: "Today is Tuesday: prioritize a 5–7 slide Photo Carousel (T2) with structured, high-save takeaways for this brand's audience.", preferredTier: "t2" },
  3: { promptHint: "Today is Wednesday: prioritize a 36–46s voiced vertical video (T3/T4/T5) exploring a distinct pillar from this brand's passport.", preferredTier: "t4" },
  4: { promptHint: "Today is Thursday: prioritize a deeper narrative or evidence-backed breakdown (voiced vertical video T4/T5, 45–150s) in this brand's niche.", preferredTier: "t4" },
  5: { promptHint: "Today is Friday: prioritize a 5–7 slide Photo Carousel (T2) structured as a clear checklist, comparison, or step-by-step guide in this brand's niche.", preferredTier: "t2" },
  6: { promptHint: "Today is Saturday: prioritize a sharp high-retention 35–50s voiced vertical video (T3/T4/T5) or teaser for this brand.", preferredTier: "t4" },
  0: { promptHint: "Today is Sunday: prioritize either a deep long-form 16:9 flagship topic or a crisp 30–45s voiced vertical insight for this brand.", preferredTier: "t4" },
};

export function getTodayConveyorHint(now = new Date(), lang = "en") {
  const { dow } = getKyivDateParts(now);
  const d = dow in CONVEYOR_PROMPTS ? dow : 1;
  const meta = CONVEYOR_PROMPTS[d];
  const dayLabel = t(lang, `an_day_${d}`);
  return {
    dayRu: dayLabel,
    dayLabel,
    slotLabel: t(lang, `an_slot_${d}`),
    promptHint: meta.promptHint,
    preferredTier: meta.preferredTier,
  };
}

export function isLongFormL1(row) {
  if (!row || typeof row !== "object") return false;
  if (String(row.tier || "").trim().toLowerCase() === "l1") return true;
  if (String(row.platform || "").trim().toLowerCase() === "youtube") {
    if (String(row.url || "").toLowerCase().includes("/watch?v=")) return true;
    if (Number(row.duration_sec || 0) > 180) return true;
  }
  return false;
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

  const existingMap = new Map();
  const jobMetaByVid = new Map();
  const jobMetaByTitle = new Map();
  if (videos.length > 0) {
    try {
      const existingRows = await env.DB.prepare(
        `SELECT platform, video_id, views, prev_views, published_at, spike_alerted_at,
                retention_json, traffic_sources_json, demographics_json, source, voice, tier
         FROM analytics_videos WHERE brand_slug = ?`
      ).bind(brandSlug).all();
      for (const r of existingRows?.results || []) {
        existingMap.set(`${r.platform}:${r.video_id}`, r);
      }
    } catch {}
    try {
      const jobRows = await env.DB.prepare(
        `SELECT topic, voice, script_json, video_meta_json FROM jobs WHERE brand_slug = ? AND status IN ('published', 'scheduled', 'vaulted', 'archived') ORDER BY updated_at DESC LIMIT 200`
      ).bind(brandSlug).all();
      for (const jr of jobRows?.results || []) {
        const jm = safeParseJson(jr.video_meta_json, {});
        const js = safeParseJson(jr.script_json, {});
        const info = { voice: String(jr.voice || jm.voice || "").trim(), tier: String(jm.tier || "").trim().toLowerCase() };
        if (!info.voice && !info.tier) continue;
        for (const extK of ["youtube_video_id", "tiktok_publish_id", "instagram_media_id", "threads_post_id", "telegram_message_id"]) {
          const platform = extK.split("_")[0];
          const prefix = { instagram: "ig_", threads: "th_" }[platform] || "";
          if (jm[extK] && platform !== "telegram" && platform !== "tiktok") {
            jobMetaByVid.set(platform + ":" + prefix + String(jm[extK]).trim(), info);
          }
        }
        const titles = [jr.topic, jm.title, js.title, js.youtube_title];
        for (const rawT of titles) {
          const normT = String(rawT || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 48);
          if (normT && !jobMetaByTitle.has(normT)) jobMetaByTitle.set(normT, info);
        }
      }
    } catch {}
  }

  const batchStmts = [];
  for (const v of videos) {
    const platform = String(v?.platform || "youtube").trim().toLowerCase();
    const videoId = String(v?.video_id || "").trim();
    if (!videoId) continue;

    const existing = existingMap.get(`${platform}:${videoId}`) || null;

    const newViews = Math.max(0, Number(v.views) || 0);
    const oldViews = existing ? Math.max(0, Number(existing.views) || 0) : 0;
    const prevViews = existing ? (newViews > oldViews ? oldViews : Math.max(0, Number(existing.prev_views) || 0)) : newViews;

    let spikeAlertedAt = existing?.spike_alerted_at || null;
    if (existing && platform === "tiktok" && oldViews > 0 && newViews > oldViews) {
      const delta = newViews - oldViews;
      const pct = (delta / oldViews) * 100;
      const pubMs = existing.published_at ? Date.parse(existing.published_at) : 0;
      const ageHours = pubMs ? (nowMs - pubMs) / 3600000 : 999;
      const rawAlert = spikeAlertedAt ? String(spikeAlertedAt).trim() : "";
      const lastAlertMs = rawAlert ? Date.parse(/Z|[+-]\d{2}:?\d{2}$/i.test(rawAlert) ? rawAlert : rawAlert.replace(" ", "T") + "Z") : 0;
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

    const rawFw = Math.max(0, Number(v.full_watch_rate) || 0);
    const rawAvgPct = Math.max(0, Number(v.average_view_pct) || 0);
    const incomingRet = v.retention_json && typeof v.retention_json === "object"
      ? { ...v.retention_json }
      : safeParseJson(v.retention_json, {});
    if (rawAvgPct > 0) {
      incomingRet.average_view_pct = rawAvgPct;
    } else if (rawFw > 100 && !incomingRet.average_view_pct) {
      incomingRet.average_view_pct = rawFw;
    }
    const cleanFullWatch = rawFw > 0 && rawFw <= 100 ? rawFw : 0;
    const retentionStr = mergeJsonObjects(existing?.retention_json, incomingRet);
    const trafficStr = mergeJsonObjects(existing?.traffic_sources_json, v.traffic_sources_json);
    const demoStr = mergeJsonObjects(existing?.demographics_json, v.demographics_json);
    const incomingSource = String(v.source || "api").trim();
    const mergedSource =
      existing?.source && existing.source !== incomingSource ? "hybrid" : incomingSource;
    const normTitle = String(v.title || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 48);
    const matchedJob = jobMetaByVid.get(platform + ":" + videoId) || (platform === "youtube" && normTitle ? jobMetaByTitle.get(normTitle) : null);
    const resolvedVoice = String(v.voice || existing?.voice || matchedJob?.voice || "").trim();
    const autoL1Tier = (platform === "youtube" && (Number(v.duration_sec || 0) > 180 || String(v.url || "").toLowerCase().includes("/watch?v="))) ? "l1" : "";
    const resolvedTier = String(v.tier || existing?.tier || matchedJob?.tier || autoL1Tier || "").trim().toLowerCase();

    batchStmts.push(env.DB.prepare(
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
         views = CASE WHEN excluded.views > 0 THEN excluded.views ELSE analytics_videos.views END,
         likes = CASE WHEN excluded.likes > 0 THEN excluded.likes ELSE analytics_videos.likes END,
         comments = CASE WHEN excluded.comments > 0 THEN excluded.comments ELSE analytics_videos.comments END,
         shares = CASE WHEN excluded.shares > 0 THEN excluded.shares ELSE analytics_videos.shares END,
         saves = CASE WHEN excluded.saves > 0 THEN excluded.saves ELSE analytics_videos.saves END,
         voice = CASE WHEN excluded.voice != '' THEN excluded.voice ELSE analytics_videos.voice END,
         tier = CASE WHEN excluded.tier != '' THEN excluded.tier ELSE analytics_videos.tier END,
         avg_watch_sec = CASE WHEN excluded.avg_watch_sec > 0 THEN excluded.avg_watch_sec ELSE analytics_videos.avg_watch_sec END,
         total_watch_sec = CASE WHEN excluded.total_watch_sec > 0 THEN excluded.total_watch_sec ELSE analytics_videos.total_watch_sec END,
         full_watch_rate = CASE
           WHEN excluded.full_watch_rate > 0 AND excluded.full_watch_rate <= 100 THEN excluded.full_watch_rate
           WHEN analytics_videos.full_watch_rate > 100 THEN 0
           ELSE analytics_videos.full_watch_rate
         END,
         reach = CASE WHEN excluded.reach > 0 THEN excluded.reach ELSE analytics_videos.reach END,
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
        v.published_at ? String(v.published_at).replace(/\+0000$/, "Z").replace(/([+-]\d\d)(\d\d)$/, "$1:$2") : null,
        Math.max(0, Number(v.duration_sec) || 0),
        newViews,
        Math.max(0, Number(v.likes) || 0),
        Math.max(0, Number(v.comments) || 0),
        Math.max(0, Number(v.shares) || 0),
        Math.max(0, Number(v.saves) || 0),
        resolvedVoice,
        resolvedTier,
        Math.max(0, Number(v.avg_watch_sec) || 0),
        Math.max(0, Number(v.total_watch_sec) || 0),
        cleanFullWatch,
        Math.max(0, Number(v.reach) || 0),
        retentionStr,
        trafficStr,
        demoStr,
        mergedSource,
        prevViews,
        spikeAlertedAt
      )
    );
    upsertedVideos += 1;
  }

  const daily = payload?.daily;
  if (daily && typeof daily === "object") {
    const platform = String(daily.platform || "youtube").trim().toLowerCase();
    const metricDate = String(daily.metric_date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    batchStmts.push(
      env.DB.prepare(
        `INSERT INTO analytics_daily (brand_slug, platform, metric_date, views, likes, shares, comments, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(brand_slug, platform, metric_date) DO UPDATE SET
           views = excluded.views,
           likes = excluded.likes,
           shares = excluded.shares,
           comments = excluded.comments,
           updated_at = datetime('now')`
      ).bind(
        brandSlug,
        platform,
        metricDate,
        Math.max(0, Number(daily.views) || 0),
        Math.max(0, Number(daily.likes) || 0),
        Math.max(0, Number(daily.shares) || 0),
        Math.max(0, Number(daily.comments) || 0)
      )
    );
  }

  for (let i = 0; i < batchStmts.length; i += 40) {
    await env.DB.batch(batchStmts.slice(i, i + 40));
  }

  // Run after the legacy schema upgrades and after inserting new posts.
  if (upsertedVideos) {
    await env.DB.prepare(`UPDATE analytics_videos AS a SET tier=lower(trim(c.target_tier))
      FROM analytics_slot_links c WHERE a.brand_slug=? AND a.id=c.analytics_id
      AND a.tier='' AND trim(c.target_tier)!='' AND c.source!='yt_l1_crosspost'`).bind(brandSlug).run();
  }

  const ch = payload?.channel;
  if (ch && typeof ch === "object") {
    const chSubs = Number(ch.subscribers || 0);
    const chViews = Number(ch.views ?? ch.total_views ?? 0);
    const chVideos = Number(ch.videos ?? ch.video_count ?? 0);
    const chTitle = String(ch.title || ch.channel_title || "");
    if (chSubs > 0 || chViews > 0 || chVideos > 0 || chTitle) {
      const ytStatsObj = {
        subscribers: chSubs,
        views: chViews,
        videos: chVideos,
        title: chTitle,
        updated_at: new Date().toISOString(),
      };
      await env.DB.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
      ).bind(`yt_stats_${brandSlug}`, JSON.stringify(ytStatsObj)).run();
    }
  }

  const aud = payload?.audience_profile;
  if (aud && typeof aud === "object" && Object.keys(aud).length > 0) {
    // Merge in SQLite so simultaneous platform syncs cannot lose each other's fields.
    const patch = Object.fromEntries(Object.entries(aud).filter(([, value]) => value != null));
    await env.DB.prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = json_patch(settings.value, excluded.value),
         updated_at = datetime('now')`
    ).bind(`audience_profile:${brandSlug}`, JSON.stringify({ ...patch, updated_at: new Date().toISOString() })).run();
  }

  return { ok: true, brand_slug: brandSlug, upserted_videos: upsertedVideos, spikes };
}

export async function getTopAnalyticsVideos(env, brandSlug, limit = 15, platform = "", strict = false) {
  await ensureAnalyticsSchema(env);
  try {
    if (platform) {
      const res = await env.DB.prepare(
        `SELECT platform, video_id, tier, title, url, published_at, duration_sec, views, likes, comments, shares, saves,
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
      `SELECT platform, video_id, tier, title, url, published_at, duration_sec, views, likes, comments, shares, saves,
              avg_watch_sec, total_watch_sec, full_watch_rate, reach, retention_json, traffic_sources_json, source, updated_at
       FROM analytics_videos
       WHERE brand_slug = ?
       ORDER BY views DESC, likes DESC
       LIMIT ?`
    )
      .bind(brandSlug, limit)
      .all();
    return res?.results || [];
  } catch (err) {
    if (strict) throw err;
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

function formatAudienceLines(aud, lang = "en") {
  if (!aud || typeof aud !== "object") return [];
  const lines = [];
  const g = aud.gender_pct || {};
  const fPct = Number(g.Female || g.female || 0);
  const mPct = Number(g.Male || g.male || 0);
  if (fPct > 0 || mPct > 0) {
    lines.push(t(lang, "an_aud_gender", { f: Math.round(fPct), m: Math.round(mPct) }));
  }
  const terr = Array.isArray(aud.top_territories) ? aud.top_territories : [];
  const realTerr = terr.filter((item) => String(item.code || "").toLowerCase() !== "others");
  const useTerr = realTerr.length ? realTerr : terr;
  if (useTerr.length) {
    const listStr = useTerr
      .slice(0, 3)
      .map((item) => `${item.code} ${Math.round(Number(item.pct || 0))}%`)
      .join(", ");
    lines.push(t(lang, "an_aud_countries", { list: listStr }));
  }
  const peaks = Array.isArray(aud.peak_hours) ? aud.peak_hours : [];
  if (peaks.length) {
    const hrs = peaks
      .slice(0, 3)
      .map((p) => Number(p.hour))
      .sort((a, b) => a - b);
    const val = (hrs.length >= 2 && hrs[hrs.length - 1] - hrs[0] === hrs.length - 1)
      ? `${String(hrs[0]).padStart(2, "0")}:00 – ${String(hrs[hrs.length - 1]).padStart(2, "0")}:00`
      : hrs.map((h) => `${String(h).padStart(2, "0")}:00`).join(", ");
    lines.push(t(lang, "an_aud_peak", { val }));
  }
  return lines;
}

function formatAudienceBriefLine(aud, lang = "en") {
  return formatAudienceLines(aud, lang)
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

function isShortVideo(row) {
  const tier = String(row.tier || "").trim().toLowerCase();
  if (isLongFormL1(row) || ["t0", "t1", "t1_1", "t1_2", "t2", "t2_1", "t2_2"].includes(tier)) return false;
  return ["youtube", "instagram", "tiktok"].includes(row.platform)
    && (["t3", "t4", "t5"].includes(tier) || row.duration_sec > 0 || row.avg_watch_sec > 0);
}

// A script describes editorial intent, not a verified transcript of the upload.
export async function withScriptOpenings(env, brandSlug, rows) {
  if (!rows.length) return [];
  const ids = rows.map(r => [r.platform, r.video_id]);
  const links = await env.DB.prepare(
    `WITH wanted AS (
       SELECT json_extract(value,'$[0]') AS platform, json_extract(value,'$[1]') AS external_id
       FROM json_each(?)
     ), unique_posts AS (
       SELECT s.platform, s.external_id, min(s.job_id) AS job_id FROM calendar_slots s
       JOIN wanted w USING(platform,external_id)
       WHERE s.brand_slug = ? AND s.status = 'published' AND s.external_id != ''
       GROUP BY s.platform, s.external_id HAVING count(*) = 1
     )
     SELECT p.platform, p.external_id,
       CASE WHEN json_valid(j.script_json) THEN substr(json_extract(j.script_json,'$.hook'),1,160) END AS hook
     FROM unique_posts p JOIN jobs j ON j.job_id = p.job_id AND j.brand_slug = ?`
  ).bind(JSON.stringify(ids), brandSlug, brandSlug).all().catch(() => ({ results: [] }));
  const hooks = new Map(links.results.map(r => [r.platform + ":" + r.external_id, String(r.hook || "").trim()]));
  return rows.map(r => ({ ...r, script_hook: hooks.get(r.platform + ":" + r.video_id) || null }));
}

async function getRecent14DayHooksBlock(env, brandSlug) {
  try {
    const recent = await env.DB.prepare(
      `SELECT video_id, title, platform, tier, duration_sec, avg_watch_sec, url, views, likes, saves, full_watch_rate,
              unixepoch(published_at) >= unixepoch('now', '-14 days') AS fortnight
       FROM analytics_videos
       WHERE brand_slug = ? AND unixepoch(published_at) BETWEEN unixepoch('now', '-30 days') AND unixepoch('now')
       ORDER BY views DESC, id DESC`
    ).bind(brandSlug).all();
    const month = (recent.results || []).filter(isShortVideo);
    const fortnight = month.filter(row => row.fortnight);
    const list = fortnight.length >= 4 ? fortnight : month;
    const windowLabel = fortnight.length >= 4 ? "14d" : "30d";
    if (list.length < 3) return "";

    const selected = await withScriptOpenings(env, brandSlug,
      list.length >= 6 ? [...list.slice(0, 3), ...list.slice(-3)] : list.slice(0, 3));
    const resolveHook = row => row.script_hook
      ? "Script opening: " + row.script_hook.replace(/\s+/g, " ").slice(0, 110)
      : "Title only, opening unknown: " + String(row.title || "").slice(0, 110);

    const top3 = selected.slice(0, 3);
    const out = [
      `SHORT VIDEO OPENINGS (${windowLabel}, sorted by views; compare within platform and allow for post age):`,
      "Most viewed examples. Views alone do not establish retention.",
      ...top3.map((r, i) => `${i + 1}. "${resolveHook(r)}" (${r.platform}, ${r.views} views${formatDeepMetricsTag(r)})`),
    ];
    if (list.length >= 6) {
      const worst3 = selected.slice(-3).reverse();
      out.push(
        "Less viewed examples. Do not infer the cause from views alone.",
        ...worst3.map((r, i) => `${i + 1}. "${resolveHook(r)}" (${r.platform}, ${r.views} views)`)
      );
    }
    return out.join("\n");
  } catch {
    return "";
  }
}

export async function getTopInsightsForPrompt(env, brandSlug) {
  const rows = await getTopAnalyticsVideos(env, brandSlug, 25);
  if (!rows.length) {
    return "No live analytics synced yet. Rely on the Brand Passport patterns.";
  }

  const l1Rows = rows.filter((r) => isLongFormL1(r));
  const perfRows = rows.filter(isShortVideo);
  const top6 = perfRows.slice(0, 6);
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
    ...(top6.length ? ["Short video examples by views:"] : ["No short videos in this sample."]),
    ...topLines,
  ];

  if (l1Rows.length) {
    blocks.push(
      "Long-Form YouTube (L1 — 16:9, evaluated separately from Shorts):",
      ...l1Rows.slice(0, 4).map(
        (r) =>
          `- "${String(r.title || "").slice(0, 80)}" (youtube/L1, ${Number(r.duration_sec || 0)}s) — ${r.views} views, ${r.likes} likes${formatDeepMetricsTag(r)}`
      )
    );
  }

  const aud = await getAudienceProfile(env, brandSlug);
  const audLine = formatAudienceBriefLine(aud, "en");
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
  const hooks14d = await getRecent14DayHooksBlock(env, brandSlug);
  if (hooks14d) blocks.push(hooks14d);
  blocks.push("Already Published (avoid verbatim overlap):", ...recentTitles);
  return blocks.join("\n");
}

export async function getAnalyticsBriefLine(env, brandSlug) {
  const lang = await getUiLang(env);
  try {
    const agg = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(views), 0) AS total_views, COALESCE(SUM(likes), 0) AS total_likes,
              COALESCE(SUM(saves), 0) AS total_saves
       FROM analytics_videos WHERE brand_slug = ?`
    )
      .bind(brandSlug)
      .first();
    if (!agg || !agg.cnt) {
      return t(lang, "an_brief_empty");
    }
    const top = await env.DB.prepare(
      `SELECT title, views FROM analytics_videos WHERE brand_slug = ? ORDER BY views DESC LIMIT 1`
    )
      .bind(brandSlug)
      .first();
    const topStr = top ? t(lang, "an_brief_top", { title: String(top.title).slice(0, 32), views: top.views }) : "";
    const saveStr = agg.total_saves > 0 ? `, 🔖${agg.total_saves}` : "";
    return t(lang, "an_brief_line", {
      cnt: agg.cnt,
      views: fmtN(agg.total_views, lang),
      likes: agg.total_likes,
      saves: saveStr,
      top: topStr,
    });
  } catch {
    return t(lang, "an_brief_nosync");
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
  const envTgChan = String(env.TG_CHANNEL_ID || env.TELEGRAM_CHANNEL_ID || "").trim();
  if (envTgChan) {
    return normalizeTgChannelInput(envTgChan) || {
      chat_id: envTgChan,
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
      const postSlug = postIdMatch[1].trim();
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
  const lang = await getUiLang(env);
  const active = await getActiveBrand(env);
  const arg = String(trimmed || "").replace(/^\/set_tg_channel(@\S+)?\s*/i, "").trim();
  if (!arg) {
    const cur = await getTelegramChannelConfig(env, active);
    const curLine = cur?.chat_id
      ? t(lang, "an_tg_cur_bound", { val: escapeHtml(cur.username ? `@${cur.username}` : cur.chat_id) })
      : t(lang, "an_tg_cur_none");
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: [
        t(lang, "an_tg_hdr", { brand: escapeHtml(active) }),
        curLine,
        "",
        t(lang, "an_tg_howto"),
      ].join("\n"),
      parse_mode: "HTML",
    });
    return;
  }

  if (arg.toLowerCase() === "off" || arg.toLowerCase() === "clear") {
    await env.DB.prepare(`DELETE FROM settings WHERE key IN (?, ?)`).bind(`tg_channel_${active}`, `tg_stats_${active}`).run();
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "an_tg_cleared", { brand: active }));
    return;
  }

  const parsed = normalizeTgChannelInput(arg);
  if (!parsed) {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "an_tg_bad_fmt"));
    return;
  }

  const chatRes = await tgApi(env.TELEGRAM_BOT_TOKEN, "getChat", { chat_id: parsed.chat_id });
  if (!chatRes?.ok) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: t(lang, "an_tg_cant_see", {
        ch: escapeHtml(parsed.chat_id),
        reason: escapeHtml(String(chatRes?.description || "chat not found")),
      }),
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
    text: t(lang, "an_tg_connected", {
      brand: escapeHtml(active),
      title: escapeHtml(savedCfg.title),
      label: escapeHtml(label),
      members: fmtN(sync.members || 0, lang),
      posts: Number(sync.posts_synced || 0),
    }),
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[
        { text: t(lang, "an_btn_my_an"), callback_data: "analytics_open:dashboard" },
        { text: t(lang, "an_btn_pub_modes"), callback_data: "sys_open:pub_modes" },
      ]],
    },
  });
}

async function getYoutubeChannelStats(env, brandSlug) {
  try {
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
      .bind(`yt_stats_${brandSlug}`)
      .first();
    return row?.value ? JSON.parse(row.value) : null;
  } catch {
    return null;
  }
}

function fmtN(n, lang = "en") {
  return fmtLocaleNum(lang, n);
}

function fmtShortDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const [, mm, dd] = getKyivDateParts(d).ymd.split("-");
  return `${dd}.${mm}`;
}

function trimTitle(s, maxLen = 38, lang = "en") {
  const clean = String(s || "").replace(/\s+/g, " ").trim();
  if (!clean) return t(lang, "an_untitled");
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function shortWholeWords(s, maxWords = 4, maxChars = 30, lang = "en") {
  const clean = String(s || "")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return t(lang, "an_open");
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
  const res = picked.join(" ").replace(/[,:;\-–—]+$/, "").trim();
  return res || t(lang, "an_open");
}

function fmtTitleLink(row, maxWords = 4, maxChars = 30, lang = "en") {
  const label = shortWholeWords(row?.title, maxWords, maxChars, lang);
  const url = String(row?.url || "").trim();
  if (/^https?:\/\//i.test(url)) {
    return `<a href="${escapeHtml(url)}">${escapeHtml(label)} ↗</a>`;
  }
  return `<i>${escapeHtml(label)}</i>`;
}

function summarizePlatform(list) {
  let views = 0, likes = 0, comments = 0, saves = 0, fwSum = 0, fwCnt = 0, awSum = 0, awCnt = 0;
  for (const r of list) {
    views += Number(r.views || 0);
    likes += Number(r.likes || 0);
    comments += Number(r.comments || 0);
    saves += Number(r.saves || 0);
    const fwVal = Number(r.full_watch_rate || 0);
    if (fwVal > 0 && fwVal <= 100) {
      fwSum += fwVal;
      fwCnt += 1;
    }
    if (Number(r.avg_watch_sec) > 0) {
      awSum += Number(r.avg_watch_sec);
      awCnt += 1;
    }
  }
  const count = list.length;
  const avgViews = count > 0 ? Math.round(views / count) : 0;
  const er = views > 0 ? (((likes + comments + saves) / views) * 100) : 0;
  const avgFw = fwCnt > 0 ? Math.round(fwSum / fwCnt) : 0;
  const avgWatch = awCnt > 0 ? Math.round(awSum / awCnt) : 0;
  return { count, views, avgViews, likes, comments, saves, er, avgFw, avgWatch };
}

function buildAnalyticsKeyboard(activeTab = "overview", lang = "en") {
  const tabBtn = (key, label) => ({
    text: activeTab === key ? `• ${label} •` : label,
    callback_data: `analytics_tab:${key}`,
  });
  return {
    inline_keyboard: [
      [
        tabBtn("overview", t(lang, "an_tab_overview")),
        tabBtn("youtube", "📺 YT"),
        tabBtn("tiktok", "🎵 TT"),
      ],
      [tabBtn("quality", t(lang,"an_quality"))],
      ...(["quality","tiktok"].includes(activeTab) ? [[{ text:t(lang,"tts_title"), callback_data:"tts:list0" }]] : []),
      [
        tabBtn("instagram", "📸 IG"),
        tabBtn("telegram", "💬 TG"),
        tabBtn("x", "𝕏 X"),
        tabBtn("threads", "🧵 TH"),
      ],
      [
        { text: t(lang, "an_btn_sync"), callback_data: "analytics_sync:all" },
        { text: t(lang, "an_btn_council"), callback_data: "council_hub:open" },
      ],
      [
        { text: t(lang, "an_btn_comp"), callback_data: "comp_open:dashboard" },
        { text: t(lang, "an_btn_breakouts"), callback_data: "comp_breakouts:run" },
      ],
    ],
  };
}

async function analyticsQuality(env, brand, lang) {
  const { results } = await env.DB.prepare(`SELECT a.platform,count(*) AS n,
    count(datetime(a.published_at)) AS dated,count(nullif(a.tier,'')) AS tiered,
    count(c.analytics_id) AS linked,max(datetime(a.updated_at)) AS latest,
    sum(CASE WHEN a.platform='tiktok' AND EXISTS(SELECT 1 FROM tt_screen_history h
      WHERE h.brand=a.brand_slug AND h.post=a.video_id) THEN 1 ELSE 0 END) AS screens
    FROM analytics_videos a LEFT JOIN analytics_slot_links c ON a.id=c.analytics_id
    WHERE a.brand_slug=? GROUP BY a.platform`).bind(brand).all();
  const lines = [t(lang,"an_quality"), t(lang,"an_quality_keys")];
  for (const name of ["YouTube","TikTok","Instagram","Telegram","Threads","X"]) {
    const row = results.find(r => r.platform === name.toLowerCase());
    if (!row) {
      lines.push(name + " · " + t(lang,"an_ov_no_posts"));
      continue;
    }
    lines.push(name + " · " + [row.n,row.dated,row.tiered,row.linked].join(" / ") +
      " · " + (row.latest || "—").slice(0,16));
    if (name === "TikTok") lines.push(t(lang,"an_quality_tt",{n:row.screens,total:row.n}));
  }
  if (!(await getXConfig(env,brand))) lines.push(t(lang,"an_quality_x"));
  return lines.join("\n");
}

export async function buildAnalyticsDashboard(env, brandSlug, tab = "overview") {
  const lang = await getUiLang(env);
  const profile = await getBrandProfile(env, brandSlug);
  if (tab === "quality") return analyticsQuality(env, profile.slug, lang);
  const [rows, aud, ytStats, ttAcc, tgCfg, tgStats, igCfg, igStats, xCfg, xStats, thCfg, thStats] = await Promise.all([
    env.DB.prepare(`SELECT platform,title,url,views,likes,comments,saves,full_watch_rate,
      avg_watch_sec,tier,duration_sec,published_at,
      CASE WHEN json_valid(retention_json) THEN
        json_object('average_view_pct',json_extract(retention_json,'$.average_view_pct'))
      ELSE '{}' END AS retention_json FROM analytics_videos
      WHERE brand_slug=? AND (?='overview' OR platform=?) ORDER BY views DESC,likes DESC,id DESC`)
      .bind(profile.slug,tab,tab).all().then(r => r.results),
    getAudienceProfile(env, profile.slug),
    getYoutubeChannelStats(env, profile.slug),
    getTikTokAccount(env, profile.slug),
    getTelegramChannelConfig(env, profile.slug),
    getTelegramChannelStats(env, profile.slug),
    getInstagramConfig(env, profile.slug),
    getInstagramStats(env, profile.slug),
    getXConfig(env, profile.slug),
    getXStats(env, profile.slug),
    getThreadsConfig(env, profile.slug),
    getThreadsStats(env, profile.slug),
  ]);

  const byPlat = { youtube: [], tiktok: [], instagram: [], telegram: [], x: [], threads: [] };
  for (const r of rows) {
    const p = String(r.platform || "youtube").toLowerCase();
    if (byPlat[p]) byPlat[p].push(r);

  }

  const platMeta = {
    youtube: {
      icon: "📺",
      name: "YouTube",
      subs: ytStats?.subscribers ?? null,
      handle: ytStats?.title || "",
      connected: Boolean(byPlat.youtube.length || ytStats),
    },
    tiktok: {
      icon: "🎵",
      name: "TikTok",
      subs: ttAcc?.access_token ? Number(ttAcc.follower_count || 0) : null,
      handle: ttAcc?.display_name || "",
      connected: Boolean(ttAcc?.access_token || byPlat.tiktok.length),
    },
    instagram: {
      icon: "📸",
      name: "Instagram",
      subs: igCfg?.access_token ? Number(igStats?.followers || 0) : null,
      handle: igStats?.username || igCfg?.username ? `@${igStats?.username || igCfg?.username}` : "",
      connected: Boolean(igCfg?.access_token),
    },
    telegram: {
      icon: "💬",
      name: "Telegram",
      subs: tgCfg?.chat_id ? Number(tgStats?.members || 0) : null,
      handle: tgCfg?.username ? `@${tgCfg.username}` : (tgCfg?.title || ""),
      connected: Boolean(tgCfg?.chat_id),
    },
    x: {
      icon: "𝕏",
      name: "X",
      subs: xCfg?.bearer_token ? Number(xStats?.followers || 0) : null,
      handle: xStats?.username || xCfg?.username ? `@${xStats?.username || xCfg?.username}` : "",
      connected: Boolean(xCfg?.bearer_token),
    },
    threads: {
      icon: "🧵",
      name: "Threads",
      subs: thCfg?.access_token ? Number(thStats?.followers || 0) : null,
      handle: thStats?.username || thCfg?.username ? `@${thStats?.username || thCfg?.username}` : "",
      connected: Boolean(thCfg?.access_token),
    },
  };

  if (tab !== "overview" && byPlat[tab]) {
    const pm = platMeta[tab];
    const rawList = byPlat[tab];
    const ytL1List = tab === "youtube" ? rawList.filter((r) => isLongFormL1(r)) : [];
    const list = tab === "youtube" && ytL1List.length ? rawList.filter((r) => !isLongFormL1(r)) : rawList;
    const summaryBase = list.length ? list : rawList;
    const st = summarizePlatform(summaryBase);
    const subsPart = pm.subs !== null ? `👥 <b>${fmtN(pm.subs, lang)}</b>` : t(lang, "an_not_conn");
    const handlePart = pm.handle ? ` (${escapeHtml(pm.handle)})` : "";

    const blocks = [];
    blocks.push(`${pm.icon} <b>${pm.name}${handlePart}</b>\n${t(lang, "an_subs_lbl", { val: subsPart })}`);

    if (!rawList.length) {
      blocks.push(t(lang, "an_plat_empty"));
      return blocks.join("\n\n");
    }

    const sumLines = [
      t(lang, "an_summary_hdr", { n: st.count }),
      t(lang, "an_views_line", { views: fmtN(st.views, lang), avg: fmtN(st.avgViews, lang) }),
    ];
    if (st.likes > 0 || st.comments > 0 || st.saves > 0) {
      const parts = [];
      if (st.likes > 0) parts.push(`❤️ ${fmtN(st.likes, lang)}`);
      if (st.comments > 0) parts.push(`💬 ${fmtN(st.comments, lang)}`);
      if (st.saves > 0) parts.push(`🔖 ${fmtN(st.saves, lang)}`);
      if (st.er > 0) parts.push(`ER ${st.er.toFixed(1)}%`);
      sumLines.push(`• ${parts.join(" · ")}`);
    }
    if (st.avgFw > 0 || st.avgWatch > 0) {
      const wParts = [];
      if (st.avgFw > 0) wParts.push(t(lang, "an_ret_full", { n: st.avgFw }));
      if (st.avgWatch > 0) wParts.push(t(lang, "an_ret_avg", { n: st.avgWatch }));
      sumLines.push(t(lang, "an_ret_line", { parts: wParts.join(" · ") }));
    }
    blocks.push(sumLines.join("\n"));

    if (tab === "youtube" && ytL1List.length && list.length) {
      const stL1 = summarizePlatform(ytL1List);
      const l1Lines = [
        t(lang, "an_yt_l1_hdr", { n: stL1.count }),
        t(lang, "an_views_line", { views: fmtN(stL1.views, lang), avg: fmtN(stL1.avgViews, lang) }),
      ];
      if (stL1.avgWatch > 0 || stL1.avgFw > 0) {
        const l1W = [];
        if (stL1.avgWatch > 0) l1W.push(t(lang, "an_ret_avg", { n: stL1.avgWatch }));
        if (stL1.avgFw > 0) l1W.push(t(lang, "an_ret_full", { n: stL1.avgFw }));
        l1Lines.push(t(lang, "an_ret_line", { parts: l1W.join(" · ") }));
      }
      const latestL1 = [...ytL1List].sort((a, b) => (Date.parse(b.published_at || 0) || 0) - (Date.parse(a.published_at || 0) || 0)).slice(0, 3);
      for (const lr of latestL1) {
        const lRet = safeParseJson(lr.retention_json, {});
        const pctTag = Number(lRet.average_view_pct) > 0 ? ` · ${t(lang, "an_avg_short", { n: Math.round(lRet.average_view_pct) })}` : "";
        const wTag = Number(lr.avg_watch_sec) > 0 ? ` · ⏱ ${Math.round(lr.avg_watch_sec)}s` : "";
        l1Lines.push(`• ${fmtTitleLink(lr, 5, 34, lang)} — <b>${fmtN(lr.views, lang)}</b>${wTag}${pctTag}`);
      }
      blocks.push(l1Lines.join("\n"));
    }

    const recent = [...summaryBase]
      .sort((a, b) => (Date.parse(b.published_at || 0) || 0) - (Date.parse(a.published_at || 0) || 0))
      .slice(0, 5);
    const recLines = [t(lang, "an_recent_hdr")];
    for (const r of recent) {
      const dt = fmtShortDate(r.published_at);
      const dtTag = dt ? `${dt} · ` : "";
      const extras = [];
      if (Number(r.likes) > 0) extras.push(`❤️ ${fmtN(r.likes, lang)}`);
      if (Number(r.saves) > 0) extras.push(`🔖 ${fmtN(r.saves, lang)}`);
      const rRet = safeParseJson(r.retention_json, {});
      if (Number(r.full_watch_rate) > 0 && Number(r.full_watch_rate) <= 100) {
        extras.push(t(lang, "an_fw_short", { n: Math.round(r.full_watch_rate) }));
      } else if (Number(rRet.average_view_pct) > 0) {
        extras.push(t(lang, "an_avg_short", { n: Math.round(rRet.average_view_pct) }));
      }
      const ex = extras.length ? ` · ${extras.join(" · ")}` : "";
      recLines.push(`• ${dtTag}${fmtTitleLink(r, 4, 30, lang)} — <b>${fmtN(r.views, lang)}</b>${ex}`);
    }
    blocks.push(recLines.join("\n"));

    const top3 = summaryBase.slice(0, 3);
    const topLines = [t(lang, "an_top3_hdr")];
    top3.forEach((r, i) => {
      const lk = Number(r.likes) > 0 ? ` · ❤️ ${fmtN(r.likes, lang)}` : "";
      const rRet2 = safeParseJson(r.retention_json, {});
      const fw = (Number(r.full_watch_rate) > 0 && Number(r.full_watch_rate) <= 100)
        ? ` · ${t(lang, "an_fw_short", { n: Math.round(r.full_watch_rate) })}`
        : (Number(rRet2.average_view_pct) > 0 ? ` · ${t(lang, "an_avg_short", { n: Math.round(rRet2.average_view_pct) })}` : "");
      topLines.push(`${i + 1}. ${fmtTitleLink(r, 4, 28, lang)} — <b>${fmtN(r.views, lang)}</b>${lk}${fw}`);
    });
    blocks.push(topLines.join("\n"));

    return blocks.join("\n\n");
  }

  const blocks = [];
  blocks.push(t(lang, "an_ov_hdr", { name: escapeHtml(profile.display_name) }));

  const platLines = [];
  for (const key of ["youtube", "tiktok", "instagram", "telegram", "x", "threads"]) {
    const pm = platMeta[key];
    const st = summarizePlatform(byPlat[key]);
    const subsTag = pm.subs !== null ? `👥 <b>${fmtN(pm.subs, lang)}</b>` : (pm.connected ? "👥 —" : t(lang, "an_ov_none"));
    const cntTag = st.count > 0 ? t(lang, "an_ov_posts_tag", { n: st.count }) : "";
    platLines.push(`${pm.icon} <b>${pm.name}</b> · ${subsTag}${cntTag}`);
    if (st.count > 0) {
      const metrics = [t(lang, "an_ov_views_avg", { views: fmtN(st.views, lang), avg: fmtN(st.avgViews, lang) })];
      if (st.likes > 0) metrics.push(`❤️ ${fmtN(st.likes, lang)}`);
      if (st.saves > 0) metrics.push(`🔖 ${fmtN(st.saves, lang)}`);
      if (st.avgFw > 0) metrics.push(`⏱ ${st.avgFw}%`);
      else if (st.er > 0) metrics.push(`ER ${st.er.toFixed(1)}%`);
      platLines.push(` ${metrics.join(" · ")}`);
    } else if (!pm.connected) {
      platLines.push(t(lang, "an_ov_not_conn"));
    } else {
      platLines.push(t(lang, "an_ov_no_posts"));
    }
  }
  blocks.push(platLines.join("\n"));

  const cutoff7d = Date.now() - 7 * 24 * 3600 * 1000;
  const recent7 = rows.filter((r) => {
    const ts = Date.parse(r.published_at || "");
    return !Number.isNaN(ts) && ts >= cutoff7d && ts <= Date.now();
  });
  if (recent7.length) {
    const views7 = recent7.reduce((s, r) => s + Number(r.views || 0), 0);
    const best7 = [...recent7].sort((a, b) => Number(b.views || 0) - Number(a.views || 0))[0];
    const bIcon = platMeta[best7.platform]?.icon || "▶️";
    blocks.push(
      [
        t(lang, "an_7d_line", { n: recent7.length, views: fmtN(views7, lang) }),
        t(lang, "an_7d_best", { icon: bIcon, link: fmtTitleLink(best7, 4, 28, lang), views: fmtN(best7.views, lang) }),
      ].join("\n")
    );
  }

  const audLines = formatAudienceLines(aud, lang);
  if (audLines.length) {
    const compact = audLines.map((l) => l.replace(/^•\s*/, "")).join(" · ");
    blocks.push(t(lang, "an_aud_hdr", { val: compact }));
  }

  blocks.push(t(lang, "an_ov_hint"));
  return blocks.join("\n\n");
}

export async function handleAnalyticsCommand(env, chatId, tab = "overview", editMsgId = null) {
  const lang = await getUiLang(env);
  const active = await getActiveBrand(env);
  const text = await buildAnalyticsDashboard(env, active, tab);
  const method = editMsgId ? "editMessageText" : "sendMessage";
  await tgApi(env.TELEGRAM_BOT_TOKEN, method, {
    chat_id: chatId,
    ...(editMsgId ? { message_id: editMsgId } : {}),
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: buildAnalyticsKeyboard(tab, lang),
  });
}

export async function handleSyncAnalyticsCommand(env, chatId) {
  const lang = await getUiLang(env);
  const active = await getActiveBrand(env);
  const [tgSync, igSync, xSync, thSync] = await Promise.all([
    syncTelegramAnalytics(env, active).catch(() => null),
    syncInstagramAnalytics(env, active).catch(() => null),
    syncXAnalytics(env, active).catch(() => null),
    syncThreadsAnalytics(env, active).catch(() => null),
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
    extraNotes.push(t(lang, "an_sync_tg", { m: fmtN(tgSync.members || 0, lang), p: Number(tgSync.posts_synced || 0) }));
  }
  if (igSync?.ok) {
    extraNotes.push(t(lang, "an_sync_ig", { m: fmtN(igSync.followers || 0, lang), p: Number(igSync.posts_synced || 0) }));
  } else if (igSync?.reason && igSync.reason !== "no_token") {
    extraNotes.push(`⚠️ Instagram: ${igSync.reason}`);
  }
  if (xSync?.ok) {
    extraNotes.push(t(lang, "an_sync_x", { m: fmtN(xSync.followers || 0, lang), p: Number(xSync.posts_synced || 0) }));
  } else if (xSync?.reason && xSync.reason !== "no_token") {
    extraNotes.push(`⚠️ X: ${xSync.reason}`);
  }
  if (thSync?.ok) {
    extraNotes.push(t(lang, "an_sync_th", { m: fmtN(thSync.followers || 0, lang), p: Number(thSync.posts_synced || 0) }));
  } else if (thSync?.reason && thSync.reason !== "no_token") {
    extraNotes.push(`⚠️ Threads: ${thSync.reason}`);
  }
  const extraText = extraNotes.length ? `\n${extraNotes.join("\n")}` : "";
  if (!dispatch.ok) {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "an_sync_fail", { err: dispatch.error, extra: extraText }));
    return;
  }
  await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "an_sync_ok", { brand: active, extra: extraText }));
}

export async function handleLogTikTokCommand(env, chatId, trimmed) {
  const lang = await getUiLang(env);
  const raw = trimmed.replace(/^\/log_tt(@\S+)?\s*/i, "").trim();
  const m = raw.match(/^(\d+)\s+(\d+)(?:\s+(\d+))?\s+(.+)$/);
  if (!m) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: t(lang, "an_log_tt_usage"),
      parse_mode: "HTML",
    });
    return;
  }

  const views = Number(m[1]);
  const likes = Number(m[2]);
  const saves = m[3] ? Number(m[3]) : 0;
  const title = m[4].trim();
  const active = await getActiveBrand(env);
  let h = 0;
  for (let i = 0; i < title.length; i++) h = ((h << 5) - h + title.charCodeAt(i)) | 0;
  const slugId = `tt_${title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").slice(0, 32)}_${(h >>> 0).toString(36)}`;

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
    text: t(lang, "an_log_tt_saved", {
      brand: escapeHtml(active),
      title: escapeHtml(title),
      views: fmtN(views, lang),
      likes,
      saves,
    }),
    parse_mode: "HTML",
  });
}

export async function handleAnalyticsCallback(env, ctx, chatId, cb, action, arg) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  if (action === "analytics_sync") {
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: t(lang, "an_toast_sync"),
    });
    await handleSyncAnalyticsCommand(env, chatId);
    return true;
  }
  if (action === "analytics_open") {
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: t(lang, "an_toast_an"),
    });
    await handleAnalyticsCommand(env, chatId, "overview");
    return true;
  }
  if (action === "analytics_tab") {
    const tab = ["overview", "quality", "youtube", "tiktok", "instagram", "telegram", "x", "threads"].includes(arg) ? arg : "overview";
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    await handleAnalyticsCommand(env, chatId, tab, cb?.message?.message_id || null);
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
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "an_toast_council") });
    await handleStrategyCommand(env, chatId);
    return true;
  }
  if (action === "council_agent") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "an_toast_agent") });
    await handleSingleAgentCommand(env, chatId, arg);
    return true;
  }
  if (action === "council_playbook") {
    const active = await getActiveBrand(env);
    if (arg === "refresh") {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "an_toast_pb") });
      const work = async () => {
        try {
          const res = await runWeeklyPlaybookUpdate(env, active);
          if (!res.ok) {
            await sendText(token, chatId, t(lang, "an_pb_fail", { err: res.error }));
            return;
          }
          await sendPlaybookCard(env, chatId, active, res.playbook);
        } catch (err) {
          await sendText(token, chatId, t(lang, "an_pb_err", { err: String(err).slice(0, 160) }));
        }
      };
      if (ctx?.waitUntil) ctx.waitUntil(work());
      else await work();
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    const pb = await getBrandPlaybook(env, active);
    await sendPlaybookCard(env, chatId, active, pb);
    return true;
  }
  return false;
}

export async function sendCouncilHub(env, chatId) {
  const lang = await getUiLang(env);
  const active = await getActiveBrand(env);
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: t(lang, "an_council_hub_text", { brand: escapeHtml(active) }),
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [{ text: t(lang, "an_btn_council_all"), callback_data: "council_run:all" }],
        [{ text: t(lang, "an_btn_playbook"), callback_data: "council_playbook:view" }],
        [
          { text: t(lang, "an_btn_st"), callback_data: "council_agent:strategist" },
          { text: t(lang, "an_btn_au"), callback_data: "council_agent:auditor" },
        ],
        [
          { text: t(lang, "an_btn_cr"), callback_data: "council_agent:critic" },
          { text: t(lang, "an_btn_vw"), callback_data: "council_agent:viewer" },
        ],
        [
          { text: t(lang, "an_btn_pr"), callback_data: "council_agent:producer" },
          { text: t(lang, "an_btn_brk_full"), callback_data: "comp_breakouts:run" },
        ],
        [
          { text: t(lang, "an_btn_my_an"), callback_data: "analytics_open:dashboard" },
          { text: t(lang, "an_btn_3_cons"), callback_data: "discover_signals:3" },
        ],
      ],
    },
  });
}

export async function handleSingleAgentCommand(env, chatId, agentKey) {
  const lang = await getUiLang(env);
  const active = await getActiveBrand(env);
  const labels = {
    strategist: t(lang, "an_ag_lbl_st"),
    auditor: t(lang, "an_ag_lbl_au"),
    critic: t(lang, "an_ag_lbl_cr"),
    viewer: t(lang, "an_ag_lbl_vw"),
    producer: t(lang, "an_ag_lbl_pr"),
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
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "an_ag_started", { label: labels[key], brand: active }));
  } else {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "an_ag_fail", { err: dispatch.error }));
  }
}

export async function handleStrategyCommand(env, chatId) {
  const lang = await getUiLang(env);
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
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "an_strat_started", { brand: active }));
  } else {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "an_strat_fail", { err: dispatch.error }));
  }
}

export async function sendPlaybookCard(env, chatId, brandSlug, pb) {
  const lang = await getUiLang(env);
  if (!pb) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: t(lang, "an_pb_empty"),
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [{ text: t(lang, "an_btn_pb_train"), callback_data: "council_playbook:refresh" }],
          [{ text: t(lang, "an_btn_pb_back"), callback_data: "council_hub:open" }],
        ],
      },
    });
    return;
  }
  const dt = String(pb.updated_at || "").slice(0, 10);
  const lines = [t(lang, "an_pb_hdr", { brand: escapeHtml(brandSlug), dt })];
  if (pb.summary_ru) lines.push("", `💡 ${escapeHtml(pb.summary_ru)}`);
  if (pb.winning_hooks?.length) {
    lines.push("", t(lang, "an_pb_hooks"), ...pb.winning_hooks.map((x) => `• ${escapeHtml(x)}`));
  }
  if (pb.winning_topics?.length) {
    lines.push("", t(lang, "an_pb_topics"), ...pb.winning_topics.map((x) => `• ${escapeHtml(x)}`));
  }
  if (pb.avoid_patterns?.length) {
    lines.push("", t(lang, "an_pb_avoid"), ...pb.avoid_patterns.map((x) => `• ${escapeHtml(x)}`));
  }
  if (pb.cross_platform_bridges?.length) {
    lines.push("", t(lang, "an_pb_bridges"), ...pb.cross_platform_bridges.map((x) => `• ${escapeHtml(x)}`));
  }
  lines.push("", t(lang, "an_pb_footer"));
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [{ text: t(lang, "an_btn_pb_refresh"), callback_data: "council_playbook:refresh" }],
        [{ text: t(lang, "an_btn_pb_back"), callback_data: "council_hub:open" }],
      ],
    },
  });
}
