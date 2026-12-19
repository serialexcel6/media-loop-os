/**
 * MediaLoop OS — Internationalization (i18n) Layer
 * Engine code stays 100% English; Telegram UI supports en (default), uk, and ru via /lang.
 */

import { getBotMenuCommands, getMainReplyKeyboard, tgApi } from "./telegram.js";

const DICT = {
  en: {
    lang_name: "English",
    lang_saved: "UI language updated: English (en). Keyboard & menu refreshed.",
    lang_prompt: "Select Telegram bot interface language:",
    update_started: "Starting 1-click OS update from Google Drive (_SYSTEM/updates/)... You will get a confirmation in ~20s.",
    update_failed: "Failed to trigger OS update workflow",
    comp_header: "Competitor Intelligence",
    comp_empty: "No competitors tracked yet for this brand.\nAdd one with: /add_comp @handle\nOr tap Discover Competitors below.",
    comp_added: "Competitor added for",
    comp_removed: "Competitor removed",
    comp_not_found: "Competitor not found",
    comp_usage: "Usage: /add_comp @channel_handle",
    comp_scan_started: "Scanning tracked competitors & computing Outlier Scores (~20-30s)...",
    comp_discover_started: "Searching YouTube for strong niche competitors (~15-20s)...",
    btn_scan_comp: "🔍 Scan Competitors",
    btn_discover_comp: "🔎 Discover Competitors",
    btn_update_os: "⬆️ Update OS",
    btn_analytics: "📈 Analytics",
    btn_competitors: "🕵️ Competitors",
    btn_signals: "📡 Daily Signals",
    kb_new: "🎬 New Post",
    kb_signals: "📡 Daily Signals",
    kb_analytics: "📈 Analytics",
    kb_competitors: "🕵️ Competitors",
    kb_vault: "📦 Library",
    kb_system: "⚙️ System",
    menu_title: "🎛 <b>MediaLoop OS — Control Panel</b>",
    menu_active: "Active channel",
    menu_hint: "Use the 6 buttons below — all channels, settings, Drive folders & OS updates are inside <b>⚙️ System</b>.",
    menu_hidden: "Keyboard hidden. Tap <b>≡ Menu → /menu</b> at the bottom left to bring it back.",
    sys_title: "⚙️ <b>System & Settings</b>",
    sys_brand: "Channel",
    sys_yt: "YouTube mode",
    sys_lang: "Language",
    sys_btn_brands: "🎛 Channels",
    sys_btn_sync_brands: "🔄 Sync Brands",
    sys_btn_status: "📋 Status",
    sys_btn_limits: "📊 Limits",
    sys_btn_yt: "📺 YouTube Mode",
    sys_btn_folders: "📁 Drive & Folders",
    sys_btn_trash: "🗑 Trash",
    sys_btn_lang: "🌐 Language",
    sys_btn_update: "⬆️ Update OS",
    sys_btn_hide: "🙈 Hide Buttons",
    unknown_cmd: "Unknown command. Tap /menu or send /new <topic>.",
  },
  uk: {
    lang_name: "Українська",
    lang_saved: "Мову інтерфейсу оновлено: Українська (uk). Кнопки й меню оновлено.",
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
    btn_update_os: "⬆️ Оновити OS",
    btn_analytics: "📈 Аналітика",
    btn_competitors: "🕵️ Конкуренти",
    btn_signals: "📡 Теми дня",
    kb_new: "🎬 Новий ролик",
    kb_signals: "📡 Теми дня",
    kb_analytics: "📈 Аналітика",
    kb_competitors: "🕵️ Конкуренти",
    kb_vault: "📦 Сховище",
    kb_system: "⚙️ Система",
    menu_title: "🎛 <b>MediaLoop OS — Пульт керування</b>",
    menu_active: "Активний канал",
    menu_hint: "6 головних кнопок внизу — а канали, ліміти, папки Drive, мова й оновлення OS зібрані в <b>⚙️ Система</b>.",
    menu_hidden: "Клавіатуру приховано. Щоб повернути — натисни <b>≡ Меню → /menu</b> внизу зліва.",
    sys_title: "⚙️ <b>Система та налаштування</b>",
    sys_brand: "Канал",
    sys_yt: "Режим YouTube",
    sys_lang: "Мова",
    sys_btn_brands: "🎛 Канали",
    sys_btn_sync_brands: "🔄 Синхр. бренди",
    sys_btn_status: "📋 Статус",
    sys_btn_limits: "📊 Ліміти",
    sys_btn_yt: "📺 Режим YouTube",
    sys_btn_folders: "📁 Папки і Drive",
    sys_btn_trash: "🗑 Кошик",
    sys_btn_lang: "🌐 Мова",
    sys_btn_update: "⬆️ Оновити OS",
    sys_btn_hide: "🙈 Сховати кнопки",
    unknown_cmd: "Невідома команда. Натисни /menu або напиши /new <тема>.",
  },
  ru: {
    lang_name: "Русский",
    lang_saved: "Язык интерфейса обновлён: Русский (ru). Кнопки и меню обновлены.",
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
    btn_update_os: "⬆️ Обновить OS",
    btn_analytics: "📈 Аналитика",
    btn_competitors: "🕵️ Конкуренты",
    btn_signals: "📡 Темы дня",
    kb_new: "🎬 Новый ролик",
    kb_signals: "📡 Темы дня",
    kb_analytics: "📈 Аналитика",
    kb_competitors: "🕵️ Конкуренты",
    kb_vault: "📦 Хранилище",
    kb_system: "⚙️ Система",
    menu_title: "🎛 <b>MediaLoop OS — Пульт управления</b>",
    menu_active: "Активный канал",
    menu_hint: "6 главных кнопок внизу — а каналы, лимиты, папки Drive, язык и обновление OS собраны в <b>⚙️ Система</b>.",
    menu_hidden: "Клавиатура скрыта. Чтобы вернуть кнопки — нажми <b>≡ Меню → /menu</b> внизу слева.",
    sys_title: "⚙️ <b>Система и настройки</b>",
    sys_brand: "Канал",
    sys_yt: "Режим YouTube",
    sys_lang: "Язык",
    sys_btn_brands: "🎛 Каналы",
    sys_btn_sync_brands: "🔄 Синхр. бренды",
    sys_btn_status: "📋 Статус",
    sys_btn_limits: "📊 Лимиты",
    sys_btn_yt: "📺 Режим YouTube",
    sys_btn_folders: "📁 Папки и Drive",
    sys_btn_trash: "🗑 Мусорка",
    sys_btn_lang: "🌐 Язык",
    sys_btn_update: "⬆️ Обновить OS",
    sys_btn_hide: "🙈 Скрыть кнопки",
    unknown_cmd: "Неизвестная команда. Нажми /menu или отправь /new <тема>.",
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

export function isKeyboardMatch(text, key) {
  const trimmed = String(text || "").trim();
  return Object.values(DICT).some((pack) => pack[key] === trimmed);
}

export async function handleLangCommand(env, chatId, trimmed) {
  const arg = trimmed.replace(/^\/lang(@\S+)?\s*/i, "").trim().toLowerCase();
  if (arg && DICT[arg]) {
    const saved = await setUiLang(env, arg);
    await tgApi(env.TELEGRAM_BOT_TOKEN, "setMyCommands", { commands: getBotMenuCommands(saved) });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: `✅ ${t(saved, "lang_saved")}`,
      reply_markup: getMainReplyKeyboard(saved),
    });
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
  await tgApi(env.TELEGRAM_BOT_TOKEN, "setMyCommands", { commands: getBotMenuCommands(saved) });
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: `✅ ${t(saved, "lang_saved")}`,
    reply_markup: getMainReplyKeyboard(saved),
  });
  return true;
}
