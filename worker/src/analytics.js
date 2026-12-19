/**
 * MediaLoop OS — Stage 4 Closed Analytics Loop & Conveyor Slot Engine
 * Tracks per-video YouTube & TikTok metrics in Cloudflare D1, feeds winning patterns
 * directly back into /signals and /new prompts, and powers /analytics & /log_tt.
 */

import { RENDER_WORKFLOW, dispatchWorkflow, escapeHtml, makeJobId, sendText, tgApi } from "./telegram.js";
import { getActiveBrand, getBrandProfile } from "./brands.js";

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
    slotLabel: "🎬 Озвученный ролик (40–55с)",
    promptHint: "Today is Wednesday: prioritize a 40–55s voiced vertical video (T3/T4/T5) exploring a distinct pillar from this brand's passport.",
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

export async function upsertAnalytics(env, payload) {
  const brandSlug = String(payload?.brand_slug || (await getActiveBrand(env))).trim();
  const videos = Array.isArray(payload?.videos) ? payload.videos : [];
  let upsertedVideos = 0;

  for (const v of videos) {
    const platform = String(v?.platform || "youtube").trim().toLowerCase();
    const videoId = String(v?.video_id || "").trim();
    if (!videoId) continue;

    await env.DB.prepare(
      `INSERT INTO analytics_videos (
         brand_slug, platform, video_id, title, url, published_at,
         duration_sec, views, likes, comments, shares, saves, voice, tier, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(brand_slug, platform, video_id) DO UPDATE SET
         title = CASE WHEN excluded.title != '' THEN excluded.title ELSE analytics_videos.title END,
         url = CASE WHEN excluded.url != '' THEN excluded.url ELSE analytics_videos.url END,
         published_at = COALESCE(excluded.published_at, analytics_videos.published_at),
         duration_sec = CASE WHEN excluded.duration_sec > 0 THEN excluded.duration_sec ELSE analytics_videos.duration_sec END,
         views = excluded.views,
         likes = excluded.likes,
         comments = excluded.comments,
         shares = excluded.shares,
         saves = excluded.saves,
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
        Math.max(0, Number(v.views) || 0),
        Math.max(0, Number(v.likes) || 0),
        Math.max(0, Number(v.comments) || 0),
        Math.max(0, Number(v.shares) || 0),
        Math.max(0, Number(v.saves) || 0),
        String(v.voice || ""),
        String(v.tier || "")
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

  return { ok: true, brand_slug: brandSlug, upserted_videos: upsertedVideos };
}

export async function getTopAnalyticsVideos(env, brandSlug, limit = 10) {
  try {
    const res = await env.DB.prepare(
      `SELECT platform, video_id, title, url, published_at, duration_sec, views, likes, comments, shares, saves, updated_at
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

export async function getTopInsightsForPrompt(env, brandSlug) {
  const rows = await getTopAnalyticsVideos(env, brandSlug, 12);
  if (!rows.length) {
    return "No live analytics synced yet. Rely on the Brand Passport patterns.";
  }

  const top5 = rows.slice(0, 5);
  const recentTitles = rows.map((r) => `- [${r.platform}] ${String(r.title || "").trim()}`).slice(0, 12);
  const topLines = top5.map((r, i) => {
    const eng = r.views > 0 ? (((Number(r.likes) + Number(r.saves) + Number(r.comments)) / Number(r.views)) * 100).toFixed(1) : "0.0";
    const dur = r.duration_sec > 0 ? `${r.duration_sec}s` : "";
    return `${i + 1}. "${String(r.title || "").slice(0, 85)}" (${r.platform}${dur ? `, ${dur}` : ""}) — ${r.views} views, ${r.likes} likes, ${r.saves} saves (${eng}% eng)`;
  });

  return [
    "LIVE CHANNEL ANALYTICS (Double down on winning hook structures & angles; DO NOT repeat already-published titles):",
    "Top Performers:",
    ...topLines,
    "Already Published (avoid verbatim overlap):",
    ...recentTitles,
  ].join("\n");
}

export async function getAnalyticsBriefLine(env, brandSlug) {
  try {
    const agg = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(views), 0) AS total_views, COALESCE(SUM(likes), 0) AS total_likes
       FROM analytics_videos WHERE brand_slug = ?`
    )
      .bind(brandSlug)
      .first();
    if (!agg || !agg.cnt) {
      return "• Аналитика: пока нет данных (нажми /analytics → Обновить)";
    }
    const top = await env.DB.prepare(
      `SELECT title, views FROM analytics_videos WHERE brand_slug = ? ORDER BY views DESC LIMIT 1`
    )
      .bind(brandSlug)
      .first();
    const topStr = top ? ` | Топ: «${String(top.title).slice(0, 32)}…» (${top.views})` : "";
    return `• Аналитика (${agg.cnt} видео): ${Number(agg.total_views).toLocaleString("ru-RU")} просм., ${agg.total_likes} лайков${topStr}`;
  } catch {
    return "• Аналитика: не синхронизирована (/analytics)";
  }
}

export async function buildAnalyticsDashboard(env, brandSlug) {
  const profile = await getBrandProfile(env, brandSlug);
  const slot = getTodayConveyorHint();
  const rows = await getTopAnalyticsVideos(env, profile.slug, 20);

  if (!rows.length) {
    return [
      `📈 <b>Аналитика канала: ${escapeHtml(profile.display_name)}</b> (<code>${escapeHtml(profile.slug)}</code>)`,
      `📅 <b>Слот сегодня (${slot.dayRu}):</b> ${escapeHtml(slot.slotLabel)}`,
      "",
      "В базе D1 пока нет метрик. Нажми <b>🔄 Обновить с YouTube</b> ниже, чтобы подтянуть просмотры и лайки со всех роликов канала.",
      "",
      "<i>Для TikTok можно за 5 секунд записать статистику вручную:</i>",
      "<code>/log_tt 4500 180 65 Название ролика</code>",
    ].join("\n");
  }

  let totalViews = 0;
  let totalLikes = 0;
  let totalSaves = 0;
  let ytCount = 0;
  let ttCount = 0;
  for (const r of rows) {
    totalViews += Number(r.views || 0);
    totalLikes += Number(r.likes || 0);
    totalSaves += Number(r.saves || 0);
    if (r.platform === "tiktok") ttCount += 1;
    else ytCount += 1;
  }
  const avgViews = Math.round(totalViews / rows.length);
  const top5 = rows.slice(0, 5);

  const lines = [
    `📈 <b>Аналитика: ${escapeHtml(profile.display_name)}</b> (<code>${escapeHtml(profile.slug)}</code>)`,
    `📅 <b>Слот сегодня (${slot.dayRu}):</b> ${escapeHtml(slot.slotLabel)}`,
    "",
    `📊 Отслежено: <b>${rows.length}</b> видео (YT: ${ytCount} | TT: ${ttCount})`,
    `👁 Всего: <b>${totalViews.toLocaleString("ru-RU")}</b> просм. | Ср.: <b>${avgViews.toLocaleString("ru-RU")}</b> | ❤️ ${totalLikes} | 🔖 ${totalSaves}`,
    "",
    "🏆 <b>Топ-5 роликов (участвуют в обучении /signals и /new):</b>",
  ];

  top5.forEach((r, idx) => {
    const icon = r.platform === "tiktok" ? "🎵" : "▶️";
    const dur = r.duration_sec > 0 ? ` (${r.duration_sec}с)` : "";
    const savesPart = r.saves > 0 ? ` • 🔖${r.saves}` : "";
    lines.push(
      `${idx + 1}. ${icon} <b>${Number(r.views).toLocaleString("ru-RU")}</b> • ❤️${r.likes}${savesPart}${dur} — ${escapeHtml(String(r.title).slice(0, 62))}`
    );
  });

  lines.push(
    "",
    "<i>Записать ролик TikTok вручную:</i> <code>/log_tt просм лайки сохр Название</code>"
  );
  return lines.join("\n");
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
        [{ text: "🔄 Обновить с YouTube", callback_data: "analytics_sync:youtube" }],
        [{ text: "📡 3 темы на основе аналитики", callback_data: "discover_signals:3" }],
      ],
    },
  });
}

export async function handleSyncAnalyticsCommand(env, chatId) {
  const active = await getActiveBrand(env);
  const jobId = makeJobId();
  const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
    brand: active,
    topic: "sync_analytics",
    voice: env.DEFAULT_VOICE || "Algenib",
    job_id: jobId,
    mode: "sync_analytics",
    tier: "t4",
  });
  if (!dispatch.ok) {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⚠️ Не удалось запустить сбор аналитики: ${dispatch.error}`);
    return;
  }
  await sendText(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    `🔄 Собираю свежую статистику YouTube для ${active} в Cloudflare D1 (~10–15 сек)...`
  );
}

export async function handleLogTikTokCommand(env, chatId, trimmed) {
  // Format: /log_tt <views> <likes> [saves] <title>
  const raw = trimmed.replace(/^\/log_tt(@\S+)?\s*/i, "").trim();
  const m = raw.match(/^(\d+)\s+(\d+)(?:\s+(\d+))?\s+(.+)$/);
  if (!m) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: "Формат команды:\n<code>/log_tt просмотры лайки сохранения Название ролика</code>\n\nПример:\n<code>/log_tt 5400 310 95 Название вашего ролика</code>",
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
      text: "🔄 Обновляю аналитику YouTube...",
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
  return false;
}
