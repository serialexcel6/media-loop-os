/**
 * MediaLoop OS — Telegram API, Clean iPhone Menu & GitHub Dispatch Helpers
 */

import { LOCALES } from "./locales/index.js";

export const RENDER_WORKFLOW = "stage1-vertical-slice.yml";
export const PUBLISH_WORKFLOW = "stage2-publish.yml";
export const UPDATE_WORKFLOW = "apply-drive-update.yml";

export function getMainReplyKeyboard(lang = "en") {
  const labels = LOCALES[lang] || LOCALES.en;
  const rows = [[labels.idx_btn_calendar, labels.kb_analytics], ...labels.keyboard_rows];
  return {
    keyboard: rows.map((row) => row.map((text) => ({ text }))),
    resize_keyboard: true,
    is_persistent: true,
  };
}

export const MAIN_REPLY_KEYBOARD = getMainReplyKeyboard("en");

export function getBotMenuCommands(lang = "en") {
  return LOCALES[lang]?.menu_commands || LOCALES.en.menu_commands;
}

export const BOT_MENU_COMMANDS = getBotMenuCommands("en");

export function nowIso() {
  return new Date().toISOString();
}

export function makeJobId() {
  const ts = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
  const rnd = Math.floor(Math.random() * 0xffff).toString(16).padStart(4, "0");
  return `${ts}${rnd}`;
}

export function timingSafeEqualStr(a, b) {
  const sa = String(a || "");
  const sb = String(b || "");
  if (!sa || sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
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

export function getKyivDateParts(dateObj = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Kyiv",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  });
  const map = {};
  for (const p of fmt.formatToParts(dateObj)) {
    map[p.type] = p.value;
  }
  const hh = map.hour === "24" ? "00" : map.hour;
  const dowJsMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    ymd: `${map.year}-${map.month}-${map.day}`,
    hhmm: `${hh}:${map.minute}`,
    hour: Number(hh),
    minute: Number(map.minute),
    year: Number(map.year),
    dow: dowJsMap[map.weekday] ?? 1,
  };
}

export function kyivLocalToUtcIso(ymd, hhmm) {
  const guess = new Date(`${ymd}T${hhmm}:00Z`);
  if (Number.isNaN(guess.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Kyiv",
    timeZoneName: "shortOffset",
    hour: "2-digit",
  }).formatToParts(guess);
  const tzPart = parts.find((p) => p.type === "timeZoneName")?.value || "GMT+2";
  const m = tzPart.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  let offsetMin = 120;
  if (m) {
    const sign = m[1] === "-" ? -1 : 1;
    offsetMin = sign * (Number(m[2]) * 60 + Number(m[3] || 0));
  }
  return new Date(guess.getTime() - offsetMin * 60_000).toISOString();
}

export function formatKyivFromIso(isoStr, lang = "en") {
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return isoStr || "";
    const p = getKyivDateParts(d);
    const tz = LOCALES[lang]?.tz_kyiv || "Kyiv";
    return `${p.ymd} ${p.hhmm} (${tz})`;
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
  if(["sendMessage","sendMediaGroup","sendPhoto"].includes(method) &&
      (res.status>=500 || res.status===408 || typeof data?.ok!=="boolean" || (!res.ok && data.ok))){
    return {ok:false,uncertain:true};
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
  if (res.status === 204 || res.status === 200 || res.status === 201) {
    return { ok: true, status: res.status };
  }
  if(res.status===429){
    const header=res.headers.get("retry-after")?.trim();
    const delay=!header?60000:/^\d+$/.test(header)?Number(header)*1000:Date.parse(header)-Date.now();
    const reset=Number(res.headers.get("x-ratelimit-reset"))*1000-Date.now();
    return {ok:false,status:429,error:"GitHub HTTP 429",retryMs:Number.isFinite(delay)?Math.max(delay,reset||0):Infinity};
  }
  const text = await res.text().catch(() => "");
  return { ok: false, status: res.status, error: `GitHub HTTP ${res.status}: ${text.slice(0, 200)}` };
}

export async function recordInterruption(env, { brandSlug = "default", jobId = null, ruleNumber = 6, reason = "" } = {}) {
  const cleanReason = String(reason || "").trim().slice(0, 400);
  if (!env?.DB || !cleanReason) return false;
  try {
    await env.DB.prepare(
      `INSERT INTO interruptions (job_id, brand_slug, rule_number, reason, resolved) VALUES (?, ?, ?, ?, 0)`
    )
      .bind(jobId ? String(jobId).trim() : null, String(brandSlug || "default").trim(), Number(ruleNumber || 6), cleanReason)
      .run();
    return true;
  } catch {
    return false;
  }
}
