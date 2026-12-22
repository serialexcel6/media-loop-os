/**
 * MediaLoop OS — Stage 3.1 Brand-Agnostic Autonomous Signals Engine
 * Reads niche, language, rubrics, and research sources dynamically from D1 Brand Cartridge.
 */

import { escapeHtml, makeJobId, parseJsonBlock, tgApi } from "./telegram.js";
import { buildPitchKeyboard } from "./pitch.js";
import { getActiveBrand, getBrandProfile } from "./brands.js";
import { ukrainianPurityRule } from "./uk_purity.js";
import { getTodayConveyorHint, getTopInsightsForPrompt } from "./analytics.js";
import { getCompetitorInsightsForPrompt } from "./competitors.js";
import { getUpcomingCalendarGaps } from "./queue.js";

function parseJsonArrayOrObject(rawText) {
  let text = String(rawText || "").trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  }
  const objStart = text.indexOf("{");
  const arrStart = text.indexOf("[");
  if (arrStart !== -1 && (objStart === -1 || arrStart < objStart)) {
    const arrEnd = text.lastIndexOf("]");
    if (arrEnd > arrStart) {
      return JSON.parse(text.slice(arrStart, arrEnd + 1));
    }
  }
  return parseJsonBlock(text);
}

function makeSignalJobId(baseId, index) {
  return `${baseId}s${index + 1}`;
}

export function formatSignalCardHtml(jobId, brand, signal, idx, total) {
  const title = String(signal.title || "Untitled").trim();
  const summary = String(signal.pitch_summary || "").trim();
  const value = String(signal.viewer_value || "").trim();
  const research = String(signal.research_basis || "").trim();
  const hook = String(signal.hook || "").trim();
  const recTier = String(signal.recommended_tier || "t4").toUpperCase();
  const recReason = String(signal.recommended_reason || "").trim();
  const points = Array.isArray(signal.key_points)
    ? signal.key_points.map((p) => String(p || "").trim()).filter(Boolean).slice(0, 4)
    : [];

  const parts = [`📡 <b>Сигнал ${idx + 1}/${total}: ${escapeHtml(title)}</b>`];
  if (summary) parts.push(`📌 ${escapeHtml(summary)}`);
  if (value) parts.push(`💡 <b>Ценность:</b> ${escapeHtml(value)}`);
  if (research) parts.push(`🔬 <b>Опора:</b> ${escapeHtml(research)}`);
  if (points.length) {
    parts.push(`📋 <b>Тезисы:</b>\n${points.map((p) => `• ${escapeHtml(p)}`).join("\n")}`);
  }
  if (hook) parts.push(`🎣 <b>Хук:</b> <i>${escapeHtml(hook)}</i>`);
  const targetSlot = signal._target_slot || null;
  if (targetSlot && targetSlot.label) {
    const plat = targetSlot.targetPlatforms ? ` (${escapeHtml(targetSlot.targetPlatforms)})` : "";
    parts.push(`📅 <b>Окно в календаре:</b> ${escapeHtml(targetSlot.label)}${plat}`);
  }
  const recLine = recReason
    ? `✨ <b>Рекомендую ${escapeHtml(recTier)}:</b> ${escapeHtml(recReason)}`
    : `✨ <b>Рекомендую формат:</b> ${escapeHtml(recTier)}`;
  parts.push(`${recLine}\n<code>[${escapeHtml(brand)} • Job: ${escapeHtml(jobId)}]</code>`);
  return parts.join("\n\n");
}

export async function getRecentTopicTitles(env, brand, limit = 30) {
  try {
    const rows = await env.DB.prepare(
      `SELECT topic, script_json FROM jobs WHERE brand_slug = ? AND status NOT IN ('skipped', 'archived', 'signal_pitch') ORDER BY created_at DESC LIMIT ?`
    ).bind(brand, limit).all();
    const seen = new Set();
    for (const r of rows?.results || []) {
      if (r.topic) seen.add(String(r.topic).trim());
      try {
        const s = JSON.parse(r.script_json || "{}");
        if (s.title) seen.add(String(s.title).trim());
      } catch {}
    }
    return Array.from(seen).slice(0, 35);
  } catch {
    return [];
  }
}


