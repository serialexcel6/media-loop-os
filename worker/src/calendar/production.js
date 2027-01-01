import { productionMetadata } from "../production.js";
import { RENDER_WORKFLOW, dispatchWorkflow, sendText, tgApi } from "../telegram.js";
import { getActiveBrand } from "../brands.js";
import { getUiLang, t } from "../i18n.js";
import { prettyTier, trimShort } from "./base.js";
import { templateRevision } from "./buttons.js";

// Work survives calendar changes. Read only the fields needed for the phone view.
export const workFilter = "brand_slug=? AND status IN ('queued','pending_approval','waiting_flow_assets')";
export const workFields = `job_id,topic,status,telegram_message_id,updated_at,video_meta_json,
  CASE WHEN json_valid(video_meta_json) THEN json_extract(video_meta_json,'$.tier') END AS tier,
  CASE WHEN json_valid(video_meta_json) THEN json_extract(video_meta_json,'$.dispatch_uncertain') END AS uncertain,
  CAST((strftime('%s','now')-strftime('%s',updated_at))/60 AS INTEGER) AS age`;

export function workLabel(lang, job) {
  const metadata = productionMetadata(job.video_meta_json);
  if (!metadata) return t(lang, "work_invalid");
  if (job.status === "pending_approval") return t(lang, "work_review");
  if (job.status === "waiting_flow_assets") return t(lang, "work_flow");
  const checkpoint = metadata._stage1;
  if (checkpoint && (checkpoint.failed || job.age >= 60)) {
    return t(lang, "work_" + (checkpoint.ticket ? "dispatch" : checkpoint.step));
  }
  if (checkpoint && !checkpoint.ticket) return t(lang, "work_live_" + checkpoint.step);
  if (job.uncertain) return t(lang, "prod_check");
  return t(lang, job.age >= 60 ? "work_slow" : "work_queued");
}

export function workRef(brand, job) {
  return templateRevision(brand, [
    job.job_id, job.status, job.telegram_message_id, job.updated_at, job.video_meta_json,
  ]);
}

function canResume(job) {
  const checkpoint = productionMetadata(job.video_meta_json)?._stage1;
  return job.status === "queued" && checkpoint && (checkpoint.failed || job.age >= 60)
    && /^[\w-]{1,32}$/.test(job.job_id);
}

async function recoveryButton(brand, lang, job) {
  return {
    text: t(lang, "work_resume") + " · " + job.job_id,
    callback_data: "cal_resume:" + job.job_id + "." + await workRef(brand, job),
  };
}

export async function checkProduction(env) {
  if (!env.TELEGRAM_CHAT_ID || !env.TELEGRAM_BOT_TOKEN) return;
  const brand = await getActiveBrand(env);
  const lang = await getUiLang(env);
  const rows = await env.DB.prepare(`SELECT ${workFields},
      COALESCE(CASE WHEN json_valid(video_meta_json) THEN json_extract(video_meta_json,'$._stage1.run') END,'') AS notice_run FROM jobs
    WHERE brand_slug=? AND status='queued' AND (datetime(updated_at)<=datetime('now','-60 minutes')
      OR CASE WHEN json_valid(video_meta_json) THEN json_extract(video_meta_json,'$._stage1.failed') END=1)
    AND NOT EXISTS (SELECT 1 FROM settings WHERE key='stage1_notice_'||jobs.job_id AND value=jobs.updated_at||':'||
      COALESCE(CASE WHEN json_valid(jobs.video_meta_json) THEN json_extract(jobs.video_meta_json,'$._stage1.run') END,''))
    ORDER BY updated_at LIMIT 3`).bind(brand).all();
  for (const job of rows.results) {
    const key = "stage1_notice_" + job.job_id;
    const value = job.updated_at + ":" + job.notice_run;
    const lock = await env.DB.prepare(`INSERT INTO settings(key,value)
      SELECT ?,? WHERE EXISTS (SELECT 1 FROM jobs WHERE job_id=? AND brand_slug=? AND status='queued' AND updated_at=? AND video_meta_json IS ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now') WHERE settings.value<>excluded.value`)
      .bind(key, value, job.job_id, brand, job.updated_at, job.video_meta_json).run();
    if (!lock.meta?.changes) continue;
    const buttons = [[{ text: t(lang, "work_title"), callback_data: "cal_work:0" }]];
    if (canResume(job)) buttons.unshift([await recoveryButton(brand, lang, job)]);
    const sent = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: env.TELEGRAM_CHAT_ID,
      text: "⚠️ " + trimShort(job.topic, 110) + "\n" + workLabel(lang, job) + "\n#" + job.job_id,
      reply_markup: { inline_keyboard: buttons },
    }).catch(() => null);
    if (!sent?.ok) {
      await env.DB.prepare("DELETE FROM settings WHERE key=? AND value=?").bind(key, value).run();
    }
  }
}

