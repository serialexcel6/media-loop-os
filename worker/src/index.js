/**
 * MediaLoop OS Mobile Hub — Cloudflare Worker (Telegram Webhook + D1 + GitHub Dispatch + 07:00 Morning Page)
 */

const WORKFLOW_FILE = "stage1-vertical-slice.yml";

async function tgApi(token, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    console.error(`[tg:${method}] error:`, JSON.stringify(data));
  }
  return data;
}

async function triggerVerticalSlice(env, { brand, topic, voice }) {
  if (!env.GH_DISPATCH_TOKEN) {
    return { ok: false, error: "GH_DISPATCH_TOKEN is not configured" };
  }
  const url = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/actions/workflows/${WORKFLOW_FILE}/dispatches`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "media-loop-os-hub",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ref: "main",
      inputs: {
        brand: brand || env.DEFAULT_BRAND || "channel-01-uk",
        topic,
        voice: voice || env.DEFAULT_VOICE || "Charon",
      },
    }),
  });
  if (res.status === 204) {
    return { ok: true };
  }
  const text = await res.text().catch(() => "");
  return { ok: false, error: `GitHub HTTP ${res.status}: ${text.slice(0, 200)}` };
}

function makeJobId() {
  return new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);
}

async function buildMorningPage(env) {
  const counts = await env.DB.prepare(
    `SELECT status, COUNT(*) AS cnt FROM jobs WHERE created_at >= datetime('now', '-24 hours') GROUP BY status`
  ).all();

  const pending = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM jobs WHERE status IN ('queued', 'pending_approval')`
  ).first();

  const openAlerts = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM interruptions WHERE resolved = 0`
  ).first();

  const recent = await env.DB.prepare(
    `SELECT job_id, brand_slug, topic, status FROM jobs ORDER BY created_at DESC LIMIT 5`
  ).all();

  const statusMap = Object.fromEntries((counts.results || []).map((r) => [r.status, r.cnt]));
  const lines = [
    "☀️ MediaLoop OS — Morning Page (07:00)",
    "",
    `• За 24ч: queued=${statusMap.queued || 0} | approved=${statusMap.approved || 0} | skipped=${statusMap.skipped || 0}`,
    `• Ждут решения: ${pending?.cnt || 0}`,
    `• Активных Loop Interruptions: ${openAlerts?.cnt || 0}`,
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

async function handleCommand(env, chatId, text) {
  const trimmed = text.trim();

  if (trimmed === "/start" || trimmed === "/help") {
    const help = [
      "🎛 MediaLoop OS Mobile Hub подключён.",
      "",
      "Команды:",
      "/new <тема> — запустить генерацию ролика и получить превью сюда",
      "/status — последние задачи и статус очереди",
      "/morning — показать Morning Page прямо сейчас",
    ].join("\n");
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", { chat_id: chatId, text: help });
    return;
  }

  if (trimmed === "/status" || trimmed === "/morning") {
    const summary = await buildMorningPage(env);
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", { chat_id: chatId, text: summary });
    return;
  }

  if (trimmed.startsWith("/new")) {
    const topic = trimmed.replace(/^\/new(@\S+)?\s*/i, "").trim();
    if (!topic) {
      await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: chatId,
        text: "Напиши тему после команды, например:\n/new Чому мозок саботує нові звички",
      });
      return;
    }

    const jobId = makeJobId();
    const brand = env.DEFAULT_BRAND || "channel-01-uk";
    const voice = env.DEFAULT_VOICE || "Charon";

    await env.DB.prepare(
      `INSERT INTO jobs (job_id, brand_slug, topic, voice, status) VALUES (?, ?, ?, ?, 'queued')`
    )
      .bind(jobId, brand, topic, voice)
      .run();

    const dispatch = await triggerVerticalSlice(env, { brand, topic, voice });
    if (!dispatch.ok) {
      await env.DB.prepare(`UPDATE jobs SET status = 'failed', updated_at = datetime('now') WHERE job_id = ?`)
        .bind(jobId)
        .run();
      await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: chatId,
        text: `⚠️ Не удалось запустить GitHub Actions:\n${dispatch.error}`,
      });
      return;
    }

    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: `🚀 Запустил пайплайн (${brand})\nТема: ${topic}\nJob: ${jobId}\n\nВидео прилетит сюда примерно через 40–60 секунд.`,
    });
    return;
  }

  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: "Неизвестная команда. Нажми /help или отправь /new <тема>.",
  });
}

async function handleCallback(env, callbackQuery) {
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

  const existing = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();

  if (action === "approve" || action === "skip") {
    const newStatus = action === "approve" ? "approved" : "skipped";
    if (existing) {
      await env.DB.prepare(`UPDATE jobs SET status = ?, updated_at = datetime('now') WHERE job_id = ?`)
        .bind(newStatus, jobId)
        .run();
    } else {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO jobs (job_id, brand_slug, topic, voice, status) VALUES (?, ?, ?, ?, ?)`
      )
        .bind(jobId, env.DEFAULT_BRAND || "channel-01-uk", "Manual Actions run", env.DEFAULT_VOICE || "Charon", newStatus)
        .run();
    }

    await env.DB.prepare(`INSERT INTO approvals (job_id, action, actor_chat_id) VALUES (?, ?, ?)`)
      .bind(jobId, action, chatId)
      .run();

    const badge = action === "approve" ? "✅ APPROVED" : "❌ SKIPPED";
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: `${badge} (${jobId})`,
    });

    await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: callbackQuery.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });

    const note =
      action === "approve"
        ? `✅ Job ${jobId} утверждён и записан в D1 (готов к публикации в Stage 2).`
        : `❌ Job ${jobId} пропущен и записан в D1.`;
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", { chat_id: chatId, text: note });
    return;
  }

  if (action === "regen") {
    const topic = existing?.topic || "Чому мозок уникає важливих рішень і як це зламати за 2 хвилини";
    const brand = existing?.brand_slug || env.DEFAULT_BRAND || "channel-01-uk";
    const voice = existing?.voice || env.DEFAULT_VOICE || "Charon";

    await env.DB.prepare(`INSERT INTO approvals (job_id, action, actor_chat_id) VALUES (?, 'regen', ?)`)
      .bind(jobId, chatId)
      .run();

    const dispatch = await triggerVerticalSlice(env, { brand, topic, voice });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: dispatch.ok ? "🔄 Перезапускаю генерацию..." : "⚠️ Ошибка запуска",
    });

    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: dispatch.ok
        ? `🔄 Перезапустил ролик по теме:\n${topic}`
        : `⚠️ Не удалось перезапустить: ${dispatch.error}`,
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true, service: "media-loop-os-hub" });
    }

    if (request.method === "POST" && url.pathname === "/telegram/webhook") {
      const secretHeader = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
      if (!env.TELEGRAM_WEBHOOK_SECRET || secretHeader !== env.TELEGRAM_WEBHOOK_SECRET) {
        return new Response("Forbidden", { status: 403 });
      }

      const update = await request.json().catch(() => null);
      if (!update) {
        return Response.json({ ok: true });
      }

      if (update.callback_query) {
        await handleCallback(env, update.callback_query);
        return Response.json({ ok: true });
      }

      if (update.message?.text) {
        const chatId = String(update.message.chat?.id || "");
        if (chatId === String(env.TELEGRAM_CHAT_ID)) {
          await handleCommand(env, chatId, update.message.text);
        }
      }
      return Response.json({ ok: true });
    }

    return new Response("Not Found", { status: 404 });
  },

  async scheduled(_event, env) {
    const summary = await buildMorningPage(env);
    const today = new Date().toISOString().slice(0, 10);
    await env.DB.prepare(`INSERT INTO morning_pages (digest_date, summary_text) VALUES (?, ?)`)
      .bind(today, summary)
      .run();
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: String(env.TELEGRAM_CHAT_ID),
      text: summary,
    });
  },
};
