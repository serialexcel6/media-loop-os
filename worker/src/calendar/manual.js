import { caption as nativeCopy } from "../captions.js";
import { escapeHtml, recordInterruption, tgApi } from "../telegram.js";
import { t } from "../i18n.js";
import { queueJson, isStaticTier, isCarouselTier, ensureSlotHashtags, resolveAssetForSlot, formatSlotTag, getKyivParts, clampYtTitle } from "./base.js";
import { actionValues, sameSlot, slotButtonId } from "./buttons.js";

export async function sendManualReminder(env, lang, s, linkedJobMeta, linkedJobScript, autoFailReason) {
  const kp = getKyivParts(new Date(s.scheduled_utc));
  const lines = [
    autoFailReason
      ? t(lang, "cal_rem_fail_hdr", { reason: escapeHtml(autoFailReason), time: kp.hhmm })
      : t(lang, "cal_rem_5m_hdr", { time: kp.hhmm }),
    t(lang, "cal_rem_plat_lbl", { tag: formatSlotTag(s.platform, s.format, s.target_tier || linkedJobMeta.tier || "") }),
  ];
  const manualSlides = s.platform === "tiktok" && s.format === "carousel";
  if (manualSlides) lines.push(t(lang, "cal_tt_manual_slides"));
  if (s.title) lines.push(t(lang, "cal_topic_lbl", { title: escapeHtml(s.title) }));

  const assetInfo = s.job_id && Object.keys(linkedJobMeta).length
    ? resolveAssetForSlot(linkedJobMeta, s.platform, s.format, lang)
    : { url: String(s.drive_url || ""), label: s.format === "carousel" ? t(lang, "cal_drive_slides") : t(lang, "cal_drive_file") };
  const effDriveUrl = assetInfo.url || String(s.drive_url || "");

  const isVideoReminderSlot =
    (s.format === "video" || s.format === "reels" || s.format === "shorts" || s.format === "long") &&
    !isStaticTier(linkedJobMeta.tier) &&
    !isCarouselTier(linkedJobMeta.tier) &&
    !linkedJobMeta.is_static_card;
  const masterVidUrl = String(linkedJobMeta.drive_url || effDriveUrl || "").trim();
  const nomusicVidUrl = String(
    linkedJobMeta.tiktok_drive_url ||
    (linkedJobMeta.tiktok_file_id ? `https://drive.google.com/file/d/${linkedJobMeta.tiktok_file_id}/view` : "")
  ).trim();
  let step = 1;
  if (isVideoReminderSlot && masterVidUrl && nomusicVidUrl && masterVidUrl !== nomusicVidUrl) {
    lines.push(
      "",
      t(lang, "cal_drive_vid_hdr", { step }),
      `• 🎬 <a href="${escapeHtml(masterVidUrl)}">${escapeHtml(t(lang, "v_vid_master"))}</a>`,
      `• 🎙 <a href="${escapeHtml(nomusicVidUrl)}">${escapeHtml(t(lang, "v_vid_nomusic"))}</a>`
    );
    step += 1;
  } else if (effDriveUrl) {
    lines.push("", t(lang, "cal_drive_file_hdr", { step, url: escapeHtml(effDriveUrl), lbl: escapeHtml(assetInfo.label) }));
    step += 1;
  }

  const needsSeparateTitle = s.platform === "youtube" && (s.format === "shorts" || s.format === "long");
  let rawEffectiveBody = ensureSlotHashtags(s.platform, s.format, s.body_text, linkedJobScript);
  if (manualSlides) {
    // Caption language can differ from the operator's UI language.
    for (const locale of ["uk", "ru", "en"]) {
      rawEffectiveBody = rawEffectiveBody.replaceAll(t(locale, "cal_save_video"), t(locale, "cal_save_slides"));
    }
  }
  const effectiveBody = s.platform === "youtube" && s.format === "shorts" && rawEffectiveBody
    ? clampYtTitle(rawEffectiveBody, 100, true)
    : rawEffectiveBody;
  if (effectiveBody) {
    let bodyLabel = t(lang, "cal_body_lbl_def");
    if (needsSeparateTitle) bodyLabel = t(lang, "cal_body_lbl_yt");
    else if (s.platform === "youtube" && s.format === "post") bodyLabel = t(lang, "cal_body_lbl_ytp");
    else if (s.platform === "x" && s.format === "thread") bodyLabel = t(lang, "cal_body_lbl_xth");
    else if (s.platform === "x") bodyLabel = t(lang, "cal_body_lbl_x");
    else if (s.platform === "threads") bodyLabel = t(lang, "cal_body_lbl_th");
    else if (s.platform === "telegram") bodyLabel = t(lang, "cal_body_lbl_tg");
    else if (s.format === "stories") bodyLabel = t(lang, "cal_body_lbl_st");
    lines.push("", `<b>${step}. ${bodyLabel}</b>`, `<code>${escapeHtml(effectiveBody.slice(0, 1400))}</code>`);
    step += 1;
  }

  const firstCommentFallback = nativeCopy("reply","text",linkedJobScript.first_comment);
  const extraOut = needsSeparateTitle
    ? nativeCopy("youtube","description",s.extra_text || linkedJobScript.youtube_description,linkedJobScript)
    : nativeCopy("reply","text",s.extra_text || firstCommentFallback);
  if (extraOut) {
    const exLabel = needsSeparateTitle
      ? t(lang, "cal_ex_lbl_yt")
      : ["x", "threads"].includes(s.platform) ? t(lang, "cal_optional_reply") : t(lang, "cal_ex_lbl_cmt");
    lines.push("", `<b>${step}. ${exLabel}</b>`, `<code>${escapeHtml(extraOut.slice(0, 900))}</code>`);
    step += 1;
    if (needsSeparateTitle && firstCommentFallback) {
      lines.push("", `<b>${step}. ${t(lang, "cal_ex_lbl_cmt")}</b>`, `<code>${escapeHtml(firstCommentFallback.slice(0, 400))}</code>`);
    }
  }

  const steps = checklist(lang, s, linkedJobMeta, linkedJobScript, assetInfo, effDriveUrl);
  if (steps && s.format === "carousel") {
    const ids = s.platform === "tiktok" ? linkedJobMeta.carousel_file_ids_9x16 : linkedJobMeta.carousel_file_ids;
    const n = ids?.length || linkedJobMeta.slide_count || (s.platform !== "tiktok" && linkedJobMeta.public_urls_4x5?.length);
    if (Number.isInteger(n) && n > 0) lines.push("", t(lang, "cal_slide_total", { n }));
  }
  const revision = await slotButtonId(s);
  const help = "cal_help:" + revision;
  const collapsed = steps?.length > 2 && new TextEncoder().encode(help).length <= 64;
  if (steps?.length && !collapsed) lines.push("", ...steps.map(line => `<i>${escapeHtml(line)}</i>`));
  if (collapsed) {
    const disclosure = steps.find(line => line.includes(t(lang, "cal_ai_on")) || line.includes(t(lang, "cal_ai_off")));
    if (disclosure) lines.push("", escapeHtml(disclosure));
  }

  // Reserve the exact revision before contacting Telegram. A stale reminder
  // must never suppress a newer edit, even if the slot and job IDs match.
  const claim = await env.DB.prepare(`UPDATE calendar_slots SET reminder_sent=1, updated_at=datetime('now')
    WHERE slot_id=? AND status='ready' AND reminder_sent=0 AND ${sameSlot}`)
    .bind(s.slot_id, ...actionValues(s)).run();
  if (!claim.meta?.changes) return;
  const sendRes = await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: String(env.TELEGRAM_CHAT_ID),
    text: lines.join("\n"),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [
        [
          { text: t(lang, "cal_btn_done"), callback_data: `cal_done:${revision}` },
          { text: t(lang, "cal_btn_snooze"), callback_data: `cal_snooze:${revision}` },
        ],
        [
          ...(collapsed ? [{ text: t(lang, "cal_steps"), callback_data: help }] : []),
          { text: t(lang, "cal_toast_cal"), callback_data: "cal_view:today" },
        ],
      ],
    },
  }).catch(() => ({ uncertain: true }));

  if (sendRes?.uncertain) {
    await recordInterruption(env, {
      brandSlug: s.brand_slug, jobId: s.job_id,
      reason: "Manual notification unconfirmed. Check Telegram before resending. Slot " + s.slot_id,
    });
  } else if (!sendRes?.ok) {
    await env.DB.prepare(`UPDATE calendar_slots SET reminder_sent=0
      WHERE slot_id=? AND reminder_sent=1 AND ${sameSlot}`)
      .bind(s.slot_id, ...actionValues(s)).run();
  }
}

