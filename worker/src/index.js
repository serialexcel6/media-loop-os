function nowIso() {
  return new Date().toISOString();
}

/**
 * MediaLoop OS Mobile Hub — Cloudflare Worker (Stage 2.4)
 * Fast Research-Backed Pitch (Gemini + Google Search) + T1–T5 Selector + D1 API + Morning Page
 */

const RENDER_WORKFLOW = "stage1-vertical-slice.yml";
const PUBLISH_WORKFLOW = "stage2-publish.yml";
const GEMINI_PITCH_MODELS = ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-flash-latest"];

async function sendText(token, chatId, text) {
  return tgApi(token, "sendMessage", { chat_id: chatId, text });
}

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

function parseJsonBlock(rawText) {
  let text = String(rawText || "").trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) {
    text = text.slice(start, end + 1);
  }
  return JSON.parse(text);
}

function formatPitchCardHtml(jobId, brand, pitch) {
  const title = String(pitch.title || "Untitled").trim();
  const summary = String(pitch.pitch_summary || "").trim();
  const value = String(pitch.viewer_value || "").trim();
  const research = String(pitch.research_basis || "").trim();
  const hook = String(pitch.hook || "").trim();
  const points = Array.isArray(pitch.key_points)
    ? pitch.key_points.map((p) => String(p || "").trim()).filter(Boolean).slice(0, 5)
    : [];

  const parts = [`🎯 <b>${escapeHtml(title)}</b>`];
  if (summary) parts.push(`📌 <b>О чём:</b> ${escapeHtml(summary)}`);
  if (value) parts.push(`💡 <b>Ценность:</b> ${escapeHtml(value)}`);
  if (research) parts.push(`🔬 <b>Опора:</b> ${escapeHtml(research)}`);
  if (points.length) {
    parts.push(`📋 <b>Тезисы:</b>\n${points.map((p) => `• ${escapeHtml(p)}`).join("\n")}`);
  }
  if (hook) parts.push(`🎣 <b>Хук:</b> <i>${escapeHtml(hook)}</i>`);
  parts.push(`<code>[${escapeHtml(brand)} • Job: ${escapeHtml(jobId)}]</code>\nВыбери формат производства:`);
  return parts.join("\n\n");
}

function buildPitchKeyboard(jobId) {
  return {
    inline_keyboard: [
      [
        { text: "🖼 T1 Карточка", callback_data: `tier_t1:${jobId}` },
        { text: "🎠 T2 Карусель", callback_data: `tier_t2:${jobId}` },
      ],
      [
        { text: "🎬 T3 Авто-видео", callback_data: `tier_t3:${jobId}` },
        { text: "🎞 T4 Про-монтаж", callback_data: `tier_t4:${jobId}` },
      ],
      [
        { text: "🔥 T5 Google Flow", callback_data: `tier_t5:${jobId}` },
        { text: "🔄 Угол", callback_data: `repitch:${jobId}` },
        { text: "❌", callback_data: `skip:${jobId}` },
      ],
    ],
  };
}

async function callGeminiPitch(apiKey, brand, topic, isRepitch = false) {
  const lang = brand.endsWith("-uk") ? "Ukrainian (uk)" : "English (en)";
  const angleNote = isRepitch
    ? "IMPORTANT: Propose a FRESH, non-obvious, contrarian psychological angle DIFFERENT from generic advice."
    : "Propose a sharp, intellectual, non-clickbait psychological angle.";

  const prompt = [
    `You are the Research & Editorial Brain of MediaLoop OS for an intellectual psychology brand (${brand}).`,
    `Content language: ${lang}.`,
    `Topic: "${topic}"`,
    angleNote,
    "",
    "Ground the pitch in a REAL psychological mechanism, cognitive effect, or peer-reviewed concept (NEVER invent studies or fake numbers).",
    "Return ONLY valid JSON (no markdown commentary) with this exact schema:",
    "{",
    `  "title": "Compelling short title in ${lang} (max 52 chars)",`,
    `  "pitch_summary": "1-2 crisp sentences in ${lang} explaining the exact angle of this piece",`,
    `  "viewer_value": "1 specific, concrete takeaway or practical tool the viewer gets in ${lang} (never generic fluff)",`,
    `  "research_basis": "1-2 sentences in ${lang} naming the real psychological mechanism, cognitive effect, or study backing this topic",`,
    `  "key_points": ["Short point 1 (max 9 words)", "Point 2", "Point 3", "Point 4", "Point 5"],`,
    `  "hook": "Opening 2-second tension/paradox hook in ${lang}",`,
    `  "music_mood": "dark | calm | tension"`,
    "}",
  ].join("\n");

  const attempts = [
    { model: "gemini-3.8-flash", useSearch: true },
    { model: "gemini-flash-latest", useSearch: true },
    { model: "gemini-flash-latest", useSearch: false },
    { model: "gemini-3.5-flash-lite", useSearch: false },
  ];
  let lastErr = "";

  for (const { model, useSearch } of attempts) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
    const payload = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: isRepitch ? 0.85 : 0.6 },
    };
    if (useSearch) {
      payload.tools = [{ google_search: {} }];
    } else {
      payload.generationConfig.responseMimeType = "application/json";
    }
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(14000),
      });
      if (!res.ok) {
        lastErr = `${model} HTTP ${res.status}`;
        continue;
      }
      const data = await res.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const rawText = parts.map((p) => p.text || "").join("").trim();
      if (!rawText) {
        lastErr = `${model} empty response`;
        continue;
      }
      const parsed = parseJsonBlock(rawText);
      if (parsed && parsed.title && parsed.viewer_value) {
        parsed._worker_pitch = true;
        parsed._model = model;
        parsed._has_live_research = useSearch;
        return { pitch: parsed, error: "" };
      }
      lastErr = `${model} missing fields`;
    } catch (err) {
      lastErr = `${model}: ${String(err).slice(0, 120)}`;
      console.error(`[pitch:${model}] search=${useSearch} error:`, lastErr);
    }
  }
  return { pitch: null, error: lastErr || "Gemini timeout" };
}

