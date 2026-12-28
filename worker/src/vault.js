import { bindScheduledJobToCalendar, ensureCalendarTables, getJobCrossPostLine, sendCalendarView } from "./calendar.js";
/**
 * MediaLoop OS — Vault, Trash, Scheduler & Zero-Waste Repair Commands
 */

import {
  PUBLISH_WORKFLOW,
  RENDER_WORKFLOW,
  dispatchWorkflow,
  escapeHtml,
  formatKyivFromIso,
  getKyivDateParts,
  kyivLocalToUtcIso,
  nowIso,
  sendText,
  tgApi,
} from "./telegram.js";
import { getActiveBrand } from "./brands.js";
import { getScheduledJobsForBrand, pickBestSlotForJob, resolveBrandScheduleConfig, toUtcIsoFromLocal } from "./queue.js";
import { getTikTokPublishMode, getYoutubePrivacy } from "./reports.js";
import { getUiLang, t } from "./i18n.js";

function shortBtnTitle(raw, maxLen = 28) {
  const s = String(raw || "").replace(/\s+/g, " ").trim();
  return s.length <= maxLen ? s : `${s.slice(0, maxLen - 1)}…`;
}

function prettyTier(tier) {
  return String(tier || "t4").toUpperCase().replace("_", ".");
}

function tierEmoji(tier) {
  const tr = String(tier || "t4").toLowerCase();
  if (tr === "t2" || tr === "t2_1") return "🎠";
  if (tr === "t1" || tr === "t1_1") return "🖼";
  if (tr === "t5") return "🔥";
  return "🎬";
}

function resolveNoMusicUrl(meta) {
  if (!meta || typeof meta !== "object") return "";
  const direct = String(meta.tiktok_drive_url || meta.nomusic_url || "").trim();
  if (direct) return direct;
  const tid = String(meta.tiktok_file_id || meta.tiktok_drive_file_id || "").trim();
  return tid ? `https://drive.google.com/file/d/${tid}/view` : "";
}

function driveLinkLabel(tier, lang = "en") {
  const tr = String(tier || "t4").toLowerCase();
  if (tr === "t2" || tr === "t2_1") return t(lang, "v_drive_carousel");
  if (tr === "t1" || tr === "t1_1") return t(lang, "v_drive_card");
  return t(lang, "v_drive_video");
}

export async function sendIdeasList(env, chatId, editMsgId = null) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  const brandSlug = await getActiveBrand(env);
  const rows = await env.DB.prepare(
    `SELECT * FROM jobs WHERE status = 'idea' AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '') ORDER BY updated_at DESC LIMIT 12`
  ).bind(brandSlug).all();
  const list = rows?.results || [];
  if (!list.length) {
    const text = t(lang, "v_ideas_empty");
    const kb = { inline_keyboard: [[{ text: t(lang, "v_btn_back_vault"), callback_data: "vault_home:open" }]] };
    const method = editMsgId ? "editMessageText" : "sendMessage";
    await tgApi(token, method, { chat_id: chatId, ...(editMsgId ? { message_id: editMsgId } : {}), text, parse_mode: "HTML", reply_markup: kb });
    return;
  }

  const lines = [t(lang, "v_ideas_hdr", { n: list.length })];
  const kb = [];
  list.forEach((j, idx) => {
    let sc = {};
    try { sc = JSON.parse(j.script_json || "{}"); } catch {}
    const title = String(sc.title || j.topic || j.job_id).trim();
    lines.push(`${idx + 1}. ${escapeHtml(shortBtnTitle(title, 54))}`);
    kb.push([{ text: `${idx + 1}. 💡 ${shortBtnTitle(title, 30)}`, callback_data: `idea_open:${j.job_id}` }]);
  });
  kb.push([{ text: t(lang, "v_btn_back_vault"), callback_data: "vault_home:open" }]);
  const method = editMsgId ? "editMessageText" : "sendMessage";
  await tgApi(token, method, {
    chat_id: chatId,
    ...(editMsgId ? { message_id: editMsgId } : {}),
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: kb },
  });
}

async function sendSingleIdeaCard(env, chatId, jobId) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  const j = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
  if (!j) {
    await sendText(token, chatId, t(lang, "v_idea_missing"));
    return;
  }
  let script = {};
  try { script = JSON.parse(j.script_json || "{}"); } catch {}
  const title = script.title || j.topic || j.job_id;
  const hook = script.hook ? `\n🎣 ${script.hook}` : "";
  const summary = script.pitch_summary ? `\n📌 ${script.pitch_summary}` : "";
  await tgApi(token, "sendMessage", {
    chat_id: chatId,
    text: `💡 ${title}${summary}${hook}`,
    reply_markup: {
      inline_keyboard: [
        [
          { text: t(lang, "v_btn_t1"), callback_data: `tier_t1:${j.job_id}` },
          { text: t(lang, "v_btn_t1_1"), callback_data: `tier_t1_1:${j.job_id}` },
        ],
        [
          { text: t(lang, "v_btn_t2"), callback_data: `tier_t2:${j.job_id}` },
          { text: t(lang, "v_btn_t2_1"), callback_data: `tier_t2_1:${j.job_id}` },
        ],
        [
          { text: t(lang, "v_btn_t3"), callback_data: `tier_t3:${j.job_id}` },
          { text: t(lang, "v_btn_t4"), callback_data: `tier_t4:${j.job_id}` },
          { text: t(lang, "v_btn_t5_short"), callback_data: `tier_t5:${j.job_id}` },
        ],
        [
          { text: t(lang, "v_btn_delete"), callback_data: `idea_del:${j.job_id}` },
          { text: t(lang, "v_btn_back_ideas"), callback_data: "open_ideas:list" },
        ],
      ],
    },
  });
}

async function sendVaultCard(env, chatId, job, captionHtml, replyMarkup) {
  const token = env.TELEGRAM_BOT_TOKEN;
  let meta = {};
  try { meta = JSON.parse(job.video_meta_json || "{}"); } catch {}

  if (meta.preview_photo_file_id) {
    const res = await tgApi(token, "sendPhoto", {
      chat_id: chatId,
      photo: meta.preview_photo_file_id,
      caption: captionHtml,
      parse_mode: "HTML",
      reply_markup: replyMarkup,
    });
    if (res && res.ok) return;
  }

  if (meta.preview_thumb_b64) {
    try {
      const binStr = atob(meta.preview_thumb_b64);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
      const fd = new FormData();
      fd.append("chat_id", String(chatId));
      fd.append("caption", captionHtml);
      fd.append("parse_mode", "HTML");
      fd.append("reply_markup", JSON.stringify(replyMarkup));
      fd.append("photo", new Blob([bytes], { type: "image/jpeg" }), "preview.jpg");
      const resp = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
        method: "POST",
        body: fd,
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.ok) {
        const photos = data.result?.photo || [];
        if (photos.length) {
          meta.preview_photo_file_id = photos[photos.length - 1].file_id;
          delete meta.preview_thumb_b64;
          await env.DB.prepare(`UPDATE jobs SET video_meta_json = ? WHERE job_id = ?`)
            .bind(JSON.stringify(meta), job.job_id)
            .run();
        }
        return;
      }
    } catch (err) {
      console.error("[vault] sendPhoto multipart fallback:", String(err));
    }
  }

  await tgApi(token, "sendMessage", {
    chat_id: chatId,
    text: captionHtml,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: replyMarkup,
  });
}

