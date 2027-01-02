import { slotMetrics } from "./coverage.js";
import { savedIssue } from "./remoteChecks.js";
import { inspectSlot, readModes } from "./preflight.js";
import { caption as nativeCopy } from "../captions.js";
import { escapeHtml, sendText, tgApi } from "../telegram.js";
import { getActiveBrand } from "../brands.js";
import { getUiLang, t } from "../i18n.js";
import {
  PLATFORMS,
  FORMAT_LABELS,
  DOW_LABELS,
  TEMPLATE_VERSION,
  prettyTier,
  isStaticTier,
  isCarouselTier,
  DEFAULT_TEMPLATE,
  isVideoFormat,
  _lastSyncTs,
  statusIcon,
  formatSlotTag,
  trimShort,
  getKyivParts,
  kyivYmdTimeToUtcIso,
  addDaysYmd,
  formatKyivLabel,
  AUTO_TEXT_SQL,
  GAP_SQL,
  waitingForText,
  slotReceipt,
  canDispatchSlot,
  deliveryLabel,
} from "./base.js";
import { sanitizeTelegramHtml } from "./channel.js";
import { getCalendarTemplate, materializeWindows, weeklyPlan } from "./planning.js";
import { threadsSourceNote } from "./editorial.js";
import { slotAction, templateRevision, slotButtonId } from "./buttons.js";

export async function toggleCurrentTemplate(env, brandSlug, id, day, revision) {
  if (!revision) return null;
  const key = `calendar_template_${brandSlug}`;
  const versionKey = `calendar_tpl_ver_${brandSlug}`;
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  const tpl = row ? JSON.parse(row.value) : DEFAULT_TEMPLATE.map(x => ({ ...x }));
  if (!Array.isArray(tpl) || revision !== await templateRevision(brandSlug, tpl)) return null;
  const target = tpl.find(x => x.id === id && x.dow === Number(day));
  if (!target) return null;
  target.enabled = !target.enabled;
  const result = await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at)
     SELECT ?, ?, datetime('now') WHERE (SELECT value FROM settings WHERE key = ?) = ?
       AND (SELECT value FROM settings WHERE key = ?) IS ?
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(key, JSON.stringify(tpl), versionKey, String(TEMPLATE_VERSION), key, row?.value ?? null).run();
  if (result?.meta?.changes!==1) return null;
  _lastSyncTs.delete(brandSlug);
  const now=new Date();
  await materializeWindows(env,brandSlug,tpl,getKyivParts(now).ymd,now.getTime(),now.toISOString(),target);
  return target;
}

