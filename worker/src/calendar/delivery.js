import { savedIssue } from "./remoteChecks.js";
import { photoEligible, igSlidesEligible } from "../tiktok_photos.js";
import {
  PUBLISH_WORKFLOW,
  dispatchWorkflow,
  sendText,
  tgApi,
} from "../telegram.js";
import { getActiveBrand } from "../brands.js";
import { t } from "../i18n.js";
import {
  PLATFORMS,
  formatSlotTag,
  trimShort,
  formatKyivLabel,
  AUTO_TEXT_SQL,
  slotReceipt,
  deliveryLabel,
  queueJson,
} from "./base.js";
import { actionValues, sameSlot, templateRevision } from "./buttons.js";

import { completePublicSlides, inspectSlot, readModes } from "./preflight.js";
export { completePublicSlides };

// Reserve before dispatch. A timeout could mean GitHub already started the runner.
export async function stageInstagram(env, s, from) {
  const receipt = JSON.stringify({platform:"instagram", mode:"ig_slides", stage:"dispatched",
    dispatched_at:new Date().toISOString()});
  const claim = await env.DB.prepare(
    `UPDATE calendar_slots SET status='dispatched', reminder_sent=1, publish_receipt_json=?, updated_at=datetime('now')
     WHERE slot_id=? AND job_id=? AND brand_slug=? AND scheduled_utc=? AND status=? AND publish_receipt_json=?
     AND coalesce(external_id,'')=''`
  ).bind(receipt,s.slot_id,s.job_id,s.brand_slug,s.scheduled_utc,from,s.publish_receipt_json).run();
  if (claim.meta?.changes !== 1) return true;
  const result = await dispatchWorkflow(env,PUBLISH_WORKFLOW,{
    job_id:s.job_id, only:"instagram", slot_id:s.slot_id
  }).catch(()=>null);
  if (!dispatchRejected(result)) return true;
  if(from==="ready" && await deferRejected(env,s,result,"auto",receipt)) return true;
  const reset = await env.DB.prepare(
    `UPDATE calendar_slots SET status=?, reminder_sent=?, publish_receipt_json=?
     WHERE slot_id=? AND status='dispatched' AND publish_receipt_json=?`
  ).bind(s.status,s.reminder_sent,s.publish_receipt_json,s.slot_id,receipt).run();
  return reset.meta?.changes !== 1;
}

// Only a rejected scheduled workflow may enter this queue. A timeout or 5xx
// may already have started Stage 2. Never replay those requests.
const retrySettings = {youtube:"youtube_privacy",telegram:"tg_publish_mode",instagram:"ig_publish_mode",tiktok:"tiktok_publish_mode"};
const retryRevision = (s,j) => templateRevision(s.brand_slug,[s.slot_id,s.job_id,s.platform,s.format,s.target_tier,
  s.scheduled_utc,s.title,s.body_text,s.extra_text,s.drive_url,j.status,j.video_meta_json,j.script_json]);

export async function deferRejected(env,s,result,mode,expected=s.publish_receipt_json){
  if(result?.status!==429 || !mode || !s.job_id || s.external_id || s.external_url) return false;
  const now=Date.now(), due=now+Math.max(60000,result.retryMs||0);
  const tooLate=!Number.isFinite(due) || due>Date.parse(s.scheduled_utc)+25*60000;
  const j=s.dispatchSnapshot;
  const receipt=tooLate||!j ? JSON.stringify({mode:"retry_exhausted",confirmed_status:"manual_required"}) : JSON.stringify({stage:"backoff",reason:"github_429",due,mode,revision:await retryRevision(s,j)});
  await env.DB.prepare(`UPDATE calendar_slots SET status='dispatched',reminder_sent=?,
    publish_receipt_json=?,updated_at=datetime('now') WHERE slot_id=? AND brand_slug=? AND job_id=?
    AND scheduled_utc=? AND status=? AND publish_receipt_json=? AND external_id='' AND external_url=''`)
    .bind(tooLate||!j?0:1,receipt,s.slot_id,s.brand_slug,s.job_id,s.scheduled_utc,expected===s.publish_receipt_json?"publishing":"dispatched",expected).run();
  // A competing update owns the result. Never roll it back.
  return true;
}

