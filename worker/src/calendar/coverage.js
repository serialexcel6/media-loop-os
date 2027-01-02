export const comparable = `
  c.platform IN ('instagram','telegram','youtube','tiktok','threads')
  AND c.format NOT IN ('story','stories')
  AND (c.platform!='youtube' OR c.format IN ('shorts','long','video'))`;
export const windowSql = `
  c.status='published' AND ${comparable}
  AND datetime(c.scheduled_utc) BETWEEN datetime('now','-8 days') AND datetime('now','-1 day')`;
export const inboxSql = `
  c.platform='tiktok' AND l.analytics_id IS NULL AND c.external_id GLOB '*[^0-9]*'
  AND CASE WHEN json_valid(c.publish_receipt_json) THEN
    coalesce(json_extract(c.publish_receipt_json,'$.mode'),'') IN ('inbox','processing','photo_inbox')
    ELSE 0 END`;

export async function slotMetrics(env, slot) {
  if (slot.status !== "published" || !slot.external_id || slot.platform === "x") return "";
  const data = await env.DB.prepare(`
    SELECT a.views,a.likes,a.comments FROM calendar_slots c
    JOIN analytics_slot_links l ON l.slot_id=c.slot_id
    JOIN analytics_videos a ON a.id=l.analytics_id AND a.brand_slug=c.brand_slug
    WHERE c.slot_id=? AND c.brand_slug=? AND c.external_id=? AND ${comparable}
  `).bind(slot.slot_id, slot.brand_slug, slot.external_id).first().catch(() => null);
  if (!data) return "";
  const views = "👁 " + Number(data.views).toLocaleString("uk-UA");
  if (slot.platform === "telegram") return views;
  return views + "   ❤️ " + Number(data.likes) + "   💬 " + Number(data.comments);
}
