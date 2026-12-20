/**
 * MediaLoop OS — Stage 4.1.2 Brand-Agnostic Competitor Intelligence & 1-Tap Management UI
 * Tracks per-project competitors in D1, computes Outlier Scores, and injects top
 * breakthrough hook patterns into /signals and /new prompts.
 */

import { RENDER_WORKFLOW, dispatchWorkflow, escapeHtml, makeJobId, sendText, tgApi } from "./telegram.js";
import { getActiveBrand, getBrandProfile } from "./brands.js";
import { getUiLang, t } from "./i18n.js";

function normalizeHandle(raw) {
  let s = String(raw || "").trim();
  s = s.replace(/^https?:\/\/(www\.)?youtube\.com\//i, "").split(/[/?#]/)[0].trim();
  if (!s) return "";
  if (!s.startsWith("@")) s = `@${s}`;
  return s.slice(0, 64);
}

function fmtNum(n) {
  return Number(n || 0).toLocaleString("ru-RU").replace(/\u00a0/g, " ");
}

export async function listCompetitors(env, brandSlug) {
  try {
    const res = await env.DB.prepare(
      `SELECT handle, channel_id, channel_title, subscribers, median_views, updated_at
       FROM competitors
       WHERE brand_slug = ? AND status = 'active'
       ORDER BY subscribers DESC, handle ASC`
    ).bind(brandSlug).all();
    return res?.results || [];
  } catch {
    return [];
  }
}

export async function addCompetitor(env, brandSlug, rawHandle, meta = {}) {
  const handle = normalizeHandle(rawHandle);
  if (!handle) return null;
  await env.DB.prepare(
    `INSERT INTO competitors (brand_slug, platform, handle, channel_id, channel_title, subscribers, median_views, status, updated_at)
     VALUES (?, 'youtube', ?, ?, ?, ?, ?, 'active', datetime('now'))
     ON CONFLICT(brand_slug, platform, handle) DO UPDATE SET
       channel_id = CASE WHEN excluded.channel_id != '' THEN excluded.channel_id ELSE competitors.channel_id END,
       channel_title = CASE WHEN excluded.channel_title != '' THEN excluded.channel_title ELSE competitors.channel_title END,
       subscribers = CASE WHEN excluded.subscribers > 0 THEN excluded.subscribers ELSE competitors.subscribers END,
       median_views = CASE WHEN excluded.median_views > 0 THEN excluded.median_views ELSE competitors.median_views END,
       status = 'active',
       updated_at = datetime('now')`
  )
    .bind(
      brandSlug,
      handle,
      String(meta.channel_id || ""),
      String(meta.channel_title || ""),
      Math.max(0, Number(meta.subscribers) || 0),
      Math.max(0, Number(meta.median_views) || 0)
    )
    .run();
  return handle;
}

export async function removeCompetitor(env, brandSlug, rawHandle) {
  const handle = normalizeHandle(rawHandle);
  if (!handle) return false;
  const res = await env.DB.prepare(
    `DELETE FROM competitors WHERE brand_slug = ? AND lower(handle) = lower(?)`
  ).bind(brandSlug, handle).run();
  return Boolean(res?.meta?.changes > 0);
}

export async function upsertCompetitorScan(env, payload) {
  const brandSlug = String(payload?.brand_slug || (await getActiveBrand(env))).trim();
  const channels = Array.isArray(payload?.channels) ? payload.channels : [];
  const outliers = Array.isArray(payload?.outliers) ? payload.outliers : [];

  for (const ch of channels) {
    if (!ch?.handle) continue;
    await addCompetitor(env, brandSlug, ch.handle, {
      channel_id: ch.channel_id || "",
      channel_title: ch.channel_title || "",
      subscribers: ch.subscribers || 0,
      median_views: ch.median_views || 0,
    });
  }

  let savedOutliers = 0;
  for (const o of outliers) {
    const vid = String(o?.video_id || "").trim();
    if (!vid) continue;
    await env.DB.prepare(
      `INSERT INTO competitor_outliers (
         brand_slug, platform, handle, video_id, title, url, published_at,
         duration_sec, views, likes, comments, median_views, outlier_score, analysis_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(brand_slug, platform, video_id) DO UPDATE SET
         views = excluded.views,
         likes = excluded.likes,
         comments = excluded.comments,
         median_views = excluded.median_views,
         outlier_score = excluded.outlier_score,
         analysis_json = CASE WHEN excluded.analysis_json != '{}' THEN excluded.analysis_json ELSE competitor_outliers.analysis_json END,
         updated_at = datetime('now')`
    )
      .bind(
        brandSlug,
        String(o.platform || "youtube"),
        normalizeHandle(o.handle || ""),
        vid,
        String(o.title || "").slice(0, 240),
        String(o.url || "").slice(0, 300),
        o.published_at ? String(o.published_at) : null,
        Math.max(0, Number(o.duration_sec) || 0),
        Math.max(0, Number(o.views) || 0),
        Math.max(0, Number(o.likes) || 0),
        Math.max(0, Number(o.comments) || 0),
        Math.max(0, Number(o.median_views) || 0),
        Number(o.outlier_score) || 1.0,
        JSON.stringify(o.analysis || {})
      )
      .run();
    savedOutliers += 1;
  }

  return { ok: true, brand_slug: brandSlug, updated_channels: channels.length, saved_outliers: savedOutliers };
}

export async function getTopCompetitorOutliers(env, brandSlug, limit = 8) {
  try {
    const res = await env.DB.prepare(
      `SELECT handle, video_id, title, url, duration_sec, views, likes, comments, median_views, outlier_score, analysis_json
       FROM competitor_outliers
       WHERE brand_slug = ?
       ORDER BY outlier_score DESC, views DESC
       LIMIT ?`
    ).bind(brandSlug, limit).all();
    return res?.results || [];
  } catch {
    return [];
  }
}

export async function getCompetitorInsightsForPrompt(env, brandSlug) {
  const rows = await getTopCompetitorOutliers(env, brandSlug, 5);
  if (!rows.length) return "";
  const lines = rows.map((r, i) => {
    let analysis = {};
    try {
      analysis = JSON.parse(r.analysis_json || "{}");
    } catch {}
    const hook = analysis.hook_pattern ? ` | Hook: ${analysis.hook_pattern}` : "";
    const adapt = analysis.adaptation_angle ? ` | Adapt: ${analysis.adaptation_angle}` : "";
    return `${i + 1}. [${Number(r.outlier_score).toFixed(1)}x outlier] ${r.handle}: "${String(r.title).slice(0, 80)}" (${r.views} views vs ${r.median_views} median)${hook}${adapt}`;
  });
  return [
    "COMPETITOR OUTLIER BREAKTHROUGHS (High-performing niche patterns — adapt the underlying mechanism & hook structure originally, NEVER copy verbatim):",
    ...lines,
  ].join("\n");
}

export async function buildCompetitorsDashboard(env, brandSlug, lang) {
  const profile = await getBrandProfile(env, brandSlug);
  const comps = await listCompetitors(env, profile.slug);
  const outliers = await getTopCompetitorOutliers(env, profile.slug, 5);

  if (!comps.length) {
    return {
      count: 0,
      text: `🕵️ <b>${escapeHtml(t(lang, "comp_header"))}: ${escapeHtml(profile.display_name)}</b> (<code>${escapeHtml(profile.slug)}</code>)\n\n${escapeHtml(t(lang, "comp_empty"))}`,
    };
  }

  const lines = [
    `🕵️ <b>${escapeHtml(t(lang, "comp_header"))}: ${escapeHtml(profile.display_name)}</b> (<code>${escapeHtml(profile.slug)}</code>)`,
    "",
    `<b>${escapeHtml(t(lang, "comp_tracked"))} (${comps.length}):</b>`,
  ];
  for (const c of comps.slice(0, 12)) {
    const med = c.median_views > 0 ? ` • ${t(lang, "comp_median_short")} ~${fmtNum(c.median_views)}` : "";
    lines.push(`• <code>${escapeHtml(c.handle)}</code>${med}`);
  }

  if (outliers.length) {
    lines.push("", `🔥 <b>${escapeHtml(t(lang, "comp_top_outliers"))}:</b>`);
    outliers.forEach((o, i) => {
      lines.push(
        `${i + 1}. <b>${Number(o.outlier_score).toFixed(1)}×</b> (${fmtNum(o.views)} / ${fmtNum(o.median_views)}) ${escapeHtml(o.handle)} — ${escapeHtml(String(o.title).slice(0, 58))}`
      );
    });
  }

  return { count: comps.length, text: lines.join("\n") };
}

export async function sendCompetitorsManager(env, chatId, lang) {
  const active = await getActiveBrand(env);
  const comps = await listCompetitors(env, active);
  const header = `📋 <b>${escapeHtml(t(lang, "comp_manage_title"))}</b> (<code>${escapeHtml(active)}</code>)`;
  if (!comps.length) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: `${header}\n\n${escapeHtml(t(lang, "comp_manage_empty"))}`,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [
            { text: t(lang, "btn_discover_comp"), callback_data: "comp_discover:run" },
            { text: t(lang, "btn_add_comp_manual"), callback_data: "comp_add_help:show" },
          ],
          [{ text: t(lang, "btn_back_comp"), callback_data: "comp_open:dashboard" }],
        ],
      },
    });
    return;
  }

  const keyboard = comps.slice(0, 15).map((c) => [
    {
      text: `${t(lang, "btn_del_prefix")} ${c.handle}`,
      callback_data: `comp_del:${c.handle}`,
    },
  ]);
  keyboard.push([
    { text: t(lang, "btn_add_comp_manual"), callback_data: "comp_add_help:show" },
    { text: t(lang, "btn_discover_comp"), callback_data: "comp_discover:run" },
  ]);
  keyboard.push([{ text: t(lang, "btn_back_comp"), callback_data: "comp_open:dashboard" }]);

  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `${header}\n\n${escapeHtml(t(lang, "comp_manage_hint"))}`,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: keyboard },
  });
}

