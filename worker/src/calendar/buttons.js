export function slotAction(action, id, back) {
  const base = `${action}:${id}`;
  const data = `${base}|${back}`;
  return new TextEncoder().encode(data).length <= 64 ? data : base;
}

export function slotLocation(arg) {
  const [id, from] = String(arg).split("|");
  const back = /^(today|week|gaps|later|check|links|p_[a-z]+)~\d{1,6}$/.test(from) ? from : "today";
  return { id, back };
}

// Keep the Telegram callback under 64 bytes and reject stale keyboards.
export async function templateRevision(brandSlug, tpl) {
  const data = new TextEncoder().encode(JSON.stringify([brandSlug, tpl]));
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash, 0, 8), b => b.toString(16).padStart(2, "0")).join("");
}

// A reminder flag can change immediately after Telegram receives a keyboard.
// Only bind fields identifying the actual material and delivery state.
const actionFields = ["brand_slug","status","scheduled_utc","platform","format","job_id",
  "target_tier","title","body_text","extra_text","drive_url","publish_receipt_json","external_id","external_url"];
export const actionValues = row => actionFields.map(k => row[k] ?? null);
export const sameSlot = actionFields.map(k => k + " IS ?").join(" AND ");
export async function slotButtonId(row) {
  const values = actionValues(row);
  // Keep existing reminder buttons valid until a public URL is attached.
  if (!row.external_url) values.pop();
  return row.slot_id + "!" + await templateRevision(row.brand_slug, [row.slot_id, ...values]);
}

export function validReceipt(slot) {
  try {
    const value = JSON.parse(slot.publish_receipt_json ?? "{}");
    if (value === null) return true;
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
  } catch {
    return false;
  }
}
