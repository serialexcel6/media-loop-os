/**
 * MediaLoop OS — Brand-Agnostic Fast Worker Pitch, T1–T5 Selector, Audio/Repair & Publish Callbacks
 */

import {
  PUBLISH_WORKFLOW,
  RENDER_WORKFLOW,
  cleanPublicCaption,
  dispatchWorkflow,
  escapeHtml,
  makeJobId,
  nowIso,
  parseJsonBlock,
  sendText,
  tgApi,
} from "./telegram.js";
import { getActiveBrand, getBrandProfile } from "./brands.js";
import { ukrainianPurityRule } from "./uk_purity.js";
import { getTelegramChannelConfig, getTopInsightsForPrompt } from "./analytics.js";
import { getEternalTopicLedger } from "./signals.js";
import { getCompetitorInsightsForPrompt } from "./competitors.js";
import { tavilySearch } from "./tavily.js";

export function formatPitchCardHtml(jobId, brand, pitch) {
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

export function buildPitchKeyboard(jobId) {
  return {
    inline_keyboard: [
      [
        { text: "🖼 T1.1 Карточка", callback_data: `tier_t1:${jobId}` },
        { text: "🌑 T1.2 + Фото", callback_data: `tier_t1_1:${jobId}` },
      ],
      [
        { text: "🎠 T2.1 Карусель", callback_data: `tier_t2:${jobId}` },
        { text: "🌌 T2.2 + Фото", callback_data: `tier_t2_1:${jobId}` },
      ],
      [
        { text: "🎬 T3 Мини-фильм", callback_data: `tier_t3:${jobId}` },
        { text: "🎭 T4 Диалог", callback_data: `tier_t4:${jobId}` },
      ],
      [
        { text: "🔥 T5 Флагман", callback_data: `tier_t5:${jobId}` },
        { text: "💡 В идеи", callback_data: `save_idea:${jobId}` },
      ],
      [
        { text: "🔄 Другой угол", callback_data: `repitch:${jobId}` },
        { text: "❌ Пропустить", callback_data: `skip:${jobId}` },
      ],
    ],
  };
}

export function formatTikTokKitHtml(jobId, script) {
  const seo = (script.tiktok_seo_caption || script.caption || "").trim();
  const hashtags = (script.tiktok_hashtags || script.hashtags || []).join(" ").trim();
  const copyBlock = [seo, hashtags].filter(Boolean).join("\n\n");
  const music = script.tiktok_music || {};
  const track = music.track || "Спокойный инструментальный фон";
  const mood = music.mood || "спокойный, атмосферный";
  const vol = music.volume_pct || "10%";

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

export async function callGeminiPitch(env, brandSlug, topic, isRepitch = false) {
  const apiKey = env.GEMINI_API_KEY;
  const profile = await getBrandProfile(env, brandSlug);
  const lang = profile.language_name;
  const ukPurity = ukrainianPurityRule(lang, profile?.raw_config?.language_rules);
  const liveResearchPromise = env?.TAVILY_API_KEY
    ? tavilySearch(env, `${String(topic || "").slice(0, 120)} ${String(profile.niche || "").slice(0, 60)} study research mechanism`, {
        maxResults: 4,
        days: 365,
        timeoutMs: 3800,
      }).catch(() => ({ ok: false, results: [] }))
    : Promise.resolve({ ok: false, results: [] });

  const [analyticsBlock, compBlock, liveRes, topicLedger] = await Promise.all([
    getTopInsightsForPrompt(env, profile.slug),
    getCompetitorInsightsForPrompt(env, profile.slug),
    liveResearchPromise,
    getEternalTopicLedger(env, profile.slug),
  ]);
  const liveHits = Array.isArray(liveRes?.results) ? liveRes.results.slice(0, 4) : [];
  const liveResearchBlock = liveHits.length
    ? [
        "LIVE WEB RESEARCH CONTEXT (Tavily — real retrieved sources for this topic):",
        ...liveHits.map((r, i) => `${i + 1}. ${r.title} — ${r.content.slice(0, 220)}`),
        "Anchor research_basis in a real mechanism or study above when relevant; NEVER invent fake statistics.",
      ].join("\n")
    : "";
  const angleNote = isRepitch
    ? "IMPORTANT: Propose a FRESH, non-obvious, contrarian angle DIFFERENT from generic advice."
    : "Propose a sharp, non-clickbait editorial angle tailored to this brand.";

  const sourcesLine = profile.research_sources.length
    ? `Preferred research/news grounding: ${profile.research_sources.join("; ")}`
    : "Ground the pitch in a REAL, verifiable mechanism, fact, or peer-reviewed concept (NEVER invent studies or fake numbers).";

  const prompt = [
    `You are the Research & Editorial Brain of MediaLoop OS for brand "${profile.display_name}" (${profile.slug}).`,
    `Brand Niche: ${profile.niche}`,
    `Editorial Persona: ${profile.editorial_persona}`,
    `Tone: ${profile.tone}`,
    `Content language: ${lang}.`,
    `Topic: "${topic}"`,
    angleNote,
    "",
    analyticsBlock,
    topicLedger?.promptBlock ? `\n${topicLedger.promptBlock}` : "",
    compBlock ? `\n${compBlock}` : "",
    "",
    sourcesLine,
    liveResearchBlock ? `\n${liveResearchBlock}` : "",
    ukPurity ? `\n${ukPurity}` : "",
    "Return ONLY valid JSON (no markdown commentary) with this exact schema:",
    "{",
    `  "title": "Punchy everyday title in ${lang} on «ти» (max 52 chars, ZERO academic terms like когнітивне перевантаження / префронтальна кора)",`,
    `  "pitch_summary": "1-2 crisp sentences in ${lang} explaining the exact angle of this piece",`,
    `  "viewer_value": "1 specific, concrete takeaway or practical tool the viewer gets in ${lang} (never generic fluff)",`,
    `  "research_basis": "1-2 sentences in ${lang} naming ONLY a genuinely matching real study/mechanism (NEVER falsely cite Kahneman & Tversky for relationship topics)",`,
    `  "key_points": ["Short point 1 (max 9 words)", "Point 2", "Point 3", "Point 4", "Point 5"],`,
    `  "hook": "Opening 2-second tension/paradox hook in ${lang}",`,
    `  "music_mood": "dark | calm | tension"`,
    "}",
  ].join("\n");

  const attemptErrors = [];

  async function tryPitchModel({ model, useSearch, timeoutMs }) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const buildPayload = (disableThinking) => {
      const p = {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: isRepitch ? 0.85 : 0.6, maxOutputTokens: 1536 },
      };
      if (disableThinking) {
        p.generationConfig.thinkingConfig = { thinkingBudget: 0 };
      }
      if (useSearch) {
        p.tools = [{ google_search: {} }];
      } else {
        p.generationConfig.responseMimeType = "application/json";
      }
      return p;
    };

    try {
      let res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(buildPayload(true)),
        signal: AbortSignal.timeout(timeoutMs || 14000),
      });
      if (res.status === 400) {
        res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify(buildPayload(false)),
          signal: AbortSignal.timeout(timeoutMs || 14000),
        });
      }
      if (!res.ok) {
        const err = `${model}${useSearch ? "+s" : ""}:${res.status}`;
        attemptErrors.push(err);
        throw new Error(err);
      }
      const data = await res.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const rawText = parts.map((p) => p.text || "").join("").trim();
      if (!rawText) {
        const err = `${model}:empty`;
        attemptErrors.push(err);
        throw new Error(err);
      }
      const parsed = parseJsonBlock(rawText);
      if (parsed && parsed.title && parsed.viewer_value) {
        parsed._worker_pitch = true;
        parsed._model = model;
        parsed._has_live_research = useSearch || liveHits.length > 0;
        return { pitch: parsed, error: "" };
      }
      const err = `${model}:fields`;
      attemptErrors.push(err);
      throw new Error(err);
    } catch (err) {
      const rawMsg = err?.message || String(err);
      const msg = rawMsg.startsWith(model) ? rawMsg : `${model}${useSearch ? "+s" : ""}:${rawMsg.slice(0, 60)}`;
      if (!attemptErrors.includes(msg)) attemptErrors.push(msg);
      console.error(`[pitch:${model}] search=${useSearch} error:`, msg);
      throw new Error(msg);
    }
  }

  const primaryBatch = [
    { model: "gemini-flash-latest", useSearch: false, timeoutMs: 14000 },
    { model: "gemini-3.5-flash-lite", useSearch: false, timeoutMs: 14000 },
  ];
  try {
    return await Promise.any(primaryBatch.map((cfg) => tryPitchModel(cfg)));
  } catch {
    // Fall back to gemini-3.8-flash with remaining budget
  }

  try {
    return await tryPitchModel({ model: "gemini-3.8-flash", useSearch: false, timeoutMs: 10000 });
  } catch {
    return { pitch: null, error: attemptErrors.join(" | ") || "Gemini timeout" };
  }
}

