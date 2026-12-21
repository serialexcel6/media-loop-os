import { escapeHtml, makeJobId, sendText, tgApi } from "./telegram.js";
import { getActiveBrand, getBrandProfile } from "./brands.js";
import { getRecentTopicTitles } from "./signals.js";

const KYIV_TZ = "Europe/Kyiv";

const GEMINI_ATTEMPTS = [
  { model: "gemini-flash-latest", timeoutMs: 9500 },
  { model: "gemini-3.5-flash-lite", timeoutMs: 8500 },
  { model: "gemini-3.8-flash", timeoutMs: 6000 },
];

export const PLATFORMS = {
  youtube: { icon: "📺", name: "YouTube", short: "YT", formats: ["shorts", "long"] },
  tiktok: { icon: "🎵", name: "TikTok", short: "TT", formats: ["video", "carousel", "stories"] },
  instagram: { icon: "📸", name: "Instagram", short: "IG", formats: ["reels", "carousel", "post", "stories"] },
  x: { icon: "𝕏", name: "X", short: "X", formats: ["text", "video", "carousel"] },
  telegram: { icon: "💬", name: "Telegram", short: "TG", formats: ["post", "video", "carousel"] },
};

export const FORMAT_LABELS = {
  shorts: "Shorts",
  long: "Длинное видео",
  video: "Видео",
  reels: "Reels",
  carousel: "Карусель",
  stories: "Сторис",
  post: "Пост",
  text: "Текст",
};

