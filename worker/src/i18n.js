/**
 * MediaLoop OS — Internationalization (i18n) Layer (100% English engine)
 * Loads locale packs from ./locales/{en,uk,ru}.js; Telegram UI supports en (default), uk, and ru via /lang.
 */

import { LOCALES } from "./locales/index.js";
import { getBotMenuCommands, getMainReplyKeyboard, tgApi } from "./telegram.js";

export async function getUiLang(env) {
  try {
    const row = await env?.DB?.prepare(`SELECT value FROM settings WHERE key = 'ui_lang'`).first();
    const v = String(row?.value || "").trim().toLowerCase();
    if (LOCALES[v]) return v;
  } catch {}
  const fallback = String(env?.DEFAULT_UI_LANG || "en").trim().toLowerCase();
  return LOCALES[fallback] ? fallback : "en";
}

export async function setUiLang(env, lang) {
  const clean = String(lang || "").trim().toLowerCase();
  const safe = LOCALES[clean] ? clean : "en";
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('ui_lang', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(safe).run();
  return safe;
}

export function t(lang, key, params = null) {
  const pack = LOCALES[lang] || LOCALES.en;
  let val = pack[key] !== undefined ? pack[key] : LOCALES.en[key];
  if (val === undefined) return key;
  let out = String(val);
  if (params && typeof params === "object") {
    out = out.replace(/\{([a-zA-Z0-9_]+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
  }
  return out;
}

export function langPromptName(lang) {
  const pack = LOCALES[lang] || LOCALES.en;
  return String(pack._lang_prompt_name || "English");
}

export function fmtNum(lang, n) {
  const pack = LOCALES[lang] || LOCALES.en;
  const loc = String(pack._locale_code || "en-US");
  return Number(n || 0).toLocaleString(loc).replace(/\u00a0/g, " ");
}

export function getDayShort(lang, dow) {
  const pack = LOCALES[lang] || LOCALES.en;
  const arr = Array.isArray(pack.day_short) ? pack.day_short : LOCALES.en.day_short;
  return arr[Number(dow) || 0] || "";
}

export function getAllLocaleList(key) {
  const out = [];
  const seen = new Set();
  for (const pack of Object.values(LOCALES)) {
    const arr = pack?.[key];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      const s = String(item || "").trim();
      if (s && !seen.has(s.toLowerCase())) {
        seen.add(s.toLowerCase());
        out.push(s);
      }
    }
  }
  return out;
}

export function isKeyboardMatch(text, key) {
  const trimmed = String(text || "").trim();
  return Object.values(LOCALES).some((pack) => pack[key] === trimmed);
}

export async function handleLangCommand(env, chatId, trimmed) {
  const arg = trimmed.replace(/^\/lang(@\S+)?\s*/i, "").trim().toLowerCase();
  if (arg && LOCALES[arg]) {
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
        { text: `🇬🇧 ${LOCALES.en.lang_name}`, callback_data: "lang_set:en" },
        { text: `🇺🇦 ${LOCALES.uk.lang_name}`, callback_data: "lang_set:uk" },
        { text: `🇷🇺 ${LOCALES.ru.lang_name}`, callback_data: "lang_set:ru" },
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
