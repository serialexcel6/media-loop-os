import { getActiveBrand } from "./brands.js";
import { getUiLang, t } from "./i18n.js";
import { dispatchWorkflow, getKyivDateParts, tgApi } from "./telegram.js";

const query = (env, sql, ...values) => env.DB.prepare(sql).bind(...values);
const send = (env, text, reply_markup) => tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
  chat_id: env.TELEGRAM_CHAT_ID, text, reply_markup, link_preview_options:{is_disabled:true}
});
const button = (text, key) => ({text,callback_data:"tts:"+key});
const today = () => getKyivDateParts().ymd;
const published = row => getKyivDateParts(new Date(row.published_at)).ymd;
const stamp = row => {
  const {ymd,hhmm}=getKyivDateParts(new Date(row.published_at));
  return ymd+" "+hhmm;
};
const identify = row => stamp(row)+" · "+(row.title || "").slice(0,90)+"\nID "+row.video_id;
const post = (env, brand, id) => query(env,
  "SELECT * FROM analytics_videos WHERE brand_slug=? AND platform='tiktok' AND video_id=? AND datetime(published_at) IS NOT NULL",
  brand,id).first();

export async function cleanScreens(env) {
  return query(env, "DELETE FROM tt_screen_requests WHERE expires<=?", Date.now()).run();
}

function checked(raw, row) {
  if (!raw || !/^\d{4}-\d\d-\d\d$/.test(raw.updated) ||
      !Number.isFinite(Date.parse(raw.updated)) || new Date(raw.updated).toISOString().slice(0,10)!==raw.updated ||
      raw.updated < published(row) || raw.updated > today()) return null;
  const out = {updated:raw.updated, kind:raw.kind};
  for (const k of ["likes","comments","shares","saves","followers"]) {
    if (!Number.isSafeInteger(raw[k]) || raw[k]<0 || raw[k]>1e10) return null;
    out[k]=raw[k];
  }
  if (!Array.isArray(raw.views_display) || raw.views_display.length!==2 ||
      !raw.views_display.every(x=>typeof x==="string" && /^[0-9,.]{1,14}K?$/.test(x))) return null;
  out.views_display=raw.views_display;
  const within = (x,max) => Number.isFinite(x) && x>=0 && x<=max;
  if (raw.kind==="video" && within(raw.completion_pct,100) && within(raw.avg_seconds,9999)) {
    out.completion_pct=raw.completion_pct;
    out.avg_seconds=raw.avg_seconds;
  } else if (raw.kind==="carousel" && Number.isInteger(raw.photos) && raw.photos>=2 && raw.photos<=100 &&
             within(raw.avg_photos,raw.photos) && raw.avg_photos>=1) {
    out.avg_photos=raw.avg_photos;
    out.photos=raw.photos;
  } else return null;
  // TikTok may return /video/ links for photo posts. A missing duration alone
  // proves neither format. Prefer the measured layout for ambiguous records.
  if (row.url.includes("/photo/") && raw.kind!=="carousel") return null;
  if (row.duration_sec>0 && row.url.includes("/video/") && raw.kind!=="video") return null;
  return out;
}