export async function sendVaultList(env, chatId, editMsgId = null) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  await ensureCalendarTables(env).catch(() => {});
  await env.DB.prepare(
    `UPDATE jobs SET status = 'published', updated_at = datetime('now')
     WHERE status IN ('vaulted', 'scheduled')
     AND EXISTS (SELECT 1 FROM calendar_slots cs WHERE cs.job_id = jobs.job_id AND cs.status = 'published')
     AND NOT EXISTS (SELECT 1 FROM calendar_slots cs WHERE cs.job_id = jobs.job_id AND cs.status IN ('ready', 'draft', 'publishing', 'dispatched'))`
  ).run().catch(() => {});

  const brandSlug = await getActiveBrand(env);
  const cutoffIso = new Date(Date.now() - 15 * 60_000).toISOString();
  const [calRow, newRow, ideaRow, archRow] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM calendar_slots WHERE status = 'ready' AND scheduled_utc >= ? AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '')`
    ).bind(cutoffIso, brandSlug).first().catch(() => ({ cnt: 0 })),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM jobs j
       WHERE j.status = 'vaulted'
       AND (j.brand_slug = ? OR j.brand_slug IS NULL OR j.brand_slug = '')
       AND NOT EXISTS (SELECT 1 FROM calendar_slots cs WHERE cs.job_id = j.job_id AND cs.status IN ('ready', 'draft', 'publishing', 'dispatched', 'published'))`
    ).bind(brandSlug).first().catch(() => ({ cnt: 0 })),
    env.DB.prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'idea' AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '')`).bind(brandSlug).first().catch(() => ({ cnt: 0 })),
    env.DB.prepare(`SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'published' AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '')`).bind(brandSlug).first().catch(() => ({ cnt: 0 })),
  ]);

  const calReadyCount = Number(calRow?.cnt || 0);
  const newCount = Number(newRow?.cnt || 0);
  const ideaCount = Number(ideaRow?.cnt || 0);
  const archCount = Number(archRow?.cnt || 0);

  const lines = [
    t(lang, "v_hub_title"),
    "",
    t(lang, "v_hub_cal", { n: calReadyCount }),
    t(lang, "v_hub_new", { n: newCount }),
    t(lang, "v_hub_ideas", { n: ideaCount }),
    t(lang, "v_hub_arch", { n: archCount }),
    "",
    t(lang, "v_hub_pick"),
  ];

  const kb = [
    [
      { text: t(lang, "v_btn_cal_n", { n: calReadyCount }), callback_data: "cal_view:today" },
      { text: t(lang, "v_btn_new_n", { n: newCount }), callback_data: "vault_tab:new" },
    ],
    [
      { text: t(lang, "v_btn_ideas_n", { n: ideaCount }), callback_data: "open_ideas:list" },
      { text: t(lang, "v_btn_arch_n", { n: archCount }), callback_data: "vault_tab:archive" },
    ],
    [{ text: t(lang, "v_btn_trash"), callback_data: "sys_open:trash" }],
  ];

  const method = editMsgId ? "editMessageText" : "sendMessage";
  await tgApi(token, method, {
    chat_id: chatId,
    ...(editMsgId ? { message_id: editMsgId } : {}),
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: kb },
  });
}

export async function sendVaultTab(env, chatId, tab, editMsgId = null) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  await ensureCalendarTables(env).catch(() => {});

  if (tab === "scheduled") {
    await sendCalendarView(env, chatId, "today", editMsgId);
    return;
  }

  const brandSlug = await getActiveBrand(env);
  const isArchive = tab === "archive";
  const rows = isArchive
    ? await env.DB.prepare(
        `SELECT * FROM jobs WHERE status = 'published' AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '') ORDER BY updated_at DESC LIMIT 10`
      ).bind(brandSlug).all()
    : await env.DB.prepare(
        `SELECT * FROM jobs j
         WHERE j.status = 'vaulted'
         AND (j.brand_slug = ? OR j.brand_slug IS NULL OR j.brand_slug = '')
         AND NOT EXISTS (SELECT 1 FROM calendar_slots cs WHERE cs.job_id = j.job_id AND cs.status IN ('ready', 'draft', 'publishing', 'dispatched', 'published'))
         ORDER BY j.updated_at DESC LIMIT 10`
      ).bind(brandSlug).all();

  const list = rows?.results || [];
  if (!list.length) {
    const emptyText = isArchive ? t(lang, "v_arch_empty") : t(lang, "v_new_empty");
    const kb = {
      inline_keyboard: [
        [{ text: t(lang, "v_btn_open_cal"), callback_data: "cal_view:today" }],
        [{ text: t(lang, "v_btn_back_vault"), callback_data: "vault_home:open" }],
      ],
    };
    const method = editMsgId ? "editMessageText" : "sendMessage";
    await tgApi(token, method, {
      chat_id: chatId,
      ...(editMsgId ? { message_id: editMsgId } : {}),
      text: emptyText,
      parse_mode: "HTML",
      reply_markup: kb,
    });
    return;
  }

  const header = isArchive
    ? t(lang, "v_arch_hdr", { n: list.length })
    : t(lang, "v_new_hdr", { n: list.length });
  const lines = [header, ""];
  const kb = [];
  list.forEach((j, idx) => {
    let sc = {};
    let meta = {};
    try { sc = JSON.parse(j.script_json || "{}"); } catch {}
    try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
    const title = String(sc.title || j.topic || j.job_id).trim();
    const tier = String(meta.tier || "t4").toUpperCase();
    const icon = tierEmoji(tier);
    lines.push(`${idx + 1}. ${icon} <b>[${escapeHtml(tier)}]</b> ${escapeHtml(shortBtnTitle(title, 48))}`);
    kb.push([{ text: `${idx + 1}. ${icon} [${tier}] ${shortBtnTitle(title, 24)}`, callback_data: `vault_open:${j.job_id}` }]);
  });
  kb.push([{ text: t(lang, "v_btn_back_vault"), callback_data: "vault_home:open" }]);

  const method = editMsgId ? "editMessageText" : "sendMessage";
  await tgApi(token, method, {
    chat_id: chatId,
    ...(editMsgId ? { message_id: editMsgId } : {}),
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: kb },
  });
}

async function sendSingleVaultItem(env, chatId, jobId) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  const j = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
  if (!j) {
    await sendText(token, chatId, t(lang, "v_item_missing"));
    return;
  }
  let script = {};
  let meta = {};
  try { script = JSON.parse(j.script_json || "{}"); } catch {}
  try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
  const title = String(script.title || j.topic || j.job_id);
  const tier = String(meta.tier || "t4").toUpperCase();
  const icon = tierEmoji(tier);
  const tierLowCard = String(meta.tier || "t4").toLowerCase();
  const isVideoCard = !["t1", "t1_1", "t2", "t2_1"].includes(tierLowCard) && !meta.is_static_card;
  const nomusicCardUrl = isVideoCard ? resolveNoMusicUrl(meta) : "";
  const driveLine = isVideoCard && meta.drive_url && nomusicCardUrl && meta.drive_url !== nomusicCardUrl
    ? `\n🎬 <a href="${escapeHtml(meta.drive_url)}">${escapeHtml(t(lang, "v_vid_master"))}</a>\n🎙 <a href="${escapeHtml(nomusicCardUrl)}">${escapeHtml(t(lang, "v_vid_nomusic"))}</a>`
    : (meta.drive_url ? `\n🔗 <a href="${escapeHtml(meta.drive_url)}">${escapeHtml(driveLinkLabel(tier, lang))}</a>` : "");
  const crossLine = await getJobCrossPostLine(env, j.job_id);
  const captionHtml =
    `${icon} <b>[${escapeHtml(tier)}] ${escapeHtml(title)}</b>` +
    `${driveLine}` +
    (crossLine ? `\n${crossLine}` : "") +
    `\n<code>Job: ${escapeHtml(j.job_id)}</code>`;

  const isArchived = String(j.status || "") === "published";
  const hasCal = Boolean(crossLine && (crossLine.includes("🟢") || crossLine.includes("🟡")));
  const replyMarkup = isArchived
    ? {
        inline_keyboard: [
          [
            { text: t(lang, "v_btn_derive"), callback_data: `cal_derive:${j.job_id}` },
            { text: t(lang, "v_btn_repeat"), callback_data: `cal_spread:${j.job_id}` },
          ],
          [{ text: t(lang, "v_btn_back_arch"), callback_data: "vault_tab:archive" }],
        ],
      }
    : hasCal
      ? {
          inline_keyboard: [
            [
              { text: t(lang, "v_btn_cal"), callback_data: "cal_view:today" },
              { text: t(lang, "v_btn_derive"), callback_data: `cal_derive:${j.job_id}` },
            ],
            [
              { text: t(lang, "v_btn_clear_slots"), callback_data: `cal_clear_job:${j.job_id}` },
              { text: t(lang, "v_btn_to_trash"), callback_data: `vault_trash:${j.job_id}` },
            ],
          ],
        }
      : {
          inline_keyboard: [
            [
              { text: t(lang, "v_btn_to_cal"), callback_data: `cal_spread:${j.job_id}` },
              { text: t(lang, "v_btn_to_trash"), callback_data: `vault_trash:${j.job_id}` },
            ],
            [
              { text: t(lang, "v_btn_pub_now"), callback_data: `vault_publish:${j.job_id}` },
              { text: t(lang, "v_btn_back_list"), callback_data: "vault_tab:new" },
            ],
          ],
        };

  await sendVaultCard(env, chatId, j, captionHtml, replyMarkup);
}

export async function sendTrashList(env, chatId, editMsgId = null) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  const brandSlug = await getActiveBrand(env);
  const rows = await env.DB.prepare(
    `SELECT * FROM jobs WHERE status = 'skipped' AND (brand_slug = ? OR brand_slug IS NULL OR brand_slug = '') ORDER BY updated_at DESC LIMIT 8`
  ).bind(brandSlug).all();
  const list = rows?.results || [];
  if (!list.length) {
    const kb = { inline_keyboard: [[{ text: t(lang, "v_btn_back_vault"), callback_data: "vault_home:open" }]] };
    const method = editMsgId ? "editMessageText" : "sendMessage";
    await tgApi(token, method, { chat_id: chatId, ...(editMsgId ? { message_id: editMsgId } : {}), text: t(lang, "v_trash_empty"), reply_markup: kb });
    return;
  }
  const lines = [t(lang, "v_trash_hdr", { n: list.length })];
  const kb = [];
  list.forEach((j, idx) => {
    let sc = {};
    let meta = {};
    try { sc = JSON.parse(j.script_json || "{}"); } catch {}
    try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
    const title = String(sc.title || j.topic || j.job_id).trim();
    const tier = String(meta.tier || "t4").toUpperCase();
    lines.push(`${idx + 1}. [${escapeHtml(tier)}] ${escapeHtml(shortBtnTitle(title, 48))}`);
    kb.push([{ text: `${idx + 1}. 🗑 [${tier}] ${shortBtnTitle(title, 24)}`, callback_data: `trash_open:${j.job_id}` }]);
  });
  kb.push([{ text: t(lang, "v_btn_back_vault"), callback_data: "vault_home:open" }]);
  const method = editMsgId ? "editMessageText" : "sendMessage";
  await tgApi(token, method, {
    chat_id: chatId,
    ...(editMsgId ? { message_id: editMsgId } : {}),
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: kb },
  });
}

async function sendSingleTrashCard(env, chatId, jobId) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  const j = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
  if (!j) {
    await sendText(token, chatId, t(lang, "v_record_missing"));
    return;
  }
  let sc = {};
  let meta = {};
  try { sc = JSON.parse(j.script_json || "{}"); } catch {}
  try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
  const title = sc.title || j.topic || j.job_id;
  const tier = String(meta.tier || "t4").toUpperCase();
  await tgApi(token, "sendMessage", {
    chat_id: chatId,
    text: `🗑 [${tier}] ${title}\nJob: ${j.job_id}`,
    reply_markup: {
      inline_keyboard: [
        [
          { text: t(lang, "v_btn_restore"), callback_data: `trash_restore:${j.job_id}` },
          { text: t(lang, "v_btn_purge"), callback_data: `trash_purge:${j.job_id}` },
        ],
        [{ text: t(lang, "v_btn_back_trash"), callback_data: "sys_open:trash" }],
      ],
    },
  });
}

async function sendManualPublishReminder(env, j, meta, manualTargets) {
  const lang = await getUiLang(env);
  let script = {};
  try { script = JSON.parse(j.script_json || "{}"); } catch {}
  const tier = String(meta.tier || "t4").toUpperCase();
  const title = String(script.title || j.topic || j.job_id).trim();
  const ytTitleRaw = String(script.youtube_title || title).trim();
  const ytTitle = /#shorts\b/i.test(ytTitleRaw) ? ytTitleRaw : `${ytTitleRaw} #shorts`;
  const ytDesc = String(script.youtube_description || script.tiktok_seo_caption || "").trim();
  const ttCap = String(script.tiktok_seo_caption || script.caption || "").trim();
  const tagsArr = Array.isArray(script.tiktok_hashtags) ? script.tiktok_hashtags : (Array.isArray(script.hashtags) ? script.hashtags : []);
  const ttTags = tagsArr.slice(0, 5).join(" ").trim();
  const driveUrl = String(meta.drive_url || meta.tiktok_drive_url || "").trim();
  const whenStr = meta.scheduled_utc ? formatKyivFromIso(meta.scheduled_utc) : t(lang, "v_now");

  const lines = [
    t(lang, "v_rem_hdr", { when: escapeHtml(whenStr) }),
    `🎬 <b>[${escapeHtml(tier)}] ${escapeHtml(title)}</b>`,
    t(lang, "v_rem_targets", { targets: escapeHtml(manualTargets.join(", ")) }),
  ];
  const nomusicRemUrl = resolveNoMusicUrl(meta);
  if (driveUrl && nomusicRemUrl && driveUrl !== nomusicRemUrl) {
    lines.push(
      `🎬 <a href="${escapeHtml(driveUrl)}">${escapeHtml(t(lang, "v_vid_master"))}</a>`,
      `🎙 <a href="${escapeHtml(nomusicRemUrl)}">${escapeHtml(t(lang, "v_vid_nomusic"))}</a>`
    );
  } else if (driveUrl) {
    lines.push(t(lang, "v_rem_drive_file", { url: escapeHtml(driveUrl) }));
  }
  if (manualTargets.some((x) => x.includes("YouTube"))) {
    lines.push("", t(lang, "v_rem_yt_title"), `<code>${escapeHtml(ytTitle)}</code>`);
    if (ytDesc) {
      lines.push(t(lang, "v_rem_yt_desc"), `<code>${escapeHtml(ytDesc.slice(0, 700))}</code>`);
    }
  }
  if (manualTargets.some((x) => x.includes("TikTok"))) {
    const ttFull = [ttCap, ttTags].filter(Boolean).join("\n").trim();
    if (ttFull) {
      lines.push("", t(lang, "v_rem_tt_cap"), `<code>${escapeHtml(ttFull.slice(0, 700))}</code>`);
    }
  }

  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: String(env.TELEGRAM_CHAT_ID),
    text: lines.join("\n"),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [[
        { text: t(lang, "v_btn_done_pub"), callback_data: `vault_manual_done:${j.job_id}` },
        { text: t(lang, "v_btn_snooze_1h"), callback_data: `vault_snooze_1h:${j.job_id}` },
      ]],
    },
  });
}

