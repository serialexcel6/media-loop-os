import { caption as nativeCopy } from "../captions.js";
import { escapeHtml } from "../telegram.js";
import { t } from "../i18n.js";
import {
  TEMPLATE_VERSION,
  prettyTier,
  resolveTemplateTier,
  isStaticTier,
  isCarouselTier,
  isMainFeedSlot,
  hasExternalReceiptForPlat,
  resolveAssetForSlot,
  DEFAULT_TEMPLATE,
  isVideoFormat,
  _lastSyncTs,
  makeSlotId,
  getKyivParts,
  kyivYmdTimeToUtcIso,
  addDaysYmd,
  clampYtTitle,
  AUTO_TEXT_SQL,
  waitingForText,
} from "./base.js";
import { ensureCalendarTables } from "./tables.js";
import { templateRevision } from "./buttons.js";

export async function getCalendarTemplate(env, brandSlug) {
  const key = `calendar_template_${brandSlug}`;
  try {
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(key).first();
    if (row?.value) {
      const parsed = JSON.parse(row.value);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const vRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(`calendar_tpl_ver_${brandSlug}`).first().catch(() => null);
        if (Number(vRow?.value || 0) < TEMPLATE_VERSION) {
          // Only syncCalendarWindow persists template upgrades.
          return DEFAULT_TEMPLATE.map((x) => ({ ...x }));
        }
        return parsed;
      }
    }
  } catch {}
  return DEFAULT_TEMPLATE.map((x) => ({ ...x }));
}

export async function saveCalendarTemplate(env, brandSlug, tpl) {
  const key = `calendar_template_${brandSlug}`;
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(key, JSON.stringify(tpl)).run();
}

