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
import { handleCalendarCallback } from "./calendar.js";
import { getActiveBrand, getBrandProfile } from "./brands.js";
import { ukrainianPurityRule } from "./uk_purity.js";
import { getTelegramChannelConfig, getTopInsightsForPrompt } from "./analytics.js";
import { getEternalTopicLedger } from "./signals.js";
import { getCompetitorInsightsForPrompt } from "./competitors.js";
import { tavilySearch } from "./tavily.js";
import { getUiLang, t } from "./i18n.js";

export function formatPitchCardHtml(jobId, brand, pitch, uiLang = "en") {
  const title = String(pitch.title || "Untitled").trim();
  const summary = String(pitch.pitch_summary || "").trim();
  const value = String(pitch.viewer_value || "").trim();
  const research = String(pitch.research_basis || "").trim();
  const hook = String(pitch.hook || "").trim();
  const points = Array.isArray(pitch.key_points)
    ? pitch.key_points.map((p) => String(p || "").trim()).filter(Boolean).slice(0, 5)
    : [];

  const parts = [`🎯 <b>${escapeHtml(title)}</b>`];
  if (summary) parts.push(t(uiLang, "p_about", { val: escapeHtml(summary) }));
  if (value) parts.push(t(uiLang, "p_value", { val: escapeHtml(value) }));
  if (research) parts.push(t(uiLang, "p_basis", { val: escapeHtml(research) }));
  if (points.length) {
    parts.push(t(uiLang, "p_points", { lines: points.map((p) => `• ${escapeHtml(p)}`).join("\n") }));
  }
  if (hook) parts.push(t(uiLang, "p_hook", { val: escapeHtml(hook) }));
  parts.push(t(uiLang, "p_pick_fmt", { brand: escapeHtml(brand), jobId: escapeHtml(jobId) }));
  return parts.join("\n\n");
}

export function buildPitchKeyboard(jobId, uiLang = "en") {
  return {
    inline_keyboard: [
      [
        { text: t(uiLang, "p_btn_t1_1"), callback_data: `tier_t1:${jobId}` },
        { text: t(uiLang, "p_btn_t1_2"), callback_data: `tier_t1_1:${jobId}` },
      ],
      [
        { text: t(uiLang, "p_btn_t2_1"), callback_data: `tier_t2:${jobId}` },
        { text: t(uiLang, "p_btn_t2_2"), callback_data: `tier_t2_1:${jobId}` },
      ],
      [
        { text: t(uiLang, "p_btn_t3"), callback_data: `tier_t3:${jobId}` },
        { text: t(uiLang, "p_btn_t4"), callback_data: `tier_t4:${jobId}` },
      ],
      [
        { text: t(uiLang, "p_btn_t5"), callback_data: `tier_t5:${jobId}` },
        { text: t(uiLang, "p_btn_idea"), callback_data: `save_idea:${jobId}` },
      ],
      [
        { text: t(uiLang, "p_btn_repitch"), callback_data: `repitch:${jobId}` },
        { text: t(uiLang, "p_btn_skip"), callback_data: `skip:${jobId}` },
      ],
    ],
  };
}

export function formatTikTokKitHtml(jobId, script, uiLang = "en") {
  const seo = (script.tiktok_seo_caption || script.caption || "").trim();
  const hashtags = (script.tiktok_hashtags || script.hashtags || []).join(" ").trim();
  const copyBlock = [seo, hashtags].filter(Boolean).join("\n\n");
  const music = script.tiktok_music || {};
  const track = music.track || t(uiLang, "p_tt_default_track");
  const mood = music.mood || t(uiLang, "p_tt_default_mood");
  const vol = music.volume_pct || "10%";

  return (
    `📱 <b>TikTok Publish Kit</b> (Job: <code>${escapeHtml(jobId)}</code>)\n\n` +
    t(uiLang, "p_tt_kit_desc") +
    `<pre>${escapeHtml(copyBlock)}</pre>\n\n` +
    t(uiLang, "p_tt_kit_music", { track: escapeHtml(track), mood: escapeHtml(mood), vol: escapeHtml(vol) })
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
    `  "title": "Punchy everyday title in ${lang} using consistent direct 2nd-person singular address (max 52 chars, ZERO abstract clinical or textbook jargon)",`,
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
  const uiLang = await getUiLang(env);
  try {
    const { pitch, error } = await callGeminiPitch(env, brand, topic, isRepitch);
    if (!pitch) {
      await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: chatId,
        text: t(uiLang, "p_fallback_actions", { error, jobId }),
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
          text: t(uiLang, "p_pitch_fail", { err: dispatch.error }),
        });
      }
      return;
    }

    const tgResp = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: formatPitchCardHtml(jobId, brand, pitch, uiLang),
      parse_mode: "HTML",
      reply_markup: buildPitchKeyboard(jobId, uiLang),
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
      text: t(uiLang, "p_pitch_fatal", { jobId, err: String(fatal).slice(0, 200) }),
    });
  }
}

