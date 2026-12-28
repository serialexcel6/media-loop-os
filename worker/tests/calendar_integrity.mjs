import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import {
  syncCalendarWindow, handleCalendarCallback,
  repackUnpublishedCalendar, finalizeCalendarSlotResult,
} from '../src/calendar.js';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const brand = 'default';
const later = new Date(Date.now() + 86400000).toISOString();
const sync = env => syncCalendarWindow(env, brand, { force: true });
const action = (env, name, id) => handleCalendarCallback(env, {}, 1, { id: 'test' }, name, id);
const finalize = (env, status) => finalizeCalendarSlotResult(env, { slotId: 'yt', status });
const jobStatus = env => env.sql.prepare("SELECT status FROM jobs WHERE job_id='j'").get().status;
const slot = (env, id) => env.sql.prepare("SELECT * FROM calendar_slots WHERE slot_id=?").get(id);

function setup(t) {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, result: true }));
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(schema);
  sql.exec("INSERT INTO settings(key,value) VALUES ('calendar_tpl_ver_default','10')");
  const env = { sql, DB: {
    prepare(query) {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first() {
          if (env.failRead && query.includes('AS snapshot')) throw Error('snapshot unavailable');
          return sql.prepare(query).get(...args);
        },
        async all() {
          if (env.failRead && query.includes("status IN ('ready', 'draft')")) {
            env.failRead = false;
            throw Error('snapshot unavailable');
          }
          return { results: sql.prepare(query).all(...args) };
        },
        exec() { return { meta: sql.prepare(query).run(...args) }; },
        async run() {
          if (query.includes('FROM json_each(?2)')) env.beforeApply?.();
          return this.exec();
        },
      };
    },
    async batch(stmts) {
      sql.exec('BEGIN');
      try {
        const result = stmts.map(stmt => stmt.exec());
        sql.exec('COMMIT');
        return result;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  }};
  return env;
}
function addJob(env) {
  env.sql.prepare("INSERT INTO jobs(job_id,brand_slug,topic,status,video_meta_json) VALUES ('j','default','Sample','scheduled',?)")
    .run(JSON.stringify({ tier: 't3', scheduled_utc: later }));
}
function add(env, id, status, platform = 'youtube') {
  env.sql.prepare("INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,title) VALUES (?,'default',?,?,?,?,'j','Sample')")
    .run(id, later, platform, platform === 'youtube' ? 'shorts' : 'video', status);
}

test('concurrent sync creates one row per template occurrence', async t => {
  const env = setup(t);
  await Promise.all([sync(env), sync(env)]);
  await sync(env);
  const row = env.sql.prepare("SELECT COUNT(*) n, COUNT(DISTINCT template_key) keys FROM calendar_slots").get();
  assert.ok(row.keys > 0);
  assert.equal(row.n, row.keys);
});
test('cancel last scheduled publication and sync twice', async t => {
  const env = setup(t);
  await sync(env);
  addJob(env);
  add(env, 'yt', 'ready');
  await action(env, 'cal_del', 'yt');
  await sync(env);
  await sync(env);
  assert.equal(env.sql.prepare("SELECT COUNT(*) n FROM calendar_slots WHERE job_id='j' AND status!='skipped'").get().n, 0);
  assert.equal(jobStatus(env), 'vaulted');
});
test('cancel one Threads time without losing the other or regenerating the first', async t => {
  const env = setup(t);
  await sync(env);
  const times = () => env.sql.prepare("SELECT slot_id FROM calendar_slots WHERE platform='threads' AND status='empty' ORDER BY scheduled_utc DESC LIMIT 2").all();
  const [last, previous] = times();
  await action(env, 'cal_del', last.slot_id);
  await sync(env);
  assert.equal(times()[0].slot_id, previous.slot_id);
});
test('failed read leaves calendar intact', async t => {
  const env = setup(t);
  add(env, 'yt', 'ready');
  env.failRead = true;
  const before = slot(env, 'yt');
  await assert.rejects(repackUnpublishedCalendar(env, brand), /snapshot unavailable/);
  assert.deepEqual(slot(env, 'yt'), before);
});
test('outstanding platform receipt keeps job open until manual confirmation', async t => {
  const env = setup(t);
  addJob(env);
  add(env, 'tt', 'dispatched', 'tiktok');
  add(env, 'yt', 'publishing');
  await finalize(env, 'published');
  await sync(env);
  assert.equal(jobStatus(env), 'scheduled');
  await action(env, 'cal_done', 'tt');
  assert.equal(jobStatus(env), 'published');
});
test('late error cannot overwrite a published receipt', async t => {
  const env = setup(t);
  add(env, 'yt', 'publishing');
  await finalize(env, 'published');
  const before = slot(env, 'yt');
  await finalize(env, 'failed');
  assert.deepEqual(slot(env, 'yt'), before);
});
test('stale buttons cannot reopen or remove a published item', async t => {
  const env = setup(t);
  add(env, 'yt', 'published');
  const before = slot(env, 'yt');
  for (const name of ['cal_ready','cal_snooze','cal_del']) await action(env, name, 'yt');
  assert.deepEqual(slot(env, 'yt'), before);
});
test('repeated deletion and stale confirmation do not reopen a cancelled slot', async t => {
  const env = setup(t);
  addJob(env);
  add(env, 'yt', 'ready');
  for (const name of ['cal_del','cal_del','cal_ready','cal_done']) await action(env, name, 'yt');
  assert.equal(slot(env, 'yt')?.status, 'skipped');
  assert.equal(jobStatus(env), 'vaulted');
});
test('cancel one platform without touching its sibling', async t => {
  const env = setup(t);
  addJob(env);
  add(env, 'yt', 'ready');
  add(env, 'tt', 'ready', 'tiktok');
  const before = slot(env, 'tt');
  await action(env, 'cal_del', 'yt');
  await sync(env);
  assert.deepEqual(slot(env, 'tt'), before);
  assert.equal(jobStatus(env), 'scheduled');
});

