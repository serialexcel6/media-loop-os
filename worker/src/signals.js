/**
 * MediaLoop OS — Stage 3.1 Brand-Agnostic Autonomous Signals Engine
 * Reads niche, language, rubrics, and research sources dynamically from D1 Brand Cartridge.
 */

import { freshSignals, topicHistory } from "./signalMemory.js";
import { escapeHtml, makeJobId, parseJsonBlock, tgApi } from "./telegram.js";
import { buildPitchKeyboard } from "./pitch.js";
import { getActiveBrand, getBrandProfile } from "./brands.js";
import { ukrainianPurityRule } from "./uk_purity.js";
import { getTodayConveyorHint, getTopInsightsForPrompt } from "./analytics.js";
import { getCompetitorInsightsForPrompt } from "./competitors.js";
import { getUpcomingCalendarGaps } from "./queue.js";
import { tavilySearch } from "./tavily.js";
import { getUiLang, langPromptName, t } from "./i18n.js";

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

export function formatSignalCardHtml(jobId, brand, signal, idx, total, uiLang = "en") {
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

  const parts = [t(uiLang, "sig_hdr", { idx: idx + 1, total, title: escapeHtml(title) })];
  if (summary) parts.push(`📌 ${escapeHtml(summary)}`);
  if (value) parts.push(t(uiLang, "sig_value", { val: escapeHtml(value) }));
  if (research) parts.push(t(uiLang, "sig_basis", { val: escapeHtml(research) }));
  if (points.length) {
    parts.push(t(uiLang, "sig_points", { lines: points.map((p) => `• ${escapeHtml(p)}`).join("\n") }));
  }
  if (hook) parts.push(t(uiLang, "sig_hook", { val: escapeHtml(hook) }));
  const targetSlot = signal._target_slot || null;
  if (targetSlot && targetSlot.label) {
    const plat = targetSlot.targetPlatforms ? ` (${escapeHtml(targetSlot.targetPlatforms)})` : "";
    parts.push(t(uiLang, "sig_slot", { label: escapeHtml(targetSlot.label), plat }));
  }
  const recLine = recReason
    ? t(uiLang, "sig_rec_with", { tier: escapeHtml(recTier), reason: escapeHtml(recReason) })
    : t(uiLang, "sig_rec_plain", { tier: escapeHtml(recTier) });
  parts.push(`${recLine}\n<code>[${escapeHtml(brand)} • Job: ${escapeHtml(jobId)}]</code>`);
  return parts.join("\n\n");
}

function _normTopicKey(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .slice(0, 64);
}

export function partitionEternalTopics(jobRows = [], videoRows = []) {
  const viewsList = videoRows
    .map((v) => Number(v.views || 0))
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  const median = viewsList.length
    ? viewsList[Math.floor(viewsList.length / 2)]
    : 0;
  const viralThreshold = Math.max(Math.round(median * 1.6), 1500);

  const sequelKeys = new Set();
  const sequels = [];
  const sortedVideos = [...videoRows].sort((a, b) => Number(b.views || 0) - Number(a.views || 0));
  for (const v of sortedVideos) {
    const title = String(v.title || "").replace(/\s+/g, " ").trim();
    const views = Number(v.views || 0);
    if (!title) continue;
    const isHit = views >= viralThreshold;
    if (isHit) {
      const k = _normTopicKey(title);
      if (k && !sequelKeys.has(k)) {
        sequelKeys.add(k);
        sequels.push({ title, views, platform: String(v.platform || "") });
        if (sequels.length >= 12) break;
      }
    }
  }

  const blockedKeys = new Set();
  const blocked = [];
  const addBlocked = (raw) => {
    const clean = String(raw || "").replace(/\s+/g, " ").trim();
    if (!clean || clean.length < 4) return;
    const k = _normTopicKey(clean);
    if (!k || blockedKeys.has(k) || sequelKeys.has(k)) return;
    blockedKeys.add(k);
    blocked.push(clean);
  };

  for (const r of jobRows) {
    if (r.topic) addBlocked(r.topic);
    try {
      const s = JSON.parse(r.script_json || "{}");
      if (s.title) addBlocked(s.title);
    } catch {}
  }
  for (const v of videoRows) {
    if (v.title) addBlocked(v.title);
  }

  return {
    medianViews: median,
    viralThreshold,
    sequels,
    blocked: blocked.slice(0, 120),
    totalHistorical: blocked.length + sequels.length,
  };
}