export async function handleNewCommand(env, ctx, chatId, trimmed) {
  const uiLang = await getUiLang(env);
  const topic = trimmed.replace(/^\/new(@\S+)?\s*/i, "").trim();
  if (!topic) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: t(uiLang, "p_new_usage"),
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
      text: t(uiLang, "p_new_analyzing", { name: profile.display_name, brand, topic, jobId }),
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
      text: t(uiLang, "p_actions_err", { err: dispatch.error }),
    });
    return;
  }

  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: t(uiLang, "p_new_actions", { brand, topic, jobId }),
  });
}

export async function handlePitchAndRenderCallback(env, ctx, chatId, cb, action, jobId) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const uiLang = await getUiLang(env);
  const activeBrand = await getActiveBrand(env);

  if (action === "repitch") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    const brand = existingJob?.brand_slug || activeBrand;
    const topic = existingJob?.topic || "fresh topic";
    const voice = existingJob?.voice || env.DEFAULT_VOICE || "Algenib";

    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: t(uiLang, "p_toast_repitch"),
    });
    if (env.GEMINI_API_KEY) {
      await tgApi(token, "sendMessage", {
        chat_id: chatId,
        text: t(uiLang, "p_repitch_fast", { topic }),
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
      text: dispatch.ok ? t(uiLang, "p_repitch_actions", { topic }) : t(uiLang, "p_err_prefix", { err: dispatch.error }),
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
      text: action === "edit_menu" ? t(uiLang, "p_toast_edit") : t(uiLang, "p_toast_main"),
    });
    let kb;
    if (action === "edit_menu") {
      if (isStatic || isCarousel) {
        const toggleLbl = isStatic
          ? (hasPhoto ? t(uiLang, "p_btn_to_t1_1") : t(uiLang, "p_btn_to_t1_2"))
          : (hasPhoto ? t(uiLang, "p_btn_to_t2_1") : t(uiLang, "p_btn_to_t2_2"));
        const row1 = [{ text: toggleLbl, callback_data: `toggle_visual:${jobId}` }];
        if (hasPhoto) {
          row1.push({ text: isStatic ? t(uiLang, "p_btn_new_bg") : t(uiLang, "p_btn_new_bgs"), callback_data: `regen_bg:${jobId}` });
        }
        kb = [
          row1,
          [
            { text: t(uiLang, "p_btn_ratios"), callback_data: `show_ratios:${jobId}` },
            { text: t(uiLang, "p_btn_rebuild"), callback_data: `repair:${jobId}` },
          ],
          [
            { text: t(uiLang, "p_btn_regen"), callback_data: `regen:${jobId}` },
            { text: t(uiLang, "p_btn_back"), callback_data: `edit_back:${jobId}` },
          ],
        ];
      } else {
        kb = [
          [
            { text: t(uiLang, "p_btn_swap_track"), callback_data: `remix_music:${jobId}` },
            { text: "🔉 −2%", callback_data: `vol_down:${jobId}` },
            { text: "🔊 +2%", callback_data: `vol_up:${jobId}` },
          ],
          [
            { text: t(uiLang, "p_btn_rebuild"), callback_data: `repair:${jobId}` },
            { text: t(uiLang, "p_btn_cmds"), callback_data: `repair_help:${jobId}` },
          ],
          [
            { text: t(uiLang, "p_btn_regen"), callback_data: `regen:${jobId}` },
            { text: t(uiLang, "p_btn_back"), callback_data: `edit_back:${jobId}` },
          ],
        ];
      }
    } else {
      const editBtnText = (isStatic || isCarousel) ? t(uiLang, "p_btn_edit") : t(uiLang, "p_btn_edit_audio");
      kb = [
        [
          { text: t(uiLang, "p_btn_approve"), callback_data: `approve:${jobId}` },
          { text: t(uiLang, "p_btn_calendar"), callback_data: `vault_sched_menu:${jobId}` },
        ],
        [
          { text: t(uiLang, "p_btn_ai_review"), callback_data: `ai_review:${jobId}` },
          { text: t(uiLang, "p_btn_vault"), callback_data: `vault:${jobId}` },
        ],
        [
          { text: editBtnText, callback_data: `edit_menu:${jobId}` },
          { text: t(uiLang, "p_btn_skip"), callback_data: `skip:${jobId}` },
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
    const lines = [t(uiLang, "p_ratios_hdr", { jobId: escapeHtml(jobId) })];
    if (u9) lines.push(t(uiLang, "p_ratios_9", { u: escapeHtml(u9) }));
    if (u4) lines.push(t(uiLang, "p_ratios_4", { u: escapeHtml(u4) }));
    if (uc) lines.push(t(uiLang, "p_ratios_c", { u: escapeHtml(uc) }));
    if (lines.length === 1) lines.push(t(uiLang, "p_ratios_empty"));
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(uiLang, "p_toast_drive_links") });
    await tgApi(token, "sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", disable_web_page_preview: true });
    return true;
  }

  if (action === "toggle_visual" || action === "regen_bg") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(uiLang, "p_job_not_found") });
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
    const toast = action === "toggle_visual" ? t(uiLang, "p_toast_toggle") : t(uiLang, "p_toast_regen_bg");
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: dispatch.ok ? toast : t(uiLang, "p_toast_err") });
    await sendText(
      token,
      chatId,
      dispatch.ok
        ? t(uiLang, "p_style_running", { toast, jobId })
        : t(uiLang, "p_repair_fail", { err: dispatch.error })
    );
    return true;
  }

  if (action === "repair_help") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(uiLang, "p_toast_cmds") });
    await sendText(token, chatId, t(uiLang, "p_repair_help", { jobId }));
    return true;
  }

  if (action === "ai_review") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(uiLang, "p_job_not_found") });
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
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(uiLang, "p_toast_ai_review") });
    if (dispatch.ok) {
      await sendText(token, chatId, t(uiLang, "p_ai_review_sent", { jobId }));
    } else {
      await sendText(token, chatId, t(uiLang, "p_ai_review_fail", { err: dispatch.error }));
    }
    return true;
  }

  if (action === "ai_fix") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(uiLang, "p_job_not_found") });
      return true;
    }
    let meta = {};
    try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
    const rev = meta.preview_review || {};
    const fixPlan = rev.fix_plan || {};
    const fixSummary = String(rev.fix_summary || t(uiLang, "p_fix_default")).trim();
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
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(uiLang, "p_fix_empty") });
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
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(uiLang, "p_toast_ai_fix") });
    if (dispatch.ok) {
      await sendText(token, chatId, t(uiLang, "p_ai_fix_sent", { jobId, summary: fixSummary }));
    } else {
      await sendText(token, chatId, t(uiLang, "p_ai_fix_fail", { err: dispatch.error }));
    }
    return true;
  }

  if (action === "repair") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(uiLang, "p_job_not_found") });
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
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(uiLang, "p_toast_rebuild") });
    if (dispatch.ok) {
      await sendText(token, chatId, t(uiLang, "p_rebuild_sent", { jobId }));
    } else {
      await sendText(token, chatId, t(uiLang, "p_rebuild_fail", { err: dispatch.error }));
    }
    return true;
  }

  if (action === "vol_down" || action === "vol_up") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(uiLang, "p_job_not_found") });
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
        text: t(uiLang, "p_vol_limit", { vol: curVol }),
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
      text: t(uiLang, "p_toast_vol", { icon, cur: curVol, next: nextVol }),
    });
    if (dispatch.ok) {
      await sendText(token, chatId, t(uiLang, "p_vol_sent", { icon, cur: curVol, next: nextVol, jobId }));
    } else {
      await sendText(token, chatId, t(uiLang, "p_vol_fail", { err: dispatch.error }));
    }
    return true;
  }

  const tierActions = {
    tier_t1: { mode: "render", tier: "t1", visualStyle: "pure", toast: t(uiLang, "p_t1_toast"), msg: t(uiLang, "p_t1_msg", { jobId }), clearButtons: true },
    tier_t1_1: { mode: "render", tier: "t1", logicalTier: "t1_1", visualStyle: "photo", toast: t(uiLang, "p_t1_1_toast"), msg: t(uiLang, "p_t1_1_msg", { jobId }), clearButtons: true },
    tier_t2: { mode: "render", tier: "t2", visualStyle: "pure", toast: t(uiLang, "p_t2_toast"), msg: t(uiLang, "p_t2_msg", { jobId }), clearButtons: true },
    tier_t2_1: { mode: "render", tier: "t2", logicalTier: "t2_1", visualStyle: "photo", toast: t(uiLang, "p_t2_1_toast"), msg: t(uiLang, "p_t2_1_msg", { jobId }), clearButtons: true },
    tier_t3: { mode: "render", tier: "t3", toast: t(uiLang, "p_t3_toast"), msg: t(uiLang, "p_t3_msg", { jobId }), clearButtons: true },
    tier_t4: { mode: "t4_kit", tier: "t4", toast: t(uiLang, "p_t4_toast"), msg: t(uiLang, "p_t4_msg", { jobId }), clearButtons: true },
    t4_assemble: { mode: "t4_assemble", tier: "t4", toast: t(uiLang, "p_t4a_toast"), msg: t(uiLang, "p_t4a_msg", { jobId }), clearButtons: false },
    t4_auto_render: { mode: "render", tier: "t4", toast: t(uiLang, "p_t4r_toast"), msg: t(uiLang, "p_t4r_msg", { jobId }), clearButtons: true },
    render_job: { mode: "render", tier: "t3", toast: t(uiLang, "p_rj_toast"), msg: t(uiLang, "p_rj_msg", { jobId }), clearButtons: true },
    tier_t5: { mode: "t5_kit", tier: "t5", toast: t(uiLang, "p_t5_toast"), msg: t(uiLang, "p_t5_msg", { jobId }), clearButtons: true },
    t5_assemble: { mode: "t5_assemble", tier: "t5", toast: t(uiLang, "p_t5a_toast"), msg: t(uiLang, "p_t5a_msg", { jobId }), clearButtons: false },
    remix_music: { mode: "remix_music", tier: "t3", toast: t(uiLang, "p_rm_toast"), msg: t(uiLang, "p_rm_msg", { jobId }), clearButtons: false },
  };

  if (action in tierActions) {
    const cfg = tierActions[action];
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if(action.startsWith("tier_") && (!existingJob || existingJob.brand_slug!==activeBrand || ["queued","waiting_flow_assets","pending_approval","scheduled","vaulted","published","archived","deleted"].includes(existingJob.status))){
      await tgApi(token,"answerCallbackQuery",{callback_query_id:cb.id,text:t(uiLang,"cal_changed_pick")});
      return true;
    }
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
      text: dispatch.ok ? cfg.toast : t(uiLang, "p_toast_launch_err"),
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
      text: dispatch.ok ? cfg.msg : t(uiLang, "p_launch_fail", { err: dispatch.error }),
    });
    return true;
  }

  const retryMap = { retry_yt: "youtube", retry_tg: "telegram", retry_tt: "tiktok", retry_ig: "instagram" };
  if (action in retryMap) {
    const onlyTarget = retryMap[action];
    const job = await env.DB.prepare("SELECT * FROM jobs WHERE job_id = ?").bind(jobId).first();
    if (!job || job.brand_slug !== activeBrand) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(uiLang, "p_toast_not_found") });
      return true;
    }
    // Old retry buttons carry no slot or receipt. Route to the current card.
    const linked = await env.DB.prepare(
      `SELECT slot_id FROM calendar_slots WHERE job_id = ? AND platform = ? AND brand_slug = ?
       ORDER BY scheduled_utc DESC LIMIT 1`
    ).bind(jobId, onlyTarget, activeBrand).first();
    if (linked) return handleCalendarCallback(env, ctx, chatId, cb, "cal_open", linked.slot_id);
    const idKey = { youtube: "youtube_video_id", tiktok: "tiktok_publish_id",
      telegram: "telegram_message_id", instagram: "instagram_media_id" }[onlyTarget];
    let knownReceipt;
    try {
      const meta = JSON.parse(job.video_meta_json || "{}");
      knownReceipt = meta[idKey] || meta.publish_receipts?.[idKey];
    } catch {
      knownReceipt = true; // Cannot establish that the old action is safe.
    }
    if (knownReceipt || !["failed", "partial_error"].includes(job.status)) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(uiLang, "p_toast_blocked", { st: job.status }) });
      return true;
    }
    const dispatch = await dispatchWorkflow(env, PUBLISH_WORKFLOW, {
      job_id: jobId,
      only: onlyTarget,
    });
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: dispatch.ok ? t(uiLang, "p_toast_retry", { target: onlyTarget }) : t(uiLang, "p_toast_launch_err"),
    });
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: dispatch.ok
        ? t(uiLang, "p_retry_sent", { target: onlyTarget, jobId })
        : t(uiLang, "p_retry_fail", { target: onlyTarget, err: dispatch.error }),
    });
    return true;
  }

  const existing = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();

  if (action === "approve") {
    if (!existing) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(uiLang, "p_toast_not_found") });
      return true;
    }
    const curSt = String(existing.status || "").trim().toLowerCase();
    const blockedApproveStatuses = new Set(["deleted", "archived", "published", "publishing", "skipped"]);
    if (blockedApproveStatuses.has(curSt)) {
      await tgApi(token, "answerCallbackQuery", {
        callback_query_id: cb.id,
        text: t(uiLang, "p_toast_blocked", { st: curSt }),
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
          text: t(uiLang, "p_toast_already"),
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
          text: t(uiLang, "p_toast_pub_err"),
        });
        await tgApi(token, "sendMessage", {
          chat_id: chatId,
          text: t(uiLang, "p_pub_fail", { err: dispatch.error }),
        });
        return true;
      }
      await tgApi(token, "answerCallbackQuery", {
        callback_query_id: cb.id,
        text: t(uiLang, "p_toast_pub_ok"),
      });
      await tgApi(token, "editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: cb.message.message_id,
        reply_markup: { inline_keyboard: [] },
      });
      const destText =
        (tier === "t2" || tier === "t2_1")
          ? t(uiLang, "p_dest_t2")
          : (tier === "t1" || tier === "t1_1")
            ? t(uiLang, "p_dest_t1")
            : t(uiLang, "p_dest_vid");
      await tgApi(token, "sendMessage", {
        chat_id: chatId,
        text: t(uiLang, "p_pub_started", { jobId, dest: destText }),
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
          text: t(uiLang, "p_toast_ch_err"),
        });
        await tgApi(token, "sendMessage", {
          chat_id: chatId,
          text: t(uiLang, "p_ch_pub_fail", { ch: channelId, err: pubResp.description || "error" }),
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
      text: finalStatus === "published" ? t(uiLang, "p_toast_ch_ok") : "✅ Approved",
    });
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: formatTikTokKitHtml(jobId, Object.keys(script).length ? script : { caption: tgCaption }, uiLang),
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
      text: t(uiLang, "p_skipped_msg", { jobId }),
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
      text: dispatch.ok ? t(uiLang, "p_toast_regen") : t(uiLang, "p_toast_launch_err"),
    });
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: dispatch.ok
        ? t(uiLang, "p_regen_sent", { newJobId })
        : t(uiLang, "p_launch_fail", { err: dispatch.error }),
    });
    return true;
  }

  return false;
}
