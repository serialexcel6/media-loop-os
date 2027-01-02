// Only read remote providers. No uploads, token rotation or permission changes.
import { getTelegramChannelConfig } from "../analytics.js";
import { getInstagramConfig } from "../instagram.js";
import { getThreadsConfig } from "../threads.js";
import { getTikTokAccount } from "../tiktok.js";
import { dispatchWorkflow, PUBLISH_WORKFLOW } from "../telegram.js";
import { isStaticTier, isCarouselTier } from "./base.js";
import { templateRevision } from "./buttons.js";
import { photoEligible } from "../tiktok_photos.js";

const unavailable = "cal_probe_unknown";
const reconnect = "cal_probe_auth";
const minute = 60000;

async function readProfile(url, token, validate, diagnostic) {
  try {
    const headers = token ? { Authorization: "Bearer " + token } : {};
    const response = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(5000) });
    diagnostic.code = "http_" + response.status;
    if ([401, 403].includes(response.status)) return reconnect;
    if (response.status >= 500 || response.status === 429) return unavailable;
    const data = await response.json();
    if (data?.error?.code === 190) return reconnect;
    if (!response.ok) return unavailable;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      diagnostic.code = "invalid_profile";
      return unavailable;
    }
    const match = validate(data);
    if (match === true) return "";
    if (match === false) return reconnect;
    diagnostic.code = "incomplete_profile";
    return unavailable;
  } catch (error) {
    // Never persist the provider URL, response body, error message or tokens.
    diagnostic.code = ["TimeoutError", "AbortError", "SyntaxError", "TypeError"].includes(error?.name)
      ? error.name : "request_failed";
    return unavailable;
  }
}

export async function connection(env, brand, platform, now, diagnostic = {}) {
  if (platform === "threads") {
    const account = await getThreadsConfig(env, brand);
    if (!account?.access_token) return reconnect;
    return readProfile("https://graph.threads.net/v1.0/me?fields=id", account.access_token,
      data => data.id && (!account.user_id || String(data.id) === String(account.user_id)), diagnostic);
  }
  if (platform === "instagram") {
    const account = await getInstagramConfig(env, brand);
    if (!account?.access_token) return reconnect;
    const unified = account.api_mode === "unified";
    if (!account.api_mode || (unified && !account.user_id)) {
      diagnostic.code = "profile_not_resolved";
      return unavailable;
    }
    const url = unified
      ? "https://graph.facebook.com/v27.0/" + encodeURIComponent(account.user_id) + "?fields=id"
      : "https://graph.instagram.com/v22.0/me?fields=user_id";
    return readProfile(url, account.access_token, data => {
      const id = unified ? data.id : data.user_id || data.id;
      return id && (!account.user_id || String(id) === String(account.user_id));
    }, diagnostic);
  }
  if (platform === "tiktok") {
    const account = await getTikTokAccount(env, brand);
    if (!account?.access_token) return reconnect;
    if (account.scope && !account.scope.split(/[,\s]+/).includes("video.upload")) return reconnect;
    // Only the publisher owns refresh-token rotation.
    if (Date.parse(account.expires_at) <= now) {
      diagnostic.code = "access_expired";
      return account.refresh_token && Date.parse(account.refresh_expires_at) > now ? unavailable : reconnect;
    }
    return readProfile("https://open.tiktokapis.com/v2/user/info/?fields=open_id", account.access_token,
      data => data.data?.user?.open_id && data.data.user.open_id === account.open_id, diagnostic);
  }
  if (platform === "telegram") {
    const channel = await getTelegramChannelConfig(env, brand);
    const bot = env.TELEGRAM_BOT_TOKEN;
    if (!channel?.chat_id || !bot) return reconnect;
    const params = new URLSearchParams({ chat_id: channel.chat_id, user_id: bot.split(":")[0] });
    return readProfile("https://api.telegram.org/bot" + bot + "/getChatMember?" + params, "", data =>
      data.ok && data.result?.status && (data.result?.status === "creator" || data.result?.can_post_messages === true), diagnostic);
  }
  return "";
}

function wantsAccount(row, modes, meta, env) {
  switch (row.platform) {
    case "threads": return modes.thAuto;
    case "telegram": return modes.tgAuto;
    case "instagram": return modes.igAuto && !isStaticTier(meta.tier || row.target_tier) &&
      (row.format !== "stories" || meta.public_url_4x5 || meta.drive_file_id);
    case "tiktok": return modes.ttAuto && (row.format === "video" || photoEligible(env, meta, row.format));
    default: return false;
  }
}