export async function runFastWorkerPitch(env, chatId, jobId, brand, topic, voice, isRepitch = false) {
  try {
    const { pitch, error } = await callGeminiPitch(env, brand, topic, isRepitch);
    if (!pitch) {
      await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: chatId,
        text: `⏳ Gemini в Worker не ответил быстро (${error}) — переключил питч на резервный GitHub Actions (Job: ${jobId})...`,
      });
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

export async function handleNewCommand(env, ctx, chatId, trimmed) {
  const topic = trimmed.replace(/^\/new(@\S+)?\s*/i, "").trim();
  if (!topic) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: "Напиши тему после команды, например:\n/new <твоя тема ролика>",
    });
    return;
  }

  const jobId = makeJobId();
  const brand = await getActiveBrand(env);
  const profile = await getBrandProfile(env, brand);
  const voice = profile.default_voice || env.DEFAULT_VOICE || "Algenib";

  await env.DB.prepare(
    `INSERT INTO jobs (job_id, brand_slug, topic, voice, status) VALUES (?, ?, ?, ?, 'queued')`
  )
    .bind(jobId, brand, topic, voice)
    .run();

  if (env.GEMINI_API_KEY) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: `🧠 Анализирую тему для «${profile.display_name}» (${brand})...\nТема: ${topic}\nJob: ${jobId}\n\nПитч с выбором формата (T1–T5) придёт через ~10–15 секунд.`,
    });
    ctx.waitUntil(runFastWorkerPitch(env, chatId, jobId, brand, topic, voice, false));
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
}