export async function resumeRejected(env,brand,now){
  const rows=await env.DB.prepare(`SELECT c.*,j.status AS job_status,j.video_meta_json,j.script_json
    FROM calendar_slots c LEFT JOIN jobs j ON j.job_id=c.job_id AND j.brand_slug=c.brand_slug
    WHERE c.brand_slug=? AND c.status='dispatched'
    AND CASE WHEN json_valid(c.publish_receipt_json) THEN
      json_extract(c.publish_receipt_json,'$.stage')='backoff' AND json_extract(c.publish_receipt_json,'$.due')<=? ELSE 0 END
    ORDER BY c.scheduled_utc LIMIT 5`).bind(brand,now).all();
  for(const s of rows.results){
    const r=slotReceipt(s),setting=retrySettings[s.platform];
    const meta=queueJson(s.video_meta_json);
    const slides=s.platform==="instagram" && s.format==="carousel";
    const photo=s.platform==="tiktok" && ["photo","carousel"].includes(s.format);
    const mode=setting && await env.DB.prepare("SELECT lower(trim(value)) AS value FROM settings WHERE key=?").bind(setting).first();
    const externalKey={youtube:"youtube_video_id",tiktok:"tiktok_publish_id",instagram:"instagram_media_id",telegram:"telegram_message_id"}[s.platform];
    const valid=externalKey && !meta[externalKey] && mode?.value===r.mode && r.reason==="github_429" && env.GH_DISPATCH_TOKEN &&
      now<=Date.parse(s.scheduled_utc)+30*60000 && !s.external_id && !s.external_url &&
      ["scheduled","vaulted","approved"].includes(s.job_status) &&
      (!slides || (igSlidesEligible(env,meta)&&!meta.instagram_media_id)) &&
      (!photo || (photoEligible(env,meta,s.format)&&!meta.tiktok_photo_inbox_confirmed)) &&
      r.revision===await retryRevision(s,{...s,status:s.job_status});
    const stop=async (expected,reason)=>env.DB.prepare(`UPDATE calendar_slots SET reminder_sent=0,
      publish_receipt_json=?,updated_at=datetime('now') WHERE slot_id=? AND brand_slug=? AND job_id=?
      AND status='dispatched' AND publish_receipt_json=?`)
      .bind(JSON.stringify({mode:reason,confirmed_status:"manual_required"}),s.slot_id,brand,s.job_id,expected).run();
    if(!valid){ await stop(s.publish_receipt_json,"retry_changed"); continue; }
    const receipt=JSON.stringify({platform:s.platform,stage:"dispatched",dispatched_at:new Date(now).toISOString(),
      mode:slides?"ig_slides":photo?"photo_inbox":s.platform==="tiktok"?r.mode:undefined,
      privacy:s.platform==="youtube"?r.mode:undefined,retry:1});
    const claim=await env.DB.prepare(`UPDATE calendar_slots SET publish_receipt_json=?,updated_at=datetime('now')
      WHERE slot_id=? AND brand_slug=? AND job_id=? AND scheduled_utc=? AND status='dispatched'
      AND publish_receipt_json=? AND external_id='' AND external_url='' AND platform=? AND format=? AND target_tier=?
      AND title=? AND body_text=? AND extra_text=? AND drive_url=?
      AND EXISTS(SELECT 1 FROM settings WHERE key=? AND lower(trim(value))=?)
      AND EXISTS(SELECT 1 FROM jobs WHERE job_id=? AND brand_slug=? AND status=? AND video_meta_json IS ? AND script_json IS ?)`)
      .bind(receipt,s.slot_id,brand,s.job_id,s.scheduled_utc,s.publish_receipt_json,s.platform,s.format,s.target_tier,
        s.title,s.body_text,s.extra_text,s.drive_url,setting,r.mode,s.job_id,brand,s.job_status,s.video_meta_json,s.script_json).run();
    if(!claim.meta?.changes) continue;
    const result=await dispatchWorkflow(env,PUBLISH_WORKFLOW,{job_id:s.job_id,only:s.platform,slot_id:s.slot_id}).catch(()=>null);
    if(dispatchRejected(result)) await stop(receipt,"retry_exhausted");
    // Success and unknown delivery both wait for a receipt or the late-delivery check.
  }
}