async function runFastWorkerPitch(env, chatId, jobId, brand, topic, voice, isRepitch = false) {
  try {
    const { pitch, error } = await callGeminiPitch(env.GEMINI_API_KEY, brand, topic, isRepitch);
    if (!pitch) {
      await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: chatId,
        text: `⏳ Gemini в Worker не ответил быстро (${error}) — переключил питч на резервный GitHub Actions (Job: ${jobId})...`,
      });
      if (action === "remix_music" && existingJob) {
      let meta = {};
      try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
      meta.keep_same_track = false;
      await env.DB.prepare(`UPDATE jobs SET video_meta_json = ?, updated_at = ? WHERE job_id = ?`)
        .bind(JSON.stringify(meta), nowIso(), jobId).run();
    }

    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
        brand,
        topic,
        voice,
        job_id: jobId,
        mode: "pitch",
        tier: "t3",
      });
      if (!dispatch.ok) {
        await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
          chat_id: chatId,
          text: `⚠️ Не удалось подготовить питч: ${dispatch.error}`,
        });
      }
      return;
    }

    const tgResp = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: formatPitchCardHtml(jobId, brand, pitch),
      parse_mode: "HTML",
      reply_markup: buildPitchKeyboard(jobId),
    });
    const msgId = tgResp?.result?.message_id || null;

    await env.DB.prepare(
      `INSERT INTO jobs (job_id, brand_slug, topic, voice, status, telegram_message_id, script_json, video_meta_json, updated_at)
       VALUES (?, ?, ?, ?, 'pending_pitch', ?, ?, '{}', datetime('now'))
       ON CONFLICT(job_id) DO UPDATE SET
         status = 'pending_pitch',
         telegram_message_id = excluded.telegram_message_id,
         script_json = excluded.script_json,
         updated_at = datetime('now')`
    )
      .bind(jobId, brand, topic, voice, msgId, JSON.stringify(pitch))
      .run();
  } catch (fatal) {
    console.error("[runFastWorkerPitch] fatal:", String(fatal));
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: `⚠️ Ошибка при подготовке питча (Job: ${jobId}): ${String(fatal).slice(0, 200)}`,
    });
  }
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
    [{ text: "🎬 Новый ролик" }, { text: "📦 Хранилище" }],
    [{ text: "🗑 Мусорка" }, { text: "📋 Статус" }],
    [{ text: "📊 Лимиты" }, { text: "📁 Папки и музыка" }],
    [{ text: "☀️ Morning Page" }, { text: "🙈 Скрыть меню" }],
  ],
  resize_keyboard: true,
  is_persistent: false,
};

const BOT_MENU_COMMANDS = [
  { command: "menu", description: "Открыть панель кнопок" },
  { command: "new", description: "Создать контент: /new <тема>" },
  { command: "vault", description: "📦 Хранилище отложенных роликов" },
  { command: "trash", description: "🗑 Мусорка (восстановить или удалить)" },
  { command: "status", description: "Статус очереди и последние задачи" },
  { command: "limits", description: "Лимиты и квоты всех сервисов" },
  { command: "morning", description: "Показать Morning Page сейчас" },
  { command: "help", description: "Помощь и список команд" },
];

/**
 * LIMITS REGISTRY — PERMANENT RULE:
 * Whenever a new platform, API, storage, or render tier is added to MediaLoop OS,
 * add its quota/limits and live D1 counters here so "📊 Лимиты" stays 100% up to date.
 */
function makeBar(remaining, total, slots = 6) {
  const ratio = total > 0 ? Math.max(0, Math.min(1, remaining / total)) : 1;
  const filled = Math.round(ratio * slots);
  const color = ratio >= 0.5 ? "🟩" : ratio >= 0.2 ? "🟨" : "🟥";
  return color.repeat(filled) + "⬜".repeat(slots - filled);
}

