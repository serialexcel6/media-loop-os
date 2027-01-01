import { caption as nativeCopy } from "../captions.js";
import { escapeHtml, sendText, tgApi } from "../telegram.js";
import { t } from "../i18n.js";
import { PLATFORMS, prettyTier, ensureSlotHashtags, resolveAssetForSlot, needsManualVisual, formatSlotTag, trimShort, formatKyivLabel, clampYtTitle, slotReceipt } from "./base.js";
import { vaultChoices } from "./planning.js";
import { generateSlotContent } from "./editorial.js";
import { actionValues, sameSlot, slotButtonId } from "./buttons.js";
import { sendSlotCard, showPlan } from "./cards.js";

export async function assetActions({ env, ctx, chatId, cb, action, arg, lang, token, msgId, brandSlug, checkedSlot, fromPlan, selection }) {
  if (action === "cal_pick_vid") {
    const s = await env.DB.prepare(`SELECT * FROM calendar_slots WHERE slot_id = ? AND brand_slug=? AND status='empty'`).bind(arg,brandSlug).first();
    if (!s) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_slot_missing") });
      return true;
    }
    const {candidates,slotIsVideo,slotIsStatic,slotIsCarousel}=await vaultChoices(env,brandSlug,s);
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    if (!candidates.length) {
      const noun = slotIsCarousel ? t(lang, "cal_noun_car") : (slotIsStatic || s.format === "stories") ? t(lang, "cal_noun_card") : t(lang, "cal_noun_vid");
      const fbRows = slotIsVideo
        ? [[{ text: t(lang, "cal_btn_3vid"), callback_data: "discover_signals:3|t4" }]]
        : slotIsCarousel
          ? [
              [{ text: t(lang, "cal_btn_t2topic"), callback_data: "discover_signals:3|t2" }],
              [{ text: t(lang, "cal_btn_gentxt"), callback_data: `cal_gen:${await slotButtonId(s)}` }],
            ]
          : [
              [{ text: t(lang, "cal_btn_t1topic"), callback_data: "discover_signals:3|t1" }],
              [{ text: t(lang, "cal_btn_gentxt"), callback_data: `cal_gen:${await slotButtonId(s)}` }],
            ];
      await tgApi(token, "sendMessage", {
        chat_id: chatId,
        text: t(lang, "cal_vault_none", { noun, plat: escapeHtml(PLATFORMS[s.platform]?.name || s.platform) }),
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: fbRows },
      });
      return true;
    }

    const kb = candidates.map((j) => {
      let sc = {};
      let m = {};
      try { sc = JSON.parse(j.script_json || "{}") || {}; } catch {}
      try { m = JSON.parse(j.video_meta_json || "{}"); } catch {}
      const tierTag = prettyTier(m.tier || "t3");
      const prefix = j.status === "published" ? "♻️" : "📦";
      const title = trimShort(sc.title || j.topic || j.job_id, 29);
      return [{ text: `${prefix} [${tierTag}] ${title}`, callback_data: `cal_attach:${s.slot_id}|${j.job_id}` }];
    });
    kb.push([
      slotIsVideo
        ? { text: t(lang, "cal_btn_create_vid"), callback_data: "discover_signals:3" }
        : { text: t(lang, "cal_btn_gen_scratch"), callback_data: `cal_gen:${await slotButtonId(s)}` },
    ]);
    const pickNoun = slotIsCarousel ? t(lang, "cal_pick_car") : slotIsStatic ? t(lang, "cal_pick_card") : t(lang, "cal_pick_vid");
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: t(lang, "cal_radar_hdr", { tag: formatSlotTag(s.platform, s.format), noun: pickNoun }),
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: kb },
    });
    return true;
  }

  if (action === "cal_attach") {
    const [slotId, jobId] = String(arg || "").split("|");
    const s = await env.DB.prepare(`SELECT * FROM calendar_slots WHERE slot_id = ? AND brand_slug = ? AND status = 'empty'`).bind(slotId, brandSlug).first();
    const j = s && jobId && (await vaultChoices(env,brandSlug,s,jobId)).candidates[0];
    if (fromPlan && (!s || !j || selection.s.scheduled_utc!==s.scheduled_utc || selection.s.platform!==s.platform ||
        selection.s.format!==s.format || selection.s.target_tier!==s.target_tier || selection.j.video_meta_json!==j.video_meta_json ||
        selection.j.script_json!==j.script_json || selection.j.topic!==j.topic || selection.j.status!==j.status)){
      await sendText(token,chatId,t(lang,"cal_changed_pick"));
      return true;
    }
    if (!s || !j) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_changed_pick") });
      return true;
    }
    if(!fromPlan) await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_adapting") });
    const work = async () => {
      try {
        let meta = {};
        let sc = {};
        try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
        try { sc = JSON.parse(j.script_json || "{}") || {}; } catch {}
        const driveUrl = resolveAssetForSlot(meta, s.platform, s.format).url.trim();
        const jobTier = String(meta.tier || s.target_tier || "").trim().toLowerCase();
        const gen = await generateSlotContent(env, brandSlug, s, j);
        if (s.platform === "threads" && s.format === "text" && !gen.ok) {
          await sendText(token, chatId, t(lang, "cal_err_gen_post", { err: gen.error }));
          return;
        }
        const title = String(sc.title || j.topic || gen.title || jobId).trim();
        const rawBodyText = s.platform === "youtube" && s.format === "shorts"
          ? clampYtTitle(String(sc.youtube_title || title).trim(), 100, true)
          : (gen.ok && gen.body_text ? gen.body_text : String((s.platform==="instagram" && sc.instagram_caption) || (s.platform==="telegram" && sc.telegram_caption) || (s.platform === "tiktok" ? sc.tiktok_seo_caption : nativeCopy("plain", "text", sc.tiktok_seo_caption)) || title));
        const bodyText = ensureSlotHashtags(s.platform, s.format, rawBodyText, sc);
        const extraText = s.platform==="youtube" && ["shorts","long"].includes(s.format)
          ? nativeCopy("youtube","description",gen.extra_text || sc.youtube_description,sc)
          : nativeCopy("reply","text",gen.extra_text || sc.first_comment);
        const updated = await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'ready', job_id = ?, title = ?, body_text = ?, extra_text = ?, drive_url = ?, target_tier = COALESCE(NULLIF(?, ''), target_tier), reminder_sent = 0, updated_at = datetime('now')
           WHERE slot_id = ? AND status = 'empty' AND brand_slug=? AND platform=? AND format=? AND scheduled_utc=? AND target_tier IS ?
             AND (?=0 OR (scheduled_utc>? AND job_id='' AND title='' AND body_text='' AND extra_text='' AND drive_url=''))
             AND EXISTS (SELECT 1 FROM jobs WHERE job_id=? AND brand_slug=? AND status=? AND video_meta_json IS ? AND script_json IS ? AND topic IS ?)
             AND NOT EXISTS (SELECT 1 FROM calendar_slots other WHERE other.brand_slug=? AND other.platform=? AND (?=1 OR other.format=?)
               AND other.job_id=? AND other.status!='skipped')`
        ).bind(jobId, title, bodyText, extraText, driveUrl, jobTier, slotId,brandSlug,s.platform,s.format,s.scheduled_utc,s.target_tier,
          Number(fromPlan),new Date().toISOString(),jobId,brandSlug,j.status,j.video_meta_json,j.script_json,j.topic,brandSlug,s.platform,Number(fromPlan),s.format,jobId).run();
        if (!updated.meta?.changes) {
          await sendText(token, chatId, t(lang, "cal_changed_pick"));
          return;
        }
        if(fromPlan) {
          await sendText(token,chatId,"✅ "+formatKyivLabel(s.scheduled_utc)+" · "+formatSlotTag(s.platform,s.format,jobTier)+" · "+trimShort(title,70));
          await showPlan(env,brandSlug,lang,chatId,msgId,0);
        } else await sendSlotCard(env, chatId, slotId, msgId);
      } catch (err) {
        await sendText(token, chatId, t(lang, "cal_err_attach", { err: String(err).slice(0, 160) }));
      }
    };
    if (ctx?.waitUntil) ctx.waitUntil(work());
    else await work();
    return true;
  }

  if (action === "cal_gen") {
    const s = checkedSlot;
    if (!["empty","draft","ready"].includes(s.status)) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_slot_missing") });
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_gen") });
    const work = async () => {
      try {
        const gen = await generateSlotContent(env, brandSlug, s, null);
        if (!gen.ok) {
          await sendText(token, chatId, t(lang, "cal_err_gen_post", { err: gen.error }));
          return;
        }
        const nextStatus = needsManualVisual(s.platform, s.format) ? "draft" : "ready";
        const updated = await env.DB.prepare(
          `UPDATE calendar_slots SET status = ?, title = ?, body_text = ?, extra_text = ?, reminder_sent = 0,
               publish_receipt_json = COALESCE(?, publish_receipt_json), updated_at = datetime('now')
           WHERE slot_id = ? AND ${sameSlot}`
        ).bind(nextStatus, gen.title || t(lang, "cal_new_post"), gen.body_text, gen.extra_text,
          gen.threadsSource ? JSON.stringify({ ...slotReceipt(s), threads_source: gen.threadsSource }) : null,
          s.slot_id, ...actionValues(s)).run();
        if (!updated.meta?.changes) {
          await sendText(token, chatId, t(lang, "cal_slot_missing"));
          return;
        }
        await sendSlotCard(env, chatId, s.slot_id, msgId);
      } catch (err) {
        await sendText(token, chatId, t(lang, "cal_err_gen", { err: String(err).slice(0, 160) }));
      }
    };
    if (ctx?.waitUntil) ctx.waitUntil(work());
    else await work();
    return true;
  }

  return false;
}
