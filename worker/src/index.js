import { recentSpike, statsAction, statsImage, statsResult, cleanScreens } from "./tiktok_stats.js";
import { photoStage, serveSlide } from "./tiktok_photos.js";
import {
  claimCalendarRun,
  finalizeCalendarSlotResult,
  getCalendarDigestSummary,
  handleCalendarCallback,
  runCalendarReminders,
  checkProduction,
  runMorningTrendScout,
  runWeeklyAdaptiveTiming,
  runWeeklyPlaybookUpdate,
  sendCalendarView,
} from "./calendar.js";
/**
 * MediaLoop OS Mobile Hub — Cloudflare Worker Entry Point (Stage 4.2 Personal Hybrid TikTok Analytics)
 * Routes HTTP API, Legal Pages, TikTok OAuth2, Private Brand Cartridges API, Telegram Webhook (text + photos), and Dual Cron.
 */

import {
  RENDER_WORKFLOW,
  UPDATE_WORKFLOW,
  dispatchWorkflow,
  escapeHtml,
  getBotMenuCommands,
  getKyivDateParts,
  getMainReplyKeyboard,
  makeJobId,
  sendText,
  tgApi,
  recordInterruption,
} from "./telegram.js";
import {
  buildLimitsReport,
  buildMorningPage,
  checkSystemHealthAlerts,
  getAllPublishModes,
  getPlatformPublishMode,
  getTikTokPublishMode,
  getYoutubePrivacy,
  sendPublishModesMenu,
  handleLimitsCallback,
  handlePlatformModeCallback,
  handlePlatformModeCommand,
  handleTtModeCallback,
  handleTtModeCommand,
  handleYtModeCallback,
  handleYtModeCommand,
} from "./reports.js";
import { handleNewCommand, handlePitchAndRenderCallback } from "./pitch.js";
import {
  handleFixSceneCommand,
  handleFixTextCommand,
  handleFixVoiceCommand,
  handleScheduleCommand,
  handleVaultCallback,
  runScheduledPublications,
  sendIdeasList,
  sendTrashList,
  sendVaultList,
  tryHandlePendingManualSchedule,
} from "./vault.js";
import { handleQueueCallback, sendQueueCalendar } from "./queue.js";
import { cleanStalePitches, handleSignalsCallback, handleSignalsCommand, sendDailySignals } from "./signals.js";
import {
  handleAddCompetitorCommand,
  handleCompetitorsCallback,
  handleCompetitorsCommand,
  handleDelCompetitorCommand,
  listCompetitors,
  scanTelegramCompetitors,
  scanThreadsTrendsAndCompetitors,
  upsertCompetitorScan,
} from "./competitors.js";
import { getAllLocaleList, getUiLang, handleLangCallback, handleLangCommand, isKeyboardMatch, t } from "./i18n.js";
import { finishInstagramContainer, publishInstagramMedia, syncInstagramAnalytics } from "./instagram.js";
import { handleThreadsOAuthCallback, handleThreadsOAuthStart, publishThreadsPost, syncThreadsAnalytics } from "./threads.js";
import { syncXAnalytics } from "./x.js";
import {
  getTelegramChannelConfig,
  getTopAnalyticsVideos,
  withScriptOpenings,
  handleAnalyticsCallback,
  handleAnalyticsCommand,
  handleLogTikTokCommand,
  handleSetTgChannelCommand,
  handleStrategyCommand,
  handleSyncAnalyticsCommand,
  sendCouncilHub,
  syncTelegramAnalytics,
  upsertAnalytics,
} from "./analytics.js";
import {
  getActiveBrand,
  getBrandProfile,
  handleBrandCallback,
  handleBrandCommand,
  handleSyncBrandsCommand,
  listBrands,
  upsertSyncedBrands,
} from "./brands.js";
import {
  getFreshTikTokToken,
  handleTikTokOAuthCallback,
  handleTikTokOAuthStart,
  handleTikTokSetupCommand,
  servePrivacyPolicy,
  serveTermsOfService,
  updateTikTokProfileStats,
} from "./tiktok.js";

const OS_VERSION = "6.9.1";
function stripPreviewThumbB64(metaRaw) {
  if (!metaRaw) return metaRaw;
  if (typeof metaRaw === "string") {
    if (!metaRaw.includes("preview_thumb_b64")) return metaRaw;
    try {
      const obj = JSON.parse(metaRaw);
      if (obj && typeof obj === "object" && "preview_thumb_b64" in obj) {
        delete obj.preview_thumb_b64;
        return JSON.stringify(obj);
      }
    } catch {}
    return metaRaw;
  }
  if (typeof metaRaw === "object" && "preview_thumb_b64" in metaRaw) {
    const copy = { ...metaRaw };
    delete copy.preview_thumb_b64;
    return copy;
  }
  return metaRaw;
}


async function sendContentHub(env, chatId) {
  const lang = await getUiLang(env);
  const active = await getActiveBrand(env);
  let gapLine = "";
  try {
    const cal = await getCalendarDigestSummary(env, active);
    gapLine =
      cal.gaps48h.length > 0
        ? t(lang, "idx_gaps_open", { n: cal.gaps48h.length })
        : t(lang, "idx_gaps_closed");
  } catch {}
  const text = [
    t(lang, "idx_content_hdr", { brand: escapeHtml(active), gap: gapLine }),
    "",
    t(lang, "idx_content_desc"),
  ].join("\n");
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          { text: t(lang, "idx_btn_fill_gap"), callback_data: "cal_fill_next:0" },
          { text: t(lang, "idx_btn_3_topics"), callback_data: "discover_signals:3" },
        ],
        [
          { text: t(lang, "idx_btn_own_topic"), callback_data: "sys_open:new_help" },
          { text: t(lang, "idx_btn_calendar"), callback_data: "cal_view:today" },
        ],
      ],
    },
  });
}

async function sendAiHqHub(env, chatId) {
  const lang = await getUiLang(env);
  const active = await getActiveBrand(env);
  const text = [
    t(lang, "idx_aihq_hdr", { brand: escapeHtml(active) }),
    "",
    t(lang, "idx_aihq_desc"),
  ].join("\n");
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          { text: t(lang, "idx_btn_council"), callback_data: "council_hub:open" },
          { text: t(lang, "idx_btn_my_an"), callback_data: "analytics_open:dashboard" },
        ],
        [
          { text: t(lang, "btn_competitors"), callback_data: "comp_open:dashboard" },
          { text: t(lang, "idx_btn_breakouts"), callback_data: "comp_breakouts:run" },
        ],
      ],
    },
  });
}

async function sendSystemHub(env, chatId, editMsgId = null) {
  const modes = await getAllPublishModes(env);
  const lang = modes.lang === "en" || modes.lang === "uk" || modes.lang === "ru" ? modes.lang : await getUiLang(env);
  const active = modes.active_brand || (await getActiveBrand(env));
  const fmtM = (m) => (m === "auto" ? t(lang, "idx_mode_auto") : t(lang, "idx_mode_manual"));
  const text = [
    t(lang, "sys_title"),
    "",
    t(lang, "idx_os_ver", { ver: OS_VERSION }),
    `• ${t(lang, "sys_brand")}: <code>${escapeHtml(active)}</code>`,
    `• ${t(lang, "sys_lang")}: <b>${t(lang, "lang_name")}</b> (<code>${lang}</code>)`,
    "",
    t(lang, "idx_pub_modes_hdr"),
    `• 📺 YT: <code>${modes.youtube === "manual" ? t(lang, "idx_mode_manual") : modes.youtube}</code> · 🎵 TT: <code>${modes.tiktok === "manual" ? t(lang, "idx_mode_manual") : t(lang, "idx_mode_drafts")}</code>`,
    `• 📸 IG: <code>${fmtM(modes.instagram)}</code> · 💬 TG: <code>${fmtM(modes.telegram)}</code>`,
    `• 🧵 TH: <code>${fmtM(modes.threads)}</code> · 𝕏 X: <code>${fmtM(modes.x)}</code>`,
  ].join("\n");

  const method = editMsgId ? "editMessageText" : "sendMessage";
  await tgApi(env.TELEGRAM_BOT_TOKEN, method, {
    chat_id: chatId,
    ...(editMsgId ? { message_id: editMsgId } : {}),
    text,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [{ text: t(lang, "idx_btn_pub_modes"), callback_data: "sys_open:pub_modes" }],
        [
          { text: t(lang, "sys_btn_brands"), callback_data: "sys_open:brand" },
          { text: t(lang, "sys_btn_sync_brands"), callback_data: "sys_open:sync_brands" },
        ],
        [
          { text: t(lang, "sys_btn_status"), callback_data: "sys_open:status" },
          { text: t(lang, "sys_btn_limits"), callback_data: "show_limits:open" },
        ],
        [
          { text: t(lang, "sys_btn_folders"), callback_data: "sys_open:folders" },
          { text: t(lang, "sys_btn_lang"), callback_data: "sys_open:lang" },
        ],
        [
          { text: t(lang, "idx_btn_backup"), callback_data: "sys_open:backup" },
          { text: t(lang, "idx_btn_clean"), callback_data: "sys_open:clean_pitches" },
        ],
        [
          { text: t(lang, "sys_btn_update"), callback_data: "os_update:run" },
          { text: t(lang, "sys_btn_hide"), callback_data: "sys_open:hide" },
        ],
      ],
    },
  });
}