export async function cleanStalePitches(env, brandSlug, { maxAgeHours = 0, includeStuck = false } = {}) {
  try {
    if (maxAgeHours > 0) {
      const res = await env.DB.prepare(
        `UPDATE jobs SET status = 'archived', updated_at = datetime('now')
         WHERE brand_slug = ? AND status = 'signal_pitch' AND created_at < datetime('now', ?)`
      ).bind(brandSlug, `-${Math.floor(maxAgeHours)} hours`).run();
      return Number(res?.meta?.changes || 0);
    }
    const statuses = includeStuck
      ? "('signal_pitch', 'queued', 'pending_pitch', 'pending_approval', 'waiting_flow_assets')"
      : "('signal_pitch')";
    const res = await env.DB.prepare(
      `UPDATE jobs SET status = 'archived', updated_at = datetime('now')
       WHERE (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '') AND status IN ${statuses}`
    ).bind(brandSlug).run();
    return Number(res?.meta?.changes || 0);
  } catch {
    return 0;
  }
}

export async function discoverDailySignals(env, brandSlug, count = 3) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    return { signals: [], error: "GEMINI_API_KEY is not configured in Worker" };
  }

  const profile = await getBrandProfile(env, brandSlug);
  const clamped = Math.max(1, Math.min(5, Number(count) || 3));
  const lang = profile.language_name;
  const ukPurity = ukrainianPurityRule(lang);
  const avoidList = await getRecentTopicTitles(env, profile.slug, 30);
  const analyticsBlock = await getTopInsightsForPrompt(env, profile.slug);
  const compBlock = await getCompetitorInsightsForPrompt(env, profile.slug);
  const todaySlot = getTodayConveyorHint();
  const calPlan = await getUpcomingCalendarGaps(env, profile.slug, clamped, 14).catch(() => ({
    horizonDays: 14,
    occupiedInHorizon: 0,
    gaps: [],
  }));
  const calendarGapsBlock = calPlan.gaps.length
    ? [
        `CALENDAR GAP PLAN (Next ${calPlan.horizonDays} days: ${calPlan.occupiedInHorizon}/${calPlan.horizonDays} days scheduled):`,
        "Design each signal in order so it directly fills the corresponding empty calendar window and format:",
        ...calPlan.gaps.map(
          (g, idx) =>
            `- Signal #${idx + 1} -> ${g.label} (${g.tzLabel}) | Required format: ${g.recommendedTier.toUpperCase()} (${g.expectedFormat}: ${g.targetPlatforms})`
        ),
      ].join("\n")
    : `TODAY CONVEYOR SLOT: ${todaySlot.promptHint}`;
  const avoidBlock = avoidList.length
    ? `AVOID repeating or overlapping with these already-covered topics:\n${avoidList.map((t) => `- ${t}`).join("\n")}`
    : "No prior topics yet.";

  const pillarsBlock = profile.content_pillars.length
    ? `Content Pillars (mix distinct angles across the batch):\n${profile.content_pillars.map((p) => `- ${p}`).join("\n")}`
    : "Mix diverse angles within the brand's niche — never 2 similar topics in one batch.";

  const sourcesBlock = profile.research_sources.length
    ? `Preferred Research & News Sources:\n${profile.research_sources.map((s) => `- ${s}`).join("\n")}`
    : "Ground every topic in real, verifiable facts, studies, or mechanisms (never invent fake studies or fake statistics).";

  const forbiddenBlock = [
    profile.forbidden_topics ? `Forbidden topics: ${profile.forbidden_topics}` : "",
    profile.forbidden_phrases ? `Forbidden phrases: ${profile.forbidden_phrases}` : "",
  ].filter(Boolean).join("\n");

  const todayStr = new Date().toISOString().slice(0, 10);
  const prompt = [
    `You are the Autonomous Signals & Trend Discovery Brain of MediaLoop OS for brand "${profile.display_name}" (${profile.slug}).`,
    `Today's date: ${todayStr}. Content language: ${lang}.`,
    `Brand Niche: ${profile.niche}`,
    `Editorial Persona: ${profile.editorial_persona}`,
    `Tone: ${profile.tone}`,
    `Hook Style: ${profile.hook_style}`,
    "",
    `Task: Discover ${clamped} FRESH, distinct, high-retention topic ideas suitable for vertical short-form video (Shorts/Reels/TikTok) or carousels.`,
    "",
    pillarsBlock,
    "",
    sourcesBlock,
    forbiddenBlock ? `\n${forbiddenBlock}` : "",
    "",
    avoidBlock,
    "",
    analyticsBlock,
    compBlock ? `\n${compBlock}` : "",
    "",
    calendarGapsBlock,
    "FORMAT TAXONOMY: T1 = static PNG or 9s card (Stories/Telegram/X); T2 = carousel (IG/TikTok Photo/X); T3 = short filler video (20-25s); T4 = daily voiced video (36-46s); T5 = flagship video (1x/2wk, reusable asset donor).",
    ukPurity ? `\n${ukPurity}` : "",
    "",
    "Return ONLY valid JSON (no markdown commentary) with this exact schema:",
    "{",
    '  "signals": [',
    "    {",
    `      "title": "Compelling short title in ${lang} (max 52 chars)",`,
    `      "topic": "Clean topic phrasing in ${lang} (1 short sentence)",`,
    `      "pitch_summary": "1-2 crisp sentences in ${lang} explaining the exact non-obvious angle",`,
    `      "viewer_value": "1 specific, concrete takeaway or practical tool in ${lang}",`,
    `      "research_basis": "1 sentence in ${lang} naming the real verifiable source, mechanism, or study",`,
    `      "key_points": ["Short point 1", "Point 2", "Point 3", "Point 4"],`,
    `      "hook": "Opening 2-second tension/paradox hook in ${lang}",`,
    '      "recommended_tier": "t1 | t2 | t3 | t4 | t5",',
    `      "recommended_reason": "3-6 words in Russian explaining why this format fits",`,
    '      "music_mood": "dark | calm | tension"',
    "    }",
    "  ]",
    "}",
  ].join("\n");

  // Worker ctx.waitUntil() has a 30s hard limit: disable thinking latency and race primary Flash models
  const attemptErrors = [];

  async function trySignalModel({ model, useSearch, timeoutMs }) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const buildPayload = (disableThinking) => {
      const p = {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.75, maxOutputTokens: 2048 },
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
      const parsed = parseJsonArrayOrObject(rawText);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.signals) ? parsed.signals : []);
      const valid = list
        .filter((s) => s && s.title && (s.pitch_summary || s.viewer_value))
        .slice(0, clamped)
        .map((s, idx) => ({
          ...s,
          recommended_tier:
            s.recommended_tier ||
            (calPlan.gaps[idx] ? calPlan.gaps[idx].recommendedTier : "t4"),
          _target_slot: calPlan.gaps[idx] || null,
          _signal_discovery: true,
          _worker_pitch: true,
          _model: model,
          _has_live_research: useSearch,
        }));
      if (valid.length > 0) {
        return { signals: valid, error: "", profile };
      }
      const err = `${model}:0_valid`;
      attemptErrors.push(err);
      throw new Error(err);
    } catch (err) {
      const rawMsg = err?.message || String(err);
      const msg = rawMsg.startsWith(model) ? rawMsg : `${model}${useSearch ? "+s" : ""}:${rawMsg.slice(0, 60)}`;
      if (!attemptErrors.includes(msg)) attemptErrors.push(msg);
      console.error(`[signals:${model}] search=${useSearch} error:`, msg);
      throw new Error(msg);
    }
  }

  const primaryBatch = [
    { model: "gemini-flash-latest", useSearch: false, timeoutMs: 14000 },
    { model: "gemini-3.5-flash-lite", useSearch: false, timeoutMs: 14000 },
  ];
  try {
    return await Promise.any(primaryBatch.map((cfg) => trySignalModel(cfg)));
  } catch {
    // Fall back to gemini-3.8-flash with remaining budget
  }

  try {
    return await trySignalModel({ model: "gemini-3.8-flash", useSearch: false, timeoutMs: 10000 });
  } catch {
    return { signals: [], error: attemptErrors.join(" | ") || "Gemini signals timeout", profile };
  }
}