export async function runScheduledPublications(env) {
  const lang = await getUiLang(env);
  const rows = await env.DB.prepare(
    `SELECT * FROM jobs WHERE status = 'scheduled'`
  ).all();
  const list = (rows?.results || []).sort((a, b) => {
    let ta = Number.POSITIVE_INFINITY;
    let tb = Number.POSITIVE_INFINITY;
    try { const ma = JSON.parse(a.video_meta_json || "{}"); if (ma.scheduled_utc) ta = Date.parse(ma.scheduled_utc) || ta; } catch {}
    try { const mb = JSON.parse(b.video_meta_json || "{}"); if (mb.scheduled_utc) tb = Date.parse(mb.scheduled_utc) || tb; } catch {}
    return ta - tb;
  });
  if (!list.length) return;

  const ytMode = await getYoutubePrivacy(env);
  const ttMode = await getTikTokPublishMode(env);
  const ytManual = ytMode === "manual";
  const ttManual = ttMode === "manual";
  const manualTargets = [];
  if (ytManual) manualTargets.push("YouTube Shorts");
  if (ttManual) manualTargets.push("TikTok / Reels");

  const nowMs = Date.now();
  for (const j of list) {
    let meta = {};
    try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
    if (!meta.scheduled_utc) continue;
    const targetMs = Date.parse(meta.scheduled_utc);
    if (Number.isNaN(targetMs)) continue;

    if (manualTargets.length > 0 && !meta.manual_reminder_sent && targetMs <= nowMs + 5 * 60_000 + 30_000) {
      const trackedInCal = await env.DB.prepare(
        `SELECT slot_id FROM calendar_slots WHERE job_id = ? AND status IN ('ready', 'publishing', 'published') LIMIT 1`
      ).bind(j.job_id).first().catch(() => null);
      if (!trackedInCal) {
        await sendManualPublishReminder(env, j, meta, manualTargets);
      }
      meta.manual_reminder_sent = true;
      await env.DB.prepare(
        `UPDATE jobs SET video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
      ).bind(JSON.stringify(meta), j.job_id).run();
    }

    if (ytManual && ttManual) {
      continue;
    }

    const hasCalSlot = await env.DB.prepare(
      `SELECT slot_id FROM calendar_slots WHERE job_id = ? AND status IN ('ready', 'dispatched', 'publishing', 'published') LIMIT 1`
    ).bind(j.job_id).first().catch(() => null);
    if (hasCalSlot) {
      continue;
    }

    if (targetMs > nowMs + 60_000) continue;

    const claim = await env.DB.prepare(
      `UPDATE jobs SET status = 'publishing', updated_at = datetime('now') WHERE job_id = ? AND status = 'scheduled'`
    ).bind(j.job_id).run();
    if (!(claim?.meta?.changes > 0)) continue;

    const dispatch = await dispatchWorkflow(env, PUBLISH_WORKFLOW, {
      job_id: j.job_id,
      only: "all",
    });
    if (!dispatch.ok) {
      await env.DB.prepare(`UPDATE jobs SET status = 'scheduled', updated_at = datetime('now') WHERE job_id = ? AND status = 'publishing'`)
        .bind(j.job_id)
        .run();
      await sendText(
        env.TELEGRAM_BOT_TOKEN,
        String(env.TELEGRAM_CHAT_ID),
        t(lang, "v_autopub_fail", { jobId: j.job_id, err: dispatch.error || "unknown error" })
      );
    } else {
      await sendText(
        env.TELEGRAM_BOT_TOKEN,
        String(env.TELEGRAM_CHAT_ID),
        t(lang, "v_autopub_ok", { jobId: j.job_id })
      );
    }
  }
}

export async function handleScheduleCommand(env, chatId, trimmed) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  const rest = trimmed.replace(/^\/schedule(@\S+)?\s*/i, "").trim();
  const m = rest.match(/^(\S+)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})$/);
  if (!m) {
    await sendText(token, chatId, t(lang, "v_sched_usage"));
    return;
  }
  const [, targetJobId, dateStr, timeStr] = m;
  const job = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(targetJobId).first();
  if (!job) {
    await sendText(token, chatId, t(lang, "v_job_missing", { jobId: targetJobId }));
    return;
  }
  const utcIso = kyivLocalToUtcIso(dateStr, timeStr);
  if (!utcIso) {
    await sendText(token, chatId, t(lang, "v_bad_dt"));
    return;
  }
  let meta = {};
  try { meta = JSON.parse(job.video_meta_json || "{}"); } catch {}
  meta.scheduled_utc = utcIso;
  const bound = await bindScheduledJobToCalendar(env, job.brand_slug || (await getActiveBrand(env)), targetJobId, utcIso).catch(() => ({ ok: false }));
  if (bound?.ok) meta.manual_reminder_sent = true;
  else delete meta.manual_reminder_sent;
  await env.DB.prepare(
    `UPDATE jobs SET status = 'scheduled', video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
  ).bind(JSON.stringify(meta), targetJobId).run();
  await sendText(token, chatId, t(lang, "v_sched_ok", { jobId: targetJobId, date: dateStr, time: timeStr }));
}

export async function tryHandlePendingManualSchedule(env, chatId, trimmed) {
  let row = null;
  try {
    row = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'pending_schedule_job'`).first();
  } catch {}
  const targetJobId = String(row?.value || "").trim();
  if (!targetJobId) return false;

  const nowKyivParts = getKyivDateParts(new Date());
  const curYear = nowKyivParts.year;
  const todayStr = nowKyivParts.ymd;

  let dateStr = "";
  let timeStr = "";
  const mTimeOnly = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  const mDm = trimmed.match(/^(\d{1,2})[.\/-](\d{1,2})(?:[.\/-](\d{4}))?\s+(\d{1,2}):(\d{2})$/);
  const mIso = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})$/);

  if (mTimeOnly) {
    dateStr = todayStr;
    timeStr = `${mTimeOnly[1].padStart(2, "0")}:${mTimeOnly[2]}`;
  } else if (mDm) {
    const dd = mDm[1].padStart(2, "0");
    const mm = mDm[2].padStart(2, "0");
    const yyyy = mDm[3] || String(curYear);
    dateStr = `${yyyy}-${mm}-${dd}`;
    timeStr = `${mDm[4].padStart(2, "0")}:${mDm[5]}`;
  } else if (mIso) {
    dateStr = `${mIso[1]}-${mIso[2]}-${mIso[3]}`;
    timeStr = `${mIso[4].padStart(2, "0")}:${mIso[5]}`;
  } else {
    return false;
  }

  const utcIso = kyivLocalToUtcIso(dateStr, timeStr);
  if (!utcIso) return false;

  const lang = await getUiLang(env);
  const job = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(targetJobId).first();
  await env.DB.prepare(`DELETE FROM settings WHERE key = 'pending_schedule_job'`).run();
  if (!job) {
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "v_job_missing", { jobId: targetJobId }));
    return true;
  }
  let meta = {};
  try { meta = JSON.parse(job.video_meta_json || "{}"); } catch {}
  meta.scheduled_utc = utcIso;
  const bound = await bindScheduledJobToCalendar(env, job.brand_slug || (await getActiveBrand(env)), targetJobId, utcIso).catch(() => ({ ok: false }));
  if (bound?.ok) meta.manual_reminder_sent = true;
  else delete meta.manual_reminder_sent;
  await env.DB.prepare(
    `UPDATE jobs SET status = 'scheduled', video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
  ).bind(JSON.stringify(meta), targetJobId).run();
  await sendText(env.TELEGRAM_BOT_TOKEN, chatId, t(lang, "v_sched_manual_ok", { jobId: targetJobId, date: dateStr, time: timeStr }));
  return true;
}

export async function handleFixVoiceCommand(env, chatId, trimmed) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  const rest = trimmed.replace(/^\/fix_voice(@\S+)?\s*/i, "").trim();
  if (!rest) {
    await sendText(token, chatId, t(lang, "v_fix_voice_help"));
    return;
  }
  const parts = rest.split(/\s+/);
  let targetJobId = "";
  let voiceArg = "";
  let styleArg = "";
  if (/^\d{12,}$/.test(parts[0]) && parts.length >= 2) {
    targetJobId = parts[0].trim();
    voiceArg = parts[1].trim();
    styleArg = parts.slice(2).join(" ").trim();
  } else {
    voiceArg = parts[0].trim();
    styleArg = parts.slice(1).join(" ").trim();
  }
  const job = targetJobId
    ? await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(targetJobId).first()
    : await env.DB.prepare(
        `SELECT * FROM jobs WHERE status IN ('pending_approval', 'vaulted') ORDER BY updated_at DESC LIMIT 1`
      ).first();
  if (!job) {
    await sendText(token, chatId, targetJobId ? t(lang, "v_job_missing", { jobId: targetJobId }) : t(lang, "v_no_active_voice"));
    return;
  }
  let meta = {};
  try { meta = JSON.parse(job.video_meta_json || "{}"); } catch {}
  meta.repair_voice_name = voiceArg;
  meta.repair_voice_style = styleArg;
  meta.repair_scene_idx = 0;
  await env.DB.prepare(
    `UPDATE jobs SET video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
  ).bind(JSON.stringify(meta), job.job_id).run();
  const styleNote = styleArg ? ` (${styleArg})` : "";
  await sendText(token, chatId, t(lang, "v_revoice_started", { voice: voiceArg, style: styleNote }));
  const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
    mode: "repair",
    tier: String(meta.tier || "t4"),
    job_id: job.job_id,
    topic: job.topic || "",
    brand: job.brand_slug || "default",
    voice: voiceArg,
  });
  if (!dispatch.ok) {
    await sendText(token, chatId, t(lang, "v_revoice_fail", { err: dispatch.error }));
  }
}

export async function handleFixSceneCommand(env, chatId, trimmed) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  const rest = trimmed.replace(/^\/fix_scene(@\S+)?\s*/i, "").trim();
  const m = rest.match(/^(\d+)(?:\s+([\s\S]+))?$/);
  if (!m) {
    await sendText(token, chatId, t(lang, "v_fix_scene_usage"));
    return;
  }
  const sceneIdx = parseInt(m[1], 10);
  const customPrompt = (m[2] || "").trim();
  const job = await env.DB.prepare(
    `SELECT * FROM jobs WHERE status = 'pending_approval' ORDER BY updated_at DESC LIMIT 1`
  ).first();
  if (!job) {
    await sendText(token, chatId, t(lang, "v_no_active_scene"));
    return;
  }
  let script = {};
  let meta = {};
  try { script = JSON.parse(job.script_json || "{}"); } catch {}
  try { meta = JSON.parse(job.video_meta_json || "{}"); } catch {}
  const beats = Array.isArray(script.beats) ? script.beats : [];
  if (sceneIdx < 1 || sceneIdx > beats.length) {
    await sendText(token, chatId, t(lang, "v_scene_range", { n: beats.length }));
    return;
  }
  if (!meta.audio_file_id || !meta.scenes_folder_id) {
    await sendText(token, chatId, t(lang, "v_no_drive_scenes"));
    return;
  }
  if (customPrompt) {
    script.beats[sceneIdx - 1].visual_prompt = customPrompt;
  }
  meta.repair_scene_idx = sceneIdx;
  await env.DB.prepare(
    `UPDATE jobs SET script_json = ?, video_meta_json = ?, updated_at = ? WHERE job_id = ?`
  ).bind(JSON.stringify(script), JSON.stringify(meta), nowIso(), job.job_id).run();

  const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
    brand: job.brand_slug || env.DEFAULT_BRAND || "default",
    topic: job.topic || "repair",
    voice: job.voice || env.DEFAULT_VOICE || "Algenib",
    job_id: job.job_id,
    mode: "repair",
    tier: String(meta.tier || "t4"),
  });
  if (dispatch.ok) {
    await sendText(token, chatId, t(lang, "v_scene_started", { idx: sceneIdx, jobId: job.job_id }));
  } else {
    await sendText(token, chatId, t(lang, "v_scene_fail", { err: dispatch.error }));
  }
}

export async function handleFixTextCommand(env, chatId, trimmed) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  const rest = trimmed.replace(/^\/fix(@\S+)?\s*/i, "").trim();
  const sep = rest.includes("->") ? "->" : (rest.includes("=>") ? "=>" : "");
  if (!sep) {
    await sendText(token, chatId, t(lang, "v_fix_txt_usage"));
    return;
  }
  const [oldStr, ...newParts] = rest.split(sep);
  const findTxt = oldStr.trim();
  const replTxt = newParts.join(sep).trim();
  if (!findTxt || !replTxt) {
    await sendText(token, chatId, t(lang, "v_fix_txt_both"));
    return;
  }
  const job = await env.DB.prepare(
    `SELECT * FROM jobs WHERE status = 'pending_approval' ORDER BY updated_at DESC LIMIT 1`
  ).first();
  if (!job) {
    await sendText(token, chatId, t(lang, "v_no_active_txt"));
    return;
  }
  let script = {};
  let meta = {};
  try { script = JSON.parse(job.script_json || "{}"); } catch {}
  try { meta = JSON.parse(job.video_meta_json || "{}"); } catch {}
  if (!meta.audio_file_id || !meta.scenes_folder_id) {
    await sendText(token, chatId, t(lang, "v_no_drive_scenes"));
    return;
  }
  let count = 0;
  const replaceIn = (s) => {
    if (typeof s !== "string" || !s.includes(findTxt)) return s;
    const parts = s.split(findTxt);
    count += parts.length - 1;
    return parts.join(replTxt);
  };
  if (Array.isArray(script.beats)) {
    script.beats = script.beats.map((b) => ({
      ...b,
      narration: replaceIn(b.narration),
      on_screen_text: replaceIn(b.on_screen_text),
    }));
  }
  script.title = replaceIn(script.title);
  script.telegram_caption = replaceIn(script.telegram_caption);
  script.tiktok_seo_caption = replaceIn(script.tiktok_seo_caption);
  if (count === 0) {
    await sendText(token, chatId, t(lang, "v_fix_txt_not_found", { find: findTxt, jobId: job.job_id }));
    return;
  }
  meta.repair_scene_idx = 0;
  await env.DB.prepare(
    `UPDATE jobs SET script_json = ?, video_meta_json = ?, updated_at = ? WHERE job_id = ?`
  ).bind(JSON.stringify(script), JSON.stringify(meta), nowIso(), job.job_id).run();

  const dispatch = await dispatchWorkflow(env, RENDER_WORKFLOW, {
    brand: job.brand_slug || env.DEFAULT_BRAND || "default",
    topic: job.topic || "repair",
    voice: job.voice || env.DEFAULT_VOICE || "Algenib",
    job_id: job.job_id,
    mode: "repair",
    tier: String(meta.tier || "t4"),
  });
  if (dispatch.ok) {
    await sendText(token, chatId, t(lang, "v_fix_txt_ok", { find: findTxt, repl: replTxt, n: count, jobId: job.job_id }));
  } else {
    await sendText(token, chatId, t(lang, "v_rebuild_fail", { err: dispatch.error }));
  }
}

export async function handleVaultCallback(env, chatId, cb, action, jobId) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const lang = await getUiLang(env);
  const msgId = cb?.message?.message_id || null;

  if (action === "vault_home") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_vault") });
    await sendVaultList(env, chatId, msgId);
    return true;
  }

  if (action === "open_ideas") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_ideas") });
    await sendIdeasList(env, chatId, msgId);
    return true;
  }

  if (action === "idea_open") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_idea") });
    await sendSingleIdeaCard(env, chatId, jobId);
    return true;
  }

  if (action === "vault_open") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_opening") });
    await sendSingleVaultItem(env, chatId, jobId);
    return true;
  }

  if (action === "trash_open") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_trash") });
    await sendSingleTrashCard(env, chatId, jobId);
    return true;
  }

  if (action === "vault_tab") {
    const label = jobId === "archive" ? t(lang, "v_toast_arch") : jobId === "scheduled" ? t(lang, "v_toast_cal") : t(lang, "v_toast_new");
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: label });
    await sendVaultTab(env, chatId, jobId, msgId);
    return true;
  }

  if (action === "vault_manual_done") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_job_miss") });
      return true;
    }
    let meta = {};
    try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
    delete meta.scheduled_utc;
    delete meta.manual_reminder_sent;
    meta.published_manually_at = nowIso();
    await env.DB.prepare(
      `UPDATE jobs SET status = 'published', video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
    ).bind(JSON.stringify(meta), jobId).run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_done") });
    await sendText(token, chatId, t(lang, "v_done_msg", { jobId }));
    return true;
  }

  if (action === "vault_snooze_1h") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_job_miss") });
      return true;
    }
    let meta = {};
    try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
    const nextMs = Date.now() + 60 * 60_000;
    meta.scheduled_utc = new Date(nextMs).toISOString();
    delete meta.manual_reminder_sent;
    await env.DB.prepare(
      `UPDATE jobs SET status = 'scheduled', video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
    ).bind(JSON.stringify(meta), jobId).run();
    const whenStr = formatKyivFromIso(meta.scheduled_utc);
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_snooze") });
    await sendText(token, chatId, t(lang, "v_snooze_msg", { jobId, when: whenStr }));
    return true;
  }

  if (action === "vault_unschedule") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_job_miss") });
      return true;
    }
    let meta = {};
    try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
    delete meta.scheduled_utc;
    delete meta.manual_reminder_sent;
    await env.DB.prepare(
      `UPDATE jobs SET status = 'vaulted', video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
    ).bind(JSON.stringify(meta), jobId).run();
    await ensureCalendarTables(env).catch(() => {});
    await env.DB.prepare(
      `DELETE FROM calendar_slots WHERE job_id = ? AND status != 'published'`
    ).bind(jobId).run().catch(() => {});
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_unsched") });
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await sendText(token, chatId, t(lang, "v_unsched_msg", { jobId }));
    return true;
  }

  if (action === "save_idea") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_idea_miss") });
      return true;
    }
    await env.DB.prepare(`UPDATE jobs SET status = 'idea', updated_at = datetime('now') WHERE job_id = ?`)
      .bind(jobId)
      .run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_idea_saved") });
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: t(lang, "v_idea_saved_msg", { jobId }),
      reply_markup: {
        inline_keyboard: [[{ text: t(lang, "v_btn_open_ideas"), callback_data: "open_ideas:list" }]],
      },
    });
    return true;
  }

  if (action === "idea_del") {
    await env.DB.prepare(`UPDATE jobs SET status = 'skipped', updated_at = datetime('now') WHERE job_id = ?`)
      .bind(jobId)
      .run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_idea_del") });
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    return true;
  }

  if (action === "vault") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_job_miss") });
      return true;
    }
    await env.DB.prepare(`UPDATE jobs SET status = 'vaulted', updated_at = datetime('now') WHERE job_id = ?`)
      .bind(jobId)
      .run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_vaulted") });
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await sendText(token, chatId, t(lang, "v_vaulted_msg", { jobId }));
    return true;
  }

  if (action === "vault_publish") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_job_miss") });
      return true;
    }
    const prevStatus = String(existingJob.status || "vaulted");
    const claim = await env.DB.prepare(
      `UPDATE jobs SET status = 'publishing', updated_at = datetime('now') WHERE job_id = ? AND status NOT IN ('publishing', 'published')`
    ).bind(jobId).run();
    if (!(claim?.meta?.changes > 0)) {
      await tgApi(token, "answerCallbackQuery", {
        callback_query_id: cb.id,
        text: t(lang, "v_toast_already_pub"),
      });
      return true;
    }
    const dispatch = await dispatchWorkflow(env, PUBLISH_WORKFLOW, {
      job_id: jobId,
      only: "all",
    });
    await tgApi(token, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: dispatch.ok ? t(lang, "v_toast_pub_vault") : t(lang, "v_toast_launch_err"),
    });
    if (!dispatch.ok) {
      await env.DB.prepare(`UPDATE jobs SET status = ?, updated_at = datetime('now') WHERE job_id = ? AND status = 'publishing'`)
        .bind(prevStatus, jobId)
        .run();
    }
    if (dispatch.ok) {
      await tgApi(token, "editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: cb.message.message_id,
        reply_markup: { inline_keyboard: [] },
      });
      await sendText(token, chatId, t(lang, "v_pub_vault_msg", { jobId }));
    } else {
      await sendText(token, chatId, t(lang, "v_pub_fail", { err: dispatch.error }));
    }
    return true;
  }

  if (action === "vault_tiktok_draft") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_job_miss") });
      return true;
    }
    let meta = {};
    try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
    const isCarousel = String(meta.tier || "").toLowerCase() === "t2";
    if (!isCarousel) {
      const dispatch = await dispatchWorkflow(env, PUBLISH_WORKFLOW, {
        job_id: jobId,
        only: "tiktok",
      });
      await tgApi(token, "answerCallbackQuery", {
        callback_query_id: cb.id,
        text: dispatch.ok ? t(lang, "v_toast_tt_draft") : t(lang, "v_toast_launch_err"),
      });
      if (dispatch.ok) {
        await sendText(token, chatId, t(lang, "v_tt_draft_msg", { jobId }));
      } else {
        await sendText(token, chatId, t(lang, "v_tt_fail", { err: dispatch.error }));
      }
      return true;
    }
  }

  if (action === "vault_tiktok_kit" || action === "vault_tiktok_draft") {
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    if (!existingJob) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_job_miss") });
      return true;
    }
    let script = {};
    let meta = {};
    try { script = JSON.parse(existingJob.script_json || "{}"); } catch {}
    try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
    const isCarousel = String(meta.tier || "").toLowerCase() === "t2";
    const driveUrl = String(meta.drive_url || meta.tiktok_drive_url || "").trim();
    const seo = String(script.tiktok_seo_caption || script.caption || "").trim();
    const hashtags = (Array.isArray(script.tiktok_hashtags) ? script.tiktok_hashtags : (Array.isArray(script.hashtags) ? script.hashtags : [])).join(" ").trim();
    const copyBlock = [seo, hashtags].filter(Boolean).join("\n\n");
    const music = script.tiktok_music || {};
    const track = String(music.track || t(lang, "p_tt_default_track"));
    const vol = String(music.volume_pct || "10%");
    const linkLabel = isCarousel ? t(lang, "v_kit_slides_lbl") : t(lang, "v_kit_vid_lbl");
    const nomusicKitUrl = !isCarousel ? resolveNoMusicUrl(meta) : "";
    const linkLine = !isCarousel && driveUrl && nomusicKitUrl && driveUrl !== nomusicKitUrl
      ? t(lang, "v_kit_drive_files", {
          master: escapeHtml(driveUrl),
          masterLbl: escapeHtml(t(lang, "v_vid_master")),
          nomusic: escapeHtml(nomusicKitUrl),
          nomusicLbl: escapeHtml(t(lang, "v_vid_nomusic")),
        })
      : (driveUrl ? t(lang, "v_kit_drive_one", { lbl: linkLabel, url: escapeHtml(driveUrl) }) : "");
    const stepCap = driveUrl ? "2" : "1";
    const stepMus = driveUrl ? "3" : "2";
    const musicLine = isCarousel
      ? t(lang, "v_kit_music", { step: stepMus, track: escapeHtml(track), vol: escapeHtml(vol) })
      : "";
    const kitHtml =
      `📱 <b>TikTok Kit</b> (Job: <code>${escapeHtml(jobId)}</code>)\n\n` +
      linkLine +
      t(lang, "v_kit_cap_hdr", { step: stepCap }) +
      `<pre>${escapeHtml(copyBlock || script.title || "")}</pre>` +
      musicLine;

    meta.tiktok_kit_sent = true;
    await env.DB.prepare(`UPDATE jobs SET video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`)
      .bind(JSON.stringify(meta), jobId)
      .run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "📱 TikTok Kit" });
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: kitHtml,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
    return true;
  }

  if (action === "vault_sched_menu") {
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_pick_slot") });
    const targetJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
    const schedCfg = await resolveBrandScheduleConfig(env, targetJob?.brand_slug);
    const scheduledJobs = await getScheduledJobsForBrand(env, schedCfg.brandSlug);
    const best = targetJob ? pickBestSlotForJob(targetJob, scheduledJobs, schedCfg, 14) : null;

    const nowMs = Date.now();
    const nowLocal = new Date(nowMs + schedCfg.tzOffset * 3600 * 1000);
    const todayStr = nowLocal.toISOString().slice(0, 10);
    const tomorrowStr = new Date(nowLocal.getTime() + 86400 * 1000).toISOString().slice(0, 10);

    let jobMeta = {};
    let jobScript = {};
    try { jobMeta = JSON.parse(targetJob?.video_meta_json || "{}"); } catch {}
    try { jobScript = JSON.parse(targetJob?.script_json || "{}"); } catch {}
    const jobTier = String(jobMeta.tier || "t3").toLowerCase();
    const jobTitle = shortBtnTitle(jobScript.title || targetJob?.topic || jobId, 44);
    const spreadLabel =
      (jobTier === "t2" || jobTier === "t2_1") ? t(lang, "v_spread_t2") :
      (jobTier === "t1" || jobTier === "t1_1") ? t(lang, "v_spread_t1") :
      t(lang, "v_spread_vid");
    const rows = [[{ text: spreadLabel, callback_data: `cal_spread:${jobId}` }]];
    if (best) {
      const ddmm = `${best.dateStr.slice(8, 10)}.${best.dateStr.slice(5, 7)}`;
      rows.push([
        {
          text: t(lang, "v_btn_one_slot", { day: best.dayShort, ddmm, time: best.timeStr }),
          callback_data: `vault_sched_set:${jobId}|${best.dateStr}|${best.timeStr}`,
        },
      ]);
    }
    const todaySlots = schedCfg.quickSlots
      .filter((tStr) => {
        const iso = toUtcIsoFromLocal(todayStr, tStr, schedCfg.tzOffset);
        return iso && Date.parse(iso) > nowMs + 5 * 60 * 1000;
      })
      .map((tStr) => ({ text: t(lang, "v_today_slot", { time: tStr }), callback_data: `vault_sched_set:${jobId}|${todayStr}|${tStr}` }));
    const tomorrowSlots = schedCfg.quickSlots.map((tStr) => ({
      text: t(lang, "v_tomorrow_slot", { time: tStr }),
      callback_data: `vault_sched_set:${jobId}|${tomorrowStr}|${tStr}`,
    }));
    if (todaySlots.length) rows.push(todaySlots);
    rows.push(tomorrowSlots);
    rows.push([
      { text: t(lang, "v_btn_cal"), callback_data: "cal_view:week" },
      { text: t(lang, "v_btn_manual_time"), callback_data: `vault_sched_manual:${jobId}` },
    ]);

    const hintLines = [
      `⏰ <b>[${escapeHtml(prettyTier(jobTier))}] ${escapeHtml(jobTitle)}</b>`,
      t(lang, "v_sched_pick_line", { tz: escapeHtml(schedCfg.tzLabel) }),
      t(lang, "v_sched_prime", { time: escapeHtml(schedCfg.primeTime), src: escapeHtml(schedCfg.primeSource) }),
    ];
    if (best) {
      const fmtNote = best.formatMatches ? t(lang, "v_fmt_match") : t(lang, "v_fmt_free");
      const colNote = best.hasCollision ? t(lang, "v_col_yes") : t(lang, "v_col_no");
      hintLines.push(
        t(lang, "v_sched_auto_line", {
          day: best.dayShort,
          ddmm: `${best.dateStr.slice(8, 10)}.${best.dateStr.slice(5, 7)}`,
          fmt: fmtNote,
          col: colNote,
        })
      );
    }
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: hintLines.join("\n"),
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: rows },
    });
    return true;
  }

  if (action === "vault_sched_manual") {
    await env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('pending_schedule_job', ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).bind(jobId).run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_wait_dt") });
    await tgApi(token, "sendMessage", {
      chat_id: chatId,
      text: t(lang, "v_manual_dt_prompt", { jobId: escapeHtml(jobId) }),
      parse_mode: "HTML",
    });
    return true;
  }

  if (action === "vault_sched_set") {
    const [targetJobId, dateStr, timeStr] = String(jobId || "").split("|");
    const existingJob = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(targetJobId).first();
    if (!existingJob || !dateStr || !timeStr) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_bad_time") });
      return true;
    }
    let meta = {};
    try { meta = JSON.parse(existingJob.video_meta_json || "{}"); } catch {}
    const schedCfg = await resolveBrandScheduleConfig(env, existingJob.brand_slug);
    const utcIso = toUtcIsoFromLocal(dateStr, timeStr, schedCfg.tzOffset);
    if (!utcIso) {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_bad_time") });
      return true;
    }
    meta.scheduled_utc = utcIso;
    const bound = await bindScheduledJobToCalendar(env, schedCfg.brandSlug, targetJobId, utcIso).catch(() => ({ ok: false }));
    if (bound?.ok) meta.manual_reminder_sent = true;
    else delete meta.manual_reminder_sent;
    await env.DB.prepare(
      `UPDATE jobs SET status = 'scheduled', video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
    ).bind(JSON.stringify(meta), targetJobId).run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: `⏰ ${dateStr} ${timeStr}` });
    const tierLow = String(meta.tier || "").toLowerCase();
    const isCar = tierLow === "t2" || tierLow === "t2_1";
    const isCard = tierLow === "t1" || tierLow === "t1_1";
    const itemNoun = isCar ? t(lang, "v_noun_car") : isCard ? t(lang, "v_noun_card") : t(lang, "v_noun_vid");
    await sendText(token, chatId, t(lang, "v_sched_set_ok", { noun: itemNoun, jobId: targetJobId, date: dateStr, time: timeStr, tz: schedCfg.tzLabel }));
    return true;
  }

  if (action === "vault_trash") {
    await env.DB.prepare(`UPDATE jobs SET status = 'skipped', updated_at = datetime('now') WHERE job_id = ?`)
      .bind(jobId)
      .run();
    await ensureCalendarTables(env).catch(() => {});
    await env.DB.prepare(`DELETE FROM calendar_slots WHERE job_id = ? AND status != 'published'`)
      .bind(jobId)
      .run()
      .catch(() => {});
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_trashed") });
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await sendText(token, chatId, t(lang, "v_trashed_msg", { jobId }));
    return true;
  }

  if (action === "trash_restore") {
    await env.DB.prepare(`UPDATE jobs SET status = 'vaulted', updated_at = datetime('now') WHERE job_id = ?`)
      .bind(jobId)
      .run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_restored") });
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await sendText(token, chatId, t(lang, "v_restored_msg", { jobId }));
    return true;
  }

  if (action === "trash_purge") {
    await env.DB.prepare(`UPDATE jobs SET status = 'deleted', updated_at = datetime('now') WHERE job_id = ?`)
      .bind(jobId)
      .run();
    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: t(lang, "v_toast_purged") });
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    });
    await sendText(token, chatId, t(lang, "v_purged_msg", { jobId }));
    return true;
  }

  return false;
}
