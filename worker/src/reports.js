import { readiness, FORMAT_LABELS, PLATFORMS, getCalendarDigestSummary, slotReceipt, statusIcon } from "./calendar.js";
/**
 * MediaLoop OS — Limits Registry, Morning Page & YouTube Privacy Settings
 */

import { escapeHtml, sendText, tgApi, recordInterruption } from "./telegram.js";
import { getActiveBrand } from "./brands.js";
import { getAnalyticsBriefLine, getTelegramChannelConfig } from "./analytics.js";
import { getInstagramConfig } from "./instagram.js";
import { getThreadsConfig } from "./threads.js";
import { getTavilyMonthlyUsage } from "./tavily.js";
import { getTikTokAccount, getWorkerBaseUrl } from "./tiktok.js";
import { fmtNum, getUiLang, t } from "./i18n.js";

/**
 * LIMITS REGISTRY — PERMANENT RULE:
 * Whenever a new platform, API, storage, or render tier is added to MediaLoop OS,
 * add its quota/limits and live D1 counters here so Limits stays 100% up to date.
 */
export function makeBar(remaining, total, slots = 6) {
  const ratio = total > 0 ? Math.max(0, Math.min(1, remaining / total)) : 1;
  const filled = Math.round(ratio * slots);
  const color = ratio >= 0.5 ? "🟩" : ratio >= 0.2 ? "🟨" : "🟥";
  return color.repeat(filled) + "⬜".repeat(slots - filled);
}

