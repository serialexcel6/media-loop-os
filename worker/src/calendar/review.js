import { t } from "../i18n.js";
import { tgApi } from "../telegram.js";
import { PLATFORMS, formatKyivLabel, trimShort } from "./base.js";
import { slotAction } from "./buttons.js";
import { comparable, inboxSql } from "./coverage.js";

// Explain missing links without attaching candidates or re-running delivery.
export async function reviewLinks({ env, brandSlug, lang, token, chatId, msgId, arg }) {
  const buttons = [];
  const lines = [t(lang, "review_links"), t(lang, "review_period")];
  try {
    const { results } = await env.DB.prepare(`
      SELECT c.slot_id,c.scheduled_utc,c.platform,c.title,
        CASE
          WHEN datetime(c.scheduled_utc)>datetime('now','-1 day') THEN 'review_recent'
          WHEN ${inboxSql} THEN 'review_inbox'
          WHEN trim(c.external_id)!='' THEN 'review_id'
          ELSE CASE (SELECT count(*) FROM analytics_videos a
            WHERE a.brand_slug=c.brand_slug AND a.platform=c.platform
              AND NOT EXISTS (SELECT 1 FROM analytics_slot_links used WHERE used.analytics_id=a.id)
              AND abs(unixepoch(a.published_at)-unixepoch(c.scheduled_utc))<=3600)
              WHEN 0 THEN 'review_none' WHEN 1 THEN 'review_check' ELSE 'review_many' END
        END AS reason
      FROM calendar_slots c LEFT JOIN analytics_slot_links l ON c.slot_id=l.slot_id
      WHERE c.brand_slug=? AND c.status='published' AND l.analytics_id IS NULL
        AND ${comparable}
        AND datetime(c.scheduled_utc) BETWEEN datetime('now','-14 days') AND datetime('now')
      ORDER BY datetime(c.scheduled_utc) DESC,c.slot_id
    `).bind(brandSlug).all();
    const pages = Math.max(1, Math.ceil(results.length / 5));
    const page = Math.min(pages - 1, /^\d{1,6}$/.test(arg) ? Number(arg) : 0);
    const visible = results.slice(page * 5, page * 5 + 5);
    lines[0] += " · " + results.length;
    lines.push("", t(lang, results.length ? "review_hint" : "review_empty"));
    for (const [index, slot] of visible.entries()) {
      const label = (index + 1) + ". " + PLATFORMS[slot.platform].short + " · " + formatKyivLabel(slot.scheduled_utc);
      lines.push("", label, trimShort(slot.title, 58), t(lang, slot.reason));
      const data = slotAction("cal_open", slot.slot_id, "links~" + page);
      if (new TextEncoder().encode(data).length <= 64) buttons.push([{ text: label, callback_data: data }]);
    }
    if (buttons.length) lines.push("", t(lang, "review_open"));
    const navigation = [];
    if (page) navigation.push({ text: "‹", callback_data: "cal_links:" + (page - 1) });
    navigation.push({ text: "↻ " + (page + 1) + "/" + pages, callback_data: "cal_links:" + page });
    if (page + 1 < pages) navigation.push({ text: "›", callback_data: "cal_links:" + (page + 1) });
    buttons.push(navigation);
  } catch {
    lines.push(t(lang, "cal_links_unavailable"));
  }
  buttons.push([
    { text: t(lang, "cal_check"), callback_data: "cal_check:0" },
    { text: t(lang, "cal_btn_back_cal"), callback_data: "cal_view:today" }
  ]);
  await tgApi(token, msgId ? "editMessageText" : "sendMessage", {
    chat_id: chatId, ...(msgId ? { message_id: msgId } : {}),
    text: lines.join("\n"), disable_web_page_preview: true, reply_markup: { inline_keyboard: buttons }
  });
}