function checklist(lang, s, linkedJobMeta, linkedJobScript, assetInfo, effDriveUrl) {
  const isAiVisual = String(linkedJobMeta.tier || "").toLowerCase() !== "t1" && String(linkedJobMeta.tier || "").toLowerCase() !== "t2";
  const aiLabel = isAiVisual ? t(lang, "cal_ai_on") : t(lang, "cal_ai_off");
  const tgPostIsT1 = isStaticTier(linkedJobMeta.tier || s.target_tier);
  const hasFirstCmt = Boolean(nativeCopy("reply", "text", linkedJobScript.first_comment) ||
    (s.platform !== "youtube" && String(s.extra_text || "").trim()));
  const checklistMap = {
    "youtube/shorts": isStaticTier(linkedJobMeta.tier || s.target_tier)
      ? [
          t(lang, "cal_chk_yt_sh_s1"),
          t(lang, "cal_chk_yt_sh_s2"),
          t(lang, "cal_chk_yt_sh_s3"),
          t(lang, "cal_chk_yt_sh_s4", { ai: aiLabel }),
          ...(hasFirstCmt ? [t(lang, "cal_chk_yt_sh_s5")] : []),
        ]
      : [
          t(lang, "cal_chk_yt_sh_v1"),
          t(lang, "cal_chk_yt_sh_v2"),
          t(lang, "cal_chk_yt_sh_v3"),
          t(lang, "cal_chk_yt_sh_s4", { ai: aiLabel }),
          ...(hasFirstCmt ? [t(lang, "cal_chk_yt_sh_s5")] : []),
        ],
    "youtube/post": effDriveUrl
      ? [
          t(lang, "cal_chk_yt_p_f1"),
          t(lang, "cal_chk_yt_p_f2"),
          t(lang, "cal_chk_yt_p_f3"),
        ]
      : [
          t(lang, "cal_chk_yt_p_t1"),
          t(lang, "cal_chk_yt_p_t2"),
          t(lang, "cal_chk_yt_p_f3"),
        ],
    "youtube/long": [
      t(lang, "cal_chk_yt_l1"),
      t(lang, "cal_chk_yt_sh_s4", { ai: aiLabel }),
    ],
    "tiktok/photo": [
      t(lang, assetInfo.legacyVideo ? "cal_chk_tt_v1" : "cal_chk_tt_ph1"),
      t(lang, "cal_chk_tt_ph2"),
      t(lang, "cal_chk_tt_ai_hq", { ai: aiLabel }),
      t(lang, "cal_chk_tt_post"),
    ],
    "tiktok/video": [
      t(lang, "cal_chk_tt_v1"),
      t(lang, "cal_chk_tt_v2"),
      t(lang, "cal_chk_tt_v3"),
      t(lang, "cal_chk_tt_ai_hq", { ai: aiLabel }),
      t(lang, "cal_chk_tt_post"),
    ],
    "tiktok/carousel": [
      t(lang, "cal_chk_tt_c1"),
      t(lang, "cal_chk_tt_c2"),
      t(lang, "cal_chk_tt_ai", { ai: aiLabel }),
      ...(hasFirstCmt ? [t(lang, "cal_chk_tt_post")] : []),
      t(lang, "cal_tt_confirm_slides"),
    ],
    "tiktok/stories": [
      t(lang, "cal_chk_tt_st1"),
      t(lang, "cal_chk_tt_st2"),
      t(lang, "cal_chk_tt_st3"),
      t(lang, "cal_chk_tt_st4"),
    ],
    "instagram/reels": [
      t(lang, "cal_chk_ig_r1"),
      t(lang, "cal_chk_ig_r2"),
      t(lang, "cal_chk_ig_r3"),
      t(lang, "cal_chk_ig_r4", { ai: aiLabel }),
      t(lang, "cal_chk_ig_r5"),
    ],
    "instagram/carousel": [
      t(lang, "cal_chk_ig_c1"),
      t(lang, "cal_chk_ig_c2"),
      t(lang, "cal_chk_ig_ai", { ai: aiLabel }),
      t(lang, "cal_chk_ig_c4"),
    ],
    "instagram/post": [
      t(lang, "cal_chk_ig_p1"),
      t(lang, "cal_chk_ig_ai", { ai: aiLabel }),
      t(lang, "cal_chk_ig_p3"),
    ],
    "instagram/stories": [
      t(lang, "cal_chk_tt_st1"),
      t(lang, "cal_chk_ig_st2"),
      t(lang, "cal_chk_tt_st3"),
      t(lang, "cal_chk_ig_st4"),
    ],
    "x/image": [
      t(lang, "cal_chk_x_i1"),
      t(lang, "cal_chk_x_i2"),
    ],
    "x/thread": [
      t(lang, "cal_chk_x_th1"),
      t(lang, "cal_chk_x_th2"),
    ],
    "x/text": [
      t(lang, "cal_chk_x_t1"),
    ],
    "x/video": [
      t(lang, "cal_chk_x_v1"),
    ],
    "telegram/post": tgPostIsT1
      ? [t(lang, "cal_chk_tg_ph1")]
      : [t(lang, "cal_chk_tg_p1")],
    "telegram/photo": [
      t(lang, "cal_chk_tg_ph1"),
    ],
    "telegram/carousel": [
      t(lang, "cal_chk_tg_c1"),
    ],
    "telegram/video": [
      t(lang, "cal_chk_tg_v1"),
    ],
    "threads/text": (Array.isArray(linkedJobMeta.public_urls_4x5) && linkedJobMeta.public_urls_4x5.length >= 2)
      ? [
          t(lang, "cal_chk_th_c1"),
          t(lang, "cal_chk_th_pub"),
        ]
      : linkedJobMeta.public_url_4x5
        ? [
            t(lang, "cal_chk_th_ph1"),
            t(lang, "cal_chk_th_pub"),
          ]
        : [
            t(lang, "cal_chk_th_t1"),
          ],
    "threads/image": [
      t(lang, "cal_chk_th_i1"),
    ],
    "threads/carousel": [
      t(lang, "cal_chk_th_ca1"),
    ],
  };
  return checklistMap[`${s.platform}/${s.format}`];
}

export async function showChecklist(env, lang, chatId, slot) {
  const job = slot.job_id && await env.DB.prepare(
    "SELECT video_meta_json,script_json FROM jobs WHERE job_id=? AND brand_slug=?"
  ).bind(slot.job_id, slot.brand_slug).first();
  const media = queueJson(job?.video_meta_json);
  const script = queueJson(job?.script_json);
  const asset = resolveAssetForSlot(media, slot.platform, slot.format, lang);
  const steps = checklist(lang, slot, media, script, asset, asset.url || slot.drive_url);
  if (!steps?.length) return;
  return tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    parse_mode: "HTML",
    text: [t(lang, "cal_chk_hdr"), escapeHtml(slot.title || slot.platform), ...steps.map(line => escapeHtml(line))].join("\n"),
  });
}