export async function sendDailySignals(env, chatId, count = 3) {
  try {
  const brand = await getActiveBrand(env);
  await cleanStalePitches(env, brand, { maxAgeHours: 48 });
  const profile = await getBrandProfile(env, brand);
  const voice = profile.default_voice || env.DEFAULT_VOICE || "Algenib";
  const { signals, error } = await discoverDailySignals(env, brand, count);

  if (!signals.length) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: `⚠️ Не удалось подобрать свежие сигналы для ${profile.display_name} (${error}). Попробуй позже: /signals`,
    });
    return 0;
  }

  const baseId = makeJobId();
  for (let i = 0; i < signals.length; i += 1) {
    const sig = signals[i];
    const jobId = makeSignalJobId(baseId, i);
    const topic = String(sig.topic || sig.title || "").trim();

    const tgResp = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: formatSignalCardHtml(jobId, brand, sig, i, signals.length),
      parse_mode: "HTML",
      reply_markup: buildPitchKeyboard(jobId),
    });
    const msgId = tgResp?.result?.message_id || null;

    await env.DB.prepare(
      `INSERT INTO jobs (job_id, brand_slug, topic, voice, status, telegram_message_id, script_json, video_meta_json, updated_at)
       VALUES (?, ?, ?, ?, 'signal_pitch', ?, ?, '{}', datetime('now'))
       ON CONFLICT(job_id) DO UPDATE SET
         status = 'signal_pitch',
         telegram_message_id = excluded.telegram_message_id,
         script_json = excluded.script_json,
         updated_at = datetime('now')`
    )
      .bind(jobId, brand, topic, voice, msgId, JSON.stringify(sig))
      .run();
  }
  return signals.length;
  } catch (err) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: `⚠️ Ошибка подбора тем: ${String(err).slice(0, 180)}`,
    }).catch(() => {});
    return 0;
  }
}

