import {
  TEMPLATE_VERSION,
  resolveTemplateTier,
  isMainFeedSlot,
  DEFAULT_TEMPLATE,
  _lastSyncTs,
  getKyivParts,
  kyivYmdTimeToUtcIso,
  addDaysYmd,
} from "./base.js";
import { ensureCalendarTables } from "./tables.js";
import { templateRevision } from "./buttons.js";

// The read and the write use the same ordered projection. A changed receipt,
// assignment, template or schedule makes the write match zero rows.
export const REPACK_SNAPSHOT = `
  SELECT json_object(
    'template', (SELECT value FROM settings WHERE key = 'calendar_template_' || ?1),
    'version', (SELECT value FROM settings WHERE key = 'calendar_tpl_ver_' || ?1),
    'slots', json_group_array(json_object(
      'id', slot_id, 'at', scheduled_utc, 'platform', platform, 'format', format,
      'job', job_id, 'status', status, 'tier', tier, 'key', template_key,
      'source', source, 'sent', reminder_sent, 'updated', updated_at,
      'clean', job_id='' AND title='' AND body_text='' AND extra_text='' AND drive_url=''
        AND reminder_sent=0 AND external_id='' AND external_url='' AND publish_receipt_json='{}'
    ))
  ) AS snapshot FROM (
    SELECT cs.*, COALESCE(CASE WHEN json_valid(j.video_meta_json)
      THEN json_extract(j.video_meta_json, '$.tier') END, cs.target_tier) AS tier
    FROM calendar_slots cs LEFT JOIN jobs j ON j.job_id = cs.job_id AND j.brand_slug = cs.brand_slug
    WHERE cs.brand_slug = ?1 AND (cs.status != 'skipped' OR cs.source = 'cancelled')
    ORDER BY cs.scheduled_utc, cs.slot_id
  )`;

export function dailyMedia(platform, format) {
  return isMainFeedSlot(platform, format) || (platform === "youtube" && format === "shorts")
    || (platform === "telegram" && ["photo","video","carousel"].includes(format));
}

