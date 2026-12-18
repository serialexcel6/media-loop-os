/**
 * MediaLoop OS Mobile Hub — Cloudflare Worker (Stage 2.2 Complete)
 * Telegram Webhook + D1 API + GitHub Dispatch + Selective Platform Retry + 07:00 Morning Page
 */

const RENDER_WORKFLOW = "stage1-vertical-slice.yml";
const PUBLISH_WORKFLOW = "stage2-publish.yml";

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

async function dispatchWorkflow(env, workflowFile, inputs) {
  if (!env.GH_DISPATCH_TOKEN) {
    return { ok: false, error: "GH_DISPATCH_TOKEN is not configured" };
  }
  const url = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/actions/workflows/${workflowFile}/dispatches`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "media-loop-os-hub",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ref: "main", inputs }),
  });
  if (res.status === 204) {
    return { ok: true };
  }
  const text = await res.text().catch(() => "");
  return { ok: false, error: `GitHub HTTP ${res.status}: ${text.slice(0, 200)}` };
}

function makeJobId() {
  return new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function cleanPublicCaption(rawCaption) {
  if (!rawCaption) return "";
  let cleaned = rawCaption.replace(/\n\n⚙️[^\n]*$/m, "").trim();
  cleaned = cleaned.replace(/^🎬\s*\[[^\]]+\]\s*/, "").trim();
  return cleaned;
}

function formatTikTokKitHtml(jobId, script) {
  const seo = (script.tiktok_seo_caption || script.caption || "").trim();
  const hashtags = (script.tiktok_hashtags || script.hashtags || []).join(" ").trim();
  const copyBlock = [seo, hashtags].filter(Boolean).join("\n\n");
  const music = script.tiktok_music || {};
  const track = music.track || "Спокойный инструментальный фон";
  const mood = music.mood || "спокойный, интеллектуальный";
  const vol = music.volume_pct || "5-8%";

  return (
    `📱 <b>TikTok Publish Kit</b> (Job: <code>${escapeHtml(jobId)}</code>)\n\n` +
    `<b>1. Описание + 5 хэштегов</b> <i>(нажми на блок, чтобы скопировать)</i>:\n` +
    `<pre>${escapeHtml(copyBlock)}</pre>\n\n` +
    `<b>2. 🎵 Музыка для TikTok:</b>\n` +
    `• Трек: <code>${escapeHtml(track)}</code>\n` +
    `• Настроение: ${escapeHtml(mood)}\n` +
    `• Громкость под голос: ${escapeHtml(vol)}`
  );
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
    `• За 24ч: published=${statusMap.published || 0} | approved=${statusMap.approved || 0} | skipped=${statusMap.skipped || 0}`,
    `• Ждут решения: ${pending?.cnt || 0}`,
    `• Активных Loop Interruptions: ${openAlerts?.cnt || 0}`,
    `• Telegram-канал: ${env.TG_CHANNEL_ID ? env.TG_CHANNEL_ID : "не подключён"}`,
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
      "/new <тема> — сгенерировать ролик + SEO/музыку и получить превью сюда",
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

    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand,
      topic,
      voice,
      job_id: jobId,
    });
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
      text: `🚀 Запустил пайплайн (${brand})\nТема: ${topic}\nJob: ${jobId}\n\nПревью прилетит сюда примерно через 50–70 секунд.`,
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

  // Selective platform retry buttons: retry_yt, retry_tg, retry_tt
  const retryMap = { retry_yt: "youtube", retry_tg: "telegram", retry_tt: "tiktok" };
  if (action in retryMap) {
    const onlyTarget = retryMap[action];
    const dispatch = await dispatchWorkflow(env, PUBLISH_WORKFLOW, {
      job_id: jobId,
      only: onlyTarget,
    });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: dispatch.ok ? `🔁 Повторяю ${onlyTarget}...` : "⚠️ Ошибка запуска",
    });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: dispatch.ok
        ? `🔁 Запустил повторную публикацию только для **${onlyTarget}** (Job: ${jobId})...`
        : `⚠️ Не удалось запустить повтор для ${onlyTarget}: ${dispatch.error}`,
    });
    return;
  }

  const existing = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();

  if (action === "approve") {
    const script = existing?.script_json ? JSON.parse(existing.script_json) : {};
    const videoMeta = existing?.video_meta_json ? JSON.parse(existing.video_meta_json) : {};
    const hasDriveMaster = Boolean(videoMeta.drive_file_id);

    await env.DB.prepare(`INSERT INTO approvals (job_id, action, actor_chat_id) VALUES (?, 'approve', ?)`)
      .bind(jobId, chatId)
      .run();

    // Path A: Uncompressed Google Drive master exists -> dispatch Stage 2.2 Publisher
    if (hasDriveMaster) {
      const dispatch = await dispatchWorkflow(env, PUBLISH_WORKFLOW, {
        job_id: jobId,
        only: "all",
      });
      if (!dispatch.ok) {
        await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
          callback_query_id: callbackQuery.id,
          text: "⚠️ Ошибка запуска публикации",
        });
        await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
          chat_id: chatId,
          text: `⚠️ Не удалось запустить публикацию:\n${dispatch.error}`,
        });
        return;
      }

      await env.DB.prepare(`UPDATE jobs SET status = 'publishing', updated_at = datetime('now') WHERE job_id = ?`)
        .bind(jobId)
        .run();
      await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
        callback_query_id: callbackQuery.id,
        text: "🚀 Публикую оригинал!",
      });
      await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: callbackQuery.message.message_id,
        reply_markup: { inline_keyboard: [] },
      });
      await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: chatId,
        text: `🚀 Запустил публикацию оригинала (Job: ${jobId}) → Telegram-канал, YouTube Shorts и TikTok Publish Kit (файлом без сжатия)...`,
      });
      return;
    }

    // Path B: Fallback if no Drive master metadata found in D1
    const channelId = (env.TG_CHANNEL_ID || "").trim();
    const videoFileId = callbackQuery.message?.video?.file_id || "";
    const tgCaption = (script.telegram_caption || cleanPublicCaption(callbackQuery.message?.caption || "")).trim();

    let finalStatus = "approved";
    if (channelId && videoFileId) {
      const pubResp = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendVideo", {
        chat_id: channelId,
        video: videoFileId,
        caption: tgCaption,
        supports_streaming: true,
      });
      if (!pubResp.ok) {
        await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
          callback_query_id: callbackQuery.id,
          text: "⚠️ Ошибка публикации в канал",
        });
        await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
          chat_id: chatId,
          text: `⚠️ Не удалось опубликовать в ${channelId}: ${pubResp.description || "error"}`,
        });
        return;
      }
      finalStatus = "published";
    }

    if (existing) {
      await env.DB.prepare(`UPDATE jobs SET status = ?, updated_at = datetime('now') WHERE job_id = ?`)
        .bind(finalStatus, jobId)
        .run();
    } else {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO jobs (job_id, brand_slug, topic, voice, status) VALUES (?, ?, ?, ?, ?)`
      )
        .bind(jobId, env.DEFAULT_BRAND || "channel-01-uk", "Manual Actions run", env.DEFAULT_VOICE || "Charon", finalStatus)
        .run();
    }

    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: finalStatus === "published" ? "🚀 Опубликовано в канал!" : "✅ Approved",
    });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: callbackQuery.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: formatTikTokKitHtml(jobId, Object.keys(script).length ? script : { caption: tgCaption }),
      parse_mode: "HTML",
    });
    return;
  }

  if (action === "skip") {
    if (existing) {
      await env.DB.prepare(`UPDATE jobs SET status = 'skipped', updated_at = datetime('now') WHERE job_id = ?`)
        .bind(jobId)
        .run();
    } else {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO jobs (job_id, brand_slug, topic, voice, status) VALUES (?, ?, ?, ?, 'skipped')`
      )
        .bind(jobId, env.DEFAULT_BRAND || "channel-01-uk", "Manual Actions run", env.DEFAULT_VOICE || "Charon")
        .run();
    }
    await env.DB.prepare(`INSERT INTO approvals (job_id, action, actor_chat_id) VALUES (?, 'skip', ?)`)
      .bind(jobId, chatId)
      .run();

    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: `❌ SKIPPED (${jobId})`,
    });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: callbackQuery.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: `❌ Job ${jobId} пропущен и записан в D1.`,
    });
    return;
  }

  if (action === "regen") {
    const topic = existing?.topic || "Чому мозок уникає важливих рішень і як це зламати за 2 хвилини";
    const brand = existing?.brand_slug || env.DEFAULT_BRAND || "channel-01-uk";
    const voice = existing?.voice || env.DEFAULT_VOICE || "Charon";
    const newJobId = makeJobId();

    await env.DB.prepare(`INSERT INTO approvals (job_id, action, actor_chat_id) VALUES (?, 'regen', ?)`)
      .bind(jobId, chatId)
      .run();
    await env.DB.prepare(
      `INSERT INTO jobs (job_id, brand_slug, topic, voice, status) VALUES (?, ?, ?, ?, 'queued')`
    )
      .bind(newJobId, brand, topic, voice)
      .run();

    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand,
      topic,
      voice,
      job_id: newJobId,
    });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: dispatch.ok ? "🔄 Перезапускаю генерацию..." : "⚠️ Ошибка запуска",
    });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: dispatch.ok
        ? `🔄 Перезапустил ролик по теме:\n${topic}\nJob: ${newJobId}`
        : `⚠️ Не удалось перезапустить: ${dispatch.error}`,
    });
  }
}

function isAuthorizedInternal(request, env) {
  const hdr = request.headers.get("X-Worker-Secret") || "";
  return Boolean(env.WORKER_API_SECRET && hdr === env.WORKER_API_SECRET);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true, service: "media-loop-os-hub" });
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
          body.voice || "Charon",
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