export function driveIds(row, meta) {
  const tier = meta.tier || row.target_tier;
  const vertical = ["tiktok","youtube"].includes(row.platform) ||
    (row.platform === "instagram" && ["reels","stories"].includes(row.format));
  if (["text","thread"].includes(row.format)) return [];
  if (isCarouselTier(tier) || row.format === "carousel") {
    const ids = row.platform === "tiktok" ? meta.carousel_file_ids_9x16 : meta.carousel_file_ids;
    return Array.isArray(ids) ? ids : [];
  }
  if (isStaticTier(tier)) {
    const id = vertical ? meta.file_id_9x16 : meta.file_id_4x5;
    return [id || (vertical && meta.tiktok_file_id) || meta.drive_file_id].filter(Boolean);
  }
  if (meta.drive_file_id) return [meta.drive_file_id];
  const match = String(row.drive_url || meta.drive_url || "").match(/^https:\/\/drive\.google\.com\/file\/d\/([\w-]+)/);
  return match ? [match[1]] : [];
}

async function cachedConnection(env, brand, platform, now) {
  const key = "probeAccount:" + JSON.stringify([brand, platform]);
  const stored = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first();
  let previousFailure = 0;
  if (stored) {
    try {
      const previous = JSON.parse(stored.value);
      if (previous.until > now && ["", reconnect, "cal_probe_inconclusive"].includes(previous.reason)) {
        return previous.reason;
      }
      if (previous.reason === unavailable && Number.isFinite(previous.checkedAt)) {
        if (previous.until > now) return "";
        previousFailure = previous.checkedAt;
      }
    } catch { /* Recheck a corrupt cache entry. */ }
  }
  // A timeout is not a rejection. Recheck on a later cron tick, never retry dispatch here.
  const diagnostic = {};
  let reason = await connection(env, brand, platform, now, diagnostic);
  if (reason === unavailable && previousFailure && now - previousFailure <= 20 * minute) {
    reason = "cal_probe_inconclusive";
  }
  const ttl = reason === unavailable ? 4 : reason ? 6 : 20;
  const value = JSON.stringify({ reason, code: diagnostic.code, checkedAt: now, until: now + ttl * minute });
  await env.DB.prepare(`INSERT INTO settings(key,value) VALUES(?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')`).bind(key, value).run();
  return reason === unavailable ? "" : reason;
}

const prefix = "mediaCheck:";
const outcomes = { ok: "", missing: "cal_probe_drive", auth: "cal_probe_google", unknown: unavailable };

async function mediaKey(brand, row, ids, youtube) {
  const revision = [row.slot_id, row.scheduled_utc, row.job_id, ids, youtube];
  return prefix + await templateRevision(brand, revision);
}

function probeStatus(value, now) {
  try {
    const state = JSON.parse(value);
    if (!Number.isFinite(state.start)) return { issue: unavailable };
    const age = now - state.start;
    const complete = Object.hasOwn(outcomes, state.result);
    if (complete && state.result === "ok") return { issue: "" };
    const issue = complete ? outcomes[state.result] : age >= 10 * minute ? unavailable : "";
    // One read-only retry. An unfinished request keeps its entire 15-minute ticket.
    const retry = !state.retry && age >= (complete ? 10 : 16) * minute;
    return { issue, retry };
  } catch {
    return { issue: unavailable };
  }
}

function checksYoutube(row, modes) {
  return Boolean(row.platform === "youtube" && modes.ytAuto && ["shorts","long"].includes(row.format));
}

// Only actionable account failures affect readiness. Opening a card never starts a runner.
export async function savedIssue(env, row, modes, now) {
  if (!(row.status === "ready" || row.auto_text) || row.platform === "threads" ||
      Math.abs(Date.parse(row.scheduled_utc) - now) > 60 * minute) return "";
  try {
    const meta = JSON.parse(row.metadata || "{}");
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) return "cal_invalid_job";
    if (row.platform === "tiktok" && meta.tiktok_photo_inbox_confirmed) return "";
    if (wantsAccount(row, modes, meta, env)) {
      const key = "probeAccount:" + JSON.stringify([row.brand_slug, row.platform]);
      const config = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first();
      const state = JSON.parse(config?.value || "{}");
      if (state.until > now && state.reason === reconnect) return reconnect;
    }
    const ids = driveIds(row, meta);
    const youtube = checksYoutube(row, modes);
    if (!ids.length && !youtube) return "";
    const key = await mediaKey(row.brand_slug, row, ids, youtube);
    const current = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first();
    return current ? probeStatus(current.value, now).issue : "";
  } catch {
    return unavailable;
  }
}

