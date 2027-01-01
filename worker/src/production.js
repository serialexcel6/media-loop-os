// Stage 1 writes are conditional on the exact snapshot read from D1.
// Never "repair" a corrupt checkpoint by treating it as a new production run.
const modes = new Set(["render", "full", "t4_kit", "t5_kit", "t4_assemble", "t5_assemble"]);
const stages = new Set(["start", "script", "voice", "render", "upload", "preview"]);
const validRun = value => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const nonempty = value => record(value) && Object.keys(value).length > 0;
const validTier = value => typeof value === "string" && /^(t[12](_1)?|t[345])$/.test(value);

export function productionMetadata(raw) {
  if (raw == null || raw === "") return {};
  let metadata;
  try {
    metadata = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!record(metadata)) return null;
  if (!Object.hasOwn(metadata, "_stage1")) return metadata;

  const checkpoint = metadata._stage1;
  if (!record(checkpoint) || !validRun(checkpoint.run) ||
      !modes.has(checkpoint.mode) || !validTier(checkpoint.tier) ||
      !stages.has(checkpoint.step)) return null;
  if ("media" in checkpoint && (!nonempty(checkpoint.media) || "_stage1" in checkpoint.media)) return null;
  if ("audio" in checkpoint && (!record(checkpoint.audio) || !checkpoint.audio.id)) return null;
  if (checkpoint.ticket != null && (typeof checkpoint.ticket !== "string" || !checkpoint.ticket)) return null;
  if ("failed" in checkpoint && typeof checkpoint.failed !== "boolean") return null;
  if ("script" in checkpoint && checkpoint.script !== true) return null;
  return metadata;
}

function resumeStep(checkpoint) {
  if (checkpoint?.media) return "preview";
  if (checkpoint?.audio) return "render";
  if (checkpoint?.script) return "script";
  return "start";
}

const conflict = () => Response.json({ ok: false }, { status: 409 });

export async function saveProduction(db, jobId, body) {
  if (!record(body) || typeof body.brand !== "string" || !body.brand || !validRun(body.run)) {
    return conflict();
  }
  const job = await db.prepare("SELECT * FROM jobs WHERE job_id=? AND brand_slug=?")
    .bind(jobId, body.brand).first();
  if (!job || !["queued", "pending_pitch", "signal_pitch", "waiting_flow_assets", "idea"].includes(job.status)) {
    return conflict();
  }

  let metadata = productionMetadata(job.video_meta_json);
  if (!metadata) return conflict();
  const checkpoint = metadata._stage1;
  let status = "queued";
  let script = job.script_json;
  let messageId = job.telegram_message_id;

  if (body.step === "start") {
    if (!modes.has(body.mode) || !validTier(body.tier) || body.updated !== job.updated_at ||
        body.expected_meta !== job.video_meta_json || body.expected_script !== job.script_json) {
      return conflict();
    }
    if (checkpoint && (!checkpoint.ticket || checkpoint.ticket !== body.ticket ||
        checkpoint.mode !== body.mode || checkpoint.tier !== body.tier || checkpoint.run === body.run)) {
      return conflict();
    }
    if (!checkpoint && body.ticket != null) return conflict();
    metadata._stage1 = {
      ...checkpoint, run: body.run, mode: body.mode, tier: body.tier,
      step: resumeStep(checkpoint), failed: false, ticket: null,
    };
    metadata.tier = body.tier;
    delete metadata.dispatch_uncertain;
  } else {
    if (job.status !== "queued" || !checkpoint || checkpoint.run !== body.run ||
        checkpoint.ticket || checkpoint.failed) return conflict();

    if (body.step === "finish") {
      if (!Number.isSafeInteger(body.mid) || body.mid <= 0 || !checkpoint.media) return conflict();
      messageId = body.mid;
      status = checkpoint.mode.endsWith("_kit") ? "waiting_flow_assets" : "pending_approval";
      metadata = checkpoint.media;
    } else if (body.step === "flow_empty") {
      if (!checkpoint.mode.endsWith("_assemble") || checkpoint.step !== "start") return conflict();
      delete metadata._stage1;
      status = "waiting_flow_assets";
    } else if (body.step === "failed") {
      checkpoint.failed = true;
    } else {
      if (!stages.has(body.step)) return conflict();
      checkpoint.step = body.step;
      if (body.step === "script") {
        if (!nonempty(body.script)) return conflict();
        script = JSON.stringify(body.script);
        checkpoint.script = true;
      }
      if (body.step === "render" && body.audio != null) {
        if (!record(body.audio) || !body.audio.id) return conflict();
        checkpoint.audio = body.audio;
      }
      if (body.step === "preview") {
        if (!record(body.media) || "_stage1" in body.media) return conflict();
        const { preview_thumb_b64, ...media } = body.media;
        if (!nonempty(media)) return conflict();
        checkpoint.media = media;
      }
    }
  }
  const change = await db.prepare(`UPDATE jobs SET status=?,script_json=?,video_meta_json=?,telegram_message_id=?,updated_at=datetime('now')
    WHERE job_id=? AND brand_slug=? AND status=? AND video_meta_json IS ? AND script_json IS ? AND updated_at=?`)
    .bind(status, script, JSON.stringify(metadata), messageId, job.job_id, job.brand_slug,
      job.status, job.video_meta_json, job.script_json, job.updated_at).run();
  return change.meta?.changes === 1 ? Response.json({ ok: true, job_id: job.job_id }) : conflict();
}

export async function registerJob(db, body, brand, media) {
  return db.prepare(
    `INSERT INTO jobs (job_id, brand_slug, topic, voice, status, telegram_message_id, script_json, video_meta_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(job_id) DO UPDATE SET
       status = excluded.status,
       telegram_message_id = excluded.telegram_message_id,
       script_json = excluded.script_json,
       video_meta_json = excluded.video_meta_json,
       updated_at = datetime('now')
     WHERE jobs.brand_slug=excluded.brand_slug AND (excluded.status!='pending_pitch'
       OR jobs.status IN ('pending_pitch','signal_pitch','idea')
       OR (jobs.status='queued' AND COALESCE(jobs.video_meta_json,'') IN ('','{}')))`
  )
    .bind(
      body.job_id,
      brand,
      body.topic || "",
      body.voice || "Algenib",
      body.status || "pending_approval",
      body.telegram_message_id || null,
      JSON.stringify(body.script || {}),
      JSON.stringify(media || {})
    )
    .run();
}