export async function bindScheduledJobToCalendar(env, brandSlug, jobId, utcIso, opts = {}) {
  await ensureCalendarTables(env);
  if (!opts.skipSync) {
    await syncCalendarWindow(env, brandSlug, { force: true });
  }
  const j = await env.DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`).bind(jobId).first();
  if (!j || !utcIso || (j.brand_slug && j.brand_slug !== brandSlug) || j.broken_link) return { ok: false };
  let meta = {};
  let script = {};
  try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
  try { script = JSON.parse(j.script_json || "{}"); } catch {}

  if (!meta || meta.broken_link || meta.media_missing) return { ok:false, reason:"cal_missing" };
  const tier = String(meta.tier || "t3").toLowerCase();
  const title = String(script.title || j.topic || j.job_id).trim();
  let mPlat = "youtube";
  let mFmt = "shorts";
  let mBody = "";
  let mExtra = "";
  if (isCarouselTier(tier)) {
    mPlat = "tiktok";
    mFmt = "carousel";
    mBody = nativeCopy("tiktok",mFmt,script.tiktok_seo_caption || script.caption || title,script);
    mExtra = String(script.first_comment || "").trim();
  } else if (isStaticTier(tier)) {
    mPlat = "tiktok";
    mFmt = "photo";
    mBody = nativeCopy("tiktok",mFmt,script.tiktok_seo_caption || script.caption || title,script);
    mExtra = String(script.first_comment || "").trim();
  } else {
    const ytTitleRaw = String(script.youtube_title || title).trim();
    mBody = clampYtTitle(ytTitleRaw, 100, true);
    mExtra = nativeCopy("youtube","description",script.youtube_description || nativeCopy("plain","text",script.tiktok_seo_caption),script);
  }
  const driveUrl = resolveAssetForSlot(meta, mPlat, mFmt).url.trim();
  if (!driveUrl) return { ok:false, reason:"cal_missing" };
  if (hasExternalReceiptForPlat(meta,mPlat)) return { ok:false, reason:mPlat==="tiktok" ? "cal_st_processing" : "cal_st_published" };

  // 1. If this job already has a non-published slot on this platform, update it cleanly (reschedule without duplicates)
  const existingForJob = await env.DB.prepare(
    `SELECT slot_id,status,scheduled_utc FROM calendar_slots WHERE brand_slug = ? AND job_id = ? AND platform = ? AND format = ? AND status!='skipped'
     ORDER BY status IN ('ready','draft') LIMIT 1`
  ).bind(brandSlug, jobId, mPlat, mFmt).first();
  if (existingForJob && !["ready","draft"].includes(existingForJob.status)) return {ok:false,reason:"cal_st_match"};
  if (existingForJob) {
    const written = await env.DB.prepare(
      `UPDATE calendar_slots SET scheduled_utc = ?, status = 'ready', title = ?, body_text = ?, extra_text = ?, drive_url = ?, reminder_sent = 0, updated_at = datetime('now')
       WHERE slot_id = ? AND status=? AND job_id=? AND scheduled_utc=? AND brand_slug=? AND platform=? AND format=?`
    ).bind(utcIso, title, mBody, mExtra, driveUrl, existingForJob.slot_id,existingForJob.status,jobId,existingForJob.scheduled_utc,brandSlug,mPlat,mFmt).run();
    return { ok: written.meta?.changes === 1, slotId: existingForJob.slot_id, reused: "job_slot" };
  }

  // 2. Otherwise, fill the REAL empty template slot of the same platform & format on that Kyiv day (no duplicate migrated slot!)
  const targetYmd = getKyivParts(new Date(utcIso)).ymd;
  const dayStartUtc = kyivYmdTimeToUtcIso(targetYmd, "00:00");
  const dayEndUtc = kyivYmdTimeToUtcIso(addDaysYmd(targetYmd, 1), "00:00");
  const emptySameDay = await env.DB.prepare(
    `SELECT slot_id FROM calendar_slots
     WHERE brand_slug = ? AND platform = ? AND format = ? AND status = 'empty'
       AND job_id='' AND title='' AND body_text='' AND extra_text='' AND drive_url='' AND scheduled_utc >= ? AND scheduled_utc < ?
     ORDER BY scheduled_utc ASC LIMIT 1`
  ).bind(brandSlug, mPlat, mFmt, dayStartUtc, dayEndUtc).first();

  if (emptySameDay) {
    const written = await env.DB.prepare(
      `UPDATE calendar_slots SET scheduled_utc = ?, status = 'ready', job_id = ?, title = ?, body_text = ?, extra_text = ?, drive_url = ?, reminder_sent = 0, updated_at = datetime('now')
       WHERE slot_id = ? AND status = 'empty' AND job_id='' AND title='' AND body_text='' AND extra_text='' AND drive_url=''`
    ).bind(utcIso, jobId, title, mBody, mExtra, driveUrl, emptySameDay.slot_id).run();
    return { ok: written.meta?.changes === 1, slotId: emptySameDay.slot_id, reused: "template_slot" };
  }

  // 3. Fallback: create one clean slot
  const slotId = makeSlotId();
  const written = await env.DB.prepare(
    `INSERT OR IGNORE INTO calendar_slots
      (slot_id, brand_slug, scheduled_utc, platform, format, status, job_id, title, body_text, extra_text, drive_url, reminder_sent, source, template_key)
     VALUES (?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, 0, 'scheduled', ?)`
  ).bind(slotId, brandSlug, utcIso, mPlat, mFmt, jobId, title, mBody, mExtra, driveUrl, `sched|${jobId}|${mPlat}`).run();
  return { ok: written.meta?.changes === 1, slotId, reused: "created" };
}

export async function materializeWindows(env,brandSlug,tpl,todayKyiv,nowMs,expireCutoff,target=null) {
  const weekStartUtc = kyivYmdTimeToUtcIso(todayKyiv, "00:00");
  const weekEndUtc = kyivYmdTimeToUtcIso(addDaysYmd(todayKyiv, 6), "23:59");
  const weekRows = await env.DB.prepare(
    `SELECT slot_id, scheduled_utc, platform, format, status, source, template_key FROM calendar_slots
     WHERE brand_slug = ? AND (status != 'skipped' OR source = 'cancelled') AND scheduled_utc >= ? AND scheduled_utc <= ?`
  ).bind(brandSlug, weekStartUtc, weekEndUtc).all();
  const byDay = new Map();
  for (const r of weekRows?.results || []) {
    const dKey = getKyivParts(new Date(r.scheduled_utc)).ymd;
    if (!byDay.has(dKey)) byDay.set(dKey, []);
    byDay.get(dKey).push(r);
  }
  const batchStmts = [];
  for (let offset = 0; offset < 7; offset++) {
    const ymd = addDaysYmd(todayKyiv, offset);
    const probeUtc = kyivYmdTimeToUtcIso(ymd, "12:00");
    const dow = getKyivParts(new Date(probeUtc)).dow;
    // YouTube announcements are additional posts, outside the weekly template.
    const daySlots = (byDay.get(ymd) || []).filter(row => row.source !== "yt_l1_crosspost");
    if (target && target.dow!==dow) continue;
    const sameDayTplCount = (plat, fmt) =>
      tpl.filter((x) => x.dow === dow && x.platform === plat && x.format === fmt).length;

    for (const ds of daySlots) {
      if (target && ds.template_key!==[ymd,target.platform,target.format,target.time].join("|")) continue;
      if (ds.status === "empty" && ds.source === "template") {
        // Retire only unassigned, future template windows explicitly switched off.
        const matching = tpl.filter(x=>x.enabled===false && x.dow===dow && x.platform===ds.platform && x.format===ds.format &&
          ds.template_key===[ymd,x.platform,x.format,x.time].join("|") && kyivYmdTimeToUtcIso(ymd,x.time)===ds.scheduled_utc);
        if (matching.length && !tpl.some(x=>x.enabled && x.dow===dow && x.platform===ds.platform && x.format===ds.format && x.time===matching[0].time) && Date.parse(ds.scheduled_utc)>nowMs) {
          batchStmts.push(env.DB.prepare(
            `DELETE FROM calendar_slots WHERE brand_slug=? AND slot_id=? AND source='template' AND status='empty'
             AND scheduled_utc=? AND template_key=? AND job_id='' AND body_text='' AND title='' AND drive_url='' AND extra_text=''
             AND (SELECT value FROM settings WHERE key=?)=?`
          ).bind(brandSlug,ds.slot_id,ds.scheduled_utc,ds.template_key,`calendar_template_${brandSlug}`,JSON.stringify(tpl)));
          continue;
        }
        const multiSameDay = sameDayTplCount(ds.platform, ds.format) > 1;
        const dsMs = Date.parse(ds.scheduled_utc || "") || 0;
        const hasFilled = daySlots.some((o) => {
          if (o.slot_id === ds.slot_id || o.status === "empty" || o.status === "skipped") return false;
          if (o.platform !== ds.platform || o.format !== ds.format) return false;
          if (!multiSameDay) return true;
          if (o.template_key && ds.template_key && o.template_key === ds.template_key) return true;
          const oMs = Date.parse(o.scheduled_utc || "") || 0;
          return Math.abs(oMs - dsMs) < 2 * 3600_000;
        });
        if (hasFilled) {
          batchStmts.push(env.DB.prepare(`DELETE FROM calendar_slots WHERE slot_id = ? AND status = 'empty' AND source = 'template'`).bind(ds.slot_id));
        }
      }
    }

    for (const item of tpl) {
      if (target && item.id!==target.id) continue;
      if (!item.enabled || item.dow !== dow) continue;
      const schedUtc = kyivYmdTimeToUtcIso(ymd, item.time);
      if (schedUtc < expireCutoff || (target && Date.parse(schedUtc)<=nowMs)) continue;
      const tKey = `${ymd}|${item.platform}|${item.format}|${item.time}`;
      const multiSameDay = sameDayTplCount(item.platform, item.format) > 1;
      const itemMs = Date.parse(schedUtc) || 0;
      const alreadyCovered = daySlots.some((o) => {
        if (o.template_key === tKey) return true;
        if (o.status === "skipped" || o.platform !== item.platform) return false;
        if (isMainFeedSlot(item.platform, item.format) && isMainFeedSlot(o.platform, o.format)) return true;
        return o.format === item.format &&
          (!multiSameDay || Math.abs((Date.parse(o.scheduled_utc || "") || 0) - itemMs) < 2 * 3600_000);
      });
      if (alreadyCovered) continue;
      const slotId = makeSlotId();
      const effTier = resolveTemplateTier(item.tier || "t0", ymd);
      batchStmts.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO calendar_slots
           (slot_id, brand_slug, scheduled_utc, platform, format, status, source, template_key, target_tier)
           SELECT ?, ?, ?, ?, ?, 'empty', 'template', ?, ?
           WHERE NOT EXISTS (
             SELECT 1 FROM calendar_slots WHERE brand_slug = ? AND template_key = ?
             AND (status != 'skipped' OR source = 'cancelled')
           ) AND (? IS NULL OR (SELECT value FROM settings WHERE key=?)=?)`
        ).bind(slotId, brandSlug, schedUtc, item.platform, item.format, tKey, effTier, brandSlug, tKey,
          target?.id ?? null,`calendar_template_${brandSlug}`,target ? JSON.stringify(tpl) : null)
      );
      daySlots.push({
        slot_id: slotId,
        scheduled_utc: schedUtc,
        platform: item.platform,
        format: item.format,
        status: "empty",
        source: "template",
        template_key: tKey,
      });
    }
  }
  if (batchStmts.length > 0) {
    await env.DB.batch(batchStmts);
  }
}

