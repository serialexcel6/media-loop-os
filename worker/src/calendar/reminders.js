import { photoEligible, igSlidesEligible } from "../tiktok_photos.js";
import { PUBLISH_WORKFLOW, dispatchWorkflow, sendText, tgApi, recordInterruption } from "../telegram.js";
import { getActiveBrand } from "../brands.js";
import { getTelegramChannelConfig } from "../analytics.js";
import { publishThreadsPost } from "../threads.js";
import { publishInstagramMedia } from "../instagram.js";
import { getUiLang, t } from "../i18n.js";
import { isStaticTier, isCarouselTier, ensureSlotHashtags, formatSlotTag, getKyivParts, kyivYmdTimeToUtcIso, formatKyivLabel, AUTO_TEXT_SQL, slotReceipt } from "./base.js";
import { sendTelegramSlot } from "./channel.js";
import { ensureCalendarTables } from "./tables.js";
import { maybeArchiveJobIfComplete } from "./receipts.js";
import { threadsSourceNote, threadsReceipt, generateSlotContent } from "./editorial.js";
import { actionValues, sameSlot, slotButtonId } from "./buttons.js";
import { completePublicSlides, stageInstagram, deferRejected, resumeRejected, dispatchRejected, dispatchCalendarPost, flagLateDeliveries, reviewDue, holdUnknown } from "./delivery.js";
import { sendManualReminder } from "./manual.js";

