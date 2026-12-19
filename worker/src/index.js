/**
 * MediaLoop OS Mobile Hub — Cloudflare Worker Entry Point (Stage 3.0)
 * Routes HTTP API, Telegram Webhook, Commands, Callbacks, Signals, and Dual Cron.
 */

import { BOT_MENU_COMMANDS, MAIN_REPLY_KEYBOARD, tgApi } from "./telegram.js";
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
    const help = [
      "🎛 <b>MediaLoop OS — Пульт управления</b>",
      "",
      "Используй кнопки меню внизу или команды:",
      "• <code>/signals</code> — 📡 найти 3 свежие темы дня с кнопками запуска",
      "• <code>/new тема</code> — исследование + питч + выбор формата (T1–T5)",
      "• <code>/status</code> — очередь и последние задачи",
      "• <code>/limits</code> — квоты и лимиты всех сервисов",
      "• <code>/morning</code> — сводка Morning Page",
      "• <code>/yt_mode</code> — режим публикации YouTube (unlisted / public)",
    ].join("\n");
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: help,
      parse_mode: "HTML",
      reply_markup: MAIN_REPLY_KEYBOARD,
    });
    return;
  }

  if (trimmed === "📡 Темы дня" || trimmed.startsWith("/signals")) {
    await handleSignalsCommand(env, ctx, chatId, trimmed === "📡 Темы дня" ? "/signals 3" : trimmed);
    return;
  }

  if (trimmed === "🎬 Новый ролик") {
    const msg = [
      "🎬 <b>Запуск нового контента</b>",
      "",
      "Напиши команду с темой, например:",
      "<code>/new Чому мозок саботує нові звички</code>",
      "",
      "Или нажми «📡 Темы дня», чтобы получить 3 свежие идеи с опорой на исследования.",
    ].join("\n");
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: msg,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [{ text: "📡 Найти 3 свежие темы дня", callback_data: "discover_signals:3" }],
          [{ text: "⚡ Быстрый тест (психология)", callback_data: "quick_new:default" }],
        ],
      },
    });
    return;
  }

  if (trimmed === "📁 Папки и музыка") {
    const owner = env.GITHUB_OWNER || "serialexcel6";
    const repo = env.GITHUB_REPO || "media-loop-os";
    const msg = [
      "📁 <b>Быстрые ссылки и папки проекта</b>",
      "",
      `• <a href="https://drive.google.com/drive/my-drive">🎵 Музыка (Drive → MediaLoop-OS/03-SOURCES/music/)</a>`,
      `• <a href="https://drive.google.com/drive/my-drive">🔥 T5 Flow Inbox (Drive → MediaLoop-OS/03-SOURCES/flow-inbox/)</a>`,
      `• <a href="https://labs.google/flow">🎬 Google Flow Studio (Nano Banana / Veo 3.1)</a>`,
      `• <a href="https://github.com/${owner}/${repo}/actions">⚙️ GitHub Actions (логи и запуски)</a>`,
      "",
      "<i>Структура на Диске: 01-BACKUPS, 02-MEDIA-MASTERS, 03-SOURCES, 04-DOCUMENTS, 05-ARCHIVE.</i>",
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
    text: "Неизвестная команда. Нажми /help, /signals или отправь /new <тема>.",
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

  if (action === "discover_signals") {
    await handleSignalsCallback(env, ctx, chatId, callbackQuery, jobId);
    return;
  }

  if (action === "quick_new") {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: "🧠 Запускаю анализ темы...",
    });
    await handleCommand(env, ctx, chatId, "/new Чому мозок уникає важливих рішень і як це зламати за 2 хвилини");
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
      return Response.json({ ok: true, service: "media-loop-os-hub", stage: "3.0" });
    }

    if (request.method === "GET" && url.pathname === "/api/settings/youtube_privacy") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const ytMode = await getYoutubePrivacy(env);
      return Response.json({ ok: true, youtube_privacy: ytMode });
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
          body.brand_slug || "channel-01-uk",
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
    // Only send the daily Morning Page + 3 Autonomous Signals on the 05:00 UTC (07:00 Kyiv) cron trigger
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
        inline_keyboard: [[{ text: "🔄 Ещё 3 свежие темы", callback_data: "discover_signals:3" }]],
      },
    });
    // Stage 3: Autonomous daily trend discovery (3 deduplicated topic cards with 1-tap T1–T5 launch)
    await sendDailySignals(env, chatId, 3);
  },
};
