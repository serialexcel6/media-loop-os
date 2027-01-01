import {
  RENDER_WORKFLOW,
  dispatchWorkflow,
  sendText,
  tgApi,
  recordInterruption,
} from "../telegram.js";
import { fmtNum, t } from "../i18n.js";
import {
  PLATFORMS,
  prettyTier,
  isStaticTier,
  isCarouselTier,
  trimShort,
  formatKyivLabel,
  queueJson,
} from "./base.js";
import { templateRevision } from "./buttons.js";
import { weeklyPlan } from "./planning.js";
import { workFilter, workFields, workRef } from "./production.js";

// A production unit can supply at most one window on each compatible platform.
const productionTiers=new Set(["t1","t1_1","t2","t2_1","t3","t4","t5"]);
const productionTier=x=>x==="t1_2"?"t1_1":x==="t2_2"?"t2_1":x;
export const topicKey=x=>String(x||"").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();

export async function productionQueue(env,brand,now=new Date()){
  const plan=await weeklyPlan(env,brand,now);
  const units=[];
  for(const {s,j} of plan){
    if(j) continue;
    const tier=productionTier(s.target_tier);
    if(!productionTiers.has(tier)) continue;
    let unit=units.find(u=>u.tier===tier && !u.slots.some(x=>x.platform===s.platform));
    if(!unit){
      unit={tier,slots:[]};
      units.push(unit);
    }
    unit.slots.push(s);
  }
  if(!units.length) return units;
  const jobs=await env.DB.prepare(
    `SELECT job_id,topic,voice,status,script_json,video_meta_json,updated_at FROM jobs WHERE brand_slug=?
     AND status IN ('idea','signal_pitch','pending_pitch','queued','pending_approval','waiting_flow_assets')
     ORDER BY CASE WHEN status IN ('queued','pending_approval','waiting_flow_assets') THEN 0 ELSE 1 END,updated_at DESC,job_id LIMIT 200`
  ).bind(brand).all();
  const history=await env.DB.prepare(
    `SELECT platform,title,views,tier FROM analytics_videos WHERE brand_slug=? AND views>0 AND title!=''
     AND datetime(published_at)>=datetime('now','-90 days') ORDER BY views DESC LIMIT 150`
  ).bind(brand).all();
  const prior=await env.DB.prepare(
    `SELECT topic FROM jobs WHERE brand_slug=? AND status IN ('published','vaulted','scheduled','queued','pending_approval','waiting_flow_assets')
     ORDER BY updated_at DESC LIMIT 500`
  ).bind(brand).all();
  const used=new Set([...prior.results.map(x=>topicKey(x.topic)),...history.results.map(x=>topicKey(x.title))]);
  const ideas=[];
  for(const job of jobs.results){
    const meta=queueJson(job.video_meta_json), script=queueJson(job.script_json);
    if(["queued","pending_approval","waiting_flow_assets"].includes(job.status)){
      const u=units.find(x=>!x.active && x.tier===productionTier(meta.tier));
      if(u) u.active=job;
      continue;
    }
    const key=topicKey(job.topic);
    if(!key||used.has(key)||meta.media_missing||meta.broken_link) continue;
    const tier=productionTier(String(script.production_tier||script.recommended_tier||"").toLowerCase());
    ideas.push({job,key,tier,locked:!!script.production_tier,words:new Set(key.split(" ").filter(x=>x.length>=5))});
  }
  for(const unit of units){
    if(unit.active) continue;
    const relevant=history.results.filter(r=>unit.slots.some(s=>s.platform===r.platform) &&
      (!r.tier||productionTier(r.tier)===unit.tier)).slice(0,12);
    let best=-1;
    for(const idea of ideas){
      if(used.has(idea.key)) continue;
      if(idea.tier && idea.tier!==unit.tier && !(["t1","t2"].includes(idea.tier)&&unit.tier===idea.tier+"_1"&&!idea.locked)) continue;
      const related=relevant.find(r=>topicKey(r.title).split(" ").some(w=>idea.words.has(w)));
      const score=(idea.tier===unit.tier?4:idea.tier?1:0)+(related?2:0);
      if(score<=best) continue;
      best=score;
      unit.idea=idea.job;
      unit.related=related;
    }
    if(unit.idea){
      used.add(topicKey(unit.idea.topic));
      unit.key=await templateRevision(brand,[unit.tier,unit.slots.map(s=>[s.slot_id,s.platform,s.format,s.scheduled_utc]),unit.idea]);
    }
  }
  return units;
}

