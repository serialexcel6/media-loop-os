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

export function photoEligible(env, meta) {
  if (env.TT_SINGLE) return false;
  const ids = meta.carousel_file_ids_9x16;
  return Boolean(photoOrigin(env) && ["t2", "t2_1"].includes(meta.tier) &&
    Array.isArray(ids) && ids.length >= 2 && ids.length <= 35 &&
    (!meta.slide_count || meta.slide_count === ids.length) &&
    ids.every(id => typeof id === "string" && /^[\w-]+$/.test(id)) &&
    new Set(ids).size === ids.length && !meta.tiktok_publish_id);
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
  if (env.TT_SINGLE) return singleDraft(env,body);
  const {slot_id, job_id, brand, op} = body;
  const reject = () => Response.json({ok:false}, {status:409});
  if (!photoOrigin(env) || !slot_id || !job_id || !brand) return reject();
  const row = await env.DB.prepare(`SELECT c.publish_receipt_json, c.body_text, c.title, j.video_meta_json
    FROM calendar_slots c JOIN jobs j ON j.job_id=c.job_id AND j.brand_slug=c.brand_slug
    WHERE c.slot_id=? AND c.job_id=? AND c.brand_slug=? AND c.status='dispatched'
      AND c.platform='tiktok' AND c.format='carousel' AND j.status NOT IN ('deleted','archived')
      AND EXISTS (SELECT 1 FROM settings WHERE key='tiktok_publish_mode' AND lower(trim(value)) IN ('inbox','inbox_draft'))`
  ).bind(slot_id,job_id,brand).first();
  if (!row) return reject();
  const receipt=JSON.parse(row.publish_receipt_json);
  async function save() {
    const result = await env.DB.prepare(`UPDATE calendar_slots SET publish_receipt_json=?
      WHERE slot_id=? AND job_id=? AND brand_slug=? AND status='dispatched' AND publish_receipt_json=?`
    ).bind(JSON.stringify(receipt),slot_id,job_id,brand,row.publish_receipt_json).run();
    return result.meta?.changes === 1;
  }
  return stage(env,body,row,save,receipt,reject);
}

async function stage(env,body,row,save,receipt,reject) {
  const {op}=body;
  const meta = JSON.parse(row.video_meta_json);
  const age = Date.now() - Date.parse(receipt?.dispatched_at);
  if (!Number.isFinite(age) || age < 0 || age > 15*60*1000 || receipt?.sealed ||
      !photoEligible(env,meta) || receipt.mode !== "photo_inbox" || receipt.stage !== "dispatched" ||
      receipt.confirmed_status) return reject();
  if (op === "claim") {
    if (receipt.lease || JSON.stringify(body.ids) !== JSON.stringify(meta.carousel_file_ids_9x16)) return reject();
    receipt.lease = crypto.randomUUID();
    receipt.next_slide = 0;
    if (!await save()) return reject();
    let caption = row.body_text || "";
    for (const locale of ["uk","ru","en"]) {
      caption = caption.replaceAll(t(locale,"cal_save_video"), t(locale,"cal_save_slides"));
    }
    return Response.json({ok:true,lease:receipt.lease,title:row.title,caption,origin:photoOrigin(env)});
  }
  if (!receipt.lease || body.lease !== receipt.lease) return reject();
  if (op === "seal") {
    if (receipt.next_slide !== meta.carousel_file_ids_9x16.length) return reject();
    receipt.sealed = true;
    if (!await save()) return reject();
    return Response.json({ok:true,sealed:true});
  }
  if (op !== "slide" || !Number.isInteger(body.index) || body.index !== receipt.next_slide ||
      body.index >= meta.carousel_file_ids_9x16.length || typeof body.jpeg !== "string" ||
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

// Temporary Inbox-only pilot. Keep the scheduler disconnected in this deployment.
async function singleDraft(env, body) {
  const reject = () => Response.json({ok:false},{status:409});
  const origin = photoOrigin(env);
  if (!origin || Date.now() >= Date.parse('2026-12-30T16:30:00Z')) return reject();
  const row = await env.DB.prepare(`SELECT s.value, c.slot_id,c.job_id,c.brand_slug,c.title,c.body_text,j.video_meta_json
    FROM settings s JOIN calendar_slots c ON c.slot_id=json_extract(s.value,'$.slot')
    JOIN jobs j ON c.job_id=j.job_id AND j.brand_slug=c.brand_slug
    WHERE s.key='tt_inbox_once_676' AND c.job_id=json_extract(s.value,'$.job')
      AND c.status='ready' AND c.reminder_sent=0 AND c.platform='tiktok' AND c.format='carousel'
      AND j.status='scheduled' AND c.external_id='' AND c.publish_receipt_json='{}'
      AND EXISTS(SELECT 1 FROM settings WHERE key='tiktok_publish_mode' AND value='inbox')`).first();
  if (!row) return reject();
  const meta=JSON.parse(row.video_meta_json), state=JSON.parse(row.value);
  const ids=meta.carousel_file_ids_9x16;
  if (!photoEligible({...env,TT_SINGLE:''},meta) || ids.length!==5 || state.sealed) return reject();
  if (body.op==='probe' && !state.probe && !state.lease) {
    state.probe=true;
    const key=crypto.randomUUID();
    const bytes=Uint8Array.from(atob(body.jpeg),c=>c.charCodeAt(0));
    if(bytes.length>50000 || bytes[0]!==255 || bytes[1]!==216) return reject();
    const updated=await env.DB.prepare("UPDATE settings SET value=? WHERE key='tt_inbox_once_676' AND value=?").bind(JSON.stringify(state),row.value).run();
    if(updated.meta?.changes!==1) return reject();
    await env.TT_PHOTOS.put(key,bytes,{expirationTtl:180,metadata:{expires:Date.now()+180000}});
    return Response.json({ok:true,url:origin+'/tt-slides/'+key+'.jpg'});
  }
  if(!state.probe) return reject();
  if (body.op==='pilot') {
    if(state.lease) return reject();
    return Response.json({ok:true,brand:row.brand_slug,job:row.job_id,slot:row.slot_id,ids});
  }
  if (body.job_id!==row.job_id || body.brand!==row.brand_slug || body.slot_id!==row.slot_id) return reject();

  async function save(){
    const outcome=await env.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key='tt_inbox_once_676' AND value=?").bind(JSON.stringify(state),row.value).run();
    return outcome.meta?.changes===1;
  }
  return stage({TT_PHOTO_INBOX:'enabled',TT_PHOTOS:env.TT_PHOTOS,WORKER_PUBLIC_URL:origin},body,row,save,state,reject);
}