export async function remoteChecks(env, brand, rows, modes, now) {
  const issues = new Map();
  const providers = new Map();
  const accountRows = [];
  const pending = [];
  for (const row of rows) {
    const meta = JSON.parse(row.metadata || "{}");
    if (row.platform === "tiktok" && meta.tiktok_photo_inbox_confirmed) continue;
    if (wantsAccount(row, modes, meta, env)) {
      accountRows.push(row);
      if (!providers.has(row.platform)) providers.set(row.platform, cachedConnection(env, brand, row.platform, now).catch(() => {
        console.warn("[calendar] account check unavailable", row.platform);
        return "";
      }));
    }
    const ids = driveIds(row, meta);
    const youtube = checksYoutube(row, modes);
    if (!ids.length && !youtube) continue;
    if (!env.GH_DISPATCH_TOKEN || !env.WORKER_API_SECRET || ids.length > 35 ||
        ids.some(id => typeof id !== "string" || !/^[\w-]{1,200}$/.test(id))) {
      issues.set(row.slot_id, unavailable);
      continue;
    }
    const key = await mediaKey(brand, row, ids, youtube);
    const current = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first();
    if (current) {
      const state = probeStatus(current.value, now);
      if (state.issue) issues.set(row.slot_id, state.issue);
      if (!state.retry || row.platform === "threads") continue;
    }
    pending.push({ row, key, ids, youtube, previous: current?.value });
  }
  for (const row of accountRows) {
    const reason = await providers.get(row.platform);
    // Only verified account failures require action. Do not mask media failures.
    if (reason === reconnect && !issues.has(row.slot_id)) issues.set(row.slot_id, reason);
  }
  // Wait for neighbouring slots to enter the one-hour window.
  if (!pending.some(item => Date.parse(item.row.scheduled_utc) <= now + 45 * minute)) return issues;
  const ticket = crypto.randomUUID();
  const claimed = [];
  for (const { row, key, ids, youtube, previous } of pending.slice(0, 12)) {
    const value = JSON.stringify({ ticket, start: now, ids, youtube, retry: Boolean(previous) });
    const result = previous
      ? await env.DB.prepare("UPDATE settings SET value=?, updated_at=datetime('now') WHERE key=? AND value=?")
          .bind(value, key, previous).run()
      : await env.DB.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(key, value).run();
    if (result.meta.changes) claimed.push(row);
  }
  if (claimed.length) {
    const sent = await dispatchWorkflow(env, PUBLISH_WORKFLOW, { job_id: ticket, only: "preflight" }).catch(() => null);
    if (!sent?.ok) for (const row of claimed) issues.set(row.slot_id, unavailable);
    await env.DB.prepare("DELETE FROM settings WHERE key GLOB 'mediaCheck:*' AND updated_at<datetime('now','-1 day')").run();
  }
  return issues;
}

// Called only after internal Worker authentication. No raw provider responses are stored.
export async function probeRoute(env, request) {
  const body = await request.json().catch(() => null);
  if (typeof body?.ticket !== "string" || !/^[a-f0-9-]{36}$/.test(body.ticket)) return new Response(null, { status: 400 });
  const batch = await env.DB.prepare(`SELECT key,value FROM settings WHERE key GLOB 'mediaCheck:*'
    AND updated_at>=datetime('now','-15 minutes') AND json_extract(CASE WHEN json_valid(value) THEN value END,'$.ticket')=?`)
    .bind(body.ticket).all();
  const tasks = batch.results.map(row => ({ ...row, state: JSON.parse(row.value) }));
  if (!tasks.length) return new Response(null, { status: 404 });
  if (!Object.hasOwn(body, "results")) {
    return Response.json({ tasks: tasks.filter(item => !item.state.result).map(({ key, state }) =>
      ({ key, ids: state.ids, youtube: state.youtube })) });
  }
  const results = body.results;
  if (!results || typeof results !== "object" || Array.isArray(results) ||
      Object.keys(results).length !== tasks.length ||
      tasks.some(({ key }) => typeof results[key] !== "string" || !Object.hasOwn(outcomes, results[key])))
    return new Response(null, { status: 400 });
  for (const { key, value, state } of tasks) {
    if (state.result) continue;
    const updated = JSON.stringify({ ticket: state.ticket, start: state.start, retry: Boolean(state.retry), result: results[key] });
    await env.DB.prepare("UPDATE settings SET value=? WHERE key=? AND value=?").bind(updated, key, value).run();
  }
  return Response.json({ ok: true });
}