export async function handlePitchAndRenderCallback(env, ctx, chatId, cb, action, jobId) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const activeBrand = await getActiveBrand(env);

  if (action === "repitch") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    const brand = existingJob?.brand_slug || activeBrand;
    const topic = existingJob?.topic || "fresh topic";
    const voice = existingJob?.voice || env.DEFAULT_VOICE || "Algenib";

    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: "🔄 Ищу другой угол...",
    });
    if (env.GEMINI_API_KEY) {
      await tgApi(token, "sendMessage", {
        chat_id: chatId,
        text: `🔄 Ищу другой ракурс и исследование по теме «${topic}» (~10–15 сек)...`,
      });
      ctx.waitUntil(runFastWorkerPitch(env, chatId, jobId, brand, topic, voice, true));
      return true;
    }
    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand,
      topic,
      voice,
      job_id: jobId,
      mode: "pitch",
      tier: "t3",
    });
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: dispatch.ok ? `🔄 Готовлю другой заход по теме «${topic}»...` : `⚠️ Ошибка: ${dispatch.error}`,
    });
    return true;
  }

  if (action === "edit_menu" || action === "edit_back") {
    const existingJob = await env.DB.prepare(`SELECT video_meta_json FROM jobs WHERE job_id = ?`).bind(jobId).first().catch(() => null);
    let meta = {};
    try { if (existingJob?.video_meta_json) meta = JSON.parse(existingJob.video_meta_json); } catch {}
    const tier = String(meta.tier || "t3").toLowerCase();
    const isStatic = tier === "t1" || tier === "t1_1";
    const isCarousel = tier === "t2" || tier === "t2_1";
    const hasPhoto = tier === "t1_1" || tier === "t2_1";
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: action === "edit_menu" ? "🎛 Правки" : "◀️ Основное меню",
    });
    let kb;
    if (action === "edit_menu") {
      if (isStatic || isCarousel) {
        const toggleLbl = isStatic
          ? (hasPhoto ? "⬛ В T1.1 (без фото)" : "🌑 В T1.2 (+ фото)")
          : (hasPhoto ? "⬛ В T2.1 (без фото)" : "🌌 В T2.2 (+ фото)");
        const row1 = [{ text: toggleLbl, callback_data: `toggle_visual:${jobId}` }];
        if (hasPhoto) {
          row1.push({ text: isStatic ? "🖼 Новый фон" : "🖼 Новые фоны", callback_data: `regen_bg:${jobId}` });
        }
        kb = [
          row1,
          [
            { text: "📐 Ссылки 9:16 и 4:5", callback_data: `show_ratios:${jobId}` },
            { text: "🛠 Пересобрать", callback_data: `repair:${jobId}` },
          ],
          [
            { text: "🔄 Перегенерировать", callback_data: `regen:${jobId}` },
            { text: "◀️ Назад", callback_data: `edit_back:${jobId}` },
          ],
        ];
      } else {
        kb = [
          [
            { text: "🎵 Сменить трек", callback_data: `remix_music:${jobId}` },
            { text: "🔉 −2%", callback_data: `vol_down:${jobId}` },
            { text: "🔊 +2%", callback_data: `vol_up:${jobId}` },
          ],
          [
            { text: "🛠 Пересобрать", callback_data: `repair:${jobId}` },
            { text: "✏️ Команды", callback_data: `repair_help:${jobId}` },
          ],
          [
            { text: "🔄 Перегенерировать", callback_data: `regen:${jobId}` },
            { text: "◀️ Назад", callback_data: `edit_back:${jobId}` },
          ],
        ];
      }
    } else {
      const editBtnText = (isStatic || isCarousel) ? "🎛 Правки" : "🎛 Правки / Звук";
      kb = [
        [
          { text: "✅ Опубликовать", callback_data: `approve:${jobId}` },
          { text: "📅 В календарь", callback_data: `vault_sched_menu:${jobId}` },
        ],
        [
          { text: "🏛 Разбор ИИ", callback_data: `ai_review:${jobId}` },
          { text: "📦 В хранилище", callback_data: `vault:${jobId}` },
        ],
        [
          { text: editBtnText, callback_data: `edit_menu:${jobId}` },
          { text: "❌ Пропустить", callback_data: `skip:${jobId}` },
        ],
      ];
    }
    if (cb?.message?.message_id) {
      await tgApi(token, "editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: cb.message.message_id,
        reply_markup: { inline_keyboard: kb },
      });
    }
    return true;
  }

  if (action === "show_ratios") {
    const existingJob = await env.DB.prepare(`SELECT video_meta_json, topic FROM jobs WHERE job_id = ?`).bind(jobId).first().catch(() => null);
    let meta = {};
    try { if (existingJob?.video_meta_json) meta = JSON.parse(existingJob.video_meta_json); } catch {}
    const u9 = String(meta.drive_url_9x16 || "");
    const u4 = String(meta.drive_url_4x5 || meta.drive_url || "");
    const uc = String(meta.cover_4x5_url || "");
    const lines = [`📐 <b>Оригиналы на Google Drive</b> (<code>${escapeHtml(jobId)}</code>)`];
    if (u9) lines.push(`• <a href="${escapeHtml(u9)}">9:16 (TikTok / Reels / Stories)</a>`);
    if (u4) lines.push(`• <a href="${escapeHtml(u4)}">4:5 (IG Пост / Карусель / YT Дописи)</a>`);
    if (uc) lines.push(`• <a href="${escapeHtml(uc)}">Обложка 4:5 (X-тред)</a>`);
    if (lines.length === 1) lines.push("Ссылки ещё не сохранены — пересобери карточку.");
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "📐 Ссылки на Drive" });
    await tgApi(token, "sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", disable_web_page_preview: true });
    return true;
  }

  if (action === "toggle_visual" || action === "regen_bg") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Задача не найдена" });
      return true;
    }
    let meta = {};
    try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
    meta.repair_action = action;
    await env.DB.prepare(`UPDATE jobs SET video_meta_json = ?, updated_at = ? WHERE job_id = ?`)
      .bind(JSON.stringify(meta), nowIso(), jobId).run();
    const rawTier = String(meta.tier || "t1").toLowerCase();
    const dispatchTier = rawTier.startsWith("t2") ? "t2" : "t1";
    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand: existingJob.brand_slug || activeBrand,
      topic: existingJob.topic || action,
      voice: existingJob.voice || env.DEFAULT_VOICE || "Algenib",
      job_id: jobId,
      mode: "repair",
      tier: dispatchTier,
    });
    const toast = action === "toggle_visual" ? "🔄 Переключаю стиль..." : "🖼 Генерирую новый фон...";
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: dispatch.ok ? toast : "⚠️ Ошибка" });
    await sendText(
      token,
      chatId,
      dispatch.ok
        ? `${toast} (Job: ${jobId}, 9:16 + 4:5 обновятся через ~15–25 сек).`
        : `⚠️ Не удалось запустить правку: ${dispatch.error}`
    );
    return true;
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
        "/fix_voice Algenib (♂ нуар) | Orus (♂) | Enceladus (♂) | Algieba (♂)",
        "/fix_voice Kore (♀ сильный) | Gacrux (♀) | Despina (♀)",
        "или с тоном: /fix_voice Kore медленно, спокойно, с паузами",
      ].join("\n")
    );
    return true;
  }

  if (action === "ai_review") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Задача не найдена" });
      return true;
    }
    let meta = {};
    try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand: existingJob.brand_slug || activeBrand,
      topic: existingJob.topic || "review_preview",
      voice: existingJob.voice || env.DEFAULT_VOICE || "Algenib",
      job_id: jobId,
      mode: "review_preview",
      tier: String(meta.tier || "t4"),
    });
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🏛 Отправляю превью агентам..." });
    if (dispatch.ok) {
      await sendText(
        token,
        chatId,
        `🏛 Отправил превью (${jobId}) на разбор агентам (Дима, Витя, Изюм). Вердикт на русском + кнопка правок придут отдельным сообщением через ~30–45 сек.`
      );
    } else {
      await sendText(token, chatId, `⚠️ Не удалось запустить разбор агентов: ${dispatch.error}`);
    }
    return true;
  }

  if (action === "ai_fix") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Задача не найдена" });
      return true;
    }
    let meta = {};
    try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
    const rev = meta.preview_review || {};
    const fixPlan = rev.fix_plan || {};
    const fixSummary = String(rev.fix_summary || "точечные правки по замечаниям агентов").trim();
    const hasPlan = Boolean(
      (fixPlan.scene_fixes && fixPlan.scene_fixes.length) ||
      (fixPlan.beat_fixes && fixPlan.beat_fixes.length) ||
      (fixPlan.slide_fixes && fixPlan.slide_fixes.length) ||
      (fixPlan.title_fix && String(fixPlan.title_fix).trim()) ||
      (fixPlan.voice_style && String(fixPlan.voice_style).trim()) ||
      (fixPlan.t1_fixes && (fixPlan.t1_fixes.title || fixPlan.t1_fixes.t1_closing || (fixPlan.t1_fixes.key_points && fixPlan.t1_fixes.key_points.length))) ||
      fixPlan.remix_music ||
      Number(fixPlan.music_volume_delta || 0) !== 0
    );
    if (!hasPlan) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "План правок пуст — сначала запусти Разбор агентов" });
      return true;
    }

    meta.ai_fix_plan = fixPlan;
    meta.repair_scene_idx = 0;
    await env.DB.prepare(`UPDATE jobs SET video_meta_json = ?, updated_at = ? WHERE job_id = ?`)
      .bind(JSON.stringify(meta), nowIso(), jobId).run();

    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand: existingJob.brand_slug || activeBrand,
      topic: existingJob.topic || "ai_fix",
      voice: existingJob.voice || env.DEFAULT_VOICE || "Algenib",
      job_id: jobId,
      mode: "repair",
      tier: String(meta.tier || "t4"),
    });
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🔧 Применяю правки ИИ..." });
    if (dispatch.ok) {
      await sendText(
        token,
        chatId,
        `🔧 Применяю правки агентов для ${jobId}:\n• ${fixSummary}\n\nОбновлённое превью с новой оценкой скоро придёт.`
      );
    } else {
      await sendText(token, chatId, `⚠️ Не удалось запустить авто-правку: ${dispatch.error}`);
    }
    return true;
  }

  if (action === "repair") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Задача не найдена" });
      return true;
    }
    let meta = {};
    try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
    meta.repair_scene_idx = 0;
    await env.DB.prepare(`UPDATE jobs SET video_meta_json = ?, updated_at = ? WHERE job_id = ?`)
      .bind(JSON.stringify(meta), nowIso(), jobId).run();

    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand: existingJob.brand_slug || activeBrand,
      topic: existingJob.topic || "repair",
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
    return true;
  }

  if (action === "vol_down" || action === "vol_up") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Задача не найдена" });
      return true;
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
      return true;
    }

    meta.music_volume_pct = nextVol;
    meta.keep_same_track = true;
    await env.DB.prepare(
      `UPDATE jobs SET video_meta_json = ?, updated_at = ? WHERE job_id = ?`
    ).bind(JSON.stringify(meta), nowIso(), jobId).run();

    const brand = existingJob.brand_slug || activeBrand;
    const topic = existingJob.topic || "remix";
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
    return true;
  }

  const tierActions = {
    tier_t1: {
      mode: "render",
      tier: "t1",
      visualStyle: "pure",
      toast: "🖼 Запускаю T1 (PNG 9:16 + 4:5)!",
      msg: `🖼 Питч утверждён (T1 чистая статика PNG 9:16 + 4:5, Job: ${jobId}) — собираю превью (~15 сек)...`,
      clearButtons: true,
    },
    tier_t1_1: {
      mode: "render",
      tier: "t1",
      logicalTier: "t1_1",
      visualStyle: "photo",
      toast: "🌑 Запускаю T1.1 (+ нуар-фото)!",
      msg: `🌑 Питч утверждён (T1.1 статика с нуар-фото 9:16 + 4:5, Job: ${jobId}) — собираю превью (~20 сек)...`,
      clearButtons: true,
    },
    tier_t2: {
      mode: "render",
      tier: "t2",
      visualStyle: "pure",
      toast: "🎠 Запускаю T2 Карусель (5 сл.)!",
      msg: `🎠 Питч утверждён (T2 Карусель 5 слайдов 9:16 + 4:5, Job: ${jobId}) — рисую слайды...`,
      clearButtons: true,
    },
    tier_t2_1: {
      mode: "render",
      tier: "t2",
      logicalTier: "t2_1",
      visualStyle: "photo",
      toast: "🌌 Запускаю T2.1 Карусель (+ фото)!",
      msg: `🌌 Питч утверждён (T2.1 визуальная карусель 5 слайдов 9:16 + 4:5, Job: ${jobId}) — генерирую нуар-фоны и слайды...`,
      clearButtons: true,
    },
    tier_t3: {
      mode: "render",
      tier: "t3",
      toast: "🎬 Запускаю T3 Мини-фильм!",
      msg: `🎬 Питч утверждён (T3 Мини-фильм 20–25с: 2-проходная режиссура + быстрые склейки + forced alignment, Job: ${jobId}) — превью скоро придёт.`,
      clearButtons: true,
    },
    tier_t4: {
      mode: "t4_kit",
      tier: "t4",
      toast: "🎭 Готовлю T4 Диалог Kit!",
      msg: `🎭 Готовлю T4 Двухголосый диалог (30–40с): сценарий на 2 голоса + OTS/реакции для Google Flow + папка 05-FLOW-INBOX/${jobId}...`,
      clearButtons: true,
    },
    t4_assemble: {
      mode: "t4_assemble",
      tier: "t4",
      toast: "⚡ Собираю T4 из Drive!",
      msg: `⚡ Забираю кадры/клипы актёров из 05-FLOW-INBOX/${jobId}, озвучиваю на 2 голоса и собираю T4 (Clean + Master)...`,
      clearButtons: false,
    },
    t4_auto_render: {
      mode: "render",
      tier: "t4",
      toast: "🎬 Авто-рендер T4 (FLUX)!",
      msg: `🎬 Запускаю быстрый авто-рендер T4 на 2 голоса (FLUX + forced alignment, Job: ${jobId})...`,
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
      msg: `🔥 Готовлю T5 Google Flow Shot List + папку 05-FLOW-INBOX/${jobId} на Google Диске...`,
      clearButtons: true,
    },
    t5_assemble: {
      mode: "t5_assemble",
      tier: "t5",
      toast: "⚡ Собираю T5 из Drive!",
      msg: `⚡ Забираю твои кадры/клипы из 05-FLOW-INBOX/${jobId} и собираю T5 (голос + субтитры + музыка)...`,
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

  if (action in tierActions) {
    const cfg = tierActions[action];
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    const brand = existingJob?.brand_slug || activeBrand;
    const topic = existingJob?.topic || "render";
    const voice = existingJob?.voice || env.DEFAULT_VOICE || "Algenib";

    if ((action === "remix_music" || cfg.visualStyle || cfg.logicalTier) && existingJob) {
      let meta = {};
      try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
      if (action === "remix_music") meta.keep_same_track = false;
      if (cfg.visualStyle) meta.visual_style = cfg.visualStyle;
      if (cfg.logicalTier) meta.tier = cfg.logicalTier;
      await env.DB.prepare(`UPDATE jobs SET video_meta_json = ?, updated_at = ? WHERE job_id = ?`)
        .bind(JSON.stringify(meta), nowIso(), jobId).run();
    }

    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand,
      topic,
      voice,
      job_id: jobId,
      mode: cfg.mode,
      tier: cfg.tier,
    });
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: dispatch.ok ? cfg.toast : "⚠️ Ошибка запуска",
    });
    if (dispatch.ok && cfg.clearButtons) {
      await tgApi(token, "editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: cb.message.message_id,
        reply_markup: { inline_keyboard: [] },
      });
    }
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: dispatch.ok ? cfg.msg : `⚠️ Не удалось запустить: ${dispatch.error}`,
    });
    return true;
  }

  const retryMap = { retry_yt: "youtube", retry_tg: "telegram", retry_tt: "tiktok", retry_ig: "instagram" };
  if (action in retryMap) {
    const onlyTarget = retryMap[action];
    const dispatch = await dispatchWorkflow(env, PUBLISH_WORKFLOW, {
      job_id: jobId,
      only: onlyTarget,
    });
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: dispatch.ok ? `🔁 Повторяю ${onlyTarget}...` : "⚠️ Ошибка запуска",
    });
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: dispatch.ok
        ? `🔁 Запустил повторную публикацию только для ${onlyTarget} (Job: ${jobId})...`
        : `⚠️ Не удалось запустить повтор для ${onlyTarget}: ${dispatch.error}`,
    });
    return true;
  }

  const existing = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();

  if (action === "approve") {
    if (!existing) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "⚠️ Задача не найдена" });
      return true;
    }
    const curSt = String(existing.status || "").trim().toLowerCase();
    const blockedApproveStatuses = new Set(["deleted", "archived", "published", "publishing", "skipped"]);
    if (blockedApproveStatuses.has(curSt)) {
      await tgApi(token, "answerCallbackQuery", {
        callback_query_id: cb.id,
        text: `⚠️ Нельзя одобрить (статус: ${curSt})`,
      });
      if (cb.message?.message_id) {
        await tgApi(token, "editMessageReplyMarkup", {
          chat_id: chatId,
          message_id: cb.message.message_id,
          reply_markup: { inline_keyboard: [] },
        }).catch(() => {});
      }
      return true;
    }
    let script = {};
    let videoMeta = {};
    try { if (existing.script_json) script = JSON.parse(existing.script_json); } catch {}
    try { if (existing.video_meta_json) videoMeta = JSON.parse(existing.video_meta_json); } catch {}
    const hasDriveMaster = Boolean(videoMeta.drive_file_id || videoMeta.carousel_folder_id);
    const tier = String(videoMeta.tier || "t3").toLowerCase();

    if (hasDriveMaster) {
      const prevStatus = String(existing.status || "pending_approval");
      const claim = await env.DB.prepare(
        `UPDATE jobs SET status = 'publishing', updated_at = datetime('now') WHERE job_id = ? AND status NOT IN ('publishing', 'published', 'deleted', 'archived', 'skipped')`
      ).bind(jobId).run();
      if (!(claim?.meta?.changes > 0)) {
        await tgApi(token, "answerCallbackQuery", {
          callback_query_id: cb.id,
          text: "⚠️ Уже публикуется, опубликовано или удалено",
        });
        return true;
      }
      await env.DB.prepare(`INSERT INTO approvals (job_id, action, actor_chat_id) VALUES (?, 'approve', ?)`)
        .bind(jobId, chatId)
        .run();
      const dispatch = await dispatchWorkflow(env, PUBLISH_WORKFLOW, {
        job_id: jobId,
        only: "all",
      });
      if (!dispatch.ok) {
        await env.DB.prepare(`UPDATE jobs SET status = ?, updated_at = datetime('now') WHERE job_id = ? AND status = 'publishing'`)
          .bind(prevStatus, jobId)
          .run();
        await tgApi(token, "answerCallbackQuery", {
          callback_query_id: cb.id,
          text: "⚠️ Ошибка запуска публикации",
        });
        await tgApi(token, "sendMessage", {
          chat_id: chatId,
          text: `⚠️ Не удалось запустить публикацию:\n${dispatch.error}`,
        });
        return true;
      }
      await tgApi(token, "answerCallbackQuery", {
        callback_query_id: cb.id,
        text: "🚀 Публикую!",
      });
      await tgApi(token, "editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: cb.message.message_id,
        reply_markup: { inline_keyboard: [] },
      });
      const destText =
        (tier === "t2" || tier === "t2_1")
          ? "Telegram (альбом 4:5) + Threads (карусель 4:5) + Drive Kit (9:16/4:5)"
          : (tier === "t1" || tier === "t1_1")
            ? "Telegram (фото 4:5) + Threads (фото 4:5) + Drive Kit (9:16/4:5)"
            : "Telegram-канал, YouTube Shorts и TikTok Publish Kit";
      await tgApi(token, "sendMessage", {
        chat_id: chatId,
        text: `🚀 Запустил публикацию (Job: ${jobId}) → ${destText}...`,
      });
      return true;
    }

    await env.DB.prepare(`INSERT INTO approvals (job_id, action, actor_chat_id) VALUES (?, 'approve', ?)`)
      .bind(jobId, chatId)
      .run();
    const tgCfg = await getTelegramChannelConfig(env, existing.brand_slug).catch(() => null);
    const channelId = String(tgCfg?.chat_id || env.TG_CHANNEL_ID || env.TELEGRAM_CHANNEL_ID || "").trim();
    const videoFileId = cb.message?.video?.file_id || "";
    const tgCaption = (script.telegram_caption || cleanPublicCaption(cb.message?.caption || "")).trim();

    let finalStatus = "approved";
    if (channelId && videoFileId) {
      const pubResp = await tgApi(token, "sendVideo", {
        chat_id: channelId,
        video: videoFileId,
        caption: tgCaption,
        supports_streaming: true,
      });
      if (!pubResp.ok) {
        await tgApi(token, "answerCallbackQuery", {
          callback_query_id: cb.id,
          text: "⚠️ Ошибка публикации в канал",
        });
        await tgApi(token, "sendMessage", {
          chat_id: chatId,
          text: `⚠️ Не удалось опубликовать в ${channelId}: ${pubResp.description || "error"}`,
        });
        return true;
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
        .bind(jobId, activeBrand, "Manual Actions run", env.DEFAULT_VOICE || "Algenib", finalStatus)
        .run();
    }

    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: finalStatus === "published" ? "🚀 Опубликовано в канал!" : "✅ Approved",
    });
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: formatTikTokKitHtml(jobId, Object.keys(script).length ? script : { caption: tgCaption }),
      parse_mode: "HTML",
    });
    return true;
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
        .bind(jobId, activeBrand, "Manual Actions run", env.DEFAULT_VOICE || "Algenib")
        .run();
    }
    await env.DB.prepare(`INSERT INTO approvals (job_id, action, actor_chat_id) VALUES (?, 'skip', ?)`)
      .bind(jobId, chatId)
      .run();

    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: `❌ SKIPPED (${jobId})`,
    });
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: `❌ Job ${jobId} пропущен и записан в D1.`,
    });
    return true;
  }

  if (action === "regen") {
    const topic = existing?.topic || "fresh topic";
    const brand = existing?.brand_slug || activeBrand;
    const voice = existing?.voice || env.DEFAULT_VOICE || "Algenib";
    let videoMeta = {};
    try { if (existing?.video_meta_json) videoMeta = JSON.parse(existing.video_meta_json); } catch {}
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
      mode: tier === "t5" ? "t5_kit" : (tier === "t4" ? "t4_kit" : "full"),
      tier,
    });
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: dispatch.ok ? "🔄 Перезапускаю генерацию..." : "⚠️ Ошибка запуска",
    });
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: dispatch.ok
        ? `🔄 Перезапустил ${tier.toUpperCase()} по теме:\n${topic}\nJob: ${newJobId}`
        : `⚠️ Не удалось перезапустить: ${dispatch.error}`,
    });
    return true;
  }

  return false;
}