async function sendFoldersMessage(env, chatId) {
  const owner = env.GITHUB_OWNER || "owner";
  const repo = env.GITHUB_REPO || "media-loop-os";
  const active = await getActiveBrand(env);
  const msg = [
    `📁 <b>Google Drive & Links</b> (<code>${escapeHtml(active)}</code>)`,
    "",
    `• <a href="https://drive.google.com/drive/my-drive">🎛 Brand Passport & Design: PROJECTS/${active}/01-BRAND/</a>`,
    `• <a href="https://drive.google.com/drive/my-drive">🎵 Channel Music: PROJECTS/${active}/04-MUSIC/</a>`,
    `• <a href="https://drive.google.com/drive/my-drive">🔥 T5 Flow Inbox: PROJECTS/${active}/05-FLOW-INBOX/</a>`,
    `• <a href="https://drive.google.com/drive/my-drive">📥 Analytics Inbox (TikTok Studio .zip / .csv): PROJECTS/${active}/06-ANALYTICS/inbox/</a>`,
    `• <a href="https://drive.google.com/drive/my-drive">📈 Self-Learning Archive: PROJECTS/${active}/06-ANALYTICS/</a>`,
    `• <a href="https://labs.google/flow">🎬 Google Flow Studio (Nano Banana / Veo 3.1)</a>`,
    `• <a href="https://github.com/${owner}/${repo}/actions">⚙️ GitHub Actions (logs & runs)</a>`,
  ].join("\n");
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: msg,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });
}


async function deliverMorningBriefing(env, opts = {}) {
  const kyiv = getKyivDateParts(new Date());
  const todayKyiv = kyiv.ymd;
  if (!opts.force) {
    const already = await env.DB.prepare(
      `SELECT id FROM morning_pages WHERE digest_date = ? LIMIT 1`
    ).bind(todayKyiv).first().catch(() => null);
    if (already?.id) return { ok: true, skipped: true };
  }

  const active = await getActiveBrand(env);
  // Both the dedicated cron and the catch-up cron can fire at 07:00.
  const lock="morning_delivery_"+active;
  if (!opts.force) {
    const claimed=await env.DB.prepare(
      `INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
       WHERE settings.value!=excluded.value OR datetime(settings.updated_at)<datetime('now','-15 minutes')`
    ).bind(lock,todayKyiv).run();
    if (!claimed.meta?.changes) return {ok:true,skipped:true};
    const sent=await env.DB.prepare("SELECT 1 FROM morning_pages WHERE digest_date=? LIMIT 1").bind(todayKyiv).first();
    if(sent) return {ok:true,skipped:true};
  }
  if (opts.runWeekly) {
    await runWeeklyAdaptiveTiming(env, active).catch(() => null);
    await runWeeklyPlaybookUpdate(env, active).catch(() => null);
  }

  // Cap Trend Scout at 12s so slow Gemini Free Tier never kills the Worker cron
  const trendScout = await Promise.race([
    runMorningTrendScout(env, active).catch(() => null),
    new Promise((resolve) => setTimeout(() => resolve({ ok: false, trend_summary: "", ideas: [] }), 12000)),
  ]);

  const lang = await getUiLang(env);
  let summary = "";
  try {
    summary = await buildMorningPage(env, trendScout || { ok: false, trend_summary: "", ideas: [] });
  } catch (err) {
    console.error("[morning] buildMorningPage error:", String(err));
    summary = t(lang, "idx_morning_fallback", { ver: OS_VERSION });
  }
  if (summary.length > 3900) {
    summary = summary.slice(0, 3890) + "\n…";
  }

  const chatId = String(opts.chatId || env.TELEGRAM_CHAT_ID || "").trim();
  if (!chatId) return { ok: false, error: "TELEGRAM_CHAT_ID missing" };
  const replyMarkup = {
    inline_keyboard: [
      [
        { text: t(lang, "idx_btn_fill_gap"), callback_data: "cal_fill_next:0" },
        { text: t(lang, "idx_btn_calendar"), callback_data: "cal_view:today" },
      ],
      [
        { text: t(lang, "idx_btn_ideas"), callback_data: "open_ideas:list" },
        { text: t(lang, "idx_btn_3_pitches"), callback_data: "discover_signals:3" },
      ],
      [
        { text: t(lang, "btn_analytics"), callback_data: "analytics_open:dashboard" },
      ],
    ],
  };

  replyMarkup.inline_keyboard.push([{text:t(lang,"prod_title"),callback_data:"cal_queue:0"}]);
  const spike=await recentSpike(env,active).catch(()=>null);
  replyMarkup.inline_keyboard.push([{text:t(lang,"cal_check"),callback_data:"cal_check:0"},
    ...(spike?[{text:t(lang,"cal_spike"),callback_data:"tts:pick"+spike.video_id}]:[])]);
  let res = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: summary,
    parse_mode: "HTML",
    reply_markup: replyMarkup,
  });
  if (!res?.ok) {
    const plain = summary.replace(/<[^>]+>/g, "");
    res = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: plain,
      reply_markup: replyMarkup,
    });
  }

  if (res?.ok && !opts.skipLog) {
    await env.DB.prepare(`INSERT INTO morning_pages (digest_date, summary_text) VALUES (?, ?)`)
      .bind(todayKyiv, summary)
      .run()
      .catch(() => {});
  }
  return { ok: Boolean(res?.ok), skipped: false };
}

async function sendStatusMessage(env, chatId) {
  const lang = await getUiLang(env);
  const summary = await buildMorningPage(env);
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: summary,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          { text: t(lang, "idx_btn_clean"), callback_data: "sys_open:clean_pitches" },
          { text: t(lang, "sys_btn_limits"), callback_data: "show_limits:open" },
        ],
        [
          { text: t(lang, "btn_update_os"), callback_data: "os_update:run" },
        ],
      ],
    },
  });
}