const DOW_LABELS = ["", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

const TEMPLATE_VERSION = 2;

const DEFAULT_TEMPLATE = [
  // Monday
  { id: "mon_tt", dow: 1, time: "18:30", platform: "tiktok", format: "video", enabled: true },
  { id: "mon_yt", dow: 1, time: "19:30", platform: "youtube", format: "shorts", enabled: true },
  { id: "mon_ig", dow: 1, time: "19:45", platform: "instagram", format: "reels", enabled: true },
  { id: "mon_x", dow: 1, time: "21:00", platform: "x", format: "text", enabled: true },
  // Tuesday
  { id: "tue_tt_car", dow: 2, time: "11:00", platform: "tiktok", format: "carousel", enabled: true },
  { id: "tue_tg", dow: 2, time: "13:30", platform: "telegram", format: "post", enabled: true },
  { id: "tue_yt", dow: 2, time: "19:30", platform: "youtube", format: "shorts", enabled: true },
  { id: "tue_ig", dow: 2, time: "19:45", platform: "instagram", format: "reels", enabled: true },
  { id: "tue_ig_st", dow: 2, time: "20:15", platform: "instagram", format: "stories", enabled: true },
  // Wednesday
  { id: "wed_ig_car", dow: 3, time: "13:30", platform: "instagram", format: "carousel", enabled: true },
  { id: "wed_tt", dow: 3, time: "18:30", platform: "tiktok", format: "video", enabled: true },
  { id: "wed_yt", dow: 3, time: "19:30", platform: "youtube", format: "shorts", enabled: true },
  { id: "wed_ig", dow: 3, time: "19:45", platform: "instagram", format: "reels", enabled: true },
  { id: "wed_x", dow: 3, time: "21:00", platform: "x", format: "text", enabled: true },
  // Thursday
  { id: "thu_tt", dow: 4, time: "18:30", platform: "tiktok", format: "video", enabled: true },
  { id: "thu_tg", dow: 4, time: "19:00", platform: "telegram", format: "post", enabled: true },
  { id: "thu_yt", dow: 4, time: "19:30", platform: "youtube", format: "shorts", enabled: true },
  { id: "thu_ig", dow: 4, time: "19:45", platform: "instagram", format: "reels", enabled: true },
  { id: "thu_ig_st", dow: 4, time: "20:15", platform: "instagram", format: "stories", enabled: true },
  // Friday
  { id: "fri_tt_car", dow: 5, time: "11:00", platform: "tiktok", format: "carousel", enabled: true },
  { id: "fri_yt", dow: 5, time: "19:30", platform: "youtube", format: "shorts", enabled: true },
  { id: "fri_ig", dow: 5, time: "19:45", platform: "instagram", format: "reels", enabled: true },
  { id: "fri_x", dow: 5, time: "21:00", platform: "x", format: "text", enabled: true },
  // Saturday
  { id: "sat_ig_car", dow: 6, time: "13:30", platform: "instagram", format: "carousel", enabled: true },
  { id: "sat_tt", dow: 6, time: "18:30", platform: "tiktok", format: "video", enabled: true },
  { id: "sat_yt", dow: 6, time: "19:30", platform: "youtube", format: "shorts", enabled: true },
  { id: "sat_ig", dow: 6, time: "19:45", platform: "instagram", format: "reels", enabled: true },
  // Sunday
  { id: "sun_yt_long", dow: 7, time: "17:00", platform: "youtube", format: "long", enabled: false },
  { id: "sun_tt", dow: 7, time: "18:30", platform: "tiktok", format: "video", enabled: true },
  { id: "sun_tg", dow: 7, time: "18:45", platform: "telegram", format: "post", enabled: true },
  { id: "sun_yt", dow: 7, time: "19:30", platform: "youtube", format: "shorts", enabled: true },
  { id: "sun_ig", dow: 7, time: "19:45", platform: "instagram", format: "reels", enabled: true },
  { id: "sun_ig_st", dow: 7, time: "20:15", platform: "instagram", format: "stories", enabled: true },
  { id: "sun_x", dow: 7, time: "21:00", platform: "x", format: "text", enabled: true },
];

function isVideoFormat(platform, format) {
  return (
    (platform === "youtube" && format === "shorts") ||
    (platform === "tiktok" && format === "video") ||
    (platform === "instagram" && format === "reels") ||
    (platform === "x" && format === "video") ||
    (platform === "telegram" && format === "video")
  );
}

function needsManualVisual(platform, format) {
  return format === "carousel" || (platform === "youtube" && format === "long");
}

function statusIcon(status) {
  if (status === "published") return "✅";
  if (status === "ready") return "🟢";
  if (status === "draft") return "🟡";
  if (status === "skipped") return "⚪";
  return "🔴";
}

function formatSlotTag(platform, format) {
  const p = PLATFORMS[platform] || { icon: "📌", name: platform, short: platform.toUpperCase() };
  const f = FORMAT_LABELS[format] || format;
  return `${p.icon} ${p.short} ${f}`;
}

function trimShort(str, maxLen = 40) {
  const s = String(str || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 1).trimEnd() + "…";
}

function getKyivParts(dateObj) {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: KYIV_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  });
  const map = {};
  for (const p of fmt.formatToParts(dateObj)) {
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

function kyivOffsetMinutes(approxUtcDate) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: KYIV_TZ,
    timeZoneName: "shortOffset",
  }).formatToParts(approxUtcDate);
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
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`
  ).run();
}

export async function getCalendarTemplate(env, brandSlug) {
  const key = `calendar_template_${brandSlug}`;
  try {
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(key).first();
    if (row?.value) {
      const parsed = JSON.parse(row.value);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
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

export async function syncCalendarWindow(env, brandSlug) {
  await ensureCalendarTables(env);
  const now = new Date();
  const expireCutoff = new Date(now.getTime() - 15 * 60_000).toISOString();

  // 1. Silently retire expired empty slots so the calendar never becomes a wall of overdue red debt
  await env.DB.prepare(
    `UPDATE calendar_slots SET status = 'skipped', updated_at = datetime('now')
     WHERE brand_slug = ? AND status = 'empty' AND scheduled_utc < ?`
  ).bind(brandSlug, expireCutoff).run();

  // 2. Soft-migrate any legacy jobs.status='scheduled' rows that are not yet tracked in calendar_slots
  const legacy = await env.DB.prepare(
    `SELECT * FROM jobs WHERE status = 'scheduled' AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '') LIMIT 15`
  ).bind(brandSlug).all();
  for (const j of legacy?.results || []) {
    let meta = {};
    let script = {};
    try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
    try { script = JSON.parse(j.script_json || "{}"); } catch {}
    if (!meta.scheduled_utc) continue;
    const exists = await env.DB.prepare(
      `SELECT slot_id FROM calendar_slots WHERE brand_slug = ? AND job_id = ? LIMIT 1`
    ).bind(brandSlug, j.job_id).first();
    if (exists) continue;
    const title = String(script.title || j.topic || j.job_id).trim();
    const ytTitleRaw = String(script.youtube_title || title).trim();
    const ytTitle = /#shorts\b/i.test(ytTitleRaw) ? ytTitleRaw : `${ytTitleRaw} #shorts`;
    const ytDesc = String(script.youtube_description || script.tiktok_seo_caption || "").trim();
    const driveUrl = String(meta.drive_url || meta.tiktok_drive_url || "").trim();
    const slotId = `cal_${makeJobId().slice(-10)}m`;
    await env.DB.prepare(
      `INSERT OR IGNORE INTO calendar_slots
        (slot_id, brand_slug, scheduled_utc, platform, format, status, job_id, title, body_text, extra_text, drive_url, reminder_sent, source, template_key)
       VALUES (?, ?, ?, 'youtube', 'shorts', 'ready', ?, ?, ?, ?, ?, ?, 'migrated', ?)`
    ).bind(
      slotId,
      brandSlug,
      meta.scheduled_utc,
      j.job_id,
      title,
      ytTitle,
      ytDesc,
      driveUrl,
      meta.manual_reminder_sent ? 1 : 0,
      `migrated|${j.job_id}`
    ).run();
    if (!meta.manual_reminder_sent) {
      meta.manual_reminder_sent = true;
      await env.DB.prepare(
        `UPDATE jobs SET video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
      ).bind(JSON.stringify(meta), j.job_id).run();
    }
  }

  // 2b. One-time seamless upgrade of v5.3.0 empty template slots to v5.3.1 7/7 daily grid
  const verKey = `calendar_tpl_ver_${brandSlug}`;
  const verRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(verKey).first().catch(() => null);
  if (Number(verRow?.value || 0) < TEMPLATE_VERSION) {
    await env.DB.prepare(
      `DELETE FROM calendar_slots WHERE brand_slug = ? AND status = 'empty' AND source = 'template'`
    ).bind(brandSlug).run();
    await saveCalendarTemplate(env, brandSlug, DEFAULT_TEMPLATE.map((x) => ({ ...x })));
    await env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).bind(verKey, String(TEMPLATE_VERSION)).run();
  }

  // 3. Materialize next 7 days from weekly template (no duplicate empty slot if same day+platform+format already exists)
  const tpl = await getCalendarTemplate(env, brandSlug);
  const todayKyiv = getKyivParts(now).ymd;
  for (let offset = 0; offset < 7; offset++) {
    const ymd = addDaysYmd(todayKyiv, offset);
    const dayStartUtc = kyivYmdTimeToUtcIso(ymd, "00:00");
    const dayEndUtc = kyivYmdTimeToUtcIso(ymd, "23:59");
    const probeUtc = kyivYmdTimeToUtcIso(ymd, "12:00");
    const dow = getKyivParts(new Date(probeUtc)).dow;

    const dayRows = await env.DB.prepare(
      `SELECT slot_id, platform, format, status, source, template_key FROM calendar_slots
       WHERE brand_slug = ? AND status != 'skipped' AND scheduled_utc >= ? AND scheduled_utc <= ?`
    ).bind(brandSlug, dayStartUtc, dayEndUtc).all();
    const daySlots = dayRows?.results || [];

    // Clean up any redundant empty template slot when a filled/ready/published slot already covers that day+platform+format
    for (const ds of daySlots) {
      if (ds.status === "empty" && ds.source === "template") {
        const hasFilled = daySlots.some(
          (o) => o.slot_id !== ds.slot_id && o.platform === ds.platform && o.format === ds.format && o.status !== "empty"
        );
        if (hasFilled) {
          await env.DB.prepare(`DELETE FROM calendar_slots WHERE slot_id = ?`).bind(ds.slot_id).run();
        }
      }
    }

    for (const item of tpl) {
      if (!item.enabled || item.dow !== dow) continue;
      const schedUtc = kyivYmdTimeToUtcIso(ymd, item.time);
      if (schedUtc < expireCutoff) continue;
      const tKey = `${ymd}|${item.platform}|${item.format}|${item.time}`;
      const alreadyCovered = daySlots.some(
        (o) =>
          o.template_key === tKey ||
          (o.platform === item.platform && o.format === item.format) ||
          (item.platform === "tiktok" && o.platform === "tiktok" && (o.format === "video" || o.format === "carousel"))
      );
      if (alreadyCovered) continue;
      const slotId = `cal_${ymd.replace(/-/g, "").slice(2)}${item.id.slice(0, 6)}${Math.random().toString(36).slice(2, 5)}`;
      await env.DB.prepare(
        `INSERT OR IGNORE INTO calendar_slots
          (slot_id, brand_slug, scheduled_utc, platform, format, status, source, template_key)
         VALUES (?, ?, ?, ?, ?, 'empty', 'template', ?)`
      ).bind(slotId, brandSlug, schedUtc, item.platform, item.format, tKey).run();
      daySlots.push({ slot_id: slotId, platform: item.platform, format: item.format, status: "empty", source: "template", template_key: tKey });
    }
  }
}

function medianOf(nums) {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

export async function computeOptimalPublishTimes(env, brandSlug) {
  const rows = await env.DB.prepare(
    `SELECT platform, published_at, views FROM analytics_videos
     WHERE brand_slug = ? AND published_at IS NOT NULL AND published_at != '' AND views >= 30`
  ).bind(brandSlug).all().catch(() => ({ results: [] }));

  const buckets = { youtube: {}, tiktok: {} };
  for (const r of rows?.results || []) {
    const plat = String(r.platform || "").toLowerCase();
    if (!buckets[plat]) continue;
    const dt = new Date(r.published_at);
    if (Number.isNaN(dt.getTime())) continue;
    const hh = Number(getKyivParts(dt).hhmm.slice(0, 2));
    if (!buckets[plat][hh]) buckets[plat][hh] = [];
    buckets[plat][hh].push(Number(r.views || 0));
  }

  function rankPlatform(platMap, fallbackHour) {
    const stats = Object.entries(platMap)
      .map(([hStr, arr]) => {
        const hour = Number(hStr);
        const med = medianOf(arr);
        const maxV = Math.max(...arr);
        const score = med * 0.7 + Math.min(maxV, med * 4) * 0.3;
        return { hour, n: arr.length, median: med, max: maxV, score };
      })
      .sort((a, b) => b.score - a.score);

    const reliable = stats.filter((x) => x.n >= 3);
    const best = reliable[0] || stats[0] || null;
    const bestHour = best ? best.hour : fallbackHour;
    const altMorning = reliable.find((x) => x.hour >= 9 && x.hour <= 14 && x.hour !== bestHour) || null;
    return {
      bestHour,
      bestTime: `${String(bestHour).padStart(2, "0")}:30`,
      altMorningTime: altMorning ? `${String(altMorning.hour).padStart(2, "0")}:00` : "11:00",
      topBuckets: (reliable.length ? reliable : stats).slice(0, 3),
      sampleSize: Object.values(platMap).reduce((acc, a) => acc + a.length, 0),
    };
  }

  const yt = rankPlatform(buckets.youtube, 19);
  const tt = rankPlatform(buckets.tiktok, 18);
  // Keep Instagram Reels aligned with the proven evening prime-time (15 min after YT Shorts)
  const igReelsTime = `${String(yt.bestHour).padStart(2, "0")}:45`;
  return {
    youtube: yt,
    tiktok: tt,
    recommended: {
      "youtube/shorts": yt.bestTime,
      "tiktok/video": tt.bestTime,
      "tiktok/carousel": tt.altMorningTime,
      "instagram/reels": igReelsTime,
      "instagram/carousel": "13:30",
      "instagram/stories": `${String(Math.min(22, yt.bestHour + 1)).padStart(2, "0")}:15`,
      "x/text": "21:00",
      "telegram/post": "19:00",
    },
  };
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
    const order = ["youtube", "tiktok", "instagram", "x", "telegram"];
    const parts = order.map((p) => {
      const st = map[p];
      const ico = st === "published" ? "✅" : st === "ready" ? "🟢" : st === "draft" ? "🟡" : "⬜";
      return `${PLATFORMS[p].short} ${ico}`;
    });
    return `🌐 <b>Выходы:</b> ${parts.join(" · ")}`;
  } catch {
    return "";
  }
}

export async function getCalendarDigestSummary(env, brandSlug) {
  await syncCalendarWindow(env, brandSlug);
  const now = new Date();
  const todayYmd = getKyivParts(now).ymd;
  const in48h = new Date(now.getTime() + 48 * 3600_000).toISOString();
  const startTodayUtc = kyivYmdTimeToUtcIso(todayYmd, "00:00");

  const rows = await env.DB.prepare(
    `SELECT * FROM calendar_slots
     WHERE brand_slug = ? AND status != 'skipped' AND scheduled_utc >= ? AND scheduled_utc <= ?
     ORDER BY scheduled_utc ASC LIMIT 20`
  ).bind(brandSlug, startTodayUtc, in48h).all();
  const list = rows?.results || [];
  const todaySlots = list.filter((s) => getKyivParts(new Date(s.scheduled_utc)).ymd === todayYmd);
  const gaps48h = list.filter((s) => s.status === "empty" || s.status === "draft");
  return { todaySlots, gaps48h, all48h: list };
}

async function callGeminiJson(env, prompt, maxTokens = 1400) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) return { ok: false, error: "GEMINI_API_KEY not configured" };
  let lastErr = "no response";
  for (const att of GEMINI_ATTEMPTS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), att.timeoutMs);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${att.model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.75,
            maxOutputTokens: maxTokens,
            responseMimeType: "application/json",
          },
        }),
      });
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
  const profile = await getBrandProfile(env, brandSlug);
  const recentTopics = await getRecentAllTopics(env, brandSlug);
  const topVids = await env.DB.prepare(
    `SELECT title, views FROM analytics_videos WHERE brand_slug = ? ORDER BY views DESC LIMIT 5`
  ).bind(brandSlug).all().catch(() => ({ results: [] }));

  const lang = profile?.language || "uk";
  const brandName = profile?.display_name || brandSlug;
  const nicheHint = String(profile?.config?.niche || profile?.config?.description || profile?.design_md || "").slice(0, 800);
  const winnersStr = (topVids?.results || []).map((v) => `- ${v.title} (${v.views} views)`).join("\n") || "(no analytics yet)";
  const avoidStr = recentTopics.map((t) => `- ${t}`).join("\n") || "(none)";

  const prompt = `You are a senior viral content strategist for brand "${brandName}" (content language: ${lang}).
Brand positioning & style:
${nicheHint || "Intellectual psychology, human behavior, communication, boundaries."}

Top performing past videos:
${winnersStr}

Recently covered topics (DO NOT repeat these):
${avoidStr}

Task: Identify 2 fresh, high-retention trending angles/topics right now that fit this exact brand and audience.
Return ONLY valid JSON:
{
  "trend_summary_ru": "1-2 concise Russian sentences summarizing what trend/pattern is hot right now for this niche",
  "ideas": [
    {
      "title": "Compelling topic title in ${lang} (6-11 words)",
      "hook": "Opening 3-second hook in ${lang}",
      "why_hot_ru": "1 short Russian sentence why this angle will perform well"
    },
    {
      "title": "Second distinct topic title in ${lang}",
      "hook": "Opening 3-second hook in ${lang}",
      "why_hot_ru": "1 short Russian sentence why this angle will perform well"
    }
  ]
}`;

  const res = await callGeminiJson(env, prompt, 900);
  if (!res.ok || !Array.isArray(res.data?.ideas)) {
    return { ok: false, trend_summary_ru: "", ideas: [] };
  }
  const saved = [];
  for (const idea of res.data.ideas.slice(0, 2)) {
    const title = String(idea?.title || "").trim();
    if (!title) continue;
    const jobId = `idea_${makeJobId().slice(-10)}${Math.random().toString(36).slice(2, 4)}`;
    const scriptObj = {
      title,
      hook: String(idea?.hook || "").trim(),
      why_hot_ru: String(idea?.why_hot_ru || "").trim(),
      source: "morning_trend_scout",
    };
    await env.DB.prepare(
      `INSERT INTO jobs (job_id, brand_slug, topic, voice, status, script_json, video_meta_json, updated_at)
       VALUES (?, ?, ?, ?, 'idea', ?, '{}', datetime('now'))`
    ).bind(jobId, brandSlug, title, profile?.default_voice || "Algenib", JSON.stringify(scriptObj)).run();
    saved.push({ job_id: jobId, title, why_hot_ru: scriptObj.why_hot_ru });
  }
  return {
    ok: true,
    trend_summary_ru: String(res.data.trend_summary_ru || "").trim(),
    ideas: saved,
  };
}

async function generateSlotContent(env, brandSlug, slot, sourceJob = null) {
  const profile = await getBrandProfile(env, brandSlug);
  const lang = profile?.language || "uk";
  const brandName = profile?.display_name || brandSlug;
  const nicheHint = String(profile?.config?.niche || profile?.config?.description || profile?.design_md || "").slice(0, 700);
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
    sourceBlock = `Pick a fresh, high-engagement topic NOT in this recent list:\n${recentTopics.map((t) => `- ${t}`).join("\n") || "(none)"}`;
  }

  const formatSpecs = {
    "x/text": `Write a sharp, reply-provoking X (Twitter) post or compact 3-tweet mini-thread in ${lang}. No hashtag spam, no "link in bio". Strong first line. Put optional follow-up question/CTA in extra_text (for first reply).`,
    "telegram/post": `Write a high-signal Telegram channel post in ${lang}. Strong first sentence (works as push notification preview), 3-4 crisp short paragraphs with clear takeaways, closing question for comments. No fluff.`,
    "instagram/post": `Write an Instagram feed post in ${lang}: visual headline idea in extra_text, SEO-friendly opening 5 words in body_text, value breakdown, 3-5 niche hashtags at end.`,
    "instagram/stories": `Write a 3-frame Instagram Stories sequence in ${lang}: Frame 1 (hook/question), Frame 2 (core insight), Frame 3 (interactive poll/reaction CTA). Format clearly as "1️⃣ ... 2️⃣ ... 3️⃣ ...".`,
    "tiktok/stories": `Write a 2-3 frame TikTok Stories sequence in ${lang}: casual, curiosity-driven hook + quick takeaway + poll/question.`,
    "tiktok/carousel": `Write a 7-slide TikTok Photo Carousel in ${lang}: Slide 1 (bold hook), Slide 2 (backup hook), Slides 3-6 (1 crisp point per slide), Slide 7 (save/comment CTA). Put the short TikTok SEO caption + 4 hashtags in extra_text.`,
    "instagram/carousel": `Write an 8-slide Instagram Carousel in ${lang}: Slide 1 (hook), Slide 2 (strong backup hook for Instagram re-serve), Slides 3-7 (1 insight per slide), Slide 8 (save/DM-share CTA). Put Instagram SEO caption in extra_text.`,
    "x/carousel": `Write a 4-slide visual carousel for X in ${lang} (1 sharp insight per slide) + a punchy main tweet (<260 chars) in extra_text.`,
    "youtube/long": `Create a YouTube Long-Form (8-12 min) episode plan in ${lang}: 3 title/thumbnail concepts in extra_text, and a crisp 5-chapter outline + opening hook in body_text.`,
    "youtube/shorts": `Write a YouTube Shorts title with #shorts (<=75 chars) in body_text and a crisp 2-3 sentence searchable YouTube description in extra_text (in ${lang}).`,
    "tiktok/video": `Write a TikTok SEO caption (first 5 words searchable, conversational hook) + 4-5 relevant hashtags in body_text (in ${lang}).`,
    "instagram/reels": `Write an Instagram Reels caption in ${lang} optimized for DM shares & saves (magazine-style opening line + short takeaway + 3-4 hashtags) in body_text.`,
    "x/video": `Write a sharp native X video caption (<240 chars, reply-provoking, no hashtag dump) in body_text (in ${lang}).`,
    "telegram/video": `Write a concise, high-signal Telegram caption to accompany this video (strong 1st line + 2-3 lines of context + closing question) in body_text (in ${lang}).`,
  };

  const spec = formatSpecs[`${slot.platform}/${slot.format}`] || `Write a native ${slot.platform} ${slot.format} post in ${lang}.`;

  const prompt = `You are the lead content strategist for brand "${brandName}" (language: ${lang}).
Brand style & niche:
${nicheHint || "Intellectual psychology, human behavior, boundaries, relationships."}

${sourceBlock}

Format requirements:
${spec}

Return ONLY valid JSON:
{
  "title": "Short internal slot title in ${lang} (5-9 words)",
  "body_text": "Primary ready-to-copy text / slides / outline in ${lang}",
  "extra_text": "Secondary text (caption, description, or first-reply CTA) in ${lang}, or empty string"
}`;

  const res = await callGeminiJson(env, prompt, 1400);
  if (!res.ok) return { ok: false, error: res.error };
  return {
    ok: true,
    title: String(res.data?.title || "").trim(),
    body_text: String(res.data?.body_text || "").trim(),
    extra_text: String(res.data?.extra_text || "").trim(),
  };
}

