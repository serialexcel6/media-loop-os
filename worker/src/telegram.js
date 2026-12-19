/**
 * MediaLoop OS — Telegram API, Clean iPhone Menu & GitHub Dispatch Helpers
 */

export const RENDER_WORKFLOW = "stage1-vertical-slice.yml";
export const PUBLISH_WORKFLOW = "stage2-publish.yml";
export const UPDATE_WORKFLOW = "apply-drive-update.yml";

const KEYBOARD_LABELS = {
  en: [
    ["🎬 New Post", "📡 Daily Signals"],
    ["📈 Analytics", "🕵️ Competitors"],
    ["📦 Library", "⚙️ System"],
  ],
  uk: [
    ["🎬 Новий ролик", "📡 Теми дня"],
    ["📈 Аналітика", "🕵️ Конкуренти"],
    ["📦 Сховище", "⚙️ Система"],
  ],
  ru: [
    ["🎬 Новый ролик", "📡 Темы дня"],
    ["📈 Аналитика", "🕵️ Конкуренты"],
    ["📦 Хранилище", "⚙️ Система"],
  ],
};

export function getMainReplyKeyboard(lang = "en") {
  const rows = KEYBOARD_LABELS[lang] || KEYBOARD_LABELS.en;
  return {
    keyboard: rows.map((row) => row.map((text) => ({ text }))),
    resize_keyboard: true,
    is_persistent: true,
  };
}

export const MAIN_REPLY_KEYBOARD = getMainReplyKeyboard("en");

const MENU_COMMANDS_BY_LANG = {
  en: [
    { command: "menu", description: "🎛 Open control panel" },
    { command: "new", description: "🎬 Create post: /new <topic>" },
    { command: "signals", description: "📡 3 fresh viral topics" },
    { command: "analytics", description: "📈 Channel analytics & top videos" },
    { command: "competitors", description: "🕵️ Competitor Outlier Intelligence" },
    { command: "vault", description: "📦 Saved library & drafts" },
    { command: "system", description: "⚙️ Channels, limits, Drive, lang & OS" },
    { command: "update_os", description: "⬆️ 1-click OS update from Drive" },
  ],
  uk: [
    { command: "menu", description: "🎛 Відкрити пульт керування" },
    { command: "new", description: "🎬 Створити ролик: /new <тема>" },
    { command: "signals", description: "📡 3 свіжі теми дня" },
    { command: "analytics", description: "📈 Аналітика каналу й топ-ролики" },
    { command: "competitors", description: "🕵️ Аналітика конкурентів (Outlier)" },
    { command: "vault", description: "📦 Сховище відкладених роликів" },
    { command: "system", description: "⚙️ Канали, ліміти, Drive, мова й OS" },
    { command: "update_os", description: "⬆️ Оновити OS з Google Диска" },
  ],
  ru: [
    { command: "menu", description: "🎛 Открыть пульт управления" },
    { command: "new", description: "🎬 Создать ролик: /new <тема>" },
    { command: "signals", description: "📡 3 свежие темы дня" },
    { command: "analytics", description: "📈 Аналитика канала и топ-ролики" },
    { command: "competitors", description: "🕵️ Разведка конкурентов (Outlier)" },
    { command: "vault", description: "📦 Хранилище отложенных роликов" },
    { command: "system", description: "⚙️ Каналы, лимиты, Drive, язык и OS" },
    { command: "update_os", description: "⬆️ Обновить OS с Google Диска" },
  ],
};

export function getBotMenuCommands(lang = "en") {
  return MENU_COMMANDS_BY_LANG[lang] || MENU_COMMANDS_BY_LANG.en;
}

export const BOT_MENU_COMMANDS = getBotMenuCommands("en");

export function nowIso() {
  return new Date().toISOString();
}

export function makeJobId() {
  return new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
}

export function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function cleanPublicCaption(rawCaption) {
  if (!rawCaption) return "";
  let cleaned = rawCaption.replace(/\n\n⚙️[^\n]*$/m, "").trim();
  cleaned = cleaned.replace(/^🎬\s*\[[^\]]+\]\s*/, "").trim();
  return cleaned;
}

export function parseJsonBlock(rawText) {
  let text = String(rawText || "").trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) {
    text = text.slice(start, end + 1);
  }
  return JSON.parse(text);
}

export function formatKyivFromIso(isoStr) {
  try {
    const d = new Date(isoStr);
    const kyiv = new Date(d.getTime() + 2 * 3600 * 1000);
    return kyiv.toISOString().slice(0, 16).replace("T", " ") + " (Киев)";
  } catch {
    return isoStr || "";
  }
}

export async function tgApi(token, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    console.error(`[tg:${method}] error:`, JSON.stringify(data));
  }
  return data;
}

export async function sendText(token, chatId, text) {
  return tgApi(token, "sendMessage", { chat_id: chatId, text });
}

export async function dispatchWorkflow(env, workflowFile, inputs) {
  if (!env.GH_DISPATCH_TOKEN) {
    return { ok: false, error: "GH_DISPATCH_TOKEN is not configured" };
  }
  const url = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/actions/workflows/${workflowFile}/dispatches`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "media-loop-os-hub",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ref: "main", inputs }),
  });
  if (res.status === 204) {
    return { ok: true };
  }
  const text = await res.text().catch(() => "");
  return { ok: false, error: `GitHub HTTP ${res.status}: ${text.slice(0, 200)}` };
}
