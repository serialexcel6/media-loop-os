import { t } from "../i18n.js";
import { PLATFORMS, FORMAT_LABELS, getKyivParts } from "./base.js";
import { ensureCalendarTables } from "./tables.js";
import { getCalendarTemplate, saveCalendarTemplate, syncCalendarWindow } from "./planning.js";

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
