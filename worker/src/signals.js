/**
 * MediaLoop OS — Stage 3 Autonomous Signals Engine
 * Daily research-backed topic discovery (Gemini + Google Search), D1 deduplication,
 * and 1-tap T1–T5 launch cards for Morning Page & /signals.
 */

import { escapeHtml, makeJobId, parseJsonBlock, tgApi } from "./telegram.js";
import { buildPitchKeyboard } from "./pitch.js";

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
  const recLine = recReason
    ? `✨ <b>Рекомендую ${escapeHtml(recTier)}:</b> ${escapeHtml(recReason)}`
    : `✨ <b>Рекомендую формат:</b> ${escapeHtml(recTier)}`;
  parts.push(`${recLine}\n<code>[${escapeHtml(brand)} • Job: ${escapeHtml(jobId)}]</code>`);
  return parts.join("\n\n");
}

export async function getRecentTopicTitles(env, brand, limit = 30) {
  try {
    const rows = await env.DB.prepare(
      `SELECT topic, script_json FROM jobs WHERE brand_slug = ? ORDER BY created_at DESC LIMIT ?`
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

export async function discoverDailySignals(env, brand, count = 3) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    return { signals: [], error: "GEMINI_API_KEY is not configured in Worker" };
  }

  const clamped = Math.max(1, Math.min(5, Number(count) || 3));
  const lang = brand.endsWith("-uk") ? "Ukrainian (uk)" : "English (en)";
  const avoidList = await getRecentTopicTitles(env, brand, 30);
  const avoidBlock = avoidList.length
    ? `AVOID repeating or overlapping with these already-covered topics:\n${avoidList.map((t) => `- ${t}`).join("\n")}`
    : "No prior topics yet.";

  const todayStr = new Date().toISOString().slice(0, 10);
  const prompt = [
    `You are the Autonomous Signals & Trend Discovery Brain of MediaLoop OS for an intellectual psychology brand (${brand}).`,
    `Today's date: ${todayStr}. Content language: ${lang}.`,
    `Task: Discover ${clamped} FRESH, distinct, high-retention psychology / behavioral-science topic ideas suitable for vertical short-form video (Shorts/Reels/TikTok) or carousels.`,
    "",
    "Strict editorial rules:",
    "- Every topic MUST be grounded in a REAL psychological mechanism, cognitive bias, neuroscience finding, or peer-reviewed behavioral concept (NEVER invent fake studies or fake percentages).",
    "- Diverse angles across the batch: mix cognitive traps, relationships/boundaries, self-sabotage/habits, social perception, or emotional regulation — never 2 similar topics in one batch.",
    "- Intellectual, calm, sharp, non-clickbait tone. No cheap pop-psych clichés.",
    avoidBlock,
    "",
    `Return ONLY valid JSON (no markdown commentary) with this exact schema:`,
    "{",
    '  "signals": [',
    "    {",
    `      "title": "Compelling short title in ${lang} (max 52 chars)",`,
    `      "topic": "Clean topic phrasing in ${lang} (1 short sentence)",`,
    `      "pitch_summary": "1-2 crisp sentences in ${lang} explaining the exact non-obvious angle",`,
    `      "viewer_value": "1 specific, concrete takeaway or practical tool in ${lang}",`,
    `      "research_basis": "1 sentence in ${lang} naming the real psychological effect/concept",`,
    `      "key_points": ["Short point 1", "Point 2", "Point 3", "Point 4"],`,
    `      "hook": "Opening 2-second tension/paradox hook in ${lang}",`,
    '      "recommended_tier": "t1 | t2 | t4 | t5",',
    `      "recommended_reason": "3-6 words in Russian explaining why this format fits",`,
    '      "music_mood": "dark | calm | tension"',
    "    }",
    "  ]",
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
      generationConfig: { temperature: 0.75 },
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
        signal: AbortSignal.timeout(20000),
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
      const parsed = parseJsonArrayOrObject(rawText);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.signals) ? parsed.signals : []);
      const valid = list
        .filter((s) => s && s.title && (s.pitch_summary || s.viewer_value))
        .slice(0, clamped)
        .map((s) => ({
          ...s,
          _signal_discovery: true,
          _worker_pitch: true,
          _model: model,
          _has_live_research: useSearch,
        }));
      if (valid.length > 0) {
        return { signals: valid, error: "" };
      }
      lastErr = `${model} returned 0 valid signals`;
    } catch (err) {
      lastErr = `${model}: ${String(err).slice(0, 120)}`;
      console.error(`[signals:${model}] search=${useSearch} error:`, lastErr);
    }
  }

  return { signals: [], error: lastErr || "Gemini signals timeout" };
}

export async function sendDailySignals(env, chatId, count = 3) {
  const brand = env.DEFAULT_BRAND || "channel-01-uk";
  const voice = env.DEFAULT_VOICE || "Algenib";
  const { signals, error } = await discoverDailySignals(env, brand, count);

  if (!signals.length) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: `⚠️ Не удалось подобрать свежие сигналы (${error}). Попробуй позже: /signals`,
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
}

export async function handleSignalsCommand(env, ctx, chatId, trimmed) {
  const arg = trimmed.replace(/^\/signals(@\S+)?\s*/i, "").trim();
  const parsedCount = parseInt(arg, 10);
  const count = !Number.isNaN(parsedCount) && parsedCount >= 1 && parsedCount <= 5 ? parsedCount : 3;

  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `📡 Ищу ${count} свежие темы дня с опорой на исследования (исключаю все прошлые ролики из D1)...\nКарточки придут через ~15–20 секунд.`,
  });
  ctx.waitUntil(sendDailySignals(env, chatId, count));
}

export async function handleSignalsCallback(env, ctx, chatId, cb, arg) {
  const parsedCount = parseInt(arg, 10);
  const count = !Number.isNaN(parsedCount) && parsedCount >= 1 && parsedCount <= 5 ? parsedCount : 3;

  await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: `📡 Ищу ${count} свежие темы...`,
  });
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `📡 Ищу ${count} свежие темы дня с опорой на исследования (~15–20 сек)...`,
  });
  ctx.waitUntil(sendDailySignals(env, chatId, count));
}