export async function syncCalendarWindow(env, brandSlug, opts = {}) {
  await ensureCalendarTables(env);
  const nowMs = Date.now();
  const lastTs = _lastSyncTs.get(brandSlug) || 0;
  if (!opts.force && nowMs - lastTs < 15 * 60_000) {
    return;
  }
  const now = new Date(nowMs);
  const expireCutoff = new Date(nowMs - 15 * 60_000).toISOString();

  // 0. Auto-archive any vaulted/scheduled jobs whose calendar slots are all published (0 pending)
  await env.DB.prepare(
    `UPDATE jobs SET status = 'published', updated_at = datetime('now')
     WHERE brand_slug = ? AND status IN ('vaulted', 'scheduled')
       AND EXISTS (SELECT 1 FROM calendar_slots cs WHERE cs.brand_slug = jobs.brand_slug AND cs.job_id = jobs.job_id AND cs.status = 'published')
       AND NOT EXISTS (SELECT 1 FROM calendar_slots cs WHERE cs.brand_slug = jobs.brand_slug AND cs.job_id = jobs.job_id AND cs.status IN ('ready', 'draft', 'publishing', 'dispatched'))`
  ).bind(brandSlug).run().catch(() => {});

  // 1. Silently retire expired empty slots so the calendar never becomes a wall of overdue red debt
  await env.DB.prepare(
    `UPDATE calendar_slots SET status = 'skipped', updated_at = datetime('now')
     WHERE brand_slug = ? AND status = 'empty' AND scheduled_utc < ?`
  ).bind(brandSlug, expireCutoff).run();

  // 2. Soft-migrate any legacy jobs.status='scheduled' rows that are not yet tracked in calendar_slots
  const legacy = opts.skipLegacyMigrate
    ? { results: [] }
    : await env.DB.prepare(
    `SELECT * FROM jobs WHERE status = 'scheduled' AND (brand_slug = ?1 OR brand_slug IS NULL OR brand_slug = '')
       AND NOT EXISTS (SELECT 1 FROM calendar_slots cs WHERE cs.job_id=jobs.job_id AND cs.brand_slug=?1)
       LIMIT 15`
  ).bind(brandSlug).all();
  for (const j of legacy?.results || []) {
    let meta = {};
    try { meta = JSON.parse(j.video_meta_json || "{}"); } catch {}
    if (!meta?.scheduled_utc) continue;
    const exists = await env.DB.prepare(
      `SELECT slot_id FROM calendar_slots WHERE brand_slug = ? AND job_id = ? LIMIT 1`
    ).bind(brandSlug, j.job_id).first();
    if (exists) continue;
    const bound = await bindScheduledJobToCalendar(env, brandSlug, j.job_id, meta.scheduled_utc, { skipSync: true });
    if (!bound.ok) continue;
    if (!meta.manual_reminder_sent) {
      meta.manual_reminder_sent = true;
      await env.DB.prepare(
        `UPDATE jobs SET video_meta_json = ?, updated_at = datetime('now') WHERE job_id = ?`
      ).bind(JSON.stringify(meta), j.job_id).run();
    }
  }

  // 2b. One-time seamless template & hygiene upgrades
  const verKey = `calendar_tpl_ver_${brandSlug}`;
  const verRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(verKey).first();
  const curVer = Number(verRow?.value || 0);
  if (curVer < 2) {
    await env.DB.prepare(
      `DELETE FROM calendar_slots WHERE brand_slug = ? AND status = 'empty' AND source = 'template'`
    ).bind(brandSlug).run();
    await saveCalendarTemplate(env, brandSlug, DEFAULT_TEMPLATE.map((x) => ({ ...x })));
  }
  if (curVer < 3) {
    // v5.3.2: safely remove any T1 (post card) or T2 (carousel) jobs accidentally placed in video slots (shorts/video/reels)
    const suspect = await env.DB.prepare(
      `SELECT cs.slot_id, j.video_meta_json
       FROM calendar_slots cs
       JOIN jobs j ON cs.job_id = j.job_id
       WHERE cs.brand_slug = ? AND cs.status != 'published'
         AND cs.format IN ('shorts', 'video', 'reels') AND cs.job_id != ''`
    ).bind(brandSlug).all().catch(() => ({ results: [] }));
    for (const row of suspect?.results || []) {
      let m = {};
      try { m = JSON.parse(row.video_meta_json || "{}"); } catch {}
      const tier = String(m.tier || "t4").toLowerCase();
      if (tier === "t1" || tier === "t2") {
        await env.DB.prepare(`DELETE FROM calendar_slots WHERE slot_id = ?`).bind(row.slot_id).run();
      }
    }
  }
  if (curVer < 4) {
    // v5.3.8: seamlessly add 3 weekly YouTube Posts (Polls/Quizzes) to saved template without overwriting user times
    const curTpl = await getCalendarTemplate(env, brandSlug);
    const ytPosts = [
      { id: "mon_yt_post", dow: 1, time: "16:00", platform: "youtube", format: "post", enabled: true },
      { id: "wed_yt_post", dow: 3, time: "16:00", platform: "youtube", format: "post", enabled: true },
      { id: "fri_yt_post", dow: 5, time: "16:00", platform: "youtube", format: "post", enabled: true },
    ];
    let added = false;
    for (const yp of ytPosts) {
      if (!curTpl.some((x) => x.platform === "youtube" && x.format === "post" && x.dow === yp.dow)) {
        curTpl.push(yp);
        added = true;
      }
    }
    if (added) {
      await saveCalendarTemplate(env, brandSlug, curTpl);
    }
  }
  if (curVer < 7) {
    // v6.1.0: clean up any T1/T1.1 or T2/T2.1 non-published slots accidentally placed in video slots (including IG Reels for carousels)
    const badV6 = await env.DB.prepare(
      `SELECT cs.slot_id, cs.format, j.video_meta_json
       FROM calendar_slots cs JOIN jobs j ON cs.job_id = j.job_id
       WHERE cs.brand_slug = ? AND cs.status != 'published'
         AND cs.format IN ('shorts', 'video', 'reels') AND cs.job_id != ''`
    ).bind(brandSlug).all().catch(() => ({ results: [] }));
    for (const row of badV6?.results || []) {
      let m = {};
      try { m = JSON.parse(row.video_meta_json || "{}"); } catch {}
      const badForStatic = isStaticTier(m.tier) && row.format === "video";
      const badForCarousel = isCarouselTier(m.tier) && (row.format === "shorts" || row.format === "video" || row.format === "reels");
      if (badForStatic || badForCarousel) {
        await env.DB.prepare(`DELETE FROM calendar_slots WHERE slot_id = ?`).bind(row.slot_id).run();
      }
    }
  }
  if (curVer < 8) {
    // v6.2.5: refresh future empty template slots onto the unified 19:25/19:30/19:35 evening wave (preserving all ready/published slots)
    await saveCalendarTemplate(env, brandSlug, DEFAULT_TEMPLATE.map((x) => ({ ...x })));
    await env.DB.prepare(
      `DELETE FROM calendar_slots WHERE brand_slug = ? AND status = 'empty' AND source = 'template' AND scheduled_utc >= ?`
    ).bind(brandSlug, now.toISOString()).run().catch(() => {});
  }
  if (curVer < 9) {
    // v6.3.0: upgrade to Tiered Calendar 2.2 (T0-T5 matrix, alternating IG/TT Stories, no YT Community posts)
    await saveCalendarTemplate(env, brandSlug, DEFAULT_TEMPLATE.map((x) => ({ ...x })));
    await env.DB.prepare(
      `DELETE FROM calendar_slots WHERE brand_slug = ? AND status = 'empty' AND (source = 'template' OR (platform = 'youtube' AND format = 'post')) AND scheduled_utc >= ?`
    ).bind(brandSlug, now.toISOString()).run().catch(() => {});
  }
  if (curVer < 10) {
    // v6.7.4: upgrade to Calendar 2.3 (daily TG 7/7, 2x Threads 11:30 & 20:30, X text 7/7, remove empty 19:45 manual Stories)
    await saveCalendarTemplate(env, brandSlug, DEFAULT_TEMPLATE.map((x) => ({ ...x })));
    await env.DB.prepare(
      `DELETE FROM calendar_slots
       WHERE brand_slug = ? AND status = 'empty'
         AND (source = 'template' OR format = 'stories' OR (platform = 'x' AND format IN ('image', 'video')))
         AND scheduled_utc >= ?`
    ).bind(brandSlug, now.toISOString()).run().catch(() => {});
  }
  if (curVer < TEMPLATE_VERSION) {
    await env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).bind(verKey, String(TEMPLATE_VERSION)).run();
  }

  // 3. Materialize next 7 days from weekly template in 1 range SELECT + 1 DB.batch()
  const tpl = await getCalendarTemplate(env, brandSlug);
  const todayKyiv = getKyivParts(now).ymd;
  await materializeWindows(env,brandSlug,tpl,todayKyiv,nowMs,expireCutoff);
  // 4. Auto-schedule Telegram link announcement for any fresh YouTube L1 (16:9) long-form video not yet crossposted
  try {
    const l1Rows = await env.DB.prepare(
      `SELECT video_id, title FROM analytics_videos
       WHERE brand_slug = ? AND LOWER(platform) = 'youtube' AND LOWER(tier) = 'l1'
         AND COALESCE(published_at, updated_at) >= datetime('now', '-7 days')
       ORDER BY COALESCE(published_at, updated_at) DESC LIMIT 3`
    ).bind(brandSlug).all().catch(() => ({ results: [] }));
    for (const v of l1Rows?.results || []) {
      const vid = String(v.video_id || "").trim();
      if (!vid) continue;
      const l1Key = `yt_l1_tg|${vid}`;
      let targetYmd = todayKyiv;
      let candUtc = kyivYmdTimeToUtcIso(targetYmd, "18:00");
      if (candUtc <= now.toISOString()) {
        targetYmd = addDaysYmd(targetYmd, 1);
        candUtc = kyivYmdTimeToUtcIso(targetYmd, "18:00");
      }
      const cleanTitle = String(v.title || "YouTube").replace(/\s+/g, " ").trim().slice(0, 140);
      const bodyTxt = `<b>${escapeHtml(cleanTitle)}</b>\n\nhttps://www.youtube.com/watch?v=${vid}`;
      await env.DB.prepare(
        `INSERT OR IGNORE INTO calendar_slots
         (slot_id, brand_slug, scheduled_utc, platform, format, status, job_id, title, body_text, extra_text, drive_url, source, template_key, target_tier)
         SELECT ?, ?, ?, 'telegram', 'post', 'ready', '', ?, ?, '', '', 'yt_l1_crosspost', ?, 'l1'
         WHERE NOT EXISTS (
           SELECT 1 FROM calendar_slots WHERE brand_slug = ? AND platform = 'telegram'
             AND (template_key = ? OR instr(body_text, ?) > 0)
         )`
      ).bind(makeSlotId(), brandSlug, candUtc, cleanTitle, bodyTxt, l1Key, brandSlug, l1Key, vid).run();
    }
  } catch {}
  _lastSyncTs.set(brandSlug, Date.now());
}

