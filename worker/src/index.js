/**
 * MediaLoop OS Mobile Hub — Cloudflare Worker Entry Point (Stage 3.1 Brand-Agnostic)
 * Routes HTTP API, Private Brand Cartridges API, Telegram Webhook, Commands, Callbacks, Signals, and Dual Cron.
 */

import { BOT_MENU_COMMANDS, MAIN_REPLY_KEYBOARD, UPDATE_WORKFLOW, dispatchWorkflow, sendText, tgApi } from "./telegram.js";
import {
  buildLimitsReport,
  buildMorningPage,
  getYoutubePrivacy,
  handleLimitsCallback,
  handleYtModeCallback,
  handleYtModeCommand,
} from "./reports.js";
import { handleNewCommand, handlePitchAndRenderCallback } from "./pitch.js";
import {
  handleFixSceneCommand,
  handleFixTextCommand,
  handleFixVoiceCommand,
  handleScheduleCommand,
  handleVaultCallback,
  runScheduledPublications,
  sendTrashList,
  sendVaultList,
} from "./vault.js";
import { handleSignalsCallback, handleSignalsCommand, sendDailySignals } from "./signals.js";
import {
  handleAddCompetitorCommand,
  handleCompetitorsCallback,
  handleCompetitorsCommand,
  handleDelCompetitorCommand,
  listCompetitors,
  upsertCompetitorScan,
} from "./competitors.js";
import { getUiLang, handleLangCallback, handleLangCommand, t } from "./i18n.js";
import {
  getTopAnalyticsVideos,
  handleAnalyticsCallback,
  handleAnalyticsCommand,
  handleLogTikTokCommand,
  handleSyncAnalyticsCommand,
  upsertAnalytics,
} from "./analytics.js";
import {
  getActiveBrand,
  getBrandProfile,
  handleBrandCallback,
  handleBrandCommand,
  handleSyncBrandsCommand,
  listBrands,
  upsertSyncedBrands,
} from "./brands.js";

