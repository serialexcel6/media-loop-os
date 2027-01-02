// Use whole titles, preserving numbers and negation. Similar themes can have new angles.
function key(text) {
  if (typeof text !== "string") return "";
  return text.normalize("NFKC").toLowerCase()
    .replace(/['’ʼ]/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export async function topicHistory(env, brand, ledger) {
  const prior = [...ledger.blocked, ...ledger.sequels.map(item => item.title)];
  // The prompt ledger is capped and ranked by views. Include recent low-view posts
  // and pending suggestions even when they did not make that list.
  const recent = await env.DB.prepare(`
    SELECT title FROM (
      SELECT title FROM analytics_videos WHERE brand_slug=? AND trim(title)<>''
      ORDER BY datetime(published_at) DESC, id DESC LIMIT 120
    )
    UNION ALL SELECT title FROM (
      SELECT title FROM calendar_slots WHERE brand_slug=? AND status IN ('ready','published','dispatched','publishing','draft')
      AND trim(title)<>'' ORDER BY datetime(scheduled_utc) DESC LIMIT 120
    )
    UNION ALL SELECT topic FROM (
      SELECT topic FROM jobs WHERE brand_slug=? AND status='signal_pitch'
      ORDER BY created_at DESC LIMIT 60
    )`).bind(brand, brand, brand).all().catch(() => ({ results: [] }));
  return new Set([...prior, ...recent.results.map(row => row.title)].map(key).filter(Boolean));
}

export function freshSignals(candidates, history) {
  // Parallel model attempts must never suppress one another's candidates.
  const seen = new Set(history);
  return candidates.filter(signal => {
    const title = key(signal.title);
    const topic = key(signal.topic);
    if (!title || seen.has(title) || (topic && seen.has(topic))) return false;
    seen.add(title);
    if (topic) seen.add(topic);
    return true;
  });
}
