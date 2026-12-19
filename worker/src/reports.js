/**
 * MediaLoop OS — Limits Registry, Morning Page & YouTube Privacy Settings
 */

import { sendText, tgApi } from "./telegram.js";
import { getActiveBrand } from "./brands.js";
import { getAnalyticsBriefLine } from "./analytics.js";

/**
 * LIMITS REGISTRY — PERMANENT RULE:
 * Whenever a new platform, API, storage, or render tier is added to MediaLoop OS,
 * add its quota/limits and live D1 counters here so "📊 Лимиты" stays 100% up to date.
 */
export function makeBar(remaining, total, slots = 6) {
  const ratio = total > 0 ? Math.max(0, Math.min(1, remaining / total)) : 1;
  const filled = Math.round(ratio * slots);
  const color = ratio >= 0.5 ? "🟩" : ratio >= 0.2 ? "🟨" : "🟥";
  return color.repeat(filled) + "⬜".repeat(slots - filled);
}

export async function getYoutubePrivacy(env) {
  try {
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'youtube_privacy'`).first();
    const val = String(row?.value || "").trim().toLowerCase();
    return val === "public" ? "public" : "unlisted";
  } catch {
    return "unlisted";
  }
}

export async function setYoutubePrivacy(env, mode) {
  const clean = String(mode || "").trim().toLowerCase() === "public" ? "public" : "unlisted";
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('youtube_privacy', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(clean).run();
  return clean;
}

export async function buildLimitsReport(env) {
  const todayRows = await env.DB.prepare(
    `SELECT status, video_meta_json FROM jobs WHERE date(created_at) = date('now') OR date(updated_at) = date('now')`
  ).all();

  let todayJobs = 0;
  let todayPub = 0;
  let todayTts = 0;
  let todayFluxScenes = 0;

  for (const row of todayRows.results || []) {
    todayJobs += 1;
    let meta = {};
    try {
      meta = row.video_meta_json ? JSON.parse(row.video_meta_json) : {};
    } catch (_) {}
    const tier = String(meta.tier || "t3").toLowerCase();
    if (row.status === "published" && tier !== "t2") {
      todayPub += 1;
    }
    if (Number(meta.tts_calls || 0) > 0) {
      todayTts += Number(meta.tts_calls);
    } else if (meta.duration && tier !== "t1" && tier !== "t2") {
      todayTts += 1;
    }
    if (Number(meta.flux_calls || 0) > 0) {
      todayFluxScenes += Number(meta.flux_calls);
    } else if (tier !== "t5") {
      todayFluxScenes += Number(meta.scene_count || 0);
    }
  }

  const ytTotal = 6;
  const ytLeft = Math.max(0, ytTotal - todayPub);
  const ytPct = Math.round((ytLeft / ytTotal) * 100);

  const ttsTotal = 100;
  const ttsLeft = Math.max(0, ttsTotal - todayTts);
  const ttsPct = Math.round((ttsLeft / ttsTotal) * 100);

  const brainTotal = 1000;
  const brainLeft = Math.max(0, brainTotal - todayJobs * 2);
  const brainPct = Math.round((brainLeft / brainTotal) * 100);

  // Cloudflare Workers AI Free Tier: 10,000 Neurons/day (~60 Neurons per 4-step FLUX image)
  const cfAiTotal = 10000;
  const cfAiLeft = Math.max(0, cfAiTotal - todayFluxScenes * 60);
  const cfAiPct = Math.round((cfAiLeft / cfAiTotal) * 100);

  return [
    "📊 <b>Лимиты на сегодня (остаток)</b>",
    "",
    `YouTube:    ${makeBar(ytLeft, ytTotal)} <b>${ytLeft}/${ytTotal}</b> шт (${ytPct}%)`,
    `Gemini TTS: ${makeBar(ttsLeft, ttsTotal)} <b>~${ttsLeft}/${ttsTotal}</b> шт (${ttsPct}%)`,
    `Gemini AI:  ${makeBar(brainLeft, brainTotal)} <b>${brainPct}%</b>`,
    `CF AI FLUX: ${makeBar(cfAiLeft, cfAiTotal)} <b>${(cfAiLeft / 1000).toFixed(1)}K/10K</b> (${cfAiPct}%)`,
    `Flow (T5):  🟩🟩🟩🟩🟩🟩 <b>50/д + 1000/м</b>`,
    `Drive:      🟩🟩🟩🟩🟩🟩 <b>2 ТБ</b>`,
    `GitHub/FF:  🟩🟩🟩🟩🟩🟩 <b>∞ ($0)</b>`,
  ].join("\n");
}

export async function buildMorningPage(env) {
  const counts = await env.DB.prepare(
    `SELECT status, COUNT(*) AS cnt FROM jobs WHERE created_at >= datetime('now', '-24 hours') GROUP BY status`
  ).all();

  const pending = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM jobs WHERE status IN ('queued', 'pending_pitch', 'pending_approval', 'waiting_flow_assets')`
  ).first();

  const openAlerts = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM interruptions WHERE resolved = 0`
  ).first();

  const recent = await env.DB.prepare(
    `SELECT job_id, brand_slug, topic, status FROM jobs ORDER BY created_at DESC LIMIT 5`
  ).all();

  const activeBrand = await getActiveBrand(env);
  const analyticsLine = await getAnalyticsBriefLine(env, activeBrand);
  const statusMap = Object.fromEntries((counts.results || []).map((r) => [r.status, r.cnt]));
  const lines = [
    "☀️ MediaLoop OS — Morning Page (07:00)",
    "",
    `• За 24ч: published=${statusMap.published || 0} | approved=${statusMap.approved || 0} | skipped=${statusMap.skipped || 0}`,
    `• Ждут решения: ${pending?.cnt || 0}`,
    `• Активных Loop Interruptions: ${openAlerts?.cnt || 0}`,
    `• Telegram-канал: ${env.TG_CHANNEL_ID ? env.TG_CHANNEL_ID : "не подключён"}`,
    analyticsLine,
  ];

  if (recent.results && recent.results.length > 0) {
    lines.push("", "Последние задачи:");
    for (const row of recent.results) {
      lines.push(`- [${row.status}] ${row.brand_slug}: ${String(row.topic).slice(0, 48)}`);
    }
  } else {
    lines.push("", "Пока нет задач в базе. Отправь: /new <тема ролика>");
  }

  return lines.join("\n");
}

export async function handleYtModeCommand(env, chatId, trimmed) {
  const arg = trimmed.replace(/^\/yt_mode\s*/i, "").trim().toLowerCase();
  if (arg === "public" || arg === "unlisted") {
    const saved = await setYoutubePrivacy(env, arg);
    const label = saved === "public" ? "🌍 Боевой (public — видят все)" : "🔒 Тест (unlisted — доступ по ссылке)";
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `✅ Режим YouTube обновлён: ${label}`);
    return;
  }
  const cur = await getYoutubePrivacy(env);
  const curLabel = cur === "public" ? "🌍 Боевой (public — видят все)" : "🔒 Тест (unlisted — доступ по ссылке)";
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `🎬 Режим публикации YouTube Shorts\nСейчас: ${curLabel}\n\nВыбери режим:`,
    reply_markup: {
      inline_keyboard: [[
        { text: "🔒 Тест (Unlisted)", callback_data: "yt_mode_set:unlisted" },
        { text: "🌍 Боевой (Public)", callback_data: "yt_mode_set:public" },
      ]],
    },
  });
}

export async function handleYtModeCallback(env, chatId, cb, modeArg) {
  const saved = await setYoutubePrivacy(env, modeArg);
  const label = saved === "public" ? "🌍 Боевой (public — видят все)" : "🔒 Тест (unlisted — доступ по ссылке)";
  await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: `YouTube: ${saved}`,
  });
  await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `✅ Режим YouTube обновлён: ${label}`);
}

export async function handleLimitsCallback(env, chatId, cb) {
  const report = await buildLimitsReport(env);
  await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: "📊 Лимиты обновлены",
  });
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: report,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[{ text: "🔄 Обновить лимиты", callback_data: "show_limits:refresh" }]],
    },
  });
}

export async function getTikTokPublishMode(env) {
  try {
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'tiktok_publish_mode'`).first();
    const val = String(row?.value || "").trim().toLowerCase();
    return val === "manual" || val === "off" ? "manual" : "inbox";
  } catch {
    return "inbox";
  }
}