export async function runCalendarReminders(env) {
  const lang = await getUiLang(env);
  await ensureCalendarTables(env);
  await flagLateDeliveries(env, lang).catch(() => console.warn("[calendar] late delivery check failed"));
  const nowMs = Date.now();
  const activeBrand = await getActiveBrand(env);
  await resumeRejected(env,activeBrand,nowMs).catch(()=>console.warn("[calendar] deferred dispatch check failed"));
  await reviewDue(env,activeBrand,lang,nowMs);

  const tgModeRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'tg_publish_mode'`).first().catch(() => null);
  const tgAuto = String(tgModeRow?.value || "").trim().toLowerCase() === "auto";
  const thModeRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'threads_publish_mode'`).first().catch(() => null);
  const thAuto = String(thModeRow?.value || "").trim().toLowerCase() === "auto";
  const xModeRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'x_publish_mode'`).first().catch(() => null);
  const xAuto = String(xModeRow?.value || "").trim().toLowerCase() === "auto";
  const igModeRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'ig_publish_mode'`).first().catch(() => null);
  const igAuto = String(igModeRow?.value || "").trim().toLowerCase() === "auto";
  const ttModeRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'tiktok_publish_mode'`).first().catch(() => null);
  const ttMode = String(ttModeRow?.value || "manual").trim().toLowerCase();
  const ttAuto = ttMode === "inbox" || ttMode === "inbox_draft";
  const ytPrivRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'youtube_privacy'`).first().catch(() => null);
  const ytPriv = String(ytPrivRow?.value || "manual").trim().toLowerCase();
  const ytAuto = ytPriv === "public" || ytPriv === "unlisted" || ytPriv === "private";

  // Auto-generate fresh, trend-grounded posts for upcoming empty Threads/Telegram/X slots (15 min before publish)
  const autoFillFrom = new Date(nowMs - 10 * 60_000).toISOString();
  const autoFillTo = new Date(nowMs + 15 * 60_000).toISOString();
  const emptyTextRows = await env.DB.prepare(
    `SELECT * FROM calendar_slots
     WHERE brand_slug = ? AND status = 'empty' AND scheduled_utc >= ? AND scheduled_utc <= ? AND ${AUTO_TEXT_SQL}
     ORDER BY scheduled_utc ASC LIMIT 3`
  ).bind(activeBrand,autoFillFrom, autoFillTo).all().catch(() => ({ results: [] }));

  for (const es of emptyTextRows?.results || []) {
    // Let an in-flight evening feed post finish, leaving the last five minutes
    // for an independent text if Instagram never confirms. No lock while waiting.
    if (es.platform === "threads" && es.format === "text" &&
        Date.parse(es.scheduled_utc) > nowMs + 5 * 60_000) {
      const target = getKyivParts(new Date(es.scheduled_utc));
      if (target.hhmm >= "16:00") {
        const pending = await env.DB.prepare(
          `SELECT 1 AS waiting FROM calendar_slots
           WHERE brand_slug = ? AND platform = 'instagram' AND format IN ('reels','carousel','post')
             AND status IN ('publishing','dispatched')
             AND unixepoch(scheduled_utc) BETWEEN unixepoch(?) AND unixepoch(?)
             AND CASE WHEN json_valid(publish_receipt_json)
               THEN json_extract(publish_receipt_json,'$.confirmed_status') IS NULL ELSE 1 END LIMIT 1`
        ).bind(es.brand_slug, kyivYmdTimeToUtcIso(target.ymd,"16:00"), new Date(nowMs).toISOString())
          .first().catch(() => null);
        if (pending) continue;
      }
    }
    const claimGen = await env.DB.prepare(
      `UPDATE calendar_slots SET status = 'draft', updated_at = datetime('now') WHERE slot_id = ? AND status = 'empty' AND scheduled_utc=? AND brand_slug=?`
    ).bind(es.slot_id,es.scheduled_utc,activeBrand).run().catch(() => null);
    if (!(claimGen?.meta?.changes > 0)) continue;
    try {
      const gen = await generateSlotContent(env, es.brand_slug, es, null);
      const normOp = (txt) => String(txt || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 24);
      let isDupAuto = false;
      if (gen.ok && gen.body_text) {
        const gKey = normOp(gen.body_text);
        if (gKey.length >= 16) {
          const prevPlat = await env.DB.prepare(
            `SELECT title FROM analytics_videos WHERE brand_slug = ? AND LOWER(platform) = ? AND COALESCE(published_at, updated_at) >= datetime('now', '-14 days') LIMIT 40`
          ).bind(es.brand_slug, es.platform).all().catch(() => ({ results: [] }));
          isDupAuto = (prevPlat?.results || []).some((pr) => {
            const pk = normOp(pr.title);
            return pk.length >= 16 && (pk === gKey || pk.includes(gKey.slice(0, 18)) || gKey.includes(pk.slice(0, 18)));
          });
        }
      }
      if (gen.ok && gen.body_text && !isDupAuto) {
        await env.DB.prepare(
          `UPDATE calendar_slots
           SET status = 'ready', title = ?, body_text = ?, extra_text = ?, reminder_sent = 0,
               publish_receipt_json = COALESCE(?, publish_receipt_json), updated_at = datetime('now')
           WHERE slot_id = ? AND status = 'draft' AND body_text=? AND job_id=?`
        ).bind(gen.title || es.platform.toUpperCase(), gen.body_text, gen.extra_text || "",
          gen.threadsSource ? JSON.stringify({ ...slotReceipt(es), threads_source: gen.threadsSource }) : null, es.slot_id,es.body_text,es.job_id).run();
      } else {
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'empty', updated_at = datetime('now') WHERE slot_id = ? AND status = 'draft' AND body_text=? AND job_id=?`
        ).bind(es.slot_id,es.body_text,es.job_id).run().catch(() => {});
      }
    } catch {
      await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'empty', updated_at = datetime('now') WHERE slot_id = ? AND status = 'draft' AND body_text=? AND job_id=?`
      ).bind(es.slot_id,es.body_text,es.job_id).run().catch(() => {});
    }
  }

  const cutoff = new Date(nowMs + 5 * 60_000 + 30_000).toISOString();
  const rows = await env.DB.prepare(
    `SELECT * FROM calendar_slots
     WHERE status = 'ready' AND reminder_sent = 0 AND brand_slug = ? AND scheduled_utc BETWEEN ? AND ?
     ORDER BY scheduled_utc ASC LIMIT 10`
  ).bind(activeBrand,new Date(nowMs-30*60000).toISOString(),cutoff).all();

  for (const s of rows?.results || []) {
    try {
    let autoFailReason = "";
    let linkedJobMeta = {};
    let linkedJobScript = {};
    if (s.job_id) {
      try {
        const jr = await env.DB.prepare(`SELECT status, script_json, video_meta_json FROM jobs WHERE job_id = ? AND brand_slug = ?`).bind(s.job_id,s.brand_slug).first();
        s.dispatchSnapshot=jr;
        if (jr?.video_meta_json) linkedJobMeta = JSON.parse(jr.video_meta_json);
        if (jr?.script_json) linkedJobScript = JSON.parse(jr.script_json);
      } catch {
        // A failed lookup must not silently turn a media post into a text post.
        console.warn("[calendar] linked job unavailable",s.slot_id);
        continue;
      }
    }
    const issue = s.external_id || s.external_url ? "cal_st_match" :
      s.job_id && (!s.dispatchSnapshot || ["deleted","archived","rejected"].includes(s.dispatchSnapshot.status))
        ? "cal_missing_job" : (linkedJobMeta.media_missing || linkedJobMeta.broken_link) ? "cal_missing" : "";
    if (issue) {
      const claim = await env.DB.prepare(`UPDATE calendar_slots SET reminder_sent=1
        WHERE slot_id=? AND reminder_sent=0 AND ${sameSlot}`).bind(s.slot_id,...actionValues(s)).run();
      if (claim.meta?.changes) {
        const sent = await tgApi(env.TELEGRAM_BOT_TOKEN,"sendMessage",{
          chat_id:env.TELEGRAM_CHAT_ID,text:formatSlotTag(s.platform,s.format)+" · "+formatKyivLabel(s.scheduled_utc)+"\n"+t(lang,issue),
          reply_markup:{inline_keyboard:[[{text:t(lang,"cal_toast_cal"),callback_data:"cal_open:"+s.slot_id}]]}
        }).catch(()=>null);
        if (!sent?.ok) await env.DB.prepare(`UPDATE calendar_slots SET reminder_sent=0
          WHERE slot_id=? AND ${sameSlot}`).bind(s.slot_id,...actionValues(s)).run();
      }
      continue;
    }

    // 100% AUTO: Telegram (T0 text post, T1/T1.1 4:5 photo, T2/T2.1 4:5 carousel album)
    if (s.platform === "telegram" && (s.format === "post" || s.format === "photo" || s.format === "carousel") && tgAuto && s.body_text) {
      const schedMs = Date.parse(s.scheduled_utc);
      if (!Number.isNaN(schedMs) && schedMs > nowMs + 60_000) {
        continue;
      }
      const tgCfg = await getTelegramChannelConfig(env, s.brand_slug);
      if (!tgCfg?.chat_id) {
        autoFailReason = t(lang, "cal_fail_tg_nolink");
      } else {
        const claim = await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
        ).bind(s.slot_id, ...actionValues(s)).run();
        if (!(claim?.meta?.changes > 0)) continue;
        const postRes = await sendTelegramSlot(env,tgCfg,s,linkedJobMeta,lang);
        if(postRes?.uncertain){await holdUnknown(env,s);continue;}
        if (postRes?.ok) {
          const tgExtId = Array.isArray(postRes?.result)
            ? String(postRes.result[0]?.message_id || "")
            : String(postRes?.result?.message_id || "");
          const tgReceipt = JSON.stringify({ platform: "telegram", format: s.format, message_id: tgExtId, published_at: new Date().toISOString() });
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, external_id = ?, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ?`
          ).bind(tgExtId, tgReceipt, s.slot_id).run();
          if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id);
          await sendText(
            env.TELEGRAM_BOT_TOKEN,
            String(env.TELEGRAM_CHAT_ID),
            t(lang, "cal_auto_pub_ok", { tag: formatSlotTag(s.platform, s.format), title: s.title || s.slot_id })
          );
          continue;
        }
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(s.slot_id).run();
        autoFailReason = String(postRes?.description || t(lang, "cal_fail_tg_api"));
      }
    }

    // 100% AUTO: Telegram Video (T3–T5 via stage2-publish.yml --only telegram)
    if (s.platform === "telegram" && s.format === "video" && tgAuto && !s.job_id) {
      autoFailReason = t(lang, "cal_fail_no_vid");
    }
    if (s.platform === "telegram" && s.format === "video" && tgAuto && s.job_id) {
      const schedMs = Date.parse(s.scheduled_utc);
      if (!Number.isNaN(schedMs) && schedMs > nowMs + 60_000) {
        continue;
      }
      const claim = await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
      ).bind(s.slot_id, ...actionValues(s)).run();
      if (!(claim?.meta?.changes > 0)) continue;
      const dispatch = await dispatchCalendarPost(env, lang, s, {
        job_id: s.job_id,
        only: "telegram",
        slot_id: s.slot_id,
      });
      if (dispatch?.uncertain || await deferRejected(env,s,dispatch,"auto")) continue;
      if (dispatch?.ok) {
        const dispReceipt = JSON.stringify({ platform: "telegram", stage: "dispatched", dispatched_at: new Date().toISOString() });
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(dispReceipt, s.slot_id).run();
        await sendText(
          env.TELEGRAM_BOT_TOKEN,
          String(env.TELEGRAM_CHAT_ID),
          t(lang, "cal_dispatched_msg", { plat: "💬 Telegram", tag: formatSlotTag(s.platform, s.format, s.target_tier || linkedJobMeta.tier || ""), title: s.title || s.slot_id })
        );
        continue;
      }
      await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
      ).bind(s.slot_id).run();
      autoFailReason = String(dispatch?.error || t(lang, "cal_fail_wf_dispatch"));
    }

    // 100% AUTO: Instagram (Option B Hybrid — T2.1/T2.2 Carousels & Posts direct + Story repost; T3-T5 Reels via workflow; T1.1/T1.2 & T0 Stories stay manual)
    if (s.platform === "instagram" && igAuto) {
      const slotTierLow = String(linkedJobMeta.tier || s.target_tier || "").toLowerCase();
      const isStaticReelsManual = isStaticTier(slotTierLow);
      const isT0StoryManual = s.format === "stories" && (!linkedJobMeta.public_url_4x5 && !linkedJobMeta.drive_file_id);
      if (!isStaticReelsManual && !isT0StoryManual) {
        const schedMs = Date.parse(s.scheduled_utc);
        if (!Number.isNaN(schedMs) && schedMs > nowMs + 60_000) {
          continue;
        }
        if (s.format === "carousel" && (s.external_id || linkedJobMeta.instagram_media_id)) {
          const receipt = JSON.stringify({mode:"possible_duplicate",confirmed_status:"manual_required"});
          const hold = await env.DB.prepare(
            `UPDATE calendar_slots SET status='dispatched', reminder_sent=1, publish_receipt_json=?, updated_at=datetime('now')
             WHERE slot_id=? AND status='ready' AND ${sameSlot}`
          ).bind(receipt,s.slot_id,...actionValues(s)).run();
          if (hold.meta?.changes) await sendText(env.TELEGRAM_BOT_TOKEN,String(env.TELEGRAM_CHAT_ID),
            "Instagram · "+t(lang,"cal_st_match")+" · "+(s.title || s.slot_id));
          continue;
        }
        if (s.format === "carousel" && s.job_id && env.GH_DISPATCH_TOKEN && igSlidesEligible(env,linkedJobMeta)) {
          if (await stageInstagram(env,s,"ready")) continue;
          autoFailReason = t(lang,"cal_retry_exhausted");
        } else if (s.format === "carousel" && completePublicSlides(linkedJobMeta)) {
          const claim = await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
          ).bind(s.slot_id, ...actionValues(s)).run();
          if (!(claim?.meta?.changes > 0)) continue;
          const igCap = ensureSlotHashtags("instagram", "carousel", s.body_text, linkedJobScript);
          const igRes = await publishInstagramMedia(env, s.brand_slug, {
            format: "carousel",
            mediaUrls: linkedJobMeta.public_urls_4x5,
            caption: igCap,
          });
          if(igRes?.uncertain){await holdUnknown(env,s);continue;}
          if (igRes?.ok) {
            const igExtId = String(igRes?.media_id || igRes?.id || "");
            const igRec = JSON.stringify({ platform: "instagram", format: "carousel", media_id: igExtId, published_at: new Date().toISOString() });
            await env.DB.prepare(
              `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, external_id = ?, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ?`
            ).bind(igExtId, igRec, s.slot_id).run();
            if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id);
            const stRepost = await publishInstagramMedia(env, s.brand_slug, {
              format: "stories",
              mediaUrl: linkedJobMeta.public_urls_4x5[0],
            }).catch(() => ({ ok: false }));
            const stNote = stRepost?.ok ? t(lang, "cal_story_repost_ok") : "";
            await sendText(
              env.TELEGRAM_BOT_TOKEN,
              String(env.TELEGRAM_CHAT_ID),
              t(lang, "cal_auto_pub_ok", { tag: formatSlotTag(s.platform, s.format, s.target_tier || ""), title: `${s.title || s.slot_id}${stNote}` })
            );
            continue;
          }
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(s.slot_id).run();
          autoFailReason = String(igRes?.error || "Instagram API error");
        } else if (s.format === "post" && linkedJobMeta.public_url_4x5) {
          const claim = await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
          ).bind(s.slot_id, ...actionValues(s)).run();
          if (!(claim?.meta?.changes > 0)) continue;
          const igCap = ensureSlotHashtags("instagram", "post", s.body_text, linkedJobScript);
          const igRes = await publishInstagramMedia(env, s.brand_slug, {
            format: "post",
            mediaUrl: String(linkedJobMeta.public_url_4x5),
            caption: igCap,
          });
          if(igRes?.uncertain){await holdUnknown(env,s);continue;}
          if (igRes?.ok) {
            const igExtId = String(igRes?.media_id || igRes?.id || "");
            const igRec = JSON.stringify({ platform: "instagram", format: "post", media_id: igExtId, published_at: new Date().toISOString() });
            await env.DB.prepare(
              `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, external_id = ?, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ?`
            ).bind(igExtId, igRec, s.slot_id).run();
            if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id);
            const stRepost = await publishInstagramMedia(env, s.brand_slug, {
              format: "stories",
              mediaUrl: String(linkedJobMeta.public_url_4x5),
            }).catch(() => ({ ok: false }));
            const stNote = stRepost?.ok ? t(lang, "cal_story_repost_ok") : "";
            await sendText(
              env.TELEGRAM_BOT_TOKEN,
              String(env.TELEGRAM_CHAT_ID),
              t(lang, "cal_auto_pub_ok", { tag: formatSlotTag(s.platform, s.format, s.target_tier || ""), title: `${s.title || s.slot_id}${stNote}` })
            );
            continue;
          }
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(s.slot_id).run();
          autoFailReason = String(igRes?.error || "Instagram API error");
        } else if (s.format === "reels" && s.job_id) {
          const claim = await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
          ).bind(s.slot_id, ...actionValues(s)).run();
          if (!(claim?.meta?.changes > 0)) continue;
          const dispatch = await dispatchCalendarPost(env, lang, s, {
            job_id: s.job_id,
            only: "instagram",
            slot_id: s.slot_id,
          });
          if (dispatch?.uncertain || await deferRejected(env,s,dispatch,"auto")) continue;
          if (dispatch?.ok) {
            const dispReceipt = JSON.stringify({ platform: "instagram", stage: "dispatched", dispatched_at: new Date().toISOString() });
            await env.DB.prepare(
              `UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
            ).bind(dispReceipt, s.slot_id).run();
            await sendText(
              env.TELEGRAM_BOT_TOKEN,
              String(env.TELEGRAM_CHAT_ID),
              t(lang, "cal_dispatched_msg", { plat: "📸 Instagram Reels", tag: formatSlotTag(s.platform, s.format, s.target_tier || ""), title: s.title || s.slot_id })
            );
            continue;
          }
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(s.slot_id).run();
          autoFailReason = String(dispatch?.error || t(lang, "cal_fail_ig_wf"));
        } else if (s.format === "carousel") {
          autoFailReason = t(lang, "cal_fail_ig_car_url");
        } else if (s.format === "post") {
          autoFailReason = t(lang, "cal_fail_ig_post_url");
        } else if (s.format === "reels") {
          autoFailReason = t(lang, "cal_fail_no_vid");
        }
      }
    }

    // 100% AUTO: Threads (T0 text, T1/T1.1 4:5 IMAGE, T2/T2.1 4:5 CAROUSEL)
    if (s.platform === "threads" && thAuto && s.body_text) {
      const schedMs = Date.parse(s.scheduled_utc);
      if (!Number.isNaN(schedMs) && schedMs > nowMs + 60_000) {
        continue;
      }
      const claim = await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
      ).bind(s.slot_id, ...actionValues(s)).run();
      if (!(claim?.meta?.changes > 0)) continue;
      const thPayload = { text: s.body_text };
      if (Array.isArray(linkedJobMeta.public_urls_4x5) && linkedJobMeta.public_urls_4x5.length >= 2) {
        thPayload.imageUrls = linkedJobMeta.public_urls_4x5;
      } else if ((s.format === "image" || isStaticTier(linkedJobMeta.tier || s.target_tier)) && linkedJobMeta.public_url_4x5) {
        thPayload.imageUrl = String(linkedJobMeta.public_url_4x5);
      }
      const thRes = await publishThreadsPost(env, s.brand_slug, thPayload);
      if(thRes?.uncertain){await holdUnknown(env,s);continue;}
      if (thRes?.ok) {
        const thExtId = String(thRes?.post_id || "");
        const thRec = threadsReceipt(s, thRes, thExtId);
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'published', reminder_sent = 1, external_id = ?, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ?`
        ).bind(thExtId, thRec, s.slot_id).run();
        if (s.job_id) await maybeArchiveJobIfComplete(env, s.job_id);
        await sendText(
          env.TELEGRAM_BOT_TOKEN,
          String(env.TELEGRAM_CHAT_ID),
          [t(lang, "cal_auto_pub_ok", { tag: formatSlotTag(s.platform, s.format, s.target_tier || linkedJobMeta.tier || ""), title: s.title || s.slot_id }),
            threadsSourceNote(s, lang)].filter(Boolean).join("\n")
        );
        continue;
      }
      await env.DB.prepare(
        `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
      ).bind(s.slot_id).run();
      autoFailReason = String(thRes?.error || t(lang, "cal_fail_th_api"));
    }

    // An owner-confirmed draft follows its job even if the slot moves.
    if (s.platform === "tiktok" && ["photo","carousel"].includes(s.format) && s.job_id &&
        linkedJobMeta.tiktok_photo_inbox_confirmed) {
      const claim = await env.DB.prepare(
        `UPDATE calendar_slots SET reminder_sent=1, updated_at=datetime('now')
         WHERE slot_id=? AND job_id=? AND brand_slug=? AND scheduled_utc=? AND status='ready' AND reminder_sent=0`
      ).bind(s.slot_id,s.job_id,s.brand_slug,s.scheduled_utc).run();
      if (claim.meta?.changes !== 1) continue;
      const sent = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: String(env.TELEGRAM_CHAT_ID),
        text: t(lang, "cal_existing_tt_draft", { time:getKyivParts(new Date(s.scheduled_utc)).hhmm }) +
          (s.title ? "\n" + s.title : ""),
        reply_markup: { inline_keyboard: [[
          { text:t(lang,"cal_btn_done"), callback_data:`cal_done:${await slotButtonId(s)}` },
          { text:t(lang,"cal_toast_cal"), callback_data:"cal_view:today" }
        ]] }
      }).catch(()=>null);
      if (!sent?.ok) await env.DB.prepare(
        `UPDATE calendar_slots SET reminder_sent=0 WHERE slot_id=? AND job_id=? AND scheduled_utc=? AND status='ready'`
      ).bind(s.slot_id,s.job_id,s.scheduled_utc).run();
      continue;
    }

    // Reserve before dispatch so even a fast Stage 2 or a replay has one claimant.
    if (s.platform === "tiktok" && ["photo","carousel"].includes(s.format) && ttAuto && s.job_id && !s.external_id &&
        photoEligible(env, linkedJobMeta, s.format) && env.GH_DISPATCH_TOKEN) {
      const receipt = JSON.stringify({platform:"tiktok", mode:"photo_inbox", stage:"dispatched",
        dispatched_at:new Date().toISOString()});
      const reserved = await env.DB.prepare(
        `UPDATE calendar_slots SET status='dispatched', reminder_sent=1, publish_receipt_json=?, updated_at=datetime('now')
         WHERE slot_id=? AND job_id=? AND brand_slug=? AND scheduled_utc=? AND status='ready' AND reminder_sent=0`
      ).bind(receipt,s.slot_id,s.job_id,s.brand_slug,s.scheduled_utc).run();
      if (reserved.meta?.changes !== 1) continue;
      const result = await dispatchWorkflow(env,PUBLISH_WORKFLOW,{
        job_id:s.job_id, only:"tiktok", slot_id:s.slot_id
      }).catch(()=>null);
      // A lost acknowledgement might already have started a run. Never invite a duplicate.
      if (!dispatchRejected(result)) continue;
      if(await deferRejected(env,s,result,ttMode,receipt)) continue;
      autoFailReason=t(lang,"cal_retry_exhausted");
      const reset = await env.DB.prepare(
        `UPDATE calendar_slots SET status='ready', reminder_sent=0, publish_receipt_json='{}'
         WHERE slot_id=? AND status='dispatched' AND publish_receipt_json=?`
      ).bind(s.slot_id,receipt).run();
      if (reset.meta?.changes !== 1) continue;
    }

    // 100% AUTO: TikTok Drafts (Inbox) for video slots when tiktok_publish_mode is inbox / inbox_draft
    if (s.platform === "tiktok" && s.format === "video" && ttAuto && s.job_id) {
      const ttSlotTier = String(linkedJobMeta.tier || s.target_tier || "").toLowerCase();
      if (!isCarouselTier(ttSlotTier) && !linkedJobMeta.is_static_card) {
        const schedMs = Date.parse(s.scheduled_utc);
        if (!Number.isNaN(schedMs) && schedMs > nowMs + 60_000) {
          continue;
        }
        const claim = await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
        ).bind(s.slot_id, ...actionValues(s)).run();
        if (!(claim?.meta?.changes > 0)) continue;
        const dispatch = await dispatchCalendarPost(env, lang, s, {
          job_id: s.job_id,
          only: "tiktok",
          slot_id: s.slot_id,
        });
        if (dispatch?.uncertain || await deferRejected(env,s,dispatch,ttMode)) continue;
        if (dispatch?.ok) {
          const dispReceipt = JSON.stringify({ platform: "tiktok", mode: ttMode, stage: "dispatched", dispatched_at: new Date().toISOString() });
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(dispReceipt, s.slot_id).run();
          await sendText(
            env.TELEGRAM_BOT_TOKEN,
            String(env.TELEGRAM_CHAT_ID),
            t(lang, "cal_dispatched_msg", { plat: "🎵 TikTok Inbox", tag: formatSlotTag(s.platform, s.format, s.target_tier || linkedJobMeta.tier || ""), title: s.title || s.slot_id })
          );
          continue;
        }
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(s.slot_id).run();
        autoFailReason = String(dispatch?.error || t(lang, "cal_fail_tt_wf"));
      }
    }

    // 100% AUTO: YouTube Shorts / Long video slots when youtube_privacy is public / unlisted / private
    if (s.platform === "youtube" && (s.format === "shorts" || s.format === "long") && ytAuto && s.job_id) {
      const ytSlotTier = String(linkedJobMeta.tier || s.target_tier || "").toLowerCase();
      if (!isStaticTier(ytSlotTier) && !isCarouselTier(ytSlotTier) && !linkedJobMeta.is_static_card) {
        const schedMs = Date.parse(s.scheduled_utc);
        if (!Number.isNaN(schedMs) && schedMs > nowMs + 60_000) {
          continue;
        }
        const claim = await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'publishing', updated_at = datetime('now') WHERE slot_id = ? AND status = 'ready' AND ${sameSlot}`
        ).bind(s.slot_id, ...actionValues(s)).run();
        if (!(claim?.meta?.changes > 0)) continue;
        const dispatch = await dispatchCalendarPost(env, lang, s, {
          job_id: s.job_id,
          only: "youtube",
          slot_id: s.slot_id,
        });
        if (dispatch?.uncertain || await deferRejected(env,s,dispatch,ytPriv)) continue;
        if (dispatch?.ok) {
          const dispReceipt = JSON.stringify({ platform: "youtube", privacy: ytPriv, stage: "dispatched", dispatched_at: new Date().toISOString() });
          await env.DB.prepare(
            `UPDATE calendar_slots SET status = 'dispatched', reminder_sent = 1, publish_receipt_json = ?, updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
          ).bind(dispReceipt, s.slot_id).run();
          await sendText(
            env.TELEGRAM_BOT_TOKEN,
            String(env.TELEGRAM_CHAT_ID),
            t(lang, "cal_dispatched_msg", { plat: "📺 YouTube", tag: formatSlotTag(s.platform, s.format, s.target_tier || linkedJobMeta.tier || ""), title: s.title || s.slot_id })
          );
          continue;
        }
        await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'ready', updated_at = datetime('now') WHERE slot_id = ? AND status = 'publishing'`
        ).bind(s.slot_id).run();
        autoFailReason = String(dispatch?.error || t(lang, "cal_fail_yt_wf"));
      }
    }

    if (autoFailReason) {
      await recordInterruption(env, {
        brandSlug: s.brand_slug || "default",
        jobId: s.job_id || null,
        ruleNumber: 6,
        reason: `auto_publish(${s.platform}/${s.format}): ${autoFailReason}`,
      });
    }

    await sendManualReminder(env, lang, s, linkedJobMeta, linkedJobScript, autoFailReason);
    } catch {
      // Do not let a broken channel prevent other slots from being processed.
      console.warn("[calendar] slot processing interrupted",s.slot_id);
      await holdUnknown(env,s).catch(()=>console.warn("[calendar] awaiting late receipt check"));
    }
  }
}
