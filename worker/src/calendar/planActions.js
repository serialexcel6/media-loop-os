import { escapeHtml, sendText, tgApi } from "../telegram.js";
import { fmtNum, t } from "../i18n.js";
import { PLATFORMS, prettyTier, getKyivParts, kyivYmdTimeToUtcIso, addDaysYmd, GAP_SQL } from "./base.js";
import { computeOptimalPublishTimes, computeTierPerformance, applyTierRecommendations } from "./insights.js";
import { REPACK_SNAPSHOT, planRepack, repackUnpublishedCalendar } from "./repack.js";
import { slotAction, slotLocation, templateRevision } from "./buttons.js";
import { toggleCurrentTemplate, sendCalendarView, sendSlotCard } from "./cards.js";
import { workFilter } from "./production.js";
import { syncLines } from "../syncHealth.js";
import { readiness } from "./delivery.js";

export async function planActions({ env, chatId, cb, action, arg, lang, token, msgId, brandSlug }) {
  if (action === "cal_check") {
    await tgApi(token,"answerCallbackQuery",{callback_query_id:cb.id});
    const check = await readiness(env, brandSlug, lang, arg);
    // Exact, one-to-one matches only. Allow a full day for analytics ingestion.
    const coverage = await env.DB.prepare(`
      SELECT count(*) AS total,count(l.analytics_id) AS linked,
        count(*) FILTER (WHERE c.platform='tiktok' AND l.analytics_id IS NULL
          AND c.external_id GLOB '*[^0-9]*' AND CASE WHEN json_valid(c.publish_receipt_json)
            THEN json_extract(c.publish_receipt_json,'$.mode') IN ('inbox','processing','photo_inbox')
            ELSE 0 END) AS inbox
      FROM calendar_slots c
      LEFT JOIN analytics_slot_links l ON l.slot_id=c.slot_id
      WHERE c.brand_slug=? AND c.status='published' AND trim(c.external_id)!=''
        AND c.platform IN ('instagram','threads','tiktok','youtube','telegram')
        AND datetime(c.scheduled_utc) BETWEEN datetime('now','-8 days') AND datetime('now','-1 day')
    `).bind(brandSlug).first().catch(()=>null);
    if (!coverage) check.lines.push(t(lang, "cal_links_unavailable"));
    if (coverage?.total) {
      const comparable = coverage.total - coverage.inbox;
      check.lines.push("");
      if (comparable) check.lines.push(t(lang,"cal_links",{n:coverage.linked,total:comparable}));
      if (coverage.inbox) check.lines.push(t(lang,"cal_inbox_refs",{n:coverage.inbox}));
    }
    check.lines.push(...await syncLines(env, brandSlug, lang));
    const buttons = [];
    for (const item of check.visible) {
      const data = slotAction("cal_open", item.id, "check~" + check.page);
      if (new TextEncoder().encode(data).length <= 64) buttons.push([{ text: item.label, callback_data: data }]);
    }
    const navigation = [];
    if (check.page > 0) navigation.push({ text: "‹", callback_data: "cal_check:" + (check.page - 1) });
    navigation.push({ text: t(lang, "cal_refresh_status"), callback_data: "cal_check:" + check.page });
    if (check.page + 1 < check.pages) navigation.push({ text: "›", callback_data: "cal_check:" + (check.page + 1) });
    buttons.push(navigation);
    const work = await env.DB.prepare(`SELECT COUNT(*) AS total,
      COUNT(*) FILTER (WHERE status='queued' AND (
        datetime(updated_at) <= datetime('now','-60 minutes') OR
        CASE WHEN json_valid(video_meta_json) THEN
          json_extract(video_meta_json,'$._stage1.failed')=1 OR json_extract(video_meta_json,'$.dispatch_uncertain')=1
        ELSE COALESCE(video_meta_json,'')!='' END
      )) AS stalled FROM jobs WHERE ${workFilter}`).bind(brandSlug).first().catch(() => null);
    if (!work) check.lines.push(t(lang, "cal_work_unavailable"));
    if (work?.total) {
      check.lines.push("", t(lang, "cal_work_summary", work));
      buttons.push([{ text: t(lang, "work_title"), callback_data: "cal_work:0" }]);
    }
    buttons.push([{ text: t(lang, "an_quality"), callback_data: "analytics_tab:quality" }]);
    buttons.push([{text:t(lang,"cal_btn_fill_next"),callback_data:"cal_fill_next:0"},
      {text:t(lang,"cal_btn_autotime"),callback_data:"cal_autotime:preview"}]);
    buttons.push([{text:t(lang,"cal_btn_open_7d"),callback_data:"cal_view:week"},{text:t(lang,"cal_plan"),callback_data:"cal_plan:0"}]);
    await tgApi(token,msgId?"editMessageText":"sendMessage",{chat_id:chatId,...(msgId?{message_id:msgId}:{}),
      text:check.lines.join("\n"),reply_markup:{inline_keyboard:buttons}});
    return true;
  }

  if (action === "cal_view") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_cal") });
    await sendCalendarView(env, chatId, arg || "today", msgId);
    return true;
  }

  if (action === "cal_open") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    const { id, back } = slotLocation(arg);
    await sendSlotCard(env, chatId, id, msgId, back);
    return true;
  }

  if (action === "cal_tierstats") {
    const data = await computeTierPerformance(env, brandSlug);
    if (arg === "apply") {
      const applied = await applyTierRecommendations(env, brandSlug, data.recommendations);
      await tgApi(token, "answerCallbackQuery", {
        callback_query_id: cb.id,
        text: applied.length ? t(lang, "cal_tier_updated", { n: applied.length }) : t(lang, "cal_tier_none"),
      });
      if (applied.length) {
        const desc = applied.map((r) => `• ${PLATFORMS[r.platform]?.short || r.platform}: <b>${prettyTier(r.fromTier)} → ${prettyTier(r.toTier)}</b> (×${r.lift})`).join("\n");
        await tgApi(token, "sendMessage", {
          chat_id: chatId,
          text: t(lang, "cal_tier_applied", { desc }),
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [[{ text: t(lang, "cal_btn_open_7d"), callback_data: "cal_view:week" }]] },
        });
      }
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    const lines = [
      t(lang, "cal_tier_hdr"),
      t(lang, "cal_tier_matched", { m: data.matched, total: data.totalTracked }),
      "",
    ];
    if (!data.stats.length) {
      lines.push(t(lang, "cal_tier_empty"));
    } else {
      for (const plat of ["tiktok", "instagram", "youtube"]) {
        const pRows = data.stats.filter((x) => x.platform === plat);
        if (!pRows.length) continue;
        const pMeta = PLATFORMS[plat] || { icon: "📌", name: plat };
        lines.push(`<b>${pMeta.icon} ${pMeta.name}</b>`);
        for (const r of pRows) {
          const wNote = r.avgWatch ? ` · ${t(lang, "cal_fw_short", { n: r.avgWatch })}` : "";
          lines.push(t(lang, "cal_tier_row", { tier: prettyTier(r.tier), n: r.n, med: r.medianViews, w: wNote }));
        }
        lines.push("");
      }
    }
    const kb = [];
    if (data.recommendations.length) {
      lines.push(t(lang, "cal_tier_recs_hdr"));
      for (const rec of data.recommendations) {
        lines.push(t(lang, "cal_tier_rec_row", { plat: PLATFORMS[rec.platform]?.short || rec.platform, to: prettyTier(rec.toTier), lift: rec.lift, from: prettyTier(rec.fromTier), win: rec.winnerMedian, lose: rec.loserMedian }));
      }
      kb.push([{ text: t(lang, "cal_btn_tier_apply"), callback_data: "cal_tierstats:apply" }]);
    } else {
      lines.push(t(lang, "cal_tier_note"));
    }
    kb.push([{ text: t(lang, "cal_btn_back_grid"), callback_data: "cal_view:grid" }]);
    const payload = { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", reply_markup: { inline_keyboard: kb } };
    if (msgId) await tgApi(token, "editMessageText", { ...payload, message_id: msgId });
    else await tgApi(token, "sendMessage", payload);
    return true;
  }

  if (action === "cal_repack") {
    if (/^apply![a-f0-9]{16}$/.test(arg)) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_repacking") });
      let res;
      try {
        res = await repackUnpublishedCalendar(env, brandSlug, arg.slice(6));
      } catch {
        await sendText(token, chatId, t(lang, "cal_repack_review"));
        return true;
      }
      await tgApi(token, "sendMessage", {
        chat_id: chatId,
        text: t(lang, "cal_repack_done", { moved: res.moved, kept: res.keptPublished }),
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[{ text: t(lang, "cal_btn_open_7d"), callback_data: "cal_view:week" }]] },
      });
      return true;
    }
    let revision, unpubCnt, pubCnt;
    try {
      const { snapshot } = await env.DB.prepare(REPACK_SNAPSHOT).bind(brandSlug).first();
      const state = JSON.parse(snapshot);
      const preview = planRepack(state, new Date());
      revision = await templateRevision(brandSlug, [snapshot, preview.changes]);
      unpubCnt = state.slots.filter(s => ["draft","ready"].includes(s.status) && !s.sent && s.source !== "yt_l1_crosspost").length;
      pubCnt = preview.keptPublished;
    } catch {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_repack_review"), show_alert: true });
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
    const payload = {
      chat_id: chatId,
      text: [
        t(lang, "cal_repack_hdr"),
        "",
        t(lang, "cal_repack_unpub", { n: unpubCnt }),
        t(lang, "cal_repack_pub", { n: pubCnt }),
        "",
        t(lang, "cal_repack_what"),
        t(lang, "cal_repack_s1"),
        t(lang, "cal_repack_s2"),
        t(lang, "cal_repack_s3"),
      ].join("\n"),
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [{ text: t(lang, "cal_btn_repack_yes"), callback_data: "cal_repack:apply!" + revision }],
          [{ text: t(lang, "cal_btn_cancel"), callback_data: "cal_view:grid" }],
        ],
      },
    };
    if (msgId) await tgApi(token, "editMessageText", { ...payload, message_id: msgId });
    else await tgApi(token, "sendMessage", payload);
    return true;
  }

  if (action === "cal_autotime") {
    // Legacy apply buttons are intentionally read-only too.
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_at_safe") });
    const { comparisons, progress } = await computeOptimalPublishTimes(env, brandSlug);
    const report = [
      t(lang, "cal_at_hdr"),
      t(lang, "cal_at_safe"),
      t(lang, "cal_at_hint"),
      ...comparisons.map(({ label, hours }) => "\n<b>" + escapeHtml(label) + "</b>\n" +
        hours.map(h => h.hour + ":00 · " + fmtNum(lang, h.median) + " (n=" + h.n + ")").join("\n")),
      ...comparisons.filter(x=>x.hours[0].median>x.hours[1].median).slice(0,5).map(({label,hours})=>
        t(lang,"cal_at_test")+" · "+escapeHtml(label)+" · "+hours[0].hour+":00"),
      progress.length || !comparisons.length ? t(lang, "cal_at_nodata") : "",
      ...progress.slice(0,8).map(x=>escapeHtml(x.label)+" · "+x.samples.join(" / ")) ,
    ].join("\n");

    const payload = {
      chat_id: chatId,
      text: report,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [{ text: t(lang, "cal_btn_back_grid"), callback_data: "cal_view:grid" }],
        ],
      },
    };
    if (msgId) {
      await tgApi(token, "editMessageText", { ...payload, message_id: msgId });
    } else {
      await tgApi(token, "sendMessage", payload);
    }
    return true;
  }

  if (action === "cal_tpl_toggle") {
    const [tplId, backDow, revision, origin] = String(arg || "").split("|");
    const target = await toggleCurrentTemplate(env, brandSlug, tplId, backDow, revision);
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: !target ? t(lang, "cal_toast_cal") : target.enabled ? t(lang, "cal_toast_enabled") : t(lang, "cal_toast_disabled"),
    });
    await sendCalendarView(env, chatId, origin==="p" ? (target ? "schedule_"+target.platform : "channels") : backDow ? `grid_${backDow}` : "grid", msgId);
    return true;
  }

  if (action === "cal_fill_next") {
    const now = new Date();
    const end = kyivYmdTimeToUtcIso(addDaysYmd(getKyivParts(now).ymd, 7), "00:00");
    const nextGap = await env.DB.prepare(
      `SELECT slot_id FROM calendar_slots
       WHERE brand_slug = ? AND ${GAP_SQL}
         AND scheduled_utc >= ? AND scheduled_utc < ?
       ORDER BY scheduled_utc, slot_id LIMIT 1`
    ).bind(brandSlug, now.toISOString(), end).first();
    if (!nextGap) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_all_filled") });
      await sendText(token, chatId, t(lang, "cal_all_filled"));
      return true;
    }
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "cal_toast_gap") });
    await sendSlotCard(env, chatId, nextGap.slot_id, null);
    return true;
  }

  return false;
}