async function getYoutubePrivacy(env) {
  try {
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'youtube_privacy'`).first();
    const val = String(row?.value || "").trim().toLowerCase();
    return val === "public" ? "public" : "unlisted";
  } catch {
    return "unlisted";
  }
}

async function setYoutubePrivacy(env, mode) {
  const clean = String(mode || "").trim().toLowerCase() === "public" ? "public" : "unlisted";
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('youtube_privacy', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(clean).run();
  return clean;
}

async function buildLimitsReport(env) {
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

async function buildMorningPage(env) {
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


function formatKyivFromIso(isoStr) {
  try {
    const d = new Date(isoStr);
    const kyiv = new Date(d.getTime() + 2 * 3600 * 1000);
    return kyiv.toISOString().slice(0, 16).replace("T", " ") + " (Киев)";
  } catch {
    return isoStr || "";
  }
}

async function sendVaultList(env, chatId) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const rows = await env.DB.prepare(
    `SELECT * FROM jobs WHERE status IN ('vaulted', 'scheduled') ORDER BY updated_at DESC LIMIT 8`
  ).all();
  const list = rows?.results || [];
  if (!list.length) {
    await sendText(
      token,
      chatId,
      "📦 Хранилище пока пустое.\n\nЧтобы отложить готовый ролик на потом — нажми «📦 В хранилище» под любым превью."
    );
    return;
  }
  await sendText(token, chatId, `📦 Хранилище готовых роликов (${list.length}):`);
  for (const j of list) {
    let script = {};
    let meta = {};
    try { script = JSON.parse(j.script_json || "{}"); } catch {}
    try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
    const title = script.title || j.topic || j.job_id;
    const tier = String(meta.tier || "t4").toUpperCase();
    const schedLine =
      j.status === "scheduled" && meta.scheduled_utc
        ? `\n⏰ Запланировано: ${formatKyivFromIso(meta.scheduled_utc)}`
        : "";
    const driveLine = meta.drive_url ? `\n🔗 ${meta.drive_url}` : "";
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: `🎬 [${tier}] ${title}\nJob: ${j.job_id}${schedLine}${driveLine}`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: "🚀 Опубликовать", callback_data: `vault_publish:${j.job_id}` },
            { text: "⏰ Запланировать", callback_data: `vault_sched_menu:${j.job_id}` },
          ],
          [
            { text: "🗑 В мусорку", callback_data: `vault_trash:${j.job_id}` },
          ],
        ],
      },
    });
  }
}

async function sendTrashList(env, chatId) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const rows = await env.DB.prepare(
    `SELECT * FROM jobs WHERE status = 'skipped' ORDER BY updated_at DESC LIMIT 8`
  ).all();
  const list = rows?.results || [];
  if (!list.length) {
    await sendText(token, chatId, "🗑 Мусорка пуста.");
    return;
  }
  await sendText(token, chatId, `🗑 Мусорка — последние пропущенные ролики (${list.length}):`);
  for (const j of list) {
    let script = {};
    let meta = {};
    try { script = JSON.parse(j.script_json || "{}"); } catch {}
    try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
    const title = script.title || j.topic || j.job_id;
    const tier = String(meta.tier || "t4").toUpperCase();
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: `🗑 [${tier}] ${title}\nJob: ${j.job_id}`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: "♻️ В хранилище", callback_data: `trash_restore:${j.job_id}` },
            { text: "🔥 Убрать из списка", callback_data: `trash_purge:${j.job_id}` },
          ],
        ],
      },
    });
  }
}

async function runScheduledPublications(env) {
  const rows = await env.DB.prepare(
    `SELECT * FROM jobs WHERE status = 'scheduled' ORDER BY updated_at ASC LIMIT 10`
  ).all();
  const list = rows?.results || [];
  const nowMs = Date.now();
  for (const j of list) {
    let meta = {};
    try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
    if (!meta.scheduled_utc) continue;
    const targetMs = Date.parse(meta.scheduled_utc);
    if (Number.isNaN(targetMs) || targetMs > nowMs) continue;

    const dispatch = await dispatchWorkflow(env, PUBLISH_WORKFLOW, {
      job_id: j.job_id,
      brand: j.brand_slug || env.DEFAULT_BRAND || "channel-01-uk",
    });
    if (dispatch.ok) {
      await env.DB.prepare(`UPDATE jobs SET status = 'publishing', updated_at = datetime('now') WHERE job_id = ?`)
        .bind(j.job_id)
        .run();
      await sendText(
        env.TELEGRAM_BOT_TOKEN,
        String(env.TELEGRAM_CHAT_ID),
        `⏰ Авто-публикация по расписанию запущена (Job: ${j.job_id})!`
      );
    }
  }
}

async function handleCommand(env, ctx, chatId, text) {
  const token = env.TELEGRAM_BOT_TOKEN;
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
      "• <code>/new тема</code> — исследование + питч + выбор формата (T1–T5)",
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
      "🎬 <b>Запуск нового контента</b>",
      "",
      "Напиши команду с темой, например:",
      "<code>/new Чому мозок саботує нові звички</code>",
      "",
      "После питча выберешь формат: T1 Карточка, T2 Карусель, T3 Авто-видео, T4 Про-монтаж или T5 Google Flow.",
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
    return;
  }

  if (trimmed.startsWith("/schedule")) {
    const rest = trimmed.replace(/^\/schedule(@\S+)?\s*/i, "").trim();
    const m = rest.match(/^(\S+)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})$/);
    if (!m) {
      await sendText(
        token,
        chatId,
        "Формат планирования (по Киеву):\n/schedule <job_id> YYYY-MM-DD HH:MM\nПример: /schedule 20261218184828 2026-12-20 19:00"
      );
      return;
    }
    const [, targetJobId, dateStr, timeStr] = m;
    const job = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(targetJobId).first();
    if (!job) {
      await sendText(token, chatId, `Задача ${targetJobId} не найдена.`);
      return;
    }
    const utcMs = Date.parse(`${dateStr}T${timeStr}:00+02:00`);
    if (Number.isNaN(utcMs)) {
      await sendText(token, chatId, "Неверный формат даты/времени.");
      return;
    }
    let meta = {};
    try { meta = JSON.parse(job.video_meta_json || "{}"); } catch {}
    meta.scheduled_utc = new Date(utcMs).toISOString();
    await env.DB.prepare(
      `UPDATE jobs SET status = 'scheduled', video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
    ).bind(JSON.stringify(meta), targetJobId).run();
    await sendText(
      token,
      chatId,
      `⏰ Ролик ${targetJobId} запланирован на ${dateStr} ${timeStr} (Киев) и сохранён в Хранилище.`
    );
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

  if (trimmed.startsWith("/fix_voice")) {
    const rest = trimmed.replace(/^\/fix_voice(@\S+)?\s*/i, "").trim();
    if (!rest) {
      await sendText(
        token,
        chatId,
        [
          "🎙 Смена голоса без перегенерации сцен:",
          "",
          "Мужские (♂): Algenib (хриплый нуар), Orus (твёрдый), Enceladus (тихий ночной)",
          "Женские (♀): Kore (холодный сильный), Gacrux (зрелый спокойный), Despina (мягкий бархатный)",
          "",
          "Примеры:",
          "/fix_voice Algenib",
          "/fix_voice Kore медленно, холодно, с паузами",
          "/fix_voice мужчина",
          "/fix_voice женщина",
        ].join("\n")
      );
      return;
    }
    const parts = rest.split(/\s+/);
    let targetJobId = "";
    let voiceArg = "";
    let styleArg = "";
    if (/^\d{12,}$/.test(parts[0]) && parts.length >= 2) {
      targetJobId = parts[0].trim();
      voiceArg = parts[1].trim();
      styleArg = parts.slice(2).join(" ").trim();
    } else {
      voiceArg = parts[0].trim();
      styleArg = parts.slice(1).join(" ").trim();
    }
    const job = targetJobId
      ? await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(targetJobId).first()
      : await env.DB.prepare(
          `SELECT * FROM jobs WHERE status IN ('pending_approval', 'vaulted') ORDER BY updated_at DESC LIMIT 1`
        ).first();
    if (!job) {
      await sendText(token, chatId, targetJobId ? `Задача ${targetJobId} не найдена.` : "Нет активного превью на проверке для смены голоса.");
      return;
    }
    let meta = {};
    try { meta = JSON.parse(job.video_meta_json || "{}"); } catch {}
    meta.repair_voice_name = voiceArg;
    meta.repair_voice_style = styleArg;
    meta.repair_scene_idx = 0;
    await env.DB.prepare(
      `UPDATE jobs SET video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
    ).bind(JSON.stringify(meta), job.job_id).run();
    const styleNote = styleArg ? ` (${styleArg})` : "";
    await sendText(
      token,
      chatId,
      `🎙 Переозвучиваю ролик голосом «${voiceArg}»${styleNote} на тех же сценах из Drive (0% кредитов Flow/FLUX)...`
    );
    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      mode: "repair",
      tier: String(meta.tier || "t4"),
      job_id: job.job_id,
      topic: job.topic || "",
      brand: job.brand_slug || "channel-01-uk",
      voice: voiceArg,
    });
    if (!dispatch.ok) {
      await sendText(token, chatId, `⚠️ Не удалось запустить переозвучку: ${dispatch.error}`);
    }
    return;
  }

  if (trimmed.startsWith("/fix_scene")) {
    const rest = trimmed.replace(/^\/fix_scene(@\S+)?\s*/i, "").trim();
    const m = rest.match(/^(\d+)(?:\s+([\s\S]+))?$/);
    if (!m) {
      await sendText(token, chatId, "Формат: /fix_scene 4\nили с новым описанием:\n/fix_scene 4 dark moody hallway with amber light");
      return;
    }
    const sceneIdx = parseInt(m[1], 10);
    const customPrompt = (m[2] || "").trim();
    const job = await env.DB.prepare(
      `SELECT * FROM jobs WHERE status = 'pending_approval' ORDER BY updated_at DESC LIMIT 1`
    ).first();
    if (!job) {
      await sendText(token, chatId, "Нет активного превью на проверке для правки сцены.");
      return;
    }
    let script = {};
    let meta = {};
    try { script = JSON.parse(job.script_json || "{}"); } catch {}
    try { meta = JSON.parse(job.video_meta_json || "{}"); } catch {}
    const beats = Array.isArray(script.beats) ? script.beats : [];
    if (sceneIdx < 1 || sceneIdx > beats.length) {
      await sendText(token, chatId, `У этого ролика ${beats.length} сцен — укажи номер от 1 до ${beats.length}.`);
      return;
    }
    if (!meta.audio_file_id || !meta.scenes_folder_id) {
      await sendText(token, chatId, "⚠️ У этого ролика ещё нет сохранённой папки сцен на Drive (он создан до обновления). Используй 🔄 Перегенерировать.");
      return;
    }
    if (customPrompt) {
      script.beats[sceneIdx - 1].visual_prompt = customPrompt;
    }
    meta.repair_scene_idx = sceneIdx;
    await env.DB.prepare(
      `UPDATE jobs SET script_json = ?, video_meta_json = ?, updated_at = ? WHERE job_id = ?`
    ).bind(JSON.stringify(script), JSON.stringify(meta), nowIso(), job.job_id).run();

    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand: job.brand_slug || env.DEFAULT_BRAND || "channel-01-uk",
      topic: job.topic || "психологія",
      voice: job.voice || env.DEFAULT_VOICE || "Algenib",
      job_id: job.job_id,
      mode: "repair",
      tier: String(meta.tier || "t4"),
    });
    if (dispatch.ok) {
      await sendText(
        token,
        chatId,
        `🎨 Перерисовываю только сцену #${sceneIdx} (60 Neurons, голос и остальные сцены без изменений, Job: ${job.job_id})...`
      );
    } else {
      await sendText(token, chatId, `⚠️ Не удалось запустить правку сцены: ${dispatch.error}`);
    }
    return;
  }

  if (trimmed.startsWith("/fix")) {
    const rest = trimmed.replace(/^\/fix(@\S+)?\s*/i, "").trim();
    const sep = rest.includes("->") ? "->" : (rest.includes("=>") ? "=>" : "");
    if (!sep) {
      await sendText(token, chatId, "Формат замены слова в субтитрах:\n/fix недостапньо -> недостатньо");
      return;
    }
    const [oldStr, ...newParts] = rest.split(sep);
    const findTxt = oldStr.trim();
    const replTxt = newParts.join(sep).trim();
    if (!findTxt || !replTxt) {
      await sendText(token, chatId, "Укажи оба слова: /fix старое -> новое");
      return;
    }
    const job = await env.DB.prepare(
      `SELECT * FROM jobs WHERE status = 'pending_approval' ORDER BY updated_at DESC LIMIT 1`
    ).first();
    if (!job) {
      await sendText(token, chatId, "Нет активного превью на проверке для правки текста.");
      return;
    }
    let script = {};
    let meta = {};
    try { script = JSON.parse(job.script_json || "{}"); } catch {}
    try { meta = JSON.parse(job.video_meta_json || "{}"); } catch {}
    if (!meta.audio_file_id || !meta.scenes_folder_id) {
      await sendText(token, chatId, "⚠️ У этого ролика ещё нет сохранённой папки сцен на Drive (он создан до обновления). Используй 🔄 Перегенерировать.");
      return;
    }
    let count = 0;
    const replaceIn = (s) => {
      if (typeof s !== "string" || !s.includes(findTxt)) return s;
      const parts = s.split(findTxt);
      count += parts.length - 1;
      return parts.join(replTxt);
    };
    if (Array.isArray(script.beats)) {
      script.beats = script.beats.map((b) => ({
        ...b,
        narration: replaceIn(b.narration),
        on_screen_text: replaceIn(b.on_screen_text),
      }));
    }
    script.title = replaceIn(script.title);
    script.telegram_caption = replaceIn(script.telegram_caption);
    script.tiktok_seo_caption = replaceIn(script.tiktok_seo_caption);
    if (count === 0) {
      await sendText(token, chatId, `Не нашёл «${findTxt}» в тексте последнего ролика (Job: ${job.job_id}). Проверь точное написание.`);
      return;
    }
    meta.repair_scene_idx = 0;
    await env.DB.prepare(
      `UPDATE jobs SET script_json = ?, video_meta_json = ?, updated_at = ? WHERE job_id = ?`
    ).bind(JSON.stringify(script), JSON.stringify(meta), nowIso(), job.job_id).run();

    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand: job.brand_slug || env.DEFAULT_BRAND || "channel-01-uk",
      topic: job.topic || "психологія",
      voice: job.voice || env.DEFAULT_VOICE || "Algenib",
      job_id: job.job_id,
      mode: "repair",
      tier: String(meta.tier || "t4"),
    });
    if (dispatch.ok) {
      await sendText(
        token,
        chatId,
        `✏️ Заменил «${findTxt}» → «${replTxt}» (${count} шт.) и пересобираю монтаж с сохранённым голосом и сценами (0% лимитов AI, Job: ${job.job_id})...`
      );
    } else {
      await sendText(token, chatId, `⚠️ Не удалось запустить пересборку: ${dispatch.error}`);
    }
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
    const voice = env.DEFAULT_VOICE || "Algenib";

    await env.DB.prepare(
      `INSERT INTO jobs (job_id, brand_slug, topic, voice, status) VALUES (?, ?, ?, ?, 'queued')`
    )
      .bind(jobId, brand, topic, voice)
      .run();

    // Fast path: Research-backed pitch directly in Cloudflare Worker (~10-15s, no GitHub boot wait)
    if (env.GEMINI_API_KEY) {
      await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: chatId,
        text: `🧠 Анализирую тему и ищу опору в исследованиях (${brand})...\nТема: ${topic}\nJob: ${jobId}\n\nПитч с выбором формата (T1–T5) придёт через ~10–15 секунд.`,
      });
      ctx.waitUntil(runFastWorkerPitch(env, chatId, jobId, brand, topic, voice, false));
      return;
    }

    // Fallback path: GitHub Actions pitch if GEMINI_API_KEY is not synced to Worker yet
    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand,
      topic,
      voice,
      job_id: jobId,
      mode: "pitch",
      tier: "t3",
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
      text: `🧠 Готовлю питч через Actions (${brand})\nТема: ${topic}\nJob: ${jobId}`,
    });
    return;
  }

  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: "Неизвестная команда. Нажми /help или отправь /new <тема>.",
  });
}