export async function getYoutubePrivacy(env) {
  try {
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'youtube_privacy'`).first();
    const val = String(row?.value || "").trim().toLowerCase();
    if (val === "public") return "public";
    if (val === "unlisted") return "unlisted";
    if (val === "manual" || val === "off") return "manual";
    return "manual";
  } catch {
    return "manual";
  }
}

export async function setYoutubePrivacy(env, mode) {
  const raw = String(mode || "").trim().toLowerCase();
  const clean = raw === "public" ? "public" : (raw === "manual" || raw === "off" ? "manual" : "unlisted");
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('youtube_privacy', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(clean).run();
  return clean;
}

function formatYtModeLabel(mode, uiLang = "en") {
  if (mode === "public") return t(uiLang, "rep_yt_public");
  if (mode === "manual") return t(uiLang, "rep_yt_manual");
  return t(uiLang, "rep_yt_unlisted");
}

export async function buildLimitsReport(env) {
  const uiLang = await getUiLang(env);
  const todayRows = await env.DB.prepare(
    `SELECT status, video_meta_json FROM jobs WHERE date(created_at) = date('now')`
  ).all();

  let todayJobs = 0;
  let todayTts = 0;
  let todayFluxScenes = 0;

  for (const row of todayRows.results || []) {
    todayJobs += 1;
    let meta = {};
    try {
      meta = row.video_meta_json ? JSON.parse(row.video_meta_json) : {};
    } catch (_) {}
    const tier = String(meta.tier || "t3").toLowerCase();
    if (Number(meta.tts_calls || 0) > 0) {
      todayTts += Number(meta.tts_calls);
    } else if (meta.tts_calls == null && meta.duration && ["t3", "t4", "t5"].includes(tier)) {
      todayTts += 1;
    }
    if (Number(meta.flux_calls || 0) > 0) {
      todayFluxScenes += Number(meta.flux_calls);
    } else if (meta.flux_calls == null && tier !== "t5") {
      todayFluxScenes += Number(meta.scene_count || 0);
    }
  }

  const ttsTotal = 100;
  const ttsLeft = Math.max(0, ttsTotal - todayTts);
  const ttsPct = Math.round((ttsLeft / ttsTotal) * 100);

  const brainTotal = 1000;
  const brainLeft = Math.max(0, brainTotal - todayJobs * 2);
  const brainPct = Math.round((brainLeft / brainTotal) * 100);

  // Cloudflare Workers AI Free Tier: 10,000 Neurons/day (~60 Neurons per 4-step FLUX image)
  const cfAiTotal = 10000;
  const cfAiLeft = Math.max(0, cfAiTotal - todayFluxScenes * 60);
  const cfAiPct = Math.round((cfAiLeft / cfAiTotal) * 100);

  // Live Threads / IG / TikTok / Gemini Search Grounding (Tier 1: 5,000 free/month)
  const activeBrand = await getActiveBrand(env);
  let published = { youtube: "—", threads: "—" };
  let monthSearchEst = 0;
  let ttConnected = false;
  let ttDaysLeft = null;
  try {
    // Calendar confirmations across the project, not provider quota balances.
    const counts = await env.DB.prepare(
      `SELECT COUNT(CASE WHEN platform = 'youtube' THEN 1 END) AS youtube,
              COUNT(CASE WHEN platform = 'threads' THEN 1 END) AS threads
       FROM calendar_slots WHERE status = 'published' AND platform IN ('youtube','threads')
         AND datetime(updated_at) BETWEEN datetime('now','-24 hours') AND datetime('now')`
    ).first();
    if (counts?.youtube != null && counts?.threads != null) published = counts;
  } catch {}
  try {
    const mpRow = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM morning_pages WHERE strftime('%Y-%m', digest_date) = strftime('%Y-%m', 'now')`
    ).first();
    monthSearchEst = Number(mpRow?.cnt || 0) * 6;
  } catch {}
  try {
    const ttAcc = await getTikTokAccount(env, activeBrand);
    ttConnected = Boolean(ttAcc?.access_token);
    const ttExp = ttAcc?.refresh_expires_at || ttAcc?.expires_at || "";
    if (ttConnected && ttExp) {
      const expMs = Date.parse(ttExp);
      if (Number.isFinite(expMs)) ttDaysLeft = Math.max(0, Math.round((expMs - Date.now()) / 86400000));
    }
  } catch {}

  const thCfg = await getThreadsConfig(env, activeBrand).catch(() => null);
  const igCfg = await getInstagramConfig(env, activeBrand).catch(() => null);
  const tvUsage = await getTavilyMonthlyUsage(env).catch(() => ({ used: 0, limit: 1000, left: 1000, pct: 100 }));
  let thTokenNote = t(uiLang, "rep_not_conn");
  if (thCfg?.access_token) {
    const expMs = thCfg.expires_at ? Date.parse(thCfg.expires_at) : 0;
    const daysLeft = expMs ? Math.max(0, Math.round((expMs - Date.now()) / 86400000)) : null;
    thTokenNote = daysLeft !== null
      ? t(uiLang, "rep_token_days", { warn: daysLeft <= 7 ? "⚠️ " : "", d: daysLeft })
      : t(uiLang, "rep_active");
  }
  let igTokenNote = igCfg?.from_env ? t(uiLang, "rep_secret_active") : t(uiLang, "rep_active");
  if (igCfg?.access_token && !igCfg?.from_env && igCfg?.expires_at) {
    const expMs = Date.parse(igCfg.expires_at);
    if (Number.isFinite(expMs)) {
      const d = Math.max(0, Math.round((expMs - Date.now()) / 86400000));
      igTokenNote = t(uiLang, "rep_token_days", { warn: d <= 7 ? "⚠️ " : "", d });
    }
  }
  const ttTokenNote = ttDaysLeft !== null
    ? t(uiLang, "rep_oauth_days", { warn: ttDaysLeft <= 7 ? "⚠️ " : "", d: ttDaysLeft })
    : t(uiLang, "rep_oauth_active");

  const gsTotal = 5000;
  const gsLeft = Math.max(0, gsTotal - monthSearchEst);
  const gsPct = Math.round((gsLeft / gsTotal) * 100);
  const notConnHtml = `⚪ <i>${t(uiLang, "rep_not_conn_short")}</i>`;

  return [
    t(uiLang, "rep_lim_title", { year: new Date().getUTCFullYear() }),
    "",
    t(uiLang, "rep_lim_facts"),
    t(uiLang, "rep_lim_yt", { count: published.youtube }),
    t(uiLang, "rep_lim_th", { count: published.threads, note: thTokenNote }),
    env.TAVILY_API_KEY
      ? t(uiLang, "rep_lim_tv_on", { bar: makeBar(tvUsage.left, tvUsage.limit), left: tvUsage.left, limit: tvUsage.limit, used: tvUsage.used })
      : t(uiLang, "rep_lim_tv_off"),
    t(uiLang, "rep_lim_ig", { status: igCfg?.access_token ? t(uiLang, "rep_connected", { note: igTokenNote }) : notConnHtml }),
    t(uiLang, "rep_lim_tt", { status: ttConnected ? `🟢 ${ttTokenNote}` : notConnHtml }),
    "",
    t(uiLang, "rep_lim_est"),
    t(uiLang, "rep_lim_gem", { bar: makeBar(brainLeft, brainTotal), pct: brainPct, req: todayJobs * 2 }),
    t(uiLang, "rep_lim_tts", { bar: makeBar(ttsLeft, ttsTotal), left: ttsLeft, total: ttsTotal, pct: ttsPct }),
    t(uiLang, "rep_lim_search", { lbl: env.TAVILY_API_KEY ? "Search Grounding" : "Gemini Search", bar: makeBar(gsLeft, gsTotal), left: gsLeft, total: gsTotal, pct: gsPct }),
    t(uiLang, "rep_lim_flux", { bar: makeBar(cfAiLeft, cfAiTotal), left: (cfAiLeft / 1000).toFixed(1), pct: cfAiPct }),
    "",
    t(uiLang, "rep_lim_ref"),
  ].join("\n");
}