export async function setTikTokPublishMode(env, mode) {
  const raw = String(mode || "").trim().toLowerCase();
  const clean = raw === "manual" || raw === "off" ? "manual" : "inbox";
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('tiktok_publish_mode', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(clean).run();
  return clean;
}

export async function handleTtModeCommand(env, chatId, trimmed) {
  const arg = trimmed.replace(/^\/tt_mode\s*/i, "").trim().toLowerCase();
  if (arg === "inbox" || arg === "manual" || arg === "off") {
    const saved = await setTikTokPublishMode(env, arg);
    const label = saved === "inbox"
      ? "📥 Черновики (автозагрузка в TikTok Inbox + подпись)"
      : "📎 Вручную (ссылка на Drive + подпись/хэштеги)";
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `✅ Режим TikTok обновлён: ${label}`);
    return;
  }
  const cur = await getTikTokPublishMode(env);
  const curLabel = cur === "inbox"
    ? "📥 Черновики (автозагрузка в TikTok Inbox + подпись)"
    : "📎 Вручную (ссылка на Drive + подпись/хэштеги)";
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `🎵 Режим публикации TikTok\nСейчас: ${curLabel}\n\nВыбери режим:`,
    reply_markup: {
      inline_keyboard: [[
        { text: "📥 Черновики (Inbox)", callback_data: "tt_mode_set:inbox" },
        { text: "📎 Вручную (Drive + SEO)", callback_data: "tt_mode_set:manual" },
      ]],
    },
  });
}

export async function handleTtModeCallback(env, chatId, cb, modeArg) {
  const saved = await setTikTokPublishMode(env, modeArg);
  const label = saved === "inbox"
    ? "📥 Черновики (автозагрузка в TikTok Inbox + подпись)"
    : "📎 Вручную (ссылка на Drive + подпись/хэштеги)";
  await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: saved === "inbox" ? "📥 TikTok: Черновики" : "📎 TikTok: Вручную",
  });
  await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageText", {
    chat_id: chatId,
    message_id: cb.message.message_id,
    text: `✅ Режим TikTok обновлён: ${label}`,
  });
}
