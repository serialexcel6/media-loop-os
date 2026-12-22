/**
 * MediaLoop OS — Stage 4.3 Smart 14-Day Content Queue Engine (100% Brand-Agnostic)
 * - Brand-aware format grid (voiced video vs T2 carousel)
 * - Adjacent-day topic & pillar anti-collision balancing
 * - Per-brand timezone & analytics-driven prime time (from audience_profile peak_hours)
 * - Compact 14-day calendar overview (/queue) & 1-tap Auto-Fill for vaulted assets
 */

import { escapeHtml, sendText, tgApi } from "./telegram.js";
import { getActiveBrand, getBrandProfile } from "./brands.js";

const DEFAULT_FORMAT_GRID = {
  1: "video",    // Mon
  2: "carousel", // Tue
  3: "video",    // Wed
  4: "video",    // Thu
  5: "carousel", // Fri
  6: "video",    // Sat
  0: "video",    // Sun
};

const DAY_SHORT_RU = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

const STOP_WORDS = new Set([
  "як", "що", "це", "та", "і", "в", "у", "на", "до", "з", "із", "від", "про", "для", "не", "ні",
  "але", "або", "чи", "коли", "чому", "хто", "де", "тут", "там", "вже", "ще", "дуже", "тільки",
  "как", "что", "это", "и", "в", "на", "к", "с", "из", "от", "о", "об", "для", "не", "ни",
  "но", "или", "когда", "почему", "кто", "где", "уже", "еще", "очень", "только", "через", "себе", "тебе", "людей",
  "the", "and", "for", "that", "this", "with", "from", "your", "you", "how", "why", "what", "when", "are", "not",
  "анатомія", "ефект", "пастка", "секрет", "правило",
]);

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

export function getJobFormat(job) {
  const meta = safeParseJson(job?.video_meta_json, {});
  const tier = String(meta.tier || "t4").toLowerCase();
  if (tier === "t1") return "card";
  if (tier === "t2") return "carousel";
  if (tier === "t3") return "short";
  if (tier === "t5") return "flagship";
  return "video";
}

export function extractTopicTokens(job) {
  const script = safeParseJson(job?.script_json, {});
  const raw = [
    script.pillar || "",
    script.rubric || "",
    script.title || "",
    job?.topic || "",
  ]
    .join(" ")
    .toLowerCase()
    .replace(/[^a-zа-яіїєґ0-9]+/gi, " ")
    .trim();
  const tokens = new Set();
  for (const w of raw.split(/\s+/)) {
    if (w.length >= 4 && !STOP_WORDS.has(w)) {
      tokens.add(w.slice(0, 5));
    }
  }
  return {
    pillar: String(script.pillar || script.rubric || "").trim().toLowerCase(),
    tokens,
  };
}