function _trimWord(str, maxLen = 52) {
  const s = String(str || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen);
  const sp = cut.lastIndexOf(" ");
  return (sp > 20 ? cut.slice(0, sp) : cut) + "…";
}

export async function buildMorningPage(env, trendScout = null) {
  const uiLang = await getUiLang(env);
  const activeBrand = await getActiveBrand(env);
  const readyRow = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'vaulted' AND brand_slug=?
       AND NOT EXISTS (SELECT 1 FROM calendar_slots c WHERE c.job_id=jobs.job_id AND c.status!='skipped')
       AND CASE WHEN json_valid(video_meta_json) THEN
         NOT coalesce(json_extract(video_meta_json,'$.media_missing'),0)
         AND NOT coalesce(json_extract(video_meta_json,'$.broken_link'),0)
         AND coalesce(nullif(json_extract(video_meta_json,'$.drive_file_id'),''),
           nullif(json_extract(video_meta_json,'$.drive_url'),''),nullif(json_extract(video_meta_json,'$.drive_url_9x16'),''),
           nullif(json_extract(video_meta_json,'$.carousel_folder_id'),'')) IS NOT NULL ELSE 0 END`
  ).bind(activeBrand).first();
  const ideaRow = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'idea' AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '')`
  ).bind(activeBrand).first();

  // A job can have many posts. Never substitute job counts for missing calendar data.
  const pubSlots24hRow = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt,
       COUNT(*) FILTER (WHERE CASE WHEN json_valid(publish_receipt_json) THEN json_extract(publish_receipt_json,'$.confirmed_by')='owner' END) AS owner,
       COUNT(*) FILTER (WHERE external_id!='' AND CASE WHEN json_valid(publish_receipt_json)
         THEN coalesce(json_extract(publish_receipt_json,'$.confirmed_by'),'')!='owner' ELSE 0 END) AS api
       FROM calendar_slots WHERE status = 'published' AND brand_slug = ?
       AND datetime(COALESCE(CASE WHEN json_valid(publish_receipt_json) THEN
         CASE WHEN json_extract(publish_receipt_json,'$.confirmed_status') = 'published'
              THEN json_extract(publish_receipt_json,'$.recorded_at')
              WHEN json_extract(publish_receipt_json,'$.confirmed_by')='owner' THEN json_extract(publish_receipt_json,'$.confirmed_at')
              ELSE json_extract(publish_receipt_json,'$.published_at') END END, updated_at))
           BETWEEN datetime('now','-24 hours') AND datetime('now')`
  ).bind(activeBrand).first().catch(() => null);
  const pub24h = pubSlots24hRow?.cnt ?? "—";

  let analyticsLine = t(uiLang, "rep_mp_an_auto");
  try {
    const aRow = await env.DB.prepare(
      `SELECT COUNT(*) AS vids, COALESCE(SUM(views), 0) AS v, COALESCE(SUM(likes), 0) AS l FROM analytics_videos WHERE brand_slug = ?`
    ).bind(activeBrand).first();
    const topVid = await env.DB.prepare(
      `SELECT title, views FROM analytics_videos WHERE brand_slug = ? ORDER BY views DESC LIMIT 1`
    ).bind(activeBrand).first();
    if (aRow && Number(aRow.vids || 0) > 0) {
      const topPart = topVid?.title
        ? t(uiLang, "rep_mp_top_vid", { title: escapeHtml(_trimWord(topVid.title, 44)), views: fmtNum(uiLang, topVid.views || 0) })
        : "";
      analyticsLine = t(uiLang, "rep_mp_total", {
        views: fmtNum(uiLang, aRow.v || 0),
        vids: aRow.vids,
        likes: fmtNum(uiLang, aRow.l || 0),
        top: topPart,
      });
    }
  } catch {}

  const lines = [trendScout ? t(uiLang, "rep_mp_hdr_brief") : t(uiLang, "rep_mp_hdr_status")];

  // Block 1: Today's Calendar & 48h Gaps
  try {
    const cal = await getCalendarDigestSummary(env, activeBrand);
    lines.push("", t(uiLang, "rep_mp_today_hdr"));
    if (cal.todaySlots.length > 0) {
      for (const s of cal.todaySlots.slice(0, 12)) {
        const dt = new Date(s.scheduled_utc);
        const hm = new Intl.DateTimeFormat("en-GB", {
          timeZone: "Europe/Kyiv",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format(dt);
        const p = PLATFORMS[s.platform] || { icon: "📌", short: s.platform };
        const f = s.source === "yt_l1_crosspost" ? t(uiLang, "rep_mp_youtube_link")
          : FORMAT_LABELS[s.format] || s.format;
        const st = s.waitingForText ? "🔵" : s.status==="published" && slotReceipt(s).confirmed_by==="owner" ? "✅✋" : statusIcon(s.status, slotReceipt(s));
        const tPart = s.waitingForText ? " — " + t(uiLang, "cal_auto_text")
          : s.title ? ` — ${escapeHtml(_trimWord(s.title, 34))}`
          : s.status === "draft" ? " — " + t(uiLang, "cal_draft_lbl") : t(uiLang, "rep_mp_empty_slot");
        lines.push(`${st} <b>${hm}</b> · ${p.icon} ${p.short} ${f}${tPart}`);
      }
      if (cal.todaySlots.length > 12) lines.push(t(uiLang, "rep_mp_more", { n: cal.todaySlots.length - 12 }));
    } else {
      lines.push(t(uiLang, "rep_mp_no_slots"));
    }
    if (cal.gaps48h.length > 0) {
      lines.push(t(uiLang, "rep_mp_gaps", { n: cal.gaps48h.length }));
      const gapDate = new Intl.DateTimeFormat("uk-UA", {
        timeZone: "Europe/Kyiv", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
      });
      for (const gap of cal.gaps48h.slice(0, 3)) {
        const when = gapDate.format(new Date(gap.scheduled_utc));
        const platform = PLATFORMS[gap.platform]?.name || gap.platform;
        const format = gap.source === "yt_l1_crosspost" ? t(uiLang, "rep_mp_youtube_link")
          : FORMAT_LABELS[gap.format] || gap.format;
        const draft = gap.status === "draft" ? " · " + t(uiLang, "cal_draft_lbl") : "";
        lines.push(`${statusIcon(gap.status)} <b>${when}</b> · ${escapeHtml(platform)} ${escapeHtml(format)}${draft}`);
      }
      if (cal.gaps48h.length > 3) lines.push(t(uiLang, "rep_mp_more", { n: cal.gaps48h.length - 3 }));
    } else {
      lines.push(t(uiLang, "rep_mp_closed"));
    }
    if (trendScout) {
      const health=await readiness(env,activeBrand,uiLang).catch(()=>null);
      if (health?.alerts?.length) {
        lines.push("🔎 "+t(uiLang,"cal_issue")+" · "+health.alerts.length);
        for (const alert of health.alerts.slice(0,2)) lines.push(escapeHtml(alert.label+" — "+alert.reason));
      }
      const atRow = await env.DB.prepare(
        `SELECT value, updated_at FROM settings WHERE key = ?`
      ).bind(`adaptive_timing_note_${activeBrand}`).first().catch(() => null);
      if (atRow?.value && atRow?.updated_at) {
        const ageMs = Date.now() - Date.parse(String(atRow.updated_at).replace(" ", "T") + "Z");
        if (!Number.isNaN(ageMs) && ageMs < 36 * 3600_000) {
          let note;
          try { note=JSON.parse(atRow.value); } catch {}
          if (Array.isArray(note?.comparisons)) {
            const brief=note.comparisons.slice(0,3).map(c=> {
              if (!Array.isArray(c?.hours) || c.hours.length<2) return "";
              const hours=c.hours.slice(0,2);
              if (!hours.every(h=>/^(?:[01]\d|2[0-3])$/.test(h?.hour) && h.n>=5 && Number.isFinite(h.median))) return "";
              return String(c.label).slice(0,45)+" · "+hours.map(h=>h.hour+":00 ("+fmtNum(uiLang,h.median)+", n="+h.n+")").join(" / ");
            }).filter(Boolean);
            if (brief.length) lines.push(t(uiLang,"rep_mp_autotime",{val:escapeHtml(brief.join("\n"))}),t(uiLang,"cal_at_safe"));
          }
        }
      }
    }
  } catch { lines.push(t(uiLang, "rep_mp_missing")); }

  // Block 2: Channel Pulse
  lines.push(
    "",
    t(uiLang, "rep_mp_pulse_hdr"),
    analyticsLine,
    t(uiLang, "cal_reserve", { n: readyRow?.cnt ?? "—", ideas: ideaRow?.cnt ?? "—" }),
    t(uiLang, "rep_mp_24h", { pub: pub24h })
  );

  if (pub24h>0 && Number.isInteger(pubSlots24hRow.api)) {
    const {api,owner}=pubSlots24hRow;
    lines.push(t(uiLang,"cal_breakdown",{api,owner,unknown:pub24h-api-owner}));
  }

  // Block 3: Morning Trend Scout (only when scout ran)
  const scoutSummary = String(trendScout?.trend_summary || trendScout?.trend_summary_ru || "").trim();
  if (trendScout && (scoutSummary || (trendScout.ideas && trendScout.ideas.length > 0))) {
    lines.push("", t(uiLang, "rep_mp_scout_hdr"));
    if (scoutSummary) {
      lines.push(escapeHtml(scoutSummary));
    }
    if (trendScout.ideas && trendScout.ideas.length > 0) {
      lines.push(t(uiLang, "rep_mp_added_ideas"));
      for (const idea of trendScout.ideas) {
        lines.push(`• <b>${escapeHtml(_trimWord(idea.title, 58))}</b>`);
      }
    }
  }

  return lines.join("\n");
}

export async function handleYtModeCommand(env, chatId, trimmed, editMsgId = null) {
  const uiLang = await getUiLang(env);
  const arg = trimmed.replace(/^\/yt_mode\s*/i, "").trim().toLowerCase();
  if (arg === "public" || arg === "unlisted" || arg === "manual" || arg === "off") {
    const saved = await setYoutubePrivacy(env, arg);
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(uiLang, "rep_yt_updated", { lbl: formatYtModeLabel(saved, uiLang) }));
    return;
  }
  const cur = await getYoutubePrivacy(env);
  const method = editMsgId ? "editMessageText" : "sendMessage";
  await tgApi(env.TELEGRAM_BOT_TOKEN, method, {
    chat_id: chatId,
    ...(editMsgId ? { message_id: editMsgId } : {}),
    text: t(uiLang, "rep_yt_prompt", { lbl: formatYtModeLabel(cur, uiLang) }),
    reply_markup: {
      inline_keyboard: [
        [
          { text: t(uiLang, "rep_btn_yt_unlisted"), callback_data: "yt_mode_set:unlisted" },
          { text: t(uiLang, "rep_btn_yt_public"), callback_data: "yt_mode_set:public" },
        ],
        [
          { text: t(uiLang, "rep_btn_manual"), callback_data: "yt_mode_set:manual" },
          { text: t(uiLang, "rep_btn_back_modes"), callback_data: "sys_open:pub_modes" },
        ],
      ],
    },
  });
}

export async function handleYtModeCallback(env, chatId, cb, modeArg) {
  const uiLang = await getUiLang(env);
  const saved = await setYoutubePrivacy(env, modeArg);
  const toast =
    saved === "manual"
      ? t(uiLang, "rep_toast_yt_manual")
      : saved === "public"
        ? t(uiLang, "rep_toast_yt_public")
        : t(uiLang, "rep_toast_yt_unlisted");
  await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: toast,
  });
  const text = t(uiLang, "rep_yt_updated", { lbl: formatYtModeLabel(saved, uiLang) });
  if (cb?.message?.message_id) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageText", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      text,
      reply_markup: { inline_keyboard: [[{ text: t(uiLang, "rep_btn_back_modes"), callback_data: "sys_open:pub_modes" }]] },
    });
  } else {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, text);
  }
}

export async function handleLimitsCallback(env, chatId, cb) {
  const uiLang = await getUiLang(env);
  const report = await buildLimitsReport(env);
  await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: t(uiLang, "rep_toast_lim_refreshed"),
  });
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: report,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[{ text: t(uiLang, "rep_btn_lim_refresh"), callback_data: "show_limits:refresh" }]],
    },
  });
}

export async function getTikTokPublishMode(env) {
  try {
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'tiktok_publish_mode'`).first();
    const val = String(row?.value || "").trim().toLowerCase();
    if (val === "inbox" || val === "inbox_draft") return "inbox";
    return "manual";
  } catch {
    return "manual";
  }
}