export function dispatchRejected(result) {
  return [400, 401, 403, 404, 422, 429].includes(result?.status);
}

export async function dispatchCalendarPost(env, lang, slot, inputs) {
  const result = await dispatchWorkflow(env, PUBLISH_WORKFLOW, inputs).catch(() => null);
  if (!env.GH_DISPATCH_TOKEN || result?.ok || dispatchRejected(result)) return result;
  await sendText(env.TELEGRAM_BOT_TOKEN, String(env.TELEGRAM_CHAT_ID),
    t(lang, "cal_dispatch_unknown", {
      platform: PLATFORMS[slot.platform]?.name || slot.platform,
      title: trimShort(slot.title || slot.slot_id, 72),
    })).catch(() => console.warn("[calendar] pending dispatch notification failed"));
  return { ok: false, uncertain: true };
}

// A fast runner can claim or finish the slot before GitHub answers the dispatch.
// Only the original publishing revision may issue a "waiting" notification.
export async function acknowledgeDispatch(env, slot, options = {}) {
  const receipt = JSON.stringify({
    platform: slot.platform,
    ...options,
    stage: "dispatched",
    dispatched_at: new Date().toISOString(),
  });
  const result = await env.DB.prepare(`
    UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1,
      publish_receipt_json=?, updated_at=datetime('now')
    WHERE slot_id=? AND ${sameSlot}
  `).bind(receipt, slot.slot_id, ...actionValues({ ...slot, status: "publishing" })).run();
  return result.meta?.changes === 1;
}

function lateReason(slotId) {
  return `Missing publication receipt after 45 min (slot ${slotId})`;
}

export async function resolveLateDelivery(env, brand, slotId) {
  await env.DB.prepare(
    "UPDATE interruptions SET resolved = 1 WHERE brand_slug = ? AND resolved = 0 AND reason = ?"
  ).bind(brand, lateReason(slotId)).run().catch(() => console.warn("[calendar] cannot resolve delivery alert"));
}