export async function handleCompetitorsCommand(env, chatId) {
  const lang = await getUiLang(env);
  const active = await getActiveBrand(env);
  const { count, text } = await buildCompetitorsDashboard(env, active, lang);
  const manageLabel = count > 0 ? `${t(lang, "btn_manage_comp")} (${count})` : t(lang, "btn_manage_comp");
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          { text: t(lang, "btn_scan_comp"), callback_data: "comp_scan:run" },
          { text: t(lang, "btn_discover_comp"), callback_data: "comp_discover:run" },
        ],
        [
          { text: manageLabel, callback_data: "comp_manage:list" },
          { text: t(lang, "btn_add_comp_manual"), callback_data: "comp_add_help:show" },
        ],
      ],
    },
  });
}

export async function handleAddCompetitorCommand(env, chatId, trimmed) {
  const lang = await getUiLang(env);
  const arg = trimmed.replace(/^\/add_comp(@\S+)?\s*/i, "").trim();
  const handle = normalizeHandle(arg);
  if (!handle) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: t(lang, "comp_usage"),
      parse_mode: "HTML",
    });
    return;
  }
  const active = await getActiveBrand(env);
  await addCompetitor(env, active, handle);
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `✅ ${escapeHtml(t(lang, "comp_added"))} <b>${escapeHtml(active)}</b>: <code>${escapeHtml(handle)}</code>`,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          { text: t(lang, "btn_scan_comp"), callback_data: "comp_scan:run" },
          { text: t(lang, "btn_manage_comp"), callback_data: "comp_manage:list" },
        ],
      ],
    },
  });
}

