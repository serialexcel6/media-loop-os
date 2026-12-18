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


const MAIN_REPLY_KEYBOARD = {
  keyboard: [
    [{ text: "🎬 Новый ролик" }, { text: "📋 Статус" }],
    [{ text: "📊 Лимиты" }, { text: "☀️ Morning Page" }],
    [{ text: "📁 Папки и музыка" }, { text: "❓ Помощь" }],
  ],
  resize_keyboard: true,
  is_persistent: true,
};

const BOT_MENU_COMMANDS = [
  { command: "new", description: "Создать ролик: /new <тема>" },
  { command: "status", description: "Статус очереди и последние задачи" },
  { command: "limits", description: "Лимиты и квоты всех сервисов" },
  { command: "morning", description: "Показать Morning Page сейчас" },
  { command: "help", description: "Меню и список команд" },
];

/**
 * LIMITS REGISTRY — PERMANENT RULE:
 * Whenever a new platform, API, storage, or render module is added to MediaLoop OS,
 * add its quota/limits and live D1 counters here so "📊 Лимиты" stays 100% up to date.
 */
function makeBar(remaining, total, slots = 6) {
  const ratio = total > 0 ? Math.max(0, Math.min(1, remaining / total)) : 1;
  const filled = Math.round(ratio * slots);
  const color = ratio >= 0.5 ? "🟩" : ratio >= 0.2 ? "🟨" : "🟥";
  return color.repeat(filled) + "⬜".repeat(slots - filled);
}

async function buildLimitsReport(env) {
  const todayJobsRow = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM jobs WHERE date(created_at) = date('now')`
  ).first();
  const todayPubRow = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM jobs WHERE date(updated_at) = date('now') AND status = 'published'`
  ).first();

  const todayJobs = Number(todayJobsRow?.cnt || 0);
  const todayPub = Number(todayPubRow?.cnt || 0);

  const ytTotal = 6;
  const ytLeft = Math.max(0, ytTotal - todayPub);
  const ytPct = Math.round((ytLeft / ytTotal) * 100);

  const ttsTotal = 100;
  const ttsLeft = Math.max(0, ttsTotal - todayJobs);
  const ttsPct = Math.round((ttsLeft / ttsTotal) * 100);

  const brainTotal = 1000;
  const brainLeft = Math.max(0, brainTotal - todayJobs * 2);
  const brainPct = Math.round((brainLeft / brainTotal) * 100);

  return [
    "📊 <b>Лимиты на сегодня (остаток)</b>",
    "",
    `YouTube:    ${makeBar(ytLeft, ytTotal)} <b>${ytLeft}/${ytTotal}</b> шт (${ytPct}%)`,
    `Gemini TTS: ${makeBar(ttsLeft, ttsTotal)} <b>~${ttsLeft}/${ttsTotal}</b> шт (${ttsPct}%)`,
    `Gemini AI:  ${makeBar(brainLeft, brainTotal)} <b>${brainPct}%</b>`,
    `Cloudflare: 🟩🟩🟩🟩🟩🟩 <b>99%</b>`,
    `Drive:      🟩🟩🟩🟩🟩🟩 <b>2 ТБ</b>`,
    `GitHub:     🟩🟩🟩🟩🟩🟩 <b>∞</b>`,
    `FFmpeg:     🟩🟩🟩🟩🟩🟩 <b>∞ ($0)</b>`,
  ].join("\n");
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

  if (trimmed === "/start" || trimmed === "/help" || trimmed === "❓ Помощь") {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "setMyCommands", { commands: BOT_MENU_COMMANDS });
    const help = [
      "🎛 <b>MediaLoop OS — Пульт управления</b>",
      "",
      "Используй кнопки меню внизу или команды:",
      "• <code>/new тема</code> — сгенерировать ролик (озвучка + музыка + субтитры + Drive)",
      "• <code>/status</code> — очередь и последние задачи",
      "• <code>/limits</code> — квоты и лимиты всех сервисов",
      "• <code>/morning</code> — сводка Morning Page",
    ].join("\n");
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: help,
      parse_mode: "HTML",
      reply_markup: MAIN_REPLY_KEYBOARD,
    });
    return;
  }

  if (trimmed === "🎬 Новый ролик") {
    const msg = [
      "🎬 <b>Запуск нового ролика</b>",
      "",
      "Напиши команду с темой, например:",
      "<code>/new Чому мозок саботує нові звички</code>",
      "",
      "Или выбери быстрый тест кнопкой ниже:",
    ].join("\n");
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: msg,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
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
      `• <a href="https://drive.google.com/drive/my-drive">🎵 Музыка и медиа (Google Drive → MediaLoop-OS/03-SOURCES/music/)</a>`,
      `• <a href="https://github.com/${owner}/${repo}/actions">⚙️ GitHub Actions (логи и запуски)</a>`,
      `• <a href="https://drive.google.com/drive/my-drive">☁️ Google Drive (MediaLoop-OS/)</a>`,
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

  if (trimmed === "/status" || trimmed === "/morning" || trimmed === "📋 Статус" || trimmed === "☀️ Morning Page") {
    const summary = await buildMorningPage(env);
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: summary,
      reply_markup: {
        inline_keyboard: [[{ text: "📊 Лимиты", callback_data: "show_limits:open" }]],
      },
    });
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
      mode: "pitch",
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
      text: `🧠 Готовлю короткий питч (${brand})\nТема: ${topic}\nJob: ${jobId}\n\nПришлю суть и ценность ролика через ~15 секунд.`,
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

  if (action === "quick_new") {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: "🚀 Запускаю тестовый ролик...",
    });
    await handleCommand(env, chatId, "/new Чому мозок уникає важливих рішень і як це зламати за 2 хвилини");
    return;
  }

  if (action === "show_limits") {
    const report = await buildLimitsReport(env);
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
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
    return;
  }

  if (action === "render_job" || action === "repitch" || action === "remix_music") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    const brand = existingJob?.brand_slug || env.DEFAULT_BRAND || "channel-01-uk";
    const topic = existingJob?.topic || "психологія";
    const voice = existingJob?.voice || env.DEFAULT_VOICE || "Charon";
    const modeMap = { render_job: "render", repitch: "pitch", remix_music: "remix_music" };
    const nextMode = modeMap[action];

    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand,
      topic,
      voice,
      job_id: jobId,
      mode: nextMode,
    });
    const labels = {
      render_job: ["🎬 Запускаю рендер!", `🎬 Питч утверждён! Делаю озвучку, музыку и рендер (Job: ${jobId}) — превью будет через ~50–70 сек.`],
      repitch: ["🔄 Ищу другой угол...", `🔄 Готовлю другой заход по теме «${topic}» (~15 сек)...`],
      remix_music: ["🎵 Меняю музыку...", `🎵 Пересобираю ролик с другим треком с Google Диска без пересчёта голоса (Job: ${jobId}, ~25 сек)...`],
    };
    const [toast, msgText] = labels[action];
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: dispatch.ok ? toast : "⚠️ Ошибка запуска",
    });
    if (dispatch.ok && action === "render_job") {
      await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: callbackQuery.message.message_id,
        reply_markup: { inline_keyboard: [] },
      });
    }
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: dispatch.ok ? msgText : `⚠️ Не удалось запустить: ${dispatch.error}`,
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
        text: `🚀 Запустил публикацию оригинала (Job: ${jobId}) → Telegram-канал, YouTube Shorts и TikTok Publish Kit (ссылка на Drive + SEO/музыка)...`,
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
