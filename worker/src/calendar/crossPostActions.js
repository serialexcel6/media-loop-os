import { caption as nativeCopy } from "../captions.js";
import { escapeHtml, sendText, tgApi } from "../telegram.js";
import { t } from "../i18n.js";
import { prettyTier, isStaticTier, isCarouselTier, hasExternalReceiptForPlat, resolveAssetForSlot, DEFAULT_TEMPLATE, formatSlotTag, makeSlotId, getKyivParts, kyivYmdTimeToUtcIso, addDaysYmd, formatKyivLabel, clampYtTitle, canDispatchSlot } from "./base.js";
import { getCalendarTemplate, syncCalendarWindow } from "./planning.js";
import { generateSlotContent } from "./editorial.js";
import { REPACK_SNAPSHOT, dailyMedia } from "./repack.js";
import { slotButtonId } from "./buttons.js";

export async function crossPostActions({ env, ctx, chatId, cb, action, arg, lang, token, brandSlug }) {
  if (action === "cal_spread") {
    const jobId = arg;
    const j = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ? AND brand_slug = ? AND status IN ('vaulted','scheduled','published')`).bind(jobId, brandSlug).first();
    if (!j || j.broken_link) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_content_missing") });
      return true;
    }
    const createdLines = [];
    let title, isCard, isCar, tierBadge;
    try {
      await syncCalendarWindow(env, brandSlug, { force: true });
      const meta = JSON.parse(j.video_meta_json || "{}");
      const sc = JSON.parse(j.script_json || "{}") || {};
      if (meta.broken_link || meta.media_missing || String(meta.tier).toLowerCase() === "l1") {
        await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_content_missing"), show_alert: true });
        return true;
      }
      const tier = String(meta.tier || "t3").toLowerCase();
      tierBadge = prettyTier(tier);
      isCar = isCarouselTier(tier);
      isCard = isStaticTier(tier);
      const toastMsg =
        isCar ? t(lang, "cal_toast_spread_car", { tier: tierBadge }) :
        isCard ? t(lang, "cal_toast_spread_card", { tier: tierBadge }) :
        t(lang, "cal_toast_spread_vid", { tier: tierBadge });
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: toastMsg });

      title = String(sc.title || j.topic || jobId).trim();
      const ytTitleRaw = String(sc.youtube_title || title).trim();
      const ytTitle = clampYtTitle(ytTitleRaw, 100, true);
      const ytDesc = nativeCopy("youtube","description",sc.youtube_description || nativeCopy("plain","text",sc.tiktok_seo_caption),sc);
      const ttCap = nativeCopy("tiktok","video",sc.tiktok_seo_caption || sc.caption || title,sc);
      const igBase = sc.instagram_caption || [sc.hook || title, nativeCopy("plain", "text", sc.tiktok_seo_caption || sc.youtube_description)].filter(Boolean).join("\n\n");
      const igCap = nativeCopy("instagram","post",igBase,sc);
      const tgCap = nativeCopy("telegram","post",sc.telegram_caption || sc.caption || title);
      const firstComment = String(sc.first_comment || sc.t1_closing || "").trim();

      const tpl = await getCalendarTemplate(env, brandSlug);
      const tplTime = (plat, fmt, defTime) => {
        const hit = tpl.find((x) => x.platform === plat && x.format === fmt && x.enabled) || tpl.find((x) => x.platform === plat && x.format === fmt);
        return hit?.time || defTime;
      };

      let plan = [];
      if (isCard) {
        plan = [
          { platform: "telegram", format: "photo", fallbackTime: "19:15", body: tgCap, extra: "", sameDayAuto: true },
          { platform: "tiktok", format: "photo", fallbackTime: tplTime("tiktok", "photo", "19:25"), body: ttCap, extra: firstComment },
          { platform: "instagram", format: "reels", fallbackTime: tplTime("instagram", "reels", "19:30"), body: igCap, extra: firstComment },
          { platform: "youtube", format: "shorts", fallbackTime: tplTime("youtube", "shorts", "19:35"), body: ytTitle, extra: ytDesc },
        ];
      } else if (isCar) {
        plan = [
          { platform: "telegram", format: "carousel", fallbackTime: "19:15", body: tgCap, extra: "", sameDayAuto: true },
          { platform: "tiktok", format: "carousel", fallbackTime: tplTime("tiktok", "carousel", "19:25"), body: ttCap, extra: firstComment },
          { platform: "instagram", format: "carousel", fallbackTime: tplTime("instagram", "carousel", "19:30"), body: igCap, extra: firstComment },
        ];
      } else {
        plan = [
          { platform: "tiktok", format: "video", fallbackTime: tplTime("tiktok", "video", "19:25"), body: ttCap, extra: firstComment },
          { platform: "instagram", format: "reels", fallbackTime: tplTime("instagram", "reels", "19:30"), body: igCap, extra: firstComment },
          { platform: "youtube", format: "shorts", fallbackTime: tplTime("youtube", "shorts", "19:35"), body: ytTitle, extra: ytDesc },
          { platform: "telegram", format: "video", fallbackTime: "19:30", body: tgCap, extra: "", sameDayAuto: true },
        ];
      }

      const now = new Date();
      const nowIsoStr = now.toISOString();
      const todayYmd = getKyivParts(now).ymd;
      const { snapshot } = await env.DB.prepare(REPACK_SNAPSHOT).bind(brandSlug).first();
      const state = JSON.parse(snapshot);
      if (JSON.stringify(tpl) !== JSON.stringify(state.template ? JSON.parse(state.template) : DEFAULT_TEMPLATE))
        throw new Error("Template changed");
      const startUtc = kyivYmdTimeToUtcIso(todayYmd, "00:00");
      const slots = state.slots.filter(s => s.at >= startUtc || s.job === jobId);
      const occupied = new Set(), mediaDays = new Set(), manualDays = new Set();
      const existing = new Map();
      const dates = new Map();
      function dateOf(at) {
        if (!dates.has(at)) dates.set(at, getKyivParts(new Date(at)).ymd);
        return dates.get(at);
      }
      for (const s of slots) {
        if (s.status === "empty" && s.clean) continue;
        occupied.add(s.platform + "|" + s.at);
        if (s.status === "skipped") continue;
        if (dailyMedia(s.platform,s.format)) mediaDays.add(s.platform + "|" + dateOf(s.at));
        if (s.job === jobId) {
          existing.set(s.platform,s);
          if (!["telegram","threads"].includes(s.platform)) manualDays.add(dateOf(s.at));
        }
      }
      const writes = [], retire = [];
      let minYmd = todayYmd, earliest = "";
      for (const step of plan) {
        const {platform, format} = step;
        const tag = formatSlotTag(platform,format);
        const prior = existing.get(platform);
        let at = prior?.at;
        if (prior) {
          createdLines.push(t(lang,"cal_spread_exists",{tag,dt:formatKyivLabel(at)}));
        } else {
          if (hasExternalReceiptForPlat(meta, platform) || (platform === "youtube" && j.status === "published")) {
            createdLines.push(tag + " · " + t(lang,platform==="tiktok" ? "cal_st_processing" : hasExternalReceiptForPlat(meta,platform) ? "cal_st_published" : "cal_st_match"));
            continue;
          }
          const url = resolveAssetForSlot(meta,platform,format).url.trim();
          if (!url) {
            await sendText(token,chatId,tag+" · "+t(lang,"cal_missing"));
            return true;
          }
          const start = step.sameDayAuto ? todayYmd : minYmd;
          const matches = tpl.filter(x => x.platform === platform && x.format === format);
          const free = day => !mediaDays.has(platform + "|" + day) && (step.sameDayAuto || !manualDays.has(day));
          const empties = slots.filter(s => s.status === "empty" && s.clean && s.platform === platform);
          const options = empties.filter(s => s.format === format && s.at > nowIsoStr && dateOf(s.at) >= start
            && free(dateOf(s.at)) && !occupied.has(platform + "|" + s.at)
            && (!matches.length || matches.some(x => x.enabled && x.dow === getKyivParts(new Date(s.at)).dow
              && kyivYmdTimeToUtcIso(dateOf(s.at),x.time) === s.at)));
          const empty = options.find(s => s.tier === tier) || options[0];
          at = empty?.at;
          const dow = getKyivParts(new Date(kyivYmdTimeToUtcIso(start,"12:00"))).dow;
          for (let d = 0; !at && d < 366; d++) {
            const day = addDaysYmd(start,d);
            if (!free(day)) continue;
            const times = matches.length ? matches.filter(x => x.enabled && x.dow === (dow-1+d)%7+1).map(x=>x.time).sort() : [step.fallbackTime];
            for (const time of times) {
              const candidate = kyivYmdTimeToUtcIso(day,time);
              if (candidate > nowIsoStr && !occupied.has(platform + "|" + candidate)
                && !empties.some(s => s.at === candidate && s.source !== "template")) {
                at = candidate;
                break;
              }
            }
          }
          if (!at) throw new Error("No free occurrence");
          for (const s of empties) {
            if (s.id !== empty?.id && s.source === "template" && dateOf(s.at) === dateOf(at)
                && (s.at === at || dailyMedia(platform,s.format))) retire.push(s.id);
          }
          writes.push({...step, id: empty?.id || makeSlotId(), fill: !!empty, at, url});
          createdLines.push("• 🟢 " + formatKyivLabel(at) + " · " + tag);
        }
        if (!step.sameDayAuto) {
          manualDays.add(dateOf(at));
          const next = addDaysYmd(dateOf(at),1);
          if (next > minYmd) minYmd = next;
        }
        if (at > nowIsoStr && (!earliest || at < earliest)) earliest = at;
      }
      if (writes.length) {
        meta.scheduled_utc = earliest;
        meta.manual_reminder_sent = true;
        // The first statement compares both inputs. Each subsequent write depends
        // on its predecessor inside the same D1 transaction. Any SQL error rolls back all.
        const statements = [env.DB.prepare(`
          UPDATE jobs SET status='scheduled',video_meta_json=?2,updated_at=datetime('now')
          WHERE brand_slug=?1 AND job_id=?3 AND status=?4 AND script_json IS ?5
            AND video_meta_json IS ?6 AND topic IS ?7 AND (${REPACK_SNAPSHOT})=?8
        `).bind(brandSlug,JSON.stringify(meta),jobId,j.status,j.script_json,j.video_meta_json,j.topic,snapshot)];
        for (const w of writes) {
          statements.push(w.fill ? env.DB.prepare(`
            UPDATE calendar_slots SET status='ready',job_id=?,title=?,body_text=?,extra_text=?,drive_url=?,
              target_tier=?,updated_at=datetime('now')
            WHERE slot_id=? AND brand_slug=? AND status='empty' AND changes()=1
          `).bind(jobId,title,w.body,w.extra,w.url,tier,w.id,brandSlug) : env.DB.prepare(`
            INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,title,body_text,extra_text,drive_url,source,target_tier)
            SELECT ?,?,?,?,?,'ready',?,?,?,?,?,'spread',? WHERE changes()=1
          `).bind(w.id,brandSlug,w.at,w.platform,w.format,jobId,title,w.body,w.extra,w.url,tier));
        }
        if (retire.length) statements.push(env.DB.prepare(`
          UPDATE calendar_slots SET status='skipped',updated_at=datetime('now')
          WHERE changes()=1 AND brand_slug=? AND status='empty' AND source='template'
            AND slot_id IN (SELECT value FROM json_each(?))
        `).bind(brandSlug,JSON.stringify(retire)));
        const results = await env.DB.batch(statements);
        if (!results[0]?.meta?.changes) throw new Error("Calendar changed");
      }
    } catch (error) {
      console.warn("[calendar] spread failed",error.message);
      await sendText(token,chatId,t(lang,"cal_repack_review"));
      return true;
    }
    const headNoun = isCar ? t(lang, "cal_spread_head_car") : isCard ? t(lang, "cal_spread_head_card") : t(lang, "cal_spread_head_vid");
    const headIcon = isCar ? "🎠" : isCard ? "🖼" : "🎬";
    const footerRow =
      (isCard || isCar)
        ? [{ text: t(lang, "cal_toast_cal"), callback_data: "cal_view:week" }]
        : [
            { text: t(lang, "cal_btn_t0_post"), callback_data: `cal_derive:${jobId}` },
            { text: t(lang, "cal_toast_cal"), callback_data: "cal_view:week" },
          ];
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: t(lang, "cal_spread_done", { head: headNoun, icon: headIcon, tier: tierBadge, title: escapeHtml(title), lines: createdLines.join("\n") }),
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [footerRow] },
    });
    return true;
  }

  if (action === "cal_derive") {
    const jobId = arg;
    const j = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ? AND brand_slug=?`).bind(jobId,brandSlug).first();
    if (!j) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_content_missing") });
      return true;
    }
    await syncCalendarWindow(env, brandSlug);
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_writing_t0") });
    const now = new Date();
    const nowIsoStr = now.toISOString();
    const todayYmd = getKyivParts(now).ymd;
    const thFallback = kyivYmdTimeToUtcIso(getKyivParts(now).hhmm >= "20:15" ? addDaysYmd(todayYmd, 1) : todayYmd, "20:30");
    const tgFallback = kyivYmdTimeToUtcIso(addDaysYmd(todayYmd, 1), "19:00");

    const existingText = (plat,fmt) => env.DB.prepare(
      `SELECT * FROM calendar_slots WHERE brand_slug=? AND job_id=? AND platform=? AND format=?
       AND status NOT IN ('skipped','empty') ORDER BY scheduled_utc DESC LIMIT 1`
    ).bind(brandSlug,jobId,plat,fmt).first();
    async function prepareText(platform,format) {
      const saved = await existingText(platform,format);
      if (saved) return {ok:true, saved, body_text:saved.body_text || saved.title};
      return generateSlotContent(env,brandSlug,{platform,format},j).catch(() => ({ok:false}));
    }
    async function placeDerived(plat, fmt, fallbackUtc, gen) {
      const existing = await existingText(plat,fmt);
      if (existing) return { skipped:true, row:existing, schedUtc:existing.scheduled_utc };
      if (gen.saved) throw Error(t(lang,"cal_changed_pick"));
      const unique = `NOT EXISTS (SELECT 1 FROM calendar_slots WHERE brand_slug=? AND job_id=?
        AND platform=? AND format=? AND status NOT IN ('skipped','empty'))`;
      const emptySlot = await env.DB.prepare(
        `SELECT slot_id, scheduled_utc FROM calendar_slots
         WHERE brand_slug = ? AND platform = ? AND format = ? AND status = 'empty' AND scheduled_utc >= ?
         ORDER BY scheduled_utc ASC LIMIT 1`
      ).bind(brandSlug, plat, fmt, nowIsoStr).first();
      if (emptySlot) {
        const row = await env.DB.prepare(
          `UPDATE calendar_slots SET status = 'ready', job_id = ?, title = ?, body_text = ?, extra_text = ?, reminder_sent = 0, updated_at = datetime('now')
           WHERE slot_id = ? AND status = 'empty' AND scheduled_utc=? AND brand_slug=? AND ${unique} RETURNING *`
        ).bind(jobId, gen.title || j.topic, gen.body_text, gen.extra_text || "", emptySlot.slot_id,emptySlot.scheduled_utc,brandSlug,brandSlug,jobId,plat,fmt).first();
        if (!row) throw Error(t(lang,"cal_changed_pick"));
        return { skipped: false, row, slotId: emptySlot.slot_id, schedUtc: emptySlot.scheduled_utc };
      }
      const sid = makeSlotId();
      const row = await env.DB.prepare(
        `INSERT INTO calendar_slots (slot_id, brand_slug, scheduled_utc, platform, format, status, job_id, title, body_text, extra_text, source)
         SELECT ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, 'spread' WHERE ${unique} RETURNING *`
      ).bind(sid, brandSlug, fallbackUtc, plat, fmt, jobId, gen.title || j.topic, gen.body_text, gen.extra_text || "",brandSlug,jobId,plat,fmt).first();
      if (!row) throw Error(t(lang,"cal_changed_pick"));
      return { skipped: false, row, slotId: sid, schedUtc: fallbackUtc };
    }

    const xFallback = kyivYmdTimeToUtcIso(getKyivParts(now).hhmm >= "20:45" ? addDaysYmd(todayYmd, 1) : todayYmd, "21:00");
    const out = [t(lang, "cal_t0_hdr")];
    const pubRow = [];
    const work = async () => {
      try {
        const [thGen, tgGen, xGen] = await Promise.all([
          prepareText("threads","text"), prepareText("telegram","post"), prepareText("x","text"),
        ]);
        if (thGen.ok && thGen.body_text) {
          const resTh = await placeDerived("threads", "text", thFallback, thGen);
          const tagTh = resTh.skipped ? t(lang, "cal_already_sched", { dt: formatKyivLabel(resTh.schedUtc) }) : formatKyivLabel(resTh.schedUtc);
          out.push("", `🧵 <b>Threads (${tagTh}):</b>`, `<code>${escapeHtml(nativeCopy("threads","text",resTh.row.body_text || resTh.row.title).slice(0, 500))}</code>`);
          if (canDispatchSlot(resTh.row)) pubRow.push({ text: t(lang, "cal_btn_to_th"), callback_data: `cal_pub_now:${await slotButtonId(resTh.row)}` });
        }
        if (tgGen.ok && tgGen.body_text) {
          const resTg = await placeDerived("telegram", "post", tgFallback, tgGen);
          const tagTg = resTg.skipped ? t(lang, "cal_already_sched", { dt: formatKyivLabel(resTg.schedUtc) }) : formatKyivLabel(resTg.schedUtc);
          out.push("", `💬 <b>Telegram (${tagTg}):</b>`, `<code>${escapeHtml(nativeCopy("telegram","text",resTg.row.body_text || resTg.row.title).slice(0, 900))}</code>`);
          if (canDispatchSlot(resTg.row)) pubRow.push({ text: t(lang, "cal_btn_to_tg"), callback_data: `cal_pub_now:${await slotButtonId(resTg.row)}` });
        }
        if (xGen.ok && xGen.body_text) {
          const resX = await placeDerived("x", "text", xFallback, xGen);
          const tagX = resX.skipped ? t(lang, "cal_already_sched", { dt: formatKyivLabel(resX.schedUtc) }) : formatKyivLabel(resX.schedUtc);
          out.push("", t(lang, "cal_x_manual_hdr", { tag: tagX }), `<code>${escapeHtml(nativeCopy("x","text",resX.row.body_text || resX.row.title).slice(0, 300))}</code>`);
        }
        const kb = [];
        if (pubRow.length) kb.push(pubRow);
        kb.push([{ text: t(lang, "cal_toast_cal"), callback_data: "cal_view:week" }]);
        await tgApi(token, "sendMessage", {
          chat_id: chatId,
          text: out.join("\n"),
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: kb },
        });
      } catch (err) {
        await sendText(token, chatId, t(lang, "cal_err_t0", { err: String(err).slice(0, 160) }));
      }
    };
    if (ctx?.waitUntil) ctx.waitUntil(work());
    else await work();
    return true;
  }

  return false;
}