export async function statsAction(env, key) {
  const lang=await getUiLang(env), brand=await getActiveBrand(env);
  const msg=k=>t(lang,"tts_"+k);
  await cleanScreens(env);
  if (/^list\d{1,5}$/.test(key)) {
    const offset=Number(key.slice(4));
    const rows=(await query(env,`SELECT v.*, (SELECT max(day) FROM tt_screen_history h
      WHERE h.brand=v.brand_slug AND h.post=v.video_id) AS last_day
      FROM analytics_videos v WHERE platform='tiktok' AND brand_slug=? AND datetime(published_at) IS NOT NULL
      AND video_id NOT GLOB '*[^0-9]*' AND length(video_id) BETWEEN 1 AND 25
      ORDER BY CASE WHEN datetime(spike_alerted_at)>datetime('now','-48 hours')
        AND (last_day IS NULL OR last_day<date('now','-1 day')) AND NOT EXISTS
        (SELECT 1 FROM tt_screen_requests r WHERE r.brand=v.brand_slug AND r.post=v.video_id)
        THEN 0 ELSE 1 END, datetime(published_at) DESC, video_id LIMIT 7 OFFSET ?`,brand,offset).all()).results;
    const keys=rows.slice(0,6).map(r=>[button((r.last_day?"✅ ":"")+stamp(r)+" "+(r.title||r.video_id).slice(0,36),"pick"+r.video_id)]);
    const nav=[];
    if(offset) nav.push(button("←","list"+Math.max(0,offset-6)));
    if(rows.length>6) nav.push(button("→","list"+(offset+6)));
    if(nav.length) keys.push(nav);
    return send(env,rows.length?msg("pick"):msg("empty"),{inline_keyboard:keys});
  }
  if (/^pick\d{1,25}$/.test(key)) {
    const id=key.slice(4), row=await post(env,brand,id);
    if (!row) return send(env,msg("empty"));
    const last=await query(env,"SELECT day,payload FROM tt_screen_history WHERE brand=? AND post=? ORDER BY day DESC LIMIT 1",brand,id).first();
    const info=last?"\n"+msg("last")+"\n"+summary(lang,JSON.parse(last.payload)):"";
    const nonce=crypto.randomUUID();
    const result=await send(env,identify(row)+info+"\n\n"+msg("reply"),{
      inline_keyboard:[[button(msg("cancel"),"no"+nonce)]]
    });
    if (!result.ok || !result.result.message_id) return;
    // A new prompt replaces only an unused prompt. Never steal an active review.
    const res=await query(env,`INSERT INTO tt_screen_requests(id,brand,post,prompt,expires,state)
      VALUES(?,?,?,?,?,'open') ON CONFLICT(brand,post) DO UPDATE SET
      id=excluded.id,prompt=excluded.prompt,expires=excluded.expires WHERE state='open'`,
      nonce,brand,id,result.result.message_id,Date.now()+1800000).run();
    if (!res.meta.changes) return send(env,msg("busy"));
    return;
  }
  const cancel=key.startsWith("no"), token=key.slice(cancel?2:3);
  if(cancel) {
    await query(env,"DELETE FROM tt_screen_requests WHERE id=? AND brand=?",token,brand).run();
    return send(env,msg("closed"));
  }
  if(!key.startsWith("yes")) return;
  const r=await query(env,"SELECT * FROM tt_screen_requests WHERE id=? AND brand=? AND state='review'",token,brand).first();
  if (!r) return send(env,msg("closed"));
  const [saved]=await env.DB.batch([
    query(env,`INSERT INTO tt_screen_history(brand,post,day,payload)
      SELECT brand,post,json_extract(preview,'$.updated'),preview FROM tt_screen_requests
      WHERE id=? AND brand=? AND state='review' AND expires>? AND EXISTS
        (SELECT 1 FROM analytics_videos WHERE brand_slug=? AND platform='tiktok' AND video_id=?)
      ON CONFLICT DO NOTHING`,token,brand,Date.now(),brand,r.post),
    query(env,"DELETE FROM tt_screen_requests WHERE id=? AND brand=?",token,brand)
  ]);
  return send(env,msg(saved.meta.changes?"saved":"unchanged"));
}

export function perThousand(d) {
  const labels=d.views_display || [];
  const exact=labels.find(x=>/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(x));
  const rounded=labels.filter(x=>/^\d+(?:\.\d)?K$/.test(x)).sort((a,b)=>Number(b.includes("."))-Number(a.includes(".")))[0];
  const views=exact ? Number(exact.replaceAll(",","")) : parseFloat(rounded)*1000;
  if (!(views>0) || !Number.isSafeInteger(d.followers) || d.followers<0) return "";
  return (exact?"":"≈")+(1000*d.followers/views).toFixed(2);
}

export async function recentSpike(env,brand) {
  return env.DB.prepare(`SELECT v.video_id FROM analytics_videos v
    WHERE v.brand_slug=? AND v.platform='tiktok' AND datetime(v.published_at) IS NOT NULL
    AND v.video_id NOT GLOB '*[^0-9]*' AND length(v.video_id) BETWEEN 1 AND 25
    AND datetime(v.spike_alerted_at) BETWEEN datetime('now','-48 hours') AND datetime('now')
    AND NOT EXISTS (SELECT 1 FROM tt_screen_history h WHERE h.brand=v.brand_slug AND h.post=v.video_id
      AND h.day>=date(v.spike_alerted_at))
    AND NOT EXISTS (SELECT 1 FROM tt_screen_requests r WHERE r.brand=v.brand_slug AND r.post=v.video_id AND r.expires>?)
    ORDER BY datetime(v.spike_alerted_at) DESC LIMIT 1`).bind(brand,Date.now()).first();
}