export function planRepack({ slots, template, version }, now) {
  if (Number(version || 0) !== TEMPLATE_VERSION) throw new Error("Refresh calendar before repacking");
  const tpl = template ? JSON.parse(template) : DEFAULT_TEMPLATE;
  if (!Array.isArray(tpl) || !tpl.length) throw new Error("Invalid calendar template");
  const today = getKyivParts(now).ymd;
  const nowIso = now.toISOString();
  const kyivStart = kyivYmdTimeToUtcIso(today, "00:00");
  const firstDow = getKyivParts(now).dow;
  const pending = [];
  const pairs = new Set();
  const mainDays = new Set();
  const times = new Set();
  const jobDays = new Set();
  const blockedKeys = new Set();
  const changes = [];
  const auto = (p) => p === "telegram" || p === "threads";

  function reserve(s, ymd, at) {
    times.add(`${s.platform}|${at}`);
    if (dailyMedia(s.platform, s.format)) mainDays.add(`${s.platform}|${ymd}`);
    if (s.job && !auto(s.platform)) jobDays.add(`${s.job}|${ymd}`);
  }

  for (const s of slots) {
    if (s.status === "empty" && s.source === "template" && s.clean) continue;
    if (s.source === "cancelled") {
      if (s.key) blockedKeys.add(s.key);
      times.add(`${s.platform}|${s.at}`);
      continue;
    }
    const movable = ["ready", "draft"].includes(s.status) && !s.sent && s.source !== "yt_l1_crosspost";
    if (movable) pending.push(s);
    else {
      if (s.job) pairs.add(`${s.job}|${s.platform}`);
      if (s.at >= kyivStart) reserve(s, getKyivParts(new Date(s.at)).ymd, s.at);
    }
  }

  const waveTimeFor = (plat, fmt) => {
    const p = String(plat || "").toLowerCase();
    const f = String(fmt || "").toLowerCase();
    if (p === "tiktok") return "19:25";
    if (p === "instagram") return f === "stories" ? "19:45" : "19:30";
    if (p === "youtube") return f === "shorts" ? "19:35" : "19:40";
    if (p === "x") return "19:40";
    if (p === "telegram") return f === "video" ? "19:30" : dailyMedia(p, f) ? "19:15" : "19:00";
    if (p === "threads") return "20:30";
    return "19:30";
  };

  const candidates = new Map();
  function choices(s) {
    const kind = `${s.platform}|${s.format}`;
    if (candidates.has(kind)) return candidates.get(kind);
    const matches = tpl.filter(x => x.platform === s.platform && x.format === s.format);
    const options = [];
    const demand = pending.filter(x => x.platform === s.platform).length;
    const weekly = matches.length ? new Set(matches.filter(x => x.enabled).map(x => x.dow)).size : 7;
    const horizon = Math.min(730, Math.max(46, Math.ceil(demand * 7 / (weekly || 1)) + 21));
    for (let day = 0; day < horizon; day++) {
      const dow = (firstDow - 1 + day) % 7 + 1;
      const ymd = addDaysYmd(today, day);
      const items = matches.length ? matches.filter(x => x.enabled && x.dow === dow)
        : [{ time: waveTimeFor(s.platform, s.format) }];
      for (const item of items) {
        const at = kyivYmdTimeToUtcIso(ymd, item.time);
        const key = `${ymd}|${kind}|${item.time}`;
        if (at > nowIso && !blockedKeys.has(key)) {
          options.push({ ymd, at, key, day, tier: resolveTemplateTier(item.tier || "t0", ymd) });
        }
      }
    }
    options.sort((a, b) => a.at.localeCompare(b.at));
    candidates.set(kind, options);
    return options;
  }

  // Allocate platforms in a stable order, keeping chronological order within each.
  const order = ["tiktok","instagram","youtube","telegram","threads","x"];
  pending.sort((a,b) => order.indexOf(a.platform) - order.indexOf(b.platform));
  let moved = 0;
  for (const s of pending) {
    // A collision requires review. Neither the title nor a job id authorizes deletion.
    const pair = `${s.job}|${s.platform}`;
    if (s.job && pairs.has(pair)) throw new Error("Ambiguous job and platform");
    if (s.job) pairs.add(pair);
    const available = choices(s).filter(x =>
      !times.has(`${s.platform}|${x.at}`) &&
      !(dailyMedia(s.platform, s.format) && mainDays.has(`${s.platform}|${x.ymd}`)) &&
      !(s.job && !auto(s.platform) && jobDays.has(`${s.job}|${x.ymd}`))
    );
    const dest = available[0]?.at === s.at ? available[0]
      : available.find(x => x.day < 7 && x.tier === s.tier) || available[0];
    if (!dest) throw new Error("No free calendar occurrence");
    reserve(s, dest.ymd, dest.at);
    if (dest.at !== s.at) moved++;
    if (dest.at !== s.at || dest.key !== s.key) changes.push({ id: s.id, at: dest.at, key: dest.key });
  }

  for (const s of slots) {
    if (s.status !== "empty" || s.source !== "template" || !s.clean || s.at < kyivStart) continue;
    if (times.has(`${s.platform}|${s.at}`) || (dailyMedia(s.platform, s.format) &&
        mainDays.has(`${s.platform}|${getKyivParts(new Date(s.at)).ymd}`))) {
      changes.push({ id: s.id, retire: true });
    }
  }
  return { changes, moved, keptPublished: slots.filter(s => s.status === "published").length };
}

export async function repackUnpublishedCalendar(env, brandSlug, revision = null) {
  await ensureCalendarTables(env);
  const row = await env.DB.prepare(REPACK_SNAPSHOT).bind(brandSlug).first();
  if (!row?.snapshot) throw new Error("Incomplete calendar snapshot");
  const { changes, moved, keptPublished } = planRepack(JSON.parse(row.snapshot), new Date());
  if (revision !== null && revision !== await templateRevision(brandSlug, [row.snapshot, changes])) {
    throw new Error("Calendar preview expired");
  }
  if (changes.length) {
    // One SQLite statement, including the optimistic check. No filled row is
    // removed or recreated. Only conflicting empty placeholders are retired.
    const result = await env.DB.prepare(`
      UPDATE calendar_slots AS cs SET
        scheduled_utc = COALESCE(json_extract(plan.value, '$.at'), cs.scheduled_utc),
        template_key = COALESCE(json_extract(plan.value, '$.key'), ''),
        status = CASE WHEN json_extract(plan.value, '$.retire') THEN 'skipped' ELSE cs.status END,
        updated_at = datetime('now')
      FROM json_each(?2) AS plan
      WHERE cs.brand_slug = ?1 AND cs.slot_id = json_extract(plan.value, '$.id')
        AND (${REPACK_SNAPSHOT}) = ?3
    `).bind(brandSlug, JSON.stringify(changes), row.snapshot).run();
    if (result.meta?.changes !== changes.length) throw new Error("Calendar changed while repacking");
    _lastSyncTs.delete(brandSlug);
  }
  return { moved, keptPublished };
}