// A timeout is not proof of failure. Never requeue a post that may already be live.
export async function flagLateDeliveries(env, lang) {
  const brand = await getActiveBrand(env);
  const pending = await env.DB.prepare(
    `SELECT slot_id, job_id, platform, title, scheduled_utc, status, updated_at, publish_receipt_json
     FROM calendar_slots WHERE brand_slug = ? AND datetime(updated_at) <= datetime('now','-45 minutes')
       AND CASE WHEN json_valid(publish_receipt_json) THEN json_type(publish_receipt_json) IN ('null','object') ELSE 0 END
       AND (status = 'publishing' OR (status = 'dispatched' AND
         CASE WHEN json_valid(publish_receipt_json) THEN
           json_extract(publish_receipt_json,'$.stage') = 'dispatched'
           AND json_extract(publish_receipt_json,'$.confirmed_status') IS NULL ELSE 0 END))
     ORDER BY updated_at LIMIT 5`
  ).bind(brand).all();
  const buttons = [], notices = [];
  for (const row of pending.results || []) {
    const receipt = JSON.stringify({
      ...slotReceipt(row),
      confirmed_status: "manual_required",
      mode: "unconfirmed",
      review_at: new Date().toISOString(),
      review_id: crypto.randomUUID(),
    });
    // Bind the interruption to this exact claim in the same D1 transaction.
    const [result] = await env.DB.batch([
      env.DB.prepare(`
        UPDATE calendar_slots SET status='dispatched', reminder_sent=1, publish_receipt_json=?, updated_at=datetime('now')
        WHERE slot_id=? AND brand_slug=? AND job_id IS ? AND status=? AND updated_at=? AND publish_receipt_json IS ?
      `).bind(receipt, row.slot_id, brand, row.job_id, row.status, row.updated_at, row.publish_receipt_json),
      env.DB.prepare(`
        INSERT INTO interruptions(job_id, brand_slug, rule_number, reason, resolved)
        SELECT job_id, brand_slug, 6, ?, 0 FROM calendar_slots
        WHERE slot_id=? AND brand_slug=? AND status='dispatched' AND publish_receipt_json=?
      `).bind(lateReason(row.slot_id), row.slot_id, brand, receipt),
    ]);
    if (result.meta?.changes) notices.push({ row, receipt });
  }
  const active = [];
  for (const { row, receipt } of notices) {
    const current = await env.DB.prepare(`
      SELECT 1 FROM calendar_slots WHERE brand_slug=? AND slot_id=?
        AND status='dispatched' AND publish_receipt_json=?
    `).bind(brand, row.slot_id, receipt).first();
    if (!current) continue;
    active.push([brand, row.slot_id, receipt]);
    const platform = PLATFORMS[row.platform]?.short || row.platform;
    const title = trimShort(String(row.title || "").replace(/\s+/g, " "), 32);
    const label = [platform, formatKyivLabel(row.scheduled_utc), title].filter(Boolean).join(" · ");
    buttons.push([{ text: label, callback_data: "cal_open:" + row.slot_id }]);
  }
  if (buttons.length) {
    const notice = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: env.TELEGRAM_CHAT_ID, text: t(lang, "cal_late_receipts"),
      reply_markup: { inline_keyboard: buttons },
    }).catch(()=>null);
    // Only rearm the owner reminder. A late platform receipt always wins.
    if (!notice?.ok) {
      await env.DB.batch(active.map(args => env.DB.prepare(`
        UPDATE calendar_slots SET reminder_sent=0 WHERE brand_slug=? AND slot_id=?
          AND status='dispatched' AND publish_receipt_json=?
      `).bind(...args)));
      return 0;
    }
  }
  return buttons.length;
}

// Read only. A valid reference is not proof that the remote file can be downloaded.
export async function readiness(env, brand, lang, requestedPage = 0) {
  const now=Date.now();
  const rows=await env.DB.prepare(
    `SELECT c.*, j.job_state, j.video_meta_json AS metadata, j.script_json, ${AUTO_TEXT_SQL} AS auto_text
     FROM calendar_slots c LEFT JOIN (SELECT job_id,brand_slug,status AS job_state,video_meta_json,script_json FROM jobs) j ON c.job_id=j.job_id AND c.brand_slug=j.brand_slug
     WHERE c.brand_slug=? AND c.status NOT IN ('published','skipped')
       AND (c.scheduled_utc BETWEEN ? AND ? OR (c.status IN ('ready','dispatched','publishing') AND c.scheduled_utc BETWEEN ? AND ?))
     ORDER BY c.scheduled_utc LIMIT 200`
  ).bind(brand,new Date(now).toISOString(),new Date(now+7*86400000).toISOString(),new Date(now-2*86400000).toISOString(),new Date(now).toISOString()).all();
  const modes = await readModes(env);
  const by=new Map(), alerts=[];
  for (const row of rows.results) {
    const date=new Date(row.scheduled_utc), future=date.getTime()>=now;
    const name=PLATFORMS[row.platform]?.short || row.platform;
    const issue = await inspectSlot(env, row, now, modes) || await savedIssue(env, row, modes, now);
    if (future) {
      const bucket=by.get(name)||{total:0,ready:0,auto:0,gaps:0};
      bucket.total++;
      if (row.auto_text) bucket.auto++;
      else if (["empty","draft"].includes(row.status)) bucket.gaps++;
      else if (row.status==="ready" && !issue) bucket.ready++;
      by.set(name,bucket);
    }
    if (issue) alerts.push({future,id:row.slot_id,label:name+" · "+formatKyivLabel(row.scheduled_utc),reason:t(lang,issue)});
  }
  alerts.sort((a,b)=>Number(b.future)-Number(a.future));
  const lines=[t(lang,"cal_coverage")];
  for(const [name,b] of by) lines.push(name+"   "+b.ready+"/"+b.total+
    (b.auto?" · 🔵 "+b.auto:"")+(b.gaps?" · 🔴 "+b.gaps:""));
  lines.push("🔵 "+t(lang,"cal_auto_wait")+"   🔴 "+t(lang,"cal_need"),"",
    alerts.length?t(lang,"cal_issue")+" · "+alerts.length:t(lang,"cal_no_checks"));
  const pages = Math.max(1, Math.ceil(alerts.length / 6));
  const page = Math.max(0, Math.min(pages - 1, Math.trunc(Number(requestedPage)) || 0));
  const visible = alerts.slice(page * 6, page * 6 + 6);
  if (pages > 1) lines.push(`${page + 1} / ${pages}`);
  for (const item of visible) lines.push(item.label + " — " + item.reason);
  return { lines, alerts, page, pages, visible };
}

