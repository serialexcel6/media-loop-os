import { productionMetadata } from "./production.js";
import { RENDER_WORKFLOW, dispatchWorkflow, recordInterruption, tgApi } from "./telegram.js";
import { t } from "./i18n.js";

export function validProposal(job) {
  const metadata = productionMetadata(job?.video_meta_json);
  return metadata && !metadata._stage1 && !metadata.dispatch_uncertain &&
    !metadata.media_missing && !metadata.broken_link && productionMetadata(job?.script_json);
}

export function currentProposal(job, brand, messageId) {
  return job?.brand_slug === brand && ["pending_pitch", "signal_pitch", "idea"].includes(job.status)
    && (job.status === "idea" || !job.telegram_message_id || job.telegram_message_id === messageId) && !!validProposal(job);
}

// Only undo our own reservation. A checkpoint may already have advanced the row.
export async function dispatchReserved(env, job, metadata, inputs) {
  const result = await dispatchWorkflow(env, RENDER_WORKFLOW, inputs).catch(() => ({ uncertain: true }));
  if (result.ok) return result;
  const guard = `WHERE job_id=? AND brand_slug=? AND status='queued' AND video_meta_json=?
    AND topic IS ? AND voice IS ? AND script_json IS ?`;
  const snapshot = [job.job_id, inputs.brand, JSON.stringify(metadata), job.topic, job.voice, job.script_json];
  if (result.uncertain || result.status >= 500 || result.status === 408) {
    const change = await env.DB.prepare(`UPDATE jobs SET video_meta_json=json_set(video_meta_json,'$.dispatch_uncertain',1) ${guard}`)
      .bind(...snapshot).run();
    if (change.meta?.changes) {
      await recordInterruption(env, {
        brandSlug: inputs.brand, jobId: job.job_id, reason: "Production dispatch status unknown. Check GitHub before retry.",
      });
    }
    return { uncertain: true };
  }
  await env.DB.prepare(`UPDATE jobs SET status=?,video_meta_json=?,updated_at=? ${guard}`)
    .bind(job.status, job.video_meta_json, job.updated_at, ...snapshot).run();
  return result;
}

export async function launchProposal(env, chatId, callback, action, jobId, brand, lang, config) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const messageId = callback.message?.message_id;
  const answer = text => tgApi(token, "answerCallbackQuery", { callback_query_id: callback.id, text });
  const stale = () => answer(t(lang, "cal_changed_pick"));
  const job = await env.DB.prepare("SELECT * FROM jobs WHERE job_id=? AND brand_slug=?").bind(jobId, brand).first();
  if (!job || !validProposal(job)) return stale();
  const metadata = productionMetadata(job.video_meta_json);
  const remix = action === "remix_music";
  const flow = ["t4_auto_render", "t4_assemble", "t5_assemble"].includes(action);
  if (flow) {
    if (job.status !== "waiting_flow_assets" || (metadata.tier && metadata.tier !== config.tier)
        || (job.telegram_message_id && job.telegram_message_id !== messageId)) return stale();
  } else if (remix) {
    if (job.status !== "pending_approval") return stale();
  } else if (!currentProposal(job, brand, messageId)) return stale();

  if (remix) {
    metadata.keep_same_track = false;
  } else {
    metadata.tier = config.logicalTier || config.tier;
    if (config.visualStyle) metadata.visual_style = config.visualStyle;
  }
  const claim = await env.DB.prepare(`UPDATE jobs SET status=?,video_meta_json=?,updated_at=?
    WHERE job_id=? AND brand_slug=? AND status=? AND updated_at IS ? AND telegram_message_id IS ?
    AND topic IS ? AND voice IS ? AND script_json IS ? AND video_meta_json IS ?`)
    .bind(remix ? job.status : "queued", JSON.stringify(metadata), new Date().toISOString(),
      jobId, brand, job.status, job.updated_at, job.telegram_message_id,
      job.topic, job.voice, job.script_json, job.video_meta_json).run();
  if (!claim.meta?.changes) return stale();
  const inputs = {
    brand, topic: job.topic || "render", voice: job.voice || env.DEFAULT_VOICE || "Algenib",
    job_id: jobId, mode: config.mode, tier: config.tier,
  };
  const result = remix
    ? await dispatchWorkflow(env, RENDER_WORKFLOW, inputs).catch(() => ({ uncertain: true }))
    : await dispatchReserved(env, job, metadata, inputs);
  const unknown = result.uncertain || result.status >= 500 || result.status === 408;
  await answer(result.ok ? config.toast : t(lang, unknown ? "prod_check" : "p_toast_launch_err"));
  if (result.ok && config.clearButtons) {
    await tgApi(token, "editMessageReplyMarkup", {
      chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] },
    });
  }
  const failure = unknown ? t(lang, "prod_check") : t(lang, "p_launch_fail", { err: result.error });
  await tgApi(token, "sendMessage", {
    chat_id: chatId, text: result.ok ? config.msg : failure,
    ...(!remix && (unknown || result.ok) ? {
      reply_markup: { inline_keyboard: [[{ text: t(lang, "work_title"), callback_data: "cal_work:0" }]] },
    } : {}),
  });
}