async function handleCommand(env, ctx, chatId, text, requestUrl = "") {
  const trimmed = text.trim();
  const lang = await getUiLang(env);

  if (getAllLocaleList("legacy_hide").includes(trimmed)) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: t(lang, "menu_hidden"),
      parse_mode: "HTML",
      reply_markup: { remove_keyboard: true },
    });
    return;
  }

  if (trimmed === "/start" || trimmed === "/help" || trimmed === "/menu" || getAllLocaleList("legacy_help").includes(trimmed)) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "setMyCommands", { commands: getBotMenuCommands(lang) });
    const active = await getActiveBrand(env);
    const help = [
      t(lang, "menu_title"),
      `${t(lang, "menu_active")}: <code>${escapeHtml(active)}</code>`,
      "",
      t(lang, "menu_hint"),
    ].join("\n");
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: help,
      parse_mode: "HTML",
      reply_markup: getMainReplyKeyboard(lang),
    });
    return;
  }

  if (isKeyboardMatch(trimmed, "kb_system") || trimmed.startsWith("/system")) {
    await sendSystemHub(env, chatId);
    return;
  }

  if (trimmed.startsWith("/tiktok")) {
    await handleTikTokSetupCommand(env, chatId, requestUrl);
    return;
  }

  if (trimmed.startsWith("/set_tg_channel")) {
    await handleSetTgChannelCommand(env, chatId, trimmed);
    return;
  }



  if (trimmed.startsWith("/tt_verify")) {
    const val = trimmed.replace(/^\/tt_verify(@\S+)?\s*/i, "").trim();
    if (!val) {
      await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "idx_tt_verify_usage"));
      return;
    }
    await env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('tiktok_site_verification', ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    )
      .bind(val)
      .run();
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "idx_tt_verify_saved"));
    return;
  }

  if (trimmed.startsWith("/brand")) {
    await handleBrandCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/sync_brands")) {
    await handleSyncBrandsCommand(env, chatId);
    return;
  }

  if (isKeyboardMatch(trimmed, "kb_content")) {
    await sendContentHub(env, chatId);
    return;
  }

  if (isKeyboardMatch(trimmed, "kb_ai_hq")) {
    await sendAiHqHub(env, chatId);
    return;
  }

  if (isKeyboardMatch(trimmed, "kb_analytics") || trimmed.startsWith("/analytics")) {
    await handleAnalyticsCommand(env, chatId);
    return;
  }

  if (trimmed.startsWith("/clean_pitches")) {
    const active = await getActiveBrand(env);
    const cleaned = await cleanStalePitches(env, active, { maxAgeHours: 2, includeStuck: true });
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "idx_clean_done", { n: cleaned }));
    return;
  }

  if (trimmed.startsWith("/council")) {
    await sendCouncilHub(env, chatId);
    return;
  }

  if (trimmed.startsWith("/strategy") || trimmed.startsWith("/audit")) {
    await handleStrategyCommand(env, chatId);
    return;
  }

  if (trimmed.startsWith("/sync_analytics")) {
    await handleSyncAnalyticsCommand(env, chatId);
    return;
  }

  if (trimmed.startsWith("/log_tt")) {
    await handleLogTikTokCommand(env, chatId, trimmed);
    return;
  }

  if (isKeyboardMatch(trimmed, "kb_competitors") || trimmed.startsWith("/competitors")) {
    await handleCompetitorsCommand(env, chatId);
    return;
  }

  if (trimmed.startsWith("/add_comp")) {
    await handleAddCompetitorCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/del_comp")) {
    await handleDelCompetitorCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/lang")) {
    await handleLangCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/update_os")) {
    const disp = await dispatchWorkflow(env, UPDATE_WORKFLOW, { filename: "", deploy_worker: true });
    if (!disp.ok) {
      await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⚠️ ${t(lang, "update_failed")}: ${disp.error}`);
      return;
    }
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⬆️ ${t(lang, "update_started")}`);
    return;
  }

  if (isKeyboardMatch(trimmed, "kb_signals") || trimmed.startsWith("/signals")) {
    const cmd = isKeyboardMatch(trimmed, "kb_signals") ? "/signals 3" : trimmed;
    await handleSignalsCommand(env, ctx, chatId, cmd);
    return;
  }

  if (isKeyboardMatch(trimmed, "kb_new")) {
    const active = await getActiveBrand(env);
    const msg = [
      `🎬 <b>${t(lang, "kb_new")}</b> (<code>${escapeHtml(active)}</code>)`,
      "",
      "Send a topic:",
      "<code>/new your topic idea</code>",
    ].join("\n");
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: msg,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [{ text: t(lang, "btn_signals"), callback_data: "discover_signals:3" }],
          [{ text: t(lang, "sys_btn_brands"), callback_data: "open_brand:menu" }],
        ],
      },
    });
    return;
  }

  if (getAllLocaleList("legacy_folders").includes(trimmed)) {
    await sendFoldersMessage(env, chatId);
    return;
  }

  if (trimmed === "/limits" || getAllLocaleList("legacy_limits").includes(trimmed)) {
    const report = await buildLimitsReport(env);
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: report,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [[{ text: "🔄 Refresh", callback_data: "show_limits:refresh" }]],
      },
    });
    return;
  }

  if (trimmed === "/backup" || getAllLocaleList("legacy_backup").includes(trimmed)) {
    const active = await getActiveBrand(env);
    await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand: active,
      topic: "manual_d1_backup",
      voice: env.DEFAULT_VOICE || "Algenib",
      job_id: `bkp_${new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 12)}`,
      mode: "d1_backup",
      tier: "t4",
    });
    await sendText(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      t(lang, "idx_backup_started")
    );
    return;
  }

  if (isKeyboardMatch(trimmed, "kb_vault") || trimmed === "/vault") {
    await sendVaultList(env, chatId);
    return;
  }

  if (trimmed === "/ideas") {
    await sendIdeasList(env, chatId);
    return;
  }

  if (trimmed === "/trash" || getAllLocaleList("legacy_trash").includes(trimmed)) {
    await sendTrashList(env, chatId);
    return;
  }

  if (trimmed.startsWith("/yt_mode")) {
    await handleYtModeCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/tt_mode")) {
    await handleTtModeCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed === "/queue" || trimmed.startsWith("/queue@")) {
    await sendCalendarView(env, chatId, "week");
    return;
  }

  if (trimmed === "/calendar" || trimmed === "/cal") {
    await sendCalendarView(env, chatId, "today");
    return;
  }

  if (trimmed.startsWith("/schedule")) {
    await handleScheduleCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed === "/status" || trimmed === "/morning" || getAllLocaleList("legacy_status").includes(trimmed)) {
    await sendStatusMessage(env, chatId);
    return;
  }

  if (trimmed.startsWith("/fix_voice")) {
    await handleFixVoiceCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/fix_scene")) {
    await handleFixSceneCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/fix")) {
    await handleFixTextCommand(env, chatId, trimmed);
    return;
  }

  if (trimmed.startsWith("/new")) {
    await handleNewCommand(env, ctx, chatId, trimmed);
    return;
  }

  if (await tryHandlePendingManualSchedule(env, chatId, trimmed)) {
    return;
  }

  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: t(lang, "unknown_cmd"),
  });
}