export async function resumeProduction(env, chatId, brand, lang, arg) {
  const note = key => sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, key));
  const [id, revision] = arg.split(".");
  const job = await env.DB.prepare(`SELECT ${workFields},voice FROM jobs WHERE brand_slug=? AND job_id=?`)
    .bind(brand, id).first();
  if (!job || !canResume(job) || await workRef(brand, job) !== revision) return note("cal_changed_pick");

  const metadata = productionMetadata(job.video_meta_json);
  const checkpoint = metadata._stage1;
  checkpoint.ticket = crypto.randomUUID();
  checkpoint.failed = false;
  const locked = JSON.stringify(metadata);
  const lock = await env.DB.prepare(`UPDATE jobs SET video_meta_json=?,updated_at=datetime('now')
    WHERE brand_slug=? AND job_id=? AND status='queued' AND updated_at=? AND video_meta_json=?`)
    .bind(locked, brand, id, job.updated_at, job.video_meta_json).run();
  if (!lock.meta?.changes) return note("cal_changed_pick");

  const result = await dispatchWorkflow(env, RENDER_WORKFLOW, {
    brand, job_id: id, mode: checkpoint.mode, tier: checkpoint.tier,
    voice: job.voice || "Algenib", topic: "resume:" + checkpoint.ticket,
  }).catch(() => ({ uncertain: true }));
  if (result.ok) return note("prod_started");
  // A lost acknowledgement can still mean a live run. Only unlock on a definite rejection.
  if (result.uncertain || result.status >= 500 || result.status === 408) return note("prod_check");
  await env.DB.prepare(`UPDATE jobs SET video_meta_json=?,updated_at=?
    WHERE job_id=? AND brand_slug=? AND status='queued' AND video_meta_json=?`)
    .bind(job.video_meta_json, job.updated_at, id, brand, locked).run();
  return note("work_rejected");
}

export async function workScreen(env, chatId, msgId, brand, lang, arg) {
  const { n } = await env.DB.prepare("SELECT count(*) n FROM jobs WHERE " + workFilter).bind(brand).first();
  const page = Math.min(Number(arg) >>> 0, Math.max(0, Math.ceil(n / 5) - 1));
  const { results } = await env.DB.prepare(`SELECT ${workFields} FROM jobs WHERE ${workFilter}
    ORDER BY CASE status WHEN 'pending_approval' THEN 0 WHEN 'waiting_flow_assets' THEN 1 ELSE 2 END,
    updated_at,job_id LIMIT 5 OFFSET ?`).bind(brand, page * 5).all();
  const lines = [t(lang, "work_title") + " · " + n];
  const buttons = [];
  if (!n) lines.push(t(lang, "work_empty"));
  for (const [index, job] of results.entries()) {
    const position = page * 5 + index + 1;
    const tier = job.tier ? trimShort(prettyTier(job.tier), 12) + " · " : "";
    const age = job.age != null && job.age >= 0 ? " · " + t(lang, "work_age", { n: job.age }) : "";
    lines.push("", position + ". " + tier + trimShort(job.topic, 110),
      workLabel(lang, job), "#" + trimShort(job.job_id, 40) + age);
    if (canResume(job)) buttons.push([await recoveryButton(brand, lang, job)]);
    if (job.status !== "queued" && Number.isSafeInteger(job.telegram_message_id) && job.telegram_message_id > 0) {
      buttons.push([{
        text: "↩ " + position + " · " + t(lang, "work_find"),
        callback_data: "cal_origin:" + job.telegram_message_id + "." + await workRef(brand, job),
      }]);
    }
  }
  const nav = [];
  if (page) nav.push({ text: "‹", callback_data: "cal_work:" + (page - 1) });
  if ((page + 1) * 5 < n) nav.push({ text: "›", callback_data: "cal_work:" + (page + 1) });
  if (n) nav.push({ text: t(lang, "work_refresh"), callback_data: "cal_work:" + page });
  if (nav.length) buttons.push(nav);
  buttons.push([{ text: t(lang, "prod_title"), callback_data: "cal_queue:0" }]);
  return tgApi(env.TELEGRAM_BOT_TOKEN, msgId ? "editMessageText" : "sendMessage", {
    chat_id: chatId, ...(msgId ? { message_id: msgId } : {}),
    text: lines.join("\n"), reply_markup: { inline_keyboard: buttons },
  });
}