export async function handleDelCompetitorCommand(env, chatId, trimmed) {
  const lang = await getUiLang(env);
  const arg = trimmed.replace(/^\/del_comp(@\S+)?\s*/i, "").trim();
  const active = await getActiveBrand(env);
  const ok = await removeCompetitor(env, active, arg);
  await sendText(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    ok ? `🗑 ${t(lang, "comp_removed")}: ${normalizeHandle(arg)}` : `⚠️ ${t(lang, "comp_not_found")}`
  );
}

export async function handleCompetitorsCallback(env, chatId, cb, action, arg) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  const active = await getActiveBrand(env);

  if (action === "comp_open") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "btn_competitors") });
    await handleCompetitorsCommand(env, chatId);
    return true;
  }

  if (action === "comp_manage") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    await sendCompetitorsManager(env, chatId, lang);
    return true;
  }

  if (action === "comp_add_help") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: t(lang, "comp_usage"),
      parse_mode: "HTML",
    });
    return true;
  }

  if (action === "comp_add") {
    const saved = await addCompetitor(env, active, arg);
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: saved ? `✅ ${saved}` : "Invalid" });
    if (saved) {
      await sendText(token, chatId, `✅ ${t(lang, "comp_added")} ${active}: ${saved}`);
    }
    return true;
  }

  if (action === "comp_del") {
    const ok = await removeCompetitor(env, active, arg);
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: ok ? `🗑 ${arg}` : t(lang, "comp_not_found"),
    });
    await sendCompetitorsManager(env, chatId, lang);
    return true;
  }

  if (action === "comp_scan" || action === "comp_discover") {
    const mode = action === "comp_scan" ? "sync_competitors" : "discover_competitors";
    const msgKey = action === "comp_scan" ? "comp_scan_started" : "comp_discover_started";
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand: active,
      topic: mode,
      voice: env.DEFAULT_VOICE || "Algenib",
      job_id: makeJobId(),
      mode,
      tier: "t4",
    });
    if (!dispatch.ok) {
      await sendText(token, chatId, `⚠️ Dispatch failed: ${dispatch.error}`);
      return true;
    }
    await sendText(token, chatId, `🔄 ${t(lang, msgKey)}`);
    return true;
  }

  if (action === "comp_breakouts") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🚀 Ищу малые прорывы..." });
    const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand: active,
      topic: "breakout_hunter",
      voice: env.DEFAULT_VOICE || "Algenib",
      job_id: makeJobId(),
      mode: "breakout_hunter",
      tier: "t4",
    });
    if (!dispatch.ok) {
      await sendText(token, chatId, `⚠️ Не удалось запустить поиск прорывов: ${dispatch.error}`);
      return true;
    }
    await sendText(token, chatId, `🚀 Запустил охоту за прорывными роликами на малых каналах для ${active} (~20–40 сек)...`);
    return true;
  }

  return false;
}