export async function setTikTokPublishMode(env, mode) {
  const raw = String(mode || "").trim().toLowerCase();
  const clean = raw === "manual" || raw === "off" ? "manual" : "inbox";
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('tiktok_publish_mode', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(clean).run();
  return clean;
}

export function formatTtModeLabel(mode, uiLang = "en") {
  if (mode === "manual" || mode === "off") return t(uiLang, "rep_tt_manual");
  return t(uiLang, "rep_tt_inbox");
}

export async function handleTtModeCommand(env, chatId, trimmed, editMsgId = null) {
  const uiLang = await getUiLang(env);
  const arg = trimmed.replace(/^\/tt_mode\s*/i, "").trim().toLowerCase();
  if (arg === "inbox" || arg === "manual" || arg === "off") {
    const saved = await setTikTokPublishMode(env, arg);
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(uiLang, "rep_tt_updated", { lbl: formatTtModeLabel(saved, uiLang) }));
    return;
  }
  const cur = await getTikTokPublishMode(env);
  const active = await getActiveBrand(env);
  const ttAcc = await getTikTokAccount(env, active).catch(() => null);
  const ttAccLine = ttAcc?.access_token
    ? t(uiLang, "rep_tt_acc_on", { name: ttAcc.display_name || ttAcc.username || "OAuth" })
    : t(uiLang, "rep_tt_acc_off");
  const method = editMsgId ? "editMessageText" : "sendMessage";
  await tgApi(env.TELEGRAM_BOT_TOKEN, method, {
    chat_id: chatId,
    ...(editMsgId ? { message_id: editMsgId } : {}),
    text: t(uiLang, "rep_tt_prompt", { lbl: formatTtModeLabel(cur, uiLang), acc: ttAccLine }),
    reply_markup: {
      inline_keyboard: [
        [
          { text: t(uiLang, "rep_btn_tt_inbox"), callback_data: "tt_mode_set:inbox" },
          { text: t(uiLang, "rep_btn_manual"), callback_data: "tt_mode_set:manual" },
        ],
        [{ text: ttAcc?.access_token ? t(uiLang, "rep_btn_tt_oauth_on") : t(uiLang, "rep_btn_tt_oauth_off"), callback_data: "sys_open:tiktok" }],
        [{ text: t(uiLang, "rep_btn_back_modes"), callback_data: "sys_open:pub_modes" }],
      ],
    },
  });
}