export async function getEternalTopicLedger(env, brand) {
  try {
    const [jobsRes, vidsRes] = await Promise.all([
      env.DB.prepare(
        `SELECT topic, script_json FROM jobs WHERE brand_slug = ? AND status NOT IN ('skipped', 'archived', 'signal_pitch') ORDER BY created_at DESC LIMIT 400`
      ).bind(brand).all().catch(() => ({ results: [] })),
      env.DB.prepare(
        `SELECT title, platform, views FROM analytics_videos WHERE brand_slug = ? ORDER BY views DESC LIMIT 250`
      ).bind(brand).all().catch(() => ({ results: [] })),
    ]);
    const ledger = partitionEternalTopics(jobsRes?.results || [], vidsRes?.results || []);
    const parts = [];
    if (ledger.blocked.length) {
      parts.push(
        `ETERNAL TOPIC MEMORY — PERMANENTLY COVERED (${ledger.blocked.length} topics; NEVER repeat or rephrase these):`,
        ...ledger.blocked.map((t) => `- ${t}`)
      );
    }
    if (ledger.sequels.length) {
      parts.push(
        "",
        `VIRAL HITS — SEQUEL / EXPANSION ALLOWED (these reached at least ${ledger.viralThreshold} views; you MAY propose a fresh Part 2, deeper mechanism, or opposite angle that builds on them — never a verbatim remake):`,
        ...ledger.sequels.map((s) => `- ${s.title} (${s.platform || "video"}, ${s.views} views)`)
      );
    }
    return {
      ...ledger,
      promptBlock: parts.length ? parts.join("\n") : "No prior topics yet.",
    };
  } catch {
    return { medianViews: 0, viralThreshold: 1500, sequels: [], blocked: [], totalHistorical: 0, promptBlock: "No prior topics yet." };
  }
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

async function fetchLiveResearchBriefForSignals(env, profile) {
  if (!env?.TAVILY_API_KEY) return { text: "", count: 0 };
  const niche = String(profile?.niche || "").replace(/\s+/g, " ").trim().slice(0, 90);
  const pillars = Array.isArray(profile?.content_pillars) ? profile.content_pillars.slice(0, 2).join(" ") : "";
  const year = new Date().getUTCFullYear();
  const qStudy = `${niche || pillars || "human behavior psychology"} new study research findings ${year}`.trim();
  const qDebate = `${pillars || niche || "relationships boundaries"} viral discussion debate insights ${year}`.trim();

  const [r1, r2] = await Promise.all([
    tavilySearch(env, qStudy, { maxResults: 4, days: 90, timeoutMs: 3800 }).catch(() => ({ ok: false, results: [] })),
    tavilySearch(env, qDebate, { maxResults: 4, days: 30, timeoutMs: 3800 }).catch(() => ({ ok: false, results: [] })),
  ]);

  const seen = new Set();
  const merged = [];
  for (const r of [...(r1?.results || []), ...(r2?.results || [])]) {
    const key = String(r.url || r.title || "").toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(r);
    if (merged.length >= 6) break;
  }
  if (!merged.length) return { text: "", count: 0 };
  const lines = [
    `LIVE WEB RESEARCH BRIEF (Tavily, ${year} — REAL RETRIEVED SOURCES):`,
    "Use these real current findings/debates as raw intellectual fuel; ground each signal's research_basis in a real verifiable mechanism or source (NEVER invent fake studies or fake percentages):",
    ...merged.map((r, i) => `${i + 1}. ${r.title} — ${r.content.slice(0, 220)}`),
  ];
  return { text: lines.join("\n"), count: merged.length };
}

export async function discoverDailySignals(env, brandSlug, count = 3, targetTier = "") {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    return { signals: [], error: "GEMINI_API_KEY is not configured in Worker" };
  }

  const uiLang = await getUiLang(env);
  const profile = await getBrandProfile(env, brandSlug);
  const clamped = Math.max(1, Math.min(5, Number(count) || 3));
  const lang = profile.language_name;
  const ukPurity = ukrainianPurityRule(lang, profile?.raw_config?.language_rules);
  const topicLedger = await getEternalTopicLedger(env, profile.slug);
  const [analyticsBlock, compBlock, liveBrief, history] = await Promise.all([
    topicHistory(env, profile.slug, topicLedger),
    getTopInsightsForPrompt(env, profile.slug),
    getCompetitorInsightsForPrompt(env, profile.slug),
    fetchLiveResearchBriefForSignals(env, profile),
  ]);
  const normTier = ["t1", "t2", "t3", "t4", "t5"].includes(String(targetTier || "").toLowerCase())
    ? String(targetTier).toLowerCase()
    : "";
  const tierHints = {
    t1: "TARGET FORMAT LOCK: T1 (8-10s punchy vertical quote/insight card for IG Stories / Reels). Every topic MUST have a razor-sharp 1-sentence paradox hook that hits instantly in 2 seconds. Set recommended_tier to 't1' for ALL signals.",
    t2: "TARGET FORMAT LOCK: T2 (7-8 slide swipeable photo carousel for IG Post / TikTok Carousel). Every topic MUST have a clear 5-step / 5-sign breakdown ideal for saves and swipes. Set recommended_tier to 't2' for ALL signals.",
    t4: "TARGET FORMAT LOCK: T4 (36-46s retention short video for YT Shorts / IG Reels / TikTok). Every topic MUST have a strong narrative tension arc. Set recommended_tier to 't4' for ALL signals.",
    t5: "TARGET FORMAT LOCK: T5 (cinematic short video). Set recommended_tier to 't5' for ALL signals.",
  };
  const tierLockBlock = normTier && tierHints[normTier] ? tierHints[normTier] : "";
  const todaySlot = getTodayConveyorHint();
  let calPlan = { horizonDays: 7, occupiedInHorizon: 0, gaps: [] };
  try {
    const nowIso = new Date().toISOString();
    const weekEndIso = new Date(Date.now() + 7 * 86400_000).toISOString();
    const slotRes = await env.DB.prepare(
      `SELECT scheduled_utc, platform, format, status FROM calendar_slots
       WHERE brand_slug = ? AND status != 'skipped' AND scheduled_utc >= ? AND scheduled_utc <= ?
       ORDER BY scheduled_utc ASC LIMIT 40`
    ).bind(profile.slug, nowIso, weekEndIso).all();
    const allSlots = slotRes?.results || [];
    if (allSlots.length > 0) {
      const filledDays = new Set(
        allSlots.filter((s) => s.status === "ready" || s.status === "published").map((s) => String(s.scheduled_utc).slice(0, 10))
      );
      const emptyPrimary = allSlots.filter(
        (s) => s.status === "empty" && ["shorts", "video", "reels", "carousel", "stories"].includes(String(s.format || ""))
      );
      calPlan = {
        horizonDays: 7,
        occupiedInHorizon: filledDays.size,
        gaps: emptyPrimary.slice(0, clamped).map((s) => {
          const fmt = String(s.format || "shorts");
          const recTier = fmt === "carousel" ? "t2" : (fmt === "stories" ? "t1" : "t4");
          const dt = String(s.scheduled_utc || "").slice(5, 16).replace("T", " ");
          return {
            label: `${dt} UTC`,
            tzLabel: t(uiLang, "tz_kyiv"),
            expectedFormat: fmt,
            recommendedTier: recTier,
            targetPlatforms: `${s.platform}/${fmt}`,
          };
        }),
      };
    }
  } catch {}
  if (!calPlan.gaps.length) {
    calPlan = await getUpcomingCalendarGaps(env, profile.slug, clamped, 14).catch(() => ({
      horizonDays: 14,
      occupiedInHorizon: 0,
      gaps: [],
    }));
  }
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
  const avoidBlock = topicLedger.promptBlock;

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
    liveBrief.text ? `\n${liveBrief.text}` : "",
    tierLockBlock ? `\n${tierLockBlock}` : "",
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
    `      "recommended_reason": "3-6 words in ${langPromptName(uiLang)} explaining why this format fits",`,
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
      const candidates = list.filter(signal => signal && typeof signal.title === "string" &&
        signal.title.trim() && (signal.pitch_summary || signal.viewer_value));
      // Keep the original gap index even when a neighbouring idea was already covered.
      const valid = candidates.slice(0, clamped).map((s, idx) => ({
          ...s,
          recommended_tier:
            normTier ||
            s.recommended_tier ||
            (calPlan.gaps[idx] ? calPlan.gaps[idx].recommendedTier : "t4"),
          _target_slot: normTier ? null : (calPlan.gaps[idx] || null),
          _signal_discovery: true,
          _worker_pitch: true,
          _model: model,
          _has_live_research: useSearch || liveBrief.count > 0,
        }));
      if (valid.length > 0) {
        const signals = freshSignals(valid, history);
        if (!signals.length) return { signals: [], error: "covered", profile };
        return { signals, error: "", profile };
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
    return await Promise.any(primaryBatch.map(async config => {
      const result = await trySignalModel(config);
      if (result.error === "covered") throw new Error("covered");
      return result;
    }));
  } catch (error) {
    // Let the other in-flight model finish, but never spend a retry on duplicates.
    if (error.errors?.some(item => item.message === "covered")) {
      return { signals: [], error: "covered", profile };
    }
    // Fall back to gemini-3.8-flash with remaining budget
  }

  try {
    return await trySignalModel({ model: "gemini-3.8-flash", useSearch: false, timeoutMs: 10000 });
  } catch {
    return { signals: [], error: attemptErrors.join(" | ") || "Gemini signals timeout", profile };
  }
}

