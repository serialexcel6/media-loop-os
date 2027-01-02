import { linkManual } from "./manualLinks.js";
import { threadsPayload } from "./preflight.js";
import { igSlidesEligible } from "../tiktok_photos.js";
import { escapeHtml, sendText, tgApi } from "../telegram.js";
import { getTelegramChannelConfig } from "../analytics.js";
import { publishThreadsPost } from "../threads.js";
import { publishInstagramMedia } from "../instagram.js";
import { t } from "../i18n.js";
import { PLATFORMS, FORMAT_LABELS, isStaticTier, ensureSlotHashtags, formatSlotTag, makeSlotId, getKyivParts, kyivYmdTimeToUtcIso, addDaysYmd, formatKyivLabel, canDispatchSlot, queueJson } from "./base.js";
import { sendTelegramSlot } from "./channel.js";
import { syncCalendarWindow } from "./planning.js";
import { maybeArchiveJobIfComplete } from "./receipts.js";
import { threadsReceipt } from "./editorial.js";
import { validReceipt, slotLocation, actionValues, sameSlot } from "./buttons.js";
import { sendCalendarView, sendSlotCard } from "./cards.js";
import { completePublicSlides, stageInstagram, dispatchCalendarPost, resolveLateDelivery, holdUnknown } from "./delivery.js";

// Telegram cards outlive the slot revision. The refresh action always reloads current state.
export async function retireLaunch(token, chatId, cb, slot, lang) {
  if (!cb?.message?.message_id || !["instagram", "tiktok"].includes(slot.platform)) return;
  await tgApi(token, "editMessageReplyMarkup", {
    chat_id: chatId,
    message_id: cb.message.message_id,
    reply_markup: { inline_keyboard: [[{
      text: "🔄 " + t(lang, "work_refresh"),
      callback_data: "cal_open:" + slot.slot_id,
    }]] },
  }).catch(() => {});
}