// Snoozed Inbox deliveries are reminders only. Do not repeat a platform request.
export async function reviewDue(env,brand,lang,now) {
  const overdue=new Date(now-30*60000).toISOString();
  const due=await env.DB.prepare(
    `SELECT slot_id,platform,format,scheduled_utc,status,job_id,publish_receipt_json FROM calendar_slots
     WHERE brand_slug=? AND reminder_sent=0 AND ((status='ready' AND scheduled_utc<?)
      OR (status='dispatched' AND scheduled_utc<=?)) ORDER BY scheduled_utc LIMIT 5`
  ).bind(brand,overdue,new Date(now).toISOString()).all();
  for (const r of due.results) {
    const args=[brand,r.slot_id,r.status,r.scheduled_utc,r.job_id];
    args.push(r.publish_receipt_json);
    const where="brand_slug=? AND slot_id=? AND status=? AND scheduled_utc=? AND job_id=? AND publish_receipt_json=?";
    const claim=await env.DB.prepare("UPDATE calendar_slots SET reminder_sent=1 WHERE "+where+" AND reminder_sent=0").bind(...args).run();
    if(!claim.meta?.changes) continue;
    const label=formatSlotTag(r.platform,r.format)+" · "+formatKyivLabel(r.scheduled_utc);
    const res=await tgApi(env.TELEGRAM_BOT_TOKEN,"sendMessage",{chat_id:env.TELEGRAM_CHAT_ID,
      text:label+"\n"+t(lang,r.status==="ready"?"cal_overdue":(["retry_changed","retry_exhausted","unconfirmed"].includes(slotReceipt(r).mode)?deliveryLabel(slotReceipt(r)):"cal_due_review")),
      reply_markup:{inline_keyboard:[[{text:label,callback_data:"cal_open:"+r.slot_id}]]}
    }).catch(()=>null);
    if(!res?.ok) await env.DB.prepare("UPDATE calendar_slots SET reminder_sent=0 WHERE "+where+" AND reminder_sent=1").bind(...args).run();
  }
}

export async function holdUnknown(env,s){
  await env.DB.prepare(`UPDATE calendar_slots SET status='dispatched',reminder_sent=0,
    publish_receipt_json=?,updated_at=datetime('now') WHERE slot_id=? AND brand_slug=? AND job_id=?
    AND scheduled_utc=? AND status='publishing' AND publish_receipt_json=?`)
    .bind(JSON.stringify({mode:"unconfirmed",confirmed_status:"manual_required",review_at:new Date().toISOString()}),
      s.slot_id,s.brand_slug,s.job_id,s.scheduled_utc,s.publish_receipt_json).run();
}