export async function getCalendarDigestSummary(env, brandSlug) {
  await syncCalendarWindow(env, brandSlug);
  const now = new Date();
  const todayYmd = getKyivParts(now).ymd;
  const in48h = new Date(now.getTime() + 48 * 3600_000).toISOString();
  const startTodayUtc = kyivYmdTimeToUtcIso(todayYmd, "00:00");

  const rows = await env.DB.prepare(
    `SELECT *, ${AUTO_TEXT_SQL} AS auto_text FROM calendar_slots
     WHERE brand_slug = ? AND status != 'skipped' AND scheduled_utc >= ? AND scheduled_utc <= ?
     ORDER BY scheduled_utc ASC`
  ).bind(brandSlug, startTodayUtc, in48h).all();
  const list = (rows?.results || []).map(s => ({ ...s, waitingForText: waitingForText(s, now.getTime()) }));
  const todaySlots = list.filter((s) => getKyivParts(new Date(s.scheduled_utc)).ymd === todayYmd);
  const gaps48h = list.filter(s => !s.waitingForText && Date.parse(s.scheduled_utc) >= now.getTime() &&
    (s.status === "empty" || s.status === "draft"));
  return { todaySlots, gaps48h, all48h: list };
}

export async function vaultChoices(env,brandSlug,s,selected="",pool=null) {
    // Cross-Post Radar: find ready/published videos NOT yet placed on this platform
    const usedRows = pool ? null : await env.DB.prepare(
      `SELECT DISTINCT job_id FROM calendar_slots WHERE brand_slug = ? AND platform = ? AND format = ? AND job_id != '' AND status != 'skipped'`
    ).bind(brandSlug, s.platform, s.format).all();
    const usedSet = pool ? pool.used : new Set((usedRows?.results || []).map((r) => r.job_id));
    const normKey = (raw) => String(raw || "").toLowerCase().replace(/\s*#\S+/g, "").replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 24);
    const liveKeys = [];
    if (["youtube", "tiktok", "instagram"].includes(s.platform)) {
      const liveRows = pool ? pool.live : await env.DB.prepare(
        `SELECT title FROM analytics_videos WHERE brand_slug = ? AND LOWER(platform) = ? ORDER BY published_at DESC LIMIT 150`
      ).bind(brandSlug, s.platform).all().catch(() => ({ results: [] }));
      for (const lr of liveRows?.results || []) {
        const lk = normKey(lr.title);
        if (lk.length >= 12) liveKeys.push(lk);
      }
    }
    const isAlreadyLiveOnPlat = (jobRow) => {
      let mL = {};
      try { mL = JSON.parse(jobRow.video_meta_json || "{}"); } catch {}
      if (hasExternalReceiptForPlat(mL, s.platform)) return true;
      if (!liveKeys.length) return false;
      let scL = {};
      try { scL = JSON.parse(jobRow.script_json || "{}") || {}; } catch {}
      const cands = [scL.title, scL.youtube_title, jobRow.topic].map(normKey).filter((k) => k.length >= 12);
      for (const ck of cands) {
        if (liveKeys.some((lk) => lk === ck || lk.includes(ck.slice(0, 16)) || ck.includes(lk.slice(0, 16)))) {
          return true;
        }
      }
      return false;
    };

    // Never suggest already-published legacy videos for YouTube Shorts (they were already uploaded to YT)
    const statusFilter = s.platform === "youtube" ? `('vaulted', 'scheduled')` : `('vaulted', 'scheduled', 'published')`;
    const slotIsVideo = isVideoFormat(s.platform, s.format);
    const slotIsCarousel = s.format === "carousel" || (s.platform === "instagram" && s.format === "post");
    const slotIsStatic = s.format === "photo" || s.format === "image" || isStaticTier(s.target_tier);
    const slotTargetTier = String(s.target_tier || "").toLowerCase();

    const eligible = j => {
        let m = {};
        try { m = JSON.parse(j.video_meta_json || "{}"); } catch { return false; }
        if (!m || typeof m !== "object") return false;
        if (m.media_missing || m.broken_link) return false;
        if (!resolveAssetForSlot(m,s.platform,s.format).url.trim()) return false;
        if (usedSet.has(j.job_id) || isAlreadyLiveOnPlat(j)) return false;
        const tier = String(m.tier || "t3").toLowerCase();
        if (tier === "l1" && s.format !== "long") return false;
        if (s.format === "long") return tier === "l1";
        if (slotIsCarousel) return isCarouselTier(tier);
        if (slotIsStatic && !slotIsVideo) return isStaticTier(tier);
        if (slotIsVideo) {
          if (s.platform === "youtube" && s.format === "shorts") return !isCarouselTier(tier);
          if (s.platform === "instagram" && s.format === "reels") return !isCarouselTier(tier);
          return !isStaticTier(tier) && !isCarouselTier(tier);
        }
        return true;
    };
    const matches=[];
    if (pool) matches.push(...pool.jobs.filter(eligible));
    else for (let offset=0;offset<250;offset+=25) {
      const rows=await env.DB.prepare(
        `SELECT job_id,topic,status,script_json,video_meta_json FROM jobs
         WHERE status IN ${statusFilter} AND brand_slug=? AND (?='' OR job_id=?)
         ORDER BY CASE WHEN status='published' THEN 1 ELSE 0 END, updated_at DESC, job_id LIMIT 25 OFFSET ?`
      ).bind(brandSlug,selected,selected,offset).all();
      matches.push(...rows.results.filter(eligible));
      if (rows.results.length<25 || matches.length>=6) break;
    }
    const candidates=matches.sort((a, b) => {
        let ma = {}, mb = {};
        try { ma = JSON.parse(a.video_meta_json || "{}"); } catch {}
        try { mb = JSON.parse(b.video_meta_json || "{}"); } catch {}
        const ta = String(ma.tier || "t3").toLowerCase();
        const tb = String(mb.tier || "t3").toLowerCase();
        const aExact = slotTargetTier && ta === slotTargetTier ? 1 : 0;
        const bExact = slotTargetTier && tb === slotTargetTier ? 1 : 0;
        return bExact - aExact;
      })
      .slice(0, pool ? 250 : 6);

    return {candidates,slotIsVideo,slotIsStatic,slotIsCarousel};
}

// One read-only pool per platform. Preview never runs generation or schedules posts.
export async function weeklyPlan(env,brand,now=new Date()) {
  const end=kyivYmdTimeToUtcIso(addDaysYmd(getKyivParts(now).ymd,7),"00:00");
  const rows=await env.DB.prepare(
    `SELECT slot_id,scheduled_utc,platform,format,target_tier FROM calendar_slots WHERE brand_slug=?
     AND scheduled_utc>=? AND scheduled_utc<? AND status='empty' AND job_id='' AND body_text='' AND title='' AND drive_url='' AND extra_text=''
     AND ((platform='youtube' AND format='shorts') OR (platform='instagram' AND format IN ('reels','carousel'))
       OR (platform='tiktok' AND format IN ('photo','video','carousel')))
     ORDER BY scheduled_utc,slot_id LIMIT 70`
  ).bind(brand,now.toISOString(),end).all();
  const pools=new Map(), plan=[];
  // Internal t1 / t2 are pure typography. Only untyped slots are flexible.
  const priority=s=>s.target_tier ? 0 : 1;
  for(const s of rows.results.sort((a,b)=>priority(a)-priority(b))) {
    const p=s.platform;
    if(!pools.has(p)){
      const used=await env.DB.prepare("SELECT DISTINCT job_id FROM calendar_slots WHERE brand_slug=? AND platform=? AND job_id!='' AND status!='skipped'").bind(brand,p).all();
      const live=await env.DB.prepare("SELECT title FROM analytics_videos WHERE brand_slug=? AND lower(platform)=? ORDER BY published_at DESC LIMIT 150").bind(brand,p).all();
      const jobs=await env.DB.prepare(
        `SELECT job_id,status,topic,script_json,video_meta_json FROM jobs WHERE brand_slug=?
          AND (status IN ('vaulted','scheduled') OR (status='published' AND ?!='youtube'))
          ORDER BY CASE WHEN status='published' THEN 1 ELSE 0 END,updated_at DESC,job_id LIMIT 250`
      ).bind(brand,p).all();
      pools.set(p,{used:new Set(used.results.map(x=>x.job_id)),live,jobs:jobs.results,byFormat:new Map()});
    }
    const pool=pools.get(p);
    const group=s.format+"|"+s.target_tier;
    if(!pool.byFormat.has(group)) pool.byFormat.set(group,(await vaultChoices(env,brand,s,"",pool)).candidates);
    const candidates=pool.byFormat.get(group);
    const tier=String(s.target_tier||"").toLowerCase();
    const j=candidates.find(row=>{
      if(pool.used.has(row.job_id)) return false;
      const m=JSON.parse(row.video_meta_json);
      const actual=String(m.tier||"").toLowerCase();
      if(!/^(t1(_[12])?|t2(_[12])?|t[345])$/.test(actual)) return false;
      if(tier && prettyTier(actual)!==prettyTier(tier)) return false;
      if(p==="tiktok" && m.tiktok_photo_inbox_confirmed) return false;
      if(s.format==="carousel" && (p==="instagram" ? !m.drive_url_4x5 : !m.drive_url_9x16)) return false;
      const asset=resolveAssetForSlot(m,p,s.format);
      return !asset.legacyVideo && /^https:\/\//i.test(asset.url);
    });
    if(j) pool.used.add(j.job_id);
    const key=j ? await templateRevision(brand,[s.slot_id,s.scheduled_utc,s.platform,s.format,s.target_tier,j.job_id,j.status,j.topic,j.video_meta_json,j.script_json]) : "";
    plan.push({s,j,key});
  }
  return plan.sort((a,b)=>a.s.scheduled_utc.localeCompare(b.s.scheduled_utc));
}