export function hasTopicCollision(jobA, jobB) {
  if (!jobA || !jobB) return false;
  const a = extractTopicTokens(jobA);
  const b = extractTopicTokens(jobB);
  if (a.pillar && b.pillar && a.pillar === b.pillar) return true;
  let shared = 0;
  for (const tok of a.tokens) {
    if (b.tokens.has(tok)) shared += 1;
  }
  return shared >= 2;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatOffsetIso(offsetHours) {
  const sign = offsetHours >= 0 ? "+" : "-";
  const abs = Math.abs(offsetHours);
  const hh = Math.floor(abs);
  const mm = Math.round((abs - hh) * 60);
  return `${sign}${pad2(hh)}:${pad2(mm)}`;
}

export function localDateStrFromUtc(utcIsoOrMs, offsetHours) {
  const ms = typeof utcIsoOrMs === "number" ? utcIsoOrMs : Date.parse(String(utcIsoOrMs || ""));
  if (Number.isNaN(ms)) return "";
  const local = new Date(ms + offsetHours * 3600 * 1000);
  return local.toISOString().slice(0, 10);
}

export function localTimeStrFromUtc(utcIsoOrMs, offsetHours) {
  const ms = typeof utcIsoOrMs === "number" ? utcIsoOrMs : Date.parse(String(utcIsoOrMs || ""));
  if (Number.isNaN(ms)) return "";
  const local = new Date(ms + offsetHours * 3600 * 1000);
  return `${pad2(local.getUTCHours())}:${pad2(local.getUTCMinutes())}`;
}

export function toUtcIsoFromLocal(dateStr, timeStr, offsetHours) {
  const iso = `${dateStr}T${timeStr}:00${formatOffsetIso(offsetHours)}`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

export async function resolveBrandScheduleConfig(env, brandSlug) {
  const slug = String(brandSlug || "").trim() || (await getActiveBrand(env));
  const profile = await getBrandProfile(env, slug);
  const cfg = profile.raw_config || {};

  let tzOffset = Number(cfg.timezone_offset);
  const isKyivBrand = profile.language === "uk" || slug.endsWith("-uk") || String(cfg.timezone || "").toLowerCase().includes("kyiv");
  if (!Number.isFinite(tzOffset)) {
    if (isKyivBrand) {
      const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Kyiv", timeZoneName: "shortOffset", hour: "2-digit" }).formatToParts(new Date());
      const m = (parts.find((p) => p.type === "timeZoneName")?.value || "GMT+2").match(/GMT([+-])(\d{1,2})/);
      tzOffset = m ? (m[1] === "-" ? -1 : 1) * Number(m[2]) : 2;
    } else {
      tzOffset = 0;
    }
  }
  const tzLabel = String(
    cfg.timezone_label || (isKyivBrand ? "Киев" : `UTC${tzOffset >= 0 ? "+" : ""}${tzOffset}`)
  );

  // Build format grid (brand config override or default Mon/Wed/Thu/Sat/Sun=video, Tue/Fri=carousel)
  const formatGrid = { ...DEFAULT_FORMAT_GRID };
  if (cfg.format_grid && typeof cfg.format_grid === "object") {
    for (const [k, v] of Object.entries(cfg.format_grid)) {
      const dow = Number(k);
      if (dow >= 0 && dow <= 6 && ["card", "carousel", "short", "video", "flagship"].includes(v)) {
        formatGrid[dow] = v;
      }
    }
  }

  // Resolve prime time from analytics audience_profile peak_hours (fallback to brand config / 19:30)
  let primeTime = String(cfg.prime_time || "").trim();
  let primeSource = primeTime ? "паспорт бренда" : "стандарт";
  let quickSlots = ["19:00", "19:30", "20:00"];

  try {
    const audRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
      .bind(`audience_profile:${slug}`)
      .first();
    if (audRow?.value) {
      const aud = safeParseJson(audRow.value, {});
      const peaks = Array.isArray(aud.peak_hours) ? aud.peak_hours : [];
      if (peaks.length) {
        const sortedHours = peaks
          .slice(0, 3)
          .map((p) => Number(p.hour))
          .filter((h) => Number.isFinite(h) && h >= 0 && h <= 23)
          .sort((a, b) => a - b);
        if (sortedHours.length) {
          const leadHour = sortedHours[0];
          if (!primeTime) {
            primeTime = `${pad2(leadHour)}:00`;
            primeSource = "аналитика";
          }
          const h2 = Math.min(23, leadHour + 1);
          quickSlots = [
            `${pad2(leadHour)}:00`,
            `${pad2(leadHour)}:30`,
            `${pad2(h2)}:00`,
          ];
        }
      }
    }
  } catch {}

  if (!primeTime) primeTime = "19:30";

  return {
    brandSlug: slug,
    displayName: profile.display_name || slug,
    tzOffset,
    tzLabel,
    primeTime,
    primeSource,
    carouselTime: String(cfg.carousel_time || '11:00'),
    cardTime: String(cfg.card_time || '20:15'),
    quickSlots,
    formatGrid,
  };
}

function addDays(dateStr, delta) {
  const ms = Date.parse(`${dateStr}T12:00:00Z`) + delta * 86400 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

function getDow(dateStr) {
  return new Date(`${dateStr}T12:00:00Z`).getUTCDay();
}

export async function getScheduledJobsForBrand(env, brandSlug) {
  const rows = await env.DB.prepare(
    `SELECT * FROM jobs WHERE status = 'scheduled' AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '')`
  )
    .bind(brandSlug)
    .all();
  const list = rows?.results || [];
  return list
    .map((j) => {
      const meta = safeParseJson(j.video_meta_json, {});
      const schedMs = meta.scheduled_utc ? Date.parse(meta.scheduled_utc) : Number.MAX_SAFE_INTEGER;
      return { ...j, _meta: meta, _schedMs: Number.isNaN(schedMs) ? Number.MAX_SAFE_INTEGER : schedMs };
    })
    .sort((a, b) => a._schedMs - b._schedMs);
}

export function pickBestSlotForJob(job, scheduledJobs, schedCfg, horizonDays = 14) {
  const nowMs = Date.now();
  const todayLocal = localDateStrFromUtc(nowMs, schedCfg.tzOffset);
  const jobFormat = getJobFormat(job);
  const slotTimeForJob =
    jobFormat === 'carousel' ? (schedCfg.carouselTime || '11:00') :
    jobFormat === 'card' ? (schedCfg.cardTime || '20:15') :
    schedCfg.primeTime;

  // Map existing scheduled jobs by local YYYY-MM-DD (ignoring the job itself if rescheduling)
  const byDate = new Map();
  for (const s of scheduledJobs) {
    if (s.job_id === job.job_id) continue;
    const meta = s._meta || safeParseJson(s.video_meta_json, {});
    if (!meta.scheduled_utc) continue;
    const dStr = localDateStrFromUtc(meta.scheduled_utc, schedCfg.tzOffset);
    if (!dStr) continue;
    if (!byDate.has(dStr)) byDate.set(dStr, []);
    byDate.get(dStr).push(s);
  }

  let best = null;

  for (let offset = 0; offset < horizonDays; offset++) {
    const dateStr = addDays(todayLocal, offset);
    if (byDate.has(dateStr)) continue; // Day already occupied

    const utcIso = toUtcIsoFromLocal(dateStr, slotTimeForJob, schedCfg.tzOffset);
    if (!utcIso) continue;
    if (Date.parse(utcIso) <= nowMs + 10 * 60 * 1000) continue; // At least 10 min in the future

    const dow = getDow(dateStr);
    const expectedFormat = schedCfg.formatGrid[dow] || "video";
    const formatMatches = expectedFormat === jobFormat;

    const prevJobs = byDate.get(addDays(dateStr, -1)) || [];
    const nextJobs = byDate.get(addDays(dateStr, 1)) || [];
    const hasCollision = [...prevJobs, ...nextJobs].some((adj) => hasTopicCollision(job, adj));

    // Score: strongly prefer format match + zero topic collision + earliest clean day
    let score = 100 - offset * 2;
    if (formatMatches) score += 30;
    if (hasCollision) score -= 25;

    if (!best || score > best.score) {
      best = {
        dateStr,
        timeStr: slotTimeForJob,
        utcIso,
        dow,
        dayShort: DAY_SHORT_RU[dow],
        formatMatches,
        hasCollision,
        expectedFormat,
        score,
      };
    }
  }

  return best;
}

export async function sendQueueCalendar(env, chatId) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const brandSlug = await getActiveBrand(env);
  const schedCfg = await resolveBrandScheduleConfig(env, brandSlug);
  const scheduled = await getScheduledJobsForBrand(env, brandSlug);

  const readyRow = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'vaulted' AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '')`
  )
    .bind(brandSlug)
    .first();
  const readyCount = Number(readyRow?.cnt || 0);

  const nowMs = Date.now();
  const todayLocal = localDateStrFromUtc(nowMs, schedCfg.tzOffset);

  const byDate = new Map();
  for (const s of scheduled) {
    if (!s._meta?.scheduled_utc) continue;
    const dStr = localDateStrFromUtc(s._meta.scheduled_utc, schedCfg.tzOffset);
    if (!dStr) continue;
    if (!byDate.has(dStr)) byDate.set(dStr, []);
    byDate.get(dStr).push(s);
  }

  let filledDays = 0;
  let collisions = 0;
  const week1 = [];
  const week2 = [];

  for (let i = 0; i < 14; i++) {
    const dateStr = addDays(todayLocal, i);
    const dow = getDow(dateStr);
    const dayLabel = `${DAY_SHORT_RU[dow]} ${dateStr.slice(8, 10)}.${dateStr.slice(5, 7)}`;
    const expectedFmt = schedCfg.formatGrid[dow] || "video";
    const fmtMap = {
      card: ["🖼", "T1 Карточка"],
      carousel: ["🎠", "T2 Карусель"],
      short: ["🎬", "T3 Короткое"],
      video: ["🎞", "T4 Видео"],
      flagship: ["🔥", "T5 Флагман"],
    };
    const [fmtIcon, fmtName] = fmtMap[expectedFmt] || ["🎞", "Видео"];

    const items = byDate.get(dateStr) || [];
    let line = "";
    if (items.length) {
      filledDays += 1;
      const first = items[0];
      const script = safeParseJson(first.script_json, {});
      const title = String(script.title || first.topic || first.job_id).slice(0, 34);
      const tier = String(first._meta?.tier || "t4").toUpperCase();
      const tStr = localTimeStrFromUtc(first._meta.scheduled_utc, schedCfg.tzOffset);
      const prevJobs = byDate.get(addDays(dateStr, -1)) || [];
      const clash = prevJobs.some((p) => hasTopicCollision(first, p));
      if (clash) collisions += 1;
      const extra = items.length > 1 ? ` (+${items.length - 1})` : "";
      const warn = clash ? " ⚠️" : "";
      line = `✅ <b>${dayLabel}</b> • ${tStr} — [${escapeHtml(tier)}] ${escapeHtml(title)}${extra}${warn}`;
    } else {
      line = `▫️ ${dayLabel} • ${fmtIcon} ${fmtName} <i>(свободно)</i>`;
    }
    if (i < 7) week1.push(line);
    else week2.push(line);
  }

  const headerLines = [
    `📅 <b>Очередь на 14 дней</b> (${escapeHtml(schedCfg.displayName)})`,
    `• Заполнено: <b>${filledDays} / 14 дн.</b> • В запасе: <b>${readyCount}</b>`,
    `• Прайм-тайм: <b>${escapeHtml(schedCfg.primeTime)}</b> (${escapeHtml(schedCfg.tzLabel)}, ${escapeHtml(schedCfg.primeSource)})`,
  ];
  if (collisions > 0) {
    headerLines.push(`⚠️ Есть похожие темы в соседние дни (${collisions}) — отмечены знаком ⚠️`);
  }

  const text = [
    headerLines.join("\n"),
    "",
    "<b>Неделя 1</b>",
    ...week1,
    "",
    "<b>Неделя 2</b>",
    ...week2,
  ].join("\n");

  const keyboard = [];
  if (readyCount > 0) {
    keyboard.push([
      { text: `✨ Авто-расставить готовые (${readyCount})`, callback_data: "queue_autofill:all" },
    ]);
  }
  keyboard.push([
    { text: `⏰ Карточки очереди (${scheduled.length})`, callback_data: "vault_tab:scheduled" },
    { text: `📦 Готовые (${readyCount})`, callback_data: "vault_tab:vaulted" },
  ]);

  await tgApi(token, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: keyboard },
  });
}

export async function handleAutoFillQueue(env, chatId, cb) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const brandSlug = await getActiveBrand(env);
  const schedCfg = await resolveBrandScheduleConfig(env, brandSlug);

  const readyRows = await env.DB.prepare(
    `SELECT * FROM jobs WHERE status = 'vaulted' AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '') ORDER BY updated_at ASC LIMIT 14`
  )
    .bind(brandSlug)
    .all();
  const readyList = readyRows?.results || [];
  if (!readyList.length) {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Нет готовых роликов" });
    return;
  }

  const scheduled = await getScheduledJobsForBrand(env, brandSlug);
  const placed = [];

  for (const job of readyList) {
    const slot = pickBestSlotForJob(job, scheduled, schedCfg, 14);
    if (!slot) break;
    const meta = safeParseJson(job.video_meta_json, {});
    meta.scheduled_utc = slot.utcIso;
    await env.DB.prepare(
      `UPDATE jobs SET status = 'scheduled', video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
    )
      .bind(JSON.stringify(meta), job.job_id)
      .run();

    const updatedJob = { ...job, status: "scheduled", video_meta_json: JSON.stringify(meta), _meta: meta, _schedMs: Date.parse(slot.utcIso) };
    scheduled.push(updatedJob);
    const script = safeParseJson(job.script_json, {});
    placed.push(
      `• ${slot.dayShort} ${slot.dateStr.slice(8, 10)}.${slot.dateStr.slice(5, 7)} ${slot.timeStr} — ${String(script.title || job.topic || job.job_id).slice(0, 40)}`
    );
  }

  await tgApi(token, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: `✨ Расставлено: ${placed.length}`,
  });

  if (placed.length) {
    await sendText(
      token,
      chatId,
      `✨ Авто-очередь расставила ${placed.length} рол. по прайм-тайму (${schedCfg.primeTime} ${schedCfg.tzLabel}) без повтора тем:\n\n${placed.join("\n")}`
    );
    await sendQueueCalendar(env, chatId);
  } else {
    await sendText(token, chatId, "📅 Все 14 дней в очереди уже заняты — свободных слотов нет.");
  }
}