export async function handleSignalsCommand(env, ctx, chatId, trimmed) {
  const arg = trimmed.replace(/^\/signals(@\S+)?\s*/i, "").trim();
  const parsedCount = parseInt(arg, 10);
  const count = !Number.isNaN(parsedCount) && parsedCount >= 1 && parsedCount <= 5 ? parsedCount : 3;
  const active = await getActiveBrand(env);
  const profile = await getBrandProfile(env, active);

  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `📡 Ищу ${count} свежие темы дня для «${profile.display_name}» (${profile.slug})...\nКарточки придут через ~15–20 секунд.`,
  });
  ctx.waitUntil(sendDailySignals(env, chatId, count));
}

export async function handleSignalsCallback(env, ctx, chatId, cb, arg) {
  const parsedCount = parseInt(arg, 10);
  const count = !Number.isNaN(parsedCount) && parsedCount >= 1 && parsedCount <= 5 ? parsedCount : 3;
  const active = await getActiveBrand(env);
  const profile = await getBrandProfile(env, active);

  await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: `📡 Ищу ${count} свежие темы...`,
  });
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `📡 Ищу ${count} свежие темы дня для «${profile.display_name}» (~15–20 сек)...`,
  });
  ctx.waitUntil(sendDailySignals(env, chatId, count));
}