// Reply to the original card without copying its approval buttons.
export async function showOrigin(env,chatId,brand,lang,arg){
  const token=env.TELEGRAM_BOT_TOKEN;
  const match=/^([1-9]\d{0,15})\.([a-f0-9]{16})$/.exec(arg);
  const j=match && await env.DB.prepare(`SELECT ${workFields} FROM jobs WHERE ${workFilter}
    AND status!='queued' AND telegram_message_id=? LIMIT 1`).bind(brand,Number(match[1])).first();
  if(!j || await workRef(brand,j)!==match[2]) return sendText(token,chatId,t(lang,"cal_changed_pick"));
  const reply=await tgApi(token,"sendMessage",{chat_id:chatId,text:t(lang,"work_jump")+"\n"+trimShort(j.topic,110),
    reply_parameters:{message_id:j.telegram_message_id,allow_sending_without_reply:false}});
  if(reply?.error_code===400) return sendText(token,chatId,t(lang,"work_missing")+" #"+trimShort(j.job_id,40));
}

export async function queueScreen(env,chatId,msgId,brand,lang,action,arg){
  const units=await productionQueue(env,brand);
  const kb=[], lines=[t(lang,"prod_title")];
  const label=u=>prettyTier(u.tier)+" · "+u.slots.map(x=>PLATFORMS[x.platform].short).join("+");
  if(action==="cal_review"){
    const u=units.find(x=>x.key && x.key===arg);
    if(!u) return sendText(env.TELEGRAM_BOT_TOKEN,chatId,t(lang,"cal_changed_pick"));
    const script=queueJson(u.idea.script_json);
    lines.push(label(u),...u.slots.map(s=>PLATFORMS[s.platform].short+" · "+formatKyivLabel(s.scheduled_utc)),
      "",trimShort(u.idea.topic,240),trimShort(String(script.hook||""),320));
    if(u.related) lines.push("",t(lang,"prod_related")+" · "+u.related.platform+" · "+fmtNum(lang,u.related.views)+" 👁",trimShort(u.related.title,100));
    lines.push("",t(lang,"prod_hint"));
    kb.push([{text:t(lang,"prod_start")+" · "+prettyTier(u.tier),callback_data:"cal_produce:"+u.key}]);
    kb.push([{text:t(lang,"prod_title"),callback_data:"cal_queue:0"}]);
  } else {
    const page=Math.min(Number(arg)>>>0,Math.max(0,Math.ceil(units.length/5)-1));
    kb.push([{text:t(lang,"work_title"),callback_data:"cal_work:0"}]);
    lines.push(t(lang,"prod_counts",{n:units.length,active:units.filter(u=>u.active).length,ideas:units.filter(u=>u.idea).length,missing:units.filter(u=>!u.idea&&!u.active).length}));
    for(const [i,u] of units.slice(page*5,page*5+5).entries()){
      const pos=String(page*5+i+1)+". "+label(u);
      lines.push("",pos+" · "+formatKyivLabel(u.slots[0].scheduled_utc));
      const job=u.active||u.idea;
      lines.push(job?(u.active?"⏳ ":"💡 ")+trimShort(job.topic,100):t(lang,"prod_need"));
      if(u.active && queueJson(job.video_meta_json).dispatch_uncertain) lines.push(t(lang,"prod_check"));
      if(!u.active) kb.push([{text:(u.idea?"💡 ":"🔍 ")+pos,callback_data:u.idea?"cal_review:"+u.key:"discover_signals:2|"+u.tier.split("_")[0]}]);
    }
    const nav=[];
    if(page)nav.push({text:"‹",callback_data:"cal_queue:"+(page-1)});
    if((page+1)*5<units.length)nav.push({text:"›",callback_data:"cal_queue:"+(page+1)});
    if(nav.length)kb.push(nav);
  }
  kb.push([{text:t(lang,"cal_plan"),callback_data:"cal_plan:0"}]);
  return tgApi(env.TELEGRAM_BOT_TOKEN,msgId?"editMessageText":"sendMessage",{chat_id:chatId,...(msgId?{message_id:msgId}:{}),text:lines.join("\n"),reply_markup:{inline_keyboard:kb}});
}