export async function sendCalendarView(env, chatId, tab = "today", editMsgId = null) {
  const brandSlug = await getActiveBrand(env);
  await syncCalendarWindow(env, brandSlug);

  const now = new Date();
  const todayYmd = getKyivParts(now).ymd;
  const startTodayUtc = kyivYmdTimeToUtcIso(todayYmd, "00:00");
  const endWeekUtc = kyivYmdTimeToUtcIso(addDaysYmd(todayYmd, 7), "23:59");

  let text = "";
  const kb = [];

  if (tab === "grid") {
    const tpl = await getCalendarTemplate(env, brandSlug);
    const lines = [
      `⚙️ <b>Недельная сетка календаря</b> (<code>${escapeHtml(brandSlug)}</code>)`,
      `<i>Нажми на любой слот, чтобы включить или выключить его в авто-расписании:</i>`,
      "",
    ];
    for (let d = 1; d <= 7; d++) {
      const dayItems = tpl.filter((x) => x.dow === d);
      if (!dayItems.length) continue;
      const summary = dayItems
        .map((x) => `${x.enabled ? "✅" : "⬜"} ${x.time} ${formatSlotTag(x.platform, x.format)}`)
        .join(" | ");
      lines.push(`<b>${DOW_LABELS[d]}:</b> ${summary}`);
    }
    text = lines.join("\n");
    kb.push([{ text: "🧠 Авто-время (из аналитики)", callback_data: "cal_autotime:preview" }]);
    for (let i = 0; i < tpl.length; i += 2) {
      const row = [];
      for (const item of tpl.slice(i, i + 2)) {
        const p = PLATFORMS[item.platform] || { short: item.platform };
        const f = FORMAT_LABELS[item.format] || item.format;
        row.push({
          text: `${item.enabled ? "✅" : "⬜"} ${DOW_LABELS[item.dow]} ${item.time} ${p.short} ${f}`,
          callback_data: `cal_tpl_toggle:${item.id}`,
        });
      }
      kb.push(row);
    }
  } else {
    const rows = await env.DB.prepare(
      `SELECT * FROM calendar_slots
       WHERE brand_slug = ? AND status != 'skipped' AND scheduled_utc >= ? AND scheduled_utc <= ?
       ORDER BY scheduled_utc ASC LIMIT 40`
    ).bind(brandSlug, startTodayUtc, endWeekUtc).all();
    const all = rows?.results || [];

    let filtered = all;
    let header = "";
    if (tab === "today") {
      filtered = all.filter((s) => getKyivParts(new Date(s.scheduled_utc)).ymd === todayYmd);
      header = `📅 <b>Календарь — Сегодня (${getKyivParts(now).dowLabel} ${getKyivParts(now).ddmm})</b>`;
    } else if (tab === "gaps") {
      filtered = all.filter((s) => s.status === "empty" || s.status === "draft");
      header = `🔴 <b>Незакрытые слоты на 7 дней (${filtered.length})</b>`;
    } else {
      header = `📆 <b>Календарь на 7 дней (${all.length})</b>`;
    }

    const lines = [header, ""];
    if (!filtered.length) {
      lines.push(
        tab === "gaps"
          ? "🎉 Все слоты на ближайшие 7 дней закрыты!"
          : "На выбранный период слотов пока нет. Нажми «➕ Слот» или включи дни в «⚙️ Сетка»."
      );
    } else {
      let lastDay = "";
      for (const s of filtered.slice(0, 18)) {
        const kp = getKyivParts(new Date(s.scheduled_utc));
        if (tab !== "today" && kp.ymd !== lastDay) {
          if (lastDay) lines.push("");
          lines.push(`<b>${kp.dowLabel} ${kp.ddmm}</b>`);
          lastDay = kp.ymd;
        }
        const st = statusIcon(s.status);
        const tag = formatSlotTag(s.platform, s.format);
        const titlePart = s.title ? ` — ${escapeHtml(trimShort(s.title, 34))}` : " — <i>пусто</i>";
        lines.push(`${st} <b>${kp.hhmm}</b> · ${tag}${titlePart}`);
      }
      lines.push("", `<i>🔴 пусто · 🟡 ждёт визуал · 🟢 готово · ✅ вышло</i>`);
    }
    text = lines.join("\n");

    const hasGaps = all.some((s) => s.status === "empty" || s.status === "draft");
    if (hasGaps) {
      kb.push([{ text: "🔥 Закрыть ближайшую дыру", callback_data: "cal_fill_next:0" }]);
    }
    // Up to 6 clickable slot buttons
    const pickable = filtered.slice(0, 6);
    for (let i = 0; i < pickable.length; i += 2) {
      const row = [];
      for (const s of pickable.slice(i, i + 2)) {
        const kp = getKyivParts(new Date(s.scheduled_utc));
        const p = PLATFORMS[s.platform] || { short: s.platform };
        const f = FORMAT_LABELS[s.format] || s.format;
        const label =
          tab === "today"
            ? `${statusIcon(s.status)} ${kp.hhmm} ${p.short} ${f}`
            : `${statusIcon(s.status)} ${kp.dowLabel} ${kp.hhmm} ${p.short}`;
        row.push({ text: trimShort(label, 28), callback_data: `cal_open:${s.slot_id}` });
      }
      kb.push(row);
    }
  }

  // Navigation bar
  kb.push([
    { text: tab === "today" ? "• Сегодня •" : "Сегодня", callback_data: "cal_view:today" },
    { text: tab === "week" ? "• 7 дней •" : "7 дней", callback_data: "cal_view:week" },
    { text: tab === "gaps" ? "• 🔴 Дыры •" : "🔴 Дыры", callback_data: "cal_view:gaps" },
  ]);
  kb.push([
    { text: "➕ Слот", callback_data: "cal_add:start" },
    { text: tab === "grid" ? "• ⚙️ Сетка •" : "⚙️ Сетка", callback_data: "cal_view:grid" },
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

async function sendSlotCard(env, chatId, slotId, editMsgId = null) {
  await ensureCalendarTables(env);
  const s = await env.DB.prepare(`SELECT * FROM calendar_slots WHERE slot_id = ?`).bind(slotId).first();
  if (!s) {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, "Слот не найден.");
    return;
  }
  const stMap = {
    empty: "🔴 Пусто (не закрыто)",
    draft: "🟡 Ждёт визуал (сценарий готов)",
    ready: "🟢 Готово к выходу (напомню за 5 мин)",
    published: "✅ Опубликовано",
    skipped: "⚪ Списано",
  };
  const lines = [
    `<b>${formatSlotTag(s.platform, s.format)}</b>`,
    `📅 <b>${escapeHtml(formatKyivLabel(s.scheduled_utc))}</b>`,
    `Статус: ${stMap[s.status] || s.status}`,
  ];
  if (s.title) lines.push(`🎬 <b>Тема:</b> ${escapeHtml(s.title)}`);
  if (s.drive_url) lines.push(`📂 <a href="${escapeHtml(s.drive_url)}">Открыть файл на Google Диске</a>`);
  if (s.body_text) {
    lines.push("", `<b>Текст / сценарий (тап — скопировать):</b>`, `<code>${escapeHtml(s.body_text.slice(0, 1400))}</code>`);
  }
  if (s.extra_text) {
    lines.push("", `<b>Подпись / описание / 1-й ответ:</b>`, `<code>${escapeHtml(s.extra_text.slice(0, 800))}</code>`);
  }

  const kb = [];
  if (s.status === "empty") {
    if (isVideoFormat(s.platform, s.format)) {
      kb.push([{ text: "📦 Привязать видео из Хранилища", callback_data: `cal_pick_vid:${s.slot_id}` }]);
      kb.push([{ text: "🎬 Запустить новое видео (3 темы)", callback_data: "discover_signals:3" }]);
    } else {
      kb.push([{ text: "✨ Сгенерировать пост (5 сек)", callback_data: `cal_gen:${s.slot_id}` }]);
    }
  } else if (s.status === "draft") {
    kb.push([
      { text: "🟢 Визуал готов (включить напоминание)", callback_data: `cal_ready:${s.slot_id}` },
    ]);
    kb.push([
      { text: "🔄 Перегенерировать", callback_data: `cal_gen:${s.slot_id}` },
      { text: "✅ Уже вышло", callback_data: `cal_done:${s.slot_id}` },
    ]);
  } else if (s.status === "ready") {
    kb.push([
      { text: "✅ Опубликовано", callback_data: `cal_done:${s.slot_id}` },
      { text: "⏳ +1 час", callback_data: `cal_snooze:${s.slot_id}` },
    ]);
    if (!isVideoFormat(s.platform, s.format)) {
      kb.push([{ text: "🔄 Перегенерировать текст", callback_data: `cal_gen:${s.slot_id}` }]);
    }
  }
  kb.push([
    { text: "🗑 Удалить слот", callback_data: `cal_del:${s.slot_id}` },
    { text: "◀️ К календарю", callback_data: "cal_view:today" },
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

export async function runCalendarReminders(env) {
  await ensureCalendarTables(env);
  const cutoff = new Date(Date.now() + 5 * 60_000 + 30_000).toISOString();
  const rows = await env.DB.prepare(
    `SELECT * FROM calendar_slots
     WHERE status = 'ready' AND reminder_sent = 0 AND scheduled_utc <= ?
     ORDER BY scheduled_utc ASC LIMIT 10`
  ).bind(cutoff).all();

  for (const s of rows?.results || []) {
    const lines = [
      `⏰ <b>Через 5 минут публикация (${escapeHtml(formatKyivLabel(s.scheduled_utc))})!</b>`,
      `📌 <b>Куда выложить:</b> ${formatSlotTag(s.platform, s.format)}`,
    ];
    if (s.title) lines.push(`🎬 <b>${escapeHtml(s.title)}</b>`);
    if (s.drive_url) lines.push(`📂 <b>Файл на Google Диске:</b> <a href="${escapeHtml(s.drive_url)}">Открыть видео</a>`);
    if (s.body_text) {
      const label = s.platform === "youtube" && s.format === "shorts"
        ? "📺 YouTube заголовок (тап — скопировать):"
        : "📝 Текст / подпись (тап — скопировать):";
      lines.push("", `<b>${label}</b>`, `<code>${escapeHtml(s.body_text.slice(0, 1400))}</code>`);
    }
    if (s.extra_text) {
      const exLabel = s.platform === "youtube" ? "📝 Описание YouTube:" : s.platform === "x" ? "💬 Первый реплай (ссылка/CTA):" : "📝 Доп. подпись / хештеги:";
      lines.push("", `<b>${exLabel}</b>`, `<code>${escapeHtml(s.extra_text.slice(0, 800))}</code>`);
    }

    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: String(env.TELEGRAM_CHAT_ID),
      text: lines.join("\n"),
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [[
          { text: "✅ Опубликовано", callback_data: `cal_done:${s.slot_id}` },
          { text: "⏳ +1 час", callback_data: `cal_snooze:${s.slot_id}` },
        ]],
      },
    });

    await env.DB.prepare(
      `UPDATE calendar_slots SET reminder_sent = 1, updated_at = datetime('now') WHERE slot_id = ?`
    ).bind(s.slot_id).run();
  }
}

export async function handleCalendarCallback(env, ctx, chatId, cb, action, arg) {
  if (!action.startsWith("cal_")) return false;
  const token = env.TELEGRAM_BOT_TOKEN;
  const msgId = cb?.message?.message_id || null;
  const brandSlug = await getActiveBrand(env);
  await ensureCalendarTables(env);

  if (action === "cal_view") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "📅 Календарь" });
    await sendCalendarView(env, chatId, arg || "today", msgId);
    return true;
  }

  if (action === "cal_open") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    await sendSlotCard(env, chatId, arg, msgId);
    return true;
  }

  if (action === "cal_autotime") {
    const analysis = await computeOptimalPublishTimes(env, brandSlug);
    if (arg === "apply") {
      const tpl = await getCalendarTemplate(env, brandSlug);
      for (const item of tpl) {
        const key = `${item.platform}/${item.format}`;
        if (analysis.recommended[key]) {
          // Keep Tuesday Telegram lunch slot at 13:30, apply prime evening to others
          if (key === "telegram/post" && item.dow === 2) continue;
          item.time = analysis.recommended[key];
        }
      }
      await saveCalendarTemplate(env, brandSlug, tpl);
      await env.DB.prepare(
        `DELETE FROM calendar_slots WHERE brand_slug = ? AND status = 'empty' AND source = 'template'`
      ).bind(brandSlug).run();
      await syncCalendarWindow(env, brandSlug);
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "✅ Время сетки обновлено из аналитики" });
      await sendCalendarView(env, chatId, "week", msgId);
      return true;
    }

    const fmtBuckets = (arr) =>
      arr.length
        ? arr.map((b) => `• <b>${String(b.hour).padStart(2, "0")}:00</b> (${b.n} видео) — мед. <b>${b.median.toLocaleString("ru-RU")}</b>, макс. ${b.max.toLocaleString("ru-RU")}`).join("\n")
        : "• <i>Пока мало данных (нужно ≥3 видео), использую прайм-тайм.</i>";

    const report = [
      `🧠 <b>Адаптивное время публикаций (из твоей аналитики)</b>`,
      "",
      `📺 <b>YouTube Shorts</b> (анализ ${analysis.youtube.sampleSize} видео):`,
      fmtBuckets(analysis.youtube.topBuckets),
      `→ Рекомендуемый слот: <b>${analysis.recommended["youtube/shorts"]}</b>`,
      "",
      `🎵 <b>TikTok</b> (анализ ${analysis.tiktok.sampleSize} видео):`,
      fmtBuckets(analysis.tiktok.topBuckets),
      `→ Видео: <b>${analysis.recommended["tiktok/video"]}</b> | Карусель (тест): <b>${analysis.recommended["tiktok/carousel"]}</b>`,
      "",
      `📸 <b>Instagram / 𝕏 / 💬 TG (стартовые пики Киева):</b>`,
      `• IG Reels: <b>${analysis.recommended["instagram/reels"]}</b> · Карусель: <b>${analysis.recommended["instagram/carousel"]}</b> · Сторис: <b>${analysis.recommended["instagram/stories"]}</b>`,
      `• X Текст: <b>${analysis.recommended["x/text"]}</b> · Telegram: <b>13:30 / 19:00</b>`,
    ].join("\n");

    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    const payload = {
      chat_id: chatId,
      text: report,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [{ text: "✅ Применить это время к сетке", callback_data: "cal_autotime:apply" }],
          [{ text: "◀️ Назад к сетке", callback_data: "cal_view:grid" }],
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
    const tpl = await getCalendarTemplate(env, brandSlug);
    const target = tpl.find((x) => x.id === arg);
    if (target) {
      target.enabled = !target.enabled;
      await saveCalendarTemplate(env, brandSlug, tpl);
    }
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: target?.enabled ? "✅ Слот включён в сетку" : "⬜ Слот выключен",
    });
    await sendCalendarView(env, chatId, "grid", msgId);
    return true;
  }

  if (action === "cal_fill_next") {
    await syncCalendarWindow(env, brandSlug);
    const nextGap = await env.DB.prepare(
      `SELECT * FROM calendar_slots
       WHERE brand_slug = ? AND status IN ('empty', 'draft')
       ORDER BY scheduled_utc ASC LIMIT 1`
    ).bind(brandSlug).first();
    if (!nextGap) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🎉 Все слоты закрыты!" });
      await sendText(token, chatId, "🎉 На ближайшие 7 дней все слоты календаря закрыты!");
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🔥 Открываю ближайшую дыру" });
    await sendSlotCard(env, chatId, nextGap.slot_id, null);
    return true;
  }

  if (action === "cal_pick_vid") {
    const s = await env.DB.prepare(`SELECT * FROM calendar_slots WHERE slot_id = ?`).bind(arg).first();
    if (!s) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Слот не найден" });
      return true;
    }
    // Cross-Post Radar: find ready/published videos NOT yet placed on this platform
    const usedRows = await env.DB.prepare(
      `SELECT DISTINCT job_id FROM calendar_slots WHERE brand_slug = ? AND platform = ? AND job_id != '' AND status != 'skipped'`
    ).bind(brandSlug, s.platform).all();
    const usedSet = new Set((usedRows?.results || []).map((r) => r.job_id));

    const jobRows = await env.DB.prepare(
      `SELECT * FROM jobs WHERE status IN ('vaulted', 'scheduled', 'published') AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '')
       ORDER BY updated_at DESC LIMIT 20`
    ).bind(brandSlug).all();

    const candidates = (jobRows?.results || []).filter((j) => {
      let m = {};
      try { m = JSON.parse(j.video_meta_json || "{}"); } catch {}
      return Boolean(m.drive_url || m.tiktok_drive_url) && !usedSet.has(j.job_id);
    }).slice(0, 5);

    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    if (!candidates.length) {
      await tgApi(token, "sendMessage", {
        chat_id: chatId,
        text: `📦 Все готовые ролики из Хранилища уже были запланированы или выходили на <b>${escapeHtml(PLATFORMS[s.platform]?.name || s.platform)}</b>.\n\nЗапустим новое видео под этот слот?`,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[{ text: "🎬 3 темы под новое видео", callback_data: "discover_signals:3" }]],
        },
      });
      return true;
    }

    const kb = candidates.map((j) => {
      let sc = {};
      try { sc = JSON.parse(j.script_json || "{}"); } catch {}
      const title = trimShort(sc.title || j.topic || j.job_id, 38);
      return [{ text: `📦 ${title}`, callback_data: `cal_attach:${s.slot_id}|${j.job_id}` }];
    });
    kb.push([{ text: "🎬 Нет, снять новое видео", callback_data: "discover_signals:3" }]);
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: `🌐 <b>Cross-Post Radar (${formatSlotTag(s.platform, s.format)}):</b>\nВыбери готовое видео, которое ещё не выходило на этой площадке:`,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: kb },
    });
    return true;
  }

  if (action === "cal_attach") {
    const [slotId, jobId] = String(arg || "").split("|");
    const s = await env.DB.prepare(`SELECT * FROM calendar_slots WHERE slot_id = ?`).bind(slotId).first();
    const j = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!s || !j) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Не найдено" });
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "✨ Адаптирую подпись..." });
    let meta = {};
    let sc = {};
    try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
    try { sc = JSON.parse(j.script_json || "{}"); } catch {}
    const driveUrl = String(meta.drive_url || meta.tiktok_drive_url || "").trim();
    const gen = await generateSlotContent(env, brandSlug, s, j);
    const title = String(sc.title || j.topic || gen.title || jobId).trim();
    const bodyText = gen.ok && gen.body_text ? gen.body_text : (s.platform === "youtube" ? `${title} #shorts` : String(sc.tiktok_seo_caption || title));
    const extraText = gen.ok ? gen.extra_text : String(sc.youtube_description || "");

    await env.DB.prepare(
      `UPDATE calendar_slots SET status = 'ready', job_id = ?, title = ?, body_text = ?, extra_text = ?, drive_url = ?, reminder_sent = 0, updated_at = datetime('now')
       WHERE slot_id = ?`
    ).bind(jobId, title, bodyText, extraText, driveUrl, slotId).run();
    await sendSlotCard(env, chatId, slotId, msgId);
    return true;
  }

  if (action === "cal_gen") {
    const s = await env.DB.prepare(`SELECT * FROM calendar_slots WHERE slot_id = ?`).bind(arg).first();
    if (!s) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Слот не найден" });
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "✨ Генерирую (5–8 сек)..." });
    const gen = await generateSlotContent(env, brandSlug, s, null);
    if (!gen.ok) {
      await sendText(token, chatId, `⚠️ Не удалось сгенерировать пост: ${gen.error}`);
      return true;
    }
    const nextStatus = needsManualVisual(s.platform, s.format) ? "draft" : "ready";
    await env.DB.prepare(
      `UPDATE calendar_slots SET status = ?, title = ?, body_text = ?, extra_text = ?, reminder_sent = 0, updated_at = datetime('now')
       WHERE slot_id = ?`
    ).bind(nextStatus, gen.title || "Новый пост", gen.body_text, gen.extra_text, s.slot_id).run();
    await sendSlotCard(env, chatId, s.slot_id, msgId);
    return true;
  }

  if (action === "cal_spread") {
    const jobId = arg;
    const j = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!j) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Ролик не найден" });
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🌐 Раскладываю по 3 площадкам..." });
    let meta = {};
    let sc = {};
    try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
    try { sc = JSON.parse(j.script_json || "{}"); } catch {}
    const driveUrl = String(meta.drive_url || meta.tiktok_drive_url || "").trim();
    const title = String(sc.title || j.topic || jobId).trim();
    const ytTitleRaw = String(sc.youtube_title || title).trim();
    const ytTitle = /#shorts\b/i.test(ytTitleRaw) ? ytTitleRaw : `${ytTitleRaw} #shorts`;
    const ytDesc = String(sc.youtube_description || sc.tiktok_seo_caption || "").trim();
    const ttTags = Array.isArray(sc.tiktok_hashtags) ? sc.tiktok_hashtags.slice(0, 5).join(" ") : "";
    const ttCap = [String(sc.tiktok_seo_caption || sc.caption || title).trim(), ttTags].filter(Boolean).join("\n");
    const igCap = `${String(sc.hook || title).trim()}\n\n${String(sc.youtube_description || sc.tiktok_seo_caption || "").trim()}`.trim();

    const now = new Date();
    const todayYmd = getKyivParts(now).ymd;
    const nowHm = getKyivParts(now).hhmm;
    const startOffset = nowHm >= "18:45" ? 1 : 0;

    const plan = [
      { offset: startOffset, time: "19:00", platform: "youtube", format: "shorts", body: ytTitle, extra: ytDesc },
      { offset: startOffset + 1, time: "18:00", platform: "tiktok", format: "video", body: ttCap, extra: "" },
      { offset: startOffset + 2, time: "20:00", platform: "instagram", format: "reels", body: igCap, extra: "" },
    ];

    const createdLines = [];
    for (const step of plan) {
      const ymd = addDaysYmd(todayYmd, step.offset);
      const schedUtc = kyivYmdTimeToUtcIso(ymd, step.time);
      const existing = await env.DB.prepare(
        `SELECT slot_id FROM calendar_slots WHERE brand_slug = ? AND job_id = ? AND platform = ? AND status != 'skipped' LIMIT 1`
      ).bind(brandSlug, jobId, step.platform).first();
      if (existing) {
        createdLines.push(`• ${formatSlotTag(step.platform, step.format)} — уже стоит в календаре`);
        continue;
      }
      // Reuse empty template slot on that day/platform if present, otherwise create a new slot
      const emptySlot = await env.DB.prepare(
        `SELECT slot_id FROM calendar_slots WHERE brand_slug = ? AND platform = ? AND format = ? AND status = 'empty' AND scheduled_utc >= ? ORDER BY scheduled_utc ASC LIMIT 1`
      ).bind(brandSlug, step.platform, step.format, kyivYmdTimeToUtcIso(ymd, "00:00")).first();

      if (emptySlot) {
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'ready', job_id = ?, title = ?, body_text = ?, extra_text = ?, drive_url = ?, reminder_sent = 0, updated_at = datetime('now')
           WHERE slot_id = ?`
        ).bind(jobId, title, step.body, step.extra, driveUrl, emptySlot.slot_id).run();
      } else {
        const slotId = `cal_${makeJobId().slice(-9)}${step.platform.slice(0, 2)}`;
        await env.DB.prepare(
          `INSERT INTO calendar_slots (slot_id, brand_slug, scheduled_utc, platform, format, status, job_id, title, body_text, extra_text, drive_url, source)
           VALUES (?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, 'spread')`
        ).bind(slotId, brandSlug, schedUtc, step.platform, step.format, jobId, title, step.body, step.extra, driveUrl).run();
      }
      createdLines.push(`• 🟢 ${formatKyivLabel(schedUtc)} · ${formatSlotTag(step.platform, step.format)}`);
    }

    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: `🌐 <b>Ролик разложен по сетке со сдвигом:</b>\n🎬 ${escapeHtml(title)}\n\n${createdLines.join("\n")}\n\n<i>За 5 минут до каждого слота придёт напоминание с текстом под нужную площадку.</i>`,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[
          { text: "✍️ Сделать пост в X + TG", callback_data: `cal_derive:${jobId}` },
          { text: "📅 Открыть календарь", callback_data: "cal_view:week" },
        ]],
      },
    });
    return true;
  }

  if (action === "cal_derive") {
    const jobId = arg;
    const j = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!j) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Ролик не найден" });
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "✍️ Пишу посты для X и Telegram..." });
    const now = new Date();
    const todayYmd = getKyivParts(now).ymd;
    const xSched = kyivYmdTimeToUtcIso(getKyivParts(now).hhmm >= "20:45" ? addDaysYmd(todayYmd, 1) : todayYmd, "21:00");
    const tgSched = kyivYmdTimeToUtcIso(addDaysYmd(todayYmd, 1), "18:30");

    const xGen = await generateSlotContent(env, brandSlug, { platform: "x", format: "text" }, j);
    const tgGen = await generateSlotContent(env, brandSlug, { platform: "telegram", format: "post" }, j);

    const out = [`✍️ <b>Текстовые посты на базе ролика добавлены в календарь:</b>`];
    if (xGen.ok && xGen.body_text) {
      const sid = `cal_${makeJobId().slice(-9)}xt`;
      await env.DB.prepare(
        `INSERT INTO calendar_slots (slot_id, brand_slug, scheduled_utc, platform, format, status, job_id, title, body_text, extra_text, source)
         VALUES (?, ?, ?, 'x', 'text', 'ready', ?, ?, ?, ?, 'spread')`
      ).bind(sid, brandSlug, xSched, jobId, xGen.title || j.topic, xGen.body_text, xGen.extra_text || "").run();
      out.push("", `𝕏 <b>X (${formatKyivLabel(xSched)}):</b>`, `<code>${escapeHtml(xGen.body_text.slice(0, 700))}</code>`);
    }
    if (tgGen.ok && tgGen.body_text) {
      const sid = `cal_${makeJobId().slice(-9)}tg`;
      await env.DB.prepare(
        `INSERT INTO calendar_slots (slot_id, brand_slug, scheduled_utc, platform, format, status, job_id, title, body_text, extra_text, source)
         VALUES (?, ?, ?, 'telegram', 'post', 'ready', ?, ?, ?, ?, 'spread')`
      ).bind(sid, brandSlug, tgSched, jobId, tgGen.title || j.topic, tgGen.body_text, tgGen.extra_text || "").run();
      out.push("", `💬 <b>Telegram (${formatKyivLabel(tgSched)}):</b>`, `<code>${escapeHtml(tgGen.body_text.slice(0, 900))}</code>`);
    }

    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: out.join("\n"),
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "📅 Открыть календарь", callback_data: "cal_view:week" }]] },
    });
    return true;
  }

  if (action === "cal_ready") {
    await env.DB.prepare(
      `UPDATE calendar_slots SET status = 'ready', reminder_sent = 0, updated_at = datetime('now') WHERE slot_id = ?`
    ).bind(arg).run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🟢 Напоминание за 5 мин включено" });
    await sendSlotCard(env, chatId, arg, msgId);
    return true;
  }

  if (action === "cal_done") {
    await env.DB.prepare(
      `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, updated_at = datetime('now') WHERE slot_id = ?`
    ).bind(arg).run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "✅ Отмечено опубликованным" });
    if (msgId) {
      await tgApi(token, "editMessageText", {
        chat_id: chatId,
        message_id: msgId,
        text: "✅ Слот отмечен как опубликованный!",
        reply_markup: { inline_keyboard: [[{ text: "📅 Календарь", callback_data: "cal_view:today" }]] },
      });
    }
    return true;
  }

  if (action === "cal_snooze") {
    const nextIso = new Date(Date.now() + 60 * 60_000).toISOString();
    await env.DB.prepare(
      `UPDATE calendar_slots SET scheduled_utc = ?, reminder_sent = 0, updated_at = datetime('now') WHERE slot_id = ?`
    ).bind(nextIso, arg).run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "⏳ Отложено на +1 час" });
    await sendText(token, chatId, `⏳ Напоминание перенесено на ${formatKyivLabel(nextIso)}.`);
    return true;
  }

  if (action === "cal_del") {
    await env.DB.prepare(`DELETE FROM calendar_slots WHERE slot_id = ?`).bind(arg).run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🗑 Слот удалён" });
    await sendCalendarView(env, chatId, "today", msgId);
    return true;
  }

  if (action === "cal_add") {
    const parts = String(arg || "start").split("|");
    if (parts[0] === "start") {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
      await tgApi(token, "editMessageText", {
        chat_id: chatId,
        message_id: msgId,
        text: "➕ <b>Новый слот — шаг 1/3</b>\nВыбери площадку:",
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "📺 YouTube", callback_data: "cal_add:p|youtube" },
              { text: "🎵 TikTok", callback_data: "cal_add:p|tiktok" },
            ],
            [
              { text: "📸 Instagram", callback_data: "cal_add:p|instagram" },
              { text: "𝕏 X", callback_data: "cal_add:p|x" },
            ],
            [
              { text: "💬 Telegram", callback_data: "cal_add:p|telegram" },
              { text: "◀️ Назад", callback_data: "cal_view:today" },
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
      kb.push([{ text: "◀️ Назад", callback_data: "cal_add:start" }]);
      await tgApi(token, "editMessageText", {
        chat_id: chatId,
        message_id: msgId,
        text: `➕ <b>Новый слот — шаг 2/3 (${info.icon} ${info.name})</b>\nВыбери формат:`,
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
          { text: "Сегодня 18:00", callback_data: `cal_add:t|${plat}|${fmt}|0|18:00` },
          { text: "Сегодня 21:00", callback_data: `cal_add:t|${plat}|${fmt}|0|21:00` },
        ],
        [
          { text: "Завтра 13:30", callback_data: `cal_add:t|${plat}|${fmt}|1|13:30` },
          { text: "Завтра 19:00", callback_data: `cal_add:t|${plat}|${fmt}|1|19:00` },
        ],
        [
          { text: "Через 2 дня 19:00", callback_data: `cal_add:t|${plat}|${fmt}|2|19:00` },
          { text: "◀️ Назад", callback_data: `cal_add:p|${plat}` },
        ],
      ];
      await tgApi(token, "editMessageText", {
        chat_id: chatId,
        message_id: msgId,
        text: `➕ <b>Новый слот — шаг 3/3 (${formatSlotTag(plat, fmt)})</b>\nВыбери время (Киев):`,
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
      const slotId = `cal_${makeJobId().slice(-10)}m`;
      await env.DB.prepare(
        `INSERT INTO calendar_slots (slot_id, brand_slug, scheduled_utc, platform, format, status, source)
         VALUES (?, ?, ?, ?, ?, 'empty', 'manual')`
      ).bind(slotId, brandSlug, schedUtc, plat, fmt).run();
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "✅ Слот создан" });
      await sendSlotCard(env, chatId, slotId, msgId);
      return true;
    }
  }

  return false;
}