async function handleCommand(env, ctx, chatId, text) {
  const trimmed = text.trim();

  if (trimmed === "🙈 Скрыть меню") {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: "Меню скрыто. Чтобы вернуть кнопки — нажми <b>≡ Меню → /menu</b> внизу слева.",
      parse_mode: "HTML",
      reply_markup: { remove_keyboard: true },
    });
    return;
  }

  if (trimmed === "/start" || trimmed === "/help" || trimmed === "/menu" || trimmed === "❓ Помощь") {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "setMyCommands", { commands: BOT_MENU_COMMANDS });
    const active = await getActiveBrand(env);
    const help = [
      "🎛 <b>MediaLoop OS — Пульт управления</b>",
      `Активный канал: <code>${active}</code>`,
      "",
      "Команды:",
      "• <code>/signals</code> — 📡 найти 3 свежие темы дня",
      "• <code>/new тема</code> — питч + выбор формата (T1–T5)",
      "• <code>/brand</code> — 🎛 сменить канал / проверить синхронизацию",
      "• <code>/sync_brands</code> — 🔄 обновить каналы из Google Drive",
      "• <code>/analytics</code> — 📈 analytics & top videos",
      "• <code>/competitors</code> — 🕵️ competitor Outlier Intelligence",
      "• <code>/update_os</code> — ⬆️ 1-click OS update from Google Drive",
      "• <code>/lang</code> — 🌐 UI language (en / uk / ru)",
      "• <code>/status</code> | <code>/limits</code> | <code>/yt_mode</code>",
    ].join("\n");
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: help,
      parse_mode: "HTML",
      reply_markup: MAIN_REPLY_KEYBOARD,
    });
    return;
  }

  if (trimmed.startsWith("/brand")) {
    await handleBrandCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/sync_brands")) {
    await handleSyncBrandsCommand(env, chatId);
    return;
  }

  if (trimmed === "📈 Аналитика" || trimmed.startsWith("/analytics")) {
    await handleAnalyticsCommand(env, chatId);
    return;
  }

  if (trimmed.startsWith("/sync_analytics")) {
    await handleSyncAnalyticsCommand(env, chatId);
    return;
  }

  if (trimmed.startsWith("/log_tt")) {
    await handleLogTikTokCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed === "🕵️ Конкуренты" || trimmed === "🕵️ Competitors" || trimmed.startsWith("/competitors")) {
    await handleCompetitorsCommand(env, chatId);
    return;
  }

  if (trimmed.startsWith("/add_comp")) {
    await handleAddCompetitorCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/del_comp")) {
    await handleDelCompetitorCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/lang")) {
    await handleLangCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/update_os")) {
    const lang = await getUiLang(env);
    const disp = await dispatchWorkflow(env, UPDATE_WORKFLOW, { filename: "", deploy_worker: true });
    if (!disp.ok) {
      await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⚠️ ${t(lang, "update_failed")}: ${disp.error}`);
      return;
    }
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⬆️ ${t(lang, "update_started")}`);
    return;
  }

  if (trimmed === "📡 Темы дня" || trimmed.startsWith("/signals")) {
    await handleSignalsCommand(env, ctx, chatId, trimmed === "📡 Темы дня" ? "/signals 3" : trimmed);
    return;
  }

  if (trimmed === "🎬 Новый ролик") {
    const active = await getActiveBrand(env);
    const msg = [
      `🎬 <b>Запуск нового контента</b> (<code>${active}</code>)`,
      "",
      "Напиши команду с темой:",
      "<code>/new твоя тема ролика</code>",
      "",
      "Или нажми «📡 Темы дня», чтобы подобрать 3 свежие идеи под активный канал.",
    ].join("\n");
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: msg,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [{ text: "📡 Найти 3 свежие темы дня", callback_data: "discover_signals:3" }],
          [{ text: "🎛 Сменить канал (/brand)", callback_data: "open_brand:menu" }],
        ],
      },
    });
    return;
  }

  if (trimmed === "📁 Папки и музыка") {
    const owner = env.GITHUB_OWNER || "serialexcel6";
    const repo = env.GITHUB_REPO || "media-loop-os";
    const active = await getActiveBrand(env);
    const msg = [
      `📁 <b>Папки проекта</b> (<code>${active}</code>)`,
      "",
      `• <a href="https://drive.google.com/drive/my-drive">🎛 Паспорт и дизайн: PROJECTS/${active}/01-BRAND/</a>`,
      `• <a href="https://drive.google.com/drive/my-drive">🎵 Музыка канала: PROJECTS/${active}/04-MUSIC/</a>`,
      `• <a href="https://drive.google.com/drive/my-drive">🔥 T5 Flow Inbox: PROJECTS/${active}/05-FLOW-INBOX/</a>`,
      `• <a href="https://labs.google/flow">🎬 Google Flow Studio (Nano Banana / Veo 3.1)</a>`,
      `• <a href="https://github.com/${owner}/${repo}/actions">⚙️ GitHub Actions (логи и запуски)</a>`,
      "",
      "<i>Структура Drive: _SYSTEM/ (backups, shared-music, archive) и PROJECTS/&lt;канал&gt;/ (01-BRAND..05-FLOW-INBOX).</i>",
    ].join("\n");
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: msg,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
    return;
  }

  if (trimmed === "/limits" || trimmed === "📊 Лимиты") {
    const report = await buildLimitsReport(env);
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: report,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: "🔄 Обновить лимиты", callback_data: "show_limits:refresh" }]],
      },
    });
    return;
  }

  if (trimmed === "/vault" || trimmed === "📦 Хранилище") {
    await sendVaultList(env, chatId);
    return;
  }

  if (trimmed === "/trash" || trimmed === "🗑 Мусорка") {
    await sendTrashList(env, chatId);
    return;
  }

  if (trimmed.startsWith("/yt_mode")) {
    await handleYtModeCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/schedule")) {
    await handleScheduleCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed === "/status" || trimmed === "/morning" || trimmed === "📋 Статус" || trimmed === "☀️ Morning Page") {
    const summary = await buildMorningPage(env);
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: summary,
      reply_markup: {
        inline_keyboard: [
          [
            { text: "📡 3 свежие темы", callback_data: "discover_signals:3" },
            { text: "📊 Лимиты", callback_data: "show_limits:open" },
          ],
          [
            { text: "🕵️ Конкуренты", callback_data: "comp_open:dashboard" },
            { text: "⬆️ Обновить OS (Drive)", callback_data: "os_update:run" },
          ],
        ],
      },
    });
    return;
  }

  if (trimmed.startsWith("/fix_voice")) {
    await handleFixVoiceCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/fix_scene")) {
    await handleFixSceneCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/fix")) {
    await handleFixTextCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/new")) {
    await handleNewCommand(env, ctx, chatId, trimmed);
    return;
  }

  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: "Неизвестная команда. Нажми /help, /brand, /signals или отправь /new <тема>.",
  });
}