async function handleCallback(env, ctx, callbackQuery, requestUrl = "") {
  const chatId = String(callbackQuery.message?.chat?.id || "");
  if (chatId !== String(env.TELEGRAM_CHAT_ID)) {
    return;
  }

  const data = String(callbackQuery.data || "");
  const colonIdx = data.indexOf(":");
  const action = colonIdx >= 0 ? data.slice(0, colonIdx) : "";
  const jobId = colonIdx >= 0 ? data.slice(colonIdx + 1) : "";
  if (!action || !jobId) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", {
      callback_query_id: callbackQuery.id,
      text: "Invalid button",
    });
    return;
  }

  if (action === "sys_open") {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const msgId = callbackQuery.message?.message_id || null;
    if (jobId === "pub_modes") {
      await sendPublishModesMenu(env, chatId, msgId);
      return;
    } else if (jobId === "back_hub") {
      await sendSystemHub(env, chatId, msgId);
      return;
    }
    const lang = await getUiLang(env);
    if (jobId === "new_help") {
      await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: chatId,
        text: t(lang, "new_usage"),
        parse_mode: "HTML",
      });
    } else if (jobId === "brand") {
      await handleBrandCommand(env, chatId, "/brand");
    } else if (jobId === "sync_brands") {
      await handleSyncBrandsCommand(env, chatId);
    } else if (jobId === "status") {
      await sendStatusMessage(env, chatId);
    } else if (jobId === "yt_mode") {
      await handleYtModeCommand(env, chatId, "/yt_mode", msgId);
    } else if (jobId === "tt_mode") {
      await handleTtModeCommand(env, chatId, "/tt_mode", msgId);
    } else if (jobId === "ig_mode") {
      await handlePlatformModeCommand(env, chatId, "instagram", "", msgId);
    } else if (jobId === "tg_mode") {
      await handlePlatformModeCommand(env, chatId, "telegram", "", msgId);
    } else if (jobId === "th_mode") {
      await handlePlatformModeCommand(env, chatId, "threads", "", msgId);
    } else if (jobId === "x_mode") {
      await handlePlatformModeCommand(env, chatId, "x", "", msgId);
    } else if (jobId === "tiktok") {
      await handleTikTokSetupCommand(env, chatId, requestUrl);
    } else if (jobId === "folders") {
      await sendFoldersMessage(env, chatId);
    } else if (jobId === "trash") {
      await sendTrashList(env, chatId);
    } else if (jobId === "lang") {
      await handleLangCommand(env, chatId, "/lang");
    } else if (jobId === "tg_channel_help") {
      const active = await getActiveBrand(env);
      const tgCfg = await getTelegramChannelConfig(env, active).catch(() => null);
      const curCh = tgCfg?.chat_id ? (tgCfg.username ? `@${tgCfg.username}` : tgCfg.chat_id) : t(lang, "idx_not_linked");
      await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "idx_tg_ch_help", { brand: active, cur: curCh }));
    } else if (jobId === "backup") {
      const active = await getActiveBrand(env);
      await dispatchWorkflow(env, RENDER_WORKFLOW, {
        brand: active,
        topic: "manual_d1_backup",
        voice: env.DEFAULT_VOICE || "Algenib",
        job_id: `bkp_${new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 12)}`,
        mode: "d1_backup",
        tier: "t4",
      });
      await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "idx_backup_started"));
    } else if (jobId === "clean_pitches") {
      const active = await getActiveBrand(env);
      const cleaned = await cleanStalePitches(env, active, { maxAgeHours: 2, includeStuck: true });
      await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "idx_clean_cb_done", { n: cleaned }));
    } else if (jobId === "hide") {
      await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: chatId,
        text: t(lang, "menu_hidden"),
        parse_mode: "HTML",
        reply_markup: { remove_keyboard: true },
      });
    }
    return;
  }

  if (action === "open_brand") {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callbackQuery.id });
    await handleBrandCommand(env, chatId, "/brand");
    return;
  }

  if (await handleBrandCallback(env, chatId, callbackQuery, action, jobId)) {
    return;
  }

  if (action === "strategy_run") {
    const lang = await getUiLang(env);
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callbackQuery.id, text: t(lang, "idx_toast_strat") });
    await handleStrategyCommand(env, chatId);
    return;
  }

  if (action === "breakout_council") {
    const lang = await getUiLang(env);
    const active = await getActiveBrand(env);
    const idxStr = String(jobId || "1").trim();
    const disp = await dispatchWorkflow(env, RENDER_WORKFLOW, {
      brand: active,
      topic: idxStr,
      voice: env.DEFAULT_VOICE || "Algenib",
      job_id: makeJobId(),
      mode: "breakout_council",
      tier: "t4",
    });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callbackQuery.id, text: t(lang, "idx_toast_brk_c", { idx: idxStr }) });
    if (disp.ok) {
      await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "idx_brk_c_sent", { idx: idxStr }));
    } else {
      await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "idx_brk_c_fail", { err: disp.error }));
    }
    return;
  }

  if (action === "breakout_pitch") {
    const lang = await getUiLang(env);
    const active = await getActiveBrand(env);
    const idx = Math.max(1, Number.parseInt(String(jobId || "1"), 10) || 1);
    const brkRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(`breakouts:${active}`).first().catch(() => null);
    let breakouts = [];
    try { if (brkRow?.value) breakouts = JSON.parse(brkRow.value); } catch {}
    const target = Array.isArray(breakouts) ? breakouts[idx - 1] : null;
    if (!target) {
      await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callbackQuery.id, text: t(lang, "idx_toast_brk_miss") });
      return;
    }
    const topicText = target.council_angle
      ? `${target.council_angle}${target.council_hook ? ` (Hook: ${target.council_hook})` : ""}`
      : t(lang, "idx_brk_pitch_topic", { ratio: target.breakout_ratio || "", title: target.title || "" });
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callbackQuery.id, text: t(lang, "idx_toast_brk_p", { idx }) });
    await handleNewCommand(env, ctx, chatId, `/new ${topicText}`);
    return;
  }

  if (action === "radar_pitch") {
    const lang = await getUiLang(env);
    const active = await getActiveBrand(env);
    const idx = Math.max(1, Number.parseInt(String(jobId || "1"), 10) || 1);
    const radRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(`radar_preview:${active}`).first().catch(() => null);
    let items = [];
    try { if (radRow?.value) items = JSON.parse(radRow.value); } catch {}
    const target = Array.isArray(items) ? items[idx - 1] : null;
    if (!target) {
      await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callbackQuery.id, text: t(lang, "idx_toast_rad_miss") });
      return;
    }
    const hookNote = target.hook ? ` (Hook: ${target.hook})` : "";
    const adaptNote = target.adaptation ? ` | Angle: ${target.adaptation}` : "";
    const topicText = `${target.title || ""}${hookNote}${adaptNote}`.trim();
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callbackQuery.id, text: t(lang, "idx_toast_rad_p", { idx }) });
    await handleNewCommand(env, ctx, chatId, `/new ${topicText}`);
    return;
  }

  if (await handleAnalyticsCallback(env, ctx, chatId, callbackQuery, action, jobId)) {
    return;
  }

  if (await handleCompetitorsCallback(env, ctx, chatId, callbackQuery, action, jobId)) {
    return;
  }

  if (await handleLangCallback(env, chatId, callbackQuery, action, jobId)) {
    return;
  }

  if (action === "os_update") {
    const lang = await getUiLang(env);
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callbackQuery.id, text: "⬆️ Updating..." });
    const disp = await dispatchWorkflow(env, UPDATE_WORKFLOW, { filename: "", deploy_worker: true });
    if (!disp.ok) {
      await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⚠️ ${t(lang, "update_failed")}: ${disp.error}`);
      return;
    }
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⬆️ ${t(lang, "update_started")}`);
    return;
  }

  if (action === "discover_signals") {
    await handleSignalsCallback(env, ctx, chatId, callbackQuery, jobId);
    return;
  }

  if (action === "show_limits") {
    await handleLimitsCallback(env, chatId, callbackQuery);
    return;
  }

  if (action === "yt_mode_set") {
    await handleYtModeCallback(env, chatId, callbackQuery, jobId);
    return;
  }

  if (action === "tt_mode_set") {
    await handleTtModeCallback(env, chatId, callbackQuery, jobId);
    return;
  }

  if (action === "plat_mode_set") {
    await handlePlatformModeCallback(env, chatId, callbackQuery, jobId);
    return;
  }

  if (await handleCalendarCallback(env, ctx, chatId, callbackQuery, action, jobId)) {
    return;
  }
  if (action === "queue_view") {
    const lang = await getUiLang(env);
    await tgApi(env.TELEGRAM_BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callbackQuery.id, text: t(lang, "idx_btn_calendar") });
    await sendCalendarView(env, chatId, "week");
    return;
  }
  if (await handleQueueCallback(env, chatId, callbackQuery, action, jobId)) {
    return;
  }
  if (await handleVaultCallback(env, chatId, callbackQuery, action, jobId)) {
    return;
  }

  await handlePitchAndRenderCallback(env, ctx, chatId, callbackQuery, action, jobId);
}