export async function slotActions({ env, chatId, cb, action, arg, lang, token, msgId, brandSlug, checkedSlot }) {
  if (["cal_done", "cal_snooze", "cal_pub_now"].includes(action) && checkedSlot && !validReceipt(checkedSlot)) {
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id, text: t(lang, "cal_invalid_job"), show_alert: true
    });
    return true;
  }
  if (action === "cal_pub_now") {
    const s = checkedSlot;
    if (!canDispatchSlot(s)) {
      await retireLaunch(token, chatId, cb, s, lang);
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_already_pub") });
      return true;
    }
    let material = {};
    if (s.job_id) {
      const job = await env.DB.prepare("SELECT status, video_meta_json FROM jobs WHERE job_id=? AND brand_slug=?")
        .bind(s.job_id,brandSlug).first();
      const meta = queueJson(job?.video_meta_json);
      material = meta;
      if (!job || ["deleted","archived","rejected"].includes(job.status) || meta.media_missing || meta.broken_link) {
        await tgApi(token,"answerCallbackQuery",{callback_query_id:cb.id,text:t(lang,job ? "cal_missing":"cal_missing_job"),show_alert:true});
        return true;
      }
    }
    const isJobVideoDispatch = Boolean(s?.job_id) && (
      (s?.platform === "tiktok" && s?.format === "video") ||
      (s?.platform === "youtube" && (s?.format === "shorts" || s?.format === "long")) ||
      (s?.platform === "instagram" && s?.format === "reels") ||
      (s?.platform === "telegram" && s?.format === "video")
    );
    if (!s || (!s.body_text && !isJobVideoDispatch)) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_slot_txt_missing") });
      return true;
    }
    if (s.platform === "instagram") {
      const prevSt = String(s.status || "ready");
      const claim = await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ?
           AND ${sameSlot}`
      ).bind(s.slot_id, ...actionValues(s)).run();
      if (!(claim?.meta?.changes > 0)) {
        await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_already_pub") });
        return true;
      }
      let jMeta = {};
      let jScript = {};
      if (s.job_id) {
        const jr = await env.DB.prepare(`SELECT script_json, video_meta_json FROM jobs WHERE job_id = ?`).bind(s.job_id).first().catch(() => null);
        try { if (jr?.video_meta_json) jMeta = JSON.parse(jr.video_meta_json); } catch {}
        try { if (jr?.script_json) jScript = JSON.parse(jr.script_json); } catch {}
      }
      if (isStaticTier(jMeta.tier || s.target_tier)) {
        await env.DB.prepare(`UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ?`).bind(prevSt, s.slot_id).run();
        await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_t1_manual") });
        return true;
      }
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_pub_ig") });
      if (s.format === "reels" && s.job_id) {
        const disp = await dispatchCalendarPost(env, lang, s, { job_id: s.job_id, only: "instagram", slot_id: s.slot_id });
        if (disp.uncertain) return true;
        if (disp?.ok) {
          const dispRec = JSON.stringify({ platform: "instagram", stage: "dispatched", dispatched_at: new Date().toISOString() });
          await env.DB.prepare(`UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`).bind(dispRec, s.slot_id).run();
          await retireLaunch(token, chatId, cb, s, lang);
          await sendText(token, chatId, t(lang, "cal_s2_ig", { title: s.title || s.slot_id }));
        } else {
          await env.DB.prepare(`UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`).bind(prevSt, s.slot_id).run();
          await sendText(token, chatId, t(lang, "cal_err_ig_wf", { err: disp?.error || "workflow error" }));
        }
        return true;
      }
      if (s.format === "carousel" && (s.external_id || jMeta.instagram_media_id)) {
        await env.DB.prepare("UPDATE calendar_slots SET status=? WHERE slot_id=? AND status='publishing'").bind(prevSt,s.slot_id).run();
        await sendText(token,chatId,t(lang,"cal_toast_already_pub"));
        return true;
      }
      if (s.format === "carousel" && s.job_id && env.GH_DISPATCH_TOKEN && igSlidesEligible(env,jMeta) &&
          String((await env.DB.prepare("SELECT value FROM settings WHERE key='ig_publish_mode'").first())?.value).trim().toLowerCase()==="auto") {
        if (!await stageInstagram(env,s,"publishing")) await sendText(token,chatId,t(lang,"cal_err_ig_wf",{err:"Stage 2"}));
        return true;
      }
      if (s.format === "carousel" && !completePublicSlides(jMeta)) {
        await env.DB.prepare(`UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`).bind(prevSt, s.slot_id).run();
        await sendText(token, chatId, t(lang, "cal_err_ig_car_url"));
        return true;
      }
      if (s.format === "post" && !jMeta.public_url_4x5) {
        await env.DB.prepare(`UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`).bind(prevSt, s.slot_id).run();
        await sendText(token, chatId, t(lang, "cal_err_ig_post_url"));
        return true;
      }
      const igCap = ensureSlotHashtags("instagram", s.format, s.body_text, jScript);
      const igPayload = s.format === "carousel"
        ? { format: "carousel", mediaUrls: jMeta.public_urls_4x5, caption: igCap }
        : { format: "post", mediaUrl: String(jMeta.public_url_4x5 || ""), caption: igCap };
      const igRes = await publishInstagramMedia(env, s.brand_slug || brandSlug, igPayload);
      if(igRes?.uncertain){await holdUnknown(env,s);await sendText(token,chatId,t(lang,"cal_st_check"));return true;}
      if (igRes?.ok) {
        const igExtId = String(igRes?.media_id || igRes?.id || "");
        const igRec = JSON.stringify({ platform: "instagram", format: igPayload.format, media_id: igExtId, published_at: new Date().toISOString() });
        await env.DB.prepare(`UPDATE calendar_slots SET status = 'published', reminder_sent = 1, external_id = ?, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ?`).bind(igExtId, igRec, s.slot_id).run();
        if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id);
        const stUrl = igPayload.mediaUrls?.[0] || igPayload.mediaUrl || "";
        const stRes = stUrl ? await publishInstagramMedia(env, s.brand_slug || brandSlug, { format: "stories", mediaUrl: stUrl }).catch(() => ({ ok: false })) : { ok: false };
        await sendText(token, chatId, t(lang, "cal_pub_ok_ig", { title: `${s.title || s.slot_id}${stRes?.ok ? t(lang, "cal_story_repost_ok") : ""}` }));
      } else {
        await env.DB.prepare(`UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`).bind(prevSt, s.slot_id).run();
        await sendText(token, chatId, t(lang, "cal_err_ig_api", { err: igRes?.error || "API error" }));
      }
      return true;
    }
    if (s.platform === "threads" || s.platform === "telegram") {
      const prevSt = String(s.status || "ready");
      const claim = await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ?
           AND ${sameSlot}`
      ).bind(s.slot_id, ...actionValues(s)).run();
      if (!(claim?.meta?.changes > 0)) {
        await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_already_pub") });
        return true;
      }
      if (s.platform === "threads") {
        await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_pub_th") });
        const thPubPayload = threadsPayload(s, material);
        const res = thPubPayload
          ? await publishThreadsPost(env, s.brand_slug || brandSlug, thPubPayload)
          : { ok: false, error: t(lang, s.format === "carousel" ? "cal_bad_slides" : "cal_image_url") };
      if(res?.uncertain){await holdUnknown(env,s);await sendText(token,chatId,t(lang,"cal_st_check"));return true;}
        if (res?.ok) {
          const thExtId = String(res?.post_id || "");
          const thRec = threadsReceipt(s, res, thExtId);
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, external_id = ?, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ?`
          ).bind(thExtId, thRec, s.slot_id).run();
          if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id).catch(() => {});
          await sendText(token, chatId, t(lang, "cal_pub_ok_th", { title: s.title || s.slot_id }));
        } else {
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(prevSt, s.slot_id).run();
          await sendText(token, chatId, t(lang, "cal_err_th_api", { err: res?.error || "API error" }));
        }
        return true;
      }
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_pub_tg") });
      if (s.format === "video" && s.job_id) {
        const disp = await dispatchCalendarPost(env, lang, s, { job_id: s.job_id, only: "telegram", slot_id: s.slot_id });
        if (disp.uncertain) return true;
        if (disp?.ok) {
          const dispRec = JSON.stringify({ platform: "telegram", stage: "dispatched", dispatched_at: new Date().toISOString() });
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(dispRec, s.slot_id).run();
          await sendText(token, chatId, t(lang, "cal_s2_tg", { title: s.title || s.slot_id }));
        } else {
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(prevSt, s.slot_id).run();
          await sendText(token, chatId, t(lang, "cal_err_tg_wf", { err: disp?.error || "workflow error" }));
        }
        return true;
      }
      const tgCfg = await getTelegramChannelConfig(env, s.brand_slug || brandSlug);
      if (!tgCfg?.chat_id) {
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(prevSt, s.slot_id).run();
        await sendText(token, chatId, t(lang, "cal_err_tg_nolink"));
        return true;
      }
      const res = await sendTelegramSlot(env,tgCfg,s,material,lang).catch(()=>({uncertain:true}));
      if(res?.uncertain){await holdUnknown(env,s);await sendText(token,chatId,t(lang,"cal_st_check"));return true;}
      if (res?.ok) {
        const tgExtId = String((Array.isArray(res.result) ? res.result[0] : res.result).message_id);
        const tgRec = JSON.stringify({ platform: "telegram", format: s.format, message_id: tgExtId, published_at: new Date().toISOString() });
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, external_id = ?, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ?`
        ).bind(tgExtId, tgRec, s.slot_id).run();
        if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id);
        await sendText(token, chatId, t(lang, "cal_pub_ok_tg", { title: s.title || s.slot_id }));
      } else {
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(prevSt, s.slot_id).run();
        await sendText(token, chatId, t(lang, "cal_err_tg_api", { err: res?.description || "API error" }));
      }
      return true;
    }
    if ((s.platform === "tiktok" && s.format === "video" && s.job_id) || (s.platform === "youtube" && (s.format === "shorts" || s.format === "long") && s.job_id)) {
      const prevSt = String(s.status || "ready");
      const claim = await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ?
           AND ${sameSlot}`
      ).bind(s.slot_id, ...actionValues(s)).run();
      if (!(claim?.meta?.changes > 0)) {
        await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_already_pub") });
        return true;
      }
      const isTt = s.platform === "tiktok";
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, isTt ? "cal_toast_pub_tt" : "cal_toast_pub_yt") });
      const disp = await dispatchCalendarPost(env, lang, s, {
        job_id: s.job_id,
        only: s.platform,
        slot_id: s.slot_id,
      });
      if (disp.uncertain) return true;
      if (disp?.ok) {
        const dispRec = JSON.stringify({ platform: s.platform, stage: "dispatched", dispatched_at: new Date().toISOString() });
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(dispRec, s.slot_id).run();
        await retireLaunch(token, chatId, cb, s, lang);
        await sendText(token, chatId, t(lang, isTt ? "cal_s2_tt" : "cal_s2_yt", { title: s.title || s.slot_id }));
      } else {
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(prevSt, s.slot_id).run();
        await sendText(token, chatId, t(lang, isTt ? "cal_err_tt_wf" : "cal_err_yt_wf", { err: disp?.error || "workflow error" }));
      }
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_manual_only") });
    return true;
  }

  if (action === "cal_ready") {
    const result = await env.DB.prepare(
      `UPDATE calendar_slots SET status = 'ready', reminder_sent = 0, updated_at = datetime('now') WHERE slot_id = ? AND ${sameSlot} AND status IN ('draft')`
    ).bind(arg, ...actionValues(checkedSlot)).run();
    if (!result.meta?.changes) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_slot_missing") });
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_rem_on") });
    await sendSlotCard(env, chatId, arg, msgId);
    return true;
  }

  if (action === "cal_done") {
    const slotRow = checkedSlot;
    const result = await env.DB.prepare(
      `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, updated_at = datetime('now'),
        publish_receipt_json=json_set(CASE WHEN json_type(publish_receipt_json)='null' THEN '{}' ELSE publish_receipt_json END, '$.confirmed_by','owner','$.confirmed_at',datetime('now'))
        WHERE slot_id = ? AND ${sameSlot} AND status IN ('draft','ready','dispatched')`
    ).bind(arg, ...actionValues(checkedSlot)).run();
    if (!result.meta?.changes) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_slot_missing") });
      return true;
    }
    await resolveLateDelivery(env, brandSlug, arg);
    await linkManual(env, brandSlug, [slotRow.platform], arg);
    const archived = slotRow?.job_id ? await maybeArchiveJobIfComplete(env, slotRow.job_id) : false;
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: archived ? t(lang, "cal_toast_archived") : t(lang, "cal_toast_marked") });
    if (msgId) {
      await tgApi(token, "editMessageText", {
        chat_id: chatId,
        message_id: msgId,
        text: [slotRow && formatSlotTag(slotRow.platform,slotRow.format,slotRow.target_tier || ""),
          slotRow?.title, t(lang,"cal_owner_done")+" · "+getKyivParts(new Date()).hhmm,
          archived && t(lang,"cal_msg_archived")].filter(Boolean).join("\n"),
        reply_markup: { inline_keyboard: [[{ text: t(lang, "cal_toast_cal"), callback_data: "cal_view:today" }]] },
      });
    }
    return true;
  }

  if (action === "cal_snooze") {
    const nextIso = new Date(Math.max(Date.now(), Date.parse(checkedSlot.scheduled_utc) || 0) + 60 * 60_000).toISOString();
    const result = await env.DB.prepare(
      `UPDATE calendar_slots SET scheduled_utc = ?, reminder_sent = 0, updated_at = datetime('now') WHERE slot_id = ? AND ${sameSlot} AND status IN ('draft','ready','dispatched') AND CASE WHEN json_valid(publish_receipt_json) THEN coalesce(json_extract(publish_receipt_json,'$.stage'),'')!='backoff' ELSE 1 END`
    ).bind(nextIso, arg, ...actionValues(checkedSlot)).run();
    if (!result.meta?.changes) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_slot_missing") });
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_snoozed") });
    await sendText(token, chatId, t(lang, "cal_msg_snoozed", { dt: formatKyivLabel(nextIso) }));
    return true;
  }

  if (action === "cal_clear_job") {
    const jobId = arg;
    const j = await env.DB.prepare(
      `SELECT * FROM jobs WHERE job_id = ? AND brand_slug = ?`
    ).bind(jobId, brandSlug).first();
    if (!jobId || !j) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_content_missing") });
      return true;
    }
    const [cleared] = await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM calendar_slots WHERE brand_slug = ? AND job_id = ? AND status IN ('empty','draft','ready')
          AND NOT EXISTS (SELECT 1 FROM calendar_slots WHERE brand_slug = ? AND job_id = ?
                          AND status IN ('publishing','dispatched'))`
      ).bind(brandSlug, jobId, brandSlug, jobId),
      env.DB.prepare(
        `UPDATE jobs SET status = CASE WHEN EXISTS
           (SELECT 1 FROM calendar_slots WHERE job_id = jobs.job_id AND status = 'published')
           THEN 'published' ELSE 'vaulted' END,
           video_meta_json = json_remove(COALESCE(NULLIF(video_meta_json, ''), '{}'), '$.scheduled_utc', '$.manual_reminder_sent'),
           updated_at = datetime('now')
         WHERE job_id = ? AND brand_slug = ? AND status = 'scheduled' AND changes() > 0`
      ).bind(jobId, brandSlug),
    ]);
    if (!cleared.meta?.changes) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_already_pub") });
      return true;
    }
    await syncCalendarWindow(env, brandSlug, { force: true });
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_cleared") });
    let sc = {};
    try { sc = JSON.parse(j?.script_json || "{}"); } catch {}
    const title = String(sc.title || j?.topic || jobId).trim();
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: t(lang, "cal_msg_cleared", { title: escapeHtml(title) }),
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[
          { text: t(lang, "cal_btn_spread"), callback_data: `cal_spread:${jobId}` },
          { text: t(lang, "cal_toast_cal"), callback_data: "cal_view:today" },
        ]],
      },
    });
    return true;
  }

  if (action === "cal_del") {
    const { id, back } = slotLocation(arg);
    // Keep a cancellation marker so template sync cannot regenerate this occurrence.
    const [cancelled] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE calendar_slots SET status = 'skipped', source = 'cancelled',
          reminder_sent = 1, updated_at = datetime('now')
         WHERE slot_id = ? AND ${sameSlot} AND status IN ('empty', 'ready', 'draft')`
      ).bind(id, ...actionValues(checkedSlot)),
      env.DB.prepare(
        `UPDATE jobs SET status = 'vaulted',
           video_meta_json = json_remove(COALESCE(NULLIF(video_meta_json, ''), '{}'), '$.scheduled_utc', '$.manual_reminder_sent'),
           updated_at = datetime('now')
         WHERE brand_slug = ? AND status = 'scheduled' AND changes() > 0
           AND job_id = (SELECT job_id FROM calendar_slots
                         WHERE slot_id = ? AND brand_slug = ? AND source = 'cancelled' AND status = 'skipped' AND job_id != '')
           AND NOT EXISTS (SELECT 1 FROM calendar_slots WHERE job_id = jobs.job_id AND status != 'skipped')`
      ).bind(brandSlug, id, brandSlug),
    ]);
    const key = cancelled.meta?.changes ? "cal_toast_deleted" : "cal_slot_missing";
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, key) });
    await sendCalendarView(env, chatId, back, msgId);
    return true;
  }

  if (action === "cal_add") {
    const parts = String(arg || "start").split("|");
    if (parts[0] === "start") {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
      await tgApi(token, "editMessageText", {
        chat_id: chatId,
        message_id: msgId,
        text: t(lang, "cal_add_s1"),
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "📺 YouTube", callback_data: "cal_add:p|youtube" },
              { text: "🎵 TikTok", callback_data: "cal_add:p|tiktok" },
            ],
            [
              { text: "📸 Instagram", callback_data: "cal_add:p|instagram" },
              { text: "💬 Telegram", callback_data: "cal_add:p|telegram" },
            ],
            [
              { text: "🧵 Threads", callback_data: "cal_add:p|threads" },
              { text: "𝕏 X", callback_data: "cal_add:p|x" },
            ],
            [
              { text: t(lang, "cal_btn_back"), callback_data: "cal_view:today" },
            ],
          ],
        },
      });
      return true;
    }
    if (parts[0] === "p") {
      const plat = parts[1];
      const info = PLATFORMS[plat];
      if (!info) return true;
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
      const kb = info.formats.map((f) => [{ text: `${info.icon} ${FORMAT_LABELS[f] || f}`, callback_data: `cal_add:f|${plat}|${f}` }]);
      kb.push([{ text: t(lang, "cal_btn_back"), callback_data: "cal_add:start" }]);
      await tgApi(token, "editMessageText", {
        chat_id: chatId,
        message_id: msgId,
        text: t(lang, "cal_add_s2", { icon: info.icon, name: info.name }),
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: kb },
      });
      return true;
    }
    if (parts[0] === "f") {
      const [, plat, fmt] = parts;
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
      const kb = [
        [
          { text: t(lang, "cal_add_today", { time: "18:00" }), callback_data: `cal_add:t|${plat}|${fmt}|0|18:00` },
          { text: t(lang, "cal_add_today", { time: "21:00" }), callback_data: `cal_add:t|${plat}|${fmt}|0|21:00` },
        ],
        [
          { text: t(lang, "cal_add_tomorrow", { time: "13:30" }), callback_data: `cal_add:t|${plat}|${fmt}|1|13:30` },
          { text: t(lang, "cal_add_tomorrow", { time: "19:00" }), callback_data: `cal_add:t|${plat}|${fmt}|1|19:00` },
        ],
        [
          { text: t(lang, "cal_add_in2d", { time: "19:00" }), callback_data: `cal_add:t|${plat}|${fmt}|2|19:00` },
          { text: t(lang, "cal_btn_back"), callback_data: `cal_add:p|${plat}` },
        ],
      ];
      await tgApi(token, "editMessageText", {
        chat_id: chatId,
        message_id: msgId,
        text: t(lang, "cal_add_s3", { tag: formatSlotTag(plat, fmt) }),
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: kb },
      });
      return true;
    }
    if (parts[0] === "t") {
      const [, plat, fmt, offsetStr, hhmm] = parts;
      const todayYmd = getKyivParts(new Date()).ymd;
      const ymd = addDaysYmd(todayYmd, Number(offsetStr || 0));
      const schedUtc = kyivYmdTimeToUtcIso(ymd, hhmm);
      const slotId = makeSlotId();
      await env.DB.prepare(
        `INSERT INTO calendar_slots (slot_id, brand_slug, scheduled_utc, platform, format, status, source)
         VALUES (?, ?, ?, ?, ?, 'empty', 'manual')`
      ).bind(slotId, brandSlug, schedUtc, plat, fmt).run();
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_added") });
      await sendSlotCard(env, chatId, slotId, msgId);
      return true;
    }
  }

  return false;
}