export async function handleQueueCallback(env, chatId, cb, action, payload) {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (action === "queue_view") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "📅 Календарь 14 дн." });
    await sendQueueCalendar(env, chatId);
    return true;
  }
  if (action === "queue_autofill") {
    await handleAutoFillQueue(env, chatId, cb);
    return true;
  }
  return false;
}

export async function getUpcomingCalendarGaps(env, brandSlug, count = 3, horizonDays = 14) {
  const schedCfg = await resolveBrandScheduleConfig(env, brandSlug);
  const scheduled = await getScheduledJobsForBrand(env, schedCfg.brandSlug);
  const nowMs = Date.now();
  const todayLocal = localDateStrFromUtc(nowMs, schedCfg.tzOffset);

  const occupiedDates = new Set();
  for (const s of scheduled) {
    const meta = s._meta || safeParseJson(s.video_meta_json, {});
    if (!meta.scheduled_utc) continue;
    const dStr = localDateStrFromUtc(meta.scheduled_utc, schedCfg.tzOffset);
    if (dStr) occupiedDates.add(dStr);
  }

  const gaps = [];
  let occupiedInHorizon = 0;
  for (let offset = 0; offset < horizonDays; offset++) {
    const dateStr = addDays(todayLocal, offset);
    if (occupiedDates.has(dateStr)) {
      occupiedInHorizon += 1;
      continue;
    }
    const utcIso = toUtcIsoFromLocal(dateStr, schedCfg.primeTime, schedCfg.tzOffset);
    if (!utcIso || Date.parse(utcIso) <= nowMs + 30 * 60 * 1000) continue;

    if (gaps.length < count) {
      const dow = getDow(dateStr);
      const expectedFormat = schedCfg.formatGrid[dow] || "video";
      const recommendedTier =
        expectedFormat === "card"
          ? "t1"
          : expectedFormat === "carousel"
            ? "t2"
            : expectedFormat === "short"
              ? "t3"
              : expectedFormat === "flagship"
                ? "t5"
                : "t4";
      const targetPlatforms =
        recommendedTier === "t1"
          ? "Stories / Telegram / X"
          : recommendedTier === "t2"
            ? "Instagram Carousel / TikTok Photo / X"
            : recommendedTier === "t3"
              ? "Short Filler (20-25s)"
              : recommendedTier === "t5"
                ? "Flagship (1x/2wk, asset donor)"
                : "YouTube Shorts / Reels / TikTok (36-46s)";
      const ddmm = `${dateStr.slice(8, 10)}.${dateStr.slice(5, 7)}`;
      const dayShort = DAY_SHORT_RU[dow] || "";
      gaps.push({
        dateStr,
        ddmm,
        dayShort,
        timeStr: schedCfg.primeTime,
        tzLabel: schedCfg.tzLabel,
        expectedFormat,
        recommendedTier,
        targetPlatforms,
        label: `${dayShort} ${ddmm} • ${schedCfg.primeTime}`,
      });
    }
  }

  return {
    schedCfg,
    horizonDays,
    occupiedInHorizon,
    gaps,
  };
}
