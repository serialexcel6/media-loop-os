/**
 * MediaLoop OS — Limits Registry, Morning Page & YouTube Privacy Settings
 */

import { escapeHtml, sendText, tgApi } from "./telegram.js";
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
    if (val === "public") return "public";
    if (val === "manual" || val === "off") return "manual";
    return "unlisted";
  } catch {
    return "unlisted";
  }
}

export async function setYoutubePrivacy(env, mode) {
  const raw = String(mode || "").trim().toLowerCase();
  const clean = raw === "public" ? "public" : (raw === "manual" || raw === "off" ? "manual" : "unlisted");
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('youtube_privacy', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(clean).run();
  return clean;
}

function formatYtModeLabel(mode) {
  if (mode === "public") return "🌍 Боевой (public — видят все)";
  if (mode === "manual") return "🛑 Отключён автопостинг (вручную + напоминание за 5 мин)";
  return "🔒 Тест (unlisted — доступ по ссылке)";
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

function _trimWord(str, maxLen = 52) {
  const s = String(str || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen);
  const sp = cut.lastIndexOf(" ");
  return (sp > 20 ? cut.slice(0, sp) : cut) + "…";
}

export async function buildMorningPage(env) {
  const activeBrand = await getActiveBrand(env);
  const counts = await env.DB.prepare(
    `SELECT status, COUNT(*) AS cnt FROM jobs WHERE created_at >= datetime('now', '-24 hours') AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '') GROUP BY status`
  ).bind(activeBrand).all();

  const pending = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM jobs WHERE status IN ('queued', 'pending_pitch', 'pending_approval', 'waiting_flow_assets') AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '')`
  ).bind(activeBrand).first();

  const schedRow = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'scheduled' AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '')`
  ).bind(activeBrand).first();

  const vaultRow = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'vaulted' AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '')`
  ).bind(activeBrand).first();

  const ideaRow = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'idea' AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '')`
  ).bind(activeBrand).first();

  const recent = await env.DB.prepare(
    `SELECT job_id, topic, status FROM jobs
     WHERE status NOT IN ('deleted', 'archived', 'skipped', 'rejected')
       AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '')
     ORDER BY updated_at DESC LIMIT 5`
  ).bind(activeBrand).all();

  const analyticsLine = await getAnalyticsBriefLine(env, activeBrand);
  const statusMap = Object.fromEntries((counts.results || []).map((r) => [r.status, r.cnt]));

  const statusIcons = {
    published: "✅",
    scheduled: "⏰",
    vaulted: "📦",
    idea: "💡",
    pending_approval: "👀",
    pending_pitch: "📝",
    signal_pitch: "📡",
    queued: "⏳",
    waiting_flow_assets: "🔥",
  };

  const lines = [
    `📊 <b>MediaLoop OS v5.0.4 — Статус</b>`,
    `• Канал: <code>${escapeHtml(activeBrand)}</code> | Telegram: ${env.TG_CHANNEL_ID ? escapeHtml(String(env.TG_CHANNEL_ID)) : "не подключён"}`,
    `• За 24ч: опубликовано <b>${statusMap.published || 0}</b> • пропущено <b>${statusMap.skipped || 0}</b>`,
    `• Очередь: <b>${schedRow?.cnt || 0}</b> | Готовые: <b>${vaultRow?.cnt || 0}</b> | Идеи: <b>${ideaRow?.cnt || 0}</b>`,
    `• Ждут решения: <b>${pending?.cnt || 0}</b>`,
    analyticsLine,
  ];

  if (recent.results && recent.results.length > 0) {
    lines.push("", "<b>Активные задачи:</b>");
    for (const row of recent.results) {
      const ico = statusIcons[row.status] || "•";
      lines.push(`${ico} ${escapeHtml(_trimWord(row.topic, 54))}`);
    }
  } else {
    lines.push("", "<i>Активных хвостов нет — воронка чистая.</i>");
  }

  return lines.join("\n");
}

export async function handleYtModeCommand(env, chatId, trimmed) {
  const arg = trimmed.replace(/^\/yt_mode\s*/i, "").trim().toLowerCase();
  if (arg === "public" || arg === "unlisted" || arg === "manual" || arg === "off") {
    const saved = await setYoutubePrivacy(env, arg);
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `✅ Режим YouTube обновлён: ${formatYtModeLabel(saved)}`);
    return;
  }
  const cur = await getYoutubePrivacy(env);
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `🎬 Режим публикации YouTube Shorts\nСейчас: ${formatYtModeLabel(cur)}\n\nВыбери режим:`,
    reply_markup: {
      inline_keyboard: [
        [
          { text: "🔒 Тест (Unlisted)", callback_data: "yt_mode_set:unlisted" },
          { text: "🌍 Боевой (Public)", callback_data: "yt_mode_set:public" },
        ],
        [
          { text: "🛑 Отключить автопостинг (Вручную)", callback_data: "yt_mode_set:manual" },
        ],
      ],
    },
  });
}

export async function handleYtModeCallback(env, chatId, cb, modeArg) {
  const saved = await setYoutubePrivacy(env, modeArg);
  const toast =
    saved === "manual"
      ? "🛑 YouTube: Вручную"
      : saved === "public"
        ? "🌍 YouTube: Public"
        : "🔒 YouTube: Unlisted";
  await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: toast,
  });
  const text = `✅ Режим YouTube обновлён: ${formatYtModeLabel(saved)}`;
  if (cb?.message?.message_id) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageText", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      text,
    });
  } else {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, text);
  }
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

export function formatTtModeLabel(mode) {
  if (mode === "manual" || mode === "off") {
    return "🛑 Отключён автопостинг (вручную + напоминание за 5 мин)";
  }
  return "📥 Черновики (автозагрузка в TikTok Inbox + подпись)";
}

export async function handleTtModeCommand(env, chatId, trimmed) {
  const arg = trimmed.replace(/^\/tt_mode\s*/i, "").trim().toLowerCase();
  if (arg === "inbox" || arg === "manual" || arg === "off") {
    const saved = await setTikTokPublishMode(env, arg);
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `✅ Режим TikTok обновлён: ${formatTtModeLabel(saved)}`);
    return;
  }
  const cur = await getTikTokPublishMode(env);
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `🎵 Режим публикации TikTok\nСейчас: ${formatTtModeLabel(cur)}\n\nВыбери режим:`,
    reply_markup: {
      inline_keyboard: [
        [
          { text: "📥 Черновики (Inbox)", callback_data: "tt_mode_set:inbox" },
        ],
        [
          { text: "🛑 Отключить автопостинг (Вручную)", callback_data: "tt_mode_set:manual" },
        ],
      ],
    },
  });
}

export async function handleTtModeCallback(env, chatId, cb, modeArg) {
  const saved = await setTikTokPublishMode(env, modeArg);
  await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: saved === "inbox" ? "📥 TikTok: Черновики" : "🛑 TikTok: Вручную",
  });
  const text = `✅ Режим TikTok обновлён: ${formatTtModeLabel(saved)}`;
  if (cb?.message?.message_id) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageText", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      text,
    });
  } else {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, text);
  }
}