export async function handleTtModeCallback(env, chatId, cb, modeArg) {
  const uiLang = await getUiLang(env);
  const saved = await setTikTokPublishMode(env, modeArg);
  await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: saved === "inbox" ? t(uiLang, "rep_toast_tt_inbox") : t(uiLang, "rep_toast_tt_manual"),
  });
  const text = t(uiLang, "rep_tt_updated", { lbl: formatTtModeLabel(saved, uiLang) });
  if (cb?.message?.message_id) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageText", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      text,
      reply_markup: { inline_keyboard: [[{ text: t(uiLang, "rep_btn_back_modes"), callback_data: "sys_open:pub_modes" }]] },
    });
  } else {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, text);
  }
}

const EXTRA_PLATFORM_MODES = {
  telegram: { key: "tg_publish_mode", icon: "💬", name: "Telegram", autoKey: "rep_plat_auto_telegram" },
  instagram: { key: "ig_publish_mode", icon: "📸", name: "Instagram", autoKey: "rep_plat_auto_instagram" },
  threads: { key: "threads_publish_mode", icon: "🧵", name: "Threads", autoKey: "rep_plat_auto_threads" },
  x: { key: "x_publish_mode", icon: "𝕏", name: "X", autoKey: "rep_plat_auto_x" },
};