async function handleCallback(env, ctx, callbackQuery) {
  const chatId = String(callbackQuery.message?.chat?.id || "");
  if (chatId !== String(env.TELEGRAM_CHAT_ID)) {
    return;
  }

  const data = String(callbackQuery.data || "");
  const [action, jobId] = data.split(":");
  if (!action || !jobId) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: "Некорректная кнопка",
    });
    return;
  }

  if (action === "open_brand") {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callbackQuery.id, text: "Каналы" });
    await handleBrandCommand(env, chatId, "/brand");
    return;
  }

  if (await handleBrandCallback(env, chatId, callbackQuery, action, jobId)) {
    return;
  }

  if (await handleAnalyticsCallback(env, chatId, callbackQuery, action, jobId)) {
    return;
  }

  if (await handleCompetitorsCallback(env, chatId, callbackQuery, action, jobId)) {
    return;
  }

  if (await handleLangCallback(env, chatId, callbackQuery, action, jobId)) {
    return;
  }

  if (action === "os_update") {
    const lang = await getUiLang(env);
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callbackQuery.id, text: "⬆️ Updating..." });
    const disp = await dispatchWorkflow(env, UPDATE_WORKFLOW, { filename: "", deploy_worker: true });
    if (!disp.ok) {
      await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⚠️ ${t(lang, "update_failed")}: ${disp.error}`);
      return;
    }
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⬆️ ${t(lang, "update_started")}`);
    return;
  }

  if (action === "discover_signals") {
    await handleSignalsCallback(env, ctx, chatId, callbackQuery, jobId);
    return;
  }

  if (action === "show_limits") {
    await handleLimitsCallback(env, chatId, callbackQuery);
    return;
  }

  if (action === "yt_mode_set") {
    await handleYtModeCallback(env, chatId, callbackQuery, jobId);
    return;
  }

  if (await handleVaultCallback(env, chatId, callbackQuery, action, jobId)) {
    return;
  }

  await handlePitchAndRenderCallback(env, ctx, chatId, callbackQuery, action, jobId);
}

