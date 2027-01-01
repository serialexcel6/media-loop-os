let _calTableReady = false;

export async function ensureCalendarTables(env) {
  if (_calTableReady) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS calendar_slots (
      slot_id TEXT PRIMARY KEY,
      brand_slug TEXT NOT NULL,
      scheduled_utc TEXT NOT NULL,
      platform TEXT NOT NULL,
      format TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'empty',
      job_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      body_text TEXT NOT NULL DEFAULT '',
      extra_text TEXT NOT NULL DEFAULT '',
      drive_url TEXT NOT NULL DEFAULT '',
      reminder_sent INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'template',
      template_key TEXT NOT NULL DEFAULT '',
      target_tier TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`
  ).run();
  await env.DB.prepare(`ALTER TABLE calendar_slots ADD COLUMN target_tier TEXT NOT NULL DEFAULT ''`).run().catch(() => {});
  await env.DB.prepare(`ALTER TABLE calendar_slots ADD COLUMN external_id TEXT NOT NULL DEFAULT ''`).run().catch(() => {});
  await env.DB.prepare(`ALTER TABLE calendar_slots ADD COLUMN external_url TEXT NOT NULL DEFAULT ''`).run().catch(() => {});
  await env.DB.prepare(`ALTER TABLE calendar_slots ADD COLUMN publish_receipt_json TEXT NOT NULL DEFAULT '{}'`).run().catch(() => {});
  _calTableReady = true;
}