export async function startProduction(env,chatId,brand,lang,key){
  const note=k=>sendText(env.TELEGRAM_BOT_TOKEN,chatId,t(lang,k));
  const unit=(await productionQueue(env,brand)).find(u=>u.key && u.key===key);
  if(!unit) return note("cal_changed_pick");
  const {idea:j,tier}=unit;
  const meta={...queueJson(j.video_meta_json),tier,production_key:key};
  if(isStaticTier(tier)||isCarouselTier(tier)) meta.visual_style=tier.endsWith("_1")?"photo":"pure";
  const claimed=await env.DB.prepare(
    `UPDATE jobs SET status='queued',video_meta_json=?,updated_at=datetime('now')
     WHERE job_id=? AND brand_slug=? AND status=? AND topic=? AND script_json IS ? AND video_meta_json IS ?
     AND NOT EXISTS (SELECT 1 FROM jobs WHERE brand_slug=? AND topic=? AND status IN ('queued','pending_approval','waiting_flow_assets','published','scheduled','vaulted'))
     AND NOT EXISTS (SELECT 1 FROM json_each(?) w WHERE NOT EXISTS (
       SELECT 1 FROM calendar_slots WHERE slot_id=json_extract(w.value,'$.slot_id') AND brand_slug=?
       AND body_text='' AND title='' AND drive_url='' AND extra_text=''
       AND scheduled_utc=json_extract(w.value,'$.scheduled_utc') AND scheduled_utc>? AND status='empty' AND job_id=''
       AND target_tier=json_extract(w.value,'$.target_tier') AND platform=json_extract(w.value,'$.platform') AND format=json_extract(w.value,'$.format')))`
  ).bind(JSON.stringify(meta),j.job_id,brand,j.status,j.topic,j.script_json,j.video_meta_json,brand,j.topic,JSON.stringify(unit.slots),brand,new Date().toISOString()).run();
  if(!claimed.meta?.changes) return note("cal_changed_pick");
  const mode=tier==="t4"?"t4_kit":tier==="t5"?"t5_kit":"render";
  const result=await dispatchWorkflow(env,RENDER_WORKFLOW,{brand,topic:j.topic,voice:j.voice||"Algenib",job_id:j.job_id,mode,tier:tier.split("_")[0]}).catch(()=>({uncertain:true}));
  if(result.ok) return sendText(env.TELEGRAM_BOT_TOKEN,chatId,t(lang,"prod_started")+" · "+prettyTier(tier)+" · "+trimShort(j.topic,100));
  if(result.uncertain||result.status>=500||result.status===408){
    await env.DB.prepare("UPDATE jobs SET video_meta_json=json_set(video_meta_json,'$.dispatch_uncertain',1) WHERE job_id=? AND brand_slug=? AND status='queued' AND video_meta_json=?")
      .bind(j.job_id,brand,JSON.stringify(meta)).run();
    await recordInterruption(env,{brandSlug:brand,jobId:j.job_id,reason:"Production dispatch status unknown. Check GitHub before retry."});
    return note("prod_check");
  }
  await env.DB.prepare("UPDATE jobs SET status=?,video_meta_json=?,updated_at=? WHERE job_id=? AND brand_slug=? AND status='queued' AND video_meta_json=?")
    .bind(j.status,j.video_meta_json,j.updated_at,j.job_id,brand,JSON.stringify(meta)).run();
  return note("p_toast_launch_err");
}