function isAuthorizedInternal(request, env) {
  const hdr = request.headers.get("X-Worker-Secret") || "";
  return Boolean(env.WORKER_API_SECRET && hdr === env.WORKER_API_SECRET);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true, service: "media-loop-os-hub", stage: "4.1" });
    }

    if (request.method === "GET" && url.pathname === "/api/settings/youtube_privacy") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const ytMode = await getYoutubePrivacy(env);
      return Response.json({ ok: true, youtube_privacy: ytMode });
    }

    if (request.method === "GET" && url.pathname === "/api/brands") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const active = await getActiveBrand(env);
      const brands = await listBrands(env);
      return Response.json({ ok: true, active_brand: active, brands });
    }

    if (request.method === "POST" && url.pathname === "/api/brands/sync") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json();
      const count = await upsertSyncedBrands(env, body.brands || []);
      return Response.json({ ok: true, synced: count });
    }

    if (request.method === "POST" && url.pathname === "/api/analytics/sync") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json();
      const res = await upsertAnalytics(env, body);
      return Response.json(res);
    }

    if (request.method === "GET" && url.pathname === "/api/competitors") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const brand = url.searchParams.get("brand") || (await getActiveBrand(env));
      const competitors = await listCompetitors(env, brand);
      return Response.json({ ok: true, brand_slug: brand, competitors });
    }

    if (request.method === "POST" && url.pathname === "/api/competitors/sync") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json();
      const res = await upsertCompetitorScan(env, body);
      return Response.json(res);
    }

    if (request.method === "GET" && url.pathname === "/api/analytics/top") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const brand = url.searchParams.get("brand") || (await getActiveBrand(env));
      const videos = await getTopAnalyticsVideos(env, brand, 15);
      return Response.json({ ok: true, brand_slug: brand, videos });
    }

    const brandMatch = url.pathname.match(/^\/api\/brands\/([a-zA-Z0-9_-]+)$/);
    if (brandMatch && request.method === "GET") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const profile = await getBrandProfile(env, brandMatch[1]);
      return Response.json({ ok: true, brand: profile });
    }

    if (url.pathname === "/api/jobs/register" && request.method === "POST") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json();
      await env.DB.prepare(
        `INSERT INTO jobs (job_id, brand_slug, topic, voice, status, telegram_message_id, script_json, video_meta_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(job_id) DO UPDATE SET
           status = excluded.status,
           telegram_message_id = excluded.telegram_message_id,
           script_json = excluded.script_json,
           video_meta_json = excluded.video_meta_json,
           updated_at = datetime('now')`
      )
        .bind(
          body.job_id,
          body.brand_slug || (await getActiveBrand(env)),
          body.topic || "",
          body.voice || "Algenib",
          body.status || "pending_approval",
          body.telegram_message_id || null,
          JSON.stringify(body.script || {}),
          JSON.stringify(body.video_meta || {})
        )
        .run();
      return Response.json({ ok: true, job_id: body.job_id });
    }

    const jobMatch = url.pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)$/);
    if (jobMatch && request.method === "GET") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const row = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobMatch[1]).first();
      if (!row) return new Response("Not Found", { status: 404 });
      return Response.json(row);
    }

    const statusMatch = url.pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/status$/);
    if (statusMatch && request.method === "POST") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json();
      await env.DB.prepare(`UPDATE jobs SET status = ?, updated_at = datetime('now') WHERE job_id = ?`)
        .bind(body.status || "published", statusMatch[1])
        .run();
      return Response.json({ ok: true });
    }

    if (request.method === "POST" && url.pathname === "/telegram/webhook") {
      const secretHeader = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
      if (!env.TELEGRAM_WEBHOOK_SECRET || secretHeader !== env.TELEGRAM_WEBHOOK_SECRET) {
        return new Response("Forbidden", { status: 403 });
      }

      const update = await request.json().catch(() => null);
      if (!update) return Response.json({ ok: true });

      if (update.callback_query) {
        await handleCallback(env, ctx, update.callback_query);
        return Response.json({ ok: true });
      }

      if (update.message?.text) {
        const chatId = String(update.message.chat?.id || "");
        if (chatId === String(env.TELEGRAM_CHAT_ID)) {
          await handleCommand(env, ctx, chatId, update.message.text);
        }
      }
      return Response.json({ ok: true });
    }

    return new Response("Not Found", { status: 404 });
  },

  async scheduled(event, env) {
    await runScheduledPublications(env);
    if (event?.cron && event.cron !== "0 5 * * *") {
      return;
    }
    const summary = await buildMorningPage(env);
    const today = new Date().toISOString().slice(0, 10);
    await env.DB.prepare(`INSERT INTO morning_pages (digest_date, summary_text) VALUES (?, ?)`)
      .bind(today, summary)
      .run();
    const chatId = String(env.TELEGRAM_CHAT_ID);
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: summary,
      reply_markup: {
        inline_keyboard: [[
          { text: "📈 Аналитика", callback_data: "analytics_open:dashboard" },
          { text: "🔄 Ещё 3 свежие темы", callback_data: "discover_signals:3" },
        ]],
      },
    });
    await sendDailySignals(env, chatId, 3);
  },
};