export async function getPlatformPublishMode(env, platform) {
  const cfg = EXTRA_PLATFORM_MODES[platform];
  if (!cfg) return "manual";
  try {
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(cfg.key).first();
    const val = String(row?.value || "").trim().toLowerCase();
    return val === "auto" ? "auto" : "manual";
  } catch {
    return "manual";
  }
}

export async function setPlatformPublishMode(env, platform, mode) {
  const cfg = EXTRA_PLATFORM_MODES[platform];
  if (!cfg) return "manual";
  const raw = String(mode || "").trim().toLowerCase();
  const clean = raw === "auto" ? "auto" : "manual";
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(cfg.key, clean).run();
  return clean;
}

export function formatPlatformModeLabel(platform, mode, uiLang = "en") {
  const cfg = EXTRA_PLATFORM_MODES[platform];
  if (!cfg) return t(uiLang, "rep_plat_manual");
  if (mode === "auto") return t(uiLang, cfg.autoKey);
  return t(uiLang, "rep_plat_manual");
}

export async function handlePlatformModeCommand(env, chatId, platform, trimmed = "", editMsgId = null) {
  const cfg = EXTRA_PLATFORM_MODES[platform];
  if (!cfg) return;
  const uiLang = await getUiLang(env);
  const arg = String(trimmed || "").replace(/^\/\S+\s*/i, "").trim().toLowerCase();
  if (arg === "auto" || arg === "manual" || arg === "off") {
    const saved = await setPlatformPublishMode(env, platform, arg);
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(uiLang, "rep_plat_updated", { name: cfg.name, lbl: formatPlatformModeLabel(platform, saved, uiLang) }));
    return;
  }
  const cur = await getPlatformPublishMode(env, platform);
  let extraLine = "";
  const connectRows = [];
  if (platform === "telegram") {
    const active = await getActiveBrand(env);
    const tgCfg = await getTelegramChannelConfig(env, active);
    extraLine = tgCfg?.chat_id
      ? t(uiLang, "rep_tg_ch_on", { val: tgCfg.username ? `@${tgCfg.username}` : tgCfg.chat_id })
      : t(uiLang, "rep_tg_ch_off");
    connectRows.push([{ text: tgCfg?.chat_id ? t(uiLang, "rep_btn_tg_change") : t(uiLang, "rep_btn_tg_link"), callback_data: "sys_open:tg_channel_help" }]);
  } else if (platform === "instagram") {
    const active = await getActiveBrand(env);
    const igCfg = await getInstagramConfig(env, active);
    extraLine = igCfg?.access_token
      ? t(uiLang, "rep_ig_acc_on", { val: igCfg.username ? `@${igCfg.username}` : t(uiLang, "rep_ig_acc_secret") })
      : t(uiLang, "rep_ig_acc_off");
  } else if (platform === "threads") {
    const active = await getActiveBrand(env);
    const thCfg = await getThreadsConfig(env, active);
    extraLine = thCfg?.access_token
      ? t(uiLang, "rep_th_acc_on", { val: thCfg.username ? `@${thCfg.username}` : t(uiLang, "rep_th_acc_auto") })
      : t(uiLang, "rep_th_acc_off");
    const thUrl = `${getWorkerBaseUrl(env)}/auth/threads/start?brand=${encodeURIComponent(active)}`;
    connectRows.push([{ text: thCfg?.access_token ? t(uiLang, "rep_btn_th_reconn") : t(uiLang, "rep_btn_th_conn"), url: thUrl }]);
  }
  const method = editMsgId ? "editMessageText" : "sendMessage";
  await tgApi(env.TELEGRAM_BOT_TOKEN, method, {
    chat_id: chatId,
    ...(editMsgId ? { message_id: editMsgId } : {}),
    text: t(uiLang, "rep_plat_prompt", { icon: cfg.icon, name: cfg.name, lbl: formatPlatformModeLabel(platform, cur, uiLang), extra: extraLine }),
    reply_markup: {
      inline_keyboard: [
        [
          { text: t(uiLang, "rep_btn_auto"), callback_data: `plat_mode_set:${platform}|auto` },
          { text: t(uiLang, "rep_btn_manual"), callback_data: `plat_mode_set:${platform}|manual` },
        ],
        ...connectRows,
        [{ text: t(uiLang, "rep_btn_back_modes"), callback_data: "sys_open:pub_modes" }],
      ],
    },
  });
}

