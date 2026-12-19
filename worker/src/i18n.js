/**
 * MediaLoop OS — Internationalization (i18n) Layer
 * Engine code stays 100% English; Telegram UI supports en (default), uk, and ru via /lang.
 */

import { sendText, tgApi } from "./telegram.js";

const DICT = {
  en: {
    lang_name: "English",
    lang_saved: "UI language updated: English (en). Tap /menu to refresh buttons.",
    lang_prompt: "Select Telegram bot interface language:",
    update_started: "Starting 1-click OS update from Google Drive (_SYSTEM/updates/)... You will get a confirmation in ~20s.",
    update_failed: "Failed to trigger OS update workflow",
    comp_header: "Competitor Intelligence",
    comp_empty: "No competitors tracked yet for this brand.\nAdd one with: /add_comp @handle\nOr tap Discover Niche Competitors below.",
    comp_added: "Competitor added for",
    comp_removed: "Competitor removed",
    comp_not_found: "Competitor not found",
    comp_usage: "Usage: /add_comp @channel_handle",
    comp_scan_started: "Scanning tracked competitors & computing Outlier Scores (~20-30s)...",
    comp_discover_started: "Searching YouTube for strong niche competitors (~15-20s)...",
    btn_scan_comp: "🔍 Scan Competitors",
    btn_discover_comp: "🔎 Discover Competitors",
    btn_update_os: "⬆️ Update OS (Drive)",
    btn_analytics: "📈 Analytics",
    btn_competitors: "🕵️ Competitors",
    btn_signals: "📡 Daily Signals",
  },
  uk: {
    lang_name: "Українська",
    lang_saved: "Мову інтерфейсу оновлено: Українська (uk). Натисни /menu для оновлення кнопок.",
    lang_prompt: "Обери мову інтерфейсу Telegram-бота:",
    update_started: "Запускаю оновлення MediaLoop OS з Google Диска (_SYSTEM/updates/)... Підтвердження прийде за ~20 сек.",
    update_failed: "Не вдалося запустити оновлення системи",
    comp_header: "Аналітика конкурентів",
    comp_empty: "Для цього каналу ще немає конкурентів.\nДодай вручну: /add_comp @handle\nАбо натисни «Знайти конкурентів» нижче.",
    comp_added: "Конкурента додано для",
    comp_removed: "Конкурента видалено",
    comp_not_found: "Конкурента не знайдено",
    comp_usage: "Формат: /add_comp @handle_каналу",
    comp_scan_started: "Сканую конкурентів і рахую Outlier Score (~20–30 сек)...",
    comp_discover_started: "Шукаю сильних конкурентів у ніші на YouTube (~15–20 сек)...",
    btn_scan_comp: "🔍 Сканувати конкурентів",
    btn_discover_comp: "🔎 Знайти конкурентів",
    btn_update_os: "⬆️ Оновити OS (Drive)",
    btn_analytics: "📈 Аналітика",
    btn_competitors: "🕵️ Конкуренти",
    btn_signals: "📡 Теми дня",
  },
  ru: {
    lang_name: "Русский",
    lang_saved: "Язык интерфейса обновлён: Русский (ru). Нажми /menu для обновления кнопок.",
    lang_prompt: "Выбери язык интерфейса Telegram-бота:",
    update_started: "Запускаю обновление MediaLoop OS с Google Диска (_SYSTEM/updates/)... Отчёт придёт через ~20 сек.",
    update_failed: "Не удалось запустить обновление системы",
    comp_header: "Аналитика конкурентов",
    comp_empty: "Для этого канала пока не добавлены конкуренты.\nДобавь вручную: /add_comp @handle\nИли нажми «Найти конкурентов» ниже.",
    comp_added: "Конкурент добавлен для",
    comp_removed: "Конкурент удалён",
    comp_not_found: "Конкурент не найден",
    comp_usage: "Формат: /add_comp @handle_канала",
    comp_scan_started: "Сканирую конкурентов и считаю Outlier Score (~20–30 сек)...",
    comp_discover_started: "Ищу сильных конкурентов в нише на YouTube (~15–20 сек)...",
    btn_scan_comp: "🔍 Сканировать конкурентов",
    btn_discover_comp: "🔎 Найти конкурентов",
    btn_update_os: "⬆️ Обновить OS (Drive)",
    btn_analytics: "📈 Аналитика",
    btn_competitors: "🕵️ Конкуренты",
    btn_signals: "📡 Темы дня",
  },
};

export async function getUiLang(env) {
  try {
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'ui_lang'`).first();
    const v = String(row?.value || "").trim().toLowerCase();
    if (DICT[v]) return v;
  } catch {}
  return String(env.DEFAULT_UI_LANG || "en").toLowerCase() in DICT
    ? String(env.DEFAULT_UI_LANG || "en").toLowerCase()
    : "en";
}

export async function setUiLang(env, lang) {
  const clean = String(lang || "").trim().toLowerCase();
  const safe = DICT[clean] ? clean : "en";
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('ui_lang', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(safe).run();
  return safe;
}

export function t(lang, key) {
  const pack = DICT[lang] || DICT.en;
  return pack[key] || DICT.en[key] || key;
}

export async function handleLangCommand(env, chatId, trimmed) {
  const arg = trimmed.replace(/^\/lang(@\S+)?\s*/i, "").trim().toLowerCase();
  if (arg && DICT[arg]) {
    const saved = await setUiLang(env, arg);
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `✅ ${t(saved, "lang_saved")}`);
    return;
  }
  const cur = await getUiLang(env);
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `🌐 ${t(cur, "lang_prompt")}\nCurrent: <b>${t(cur, "lang_name")}</b> (<code>${cur}</code>)`,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[
        { text: "🇬🇧 English", callback_data: "lang_set:en" },
        { text: "🇺🇦 Українська", callback_data: "lang_set:uk" },
        { text: "🇷🇺 Русский", callback_data: "lang_set:ru" },
      ]],
    },
  });
}

export async function handleLangCallback(env, chatId, cb, action, arg) {
  if (action !== "lang_set") return false;
  const saved = await setUiLang(env, arg);
  await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: t(saved, "lang_name"),
  });
  await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `✅ ${t(saved, "lang_saved")}`);
  return true;
}