function timingSafeEqualStr(a, b) {
  const sa = String(a || "");
  const sb = String(b || "");
  if (!sa || !sb || sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function isAuthorizedInternal(request, env) {
  const hdr = request.headers.get("X-Worker-Secret") || "";
  return timingSafeEqualStr(hdr, env.WORKER_API_SECRET);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true, service: "media-loop-os-hub", stage: OS_VERSION });
    }

    if (request.method === "POST" && url.pathname === "/api/tiktok/screen") {
      if (!isAuthorizedInternal(request, env)) return new Response(null,{status:403});
      return statsResult(env, await request.json().catch(()=>null));
    }
    if (url.pathname.startsWith("/tt-slides/")) return serveSlide(request, env);
    if (request.method === "POST" && url.pathname === "/api/tiktok/photos") {
      if (!env.WORKER_API_SECRET || !isAuthorizedInternal(request, env)) return new Response(null, {status:403});
      return photoStage(env, await request.json());
    }

    // Public legal & TikTok Login Kit OAuth endpoints
    const ttVerifyMatch = url.pathname.match(/^\/tiktok([A-Za-z0-9]{16,64})\.txt$/);
    if (request.method === "GET" && ttVerifyMatch) {
      const custom = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'tiktok_site_verification'`)
        .first()
        .catch(() => null);
      const body = custom?.value ? String(custom.value).trim() : `tiktok-developers-site-verification=${ttVerifyMatch[1]}`;
      return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }

    if (request.method === "GET" && url.pathname === "/privacy") {
      return servePrivacyPolicy();
    }
    if (request.method === "GET" && url.pathname === "/terms") {
      return serveTermsOfService();
    }
    if (request.method === "GET" && url.pathname === "/auth/tiktok/start") {
      return handleTikTokOAuthStart(request, env);
    }
    if (request.method === "GET" && url.pathname === "/auth/tiktok/callback") {
      return handleTikTokOAuthCallback(request, env);
    }
    if (request.method === "GET" && url.pathname === "/auth/threads/start") {
      return handleThreadsOAuthStart(request, env);
    }
    if (request.method === "GET" && url.pathname === "/auth/threads/callback") {
      return handleThreadsOAuthCallback(request, env);
    }

    // Internal authenticated TikTok & Analytics endpoints for GitHub Actions
    if (request.method === "GET" && url.pathname === "/api/tiktok/token") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const brand = url.searchParams.get("brand") || (await getActiveBrand(env));
      const res = await getFreshTikTokToken(env, brand);
      return Response.json(res);
    }

    if (request.method === "POST" && url.pathname === "/api/tiktok/profile") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json().catch(() => ({}));
      const brand = body.brand_slug || (await getActiveBrand(env));
      const res = await updateTikTokProfileStats(env, brand, body.profile || {});
      return Response.json(res);
    }

    if (request.method === "GET" && url.pathname === "/api/settings/youtube_privacy") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const ytMode = await getYoutubePrivacy(env);
      return Response.json({ ok: true, youtube_privacy: ytMode });
    }

    if (request.method === "GET" && url.pathname === "/api/settings/tiktok_mode") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const ttMode = await getTikTokPublishMode(env);
      return Response.json({ ok: true, tiktok_mode: ttMode });
    }

    if (request.method === "GET" && url.pathname === "/api/settings/telegram_mode") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const tgMode = await getPlatformPublishMode(env, "telegram");
      return Response.json({ ok: true, telegram_mode: tgMode });
    }

    if (request.method === "GET" && url.pathname === "/api/settings/threads_mode") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const thMode = await getPlatformPublishMode(env, "threads");
      return Response.json({ ok: true, threads_mode: thMode });
    }

    if (request.method === "GET" && url.pathname === "/api/settings/instagram_mode") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const igMode = await getPlatformPublishMode(env, "instagram");
      return Response.json({ ok: true, instagram_mode: igMode });
    }

    if (request.method === "POST" && url.pathname === "/api/instagram/publish") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json().catch(() => ({}));
      const brand = String(body.brand_slug || (await getActiveBrand(env))).trim();
      const res = await publishInstagramMedia(env, brand, {
        format: String(body.format || "reels"),
        mediaUrl: String(body.media_url || ""),
        mediaUrls: Array.isArray(body.media_urls) ? body.media_urls : [],
        caption: String(body.caption || ""),
        isVideo: Boolean(body.is_video),
        asyncContainer: Boolean(body.async_container),
        isAiGenerated: Boolean(body.is_ai_generated),
        coverUrl: String(body.cover_url || ""),
        thumbOffset: body.thumb_offset !== undefined && body.thumb_offset !== null ? Number(body.thumb_offset) : null,
      });
      return Response.json(res, { status: res.ok ? 200 : 400 });
    }

    if (request.method === "POST" && url.pathname === "/api/instagram/finish") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json().catch(() => ({}));
      const brand = String(body.brand_slug || (await getActiveBrand(env))).trim();
      const res = await finishInstagramContainer(env, brand, String(body.container_id || ""));
      return Response.json(res, { status: res.ok ? 200 : 400 });
    }

    if (request.method === "POST" && url.pathname === "/api/threads/publish") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json().catch(() => ({}));
      const brand = String(body.brand_slug || (await getActiveBrand(env))).trim();
      const res = await publishThreadsPost(env, brand, {
        text: String(body.text || ""),
        imageUrl: String(body.image_url || ""),
        imageUrls: Array.isArray(body.image_urls) ? body.image_urls : [],
      });
      return Response.json(res, { status: res.ok ? 200 : 400 });
    }

    if (request.method === "GET" && url.pathname === "/api/backup/export") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const allTables = [
        "brands", "jobs", "approvals", "interruptions",
        "analytics_daily", "analytics_videos", "tiktok_accounts",
        "competitors", "competitor_outliers", "morning_pages",
        "settings", "calendar_slots", "tt_screen_history",
      ];
      const reqTable = String(url.searchParams.get("table") || "").trim();
      if (reqTable && !allTables.includes(reqTable)) {
        return Response.json({ ok: false, error: "invalid_table" }, { status: 400 });
      }
      const tables = reqTable ? [reqTable] : allTables;
      const tableCounts = {};
      const rowLimit = Math.max(1, Math.min(2000, Number(url.searchParams.get("limit")) || 2000));
      const rowOffset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
      const dump = {};
      let totalRows = 0;
      for (const tbl of tables) {
        try {
          const res = await env.DB.prepare(`SELECT * FROM ${tbl} ORDER BY rowid LIMIT ? OFFSET ?`).bind(rowLimit, rowOffset).all();
          const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${tbl}`).first();
          if (!Array.isArray(res?.results) || !Number.isSafeInteger(count?.n)) throw new Error("export_failed");
          tableCounts[tbl] = count.n;
          let rows = res.results;
          if (tbl === "jobs") {
            rows = rows.map((r) => (r && r.video_meta_json ? { ...r, video_meta_json: stripPreviewThumbB64(r.video_meta_json) } : r));
          } else if (tbl === "tiktok_accounts") {
            rows = rows.map((r) => ({
              ...r,
              access_token: r.access_token ? "[REDACTED_IN_BACKUP]" : "",
              refresh_token: r.refresh_token ? "[REDACTED_IN_BACKUP]" : "",
            }));
          } else if (tbl === "settings") {
            rows = rows.map((r) => {
              const k = String(r.key || "").toLowerCase();
              if (/api[_-]?key|password|credential|private[_-]?key/i.test(k) || k.includes("token") || k.includes("secret") || k.includes("oauth") || k.includes("ig_config") || k.includes("threads_config")) {
                return { ...r, value: "[REDACTED_IN_BACKUP]" };
              }
              return r;
            });
          }
          dump[tbl] = rows;
          totalRows += rows.length;
        } catch (err) {
          return Response.json({ ok: false, table: tbl, error: "export_failed" }, { status: 503 });
        }
      }
      return Response.json({
        ok: true,
        version: `v${OS_VERSION}`,
        exported_at: new Date().toISOString(),
        total_rows: totalRows,
        table_counts: tableCounts,
        tables: dump,
      });
    }

    if (request.method === "GET" && url.pathname === "/api/brands") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const active = await getActiveBrand(env);
      const brands = await listBrands(env);
      return Response.json({ ok: true, active_brand: active, brands });
    }

    if (request.method === "POST" && url.pathname === "/api/brands/sync") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json().catch(() => ({}));
      const count = await upsertSyncedBrands(env, body.brands || []);
      return Response.json({ ok: true, synced: count });
    }

    if (request.method === "GET" && url.pathname === "/api/strategy/context") {
      if (!isAuthorizedInternal(request, env)) return new Response("Unauthorized", { status: 401 });
      const brandSlug = String(url.searchParams.get("brand") || (await getActiveBrand(env))).trim();
      const brand = await getBrandProfile(env, brandSlug);
      const vidsRes = await env.DB.prepare(
        `WITH ranked AS (
           SELECT platform, video_id, title, url, published_at, updated_at, duration_sec, tier, source,
                  views, likes, comments, shares, saves, avg_watch_sec, full_watch_rate,
                  ROW_NUMBER() OVER (ORDER BY views DESC, id DESC) AS by_views,
                  ROW_NUMBER() OVER (PARTITION BY platform ORDER BY
                    COALESCE(NULLIF(published_at,''), updated_at) DESC, id DESC) AS by_date
           FROM analytics_videos WHERE brand_slug = ?
         )
         SELECT * FROM ranked WHERE by_views <= 60 OR by_date <= 20 ORDER BY by_views`
      ).bind(brandSlug).all();
      const audRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(`audience_profile:${brandSlug}`).first().catch(() => null);
      const outRes = await env.DB.prepare(
        `SELECT handle, title, url, views, median_views, outlier_score, analysis_json
         FROM competitor_outliers WHERE brand_slug = ? ORDER BY outlier_score DESC LIMIT 12`
      ).bind(brandSlug).all().catch(() => ({ results: [] }));
      const brkRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(`breakouts:${brandSlug}`).first().catch(() => null);
      const prevStratRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(`weekly_strategy:${brandSlug}`).first().catch(() => null);
      const jobsRes = await env.DB.prepare(
        `SELECT job_id, topic, status, script_json, created_at FROM jobs WHERE brand_slug = ? AND status NOT IN ('archived', 'rejected') ORDER BY created_at DESC LIMIT 30`
      ).bind(brandSlug).all().catch(() => ({ results: [] }));
      let audience_profile = {};
      let breakouts = [];
      let previous_strategy = {};
      try { if (audRow?.value) audience_profile = JSON.parse(audRow.value); } catch {}
      try { if (brkRow?.value) breakouts = JSON.parse(brkRow.value); } catch {}
      try { if (prevStratRow?.value) previous_strategy = JSON.parse(prevStratRow.value); } catch {}
      return Response.json({
        ok: true,
        brand,
        videos: await withScriptOpenings(env, brandSlug, vidsRes?.results || []),
        audience_profile,
        competitor_outliers: outRes?.results || [],
        breakouts,
        previous_strategy,
        recent_jobs: jobsRes?.results || [],
      });
    }

    if (request.method === "POST" && url.pathname === "/api/strategy/save") {
      if (!isAuthorizedInternal(request, env)) return new Response("Unauthorized", { status: 401 });
      const body = await request.json().catch(() => ({}));
      const brandSlug = String(body.brand_slug || (await getActiveBrand(env))).trim();
      if (body.strategy && typeof body.strategy === "object") {
        await env.DB.prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
        ).bind(`weekly_strategy:${brandSlug}`, JSON.stringify(body.strategy)).run();
      }
      if (Array.isArray(body.breakouts)) {
        await env.DB.prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
        ).bind(`breakouts:${brandSlug}`, JSON.stringify(body.breakouts)).run();
      }
      return Response.json({ ok: true });
    }

    if (request.method === "POST" && url.pathname === "/api/analytics/sync") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json().catch(() => ({}));
      const res = await upsertAnalytics(env, body);
      return Response.json(res);
    }

    if (request.method === "GET" && url.pathname === "/api/analytics/videos") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const brand = url.searchParams.get("brand") || (await getActiveBrand(env));
      const platform = url.searchParams.get("platform") || "";
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 120));
      try {
        const videos = await getTopAnalyticsVideos(env, brand, limit, platform, true);
        return Response.json({ ok: true, brand_slug: brand, videos });
      } catch {
        return Response.json({ ok: false, error: "Analytics unavailable" }, { status: 503 });
      }
    }

    if (request.method === "GET" && url.pathname === "/api/competitors") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const brand = url.searchParams.get("brand") || (await getActiveBrand(env));
      const competitors = await listCompetitors(env, brand);
      return Response.json({ ok: true, brand_slug: brand, ui_lang: await getUiLang(env), competitors });
    }

    if (request.method === "POST" && url.pathname === "/api/competitors/sync") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json().catch(() => ({}));
      const res = await upsertCompetitorScan(env, body);
      return Response.json(res);
    }

    if (request.method === "GET" && url.pathname === "/api/analytics/top") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const brand = url.searchParams.get("brand") || (await getActiveBrand(env));
      const videos = await getTopAnalyticsVideos(env, brand, 15);
      return Response.json({ ok: true, brand_slug: brand, videos });
    }

    const brandMatch = url.pathname.match(/^\/api\/brands\/([a-zA-Z0-9_-]+)$/);
    if (brandMatch && request.method === "GET") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const profile = await getBrandProfile(env, brandMatch[1]);
      let council_directives = [];
      try {
        const stratRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
          .bind(`weekly_strategy:${brandMatch[1]}`)
          .first();
        if (stratRow?.value) {
          const strat = JSON.parse(stratRow.value);
          if (Array.isArray(strat?.next_week_directives)) {
            council_directives = strat.next_week_directives
              .map((d) => String(d || "").trim())
              .filter(Boolean)
              .slice(0, 5);
          }
        }
      } catch {}
      return Response.json({
        ok: true,
        ui_lang: await getUiLang(env),
        brand: { ...profile, council_directives },
      });
    }

    if (url.pathname === "/api/jobs/register" && request.method === "POST") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json().catch(() => ({}));
      if (!String(body?.job_id || "").trim()) {
        return Response.json({ ok: false, error: "Missing required job_id" }, { status: 400 });
      }
      await env.DB.prepare(
        `INSERT INTO jobs (job_id, brand_slug, topic, voice, status, telegram_message_id, script_json, video_meta_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(job_id) DO UPDATE SET
           status = excluded.status,
           telegram_message_id = excluded.telegram_message_id,
           script_json = excluded.script_json,
           video_meta_json = excluded.video_meta_json,
           updated_at = datetime('now')`
      )
        .bind(
          body.job_id,
          body.brand_slug || (await getActiveBrand(env)),
          body.topic || "",
          body.voice || "Algenib",
          body.status || "pending_approval",
          body.telegram_message_id || null,
          JSON.stringify(body.script || {}),
          JSON.stringify(stripPreviewThumbB64(body.video_meta) || {})
        )
        .run();
      return Response.json({ ok: true, job_id: body.job_id });
    }

    const production = url.pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/production$/);
    if (production && request.method === "POST") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", {status:403});
      const b = await request.json().catch(()=>null);
      const conflict = () => Response.json({ok:false},{status:409});
      if (!b?.brand || !/^[a-f0-9]{32}$/.test(b.run||"")) return conflict();
      const j = await env.DB.prepare("SELECT * FROM jobs WHERE job_id=? AND brand_slug=?")
        .bind(production[1],b.brand).first();
      if (!j || !["queued","pending_pitch","signal_pitch","waiting_flow_assets","idea"].includes(j.status)) return conflict();
      const m = JSON.parse(j.video_meta_json || "{}") || {};
      let cp = m._stage1, status = "queued", script = j.script_json, meta = m, mid = j.telegram_message_id;
      if (b.step === "start") {
        if (!["render","full","t4_kit","t5_kit","t4_assemble","t5_assemble"].includes(b.mode) ||
            !/^(t[12](_1)?|t[345])$/.test(b.tier) || b.updated !== j.updated_at ||
            b.expected_meta !== j.video_meta_json || b.expected_script !== j.script_json) return conflict();
        if (cp && (!cp.ticket || cp.ticket !== b.ticket || cp.mode!==b.mode || cp.tier!==b.tier)) return conflict();
        if (!cp && b.ticket) return conflict();
        cp = m._stage1 = {...cp,run:b.run,mode:b.mode,tier:b.tier,step:cp?.media?"preview":cp?.audio?"render":cp?.script?"script":"start",failed:false,ticket:null};
        m.tier=b.tier;
        delete m.dispatch_uncertain;
      } else {
        if (j.status!=="queued" || !cp || cp.run!==b.run || cp.ticket || cp.failed) return conflict();
        if (b.step==="finish") {
          if (!Number.isSafeInteger(b.mid) || b.mid<=0 || !cp.media) return conflict();
          mid=b.mid;
          status=cp.mode.endsWith("_kit")?"waiting_flow_assets":"pending_approval";
          meta=cp.media;
        } else if (b.step==="failed") {
          cp.failed=true;
        } else {
          if (!["script","voice","render","upload","preview"].includes(b.step)) return conflict();
          cp.step=b.step;
          if (b.script && b.step==="script") {script=JSON.stringify(b.script);cp.script=true;}
          if (b.audio?.id && b.step==="render") cp.audio=b.audio;
          if (b.media && b.step==="preview") cp.media=stripPreviewThumbB64(b.media);
        }
      }
      const change=await env.DB.prepare(`UPDATE jobs SET status=?,script_json=?,video_meta_json=?,telegram_message_id=?,updated_at=datetime('now')
        WHERE job_id=? AND brand_slug=? AND status=? AND video_meta_json IS ? AND script_json IS ? AND updated_at=?`)
        .bind(status,script,JSON.stringify(meta),mid,j.job_id,j.brand_slug,j.status,j.video_meta_json,j.script_json,j.updated_at).run();
      return change.meta?.changes===1 ? Response.json({ok:true,job_id:j.job_id}) : conflict();
    }

    const reviewMatch = url.pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/preview-review$/);
    if (reviewMatch && request.method === "POST") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json().catch(() => null);
      if (!body?.brand_slug || body.review?.score == null ||
          !Object.hasOwn(body, "expected_script") || !Object.hasOwn(body, "expected_meta")) {
        return Response.json({ ok: false }, { status: 400 });
      }
      // Never replay the job snapshot after an asynchronous review.
      const saved = await env.DB.prepare(
        `UPDATE jobs SET video_meta_json = json_set(COALESCE(NULLIF(video_meta_json, ''), '{}'),
           '$.preview_review', json(?)), updated_at = datetime('now')
         WHERE job_id = ? AND brand_slug = ? AND script_json IS ? AND video_meta_json IS ?
           AND status NOT IN ('archived','deleted')`
      ).bind(JSON.stringify(body.review), reviewMatch[1], body.brand_slug,
             body.expected_script, body.expected_meta).run();
      if (saved.meta?.changes !== 1) return Response.json({ ok: false }, { status: 409 });
      return Response.json({ ok: true, job_id: reviewMatch[1] });
    }

    const jobMatch = url.pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)$/);
    if (jobMatch && request.method === "GET") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const row = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobMatch[1]).first();
      if (!row) return new Response("Not Found", { status: 404 });
      return Response.json({...row,production_protocol:1});
    }

    const statusMatch = url.pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/status$/);
    if (statusMatch && request.method === "POST") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json().catch(() => ({}));
      const nextStatus = String(body.status || "").trim().toLowerCase();
      const allowedJobStatuses = new Set([
        "queued", "pitch_ready", "pending_approval", "approved", "vaulted", "scheduled",
        "publishing", "published", "manual_required", "partial_error", "failed", "archived", "deleted", "skipped",
      ]);
      if (!nextStatus || !allowedJobStatuses.has(nextStatus)) {
        return Response.json({ ok: false, error: "valid status is required" }, { status: 400 });
      }
      const targetJobId = statusMatch[1];
      // Stage 2 reports one platform at a time. Update receipts and the job
      // together so a late platform result cannot close an unfinished job.
      const external = body.external_ids && typeof body.external_ids === "object" && !Array.isArray(body.external_ids)
        ? body.external_ids : {};
      const patch = {};
      if (Object.keys(external).length) {
        patch.publish_receipts = { ...external, updated_at: new Date().toISOString() };
        for (const key of ["youtube_video_id", "youtube_url", "tiktok_publish_id", "instagram_media_id", "threads_post_id", "telegram_message_id"]) {
          if (external[key]) patch[key] = String(external[key]);
        }
      }
      const updated = await env.DB.prepare(
        `UPDATE jobs SET status = CASE
           WHEN ?1 IN ('scheduled','vaulted','published') AND EXISTS (
             SELECT 1 FROM calendar_slots WHERE job_id = jobs.job_id
              AND status IN ('draft','ready','publishing','dispatched')
           ) THEN 'scheduled'
           WHEN ?1 IN ('scheduled','vaulted') AND EXISTS (
             SELECT 1 FROM calendar_slots WHERE job_id = jobs.job_id AND status = 'published'
           ) THEN 'published'
           ELSE ?1 END,
         video_meta_json = CASE WHEN ?2 IS NULL THEN video_meta_json
           ELSE json_patch(COALESCE(NULLIF(video_meta_json,''),'{}'), ?2) END,
         updated_at = datetime('now')
         WHERE job_id = ?3 RETURNING status`
      ).bind(nextStatus, patch.publish_receipts ? JSON.stringify(patch) : null, targetJobId).first();
      if (!updated) return Response.json({ ok: false, error: "job_not_found" }, { status: 404 });
      return Response.json({ ok: true, status: updated.status, changes: 1 });
    }

    if (request.method === "POST" && url.pathname === "/api/interruptions") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json().catch(() => ({}));
      const reason = String(body.reason || "").trim();
      if (!reason) return Response.json({ ok: false, error: "reason_required" }, { status: 400 });
      const brandSlug = String(body.brand_slug || (await getActiveBrand(env).catch(() => "default")) || "default").trim();
      const recorded = await recordInterruption(env, {
        brandSlug,
        jobId: body.job_id ? String(body.job_id).trim() : null,
        ruleNumber: Number(body.rule_number || 6),
        reason,
      });
      return Response.json({ ok: recorded }, { status: recorded ? 200 : 500 });
    }

    if (request.method === "POST" && url.pathname === "/api/calendar/slots/claim-run") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", {status:403});
      return Response.json(await claimCalendarRun(env, await request.json()));
    }

    if (request.method === "POST" && url.pathname === "/api/calendar/slots/finalize-by-job") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json().catch(() => ({}));
      const fin = await finalizeCalendarSlotResult(env, {
        slotId: String(body.slot_id || ""),
        jobId: String(body.job_id || ""),
        platform: String(body.platform || ""),
        status: String(body.status || ""),
        externalId: String(body.external_id || ""),
        externalUrl: String(body.external_url || ""),
        receipt: body.receipt || null,
        error: String(body.error || ""),
      });
      return Response.json(fin, { status: fin.ok ? 200 : 404 });
    }

    const slotResMatch = url.pathname.match(/^\/api\/calendar\/slots\/([a-zA-Z0-9_-]+)\/result$/);
    if (slotResMatch && request.method === "POST") {
      if (!isAuthorizedInternal(request, env)) return new Response("Forbidden", { status: 403 });
      const body = await request.json().catch(() => ({}));
      const fin = await finalizeCalendarSlotResult(env, {
        slotId: slotResMatch[1],
        jobId: String(body.job_id || ""),
        platform: String(body.platform || ""),
        status: String(body.status || ""),
        externalId: String(body.external_id || ""),
        externalUrl: String(body.external_url || ""),
        receipt: body.receipt || null,
        error: String(body.error || ""),
      });
      return Response.json(fin, { status: fin.ok ? 200 : 404 });
    }

    if (request.method === "POST" && url.pathname === "/telegram/webhook") {
      const secretHeader = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
      if (!timingSafeEqualStr(secretHeader, env.TELEGRAM_WEBHOOK_SECRET)) {
        return new Response("Forbidden", { status: 403 });
      }

      const update = await request.json().catch(() => null);
      if (!update) return Response.json({ ok: true });

      const updId = Number(update.update_id);
      if (Number.isInteger(updId) && updId > 0) {
        try {
          await env.DB.prepare(
            `CREATE TABLE IF NOT EXISTS webhook_dedup (update_id INTEGER PRIMARY KEY, received_at TEXT NOT NULL DEFAULT (datetime('now')))`
          ).run();
          const dedupIns = await env.DB.prepare(
            `INSERT OR IGNORE INTO webhook_dedup (update_id) VALUES (?)`
          ).bind(updId).run();
          if (dedupIns?.meta && dedupIns.meta.changes === 0) {
            return Response.json({ ok: true, dedup: true });
          }
          if (updId % 50 === 0) {
            await env.DB.prepare(`DELETE FROM webhook_dedup WHERE received_at < datetime('now', '-7 days')`).run().catch(() => {});
          }
        } catch {}
      }

      const cb = update.callback_query;
      const message = cb?.message || update.message;
      const actor = cb?.from || message?.from;
      if (message?.chat?.type === "private" && !actor?.is_bot && actor?.id &&
          String(actor.id) === String(env.TELEGRAM_CHAT_ID) && actor.id === message.chat.id) {
        if (cb?.data?.startsWith("tts:")) {
          await tgApi(env.TELEGRAM_BOT_TOKEN,"answerCallbackQuery",{callback_query_id:cb.id}).catch(()=>{});
          await statsAction(env,cb.data.slice(4));
          return Response.json({ok:true});
        }
        if (!cb && /^\/ttstats(?:@\w+)?(?:\s+\d{1,25})?$/.test(message.text?.trim() || "")) {
          const id = message.text.trim().split(/\s+/)[1];
          await statsAction(env,id?"pick"+id:"list0");
          return Response.json({ok:true});
        }
        if (!cb && (message.photo || message.document) && message.reply_to_message) {
          await statsImage(env,message);
          return Response.json({ok:true});
        }
      }
      if (update.callback_query) {
        await handleCallback(env, ctx, update.callback_query, request.url);
        return Response.json({ ok: true });
      }

      const chatId = String(update.message?.chat?.id || "");
      if (chatId && chatId === String(env.TELEGRAM_CHAT_ID)) {
        if (update.message?.text) {
          await handleCommand(env, ctx, chatId, update.message.text, request.url);
        }
      }
      return Response.json({ ok: true });
    }

    return new Response("Not Found", { status: 404 });
  },

  async scheduled(event, env) {
    const cron = String(event?.cron || "");
    const notifyCronError = async (phase, err) => {
      const msg = String(err?.message || err || "unknown error").slice(0, 180);
      console.error(`[cron:${phase}]`, msg);
      await recordInterruption(env, { brandSlug: "default", ruleNumber: 6, reason: `cron:${phase}: ${msg}` });
      if (!env?.TELEGRAM_BOT_TOKEN || !env?.TELEGRAM_CHAT_ID) return;
      try {
        const hourSlot = new Date().toISOString().slice(0, 13);
        const key = `cron_err_${phase}`;
        const prev = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(key).first();
        if (prev?.value === hourSlot) return;
        await env.DB.prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
        ).bind(key, hourSlot).run();
        const uiLang = await getUiLang(env);
        await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
          chat_id: env.TELEGRAM_CHAT_ID,
          text: t(uiLang, "idx_cron_err", { phase: escapeHtml(phase), msg: escapeHtml(msg) }),
          parse_mode: "HTML",
        });
      } catch {}
    };

    // Phase 1A (04:30 UTC): Own-channel analytics sync + dispatch YT/TT analytics FIRST (10 min before strategy)
    if (cron === "30 4 * * *") {
      try {
        const active = await getActiveBrand(env);
        const now = new Date();
        await Promise.all([
          cleanScreens(env).catch((e) => notifyCronError("screen_cleanup", e)),
          syncTelegramAnalytics(env, active).catch((e) => notifyCronError("sync_tg", e)),
          syncInstagramAnalytics(env, active).catch((e) => notifyCronError("sync_ig", e)),
          syncThreadsAnalytics(env, active).catch((e) => notifyCronError("sync_threads", e)),
          syncXAnalytics(env, active).catch((e) => notifyCronError("sync_x", e)),
          dispatchWorkflow(env, RENDER_WORKFLOW, {
            brand: active,
            topic: "sync_analytics_cron",
            voice: env.DEFAULT_VOICE || "Algenib",
            job_id: `cron_${now.toISOString().replace(/[^0-9]/g, "").slice(0, 12)}`,
            mode: "sync_analytics",
            tier: "t4",
          }).catch((e) => notifyCronError("dispatch_analytics", e)),
        ]);
      } catch (err) {
        await notifyCronError("phase1a_analytics", err);
      }
      return;
    }

    // Phase 1B (04:40 UTC): Competitor radar + bi-weekly AI Council strategy (Mon/Thu, after fresh analytics) + Sunday D1 backup
    if (cron === "40 4 * * *") {
      try {
        const active = await getActiveBrand(env);
        const now = new Date();
        await Promise.all([
          scanTelegramCompetitors(env, active).catch((e) => notifyCronError("scan_tg_comp", e)),
          scanThreadsTrendsAndCompetitors(env, active).catch((e) => notifyCronError("scan_th_comp", e)),
        ]);
        const utcDay = now.getUTCDay();
        if (utcDay === 1 || utcDay === 4) {
          await dispatchWorkflow(env, RENDER_WORKFLOW, {
            brand: active,
            topic: "weekly_strategy_cron",
            voice: env.DEFAULT_VOICE || "Algenib",
            job_id: makeJobId(),
            mode: "weekly_strategy",
            tier: "t4",
          }).catch((e) => notifyCronError("dispatch_strategy", e));
        }
        if (utcDay === 0) {
          await dispatchWorkflow(env, RENDER_WORKFLOW, {
            brand: active,
            topic: "weekly_d1_backup",
            voice: env.DEFAULT_VOICE || "Algenib",
            job_id: `bkp_${now.toISOString().replace(/[^0-9]/g, "").slice(0, 12)}`,
            mode: "d1_backup",
            tier: "t4",
          }).catch((e) => notifyCronError("dispatch_d1_backup", e));
        }
      } catch (err) {
        await notifyCronError("phase1b_radar", err);
      }
      return;
    }

    // Phase 2 (05:00 UTC / 07:00 Kyiv EET): Weekly Playbook/Adaptive Timing + Morning Page + Health Alerts
    if (cron === "0 5 * * *") {
      try {
        await deliverMorningBriefing(env, { runWeekly: new Date().getUTCDay() === 1 });
      } catch (err) {
        await notifyCronError("morning_briefing", err);
      }
      try {
        const active = await getActiveBrand(env);
        await checkSystemHealthAlerts(env, active);
      } catch (err) {
        console.error("[cron] checkSystemHealthAlerts error:", String(err));
      }
      return;
    }

    // Every 5 minutes (*/5 * * * *): Vault scheduled publications + Calendar reminders + Morning Briefing self-healing catch-up
    try {
      const kyivNow = getKyivDateParts(new Date());
      if (kyivNow.hour >= 7 && kyivNow.hour < 14 && kyivNow.minute % 30 < 5) {
        await deliverMorningBriefing(env, { runWeekly: new Date().getUTCDay() === 1 });
      }
    } catch (err) {
      await notifyCronError("morning_catchup", err);
    }
    try {
      await runScheduledPublications(env);
    } catch (err) {
      await notifyCronError("vault_publish", err);
    }
    try {
      await runCalendarReminders(env);
    } catch (err) {
      await notifyCronError("calendar_reminders", err);
    }
    try {
      await checkProduction(env);
    } catch(err) {
      await notifyCronError("production_check", err);
    }
  },
};