async function handleCallback(env, ctx, callbackQuery) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const cb = callbackQuery;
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
      text: "🧠 Запускаю анализ темы...",
    });
    await handleCommand(env, ctx, chatId, "/new Чому мозок уникає важливих рішень і як це зламати за 2 хвилини");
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

  // Repitch: fast in Worker if GEMINI_API_KEY exists
  if (action === "repitch") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    const brand = existingJob?.brand_slug || env.DEFAULT_BRAND || "channel-01-uk";
    const topic = existingJob?.topic || "психологія";
    const voice = existingJob?.voice || env.DEFAULT_VOICE || "Algenib";

    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: "🔄 Ищу другой угол...",
    });
    if (env.GEMINI_API_KEY) {
      await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: chatId,
        text: `🔄 Ищу другой ракурс и исследование по теме «${topic}» (~10–15 сек)...`,
      });
      ctx.waitUntil(runFastWorkerPitch(env, chatId, jobId, brand, topic, voice, true));
      return;
    }
    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand,
      topic,
      voice,
      job_id: jobId,
      mode: "pitch",
      tier: "t3",
    });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: dispatch.ok ? `🔄 Готовлю другой заход по теме «${topic}»...` : `⚠️ Ошибка: ${dispatch.error}`,
    });
    return;
  }

  // Tier selection & render triggers
  const tierActions = {
    tier_t1: {
      mode: "render",
      tier: "t1",
      toast: "🖼 Запускаю T1 Карточку!",
      msg: `🖼 Питч утверждён (T1 Карточка 8–10с + музыка, Job: ${jobId}) — собираю превью...`,
      clearButtons: true,
    },
    tier_t2: {
      mode: "render",
      tier: "t2",
      toast: "🎠 Запускаю T2 Карусель!",
      msg: `🎠 Питч утверждён (T2 Карусель 5–7 слайдов, Job: ${jobId}) — рисую слайды...`,
      clearButtons: true,
    },
    tier_t3: {
      mode: "render",
      tier: "t3",
      toast: "🎬 Запускаю T3 Авто-видео!",
      msg: `🎬 Питч утверждён (T3 Авто-видео: голос + 76px субтитры + 4 сцены + музыка, Job: ${jobId}) — превью скоро придёт.`,
      clearButtons: true,
    },
    tier_t4: {
      mode: "render",
      tier: "t4",
      toast: "🎞 Запускаю T4 Про-монтаж!",
      msg: `🎞 Питч утверждён (T4 Про-монтаж: глубокий разбор 40–55с + 8–9 динамичных сцен + цветокор + переходы, Job: ${jobId}) — превью скоро придёт.`,
      clearButtons: true,
    },
    render_job: {
      mode: "render",
      tier: "t3",
      toast: "🎬 Запускаю рендер!",
      msg: `🎬 Питч утверждён (T3 Авто-видео, Job: ${jobId}) — собираю ролик...`,
      clearButtons: true,
    },
    tier_t5: {
      mode: "t5_kit",
      tier: "t5",
      toast: "🔥 Готовлю T5 Flow Kit!",
      msg: `🔥 Готовлю T5 Google Flow Shot List + папку flow-inbox/${jobId} на Google Диске...`,
      clearButtons: true,
    },
    t5_assemble: {
      mode: "t5_assemble",
      tier: "t5",
      toast: "⚡ Собираю T5 из Drive!",
      msg: `⚡ Забираю твои кадры/клипы из flow-inbox/${jobId} и собираю T5 (голос + субтитры + музыка)...`,
      clearButtons: false,
    },
    remix_music: {
      mode: "remix_music",
      tier: "t3",
      toast: "🎵 Меняю музыку...",
      msg: `🎵 Пересобираю ролик с другим треком с Google Диска без пересчёта голоса (Job: ${jobId})...`,
      clearButtons: false,
    },
  };

  if (action === "vault") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Задача не найдена" });
      return;
    }
    await env.DB.prepare(`UPDATE jobs SET status = 'vaulted', updated_at = datetime('now') WHERE job_id = ?`)
      .bind(jobId)
      .run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "📦 Сохранено в Хранилище" });
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await sendText(
      token,
      chatId,
      `📦 Ролик сохранён в Хранилище (Job: ${jobId}).\nЧтобы опубликовать или запланировать позже — нажми «📦 Хранилище» в меню.`
    );
    return;
  }

  if (action === "vault_publish") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Задача не найдена" });
      return;
    }
    const dispatch = await dispatchWorkflow(env, PUBLISH_WORKFLOW, {
      job_id: jobId,
      brand: existingJob.brand_slug || env.DEFAULT_BRAND || "channel-01-uk",
    });
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: dispatch.ok ? "🚀 Публикую из Хранилища!" : "⚠️ Ошибка запуска",
    });
    if (dispatch.ok) {
      await env.DB.prepare(`UPDATE jobs SET status = 'publishing', updated_at = datetime('now') WHERE job_id = ?`)
        .bind(jobId)
        .run();
      await tgApi(token, "editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: cb.message.message_id,
        reply_markup: { inline_keyboard: [] },
      });
      await sendText(token, chatId, `🚀 Публикую ролик из Хранилища (Job: ${jobId}) во все каналы...`);
    } else {
      await sendText(token, chatId, `⚠️ Не удалось запустить публикацию: ${dispatch.error}`);
    }
    return;
  }

  if (action === "vault_sched_menu") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Выбери время" });
    const nowKyiv = new Date(Date.now() + 2 * 3600 * 1000);
    const todayStr = nowKyiv.toISOString().slice(0, 10);
    const tomorrowStr = new Date(nowKyiv.getTime() + 86400 * 1000).toISOString().slice(0, 10);
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: `⏰ Выбери время публикации по Киеву для Job ${jobId}\n(или отправь вручную: /schedule ${jobId} ${tomorrowStr} 19:00):`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: `Сегодня 19:00`, callback_data: `vault_sched_set:${jobId}|${todayStr}|19:00` },
            { text: `Завтра 09:00`, callback_data: `vault_sched_set:${jobId}|${tomorrowStr}|09:00` },
          ],
          [
            { text: `Завтра 19:00`, callback_data: `vault_sched_set:${jobId}|${tomorrowStr}|19:00` },
          ],
        ],
      },
    });
    return;
  }

  if (action === "vault_sched_set") {
    const [targetJobId, dateStr, timeStr] = String(jobId || "").split("|");
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(targetJobId).first();
    if (!existingJob || !dateStr || !timeStr) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Ошибка времени" });
      return;
    }
    let meta = {};
    try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
    meta.scheduled_utc = new Date(`${dateStr}T${timeStr}:00+02:00`).toISOString();
    await env.DB.prepare(
      `UPDATE jobs SET status = 'scheduled', video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
    ).bind(JSON.stringify(meta), targetJobId).run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: `⏰ ${dateStr} ${timeStr}` });
    await sendText(token, chatId, `⏰ Готово! Ролик ${targetJobId} запланирован на ${dateStr} ${timeStr} (Киев).`);
    return;
  }

  if (action === "vault_trash") {
    await env.DB.prepare(`UPDATE jobs SET status = 'skipped', updated_at = datetime('now') WHERE job_id = ?`)
      .bind(jobId)
      .run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🗑 Перенесено в Мусорку" });
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await sendText(token, chatId, `🗑 Ролик ${jobId} перенесён в Мусорку (можно вернуть через «🗑 Мусорка»).`);
    return;
  }

  if (action === "trash_restore") {
    await env.DB.prepare(`UPDATE jobs SET status = 'vaulted', updated_at = datetime('now') WHERE job_id = ?`)
      .bind(jobId)
      .run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "♻️ Восстановлено в Хранилище" });
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await sendText(token, chatId, `♻️ Ролик ${jobId} восстановлен в Хранилище!`);
    return;
  }

  if (action === "yt_mode_set") {
    const saved = await setYoutubePrivacy(env, jobId);
    const label = saved === "public" ? "🌍 Боевой (public — видят все)" : "🔒 Тест (unlisted — доступ по ссылке)";
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: `YouTube: ${saved}` });
    await sendText(token, chatId, `✅ Режим YouTube обновлён: ${label}`);
    return;
  }

  if (action === "trash_purge") {
    await env.DB.prepare(`UPDATE jobs SET status = 'deleted', updated_at = datetime('now') WHERE job_id = ?`)
      .bind(jobId)
      .run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🔥 Убрано из списка" });
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await sendText(token, chatId, `🔥 Ролик ${jobId} убран из Мусорки.`);
    return;
  }

  if (action === "repair_help") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Команды правки" });
    await sendText(
      token,
      chatId,
      [
        `✏️ Точечная правка ролика (Job: ${jobId}):`,
        "",
        "• Заменить слово в субтитрах (0% лимитов):",
        "/fix старое -> новое",
        "",
        "• Перерисовать только 1 сцену (60 Neurons):",
        "/fix_scene 4",
        "",
        "• Перерисовать сцену со своим промптом:",
        "/fix_scene 4 dark misty bridge at night",
        "",
        "• Переозвучить другим голосом (сцены сохранятся!):",
        "/fix_voice Algenib (♂ нуар) | Orus (♂) | Enceladus (♂)",
        "/fix_voice Kore (♀ сильный) | Gacrux (♀) | Despina (♀)",
        "или с тоном: /fix_voice Kore медленно, мрачно, с паузами",
      ].join("\n")
    );
    return;
  }

  if (action === "repair") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Задача не найдена" });
      return;
    }
    let meta = {};
    try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
    // Note: if scenes_folder_id/audio_file_id are not cached in D1, core/pipeline.py auto-discovers them on Drive.
    meta.repair_scene_idx = 0;
    await env.DB.prepare(`UPDATE jobs SET video_meta_json = ?, updated_at = ? WHERE job_id = ?`)
      .bind(JSON.stringify(meta), nowIso(), jobId).run();

    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand: existingJob.brand_slug || env.DEFAULT_BRAND || "channel-01-uk",
      topic: existingJob.topic || "психологія",
      voice: existingJob.voice || env.DEFAULT_VOICE || "Algenib",
      job_id: jobId,
      mode: "repair",
      tier: String(meta.tier || "t4"),
    });
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🛠 Пересобираю монтаж..." });
    if (dispatch.ok) {
      await sendText(
        token,
        chatId,
        `🛠 Пересобираю монтаж из сохранённых исходников на Drive (те же сцены и голос, 0% лимитов AI, Job: ${jobId})...`
      );
    } else {
      await sendText(token, chatId, `⚠️ Не удалось запустить пересборку: ${dispatch.error}`);
    }
    return;
  }

  if (action === "vol_down" || action === "vol_up") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Задача не найдена" });
      return;
    }
    let meta = {};
    try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
    const isT1 = String(meta.tier || "").toLowerCase() === "t1";
    const curVol = Number(meta.music_volume_pct) || (isT1 ? 38 : 8);
    const delta = action === "vol_up" ? 2 : -2;
    const minV = isT1 ? 10 : 2;
    const maxV = isT1 ? 60 : 24;
    const nextVol = Math.max(minV, Math.min(maxV, curVol + delta));

    if (nextVol === curVol) {
      await tgApi(token, "answerCallbackQuery", {
        callback_query_id: cb.id,
        text: `Громкость музыки уже на пределе (${curVol}%)`,
      });
      return;
    }

    meta.music_volume_pct = nextVol;
    meta.keep_same_track = true;
    await env.DB.prepare(
      `UPDATE jobs SET video_meta_json = ?, updated_at = ? WHERE job_id = ?`
    ).bind(JSON.stringify(meta), nowIso(), jobId).run();

    const brand = existingJob.brand_slug || env.DEFAULT_BRAND || "channel-01-uk";
    const topic = existingJob.topic || "психологія";
    const voice = existingJob.voice || env.DEFAULT_VOICE || "Algenib";
    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand,
      topic,
      voice,
      job_id: jobId,
      mode: "remix_music",
      tier: String(meta.tier || "t3"),
    });
    const icon = action === "vol_up" ? "🔊" : "🔉";
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: `${icon} Музыка: ${curVol}% → ${nextVol}%`,
    });
    if (dispatch.ok) {
      await sendText(
        token,
        chatId,
        `${icon} Меняю громкость фоновой музыки: ${curVol}% → ${nextVol}% (голос и видео без изменений, 0% лимитов, Job: ${jobId})...`
      );
    } else {
      await sendText(token, chatId, `⚠️ Не удалось запустить смену громкости: ${dispatch.error}`);
    }
    return;
  }

  if (action in tierActions) {
    const cfg = tierActions[action];
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    const brand = existingJob?.brand_slug || env.DEFAULT_BRAND || "channel-01-uk";
    const topic = existingJob?.topic || "психологія";
    const voice = existingJob?.voice || env.DEFAULT_VOICE || "Algenib";

    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand,
      topic,
      voice,
      job_id: jobId,
      mode: cfg.mode,
      tier: cfg.tier,
    });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: dispatch.ok ? cfg.toast : "⚠️ Ошибка запуска",
    });
    if (dispatch.ok && cfg.clearButtons) {
      await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: callbackQuery.message.message_id,
        reply_markup: { inline_keyboard: [] },
      });
    }
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: dispatch.ok ? cfg.msg : `⚠️ Не удалось запустить: ${dispatch.error}`,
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
        ? `🔁 Запустил повторную публикацию только для ${onlyTarget} (Job: ${jobId})...`
        : `⚠️ Не удалось запустить повтор для ${onlyTarget}: ${dispatch.error}`,
    });
    return;
  }

  const existing = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();

  if (action === "approve") {
    const script = existing?.script_json ? JSON.parse(existing.script_json) : {};
    const videoMeta = existing?.video_meta_json ? JSON.parse(existing.video_meta_json) : {};
    const hasDriveMaster = Boolean(videoMeta.drive_file_id || videoMeta.carousel_folder_id);
    const tier = String(videoMeta.tier || "t3").toLowerCase();

    await env.DB.prepare(`INSERT INTO approvals (job_id, action, actor_chat_id) VALUES (?, 'approve', ?)`)
      .bind(jobId, chatId)
      .run();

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
        text: "🚀 Публикую!",
      });
      await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: callbackQuery.message.message_id,
        reply_markup: { inline_keyboard: [] },
      });
      const destText =
        tier === "t2"
          ? "Telegram-канал (альбом) + TikTok/IG Carousel Kit (YouTube пропущен)"
          : "Telegram-канал, YouTube Shorts и TikTok Publish Kit";
      await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: chatId,
        text: `🚀 Запустил публикацию (Job: ${jobId}) → ${destText}...`,
      });
      return;
    }

    // Fallback if no Drive master metadata found in D1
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
        .bind(jobId, env.DEFAULT_BRAND || "channel-01-uk", "Manual Actions run", env.DEFAULT_VOICE || "Algenib", finalStatus)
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
        .bind(jobId, env.DEFAULT_BRAND || "channel-01-uk", "Manual Actions run", env.DEFAULT_VOICE || "Algenib")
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
    const voice = existing?.voice || env.DEFAULT_VOICE || "Algenib";
    const videoMeta = existing?.video_meta_json ? JSON.parse(existing.video_meta_json) : {};
    const tier = String(videoMeta.tier || "t3").toLowerCase();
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
      mode: tier === "t5" ? "t5_kit" : "full",
      tier,
    });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: dispatch.ok ? "🔄 Перезапускаю генерацию..." : "⚠️ Ошибка запуска",
    });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: dispatch.ok
        ? `🔄 Перезапустил ${tier.toUpperCase()} по теме:\n${topic}\nJob: ${newJobId}`
        : `⚠️ Не удалось перезапустить: ${dispatch.error}`,
    });
  }
}

function isAuthorizedInternal(request, env) {
  const hdr = request.headers.get("X-Worker-Secret") || "";
  return Boolean(env.WORKER_API_SECRET && hdr === env.WORKER_API_SECRET);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true, service: "media-loop-os-hub", stage: "2.5" });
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
    // Only send the daily Morning Page on the 05:00 UTC (07:00 Kyiv) cron trigger
    if (event?.cron && event.cron !== "0 5 * * *") {
      return;
    }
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