export async function sendDailySignals(env, chatId, count = 3, targetTier = "") {
  const uiLang = await getUiLang(env);
  try {
    const brand = await getActiveBrand(env);
    await cleanStalePitches(env, brand, { maxAgeHours: 48 });
    const profile = await getBrandProfile(env, brand);
    const voice = profile.default_voice || env.DEFAULT_VOICE || "Algenib";
    const { signals, error } = await discoverDailySignals(env, brand, count, targetTier);

    if (!signals.length) {
      await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: chatId,
        text: error === "covered" ? t(uiLang, "sig_covered") : t(uiLang, "sig_fail", { name: profile.display_name, err: error }),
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
        text: formatSignalCardHtml(jobId, brand, sig, i, signals.length, uiLang),
        parse_mode: "HTML",
        reply_markup: buildPitchKeyboard(jobId, uiLang),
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
      text: t(uiLang, "sig_err", { err: String(err).slice(0, 180) }),
    }).catch(() => {});
    return 0;
  }
}

export async function handleSignalsCommand(env, ctx, chatId, trimmed) {
  const uiLang = await getUiLang(env);
  const arg = trimmed.replace(/^\/signals(@\S+)?\s*/i, "").trim();
  const parsedCount = parseInt(arg, 10);
  const count = !Number.isNaN(parsedCount) && parsedCount >= 1 && parsedCount <= 5 ? parsedCount : 3;
  const active = await getActiveBrand(env);
  const profile = await getBrandProfile(env, active);

  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: t(uiLang, "sig_searching_cmd", { count, name: profile.display_name, slug: profile.slug }),
  });
  ctx.waitUntil(sendDailySignals(env, chatId, count));
}

export async function handleSignalsCallback(env, ctx, chatId, cb, arg) {
  const uiLang = await getUiLang(env);
  const [rawCnt, rawTier] = String(arg || "3").split("|");
  const parsedCount = parseInt(rawCnt, 10);
  const count = !Number.isNaN(parsedCount) && parsedCount >= 1 && parsedCount <= 5 ? parsedCount : 3;
  const targetTier = ["t1", "t2", "t3", "t4", "t5"].includes(String(rawTier || "").toLowerCase())
    ? String(rawTier).toLowerCase()
    : "";
  const tierLabel =
    targetTier === "t1"
      ? t(uiLang, "sig_tier_t1")
      : targetTier === "t2"
        ? t(uiLang, "sig_tier_t2")
        : targetTier === "t4"
          ? t(uiLang, "sig_tier_t4")
          : "";
  const active = await getActiveBrand(env);
  const profile = await getBrandProfile(env, active);

  await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: t(uiLang, "sig_toast_search", { count, tier: tierLabel }),
  });
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: t(uiLang, "sig_searching_cb", { count, tier: tierLabel, name: profile.display_name }),
  });
  ctx.waitUntil(sendDailySignals(env, chatId, count, targetTier));
}
