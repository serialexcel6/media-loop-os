import { t } from "./i18n.js";

const names = ["Instagram", "Telegram", "YouTube", "TikTok", "Threads"];
const states = ["access", "failed", "partial", "empty", "ok", "off"];

// Retain only a category. Provider exceptions can include tokens or request URLs.
export async function trackSync(env, brand, platform, collect) {
  const started = new Date().toISOString();
  let result;
  try {
    result = await collect(env, brand);
  } catch {
    result = { ok: false };
  }
  let state = "ok";
  if (["no_channel", "no_token"].includes(result?.reason)) state = "off";
  else if (/code=190\b|HTTP 401\b|posts_unavailable_401|^access$/.test(result?.reason || "")) state = "access";
  else if (!result?.ok) state = "failed";
  else if (!result.posts_synced) state = "empty";
  else if (result.partial) state = "partial";

  const value = JSON.stringify({ started, state });
  // An older overlapping run must not overwrite a newer observation.
  await env.DB.prepare(`INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at
    WHERE CASE WHEN json_valid(settings.value)
      THEN json_extract(settings.value,'$.started') <= ? ELSE 0 END`)
    .bind("sync_health_" + platform + "_" + brand, value, started).run();
  return { ...result, state };
}

export async function syncHealth(env, brand, lang, now = Date.now()) {
  const { results } = await env.DB.prepare(`
    WITH sources(platform) AS (VALUES('instagram'),('telegram'),('youtube'),('tiktok'),('threads')),
    imports AS (
      SELECT platform,max(datetime(updated_at)) AS latest FROM analytics_videos
      WHERE brand_slug=? AND (
        (platform='instagram' AND source='ig_graph') OR
        (platform='threads' AND source='threads_api') OR
        (platform='telegram' AND source='tg_public') OR
        (platform IN ('youtube','tiktok') AND source IN ('api','api+deep')))
      GROUP BY platform
    ), published AS (
      SELECT platform,count(*) AS total,count(l.analytics_id) AS linked FROM calendar_slots c
      LEFT JOIN analytics_slot_links l ON l.slot_id=c.slot_id
      WHERE c.brand_slug=? AND c.status='published' AND c.platform IN ('instagram','telegram','threads')
        AND c.format NOT IN ('story','stories')
        AND datetime(c.scheduled_utc) BETWEEN datetime('now','-8 days') AND datetime('now','-1 day')
      GROUP BY platform
    )
    SELECT s.platform,coalesce(datetime(k.value),i.latest) AS latest,p.total,p.linked,h.value AS observation
    FROM sources s LEFT JOIN imports i USING(platform) LEFT JOIN published p USING(platform)
    LEFT JOIN settings k ON k.key='import_clock_'||s.platform||'_'||?
    LEFT JOIN settings h ON h.key='sync_health_'||s.platform||'_'||?
  `).bind(brand, brand, brand, brand).all();

  // Allow the 04:30 UTC collection 30 minutes to finish.
  const day = 86400000;
  const cutoff = Math.floor((now - 5 * 3600000) / day) * day + 4.5 * 3600000;
  return names.map(name => {
    const platform = name.toLowerCase();
    const row = results.find(item => item.platform === platform);
    if (!row) return null;
    let observation;
    try { observation = JSON.parse(row.observation); } catch {}
    const latest = Date.parse(row.latest?.replace(" ", "T") + "Z");
    let state = Number.isFinite(latest) ? (latest < cutoff ? "stale" : "ok") : "empty";
    if (states.includes(observation?.state) && observation.state !== "ok" &&
        Date.parse(observation.started) >= cutoff) state = observation.state;
    if (!row.total && !row.latest && (state === "off" || !observation)) return null;
    if (state === "ok" && row.total > row.linked) state = "gap";
    const stamp = Number.isFinite(latest) ? new Intl.DateTimeFormat("uk-UA", {
      day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Kyiv"
    }).format(latest) : "—";
    const ratio = row.total ? " · " + row.linked + "/" + row.total : "";
    const warning = state === "ok" ? "" : " · " + t(lang, "sync_" + state);
    return { platform, state, line: name + " · " + stamp + ratio + warning };
  }).filter(Boolean);
}

export async function syncLines(env, brand, lang) {
  try {
    const rows = await syncHealth(env, brand, lang);
    if (!rows.length) return [];
    return ["", t(lang, "sync_heading"), ...rows.map(row =>
      (row.state === "ok" ? "✅ " : "⚠️ ") + row.line)];
  } catch {
    return [t(lang, "cal_links_unavailable")];
  }
}

export async function markDaily(env, key, today) {
  try {
    const write = await env.DB.prepare(
      `INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
       WHERE settings.value IS NOT excluded.value`
    ).bind(key, today).run();
    return write.meta?.changes === 1;
  } catch {
    return false;
  }
}

export async function syncAlerts(env, brand, lang, markOnce) {
  const alerts = [];
  const rows = await syncHealth(env, brand, lang).catch(() => null);
  if (!rows) return await markOnce("sync_db_" + brand) ? [t(lang, "cal_links_unavailable")] : [];
  for (const row of rows) {
    if (row.platform === "threads") continue;
    if (row.state !== "ok" && await markOnce("sync_alert_" + row.platform + "_" + brand))
      alerts.push(row.line);
  }
  return alerts;
}

export function syncNote(result, lang, platform, format) {
  const name = platform === "tg" ? "Telegram" : "Instagram";
  if (!result) return "⚠️ " + name + " · " + t(lang, "sync_failed");
  if (result.state === "off") return "";
  if (result.state !== "ok") return "⚠️ " + name + " · " + t(lang, "sync_" + result.state);
  const members = platform === "tg" ? result.members : result.followers;
  return t(lang, "an_sync_" + platform, { m: format(members || 0, lang), p: result.posts_synced });
}

export function dispatchStatus(result) {
  if (!result?.ok) throw new Error("GitHub dispatch failed (" + (Number(result?.status) || "configuration") + ")");
}

// Source can become "hybrid" after CSV/manual enrichment. Only an actual API
// batch advances this clock. Append its markers after every data statement.
export function appendImportClocks(env, statements, brand, videos) {
  const sources = {
    threads: ["threads_api"], instagram: ["ig_graph"], telegram: ["tg_public"],
    youtube: ["api", "api+deep"], tiktok: ["api", "api+deep"]
  };
  for (const [platform, accepted] of Object.entries(sources)) {
    if (videos.some(row => row?.platform === platform && String(row.video_id || "").trim() &&
        accepted.includes(row.source))) {
      statements.push(env.DB.prepare(
        `INSERT INTO settings(key,value,updated_at) VALUES(?,datetime('now'),datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`
      ).bind("import_clock_" + platform + "_" + brand));
    }
  }
}
