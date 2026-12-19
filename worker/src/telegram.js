/**
 * MediaLoop OS — Telegram API, Formatting & GitHub Dispatch Helpers
 */

export const RENDER_WORKFLOW = "stage1-vertical-slice.yml";
export const PUBLISH_WORKFLOW = "stage2-publish.yml";
export const UPDATE_WORKFLOW = "apply-drive-update.yml";

export const MAIN_REPLY_KEYBOARD = {
  keyboard: [
    [{ text: "🎬 Новый ролик" }, { text: "📡 Темы дня" }],
    [{ text: "📦 Хранилище" }, { text: "🗑 Мусорка" }],
    [{ text: "📈 Аналитика" }, { text: "🕵️ Конкуренты" }],
    [{ text: "📋 Статус" }, { text: "📊 Лимиты" }],
    [{ text: "📁 Папки и музыка" }, { text: "🙈 Скрыть меню" }],
  ],
  resize_keyboard: true,
  is_persistent: false,
};

export const BOT_MENU_COMMANDS = [
  { command: "menu", description: "Открыть панель кнопок" },
  { command: "signals", description: "📡 Найти 3 свежие темы дня" },
  { command: "analytics", description: "📈 Channel analytics & top videos" },
  { command: "competitors", description: "🕵️ Competitor Outlier Intelligence" },
  { command: "add_comp", description: "➕ Track competitor: /add_comp @handle" },
  { command: "update_os", description: "⬆️ 1-click OS update from Google Drive" },
  { command: "lang", description: "🌐 Switch bot UI language (en/uk/ru)" },
  { command: "log_tt", description: "🎵 Записать метрики TikTok вручную" },
  { command: "new", description: "Создать контент: /new <тема>" },
  { command: "brand", description: "🎛 Активный канал / сменить бренд" },
  { command: "sync_brands", description: "🔄 Синхронизировать бренды с Drive" },
  { command: "vault", description: "📦 Хранилище отложенных роликов" },
  { command: "trash", description: "🗑 Мусорка (восстановить или удалить)" },
  { command: "status", description: "Статус очереди и последние задачи" },
  { command: "limits", description: "Лимиты и квоты всех сервисов" },
  { command: "morning", description: "Показать Morning Page сейчас" },
  { command: "yt_mode", description: "Режим YouTube (unlisted / public)" },
  { command: "help", description: "Помощь и список команд" },
];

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