const repack = env => repackUnpublishedCalendar(env, brand);
const snapshot = env => env.sql.prepare('SELECT * FROM calendar_slots ORDER BY slot_id').all();
function textPosts(env) {
  env.sql.exec(`INSERT INTO calendar_slots
    (slot_id,brand_slug,scheduled_utc,platform,format,status,title,body_text,drive_url) VALUES
    ('one','default','2020-01-01T10:00:00.000Z','threads','text','ready','Same','First','first'),
    ('two','default','2020-01-01T11:00:00.000Z','threads','text','draft','Same','Second','second')`);
}
test('same title preserves both original IDs, drafts, bodies and two Threads times', async t => {
  const env = setup(t);
  await sync(env);
  textPosts(env);
  const result = await repack(env);
  assert.equal(result.moved, 2);
  assert.equal(slot(env, 'one').body_text, 'First');
  assert.equal(slot(env, 'two').body_text, 'Second');
  assert.equal(slot(env, 'two').drive_url, 'second');
  assert.equal(slot(env, 'two').status, 'draft');
  assert.notEqual(slot(env, 'one').scheduled_utc, slot(env, 'two').scheduled_utc);
  await sync(env);
  const before = snapshot(env);
  assert.equal((await repack(env)).moved, 0);
  assert.deepEqual(snapshot(env), before);
  const entries = snapshot(env).filter(r => r.status !== 'skipped' && r.platform === 'threads');
  assert.equal(entries.length, new Set(entries.map(s => s.scheduled_utc)).size);
});
test('failure after the first write rolls back the entire calendar', async t => {
  const env = setup(t);
  textPosts(env);
  env.sql.exec(`CREATE TRIGGER abort_second AFTER UPDATE ON calendar_slots
    WHEN (SELECT count(*) FROM calendar_slots WHERE scheduled_utc NOT LIKE '2020%') > 1
    BEGIN SELECT RAISE(ABORT, 'second write failed'); END`);
  const before = snapshot(env);
  await assert.rejects(repack(env), /second write failed/);
  assert.deepEqual(snapshot(env), before);
});
test('concurrent operator changes win and the entire stale plan is discarded', async t => {
  const env = setup(t);
  textPosts(env);
  const before = slot(env, 'two');
  env.beforeApply = () => env.sql.exec("UPDATE calendar_slots SET status='published' WHERE slot_id='one'");
  await assert.rejects(repack(env), /Calendar changed/);
  assert.deepEqual(slot(env, 'two'), before);
  assert.equal(slot(env, 'one').status, 'published');
});
test('ambiguous duplicate job fails without removing either record', async t => {
  const env = setup(t);
  add(env,'a','published');
  add(env,'b','ready');
  const before = snapshot(env);
  await assert.rejects(repack(env), /Ambiguous/);
  assert.deepEqual(snapshot(env), before);
});
test('in-flight, reminded and other-brand slots remain untouched', async t => {
  const env = setup(t);
  textPosts(env);
  for (const status of ['publishing','published','dispatched','ready','draft']) add(env,status,status);
  env.sql.exec("UPDATE calendar_slots SET reminder_sent=1 WHERE slot_id='ready'; UPDATE calendar_slots SET brand_slug='other' WHERE slot_id='draft'");
  const unchanged = snapshot(env).filter(s => s.job_id);
  await repack(env);
  assert.deepEqual(snapshot(env).filter(s => s.job_id), unchanged);
});
test('draft can be marked as already published from its Telegram card', async t => {
  const env = setup(t);
  add(env,'draft','draft');
  await action(env, 'cal_done', 'draft');
  assert.equal(slot(env,'draft').status, 'published');
});