export async function sendCalendarView(env, chatId, tab = "today", editMsgId = null) {
  const lang = await getUiLang(env);
  const brandSlug = await getActiveBrand(env);


  const now = new Date();
  const todayYmd = getKyivParts(now).ymd;
  const startTodayUtc = kyivYmdTimeToUtcIso(todayYmd, "00:00");

  let text = "";
  const kb = [];

  const platformKey = /^(?:p_|schedule_)([a-z]+)(?:~[0-9]{1,6})?$/.exec(String(tab))?.[1];
  const platform = Object.hasOwn(PLATFORMS,platformKey) ? platformKey : null;
  if (tab === "channels") {
    const until = kyivYmdTimeToUtcIso(addDaysYmd(todayYmd,7),"00:00");
    const counts = await env.DB.prepare(
      `SELECT platform, COUNT(*) AS total, SUM(CASE WHEN scheduled_utc >= ? AND (${GAP_SQL}) THEN 1 ELSE 0 END) AS gaps
       FROM calendar_slots WHERE brand_slug=? AND scheduled_utc>=? AND scheduled_utc<? AND status!='skipped' GROUP BY platform`
    ).bind(now.toISOString(),brandSlug,startTodayUtc,until).all();
    text = t(lang,"cal_channels_hint");
    for (const [key,p] of Object.entries(PLATFORMS)) {
      const row = counts.results.find(x=>x.platform===key);
      kb.push([{text:p.icon+" "+p.name+" · "+(row?.total||0)+(row?.gaps?" · 🔴 "+row.gaps:""),callback_data:"cal_view:p_"+key},
        {text:"⚙️ "+p.short,callback_data:"cal_view:schedule_"+key}]);
    }
  } else if (platform && tab.startsWith("schedule_")) {
    const tpl = await getCalendarTemplate(env,brandSlug);
    const revision = await templateRevision(brandSlug,tpl);
    const items = tpl.filter(x=>x.platform===platform).sort((a,b)=>a.dow-b.dow || a.time.localeCompare(b.time));
    text = "<b>"+PLATFORMS[platform].name+"</b>\n"+t(lang,"cal_channels_edit");
    for (const item of items) {
      const data = `cal_tpl_toggle:${item.id}|${item.dow}|${revision}|p`;
      if (new TextEncoder().encode(data).length>64) continue;
      kb.push([{text:(item.enabled?"✅ ":"⬜ ")+DOW_LABELS[item.dow]+" "+item.time+" · "+formatSlotTag(platform,item.format,item.tier),
        callback_data:data}]);
    }
    if (!items.length) text+="\n"+t(lang,"cal_no_slots");
    kb.push([{text:t(lang,"cal_btn_open_7d"),callback_data:"cal_view:p_"+platform}]);
  } else if (tab === "grid" || String(tab).startsWith("grid_")) {
    const tpl = await getCalendarTemplate(env, brandSlug);
    const revision = await templateRevision(brandSlug, tpl);
    const selDow = String(tab).startsWith("grid_") ? Number(String(tab).slice(5)) : 0;
    if (selDow >= 1 && selDow <= 7) {
      const dayItems = tpl.filter((x) => x.dow === selDow).sort((a, b) => String(a.time).localeCompare(String(b.time)));
      const lines = [
        t(lang, "cal_grid_day_hdr", { day: DOW_LABELS[selDow], brand: escapeHtml(brandSlug) }),
        t(lang, "cal_grid_day_hint"),
        "",
        ...dayItems.map((x) => `${x.enabled ? "✅" : "⬜"} <b>${x.time}</b> · ${formatSlotTag(x.platform, x.format, x.tier || "")}`),
      ];
      text = lines.join("\n");
      for (let i = 0; i < dayItems.length; i += 2) {
        const row = [];
        for (const item of dayItems.slice(i, i + 2)) {
          const p = PLATFORMS[item.platform] || { short: item.platform };
          const f = FORMAT_LABELS[item.format] || item.format;
          row.push({
            text: `${item.enabled ? "✅" : "⬜"} ${item.time} ${p.short} ${f}`,
            callback_data: `cal_tpl_toggle:${item.id}|${selDow}|${revision}`,
          });
        }
        kb.push(row);
      }
      kb.push([{ text: t(lang, "cal_btn_all_days"), callback_data: "cal_view:grid" }]);
    } else {
      const lines = [
        t(lang, "cal_grid_week_hdr", { brand: escapeHtml(brandSlug) }),
        t(lang, "cal_grid_week_hint"),
        "",
      ];
      for (let d = 1; d <= 7; d++) {
        const dayItems = tpl.filter((x) => x.dow === d);
        if (!dayItems.length) continue;
        const enabledCnt = dayItems.filter((x) => x.enabled).length;
        const summary = dayItems
          .filter((x) => x.enabled)
          .sort((a, b) => String(a.time).localeCompare(String(b.time)))
          .map((x) => `${x.time} ${PLATFORMS[x.platform]?.short || x.platform}`)
          .join(" · ");
        lines.push(`<b>${DOW_LABELS[d]} (${enabledCnt}/${dayItems.length}):</b> ${summary || t(lang, "cal_off")}`);
      }
      text = lines.join("\n");
      kb.push([
        { text: t(lang, "cal_btn_autotime"), callback_data: "cal_autotime:preview" },
        { text: t(lang, "cal_btn_tierstats"), callback_data: "cal_tierstats:preview" },
      ]);
      kb.push([{ text: t(lang, "cal_btn_repack"), callback_data: "cal_repack:preview" }]);
      const dayBtn = (d) => {
        const on = tpl.filter((x) => x.dow === d && x.enabled).length;
        return { text: `${DOW_LABELS[d]} (${on})`, callback_data: `cal_view:grid_${d}` };
      };
      kb.push([dayBtn(1), dayBtn(2), dayBtn(3), dayBtn(4)]);
      kb.push([dayBtn(5), dayBtn(6), dayBtn(7)]);
    }
  } else {
    const match = /^(today|week|gaps|later|p_[a-z]+)(?:~(\d{1,6}))?$/.exec(String(tab));
    tab = match && (!match[1].startsWith("p_") || platform) ? match[1] : "today";
    const pageSize = 8;
    const weekEnd = kyivYmdTimeToUtcIso(addDaysYmd(todayYmd, 7), "00:00");
    const end = tab === "today" ? kyivYmdTimeToUtcIso(addDaysYmd(todayYmd, 1), "00:00") : weekEnd;
    const range = tab === "later"
      ? "scheduled_utc >= ? AND status != 'empty'"
      : "scheduled_utc >= ? AND scheduled_utc < ?";
    const where = `brand_slug = ? AND status != 'skipped' AND ${range}` +
      (tab === "gaps" ? ` AND ${GAP_SQL}` : "") + (platform ? " AND platform=?" : "");
    const args = tab === "later" ? [brandSlug, weekEnd] : [brandSlug, tab === "gaps" ? now.toISOString() : startTodayUtc, end];
    if (platform) args.push(platform);
    const count = await env.DB.prepare(`SELECT COUNT(*) AS n,
      COUNT(*) FILTER (WHERE status='published') AS done FROM calendar_slots WHERE ${where}`).bind(...args).first();
    const pages = Math.max(1, Math.ceil(count.n / pageSize));
    const page = Math.min(Number(match?.[2] || 0), pages - 1);
    const rows = await env.DB.prepare(
      `SELECT slot_id, scheduled_utc, status, platform, format, title, target_tier, publish_receipt_json, ${AUTO_TEXT_SQL} AS auto_text
       FROM calendar_slots WHERE ${where}
       ORDER BY scheduled_utc, slot_id LIMIT ? OFFSET ?`
    ).bind(...args, pageSize, page * pageSize).all();
    const visible = rows.results;
    const header = platform ? PLATFORMS[platform].name+" · "+t(lang,"cal_week_hdr",{n:count.n}) : tab === "today"
      ? t(lang, "cal_today_hdr", { dow: getKyivParts(now).dowLabel, ddmm: getKyivParts(now).ddmm })
      : t(lang, `cal_${tab}_hdr`, { n: count.n });
    const lines = [header + (pages > 1 ? ` · ${page + 1}/${pages}` : ""), ""];
    if (tab === "today" && count.n) {
      const next = await env.DB.prepare(`SELECT platform,scheduled_utc FROM calendar_slots
        WHERE ${where} AND status!='published' AND scheduled_utc>=?
        ORDER BY scheduled_utc,slot_id LIMIT 1`).bind(...args, now.toISOString()).first();
      const summary = [t(lang, "day_progress", { done: count.done, total: count.n })];
      if (next) summary.push(t(lang, "day_next", {
        time: getKyivParts(new Date(next.scheduled_utc)).hhmm,
        name: PLATFORMS[next.platform]?.short || escapeHtml(next.platform)
      }));
      lines.splice(1, 0, summary.join("  ·  "));
    }
    if (!visible.length) lines.push(t(lang, tab === "gaps" ? "cal_all_filled" : "cal_no_slots"));
    let lastDay = "";
    let buttons = [];
    let showDeliveryLegend = false;
    for (const [index, s] of visible.entries()) {
      const kp = getKyivParts(new Date(s.scheduled_utc));
      if (tab !== "today" && kp.ymd !== lastDay) {
        if (lastDay) lines.push("");
        lines.push(`<b>${kp.dowLabel} ${kp.ddmm}</b>`);
        lastDay = kp.ymd;
      }
      const tag = escapeHtml(formatSlotTag(s.platform, s.format, tab === "today" ? "" : s.target_tier || ""));
      const waiting = waitingForText(s, now.getTime());
      const title = waiting ? t(lang, "day_auto")
        : s.title ? escapeHtml(trimShort(s.title.replace(/\s+/g, " "), 34))
        : t(lang, s.status === "draft" ? "cal_draft_lbl" : "cal_empty_lbl");
      const pos = index + 1;
      const icon = waiting ? "🔵" : s.status === "published" && slotReceipt(s).confirmed_by === "owner" ? "✅✋" : statusIcon(s.status, slotReceipt(s));
      if (s.status === "dispatched" && icon !== "⏳") showDeliveryLegend = true;
      lines.push(`${pos}. ${icon} <b>${kp.hhmm}</b> · ${tag} — ${title}`);
      const name = PLATFORMS[s.platform]?.short || s.platform;
      buttons.push({
        text: `${pos}. ${icon} ${kp.hhmm} ${name}`,
        callback_data: slotAction("cal_open", s.slot_id, `${tab}~${page}`),
      });
      if (buttons.length === 2) {
        kb.push(buttons);
        buttons = [];
      }
    }
    if (buttons.length) kb.push(buttons);
    if (visible.some(row => ["empty","draft","publishing","dispatched"].includes(row.status))) lines.push("", t(lang, "cal_legend"));
    if (showDeliveryLegend) lines.push(t(lang, "cal_delivery_legend"));
    text = lines.join("\n");
    const nav = [];
    if (page > 0) nav.push({ text: `‹ ${page}/${pages}`, callback_data: `cal_view:${tab}~${page - 1}` });
    if (page + 1 < pages) nav.push({ text: `${page + 2}/${pages} ›`, callback_data: `cal_view:${tab}~${page + 1}` });
    if (nav.length) kb.push(nav);
    if (tab === "week") {
      const later = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM calendar_slots WHERE brand_slug = ? AND scheduled_utc >= ? AND status NOT IN ('skipped','empty')`
      ).bind(brandSlug, weekEnd).first();
      if (later.n) kb.push([{ text: t(lang, "cal_later", { n: later.n }), callback_data: "cal_view:later" }]);
    }
    const gap = visible.find(s => !s.auto_text && Date.parse(s.scheduled_utc) >= now.getTime() &&
      (s.status === "empty" || s.status === "draft"));
    if (gap) kb.push([{ text: t(lang, "cal_btn_fill_next"), callback_data: slotAction("cal_open", gap.slot_id, `${tab}~${page}`) }]);
  }

  const controls=[{text:t(lang,"cal_check"),callback_data:"cal_check:0"}];
  if (tab!=="channels") controls.unshift({text:t(lang,"cal_channels"),callback_data:"cal_view:channels"});
  if (platform && tab.startsWith("p_")) kb.push([{text:t(lang,"cal_nav_grid")+" · "+PLATFORMS[platform].name,callback_data:"cal_view:schedule_"+platform}]);
  kb.push(controls);
  const showPlan = ["today","week","gaps","channels"].includes(tab);
  // Navigation bar
  kb.push([
    { text: tab === "today" ? `• ${t(lang, "cal_nav_today")} •` : t(lang, "cal_nav_today"), callback_data: "cal_view:today" },
    { text: tab === "week" ? `• ${t(lang, "cal_nav_week")} •` : t(lang, "cal_nav_week"), callback_data: "cal_view:week" },
    { text: tab === "gaps" ? `• ${t(lang, "cal_nav_gaps")} •` : t(lang, "cal_nav_gaps"), callback_data: "cal_view:gaps" },
  ]);
  kb.push([
    ...(showPlan ? [{ text: t(lang, "cal_plan"), callback_data: "cal_plan:0" }] : []),
    { text: t(lang, "cal_nav_add"), callback_data: "cal_add:start" },
    { text: (tab === "grid" || String(tab).startsWith("grid_")) ? `• ${t(lang, "cal_nav_grid")} •` : t(lang, "cal_nav_grid"), callback_data: "cal_view:grid" },
  ]);

  const payload = {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: kb },
  };
  if (editMsgId) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageText", { ...payload, message_id: editMsgId });
  } else {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", payload);
  }
}

export async function sendSlotCard(env, chatId, slotId, editMsgId = null, back = "today") {
  const lang = await getUiLang(env);
  const s = await env.DB.prepare(`SELECT *, ${AUTO_TEXT_SQL} AS auto_text FROM calendar_slots WHERE slot_id = ? AND brand_slug = ?`).bind(slotId, await getActiveBrand(env)).first();
  if (!s) {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "cal_slot_missing"));
    return;
  }
  const stMap = {
    empty: waitingForText(s, Date.now()) ? "🔵 " + t(lang, "cal_auto_text") : t(lang, "cal_st_empty"),
    draft: s.format === "text" || s.format === "post" ? "🟡 " + t(lang, "cal_draft_lbl") : t(lang, "cal_st_draft"),
    ready: t(lang, "cal_st_ready"),
    dispatched: t(lang, deliveryLabel(slotReceipt(s))),
    publishing: t(lang, "cal_st_publishing"),
    published: t(lang, slotReceipt(s).confirmed_by === "owner" ? "cal_owner_done" : slotReceipt(s).analytics_link ? "cal_st_published" : s.external_id ? "cal_api_done" : "cal_st_published"),
    skipped: t(lang, "cal_st_skipped"),
  };
  const lines = [
    `<b>${formatSlotTag(s.platform, s.format, s.target_tier || "")}</b>`,
    `📅 <b>${escapeHtml(formatKyivLabel(s.scheduled_utc))}</b>`,
    t(lang, "cal_status_lbl", { st: stMap[s.status] || s.status }),
  ];
  if (s.platform !== "threads" && (s.status === "ready" || s.auto_text)) {
    const job = s.job_id ? await env.DB.prepare(
      "SELECT status AS job_state,video_meta_json AS metadata,script_json FROM jobs WHERE job_id=? AND brand_slug=?"
    ).bind(s.job_id, s.brand_slug).first() : null;
    const snapshot = { ...s, ...job };
    const modes = await readModes(env);
    const now = Date.now();
    const problem = await inspectSlot(env, snapshot, now, modes) || await savedIssue(env, snapshot, modes, now);
    if (problem) lines.push("⚠️ " + escapeHtml(t(lang, problem)));
    if (s.status === "ready" && Date.parse(s.scheduled_utc) > now) {
      if (s.platform === "tiktok" && s.format === "video" && modes.ttAuto && s.job_id &&
          !isCarouselTier(s.target_tier) && !isStaticTier(s.target_tier)) lines.push(t(lang, "cal_plan_tt"));
      if (s.platform === "instagram" && s.format === "reels" && modes.igAuto && s.job_id &&
          !isStaticTier(s.target_tier)) lines.push(t(lang, "cal_plan_ig"));
    }
  }
  const metrics = await slotMetrics(env, s);
  if (metrics) lines.push(metrics);
  if (s.title) lines.push(t(lang, "cal_topic_lbl", { title: escapeHtml(s.title) }));
  const sourceNote = threadsSourceNote(s, lang);
  if (sourceNote) lines.push(escapeHtml(sourceNote));
  if (s.drive_url) lines.push(t(lang, "cal_open_drive", { url: escapeHtml(s.drive_url) }));
  if (s.body_text) {
    if (s.platform === "telegram" && s.format === "post") {
      lines.push("", t(lang, "cal_tg_preview_hdr"), sanitizeTelegramHtml(nativeCopy(s.platform,s.format,s.body_text).slice(0, 1800)));
    } else {
      lines.push("", t(lang, "cal_body_copy_hdr"), `<code>${escapeHtml(nativeCopy(s.platform,s.format,s.body_text).slice(0, 1400))}</code>`);
    }
  }
  if (s.extra_text) {
    const exTitle = (s.platform === "telegram" && s.format === "post")
      ? t(lang, "cal_photo_theme_hdr")
      : t(lang, "cal_extra_copy_hdr");
    lines.push("", `<b>${exTitle}</b>`, `<code>${escapeHtml(nativeCopy(s.platform==="youtube"?"youtube":"reply","description",s.extra_text).slice(0, 800))}</code>`);
  }

  const kb = [];
  if (s.status === "empty") {
    const tTier = String(s.target_tier || "").toLowerCase();
    const tLabel = tTier ? prettyTier(tTier) : "";
    const sigTier = isStaticTier(tTier) ? "t1" : isCarouselTier(tTier) ? "t2" : (tTier === "t5" ? "t5" : tTier === "t4" ? "t4" : "t3");
    if (tTier === "t0" || s.format === "stories" || s.format === "text" || (s.platform === "telegram" && s.format === "post")) {
      const genLbl = s.format === "stories" ? t(lang, "cal_btn_gen_story") : t(lang, "cal_btn_gen_post");
      kb.push([{ text: genLbl, callback_data: `cal_gen:${await slotButtonId(s)}` }]);
    } else if (isCarouselTier(tTier) || s.format === "carousel") {
      kb.push([{ text: t(lang, "cal_btn_from_vault", { tier: tLabel || "T2" }), callback_data: `cal_pick_vid:${s.slot_id}` }]);
      kb.push([{ text: t(lang, "cal_btn_new_car", { tier: tLabel || "T2" }), callback_data: `discover_signals:3|${sigTier}` }]);
    } else if (isStaticTier(tTier) || s.format === "photo" || s.format === "image") {
      kb.push([{ text: t(lang, "cal_btn_from_vault", { tier: tLabel || "T1" }), callback_data: `cal_pick_vid:${s.slot_id}` }]);
      kb.push([{ text: t(lang, "cal_btn_new_card", { tier: tLabel || "T1" }), callback_data: `discover_signals:3|${sigTier}` }]);
    } else {
      kb.push([{ text: t(lang, "cal_btn_from_vault", { tier: tLabel || "T3–T5" }), callback_data: `cal_pick_vid:${s.slot_id}` }]);
      kb.push([{ text: t(lang, "cal_btn_new_vid", { tier: tLabel || "T3–T5" }), callback_data: `discover_signals:3|${sigTier}` }]);
    }
  } else if (s.status === "draft") {
    kb.push([
      { text: t(lang, "cal_btn_vis_ready"), callback_data: `cal_ready:${await slotButtonId(s)}` },
    ]);
    kb.push([
      { text: t(lang, "cal_btn_regen"), callback_data: `cal_gen:${await slotButtonId(s)}` },
      { text: t(lang, "cal_btn_already_pub"), callback_data: `cal_done:${await slotButtonId(s)}` },
    ]);
  } else if (s.status === "ready" || s.status === "dispatched") {
    const isDispatched = s.status === "dispatched";
    const igModeCard = s.platform === "instagram"
      ? await env.DB.prepare(`SELECT value FROM settings WHERE key = 'ig_publish_mode'`).first().catch(() => null)
      : null;
    const igCardAuto = String(igModeCard?.value || "").trim().toLowerCase() === "auto";
    const igCardEligible = (igCardAuto || isDispatched) && !isStaticTier(s.target_tier) && (s.format === "carousel" || s.format === "post" || (s.format === "reels" && s.job_id));
    const ttCardEligible = s.platform === "tiktok" && s.format === "video" && Boolean(s.job_id) && !isCarouselTier(s.target_tier) && !isStaticTier(s.target_tier);
    const ytCardEligible = s.platform === "youtube" && (s.format === "shorts" || s.format === "long") && Boolean(s.job_id) && !isStaticTier(s.target_tier) && !isCarouselTier(s.target_tier);
    const tgCardEligible = s.platform === "telegram" && (Boolean(s.body_text) || (s.format === "video" && Boolean(s.job_id)));
    const thCardEligible = s.platform === "threads" && Boolean(s.body_text);
    if (canDispatchSlot(s) && (thCardEligible || tgCardEligible || igCardEligible || ttCardEligible || ytCardEligible)) {
      const pLblMap = { threads: "Threads", instagram: "Instagram", telegram: "Telegram", tiktok: "TikTok", youtube: "YouTube" };
      const pLbl = pLblMap[s.platform] || s.platform;
      const btnKey = ttCardEligible ? "cal_now_tt" : isDispatched ? "cal_btn_retry_pub" : igCardEligible ? "cal_now_ig" : "cal_btn_pub_to";
      kb.push([
        { text: t(lang, btnKey, { plat: pLbl }), callback_data: `cal_pub_now:${await slotButtonId(s)}` },
      ]);
    }
    // Inbox processing may finish after polling ends. Keep explicit owner confirmation available.
    const verify = isDispatched && ["processing", "possible_duplicate", "unconfirmed"].includes(slotReceipt(s).mode);
    if(isDispatched && slotReceipt(s).stage==="backoff") kb.push([{text:t(lang,"cal_btn_verified"),callback_data:`cal_done:${await slotButtonId(s)}`}]);
    else kb.push([
      { text: t(lang, verify ? "cal_btn_verified" : "cal_btn_done"), callback_data: `cal_done:${await slotButtonId(s)}` },
      { text: t(lang, "cal_btn_snooze"), callback_data: `cal_snooze:${await slotButtonId(s)}` },
    ]);
    if (!isDispatched && !isVideoFormat(s.platform, s.format)) {
      kb.push([{ text: t(lang, "cal_btn_regen_txt"), callback_data: `cal_gen:${await slotButtonId(s)}` }]);
    }
  }
  const canDelete = ["empty", "ready", "draft"].includes(s.status);
  kb.push([
    ...(canDelete ? [{ text: t(lang, "cal_btn_del_slot"), callback_data: slotAction("cal_del", await slotButtonId(s), back.startsWith("check~") ? "today~0" : back) }] : []),
    back.startsWith("links~")
      ? { text: t(lang, "review_links"), callback_data: "cal_links:" + back.split("~")[1] }
      : back.startsWith("check~")
      ? { text: t(lang, "cal_check"), callback_data: "cal_check:" + back.split("~")[1] }
      : { text: t(lang, "cal_btn_back_cal"), callback_data: `cal_view:${back}` },
  ]);

  const payload = {
    chat_id: chatId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: kb },
  };
  if (editMsgId) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageText", { ...payload, message_id: editMsgId });
  } else {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", payload);
  }
}

export async function showPlan(env,brand,lang,chatId,msgId,arg) {
  const plan=await weeklyPlan(env,brand);
  const page=Math.min(Math.max(0,Math.ceil(plan.length/6)-1),Number(arg)>>>0);
  const found=plan.filter(x=>x.j).length;
  const lines=[t(lang,"cal_plan"),t(lang,"cal_plan_summary",{total:plan.length,found,missing:plan.length-found}),t(lang,"cal_plan_hint")];
  const missing=new Map();
  for(const {s,j} of plan) if(!j){
    const group=PLATFORMS[s.platform].short+" "+(prettyTier(s.target_tier)||s.format);
    missing.set(group,(missing.get(group)||0)+1);
  }
  if(missing.size) lines.push("🔴 "+[...missing].map(([group,n])=>group+" × "+n).join(" · "));
  const kb=[];
  for(const {s,j,key} of plan.slice(page*6,page*6+6)){
    const label=formatKyivLabel(s.scheduled_utc);
    const tag=formatSlotTag(s.platform,s.format,s.target_tier);
    lines.push("",label+" · "+tag, j ? "📦 "+trimShort(String(j.topic||j.job_id).replace(/\s+/g," "),68) : "🔴 "+t(lang,"cal_need"));
    kb.push([{text:(j?t(lang,"cal_plan_assign"):"🔴")+" "+PLATFORMS[s.platform].short+" · "+label,callback_data:j?"cal_match:"+key:slotAction("cal_open",s.slot_id,"gaps~0")}]);
  }
  const nav=[];
  if(page) nav.push({text:"‹",callback_data:"cal_plan:"+(page-1)});
  if(plan.length>6*(page+1)) nav.push({text:"›",callback_data:"cal_plan:"+(page+1)});
  if(nav.length) kb.push(nav);
  kb.push([{text:t(lang,"prod_title"),callback_data:"cal_queue:0"}]);
  kb.push([{text:t(lang,"cal_check"),callback_data:"cal_check:0"},{text:t(lang,"cal_btn_autotime"),callback_data:"cal_autotime:preview"}]);
  kb.push([{text:t(lang,"cal_btn_open_7d"),callback_data:"cal_view:week"}]);
  await tgApi(env.TELEGRAM_BOT_TOKEN,msgId?"editMessageText":"sendMessage",{chat_id:chatId,...(msgId?{message_id:msgId}:{}),text:lines.join("\n"),reply_markup:{inline_keyboard:kb}});
}
