import { t } from "./i18n.js";
// Optional, dedicated temporary KV namespace. Never proxy arbitrary URLs or Drive IDs.
export function photoOrigin(env) {
  if (env.TT_PHOTO_INBOX !== "enabled") return "";
  const origin = env.TIKTOK_VERIFIED_PHOTO_ORIGIN || env.WORKER_PUBLIC_URL;
  if (!env.TT_PHOTOS || !origin) return "";
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && url.origin === origin ? origin : "";
  } catch { return ""; }
}

function validIds(ids, min, max, count) {
  return Array.isArray(ids) && ids.length >= min && ids.length <= max &&
    (count == null || count === ids.length) &&
    ids.every(id => typeof id === "string" && /^[\w-]+$/.test(id)) &&
    new Set(ids).size === ids.length;
}

export function photoEligible(env, meta, format = "carousel") {
  if (!photoOrigin(env) || meta.tiktok_publish_id || meta.tiktok_photo_inbox_confirmed) return false;
  if (format === "photo") return ["t1","t1_1"].includes(meta.tier) &&
    validIds([meta.file_id_9x16],1,1);
  return format === "carousel" && ["t2","t2_1"].includes(meta.tier) &&
    validIds(meta.carousel_file_ids_9x16,2,35,meta.slide_count);
}

export function igSlidesEligible(env, meta) {
  return Boolean(photoOrigin(env) && ["t2","t2_1"].includes(meta.tier) &&
    !meta.instagram_media_id && validIds(meta.carousel_file_ids,2,10,meta.slide_count));
}

export async function serveSlide(request, env) {
  const url = new URL(request.url);
  const match = /^\/tt-slides\/([a-f0-9-]{36})\.jpg$/.exec(url.pathname);
  if (!match || !["HEAD","GET"].includes(request.method) || photoOrigin(env) !== url.origin)
    return new Response(null, {status:404});
  const {value:data, metadata} = await env.TT_PHOTOS.getWithMetadata(match[1], "arrayBuffer");
  if (!data || !Number.isSafeInteger(metadata?.expires) || metadata.expires <= Date.now()) return new Response(null, {status:404});
  return new Response(request.method === "HEAD" ? null : data, {headers:{
    "Content-Type":"image/jpeg", "Content-Length":String(data.byteLength),
    "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff", "X-Robots-Tag":"noindex"
  }});
}

export async function photoStage(env, body) {
  const {slot_id, job_id, brand, op} = body;
  const reject = () => Response.json({ok:false}, {status:409});
  if (!photoOrigin(env) || !slot_id || !job_id || !brand) return reject();
  const row = await env.DB.prepare(`SELECT c.publish_receipt_json, c.body_text, c.title, c.platform, c.format, j.video_meta_json
    FROM calendar_slots c JOIN jobs j ON j.job_id=c.job_id AND j.brand_slug=c.brand_slug
    WHERE c.slot_id=? AND c.job_id=? AND c.brand_slug=? AND c.status='dispatched'
      AND j.status NOT IN ('deleted','archived') AND coalesce(c.external_id,'')=''
      AND ((c.platform='tiktok' AND c.format IN ('photo','carousel')
        AND EXISTS (SELECT 1 FROM settings WHERE key='tiktok_publish_mode' AND lower(trim(value)) IN ('inbox','inbox_draft')))
        OR (c.platform='instagram' AND c.format='carousel'
        AND EXISTS (SELECT 1 FROM settings WHERE key='ig_publish_mode' AND lower(trim(value))='auto')))`
  ).bind(slot_id,job_id,brand).first();
  if (!row) return reject();
  const meta = JSON.parse(row.video_meta_json);
  const receipt = JSON.parse(row.publish_receipt_json);
  const ig = row.platform === "instagram";
  if (ig !== (body.platform === "instagram")) return reject();
  const ids = ig ? meta.carousel_file_ids : row.format === "photo" ? [meta.file_id_9x16] : meta.carousel_file_ids_9x16;
  const age = Date.now() - Date.parse(receipt?.dispatched_at);
  if (!Number.isFinite(age) || age < 0 || age > 15*60*1000 || receipt?.sealed ||
      !(ig ? igSlidesEligible(env,meta) : photoEligible(env,meta,row.format)) || receipt.mode !== (ig ? "ig_slides" : "photo_inbox") || receipt.stage !== "dispatched" ||
      receipt.confirmed_status) return reject();
  async function save() {
    const result = await env.DB.prepare(`UPDATE calendar_slots SET publish_receipt_json=?
      WHERE slot_id=? AND job_id=? AND brand_slug=? AND status='dispatched' AND publish_receipt_json=?`
    ).bind(JSON.stringify(receipt),slot_id,job_id,brand,row.publish_receipt_json).run();
    return result.meta?.changes === 1;
  }
  if (op === "claim") {
    if (receipt.lease || JSON.stringify(body.ids) !== JSON.stringify(ids)) return reject();
    receipt.lease = crypto.randomUUID();
    receipt.ids = ids;
    receipt.next_slide = 0;
    if (!await save()) return reject();
    let caption = row.body_text || "";
    if (!ig && row.format === "carousel") for (const locale of ["uk","ru","en"]) {
      caption = caption.replaceAll(t(locale,"cal_save_video"), t(locale,"cal_save_slides"));
    }
    // Only managed IG deliveries can mirror. Skip if this job has its own Threads slot.
    const mirror = ig && env.IG_CAROUSEL_THREADS_MIRROR === "enabled" && !meta.threads_post_id && Boolean(await env.DB.prepare(
      `SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM calendar_slots WHERE job_id=? AND platform='threads')`
    ).bind(job_id).first());
    return Response.json({ok:true,mirror,lease:receipt.lease,title:row.title,caption,origin:photoOrigin(env)});
  }
  if (!receipt.lease || body.lease !== receipt.lease || JSON.stringify(ids) !== JSON.stringify(receipt.ids)) return reject();
  if (op === "seal") {
    if (receipt.next_slide !== ids.length) return reject();
    receipt.sealed = true;
    if (!await save()) return reject();
    return Response.json({ok:true,sealed:true});
  }
  if (op !== "slide" || !Number.isInteger(body.index) || body.index !== receipt.next_slide ||
      body.index >= ids.length || typeof body.jpeg !== "string" ||
      body.jpeg.length > 5333336) return reject();
  let bytes;
  try {
    bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(body.jpeg)
      : Uint8Array.from(atob(body.jpeg), c=>c.charCodeAt(0));
  } catch { return reject(); }
  if (bytes.length > 4000000) return reject();
  if (bytes[0] !== 255 || bytes[1] !== 216 || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return reject();
  const key = crypto.randomUUID();
  const expires = Date.now() + 7200000;
  await env.TT_PHOTOS.put(key, bytes, {expirationTtl:7200,metadata:{expires}});
  receipt.next_slide++;
  if (!await save()) return reject();
  return Response.json({ok:true,url:photoOrigin(env)+"/tt-slides/"+key+".jpg"});
}