function summary(lang,d) {
  const rate=perThousand(d);
  const icon=d.kind==="video"?"🎬 ":"🖼 ";
  const metric=d.kind==="video"?d.avg_seconds+" s · "+d.completion_pct+"%":d.avg_photos+" / "+d.photos;
  return d.updated+" · "+d.views_display.join(" · ")+" 👁\n"+icon+t(lang,"tts_"+d.kind)+" "+metric+
    "\n❤️ "+d.likes+"   💬 "+d.comments+"   ↗ "+d.shares+"   🔖 "+d.saves+"   👤 +"+d.followers+(rate?"\n"+rate+" "+t(lang,"tts_rate"):"");
}

export async function statsImage(env,m) {
  const prompt=m.reply_to_message?.message_id;
  if (!prompt || !m.reply_to_message.from?.is_bot) return;
  const brand=await getActiveBrand(env);
  const r=await query(env,"SELECT id FROM tt_screen_requests WHERE brand=? AND prompt=? AND state='open' AND expires>?",
    brand,prompt,Date.now()).first();
  if(!r) return;
  const file=m.photo?.at(-1) || m.document;
  const lang=await getUiLang(env);
  if (m.media_group_id || !file?.file_id || file.file_size>12000000 ||
      (m.document && !["image/jpeg","image/png"].includes(file.mime_type))) return send(env,t(lang,"tts_single"));
  const result=await query(env,`UPDATE tt_screen_requests SET file_ref=?,state='queued'
    WHERE id=? AND state='open' AND expires>?`,file.file_id,r.id,Date.now()).run();
  if (!result.meta.changes) return;
  const job=await dispatchWorkflow(env,"tiktok-screen.yml",{request_id:r.id}).catch(()=>null);
  if (!job?.ok) {
    const clear=await query(env,"DELETE FROM tt_screen_requests WHERE id=? AND state='queued'",r.id).run();
    if(clear.meta.changes) return send(env,t(lang,"tts_failed"));
  } else return send(env,t(lang,"tts_wait"));
}

export async function statsResult(env,body) {
  const reject=()=>Response.json({ok:false},{status:409});
  const id=body?.request_id;
  if (typeof id!=="string" || !/^[a-f0-9-]{36}$/.test(id)) return reject();
  const brand=await getActiveBrand(env);
  const r=await query(env,"SELECT * FROM tt_screen_requests WHERE id=? AND brand=? AND expires>?",id,brand,Date.now()).first();
  if(!r) return reject();
  if(body.op==="claim" && r.state==="queued") {
    const take=await query(env,"UPDATE tt_screen_requests SET state='reading', file_ref=NULL WHERE id=? AND state='queued' AND expires>?",id,Date.now()).run();
    if (!take.meta.changes) return reject();
    return Response.json({ok:true,file_id:r.file_ref},{headers:{"Cache-Control":"no-store"}});
  }
  if (body.op!=="result" || r.state!=="reading") return reject();
  const lang=await getUiLang(env), row=await post(env,brand,r.post);
  const data=row && checked(body.metrics,row);
  if(!data) {
    const del=await query(env,"DELETE FROM tt_screen_requests WHERE id=? AND state='reading'",id).run();
    if(del.meta.changes) await send(env,t(lang,"tts_failed"));
    return Response.json({ok:true,review:false});
  }
  const saved=await query(env,"UPDATE tt_screen_requests SET state='review',preview=? WHERE id=? AND state='reading' AND expires>?",
    JSON.stringify(data),id,Date.now()).run();
  if(!saved.meta.changes) return reject();
  const result=await send(env,identify(row)+"\n\n"+summary(lang,data)+"\n\n"+t(lang,"tts_review"),{
    inline_keyboard:[[button(t(lang,"tts_ok"),"yes"+id),button(t(lang,"tts_cancel"),"no"+id)]]
  });
  if (!result.ok) {
    await query(env,"DELETE FROM tt_screen_requests WHERE id=? AND state='review'",id).run();
    return reject();
  }
  return Response.json({ok:true,review:true});
}
