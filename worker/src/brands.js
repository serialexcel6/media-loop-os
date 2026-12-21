/**
 * MediaLoop OS — Private Brand Cartridge Manager (D1 Cache + /brand + /sync_brands)
 * Keeps the engine 100% brand-agnostic: all niche, language, rubrics, research sources,
 * voice defaults, and design guides live in private Google Drive -> synced to Cloudflare D1.
 */

import { RENDER_WORKFLOW, dispatchWorkflow, escapeHtml, makeJobId, sendText, tgApi } from "./telegram.js";

export async function getActiveBrand(env) {
  try {
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'active_brand'`).first();
    const val = String(row?.value || "").trim();
    if (val && val !== "default") return val;
    const first = await env.DB.prepare(`SELECT slug FROM brands WHERE status = 'active' ORDER BY slug ASC LIMIT 1`).first();
    if (first?.slug) return String(first.slug).trim();
  } catch {}
  return env.DEFAULT_BRAND || "default";
}

export async function setActiveBrand(env, slug) {
  const clean = String(slug || "").trim();
  if (!clean) return getActiveBrand(env);
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('active_brand', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(clean).run();
  return clean;
}

export async function getBrandProfile(env, slug) {
  const target = String(slug || "").trim() || (await getActiveBrand(env));
  let row = null;
  try {
    row = await env.DB.prepare(
      `SELECT slug, display_name, language, default_voice, status, config_json, design_md, synced_at FROM brands WHERE slug = ?`
    ).bind(target).first();
  } catch {
    // Fallback if older schema without config_json hasn't migrated yet
    try {
      row = await env.DB.prepare(
        `SELECT slug, display_name, language, default_voice, status FROM brands WHERE slug = ?`
      ).bind(target).first();
    } catch {}
  }

  let cfg = {};
  try {
    cfg = row?.config_json ? JSON.parse(row.config_json) : {};
  } catch {}

  const langCode = String(cfg.language || row?.language || (target.endsWith("-uk") ? "uk" : "en")).trim();
  const langName = String(
    cfg.language_name || (langCode === "uk" ? "Ukrainian (uk)" : langCode === "ru" ? "Russian (ru)" : "English (en)")
  ).trim();

  return {
    slug: target,
    display_name: String(cfg.display_name || row?.display_name || target),
    language: langCode,
    language_name: langName,
    niche: String(cfg.niche || "Editorial educational short-form media").trim(),
    editorial_persona: String(cfg.editorial_persona || "Sharp, calm, observant intellectual narrator — zero clickbait").trim(),
    tone: String(cfg.tone || "Grounded, cinematic, insightful, conversational").trim(),
    hook_style: String(cfg.hook_style || "Opening 2-second tension or paradox hook, zero greetings").trim(),
    content_pillars: Array.isArray(cfg.content_pillars) ? cfg.content_pillars : [],
    research_sources: Array.isArray(cfg.research_sources) ? cfg.research_sources : [],
    forbidden_topics: String(cfg.forbidden_topics || "").trim(),
    forbidden_phrases: String(cfg.forbidden_phrases || "").trim(),
    default_voice: String(cfg.default_voice || row?.default_voice || env.DEFAULT_VOICE || "Algenib").trim(),
    alternate_voice: String(cfg.alternate_voice || "Kore").trim(),
    design_md: String(row?.design_md || "").trim(),
    synced_at: row?.synced_at || null,
    is_synced: Boolean(row?.config_json && row.config_json !== "{}"),
    raw_config: cfg,
  };
}

export async function listBrands(env) {
  try {
    const res = await env.DB.prepare(
      `SELECT slug, display_name, language, default_voice, status, synced_at FROM brands ORDER BY slug ASC`
    ).all();
    return res?.results || [];
  } catch {
    const res = await env.DB.prepare(
      `SELECT slug, display_name, language, default_voice, status FROM brands ORDER BY slug ASC`
    ).all();
    return res?.results || [];
  }
}

export async function upsertSyncedBrands(env, brandsList) {
  let count = 0;
  for (const item of brandsList || []) {
    const slug = String(item?.slug || "").trim();
    if (!slug) continue;
    const cfg = item.config && typeof item.config === "object" ? item.config : {};
    const displayName = String(cfg.display_name || item.display_name || slug).trim();
    const language = String(cfg.language || item.language || "en").trim();
    const defaultVoice = String(cfg.default_voice || item.default_voice || "Algenib").trim();
    const status = String(cfg.status || item.status || "active").trim();
    const designMd = String(item.design_md || "").trim();

    await env.DB.prepare(
      `INSERT INTO brands (slug, display_name, language, default_voice, status, config_json, design_md, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(slug) DO UPDATE SET
         display_name = excluded.display_name,
         language = excluded.language,
         default_voice = excluded.default_voice,
         status = excluded.status,
         config_json = excluded.config_json,
         design_md = excluded.design_md,
         synced_at = datetime('now')`
    )
      .bind(slug, displayName, language, defaultVoice, status, JSON.stringify(cfg), designMd)
      .run();
    count += 1;
  }
  return count;
}

export async function handleBrandCommand(env, chatId, trimmed) {
  const arg = trimmed.replace(/^\/brand(@\S+)?\s*/i, "").trim();
  const brands = await listBrands(env);

  if (arg) {
    const found = brands.find((b) => b.slug === arg);
    if (!found) {
      await sendText(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        `Канал «${arg}» не найден в D1. Нажми /sync_brands, чтобы подтянуть каналы с Google Диска.`
      );
      return;
    }
    await setActiveBrand(env, found.slug);
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `✅ Активный канал переключён на: ${found.display_name} (${found.slug})`);
    return;
  }

  const active = await getActiveBrand(env);
  const profile = await getBrandProfile(env, active);
  const syncLine = profile.synced_at
    ? `Последняя синхронизация с Drive: <code>${escapeHtml(profile.synced_at)}</code>`
    : "⚠️ Ещё не синхронизирован с Google Drive — нажми <b>🔄 Синхронизировать с Drive</b>.";

  const lines = [
    `🎛 <b>Активный канал:</b> ${escapeHtml(profile.display_name)} (<code>${escapeHtml(profile.slug)}</code>)`,
    `🌐 Язык: <code>${escapeHtml(profile.language_name)}</code> | 🎙 Голоса: <code>Авто-кастинг (7 голосов, резерв: ${escapeHtml(profile.default_voice)})</code>`,
    `🎯 Ниша: ${escapeHtml(profile.niche.slice(0, 140))}`,
    syncLine,
  ];

  const rows = [];
  for (const b of brands) {
    const mark = b.slug === active ? "✅ " : "";
    rows.push([{ text: `${mark}${b.display_name} (${b.slug})`, callback_data: `brand_select:${b.slug}` }]);
  }
  rows.push([{ text: "🔄 Синхронизировать с Drive", callback_data: "brand_sync:all" }]);

  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: rows },
  });
}

export async function handleSyncBrandsCommand(env, chatId) {
  const jobId = makeJobId();
  const active = await getActiveBrand(env);
  const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
    brand: active,
    topic: "sync_brands",
    voice: env.DEFAULT_VOICE || "Algenib",
    job_id: jobId,
    mode: "sync_brands",
    tier: "t4",
  });
  if (!dispatch.ok) {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⚠️ Не удалось запустить синхронизацию брендов: ${dispatch.error}`);
    return;
  }
  await sendText(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    "🔄 Синхронизирую паспорта и дизайн-коды каналов из MediaLoop-OS/PROJECTS/*/01-BRAND/ в Cloudflare D1 (~15–20 сек)..."
  );
}

export async function handleBrandCallback(env, chatId, cb, action, arg) {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (action === "brand_select") {
    const saved = await setActiveBrand(env, arg);
    const profile = await getBrandProfile(env, saved);
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: `Канал: ${profile.display_name}`,
    });
    await sendText(
      token,
      chatId,
      `✅ Активный канал переключён: ${profile.display_name} (${profile.slug})\n🌐 Язык: ${profile.language_name} | 🎙 Голоса: Авто-кастинг (7 голосов, резерв: ${profile.default_voice})`
    );
    return true;
  }

  if (action === "brand_sync") {
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: "🔄 Запускаю синхронизацию...",
    });
    await handleSyncBrandsCommand(env, chatId);
    return true;
  }

  return false;
}