export async function handlePlatformModeCallback(env, chatId, cb, arg) {
  const [platform, modeArg] = String(arg || "").split("|");
  const cfg = EXTRA_PLATFORM_MODES[platform];
  if (!cfg) return;
  const uiLang = await getUiLang(env);
  const saved = await setPlatformPublishMode(env, platform, modeArg);
  await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: t(uiLang, saved === "auto" ? "rep_plat_toast_auto" : "rep_plat_toast_manual", { name: cfg.name }),
  });
  const text = t(uiLang, "rep_plat_updated", { name: cfg.name, lbl: formatPlatformModeLabel(platform, saved, uiLang) });
  if (cb?.message?.message_id) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "editMessageText", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      text,
      reply_markup: { inline_keyboard: [[{ text: t(uiLang, "rep_btn_back_modes"), callback_data: "sys_open:pub_modes" }]] },
    });
  } else {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, text);
  }
}

export async function getAllPublishModes(env) {
  const out = { youtube: "unlisted", tiktok: "inbox", instagram: "manual", telegram: "manual", threads: "manual", x: "manual", lang: "", active_brand: "" };
  try {
    const rows = await env.DB.prepare(
      `SELECT key, value FROM settings WHERE key IN ('youtube_privacy', 'tiktok_publish_mode', 'ig_publish_mode', 'tg_publish_mode', 'threads_publish_mode', 'x_publish_mode', 'ui_lang', 'active_brand')`
    ).all();
    for (const r of rows?.results || []) {
      const v = String(r.value || "").trim().toLowerCase();
      if (r.key === "youtube_privacy") out.youtube = v === "public" ? "public" : (v === "manual" || v === "off" ? "manual" : "unlisted");
      else if (r.key === "tiktok_publish_mode") out.tiktok = v === "manual" || v === "off" ? "manual" : "inbox";
      else if (r.key === "ig_publish_mode") out.instagram = v === "auto" ? "auto" : "manual";
      else if (r.key === "tg_publish_mode") out.telegram = v === "auto" ? "auto" : "manual";
      else if (r.key === "threads_publish_mode") out.threads = v === "auto" ? "auto" : "manual";
      else if (r.key === "x_publish_mode") out.x = v === "auto" ? "auto" : "manual";
      else if (r.key === "ui_lang") out.lang = v;
      else if (r.key === "active_brand") out.active_brand = String(r.value || "").trim();
    }
  } catch {}
  return out;
}