function mockPublisher(env, onDispatch) {
  env.GH_DISPATCH_TOKEN = 'test';
  env.GITHUB_OWNER = 'test';
  env.GITHUB_REPO = 'test';
  let calls = 0;
  globalThis.fetch.mock.mockImplementation(async url => {
    if (String(url).startsWith('https://api.github.com/')) {
      calls++;
      await onDispatch?.();
      return new Response(null, {status: 204});
    }
    return Response.json({ok: true, result: true});
  });
  return () => calls;
}
test('two manual publish actions dispatch once, even before the receipt arrives', async t => {
  const env = setup(t);
  add(env, 'yt', 'ready');
  const count = mockPublisher(env);
  await Promise.all([action(env, 'cal_pub_now', 'yt'), action(env, 'cal_pub_now', 'yt')]);
  await action(env, 'cal_pub_now', 'yt');
  assert.equal(count(), 1);
  assert.equal(slot(env, 'yt').status, 'dispatched');
});
test('a receipt arriving inside dispatch wins over the delayed acknowledgment', async t => {
  const env = setup(t);
  add(env, 'yt', 'ready');
  const count = mockPublisher(env, () => finalizeCalendarSlotResult(env, {
    slotId: 'yt', status: 'published', externalId: 'receipt',
  }));
  await action(env, 'cal_pub_now', 'yt');
  assert.equal(count(), 1);
  assert.equal(slot(env, 'yt').status, 'published');
  assert.equal(slot(env, 'yt').external_id, 'receipt');
});
test('manual handoff cannot be dispatched again but confirmed failure is retryable', async t => {
  const env = setup(t);
  add(env, 'tt', 'publishing', 'tiktok');
  add(env, 'yt', 'publishing');
  const count = mockPublisher(env);
  await finalizeCalendarSlotResult(env, {slotId: 'tt', status: 'manual_required'});
  await action(env, 'cal_pub_now', 'tt');
  assert.equal(count(), 0);
  await finalize(env, 'failed');
  await action(env, 'cal_pub_now', 'yt');
  assert.equal(count(), 1);
  assert.equal(slot(env, 'tt').status, 'dispatched');
});
test('cancelled times remain unavailable during repack', async t => {
  const env = setup(t);
  await sync(env);
  const first = env.sql.prepare("SELECT * FROM calendar_slots WHERE platform='threads' AND scheduled_utc > ? ORDER BY scheduled_utc LIMIT 1").get(new Date().toISOString());
  await action(env, 'cal_del', first.slot_id);
  textPosts(env);
  await repack(env);
  await sync(env);
  assert.equal(slot(env, first.slot_id).status, 'skipped');
  assert.ok(!snapshot(env).some(s => s.platform === 'threads' && s.scheduled_utc === first.scheduled_utc && s.status !== 'skipped'));
});
test('no free slots means no move, even for the rest of the queue', async t => {
  const env = setup(t);
  textPosts(env);
  env.sql.prepare("INSERT INTO settings(key,value) VALUES ('calendar_template_default',?)")
    .run(JSON.stringify([{ platform: 'threads', format: 'text', enabled: false, time: '11:30', dow: 1 }]));
  const before = snapshot(env);
  await assert.rejects(repack(env), /No free/);
  assert.deepEqual(snapshot(env), before);
});
test('clear job refuses partial removal when one platform is still in transit', async t => {
  const env = setup(t);
  addJob(env);
  add(env, 'yt', 'ready');
  add(env, 'tt', 'dispatched', 'tiktok');
  const before = snapshot(env);
  await action(env, 'cal_clear_job', 'j');
  assert.deepEqual(snapshot(env), before);
  assert.equal(jobStatus(env), 'scheduled');
});
test('clear job removes only pending rows and resets the legacy schedule', async t => {
  const env = setup(t);
  addJob(env);
  add(env,'yt','ready');
  await action(env, 'cal_clear_job', 'j');
  await sync(env);
  assert.equal(jobStatus(env), 'vaulted');
  assert.ok(!snapshot(env).some(s => s.job_id === 'j'));
});
