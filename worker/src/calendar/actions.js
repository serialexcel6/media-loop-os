import { sendText, tgApi } from "../telegram.js";
import { getActiveBrand } from "../brands.js";
import { getUiLang, t } from "../i18n.js";
import { ensureCalendarTables } from "./tables.js";
import { weeklyPlan } from "./planning.js";
import { slotLocation, slotButtonId } from "./buttons.js";
import { sendSlotCard, showPlan } from "./cards.js";
import { resumeProduction, workScreen } from "./production.js";
import { showOrigin, queueScreen, startProduction } from "./queue.js";
import { showChecklist } from "./manual.js";
import { slotActions, retireLaunch } from "./slotActions.js";
import { crossPostActions } from "./crossPostActions.js";
import { assetActions } from "./assetActions.js";
import { planActions } from "./planActions.js";
export async function handleCalendarCallback(env, ctx, chatId, cb, action, arg) {
  const lang = await getUiLang(env);
  if (!action.startsWith("cal_")) return false;
  const token = env.TELEGRAM_BOT_TOKEN;
  const msgId = cb?.message?.message_id || null;
  const brandSlug = await getActiveBrand(env);
  let checkedSlot = null;
  if (["cal_help","cal_done","cal_del","cal_ready","cal_snooze","cal_gen","cal_pub_now"].includes(action)) {
    const {id,back} = slotLocation(arg);
    const key = id.split("!")[0];
    checkedSlot = await env.DB.prepare("SELECT * FROM calendar_slots WHERE slot_id=? AND brand_slug=?")
      .bind(key,brandSlug).first();
    if (!checkedSlot || id !== await slotButtonId(checkedSlot)) {
      const closed = checkedSlot?.status === "published";
      await tgApi(token,"answerCallbackQuery",{callback_query_id:cb.id,
        text:t(lang,closed ? "cal_toast_already_pub" : checkedSlot ? "cal_review_current" : "cal_slot_missing")});
      if (checkedSlot && action === "cal_pub_now") await retireLaunch(token, chatId, cb, checkedSlot, lang);
      // Older Stage 2 messages have only the ID. Keep their original report intact.
      if (checkedSlot && !closed && checkedSlot.status !== "skipped")
        await sendSlotCard(env,chatId,key,null,back);
      return true;
    }
    if (action === "cal_help") {
      await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id });
      await showChecklist(env, lang, chatId, checkedSlot);
      return true;
    }
    arg = action === "cal_del" ? key + "|" + back : key;
  }
  if(["cal_work","cal_resume","cal_origin","cal_queue","cal_review","cal_produce"].includes(action)){
    await tgApi(token,"answerCallbackQuery",{callback_query_id:cb.id});
    if(action==="cal_work") await workScreen(env,chatId,msgId,brandSlug,lang,arg);
    else if(action==="cal_resume") await resumeProduction(env,chatId,brandSlug,lang,arg);
    else if(action==="cal_origin") await showOrigin(env,chatId,brandSlug,lang,arg);
    else if(action==="cal_produce") await startProduction(env,chatId,brandSlug,lang,arg);
    else await queueScreen(env,chatId,msgId,brandSlug,lang,action,arg);
    return true;
  }
  const fromPlan=action==="cal_match";
  let selection=null;
  if(action==="cal_plan" || fromPlan){
    await tgApi(token,"answerCallbackQuery",{callback_query_id:cb.id});
    if(!fromPlan) {
      await showPlan(env,brandSlug,lang,chatId,msgId,arg);
      return true;
    }
    selection=(await weeklyPlan(env,brandSlug)).find(x=>x.j && x.key===arg);
    if(!selection){
      await sendText(token,chatId,t(lang,"cal_changed_pick"));
      return true;
    }
    action="cal_attach";
    arg=selection.s.slot_id+"|"+selection.j.job_id;
  }
  if (!["cal_links", "cal_autotime", "cal_view", "cal_open", "cal_fill_next", "cal_tpl_toggle"].includes(action)) await ensureCalendarTables(env);

  const request = { env, ctx, chatId, cb, action, arg, lang, token, msgId, brandSlug, checkedSlot, fromPlan, selection };
  if (await planActions(request)) return true;
  if (await assetActions(request)) return true;
  if (await crossPostActions(request)) return true;
  if (await slotActions(request)) return true;
  return false;
}