export async function sendPublishModesMenu(env, chatId, editMsgId = null) {
  const uiLang = await getUiLang(env);
  const m = await getAllPublishModes(env);
  const manS = t(uiLang, "rep_mode_manual_short");
  const autoS = t(uiLang, "rep_mode_auto_short");
  const ytTxt = m.youtube === "manual" ? manS : (m.youtube === "public" ? "🌍 Public" : "🔒 Unlisted");
  const ttTxt = m.tiktok === "manual" ? manS : t(uiLang, "rep_mode_drafts_short");
  const igTxt = m.instagram === "auto" ? autoS : manS;
  const tgTxt = m.telegram === "auto" ? autoS : manS;
  const thTxt = m.threads === "auto" ? autoS : manS;
  const xTxt = m.x === "auto" ? autoS : manS;
  const text = [
    t(uiLang, "rep_modes_title"),
    "",
    `• 📺 YouTube: <code>${ytTxt}</code>`,
    `• 🎵 TikTok: <code>${ttTxt}</code>`,
    `• 📸 Instagram: <code>${igTxt}</code>`,
    `• 💬 Telegram: <code>${tgTxt}</code>`,
    `• 🧵 Threads: <code>${thTxt}</code>`,
    `• 𝕏 X: <code>${xTxt}</code>`,
    "",
    t(uiLang, "rep_modes_hint"),
  ].join("\n");
  const method = editMsgId ? "editMessageText" : "sendMessage";
  await tgApi(env.TELEGRAM_BOT_TOKEN, method, {
    chat_id: chatId,
    ...(editMsgId ? { message_id: editMsgId } : {}),
    text,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          { text: "📺 YouTube", callback_data: "sys_open:yt_mode" },
          { text: "🎵 TikTok", callback_data: "sys_open:tt_mode" },
        ],
        [
          { text: "💬 Telegram", callback_data: "sys_open:tg_mode" },
          { text: "🧵 Threads", callback_data: "sys_open:th_mode" },
        ],
        [
          { text: "📸 Instagram", callback_data: "sys_open:ig_mode" },
          { text: "𝕏 X", callback_data: "sys_open:x_mode" },
        ],
        [{ text: t(uiLang, "rep_btn_back_sys"), callback_data: "sys_open:back_hub" }],
      ],
    },
  });
}

export async function checkSystemHealthAlerts(env, activeBrand = "") {
  if (!env?.TELEGRAM_BOT_TOKEN || !env?.TELEGRAM_CHAT_ID) return { sent: false, alerts: [] };
  const uiLang = await getUiLang(env);
  const brand = activeBrand || (await getActiveBrand(env));
  const today = new Date().toISOString().slice(0, 10);
  const alerts = [];

  const markOnce = async (key) => {
    try {
      const existing = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(key).first();
      if (existing?.value === today) return false;
      await env.DB.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
      ).bind(key, today).run();
      return true;
    } catch {
      return false;
    }
  };

  if (env.TAVILY_API_KEY) {
    const tv = await getTavilyMonthlyUsage(env).catch(() => null);
    if (tv && tv.used >= Math.round(tv.limit * 0.85)) {
      if (await markOnce("alert_tavily_limit")) {
        alerts.push(t(uiLang, "rep_alert_tavily", { used: tv.used, limit: tv.limit, month: tv.month, left: tv.left }));
      }
    }
  }

  const tokenChecks = [];
  try {
    const thCfg = await getThreadsConfig(env, brand);
    if (thCfg?.access_token && thCfg?.expires_at) {
      tokenChecks.push({ name: "Threads", key: "alert_tok_threads", exp: thCfg.expires_at });
    }
  } catch {}
  try {
    const igCfg = await getInstagramConfig(env, brand);
    if (igCfg?.access_token && !igCfg?.from_env && igCfg?.expires_at) {
      tokenChecks.push({ name: "Instagram", key: "alert_tok_ig", exp: igCfg.expires_at });
    }
  } catch {}
  try {
    const ttAcc = await getTikTokAccount(env, brand);
    const ttExp = ttAcc?.refresh_expires_at || ttAcc?.expires_at || "";
    if (ttAcc?.access_token && ttExp) {
      tokenChecks.push({ name: "TikTok", key: "alert_tok_tiktok", exp: ttExp });
    }
  } catch {}

  for (const tc of tokenChecks) {
    const expMs = Date.parse(tc.exp);
    if (!Number.isFinite(expMs)) continue;
    const daysLeft = Math.ceil((expMs - Date.now()) / 86400000);
    if (daysLeft <= 7) {
      if (await markOnce(tc.key+"_"+brand)) {
        alerts.push(
          daysLeft <= 0
            ? t(uiLang, "rep_alert_tok_exp", { name: tc.name })
            : t(uiLang, "rep_alert_tok_soon", { name: tc.name, days: daysLeft })
        );
      }
    }
  }

  if (alerts.length) {
    for (const al of alerts) {
      const plain = String(al).replace(/<[^>]+>/g, "").trim();
      await recordInterruption(env, { brandSlug: brand, ruleNumber: 2, reason: plain });
    }
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: String(env.TELEGRAM_CHAT_ID),
      text: `${t(uiLang, "rep_alert_hdr")}\n\n${alerts.map((a) => `• ${a}`).join("\n")}`,
      parse_mode: "HTML",
    });
    return { sent: true, alerts };
  }
  return { sent: false, alerts: [] };
}
