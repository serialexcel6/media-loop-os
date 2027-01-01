import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import {
  syncCalendarWindow, handleCalendarCallback, slotButtonId,
  repackUnpublishedCalendar, finalizeCalendarSlotResult,
} from '../src/calendar.js';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const brand = 'default';
const later = new Date(Date.now() + 86400000).toISOString();
const sync = env => syncCalendarWindow(env, brand, { force: true });
const action = async (env, name, id) => {
  if (['cal_done','cal_ready','cal_del','cal_pub_now','cal_gen','cal_snooze'].includes(name) && !id.includes('!')) {
    const row = slot(env,id);
    if (row) id = await slotButtonId(row);
  }
  return handleCalendarCallback(env, {}, 1, { id: 'test' }, name, id);
};
const finalize = (env, status) => finalizeCalendarSlotResult(env, { slotId: 'yt', status });
const jobStatus = env => env.sql.prepare("SELECT status FROM jobs WHERE job_id='j'").get().status;
const slot = (env, id) => env.sql.prepare("SELECT * FROM calendar_slots WHERE slot_id=?").get(id);

export function setup(t) {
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
  addJob(env);
  add(env, 'yt', 'ready');
  const count = mockPublisher(env);
  await Promise.all([action(env, 'cal_pub_now', 'yt'), action(env, 'cal_pub_now', 'yt')]);
  await action(env, 'cal_pub_now', 'yt');
  assert.equal(count(), 1);
  assert.equal(slot(env, 'yt').status, 'dispatched');
});
test('a receipt arriving inside dispatch wins over the delayed acknowledgment', async t => {
  const env = setup(t);
  addJob(env);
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
  addJob(env);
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

async function screen(env, name, arg) {
  const start = globalThis.fetch.mock.calls.length;
  await action(env, name, arg);
  const messages = globalThis.fetch.mock.calls.slice(start).map(c => JSON.parse(c.arguments[1].body));
  const reply = messages.find(m => m.reply_markup);
  assert.ok(reply, 'Telegram screen was rendered');
  const buttons = reply.reply_markup.inline_keyboard.flat();
  for (const b of buttons) assert.ok(Buffer.byteLength(b.callback_data) <= 64);
  assert.ok(reply.text.length < 4096);
  return { text: reply.text, labels: buttons.map(b => b.text), actions: buttons.map(b => b.callback_data) };
}
test('all 49 weekly occurrences have an accessible card, including the last page', async t => {
  const env = setup(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-29T02:00:00Z') });
  await sync(env);
  const expected = snapshot(env).map(s => s.slot_id).sort();
  assert.equal(expected.length, 49);
  const ids = [];
  for (let page = 0; page < 7; page++) {
    const view = await screen(env,'cal_view', 'week~' + page);
    const links = [...new Set(view.actions.filter(x => x.startsWith('cal_open:')))];
    assert.equal(links.length, page === 6 ? 1 : 8);
    assert.equal(view.actions.includes('cal_view:week~' + (page + 1)), page < 6);
    for (const url of links) ids.push(url.slice(9).split('|')[0]);
    if (page === 6) {
      const card = await screen(env,'cal_open',links[0].slice(9));
      assert.ok(card.actions.includes('cal_view:week~6'));
    }
  }
  assert.deepEqual(ids.sort(), expected);
});
test('later posts are outside seven Kyiv days but reachable, and gaps are filtered before paging', async t => {
  const env = setup(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-29T02:00:00Z') });
  await sync(env);
  env.sql.exec(`UPDATE calendar_slots SET status='published';
    UPDATE calendar_slots SET status='draft',title='FindMe' WHERE scheduled_utc=(SELECT max(scheduled_utc) FROM calendar_slots);
    INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,title,status)
      VALUES ('after','default','2027-01-04T22:00:00.000Z','youtube','shorts','Beyond','ready')`);
  const week = await screen(env, 'cal_view', 'week');
  assert.ok(week.actions.includes('cal_view:later'));
  assert.match(week.text, /49/);
  const gaps = await screen(env, 'cal_view', 'gaps');
  assert.match(gaps.text, /FindMe/);
  assert.doesNotMatch(gaps.text, /Beyond/);
  assert.match((await screen(env, 'cal_view', 'later')).text, /Beyond/);
});
test('cancel from the final page stays in the week and returns to a valid page', async t => {
  const env = setup(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-29T02:00:00Z') });
  await sync(env);
  const last = await screen(env, 'cal_view', 'week~6');
  const open = last.actions.find(x => x.startsWith('cal_open:'));
  const card = await screen(env, 'cal_open', open.slice(9));
  const cancel = card.actions.find(x => x.startsWith('cal_del:'));
  const updated = await screen(env, 'cal_del', cancel.slice(8));
  assert.match(updated.text, /6\/6/);
  assert.ok(updated.actions.includes('cal_view:week~4'));
  assert.ok(!updated.actions.includes(open));
});

test('Stage 2 cannot close another platform or reopen a completed job', async t => {
  const { default: app } = await import('../src/index.js');
  const env = setup(t);
  env.WORKER_API_SECRET = 'local';
  addJob(env);
  add(env,'yt','published');
  add(env,'tt','dispatched','tiktok');
  async function report(status, external_ids) {
    const res = await app.fetch(new Request('https://worker.test/api/jobs/j/status', {
      method:'POST', headers:{'X-Worker-Secret':'local','Content-Type':'application/json'},
      body:JSON.stringify({status,external_ids}),
    }),env,{});
    assert.equal(res.status,200);
    return (await res.json()).status;
  }
  assert.equal(await report('published',{youtube_video_id:'first'}),'scheduled');
  await action(env,'cal_done','tt');
  assert.equal(await report('scheduled',{tiktok_publish_id:'second'}),'published');
  const meta = JSON.parse(env.sql.prepare("SELECT video_meta_json FROM jobs WHERE job_id='j'").get().video_meta_json);
  assert.equal(meta.publish_receipts.youtube_video_id,'first');
  assert.equal(meta.publish_receipts.tiktok_publish_id,'second');
  assert.equal(meta.tier,'t3');
});
test('legacy scheduler never dispatches all platforms for a calendar draft', async t => {
  const {runScheduledPublications} = await import('../src/vault.js');
  const env = setup(t);
  const count = mockPublisher(env);
  addJob(env);
  add(env,'tt','draft','tiktok');
  env.sql.exec("UPDATE jobs SET video_meta_json=json_object('scheduled_utc','2020-01-01T00:00:00Z','manual_reminder_sent',1)");
  await runScheduledPublications(env);
  assert.equal(count(),0);
  assert.equal(jobStatus(env),'scheduled');
});
test('morning briefing after template 9 includes both Threads times and seven daily posts', async t => {
  const {buildMorningPage} = await import('../src/reports.js');
  const env = setup(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-29T05:00:00Z')});
  env.sql.exec("UPDATE settings SET value='9' WHERE key='calendar_tpl_ver_default'");
  // A cold instance has no in-memory timestamp for this active brand.
  env.sql.exec("UPDATE settings SET value='sample' WHERE key='active_brand'; UPDATE settings SET key='calendar_tpl_ver_sample' WHERE key='calendar_tpl_ver_default'");
  const msg = await buildMorningPage(env);
  for (const time of ['11:30','19:00','19:25','19:30','19:35','19:40','20:30']) assert.ok(msg.includes(time),time);
  assert.equal(env.sql.prepare("SELECT value FROM settings WHERE key='calendar_tpl_ver_sample'").get().value,'10');
});

test('receipt must match the slot, its job and its platform', async t => {
  const env = setup(t);
  add(env,'yt','dispatched');
  const before = slot(env,'yt');
  for (const [jobId, platform] of [['other','youtube'], ['j','telegram']]) {
    const result = await finalizeCalendarSlotResult(env, {slotId:'yt',jobId,platform,status:'published'});
    assert.equal(result.ok,false);
    assert.deepEqual(slot(env,'yt'),before);
  }
});
test('a late receipt cannot close a newly prepared slot', async t => {
  const env = setup(t);
  add(env,'yt','ready');
  assert.equal((await finalize(env,'published')).ok,false);
  assert.equal(slot(env,'yt').status,'ready');
});
test('job fallback refuses to guess between two pending slots', async t => {
  const env = setup(t);
  add(env,'first','publishing');
  add(env,'second','dispatched');
  const result = await finalizeCalendarSlotResult(env,{jobId:'j',platform:'youtube',status:'published'});
  assert.equal(result.ok,false);
  assert.equal(slot(env,'first').status,'publishing');
  assert.equal(slot(env,'second').status,'dispatched');
});
test('old retry buttons cannot bypass the current calendar or resurrect deleted jobs', async t => {
  const {handlePitchAndRenderCallback} = await import('../src/pitch.js');
  const env = setup(t);
  addJob(env);
  add(env,'yt','published');
  const count = mockPublisher(env);
  const retry = (job, action) => handlePitchAndRenderCallback(env,{},1,{id:'old'},action,job);
  await retry('j','retry_yt');
  await retry('missing','retry_tt');
  env.sql.exec("UPDATE jobs SET status='deleted'");
  await retry('j','retry_ig');
  assert.equal(count(),0);
  assert.equal(slot(env,'yt').status,'published');
});
test('slot card distinguishes a TikTok upload in progress from a delivered draft', async t => {
  const env = setup(t);
  add(env,'tt','publishing','tiktok');
  const save = mode => finalizeCalendarSlotResult(env,{slotId:'tt', status:'manual_required', receipt:{mode}});
  await save('processing');
  const pending = await screen(env,'cal_open','tt');
  assert.ok(pending.actions.some(x=>x.startsWith('cal_done:tt!')));
  assert.ok(!pending.actions.some(x=>x.startsWith('cal_pub_now:tt')));
  await save('inbox');
  const inbox = await screen(env,'cal_open','tt');
  assert.ok(inbox.actions.some(x=>x.startsWith('cal_done:tt!')));
  assert.notEqual(pending.text,inbox.text);
  assert.notDeepEqual(pending.labels,inbox.labels);
});
test('today shows distinct failed, draft and verification labels in both rows and buttons', async t => {
  const env = setup(t);
  t.mock.timers.enable({apis:['Date'], now:Date.parse('2026-12-29T02:00:00Z')});
  await sync(env);
  const rows = env.sql.prepare("SELECT slot_id FROM calendar_slots ORDER BY scheduled_utc LIMIT 3").all();
  for (const [i,mode] of ['preflight','inbox','possible_duplicate'].entries()) {
    env.sql.prepare("UPDATE calendar_slots SET status='publishing' WHERE slot_id=?").run(rows[i].slot_id);
    await finalizeCalendarSlotResult(env,{slotId:rows[i].slot_id, status:i===0?'failed':'manual_required', receipt:{mode}});
  }
  const view = await screen(env,'cal_view','today');
  for (const icon of ['⚠️','📥','🔎']) {
    assert.ok(view.labels.some(label => label.includes(icon)));
    assert.ok(view.text.split(icon).length >= 3);
  }
});
test('old unlinked retry cannot duplicate a successful platform on a partial job', async t => {
  const {handlePitchAndRenderCallback} = await import('../src/pitch.js');
  const env = setup(t);
  addJob(env);
  env.sql.prepare("UPDATE jobs SET status='partial_error',video_meta_json=?")
    .run(JSON.stringify({publish_receipts:{instagram_media_id:'media'}}));
  const count = mockPublisher(env);
  await handlePitchAndRenderCallback(env,{},1,{id:'old'},'retry_ig','j');
  assert.equal(count(),0);
});
test('identical receipt replay succeeds while conflicting IDs are rejected', async t => {
  const env = setup(t);
  add(env,'yt','publishing');
  const confirm = externalId => finalizeCalendarSlotResult(env,{slotId:'yt',status:'published',externalId});
  assert.ok((await confirm('one')).ok);
  assert.ok((await confirm('one')).ignored);
  assert.equal((await confirm('two')).ok,false);
  assert.equal(slot(env,'yt').external_id,'one');
});

async function internalGet(env, path) {
  const app = (await import('../src/index.js')).default;
  env.WORKER_API_SECRET = 'test';
  return app.fetch(new Request('https://example.test/api/' + path, {
    headers: {'X-Worker-Secret': 'test'},
  }),env,{});
}

test('backup pages report the table count and mask credentials', async t => {
  const env = setup(t);
  env.sql.exec("INSERT INTO settings(key,value) VALUES ('api_key','test-value')");
  const keys = [];
  for (let start = 0; start < 5; start += 2) {
    const data = await (await internalGet(env, 'backup/export?table=settings&limit=2&offset='+start)).json();
    assert.equal(data.table_counts.settings,5);
    assert.equal(data.total_rows,Math.min(2,5-start));
    keys.push(...data.tables.settings);
  }
  assert.equal(new Set(keys.map(row => row.key)).size,5);
  assert.equal(keys.find(row => row.key === 'api_key').value,'[REDACTED_IN_BACKUP]');
  assert.equal((await internalGet(env,'backup/export?table=bad')).status,400);
});
test('table errors never return a successful partial export', async t => {
  const env = setup(t);
  env.sql.exec('DROP TABLE jobs');
  const response = await internalGet(env,'backup/export');
  assert.equal(response.status,503);
  assert.equal((await response.json()).ok,false);
});
test('stalled sends get one review prompt, never an automatic retry, and accept late confirmation', async t => {
  const {flagLateDeliveries} = await import('../src/calendar.js');
  const env = setup(t);
  const calls = mockPublisher(env);
  add(env,'yt','publishing');
  add(env,'tt','dispatched','tiktok');
  add(env,'recent','publishing');
  add(env,'inbox','dispatched','tiktok');
  env.sql.exec("UPDATE calendar_slots SET updated_at=datetime('now','-1 hour') WHERE slot_id!='recent'");
  env.sql.prepare("UPDATE calendar_slots SET publish_receipt_json=? WHERE slot_id='tt'").run('{"stage":"dispatched"}');
  env.sql.prepare("UPDATE calendar_slots SET publish_receipt_json=? WHERE slot_id='inbox'").run('{"mode":"inbox","confirmed_status":"manual_required"}');
  await Promise.all([flagLateDeliveries(env,'en'),flagLateDeliveries(env,'en')]);
  assert.equal(await flagLateDeliveries(env,'en'),0);
  assert.equal(slot(env,'recent').status,'publishing');
  assert.equal(JSON.parse(slot(env,'inbox').publish_receipt_json).mode,'inbox');
  assert.equal(env.sql.prepare('SELECT count(*) n FROM interruptions').get().n,2);
  await action(env,'cal_pub_now','yt');
  assert.equal(calls(),0);
  await finalize(env,'published');
  assert.equal(slot(env,'yt').status,'published');
  assert.equal(env.sql.prepare('SELECT count(*) n FROM interruptions WHERE resolved=0').get().n,1);
  await action(env,'cal_done','tt');
  assert.equal(env.sql.prepare('SELECT count(*) n FROM interruptions WHERE resolved=0').get().n,0);
});
test('48-hour gaps exclude missed windows and include rows beyond the first 20', async t => {
  const {getCalendarDigestSummary} = await import('../src/calendar.js');
  const env = setup(t);
  t.mock.timers.enable({apis:['Date'], now:Date.parse('2026-12-29T18:00:00Z')});
  await sync(env);
  env.sql.exec("UPDATE calendar_slots SET status='published'");
  for (let n=0;n<25;n++) {
    add(env,'extra'+n,'draft');
  }
  env.sql.exec("UPDATE calendar_slots SET scheduled_utc='2026-12-30T20:00:00.000Z' WHERE slot_id LIKE 'extra%'; UPDATE calendar_slots SET scheduled_utc='2026-12-29T10:00:00.000Z' WHERE slot_id='extra0'");
  const digest = await getCalendarDigestSummary(env,brand);
  assert.equal(digest.gaps48h.length,24);
});
test('strategy keeps recent posts on small platforms alongside historical leaders', async t => {
  const env = setup(t);
  const insert = env.sql.prepare("INSERT INTO analytics_videos(brand_slug,platform,video_id,views,published_at,tier) VALUES('default',?,?,?,?,?)");
  for (let i=0;i<70;i++) insert.run('youtube',String(i),200+i,'2026-01-01','t3');
  for (const platform of ['youtube','threads','instagram','tiktok','telegram']) insert.run(platform,'latest',0,'2026-12-01','t1');
  const data = await (await internalGet(env,'strategy/context?brand=default')).json();
  const fresh = data.videos.filter(row => row.video_id==='latest');
  assert.equal(fresh.length,5);
  assert.ok(fresh.every(row => row.tier==='t1'));
  assert.ok(data.videos.some(row => row.views===269));
});
test('24h counter prefers confirmed time and excludes future or other-brand entries', async t => {
  const {buildMorningPage} = await import('../src/reports.js');
  const env = setup(t);
  env.sql.exec("INSERT OR REPLACE INTO settings(key,value) VALUES ('ui_lang','en')");
  for (const id of ['recent','old','foreign','future']) add(env,id,'published');
  env.sql.exec("UPDATE calendar_slots SET brand_slug='unrelated' WHERE slot_id='foreign'; UPDATE calendar_slots SET updated_at=datetime('now','+3 hours') WHERE slot_id='future'");
  env.sql.prepare("UPDATE calendar_slots SET publish_receipt_json=? WHERE slot_id='old'").run('{"confirmed_status":"published","recorded_at":"2020-01-01T00:00:00Z"}');
  const page = await buildMorningPage(env);
  assert.ok(page.includes('Last 24h: published <b>1</b>'));
});

test('a YouTube announcement does not consume the daily Telegram post on the next sync', async t => {
  const {buildMorningPage} = await import('../src/reports.js');
  const env = setup(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-29T05:00:25Z')});
  env.sql.exec("UPDATE settings SET value='9' WHERE key='calendar_tpl_ver_default'; INSERT INTO analytics_videos(brand_slug,platform,video_id,title,tier,published_at) VALUES('default','youtube','demo','Sample','l1',datetime('now'))");
  const day = () => env.sql.prepare("SELECT slot_id, source, platform, status FROM calendar_slots WHERE date(scheduled_utc,'+2 hours') = '2026-12-29' AND status != 'skipped' ORDER BY scheduled_utc").all();
  await sync(env);
  const before = day();
  assert.equal(before.length,8);
  assert.equal(before[1].source,'yt_l1_crosspost');
  assert.equal(before[2].platform,'telegram');
  assert.equal(before[2].status,'empty');
  t.mock.timers.tick(20*60*1000);
  await sync(env);
  assert.deepEqual(day(), before);
  const page = await buildMorningPage(env);
  for (const time of ['11:30','18:00','19:00','19:25','19:30','19:35','19:40','20:30']) assert.ok(page.includes(time),time);
  assert.match(page,/18:00.*YouTube/);
  await action(env,'cal_del',before[2].slot_id);
  await sync(env);
  assert.deepEqual(day(),before.filter(row=>row.slot_id!==before[2].slot_id));
});
test('parallel syncs create one announcement per video',async t=>{
  const env = setup(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-29T05:00:25Z')});
  env.sql.exec("INSERT INTO analytics_videos(brand_slug,platform,video_id,tier,published_at) VALUES('default','youtube','demo','l1',datetime('now'))");
  await Promise.all([sync(env),sync(env)]);
  const count = env.sql.prepare("SELECT COUNT(*) n FROM calendar_slots WHERE source='yt_l1_crosspost'").get();
  assert.equal(count.n,1);
});

import { computeOptimalPublishTimes, runWeeklyAdaptiveTiming } from '../src/calendar.js';

function timingBatch(env, platform, format, utcHour, views, count = 5, source = 'template') {
  for (let i = 0; i < count; i++) {
    const id = [platform,format,utcHour,i,source].join('-');
    const at = new Date(Date.now() - 3*86400000);
    at.setUTCHours(utcHour, 30+i, 0, 0);
    env.sql.prepare(`INSERT INTO analytics_videos(brand_slug,platform,video_id,published_at,views)
      VALUES ('default',?,?,?,?)`).run(platform,id,at.toISOString(),views);
    env.sql.prepare(`INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,status,scheduled_utc,external_id,source)
      VALUES (?,'default',?,?,'published',?,?,?)`).run(id,platform,format,at.toISOString(),id,source);
  }
}

test('weekly timing matches preview and cannot move another network or rebuild slots', async t => {
  const env = setup(t);
  await sync(env);
  timingBatch(env,'youtube','shorts',16,0);
  timingBatch(env,'youtube','shorts',19,500);
  timingBatch(env,'instagram','reels',16,700);
  timingBatch(env,'instagram','carousel',19,900);
  const snapshot = () => JSON.stringify(['calendar_slots','settings'].map(table =>
    env.sql.prepare('SELECT * FROM '+table+(table==='settings'?" WHERE key != 'adaptive_timing_note_default'":"")).all()));
  const before = snapshot();
  const preview = await computeOptimalPublishTimes(env,brand);
  assert.deepEqual(preview.comparisons.map(x=>x.key),['youtube/shorts']);
  assert.deepEqual(preview.comparisons[0].hours.map(h=>h.median),[500,0]);
  const weekly = await runWeeklyAdaptiveTiming(env,brand);
  assert.equal(weekly.changed,false);
  assert.deepEqual(JSON.parse(weekly.note).comparisons,preview.comparisons);
  assert.equal(snapshot(),before);
});

test('old apply callbacks and preview leave template and empty slots intact', async t => {
  const env = setup(t);
  await sync(env);
  const before = env.sql.prepare('SELECT total_changes() AS n').get().n;
  for (const arg of ['apply','preview']) {
    await action(env,'cal_autotime',arg);
    const body = JSON.parse(fetch.mock.calls.at(-1).arguments[1].body);
    assert.match(body.text,/Preview only/);
    assert.doesNotMatch(JSON.stringify(body),/cal_autotime:apply/);
  }
  assert.equal(env.sql.prepare('SELECT total_changes() AS n').get().n,before);
});

test('morning and evening Threads stay independent and Telegram announcements do not count',async t=>{
  const env=setup(t);
  for(const h of [7,10,16,19]) timingBatch(env,'threads','text',h,h*100);
  timingBatch(env,'telegram','post',10,50);
  timingBatch(env,'telegram','post',16,90,5,'yt_l1_crosspost');
  const { comparisons }=await computeOptimalPublishTimes(env,brand);
  assert.deepEqual(Object.fromEntries(comparisons.map(x=>[x.key,x.hours.map(h=>h.median)])),
    {'threads/text_am':[1000,700],'threads/text':[1900,1600]});
});

test('sparse, unverified, ambiguous and other-brand history cannot supply a second hour',async t=>{
  const env=setup(t);
  timingBatch(env,'x','text',8,50);
  timingBatch(env,'x','text',16,250,7);
  env.sql.exec(`UPDATE calendar_slots SET status='ready' WHERE slot_id='x-text-16-0-template';
    UPDATE calendar_slots SET brand_slug='other' WHERE slot_id='x-text-16-1-template';
    INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,status,scheduled_utc,external_id)
    VALUES ('duplicate','default','x','text','published',datetime('now'),'x-text-16-2-template')`);
  assert.deepEqual((await computeOptimalPublishTimes(env,brand)).comparisons,[]);
});

test('preview review updates only the review, never a later status or another revision', async t => {
  const {default: app} = await import('../src/index.js');
  const env = setup(t);
  env.WORKER_API_SECRET = 'local';
  addJob(env);
  const row = () => env.sql.prepare("SELECT * FROM jobs WHERE job_id='j'").get();
  const body = {brand_slug:brand,expected_script:null,expected_meta:row().video_meta_json,review:{score:8}};
  const post = (patch={}, secret='local') => app.fetch(new Request('https://worker.test/api/jobs/j/preview-review',{
    method:'POST',headers:{'X-Worker-Secret':secret,'Content-Type':'application/json'},
    body:JSON.stringify({...body,...patch}),
  }),env,{});
  env.sql.exec("UPDATE jobs SET status='published',telegram_message_id=99 WHERE job_id='j'");
  assert.equal((await post({},'wrong')).status,403);
  assert.equal((await post({brand_slug:'other'})).status,409);
  assert.equal((await post({expected_script:'stale'})).status,409);
  assert.equal((await post()).status,200);
  assert.equal(row().status,'published');
  assert.equal(row().telegram_message_id,99);
  assert.deepEqual(JSON.parse(row().video_meta_json),{tier:'t3',scheduled_utc:later,preview_review:{score:8}});
  assert.equal((await post({review:{score:1}})).status,409);
  assert.equal(JSON.parse(row().video_meta_json).preview_review.score,8);
});

test('concurrent audience updates retain both networks and isolate brands', async t => {
  const {upsertAnalytics} = await import('../src/analytics.js');
  const env = setup(t);
  const send = audience_profile => upsertAnalytics(env,{brand_slug:brand,audience_profile});
  await Promise.all([send({youtube_audience:{age:10}}),send({peak_hours:[17]})]);
  const read = () => JSON.parse(env.sql.prepare("SELECT value FROM settings WHERE key='audience_profile:default'").get().value);
  await upsertAnalytics(env,{brand_slug:'other',audience_profile:{peak_hours:[10]}});
  assert.deepEqual(read().peak_hours,[17]);
  assert.equal(read().youtube_audience.age,10);
  env.sql.exec("UPDATE settings SET value='invalid' WHERE key='audience_profile:default'");
  await assert.rejects(send({peak_hours:[1]}));
});

test('unavailable analytics cannot masquerade as an empty channel during import',async t=>{
  const {default:app}=await import('../src/index.js');
  const env=setup(t);
  env.WORKER_API_SECRET='local';
  const get=()=>app.fetch(new Request('https://worker.test/api/analytics/videos?platform=tiktok',{
    headers:{'X-Worker-Secret':'local'}
  }),env,{});
  assert.deepEqual((await (await get()).json()).videos,[]);
  env.sql.exec('DROP TABLE analytics_videos');
  const res=await get();
  assert.equal(res.status,503);
  assert.equal((await res.json()).ok,false);
});

async function simulateThreads(t, evening, reply, published = true, confirmLate = false, recent = "") {
  const {runCalendarReminders} = await import('../src/calendar.js');
  const env=setup(t);
  env.GEMINI_API_KEY='mock';
  const at=evening?'2026-12-29T18:30:00Z':'2026-12-29T09:30:00Z';
  t.mock.timers.enable({apis:['Date'],now:Date.parse(at)-15*60000});
  env.sql.exec(`INSERT INTO settings(key,value) VALUES ('threads_publish_mode','auto');
    INSERT INTO brands(slug,display_name,language) VALUES ('default','Test','uk');`);
  const put=env.sql.prepare(`INSERT INTO calendar_slots
    (slot_id,brand_slug,platform,format,scheduled_utc,status,title)
    VALUES (?,'default','instagram','reels',?,?,?)`);
  put.run('y','2026-12-28T17:30:00Z','published','YesterdayScene');
  put.run('d','2026-12-29T17:30:00Z',published?'published':'dispatched','TodayScene');
  put.run('draft','2026-12-29T18:00:00Z','ready','UnconfirmedScene');
  env.sql.prepare(`INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,scheduled_utc)
    VALUES ('th','default','threads','text',?)`).run(new Date(at).toISOString());
  if (recent) env.sql.prepare(`INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,scheduled_utc,status,body_text)
    VALUES ('last','default','threads','text','2026-12-27T18:30:00Z','published',?)`).run(recent);
  const prompts=[];
  fetch.mock.mockImplementation(async (url,init)=>{
    const req=JSON.parse(init.body);
    if (!req.contents) return Response.json({ok:true});
    prompts.push(req.contents[0].parts[0].text);
    return Response.json({candidates:[{content:{parts:[{text:JSON.stringify(reply)}]}}]});
  });
  await runCalendarReminders(env);
  if (evening && !published) {
    assert.equal(prompts.length,0);
    assert.equal(slot(env,'th').status,'empty');
    t.mock.timers.tick(5*60000);
    if (confirmLate) env.sql.exec("UPDATE calendar_slots SET status='published' WHERE slot_id='d'");
    await runCalendarReminders(env);
    if (!confirmLate) {
      assert.equal(prompts.length,0);
      t.mock.timers.tick(5*60000);
      await runCalendarReminders(env);
    }
    await runCalendarReminders(env);
  }
  assert.equal(prompts.length,1);
  assert.doesNotMatch(prompts[0],/UnconfirmedScene|lead content strategist|80-240/);
  return {prompt:prompts[0],item:slot(env,'th'),env};
}

test('Kyiv morning continues yesterday and accepts a short observation without a question',async t=>{
  const body='Дивно, як легко погодитись, коли вже набридло сперечатись.';
  const {prompt,item}=await simulateThreads(t,false,{body_text:body});
  assert.match(prompt,/Morning:.*optional/);
  assert.match(prompt,/YesterdayScene/);
  assert.doesNotMatch(prompt,/TodayScene/);
  assert.equal(item.body_text,body);
  assert.equal(item.status,'ready');
});

test('Kyiv evening uses today and selects the conversational option in one request',async t=>{
  const body='Ти б сказав другу, що тобі не подобається його дівчина?';
  const {prompt,item}=await simulateThreads(t,true,{body_text:'Це класичний мікроудар.',alternative:body});
  assert.match(prompt,/Evening:/);
  assert.equal(JSON.parse(item.publish_receipt_json).threads_source.slot_id,'d');
  assert.match(prompt,/TodayScene/);
  assert.doesNotMatch(prompt,/YesterdayScene/);
  assert.equal(item.body_text,body);
});

test('evening text waits for late Instagram confirmation without generating twice',async t=>{
  const {prompt,item}=await simulateThreads(t,true,{body_text:'Ти теж іноді передумуєш уже в ліфті?'},false,true);
  assert.match(prompt,/TodayScene/);
  assert.doesNotMatch(prompt,/YesterdayScene|UnconfirmedScene/);
  assert.equal(item.status,'ready');
});

test('an unconfirmed Instagram post leaves Threads independent',async t=>{
  const {prompt,item}=await simulateThreads(t,true,{body_text:'Хто теж пише відповідь у голові й забуває її надіслати?'},false);
  assert.doesNotMatch(prompt,/YesterdayScene|TodayScene/);
  assert.equal(JSON.parse(item.publish_receipt_json).threads_source.kind,'independent');
  assert.equal(item.status,'ready');
});

test('quotes and overlong alternatives are never made ready or truncated',async t=>{
  const {item}=await simulateThreads(t,true,{body_text:'«Як хочеш»',alternative:'Думка '.repeat(40)});
  assert.equal(item.status,'empty');
  assert.equal(item.body_text,'');
});

test('prompt ranks only short videos, including when L1 has a short runtime and no watch URL',async t=>{
  const {getTopInsightsForPrompt}=await import('../src/analytics.js');
  const env=setup(t);
  const addVideo=env.sql.prepare(`INSERT INTO analytics_videos
    (brand_slug,platform,video_id,title,tier,views,duration_sec,published_at)
    VALUES ('default','youtube',?,?,?,?,9,datetime('now','-2 days'))`);
  for(const tier of ['t1','t1_1','t1_2','t2','t2_1','t2_2','l1']) addVideo.run(tier,tier+'-sample',tier,400);
  const only=await getTopInsightsForPrompt(env,brand);
  assert.ok(only.includes('youtube/L1'));
  assert.match(only,/No short videos in this sample/);
  assert.doesNotMatch(only,/SHORT VIDEO OPENINGS/);
  for(const tier of ['t3','t4','t5']) addVideo.run(tier,tier+'-example',tier,90);
  const mixed=await getTopInsightsForPrompt(env,brand);
  assert.ok(mixed.includes('youtube/L1'));
  const hooks=mixed.split('SHORT VIDEO OPENINGS')[1].split('Already Published')[0];
  assert.match(hooks,/t3-example/);
  assert.doesNotMatch(hooks,/-sample/);
});

test('saved council advice reaches both brand script context and the Worker pitch',async t=>{
  const {default:app}=await import('../src/index.js');
  const {getTopInsightsForPrompt}=await import('../src/analytics.js');
  const env=setup(t);
  env.WORKER_API_SECRET='local';
  const headers={'X-Worker-Secret':'local','Content-Type':'application/json'};
  const directive='Use an everyday example before the conclusion';
  const saved=await app.fetch(new Request('https://worker.test/api/strategy/save',{
    method:'POST',headers,body:JSON.stringify({brand_slug:brand,strategy:{next_week_directives:[directive]}})
  }),env,{});
  assert.equal((await saved.json()).ok,true);
  env.sql.exec("INSERT INTO analytics_videos(brand_slug,platform,video_id,tier,views) VALUES ('default','youtube','clip','t3',30)");
  const res=await app.fetch(new Request('https://worker.test/api/brands/default',{headers}),env,{});
  assert.deepEqual((await res.json()).brand.council_directives,[directive]);
  assert.ok((await getTopInsightsForPrompt(env,brand)).includes(directive));
  assert.ok(!(await getTopInsightsForPrompt(env,'other')).includes(directive));
});

test('public tier labels preserve both variants of each static format',async()=>{
  const {prettyTier}=await import('../src/calendar.js');
  assert.deepEqual(['t1','t1_1','t2','t2_1','t3','t4','t5'].map(prettyTier),
    ['T1.1','T1.2','T2.1','T2.2','T3','T4','T5']);
});

test('pitch, launch and vault use the same four labels as calendar buttons',async()=>{
  const {t}=await import('../src/i18n.js');
  const {prettyTier}=await import('../src/calendar.js');
  for(const lang of ['en','uk','ru']) for(const code of ['t1','t1_1','t2','t2_1']){
    const label=prettyTier(code);
    for(const key of ['v_btn_'+code,'p_'+code+'_toast','p_'+code+'_msg','p_btn_'+label.toLowerCase().replace('.','_')]){
      assert.ok(t(lang,key).includes(label),lang+' '+key+' '+t(lang,key));
    }
  }
});

test('script openings require a unique published ID on the same network and brand',async t=>{
  const env=setup(t);
  addJob(env);
  add(env,'yt','published');
  env.sql.exec(`UPDATE jobs SET script_json='{"hook":"Opening A","title":"Same title"}';
    UPDATE calendar_slots SET external_id='123';
    INSERT INTO analytics_videos(brand_slug,platform,video_id,title,tier,views,published_at) VALUES
      ('default','youtube','123','Changed title','t3',90,datetime('now','-2 days')),
      ('default','tiktok','123','Same title','t4',85,datetime('now','-2 days')),
      ('default','youtube','456','Same title','t5',60,datetime('now','-2 days'))`);
  const openings=async()=> (await (await internalGet(env,'strategy/context?brand=default')).json()).videos.map(v=>v.script_hook);
  assert.deepEqual(await openings(),['Opening A',null,null]);
  const {getTopInsightsForPrompt}=await import('../src/analytics.js');
  const text=await getTopInsightsForPrompt(env,brand);
  assert.ok(text.includes('Script opening: Opening A'));
  assert.ok(text.includes('Title only, opening unknown: Same title'));
  env.sql.exec("UPDATE jobs SET brand_slug='other'");
  assert.deepEqual(await openings(),[null,null,null]);
  env.sql.exec("UPDATE jobs SET brand_slug='default'");
  add(env,'dup','published');
  env.sql.exec("UPDATE calendar_slots SET external_id='123'");
  assert.deepEqual(await openings(),[null,null,null]);
});

test('mock TikTok and Threads renew once and reuse fresh credentials',async t=>{
  const env=setup(t);
  const {getFreshTikTokToken}=await import('../src/tiktok.js');
  const {refreshThreadsTokenIfNeeded}=await import('../src/threads.js');
  env.TIKTOK_CLIENT_KEY='demo'; env.TIKTOK_CLIENT_SECRET='fixture';
  env.sql.exec(`INSERT INTO tiktok_accounts(brand_slug,access_token,refresh_token,expires_at)
    VALUES ('default','old','fixture','2001-01-01');
    INSERT INTO settings(key,value) VALUES('th_oauth_default','{"access_token":"old","connected_at":"2001-01-01"}')`);
  fetch.mock.mockImplementation(async()=>Response.json({access_token:'fresh',expires_in:5184000}));
  for(const get of [getFreshTikTokToken,refreshThreadsTokenIfNeeded]){
    for(let n=0;n<2;n++) assert.equal((await get(env,brand)).access_token,'fresh');
  }
  assert.equal(fetch.mock.calls.length,2);
});

test('calendar navigation never writes, even before a template upgrade', async t => {
  const env = setup(t);
  env.sql.exec("UPDATE settings SET value='9'; INSERT INTO settings(key,value) VALUES ('calendar_template_default','[{}]'); PRAGMA query_only=ON");
  const before = env.sql.prepare('SELECT total_changes() n').get().n;
  for (const tab of ['today','week','grid','grid_1','gaps','later']) await screen(env,'cal_view',tab);
  assert.equal(env.sql.prepare('SELECT total_changes() n').get().n,before);
});

test('gap button and list agree on upcoming seven Kyiv days and leave past drafts alone', async t => {
  const env = setup(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-29T10:00:00Z') });
  env.sql.exec(`INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,title,status) VALUES
    ('old','default','2026-12-29T09:59:00.000Z','telegram','post','PastDraft','draft'),
    ('next','default','2026-12-29T11:00:00.000Z','telegram','post','NearGap','draft'),
    ('far','default','2027-01-04T22:00:00.000Z','telegram','post','FarGap','draft');
    PRAGMA query_only=ON`);
  for (const view of [await screen(env,'cal_view','gaps'),await screen(env,'cal_fill_next','0')]) {
    assert.match(view.text,/NearGap/);
    assert.doesNotMatch(view.text,/PastDraft|FarGap/);
  }
  env.sql.exec("PRAGMA query_only=OFF; UPDATE calendar_slots SET status='ready' WHERE slot_id='next'; PRAGMA query_only=ON");
  await action(env,'cal_fill_next','0');
  assert.doesNotMatch(globalThis.fetch.mock.calls.at(-1).arguments[1].body,/PastDraft|FarGap/);
});

test('replayed or outdated template buttons cannot undo changes', async t => {
  const env = setup(t);
  const buttons = async () => (await screen(env,'cal_view','grid_1')).actions.filter(x=>x.startsWith('cal_tpl_toggle:'));
  const original = await buttons();
  const [first, second] = original;
  const click = b => action(env,'cal_tpl_toggle',b.split(':')[1]);
  await click(first);
  const changed = await buttons();
  assert.notEqual(changed[0],first);
  await click(first);
  await click(second);
  await click('cal_tpl_toggle:mon_tg|1');
  assert.deepEqual(await buttons(),changed);
  await click(changed[0]);
  assert.deepEqual(await buttons(),original);
});

test('limits distinguish published slots from API quota and preserve zero calls', async t => {
  const { buildLimitsReport } = await import('../src/reports.js');
  const env = setup(t);
  const before = await buildLimitsReport(env);
  env.sql.exec(`INSERT INTO jobs(job_id,brand_slug,topic,status,video_meta_json)
    VALUES ('demo','default','Test','published','{"tier":"t2_1","duration":5,"scene_count":10,"flux_calls":0}');
    INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,updated_at) VALUES
    ('ig','default','x','instagram','reels','published',datetime('now')),
    ('yt','default','x','youtube','shorts','published',datetime('now')),
    ('th','default','x','threads','text','published',datetime('now','-25 hours'))`);
  const after = await buildLimitsReport(env);
  assert.match(after,/YouTube .*<b>1<\/b>/);
  assert.match(after,/Threads .*<b>0<\/b>/);
  for (const label of ['Gemini TTS','CF AI FLUX']) {
    const line = report => report.split('\n').find(x=>x.includes(label));
    assert.ok(line(after));
    assert.equal(line(after),line(before));
  }
});

test('auto text is visible in the briefing and calendar but never steals a manual gap', async t => {
  const {getCalendarDigestSummary} = await import('../src/calendar.js');
  const {buildMorningPage} = await import('../src/reports.js');
  const env = setup(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-29T14:49:00Z')});
  env.sql.exec("INSERT INTO settings(key,value) VALUES ('threads_publish_mode','auto'),('tg_publish_mode','auto')");
  await sync(env);
  env.sql.exec(`UPDATE calendar_slots SET status='published' WHERE scheduled_utc < '2026-12-29T14:49:00.000Z'
    OR scheduled_utc > '2026-12-29T21:59:00.000Z' OR platform IN ('instagram','tiktok')`);
  const d = await getCalendarDigestSummary(env,brand);
  assert.deepEqual(d.gaps48h.map(s=>s.platform),['youtube']);
  const day = await screen(env,'cal_view','today');
  const brief = await buildMorningPage(env);
  for (const time of ['19:00','19:40','20:30']) {
    for (const msg of [day.text, brief]) assert.match(msg,new RegExp('🔵 .*'+time));
  }
  const gaps = await screen(env,'cal_view','gaps');
  assert.match(gaps.text,/19:35/);
  assert.doesNotMatch(gaps.text,/19:00|19:40|20:30/);
  assert.match((await screen(env,'cal_fill_next','0')).text,/19:35/);
  const th = d.todaySlots.find(s=>s.platform==='threads' && s.waitingForText);
  assert.match((await screen(env,'cal_open',th.slot_id)).text,/🔵/);
  env.sql.exec("UPDATE settings SET value='manual' WHERE key='threads_publish_mode'");
  assert.deepEqual((await getCalendarDigestSummary(env,brand)).gaps48h.map(s=>s.platform),['youtube','threads']);
});

test('a manual draft remains actionable and overdue empty text cannot be the next gap',async t=>{
  const env=setup(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-29T17:52:00Z')});
  await sync(env);
  env.sql.exec("UPDATE calendar_slots SET status='draft' WHERE platform='threads' AND scheduled_utc='2026-12-29T18:30:00.000Z'");
  const day=await screen(env,'cal_view','today');
  assert.match(day.text,/🔴 .*19:40/);
  assert.match(day.text,/🟡 .*20:30/);
  assert.match((await screen(env,'cal_fill_next','0')).text,/20:30/);
});

test('manual slots cannot crowd scheduled auto text out of the generation batch',async t=>{
  const {runCalendarReminders}=await import('../src/calendar.js');
  const env=setup(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-29T18:15:00Z')});
  env.GEMINI_API_KEY='mock';
  env.sql.exec(`INSERT INTO settings(key,value) VALUES ('threads_publish_mode','auto'),('tg_publish_mode','manual');
    INSERT INTO brands(slug,display_name,language) VALUES ('default','Test','uk');`);
  const insert=env.sql.prepare("INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format) VALUES (?,'default',?,?,?)");
  for(let i=0;i<3;i++) insert.run('manual'+i,'2026-12-29T18:29:00.000Z','telegram','post');
  insert.run('due','2026-12-29T18:30:00.000Z','threads','text');
  insert.run('early','2026-12-29T18:31:00.000Z','threads','text');
  fetch.mock.mockImplementation(async()=>Response.json({candidates:[{content:{parts:[{text:JSON.stringify({
    body_text:'Ти б сказав другу, що тобі не подобається його дівчина?'
  })}]}}]}));
  await runCalendarReminders(env);
  assert.equal(slot(env,'due').status,'ready');
  for(const id of ['manual0','manual1','manual2','early']) assert.equal(slot(env,id).status,'empty');
});

for (const manual of [false,true]) {
  test('YouTube announcement requests a large web preview without stock photos: '+(manual?'manual':'scheduled'),async t=>{
    const {runCalendarReminders}=await import('../src/calendar.js');
    const env=setup(t);
    env.PEXELS_API_KEY='mock';
    t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-29T05:00:00Z')});
    env.sql.exec(`INSERT INTO settings(key,value) VALUES ('tg_channel_default','{"chat_id":"-100001"}'),('tg_publish_mode','auto');
      INSERT INTO analytics_videos(brand_slug,platform,video_id,title,tier,published_at)
      VALUES('default','youtube','abc123_X-yZ','Demo','l1',datetime('now'))`);
    await sync(env);
    const post=env.sql.prepare("SELECT * FROM calendar_slots WHERE source='yt_l1_crosspost'").get();
    const url='https://www.youtube.com/watch?v=abc123_X-yZ';
    assert.ok(post.body_text.endsWith(url));
    if(manual) env.sql.prepare("UPDATE calendar_slots SET body_text=? WHERE slot_id=?").run('Demo\nhttps://youtu.be/abc123_X-yZ',post.slot_id);
    const sent=[];
    fetch.mock.mockImplementation(async (endpoint,init)=>{
      sent.push([endpoint,JSON.parse(init.body)]);
      return Response.json({ok:true,result:{message_id:77}});
    });
    t.mock.timers.tick(Date.parse(post.scheduled_utc)-Date.now());
    if(manual) await action(env,'cal_pub_now',post.slot_id);
    else await runCalendarReminders(env);
    assert.equal(slot(env,post.slot_id).status,'published');
    assert.equal(slot(env,post.slot_id).external_id,'77');
    assert.ok(sent.every(([endpoint])=>!(/pexels|sendPhoto|sendVideo/.test(endpoint))));
    const channel=sent.filter(([,payload])=>payload.chat_id==='-100001');
    assert.equal(channel.length,1);
    const [endpoint,payload]=channel[0];
    assert.match(endpoint,/sendMessage$/);
    assert.equal(payload.disable_web_page_preview,undefined);
    assert.deepEqual(payload.link_preview_options,{url,prefer_large_media:true,show_above_text:true,is_disabled:false});
    assert.ok(payload.text.includes('abc123_X-yZ'));
  });
}

test('ordinary Telegram text keeps the usual preview settings even with a YouTube link',async t=>{
  const env=setup(t);
  env.sql.exec(`INSERT INTO settings(key,value) VALUES ('tg_channel_default','{"chat_id":"-100001"}');
    INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,scheduled_utc,status,body_text)
    VALUES('regular','default','telegram','post',datetime('now'),'ready','https://youtu.be/abc123_X-yZ')`);
  await action(env,'cal_pub_now','regular');
  const msg=fetch.mock.calls.map(c=>JSON.parse(c.arguments[1].body)).find(m=>m.chat_id==='-100001');
  assert.equal(msg.disable_web_page_preview,true);
  assert.equal(msg.link_preview_options,undefined);
});

test('TikTok photo carousel stays manual in Inbox mode and confirmation never dispatches',async t=>{
  const {runCalendarReminders}=await import('../src/calendar.js');
  const env=setup(t);
  fetch.mock.mockImplementation(async()=>Response.json({ok:true,result:{message_id:42}}));
  env.sql.exec("UPDATE settings SET value='uk' WHERE key='ui_lang'");
  env.TELEGRAM_CHAT_ID='1';
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-01T10:00:00Z')});
  addJob(env);
  env.sql.exec(`INSERT INTO settings(key,value) VALUES ('tiktok_publish_mode','inbox');
    UPDATE jobs SET video_meta_json='{"tier":"t2"}' WHERE job_id='j';
    INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,target_tier,body_text,drive_url)
    VALUES('slides','default','2026-10-01T10:05:00.000Z','tiktok','carousel','ready','j','t2.1','Збережіть це відео #demo','https://example.org/slides')`);
  await runCalendarReminders(env);
  const msg=JSON.parse(fetch.mock.calls.at(-1).arguments[1].body);
  assert.match(msg.text,/вручну.*Inbox/);
  assert.match(msg.text,/Збережіть цю добірку #demo/);
  assert.doesNotMatch(msg.text,/закріпи|5 слайдів/);
  assert.equal(msg.reply_markup.inline_keyboard[0][0].callback_data,'cal_done:'+await slotButtonId(slot(env,'slides')));
  t.mock.timers.tick(300000);
  await runCalendarReminders(env);
  assert.equal(slot(env,'slides').status,'ready');
  assert.equal(fetch.mock.calls.length,1);
  await action(env,'cal_done','slides');
  const published=slot(env,'slides');
  assert.equal(published.status,'published');
  await action(env,'cal_done','slides');
  assert.deepEqual(slot(env,'slides'),published);
  assert.ok(fetch.mock.calls.every(c=>c.arguments[0].startsWith('https://api.telegram.org/')));
});

test('photo draft reserves once, validates ordered IDs, restricts staging and expires public copies',async t=>{
  const {runCalendarReminders}=await import('../src/calendar.js');
  const app=(await import('../src/index.js')).default;
  const env=setup(t);
  const cache = new Map();
  const origin='https://media.example.org';
  Object.assign(env,{GH_DISPATCH_TOKEN:'mock',WORKER_API_SECRET:'test',TT_PHOTO_INBOX:'enabled',TIKTOK_VERIFIED_PHOTO_ORIGIN:origin,
    TT_PHOTOS:{put:async(k,data,opts)=>{assert.equal(opts.expirationTtl,7200);cache.set(k,{value:data,metadata:opts.metadata});},getWithMetadata:async k=>cache.get(k)||{}}});
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-01T10:00:00Z')});
  addJob(env);
  env.sql.exec(`INSERT INTO settings(key,value) VALUES ('tiktok_publish_mode','inbox');
    UPDATE jobs SET video_meta_json='{"tier":"t2_1","carousel_file_ids_9x16":["a","b"]}' WHERE job_id='j';
    INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,target_tier,body_text)
    VALUES('slides','default','2026-10-01T10:05:00.000Z','tiktok','carousel','ready','j','t2_1','Caption')`);
  await Promise.all([runCalendarReminders(env),runCalendarReminders(env)]);
  assert.equal(fetch.mock.calls.length,1);
  assert.equal(slot(env,'slides').status,'dispatched');
  const post=(params,secret='test')=>app.fetch(new Request(origin+'/api/tiktok/photos',{
    method:'POST',headers:{'X-Worker-Secret':secret},body:JSON.stringify({
      slot_id:'slides',brand:'default',job_id:'j',op:'claim',ids:['a','b'],...params})}),env,{});
  assert.equal((await post({},'bad')).status,403);
  assert.equal((await post({brand:'other'})).status,409);
  assert.equal((await post({ids:['b','a']})).status,409);
  const {lease}=await (await post({})).json();
  assert.ok(lease);
  assert.equal((await post({})).status,409);
  const slide={op:'slide',lease,jpeg:'/9j/2Q==',index:0};
  assert.equal((await post({...slide,index:1})).status,409);
  assert.equal((await post({...slide,jpeg:'!!'})).status,409);
  const {url}=await (await post(slide)).json();
  assert.equal((await post(slide)).status,409);
  assert.equal((await post({op:'seal',lease})).status,409);
  assert.equal((await post({...slide,index:1})).status,200);
  assert.equal((await post({op:'seal',lease})).status,200);
  assert.equal((await post({op:'seal',lease})).status,409);
  assert.ok(url.startsWith(origin+'/tt-slides/'));
  const get=method=>app.fetch(new Request(url,{method}),env,{});
  assert.equal((await get('HEAD')).headers.get('content-type'),'image/jpeg');
  assert.equal((await get('GET')).status,200);
  t.mock.timers.tick(7200001);
  assert.equal((await get('GET')).status,404);
  cache.clear();
  assert.equal((await get('GET')).status,404);
  await action(env,'cal_done','slides');
  assert.equal((await post({op:'slide',lease,jpeg:'/9j/2Q=='})).status,409);
});

test('X reminder keeps the post and optional reply separate with a single tier',async t=>{
  const {runCalendarReminders}=await import('../src/calendar.js');
  const env=setup(t);
  fetch.mock.mockImplementation(async()=>Response.json({ok:true,result:{message_id:42}}));
  env.TELEGRAM_CHAT_ID='1';
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-01T10:00:00Z')});
  env.sql.exec(`UPDATE settings SET value='uk' WHERE key='ui_lang';
    INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,target_tier,body_text,extra_text)
    VALUES('xt','default','2026-10-01T10:05:00.000Z','x','text','ready','t0','Main thought','Second thought')`);
  await runCalendarReminders(env);
  const msg=JSON.parse(fetch.mock.calls.at(-1).arguments[1].body);
  assert.equal(msg.text.match(/T0/g)?.length,1);
  assert.match(msg.text,/<code>Main thought<\/code>[\s\S]*Відповідь за бажанням[\s\S]*<code>Second thought<\/code>/);
  assert.doesNotMatch(msg.text,/закріплений|додай 1-шу/);
  assert.equal(msg.reply_markup.inline_keyboard[0][0].callback_data,'cal_done:'+await slotButtonId(slot(env,'xt')));
});

test('photo Inbox requires explicit deployment choice, HTTPS Worker and dedicated KV',async()=>{
  const {photoOrigin}=await import('../src/tiktok_photos.js');
  const env={WORKER_PUBLIC_URL:'https://media.example.org',TT_PHOTOS:{}};
  assert.equal(photoOrigin(env),'');
  env.TT_PHOTO_INBOX='enabled';
  assert.equal(photoOrigin(env),env.WORKER_PUBLIC_URL);
  assert.equal(photoOrigin({...env,TT_PHOTOS:null}),'');
  for (const url of ['http://media.example.org','https://media.example.org/x','https://u:p@media.example.org']) {
    assert.equal(photoOrigin({...env,WORKER_PUBLIC_URL:url}),'');
  }
});

async function reviewFixture(t) {
  const app=(await import('../src/index.js')).default;
  const env=setup(t);
  Object.assign(env,{TELEGRAM_CHAT_ID:"123",TELEGRAM_WEBHOOK_SECRET:"demo",WORKER_API_SECRET:"internal",
    TELEGRAM_BOT_TOKEN:"token",GH_DISPATCH_TOKEN:"demo"});
  const messages=[], jobs=[];
  fetch.mock.mockImplementation(async (url,opts)=>{
    const data=JSON.parse(opts.body);
    if(url.includes('api.github.com')){
      jobs.push(data);
      return new Response(null,{status:204});
    }
    if(url.endsWith('/sendMessage')) messages.push(data);
    return Response.json({ok:true,result:{message_id:messages.length}});
  });
  env.sql.exec(`INSERT INTO analytics_videos(brand_slug,platform,video_id,published_at,title,views,url)
    VALUES ('default','tiktok','1234567890123456789','2025-01-01','Post',1201,'https://example.org/photo/1'),
    ('default','tiktok','42','2025-02-01','Second',19,''),
    ('other','tiktok','55','2025-02-01','Private',22,'')`);
  const chat={type:"private",id:123}, from={id:123};
  const api=(body,secret="internal")=>app.fetch(new Request("https://example.org/api/tiktok/screen",{
    method:"POST",headers:{"X-Worker-Secret":secret},body:JSON.stringify(body)}),env,{});
  const hook=update=>app.fetch(new Request("https://example.org/telegram/webhook",{
    method:"POST",headers:{"X-Telegram-Bot-Api-Secret-Token":"demo"},body:JSON.stringify(update)}),env,{});
  const press=data=>hook({callback_query:{id:"cb",data,message:{chat},from}});
  const upload=(id,extra={})=>hook({message:{chat,from,reply_to_message:{message_id:id,from:{is_bot:true}},
    photo:[{file_id:"privateRef"}],...extra}});
  const count=()=>env.sql.prepare("SELECT COUNT(*) AS n FROM tt_screen_history").get().n;
  const metrics={updated:'2025-03-01',views_display:['1,200','1.2K'],kind:'carousel',avg_photos:2.4,photos:4,
    likes:45,comments:2,shares:3,saves:30,followers:6};
  await hook({message:{chat,from,text:"/ttstats"}});
  const rows=messages[0].reply_markup.inline_keyboard;
  assert.equal(rows.length,2);
  await press(rows[1][0].callback_data);
  assert.match(messages.at(-1).text,/1234567890123456789/);
  return {env,api,press,upload,count,metrics,messages,jobs};
}

test('owner reply, one-shot OCR, review before save, no snapshot overwrites or API pollution',async t=>{
  const {env,api,press,upload,count,metrics,messages,jobs}=await reviewFixture(t);
  await upload(999);
  await upload(2,{from:{id:99}});
  assert.equal(jobs.length,0);
  await Promise.all([upload(2),upload(2)]);
  assert.equal(jobs.length,1);
  assert.deepEqual(Object.keys(jobs[0].inputs),['request_id']);
  const req=jobs[0].inputs;
  assert.equal((await api({...req,op:'claim'},'wrong')).status,403);
  assert.equal((await (await api({...req,op:'claim'})).json()).file_id,'privateRef');
  assert.equal((await api({...req,op:'claim'})).status,409);
  await api({...req,op:'result',metrics});
  assert.equal(count(),0);
  const accept=messages.at(-1).reply_markup.inline_keyboard[0][0].callback_data;
  assert.ok(accept.length<=64);
  await Promise.all([press(accept),press(accept)]);
  assert.equal(count(),1);
  assert.equal(env.sql.prepare("SELECT views FROM analytics_videos WHERE title='Post'").get().views,1201);
  assert.equal((await internalGet(env,"backup/export?table=tt_screen_requests")).status,400);
  assert.equal((await (await internalGet(env,"backup/export?table=tt_screen_history")).json()).total_rows,1);
  env.WORKER_API_SECRET="internal";
  await press("tts:pick1234567890123456789");
  await upload(messages.length);
  await api({...jobs[1].inputs,op:'claim'});
  await api({...jobs[1].inputs,op:'result',metrics:{...metrics,saves:456}});
  await press(messages.at(-1).reply_markup.inline_keyboard[0][0].callback_data);
  assert.equal(count(),1);
  assert.equal(JSON.parse(env.sql.prepare('SELECT payload FROM tt_screen_history').get().payload).saves,30);
});

test('expired, cancelled, wrong-format and stale measurements never enter history',async t=>{
  const {env,api,press,upload,count,metrics,messages,jobs}=await reviewFixture(t);
  await upload(2);
  const req=jobs[0].inputs;
  env.sql.exec('UPDATE tt_screen_requests SET expires=1');
  assert.equal((await api({...req,op:'claim'})).status,409);
  for(const changes of [{kind:'video',avg_seconds:6,completion_pct:14},{updated:'2001-01-01'},{photos:1},{}]){
    await press("tts:pick1234567890123456789");
    await upload(messages.length);
    const job=jobs.at(-1).inputs;
    await api({...job,op:'claim'});
    const data=await (await api({...job,op:'result',metrics:{...metrics,...changes}})).json();
    assert.equal(data.review,Object.keys(changes).length===0);
    await press("tts:no"+job.request_id);
    await press("tts:yes"+job.request_id);
    assert.equal(count(),0);
  }
});

test('legacy video links with no duration allow a verified carousel overview, timed videos reject it',async t=>{
  const {env,api,press,upload,metrics,messages,jobs,count}=await reviewFixture(t);
  env.sql.exec("UPDATE analytics_videos SET url='https://example.org/video/1', duration_sec=0 WHERE title='Post'");
  for (const duration of [0,10]) {
    env.sql.prepare("UPDATE analytics_videos SET duration_sec=? WHERE title='Post'").run(duration);
    await press("tts:pick1234567890123456789");
    assert.match(messages.at(-1).text,/2025-01-01 02:00/);
    await upload(messages.length);
    const job=jobs.at(-1).inputs;
    await api({...job,op:'claim'});
    const data=await (await api({...job,op:'result',metrics})).json();
    assert.equal(data.review,duration===0);
    if (duration===0) assert.match(messages.at(-1).text,/2.4 \/ 4/);
    await press("tts:no"+job.request_id);
    assert.equal(count(),0);
  }
});

test('an owner can review a video snapshot without turning rounded views into counters',async t=>{
  const {env,api,press,upload,metrics,messages,jobs,count}=await reviewFixture(t);
  env.sql.exec("UPDATE analytics_videos SET url='https://example.org/video/42', duration_sec=10 WHERE title='Second'");
  await press("tts:pick42");
  await upload(messages.length);
  const job=jobs.at(-1).inputs;
  await api({...job,op:'claim'});
  const video={...metrics,kind:'video',avg_seconds:12.6,completion_pct:42.3,views_display:['12K','12.3K']};
  assert.equal((await (await api({...job,op:'result',metrics:video})).json()).review,true);
  await press(messages.at(-1).reply_markup.inline_keyboard[0][0].callback_data);
  assert.equal(count(),1);
  const snapshot=JSON.parse(env.sql.prepare("SELECT payload FROM tt_screen_history WHERE post='42'").get().payload);
  assert.equal(snapshot.avg_seconds,12.6);
  assert.equal(snapshot.completion_pct,42.3);
  assert.ok(!('photos' in snapshot) && !('views' in snapshot));
});

test('briefing identifies tomorrow’s gap in Kyiv and bounds the preview across New Year', async t => {
  const { buildMorningPage } = await import('../src/reports.js');
  const env = setup(t);
  env.sql.exec("INSERT OR REPLACE INTO settings(key,value) VALUES ('ui_lang','uk')");
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-30T05:00:00Z')});
  env.sql.exec("INSERT INTO settings(key,value) VALUES ('threads_publish_mode','auto'),('tg_publish_mode','auto')");
  await sync(env);
  env.sql.exec(`UPDATE calendar_slots SET status='ready' WHERE platform IN ('instagram','tiktok')
    OR (platform='youtube' AND scheduled_utc LIKE '2026-12-30%')`);
  const brief = await buildMorningPage(env);
  assert.match(brief,/48 год · <b>1<\/b>\n🔴 <b>31\.12,? 19:35<\/b> · YouTube Shorts/);
  env.sql.exec(`UPDATE calendar_slots SET status='ready' WHERE platform='youtube';
    INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status) VALUES
    ('gap1','default','2026-12-31T22:15:00.000Z','instagram','reels','draft'),
    ('gap2','default','2026-12-31T22:20:00.000Z','youtube','shorts','empty'),
    ('gap3','default','2026-12-31T22:25:00.000Z','youtube','shorts','empty'),
    ('gap4','default','2026-12-31T22:30:00.000Z','youtube','shorts','empty')`);
  const multi = await buildMorningPage(env);
  assert.match(multi,/48 год · <b>4<\/b>\n🟡 <b>01\.01,? 00:15<\/b> · Instagram Reels · Чернетка/);
  assert.match(multi,/00:25/);
  assert.doesNotMatch(multi,/00:30/);
  env.sql.exec("UPDATE calendar_slots SET status='ready' WHERE slot_id LIKE 'gap%'");
  assert.match(await buildMorningPage(env),/нічого заповнювати не потрібно/);
});

test('Threads skips a stock tag question and keeps the source private through publication',async t=>{
  const body='Ти б зізнався, що образився ще вчора, чи вже пізно?';
  const {env,item}=await simulateThreads(t,false,{body_text:'Знову відкриваю старий чат. ЗНАЙОМО?! 🙃',alternative:body});
  assert.equal(item.body_text,body);
  const source=JSON.parse(item.publish_receipt_json).threads_source;
  assert.equal(source.slot_id,'y');
  env.sql.exec("INSERT OR REPLACE INTO settings(key,value) VALUES ('ui_lang','uk')");
  assert.match((await screen(env,'cal_open','th')).text,/Тема з Instagram · 28\.12 · YesterdayScene/);
  env.THREADS_ACCESS_TOKEN='mock';
  env.THREADS_POLL_DELAY_MS=0;
  const sent=[], notices=[];
  fetch.mock.mockImplementation(async (url,init)=>{
    if (url.includes('graph.threads.net')) {
      if (url.endsWith('/threads')) sent.push(init.body.get('text'));
      return Response.json({id:'mockpost',status:'FINISHED'});
    }
    if (url.endsWith('/sendMessage')) notices.push(JSON.parse(init.body).text);
    return Response.json({ok:true});
  });
  t.mock.timers.tick(15*60000);
  const {runCalendarReminders}=await import('../src/calendar.js');
  await runCalendarReminders(env);
  await runCalendarReminders(env);
  assert.deepEqual(sent,[body]);
  assert.equal(slot(env,'th').status,'published');
  const receipt=JSON.parse(slot(env,'th').publish_receipt_json);
  assert.equal(receipt.post_id,'mockpost');
  assert.deepEqual(receipt.threads_source,source);
  assert.match(notices.join(' '),/Тема з Instagram · 28\.12 · YesterdayScene/);
});

test('Threads avoids a repeated last question despite a different opening',async t=>{
  const body='Коли ти востаннє йшов з гостей, бо просто хотів додому?';
  const {item}=await simulateThreads(t,true,{body_text:'Усміхаюсь і киваю. Як ти кажеш ні?',alternative:body},
    true,false,'Колега просить підмінити. Як ти кажеш ні?');
  assert.equal(item.body_text,body);
});

test('Threads prefers a specific question and allows a natural use of a familiar word',async t=>{
  const body='Чому в незнайомому місті кожне друге обличчя здається знайомим?';
  const {item}=await simulateThreads(t,false,{body_text:'На вокзалі знову когось упізнав.',alternative:body});
  assert.equal(item.body_text,body);
});

test('two canned Ukrainian questions leave the slot available for retry',async t=>{
  const {item}=await simulateThreads(t,false,{body_text:'Цілий день збираюся подзвонити. Було таке?',alternative:'А ти?'});
  assert.equal(item.status,'empty');
  assert.equal(item.body_text,'');
});

for (const failure of ['gateway','disconnect','rejected']) {
  test('Stage 2 dispatch '+failure+' keeps other reminders running and handles late receipts',async t=>{
    const {runCalendarReminders}=await import('../src/calendar.js');
    const env=setup(t);
    env.GH_DISPATCH_TOKEN='mock';
    env.TELEGRAM_CHAT_ID='1';
    t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-01T10:00:00Z')});
    addJob(env);
    env.sql.exec(`INSERT INTO settings(key,value) VALUES ('tiktok_publish_mode','inbox');
      INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,target_tier,body_text)
      VALUES('clip','default','2026-10-01T10:00:00.000Z','tiktok','video','ready','j','t3','Caption'),
            ('other','default','2026-10-01T10:04:00.000Z','x','text','ready','','t0','Other')`);
    let attempts=0;
    const notices=[];
    fetch.mock.mockImplementation(async (url,init)=>{
      if(url.includes('/dispatches')){
        attempts++;
        if(failure==='disconnect') throw Error('connection closed');
        return new Response('',{status:failure==='gateway'?502:422});
      }
      notices.push(JSON.parse(init.body));
      return Response.json({ok:true,result:{message_id:1}});
    });
    await runCalendarReminders(env);
    await runCalendarReminders(env);
    assert.equal(slot(env,'other').reminder_sent,1);
    assert.equal(attempts,1);
    const manual=JSON.stringify(notices).includes('cal_done:clip');
    if(failure==='rejected'){
      assert.equal(manual,true);
      return;
    }
    assert.equal(manual,false);
    assert.equal(slot(env,'clip').status,'publishing');
    assert.equal(notices.filter(n=>n.text?.includes('TikTok')).length,1);
    await action(env,'cal_pub_now','clip');
    assert.equal(attempts,1);
    await finalizeCalendarSlotResult(env,{slotId:'clip',jobId:'j',platform:'tiktok',status:'published',externalId:'p'});
    assert.equal(slot(env,'clip').status,'published');
  });
}

test('manual YouTube publish with lost reply cannot be started by a second tap',async t=>{
  const env=setup(t);
  env.GH_DISPATCH_TOKEN='mock';
  env.TELEGRAM_CHAT_ID='1';
  addJob(env);
  env.sql.prepare(`INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,target_tier)
    VALUES('short','default',?,'youtube','shorts','ready','j','t3')`).run(later);
  let calls=0;
  fetch.mock.mockImplementation(async url=>{
    if(url.includes('/dispatches')){
      calls++;
      return new Response('',{status:503});
    }
    return Response.json({ok:true});
  });
  await action(env,'cal_pub_now','short');
  await action(env,'cal_pub_now','short');
  assert.equal(calls,1);
  assert.equal(slot(env,'short').status,'publishing');
});

test('reapplying the release schema preserves a full calendar, jobs and settings',async t=>{
  const env=setup(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-30T05:00:00Z')});
  addJob(env);
  env.sql.exec("INSERT INTO settings(key,value) VALUES ('threads_publish_mode','auto'),('tiktok_publish_mode','inbox')");
  await sync(env);
  const read=()=>['jobs','calendar_slots','settings'].map(table=>env.sql.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());
  const before=read();
  assert.ok(before[1].length>=49);
  env.sql.exec(schema);
  env.sql.exec(schema);
  assert.deepEqual(read(),before);
});

test('confirmed carousel only reminds once and cannot be uploaded again',async t=>{
  const {runCalendarReminders}=await import('../src/calendar.js');
  const {photoEligible}=await import('../src/tiktok_photos.js');
  const env=setup(t);
  Object.assign(env,{GH_DISPATCH_TOKEN:'mock',WORKER_API_SECRET:'test',TT_PHOTO_INBOX:'enabled',
    TIKTOK_VERIFIED_PHOTO_ORIGIN:'https://media.example.org',TT_PHOTOS:{}});
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-01T10:00:00Z')});
  addJob(env);
  const meta={tier:'t2_1',carousel_file_ids_9x16:['a','b'],tiktok_photo_inbox_confirmed:true};
  assert.equal(photoEligible(env,meta),false);
  env.sql.prepare('UPDATE jobs SET video_meta_json=? WHERE job_id=?').run(JSON.stringify(meta),'j');
  env.sql.exec(`INSERT INTO settings(key,value) VALUES ('tiktok_publish_mode','inbox');
    INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,target_tier)
    VALUES('slides','default','2026-10-01T10:05:00.000Z','tiktok','carousel','ready','j','t2_1')`);
  await Promise.all([runCalendarReminders(env),runCalendarReminders(env)]);
  assert.equal(fetch.mock.calls.length,1);
  const [url,opts]=fetch.mock.calls[0].arguments;
  assert.match(String(url),/sendMessage/);
  assert.match(opts.body,/cal_done:slides/);
  assert.equal(slot(env,'slides').status,'ready');
  assert.equal(slot(env,'slides').reminder_sent,1);
});

for (const platform of ['instagram','tiktok']) {
  test(platform+' photo staging only accepts the right ordered masters once', async t=>{
    const {runCalendarReminders} = await import('../src/calendar.js');
    const {photoStage,igSlidesEligible,photoEligible}=await import('../src/tiktok_photos.js');
    const env=setup(t);
    Object.assign(env,{GH_DISPATCH_TOKEN:'mock',TT_PHOTO_INBOX:'enabled',WORKER_PUBLIC_URL:'https://media.example.org', TT_PHOTOS:{put:async()=>{}}});
    t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-01T10:00:00Z')});
    addJob(env);
    env.IG_CAROUSEL_THREADS_MIRROR='enabled';
    const ig=platform==='instagram', ids=ig?Array.from('abcdefg'):['single'];
    const meta=ig?{tier:'t2',slide_count:7,carousel_file_ids:ids}:{tier:'t1',is_static_card:true,file_id_9x16:ids[0]};
    assert.equal(igSlidesEligible(env,{...meta,slide_count:8}),false);
    assert.equal(photoEligible(env,{...meta,tiktok_publish_id:'live'},'photo'),false);
    env.sql.exec("INSERT INTO settings(key,value) VALUES ('ig_publish_mode','auto'),('tiktok_publish_mode','inbox')");
    env.sql.prepare("UPDATE jobs SET video_meta_json=? WHERE job_id='j'").run(JSON.stringify(meta));
    env.sql.prepare("INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,target_tier,body_text) VALUES('s','default','2026-10-01T10:00:00.000Z',?,?,'ready','j',?,'Caption')").run(platform,ig?'carousel':'photo',meta.tier);
    await Promise.all([runCalendarReminders(env),runCalendarReminders(env)]);
    assert.equal(slot(env,'s').status,'dispatched');
    assert.equal(fetch.mock.calls.length,1);
    const post=extra=>photoStage(env,{platform,slot_id:'s',brand:'default',job_id:'j',ids,op:'claim',...extra});
    assert.equal((await post({platform:ig?'tiktok':'instagram'})).status,409);
    assert.equal((await post({ids:['wrong']})).status,409);
    const {lease,mirror}=await (await post({})).json();
    assert.ok(lease);
    assert.equal(mirror,ig);
    assert.equal((await post({})).status,409);
    for(let index=0;index<ids.length;index++){
      assert.equal((await post({op:'slide',lease,index,jpeg:'/9j/2Q=='})).status,200);
    }
    assert.equal((await post({op:'seal',lease})).status,200);
    assert.equal((await post({op:'seal',lease})).status,409);
  });
}

test('manual carousel checklist uses actual count and keeps owner confirmation',async t=>{
  const {runCalendarReminders}=await import('../src/calendar.js');
  const env=setup(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-01T10:00:00Z')});
  addJob(env);
  env.sql.exec(`UPDATE jobs SET video_meta_json='{"tier":"t2","slide_count":7}' WHERE job_id='j';
    INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,target_tier,title)
    VALUES('slides','default','2026-10-01T10:05:00.000Z','instagram','carousel','ready','j','t2','Example')`);
  await runCalendarReminders(env);
  const msg=JSON.parse(fetch.mock.calls.at(-1).arguments[1].body);
  assert.match(msg.text,/Slides · 7/);
  assert.doesNotMatch(msg.text,/5 slides/);
  await action(env,'cal_done','slides');
  assert.equal(JSON.parse(slot(env,'slides').publish_receipt_json).confirmed_by,'owner');
});

test('readiness checks legacy slide counts by brand without dispatching',async t=>{
  const {readiness}=await import('../src/calendar.js');
  const env=setup(t);
  addJob(env);
  env.sql.exec(`INSERT INTO settings(key,value) VALUES('threads_publish_mode','auto');
    UPDATE jobs SET video_meta_json='{"tier":"t2","slide_count":7,"carousel_file_ids":["a","b"]}';
    INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,scheduled_utc,status,job_id) VALUES
      ('bad','default','instagram','carousel','${later}','ready','j'),
      ('other','other','instagram','carousel','${later}','ready','j'),
      ('text','default','threads','text','${later}','empty','')`);
  const check=await readiness(env,'default','uk');
  assert.deepEqual(check.alerts.map(x=>x.id),['bad']);
  assert.match(check.lines.join(' '),/🔵 1/);
  Object.assign(env,{GH_DISPATCH_TOKEN:'mock',TT_PHOTO_INBOX:'enabled',WORKER_PUBLIC_URL:'https://media.example.org',TT_PHOTOS:{}});
  env.sql.exec(`UPDATE jobs SET video_meta_json='{"tier":"t2","slide_count":7,"carousel_file_ids":["a","b","c","d","e","f","g"]}'`);
  assert.equal((await readiness(env,'default','uk')).alerts.length,0);
  assert.equal(fetch.mock.calls.length,0);
  await action(env,'cal_check','0');
  assert.ok(JSON.parse(fetch.mock.calls.at(-1).arguments[1].body).text.includes('IG'));
});

test('overdue and snoozed Inbox tasks prompt once without replay, inactive brands stay untouched', async t=>{
  const env=setup(t);
  const {runCalendarReminders}=await import('../src/calendar.js');
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-01T10:00:00Z')});
  env.GH_DISPATCH_TOKEN='mock';
  env.sql.exec(`INSERT INTO settings(key,value) VALUES ('tiktok_publish_mode','inbox');
    INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id) VALUES
      ('late','default','2026-10-01T08:00:00.000Z','tiktok','video','ready','j'),
      ('sleep','default','2026-10-01T10:00:00.000Z','tiktok','photo','dispatched','j'),
      ('foreign','other','2026-10-01T10:00:00.000Z','tiktok','video','ready','other')`);
  await Promise.all([runCalendarReminders(env),runCalendarReminders(env)]);
  await runCalendarReminders(env);
  assert.equal(fetch.mock.calls.length,2);
  assert.ok(fetch.mock.calls.every(call=>call.arguments[0].endsWith('/sendMessage')));
  assert.equal(slot(env,'foreign').reminder_sent,0);
  assert.equal(slot(env,'late').status,'ready');
  assert.equal(slot(env,'sleep').status,'dispatched');
});

test('briefing counts unassigned reserve, manual and API receipts and hides raw timing JSON',async t=>{
  const env=setup(t);
  const {buildMorningPage}=await import('../src/reports.js');
  addJob(env);
  env.sql.exec(`UPDATE jobs SET status='vaulted',video_meta_json='{"drive_url":"link"}';
    INSERT INTO jobs(job_id,brand_slug,status,topic,video_meta_json) VALUES
      ('free','default','vaulted','test','{"drive_url":"link"}'),
      ('broken','default','vaulted','test','{"drive_url":"link","broken_link":true}');
    INSERT INTO settings(key,value) VALUES ('adaptive_timing_note_default','{"mode":"preview","comparisons":[{"label":"IG","hours":[{"hour":"19","n":6,"median":100},{"hour":"18","n":5,"median":80}]}]}')`);
  add(env,'a','published');add(env,'b','published');
  env.sql.exec(`UPDATE calendar_slots SET publish_receipt_json='{"confirmed_by":"owner"}' WHERE slot_id='a';
    UPDATE calendar_slots SET external_id='1' WHERE slot_id='b'`);
  const report=await buildMorningPage(env,{});
  assert.match(report,/Reserve 1\/5/);
  assert.match(report,/API 1 · manual 1/);
  assert.match(report,/19:00 .*n=6/);
  assert.doesNotMatch(report,/comparisons|preview"/);
});

test('screen conversion prefers exact views and spike reminder stops after fresh stats',async t=>{
  const {perThousand,recentSpike}=await import('../src/tiktok_stats.js');
  assert.equal(perThousand({followers:196,views_display:['35K','35.3K']}),'≈5.55');
  assert.equal(perThousand({followers:7,views_display:['2,571','2.6K']}),'2.72');
  assert.equal(perThousand({followers:7,views_display:['0','0']}),'');
  const env=setup(t);
  env.sql.exec(`INSERT INTO analytics_videos(brand_slug,platform,video_id,published_at,spike_alerted_at)
    VALUES ('default','tiktok','123',datetime('now','-20 days'),datetime('now'))`);
  assert.equal((await recentSpike(env,'default')).video_id,'123');
  env.sql.exec("INSERT INTO tt_screen_history(brand,post,day,payload) VALUES ('default','123',date('now'),'{}')");
  assert.ok(!await recentSpike(env,'default'));
});

test('platform calendar separates upcoming gaps, keeps page on return and never writes', async t=>{
  const env=setup(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-28T06:00:00Z')});
  await sync(env);
  env.sql.exec("INSERT INTO settings(key,value) VALUES ('threads_publish_mode','auto'); PRAGMA query_only=ON");
  const list=await screen(env,'cal_view','channels');
  assert.ok(list.labels.some(x=>x.includes('Threads · 14')&&!x.includes('🔴')));
  assert.ok(list.labels.some(x=>x.includes('YouTube · 7 · 🔴 7')));
  const th=await screen(env,'cal_view','p_threads');
  assert.match(th.text,/11:30/);
  assert.match(th.text,/20:30/);
  assert.doesNotMatch(th.text,/19:35/);
  assert.ok(th.actions.includes('cal_view:p_threads~1'));
  const next=await screen(env,'cal_view','p_threads~1');
  const pick=next.actions.find(x=>x.startsWith('cal_open:'));
  assert.ok((await screen(env,'cal_open',pick.slice(9))).actions.includes('cal_view:p_threads~1'));
  for(const p of ['youtube','tiktok','instagram','telegram','threads','x']){
    const rule=await screen(env,'cal_view','schedule_'+p);
    assert.ok(rule.actions.some(x=>x.startsWith('cal_tpl_toggle:')));
  }
});

test('turning off one Threads window retains the other and all assigned posts',async t=>{
  const env=setup(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-28T06:00:00Z')});
  await sync(env);
  const windows=()=>env.sql.prepare("SELECT * FROM calendar_slots WHERE platform='threads' AND scheduled_utc LIKE '2026-12-28%' ORDER BY scheduled_utc").all();
  const [am,pm]=windows();
  env.sql.prepare("UPDATE calendar_slots SET status='ready',title='Keep' WHERE slot_id=?").run(pm.slot_id);
  const toggle=async id=>{
    const menu=await screen(env,'cal_view','schedule_threads');
    const key=menu.actions.find(k=>k.startsWith('cal_tpl_toggle:'+id+'|'));
    const after=await screen(env,'cal_tpl_toggle',key.split(':')[1]);
    assert.ok(after.actions.includes('cal_view:p_threads'));
  };
  await toggle('mon_th_am');
  assert.equal(windows().length,1);
  assert.equal(slot(env,am.slot_id),undefined);
  await toggle('mon_th_pm');
  assert.equal(slot(env,pm.slot_id).title,'Keep');
  await toggle('mon_th_am');
  assert.equal(windows().length,2);
});

test('vault searches past 25 rejected rows, excludes L1 and rechecks stale buttons',async t=>{
  const env=setup(t);
  const put=env.sql.prepare("INSERT INTO jobs(job_id,brand_slug,topic,status,video_meta_json) VALUES (?,'default','Topic','vaulted',?)");
  for(let i=0;i<30;i++)put.run('a'+i,JSON.stringify({tier:'l1',drive_url:'wide'}));
  put.run('z',JSON.stringify({tier:'t1_2',drive_url:'vertical'}));
  env.sql.prepare("INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,status,scheduled_utc) VALUES ('yt','default','youtube','shorts','empty',?)").run(later);
  const choices=await screen(env,'cal_pick_vid','yt');
  assert.deepEqual(choices.actions.filter(x=>x.startsWith('cal_attach:')),['cal_attach:yt|z']);
  env.sql.exec("UPDATE jobs SET video_meta_json=json_set(video_meta_json,'$.media_missing',1) WHERE job_id='z'");
  await action(env,'cal_attach','yt|z');
  assert.equal(slot(env,'yt').status,'empty');
});

test('parallel vault attachments reserve a job once per brand, platform and format',async t=>{
  const env=setup(t);
  env.sql.exec(`INSERT INTO jobs(job_id,brand_slug,topic,status,video_meta_json) VALUES ('v','default','Topic','vaulted','{"tier":"t3","drive_url":"clip"}')`);
  for (const id of ['a','b']) env.sql.prepare("INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,status,scheduled_utc) VALUES (?,'default','youtube','shorts','empty',?)").run(id,later);
  await Promise.all(['a','b'].map(id=>action(env,'cal_attach',id+'|v')));
  assert.equal(['a','b'].filter(id=>slot(env,id).job_id==='v').length,1);
});

import {weeklyPlan} from '../src/calendar.js';
function planSetup(t) {
  const env=setup(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-31T08:00:00Z')});
  env.sql.exec(`INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,target_tier) VALUES
    ('general','default','2026-12-31T17:35:00.000Z','youtube','shorts','t1'),
    ('specific','default','2027-01-01T17:35:00.000Z','youtube','shorts','t1_1'),
    ('other','default','2027-01-02T17:35:00.000Z','youtube','shorts','t1_1'),
    ('past','default','2026-12-31T07:35:00.000Z','youtube','shorts','t1'),
    ('later','default','2027-01-06T22:00:00.000Z','youtube','shorts','t1'),
    ('text','default','2026-12-31T17:00:00.000Z','telegram','post','t0'),
    ('ig','default','2026-12-31T17:30:00.000Z','instagram','reels','t1_1');
    INSERT INTO jobs(job_id,brand_slug,topic,status,video_meta_json) VALUES
    ('a','default','Morning','vaulted','{"tier":"t1_1","drive_url":"https://example.org/one"}'),
    ('b','default','Night','vaulted','{"tier":"t1","drive_url":"https://example.org/two"}'),
    ('c','default','Missing','vaulted','{"tier":"t1_1","media_missing":1,"drive_url":"https://example.org/missing"}'),
    ('d','default','Used','vaulted','{"tier":"t1_1","youtube_video_id":"id","drive_url":"https://example.org/used"}');`);
  return env;
}
test('weekly preview preserves exact variants, allows cross-posts and leaves the database untouched',async t=>{
  const env=planSetup(t);
  env.sql.exec('PRAGMA query_only=ON');
  const plan=await weeklyPlan(env,brand);
  assert.deepEqual(plan.map(x=>[x.s.slot_id,x.j?.job_id]),[['ig','a'],['general','b'],['specific','a'],['other',undefined]]);
  const menu=await screen(env,'cal_plan','0');
  assert.equal(menu.actions.filter(x=>x.startsWith('cal_match:')).length,3);
  assert.doesNotMatch(menu.text,/\{total\}|\{found\}|\{missing\}/);
});
test('assignment buttons reject changed assets, confirmed matches keep time and cannot be replayed',async t=>{
  const env=planSetup(t);
  const [ig,yt]=await weeklyPlan(env,brand);
  env.sql.exec("UPDATE jobs SET topic='Updated' WHERE job_id='a'");
  await action(env,'cal_match',ig.key);
  assert.equal(slot(env,'ig').status,'empty');
  await action(env,'cal_match',yt.key);
  assert.equal(slot(env,'general').job_id,'b');
  assert.equal(slot(env,'general').scheduled_utc,yt.s.scheduled_utc);
  await action(env,'cal_match',yt.key);
  assert.equal(slot(env,'specific').status,'empty');
  assert.equal(slot(env,'other').status,'empty');
});
test('timing exposes limited samples without promoting an untested hour',async t=>{
  const env=setup(t);
  timingBatch(env,'youtube','shorts',12,900,4);
  timingBatch(env,'youtube','shorts',14,100,5);
  const output=await computeOptimalPublishTimes(env,brand);
  assert.equal(output.comparisons.length,0);
  assert.match(output.progress[0].samples.join(' '),/× 5 .*× 4/);
});
test('photo variants cannot silently fill pure typography slots for T1 and T2',async t=>{
  const env=planSetup(t);
  env.sql.exec(`DELETE FROM jobs WHERE job_id='b';
    INSERT INTO jobs(job_id,brand_slug,topic,status,video_meta_json) VALUES
    ('car','default','Photo','vaulted','{"tier":"t2_1","drive_url_9x16":"https://example.org/car"}');
    INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,target_tier)
    VALUES ('tt','default','2026-12-31T17:25:00.000Z','tiktok','carousel','t2')`);
  const plan=await weeklyPlan(env,brand);
  assert.ok(plan.filter(x=>['general','tt'].includes(x.s.slot_id)).every(x=>!x.j));
  env.sql.exec("UPDATE calendar_slots SET target_tier='t2_1' WHERE slot_id='tt'");
  assert.equal((await weeklyPlan(env,brand)).find(x=>x.s.slot_id==='tt').j.job_id,'car');
});

import {productionQueue} from '../src/calendar.js';
function productionSetup(t){
  const env=planSetup(t);
  env.sql.exec(`DELETE FROM jobs;
    INSERT INTO jobs(job_id,brand_slug,topic,status,script_json) VALUES
    ('x','default','Family secrets','idea','{"production_tier":"t1_1"}'),
    ('y','default','Communication boundaries','idea','{"production_tier":"t1_1"}'),
    ('z','default','Silence at home','idea','{"production_tier":"t1"}'),
    ('other','different','Outside','idea','{}');
    INSERT INTO analytics_videos(brand_slug,platform,video_id,title,views,tier,published_at)
    VALUES('default','instagram','a','Respecting boundaries',1000,'t1_1',datetime('now','-3 days'))`);
  return env;
}
test('production groups cross-platform gaps, keeps exact styles, ranks related topics and opens read-only preview',async t=>{
  const env=productionSetup(t);
  env.sql.exec('PRAGMA query_only=ON');
  const units=await productionQueue(env,brand);
  assert.deepEqual(units.map(u=>[u.tier,u.slots.length,u.idea.job_id]),[['t1_1',2,'y'],['t1',1,'z'],['t1_1',1,'x']]);
  const menu=await screen(env,'cal_queue','0');
  assert.equal(menu.actions.filter(k=>k.startsWith('cal_review:')).length,3);
  const card=await screen(env,'cal_review',units[0].key);
  assert.ok(card.actions.includes('cal_produce:'+units[0].key));
  assert.match(card.text,/Respecting boundaries/);
  assert.ok(fetch.mock.calls.every(c=>!String(c.arguments[0]).includes('github.com')));
});
test('production skips covered demand, duplicate topics, changed and past slots',async t=>{
  const env=productionSetup(t);
  const [first]=await productionQueue(env,brand);
  env.sql.exec("UPDATE jobs SET status='pending_approval',video_meta_json='{\"tier\":\"t1_1\"}' WHERE job_id='y'; UPDATE jobs SET topic='Communication boundaries!' WHERE job_id='x'");
  const units=await productionQueue(env,brand);
  assert.equal(units[0].active.job_id,'y');
  assert.ok(!units[2].idea);
  await action(env,'cal_produce',first.key);
  env.sql.exec("UPDATE calendar_slots SET status='skipped' WHERE slot_id='general'");
  await action(env,'cal_produce',units[1].key);
  assert.equal(env.sql.prepare("SELECT count(*) n FROM jobs WHERE status='queued'").get().n,0);
});
test('production approval claims once, preserves photo style and never schedules',async t=>{
  const env=productionSetup(t);
  env.GH_DISPATCH_TOKEN='mock';
  const [first]=await productionQueue(env,brand);
  await Promise.all([action(env,'cal_produce',first.key),action(env,'cal_produce',first.key)]);
  const calls=fetch.mock.calls.filter(c=>String(c.arguments[0]).includes('github.com'));
  assert.equal(calls.length,1);
  const {inputs}=JSON.parse(calls[0].arguments[1].body);
  assert.equal(inputs.mode,'render');
  assert.equal(inputs.tier,'t1');
  const job=env.sql.prepare("SELECT * FROM jobs WHERE job_id='y'").get();
  assert.equal(job.status,'queued');
  assert.equal(JSON.parse(job.video_meta_json).visual_style,'photo');
  assert.equal(slot(env,'ig').status,'empty');
});
test('definite dispatch failure restores the original idea, uncertain delivery is held for review',async t=>{
  const env=productionSetup(t);
  const [first]=await productionQueue(env,brand);
  await action(env,'cal_produce',first.key);
  const status=()=>env.sql.prepare("SELECT status FROM jobs WHERE job_id='y'").get().status;
  assert.equal(status(),'idea');
  env.GH_DISPATCH_TOKEN='mock';
  fetch.mock.mockImplementation(async url=>{
    if(String(url).includes('github.com'))throw Error('timeout');
    return Response.json({ok:true});
  });
  await action(env,'cal_produce',first.key);
  assert.equal(status(),'queued');
  assert.equal(env.sql.prepare("SELECT COUNT(*) n FROM interruptions WHERE job_id='y'").get().n,1);
});
for (const [tier,mode] of [['t2_1','render'],['t3','render'],['t4','t4_kit'],['t5','t5_kit']]) {
  test('approved queue uses existing workflow variant '+tier, async t=>{
    const env=productionSetup(t);
    env.GH_DISPATCH_TOKEN='mock';
    env.sql.exec("DELETE FROM jobs; DELETE FROM calendar_slots WHERE slot_id!='ig'");
    env.sql.prepare("UPDATE calendar_slots SET target_tier=?,format=?").run(tier,tier==='t2_1'?'carousel':'reels');
    env.sql.exec("INSERT INTO jobs(job_id,brand_slug,topic,status) VALUES ('proposal','default','Fresh angle','idea')");
    const [unit]=await productionQueue(env,brand);
    await action(env,'cal_produce',unit.key);
    const calls=fetch.mock.calls.filter(c=>String(c.arguments[0]).includes('github.com'));
    assert.equal(calls.length,1);
    const {inputs}=JSON.parse(calls[0].arguments[1].body);
    assert.equal(inputs.mode,mode);
    assert.equal(inputs.tier,tier.split('_')[0]);
    assert.equal(slot(env,'ig').job_id,'');
  });
}

test('active work survives a full calendar and links only to the original review',async t=>{
  const env=productionSetup(t);
  env.sql.exec(`DELETE FROM calendar_slots;
    UPDATE jobs SET status='pending_approval',telegram_message_id=85 WHERE job_id IN ('other','x');
    UPDATE jobs SET status='waiting_flow_assets',telegram_message_id=86 WHERE job_id='y';
    UPDATE jobs SET status='queued',telegram_message_id=87,video_meta_json='broken',
      updated_at=datetime('now','-2 hours') WHERE job_id='z'; PRAGMA query_only=ON`);
  assert.ok((await screen(env,'cal_queue','0')).actions.includes('cal_work:0'));
  const menu=await screen(env,'cal_work','0');
  assert.match(menu.text,/Family secrets/);
  assert.match(menu.text,/Flow/);
  assert.match(menu.text,/GitHub Actions/);
  assert.doesNotMatch(menu.text,/Outside/);
  const refs=menu.actions.filter(k=>k.startsWith('cal_origin:'));
  assert.equal(refs.length,2);
  for(const [i,ref] of refs.entries()){
    await action(env,'cal_origin',ref.split(':')[1]);
    const body=JSON.parse(fetch.mock.calls.at(-1).arguments[1].body);
    assert.deepEqual(body.reply_parameters,{message_id:85+i,allow_sending_without_reply:false});
    assert.equal(body.reply_markup,undefined);
  }
  assert.ok(fetch.mock.calls.every(c=>!String(c.arguments[0]).includes('github.com')));
});
test('changed or forged review reference cannot target another message',async t=>{
  const env=productionSetup(t);
  env.sql.exec("UPDATE jobs SET status='pending_approval',telegram_message_id=45 WHERE job_id='y'");
  const ref=(await screen(env,'cal_work','0')).actions[0].split(':')[1];
  await action(env,'cal_origin',ref.replace('45.','46.'));
  env.sql.exec("UPDATE jobs SET status='published' WHERE job_id='y'");
  await action(env,'cal_origin',ref);
  assert.ok(fetch.mock.calls.every(c=>!JSON.parse(c.arguments[1].body).reply_parameters));
});
test('work list pages and shrinks without losing navigation',async t=>{
  const env=productionSetup(t);
  for(let i=0;i<6;i++) env.sql.prepare("INSERT INTO jobs(job_id,brand_slug,topic,status) VALUES(?,'default',?,'queued')").run('w'+i,'Active '+i);
  assert.ok((await screen(env,'cal_work','0')).actions.includes('cal_work:1'));
  assert.match((await screen(env,'cal_work','1')).text,/Active 5/);
  env.sql.exec("UPDATE jobs SET status='vaulted'");
  assert.deepEqual((await screen(env,'cal_work','1')).actions,['cal_queue:0']);
});
test('manual content arriving during production claim prevents dispatch',async t=>{
  const env=productionSetup(t);
  env.GH_DISPATCH_TOKEN='mock';
  const [unit]=await productionQueue(env,brand);
  const prepare=env.DB.prepare;
  env.DB.prepare=query=>{
    if(query.includes("UPDATE jobs SET status='queued'")) env.sql.exec("UPDATE calendar_slots SET body_text='manual' WHERE slot_id='ig'");
    return prepare(query);
  };
  await action(env,'cal_produce',unit.key);
  assert.equal(slot(env,'ig').body_text,'manual');
  assert.equal(env.sql.prepare("SELECT status FROM jobs WHERE job_id='y'").get().status,'idea');
  assert.ok(fetch.mock.calls.every(c=>!String(c.arguments[0]).includes('github.com')));
});

async function recoveryCase(t,platform='youtube',format='shorts',second=204,delay='360'){
  const {runCalendarReminders}=await import('../src/calendar.js');
  const env=setup(t);
  Object.assign(env,{GH_DISPATCH_TOKEN:'mock',TELEGRAM_CHAT_ID:'1',TT_PHOTO_INBOX:'enabled',WORKER_PUBLIC_URL:'https://media.example.org',TT_PHOTOS:{put:async()=>{}}});
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-31T10:00:00Z')});
  addJob(env);
  env.sql.exec("INSERT OR REPLACE INTO settings(key,value) VALUES ('youtube_privacy','private'),('tg_publish_mode','auto'),('ig_publish_mode','auto'),('tiktok_publish_mode','inbox')");
  const meta=format==='carousel'?{tier:'t2',slide_count:2,carousel_file_ids:['a','b'],carousel_file_ids_9x16:['a','b']}:{tier:'t3'};
  env.sql.prepare("UPDATE jobs SET video_meta_json=?").run(JSON.stringify(meta));
  env.sql.prepare("INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,target_tier,body_text) VALUES('r','default',?,?,?,'ready','j',?,'Demo')").run(new Date().toISOString(),platform,format,meta.tier);
  const calls=[],alerts=[];
  fetch.mock.mockImplementation(async (url,init)=>{
    if(url.includes('/dispatches')){
      calls.push(JSON.parse(init.body).inputs);
      if(calls.length===1) return new Response(null,{status:429,headers:{'Retry-After':delay}});
      return new Response(null,{status:second});
    }
    alerts.push(JSON.parse(init.body));
    return Response.json({ok:true,result:{message_id:42}});
  });
  const tick=()=>runCalendarReminders(env);
  await tick();
  assert.equal(calls.length,1);
  return {env,tick,calls,alerts,receipt:()=>JSON.parse(slot(env,'r').publish_receipt_json)};
}

for(const [platform,format] of [['youtube','shorts'],['telegram','video'],['instagram','reels'],['instagram','carousel'],['tiktok','video'],['tiktok','carousel']]){
  test('rate limit retries once after cooldown under concurrent cron '+platform+' '+format,async t=>{
    const {tick,calls,alerts,receipt}=await recoveryCase(t,platform,format);
    assert.equal(receipt().stage,'backoff');
    t.mock.timers.tick(300000);
    await tick();
    assert.equal(calls.length,1);
    t.mock.timers.tick(300000);
    await Promise.all([tick(),tick()]);
    await tick();
    assert.equal(calls.length,2);
    assert.deepEqual(calls[1],calls[0]);
    assert.equal(receipt().retry,1);
    if(format==='carousel')assert.equal(receipt().mode,platform==='instagram'?'ig_slides':'photo_inbox');
    assert.equal(alerts.length,0);
  });
}
for(const reason of ['privacy','owner','content','asset','expired']){
  test('no replay after '+reason+' change during cooldown',async t=>{
    const {env,tick,calls,alerts}=await recoveryCase(t);
    if(reason==='privacy') env.sql.exec("UPDATE settings SET value='public' WHERE key='youtube_privacy'");
    if(reason==='owner') await action(env,'cal_done','r');
    if(reason==='content') env.sql.exec("UPDATE calendar_slots SET body_text='changed'");
    if(reason==='asset') env.sql.exec("UPDATE jobs SET video_meta_json='{}'");
    t.mock.timers.tick(reason==='expired'?2000000:600000);
    await tick(); await tick();
    assert.equal(calls.length,1);
    if(reason==='owner') assert.equal(slot(env,'r').status,'published');
    else assert.equal(alerts.length,1);
  });
}
for(const status of [429,503]){
  test('second dispatch '+status+' never triggers a third attempt',async t=>{
    const {tick,calls,alerts,receipt}=await recoveryCase(t,'youtube','shorts',status);
    t.mock.timers.tick(600000);
    await tick(); await tick(); await tick();
    assert.equal(calls.length,2);
    assert.equal(alerts.length,status===429?1:0);
    if(status===429) assert.equal(receipt().mode,'retry_exhausted');
    else assert.equal(receipt().stage,'dispatched');
  });
}
test('long cooldown never causes a late public send',async t=>{
  const {tick,calls,alerts}=await recoveryCase(t,'youtube','shorts',204,'7200');
  await tick();await tick();
  assert.equal(calls.length,1);
  assert.equal(alerts.length,1);
});
for(const reason of ['gateway','disconnect','malformed']){
  test('uncertain Telegram '+reason+' blocks resend and preserves other reminders',async t=>{
    const {runCalendarReminders}=await import('../src/calendar.js');
    const env=setup(t);
    env.TELEGRAM_CHAT_ID='1';
    env.sql.exec(`INSERT INTO settings(key,value) VALUES ('tg_channel_default','{"chat_id":"-100001"}'),('tg_publish_mode','auto');
      INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,body_text)
      VALUES('a','default',strftime('%Y-%m-%dT%H:%M:%fZ','now','-5 seconds'),'telegram','post','ready','Demo'),
      ('b','default',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'x','text','ready','Other')`);
    let sends=0;
    fetch.mock.mockImplementation(async (url,init)=>{
      if(JSON.parse(init.body).chat_id==='-100001'){
        sends++;
        if(reason==='disconnect') throw Error('disconnect');
        return new Response('bad',{status:reason==='gateway'?502:200});
      }
      return Response.json({ok:true,result:{message_id:42}});
    });
    await runCalendarReminders(env); await runCalendarReminders(env);
    assert.equal(sends,1);
    assert.equal(JSON.parse(slot(env,'a').publish_receipt_json).mode,'unconfirmed');
    assert.equal(slot(env,'b').reminder_sent,1);
  });
}
test('late receipt wins over a queued retry',async t=>{
  const {env,tick,calls}=await recoveryCase(t);
  await finalizeCalendarSlotResult(env,{slotId:'r',jobId:'j',platform:'youtube',status:'published',externalId:'confirmed'});
  t.mock.timers.tick(600000);
  await tick();
  assert.equal(calls.length,1);
  assert.equal(slot(env,'r').external_id,'confirmed');
});
test('a title edit during cooldown cancels recovery',async t=>{
  const {env,tick,calls}=await recoveryCase(t);
  env.sql.exec("UPDATE calendar_slots SET title='other'");
  t.mock.timers.tick(600000);
  await tick();
  assert.equal(calls.length,1);
});

test('Meta dates and unique published IDs survive repeated schema and sync', async t => {
  const env = setup(t);
  const { upsertAnalytics, buildAnalyticsDashboard } = await import('../src/analytics.js');
  env.sql.exec(`INSERT INTO settings(key,value) VALUES('tg_channel_default','{"username":"test"}');
    INSERT INTO analytics_videos(brand_slug,platform,video_id,published_at,updated_at)
      VALUES ('default','instagram','ig_7','2026-12-01T22:20:00+0000','2026-12-02');
    INSERT INTO calendar_slots(slot_id,brand_slug,platform,external_id,format,status,target_tier,scheduled_utc)
      VALUES ('a','default','instagram','7','carousel','published','T2.1',''),
             ('b','default','threads','7','text','published','T0',''),
             ('c','default','threads','th_7','text','published','T0',''),
             ('d','default','telegram','7','text','published','T0',''),
             ('e','other','instagram','7','carousel','published','T3',''),
             ('f','default','instagram','7','carousel','ready','T3','');`);
  env.sql.exec(schema);
  env.sql.exec(schema);
  const videos = [['threads','th_7'],['telegram','tg_test_7'],['telegram','tg_else_7']]
    .map(([platform,video_id]) => ({platform,video_id,published_at:'2026-12-01T22:01:00+0000'}));
  for(let i=0;i<2;i++) await upsertAnalytics(env,{brand_slug:brand,videos});
  assert.deepEqual(env.sql.prepare('SELECT tier FROM analytics_videos ORDER BY id').all().map(r=>r.tier),['t2.1','','t0','']);
  assert.equal(env.sql.prepare("SELECT updated_at FROM analytics_videos WHERE video_id='ig_7'").get().updated_at,'2026-12-02');
  assert.equal(env.sql.prepare('SELECT count(datetime(published_at)) n FROM analytics_videos').get().n,4);
  assert.match(await buildAnalyticsDashboard(env,brand,'quality'),/Telegram · 2 \/ 2 \/ 1 \/ 1/);
  assert.match(await buildAnalyticsDashboard(env,brand,'instagram'),/02\.12/);
});

test('analytics includes posts below rank 250 and counts confirmed screens once',async t=>{
  const env=setup(t);
  const { buildAnalyticsDashboard }=await import('../src/analytics.js');
  env.sql.exec(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<251)
    INSERT INTO analytics_videos(brand_slug,platform,video_id,views)
      SELECT 'default','tiktok',i,i FROM seq;
    INSERT INTO tt_screen_history(brand,post,day,payload) VALUES
      ('default','1','2026-12-01','{}'),('default','1','2026-12-02','{}'),('other','2','2026-12-03','{}');`);
  assert.match(await buildAnalyticsDashboard(env,brand,'quality'),/1 of 251 posts/);
  for(const tab of ['overview','tiktok']) assert.match(await buildAnalyticsDashboard(env,brand,tab),/251 posts/);
});

test('old reminders cannot confirm, publish, postpone, regenerate or cancel replacement content',async t=>{
  const env=setup(t);
  addJob(env); add(env,'post','ready','telegram');
  env.sql.exec("UPDATE calendar_slots SET format='post',body_text='original'");
  const original=await slotButtonId(slot(env,'post'));
  env.sql.exec("UPDATE calendar_slots SET body_text='replacement'");
  const expected=slot(env,'post');
  for(const name of ['cal_done','cal_gen','cal_snooze','cal_del','cal_pub_now']){
    for(const arg of [original,'post']) {
      await handleCalendarCallback(env,{},1,{id:'old'},name,arg);
      assert.deepEqual(slot(env,'post'),expected);
    }
  }
  assert.ok(fetch.mock.calls.every(c=>c.arguments[0].startsWith('https://api.telegram.org/')));
  assert.equal(jobStatus(env),'scheduled');
});

test('snooze adds an hour to a future slot once and invalidates prior confirmation',async t=>{
  const env=setup(t);
  addJob(env);add(env,'post','ready','x');
  const key=await slotButtonId(slot(env,'post'));
  for(const name of ['cal_snooze','cal_snooze','cal_done']) await action(env,name,key);
  assert.equal(Date.parse(slot(env,'post').scheduled_utc),Date.parse(later)+3600000);
  assert.equal(slot(env,'post').status,'ready');
  env.sql.exec("UPDATE calendar_slots SET publish_receipt_json='null'");
  await action(env,'cal_done','post');
  assert.equal(JSON.parse(slot(env,'post').publish_receipt_json).confirmed_by,'owner');
});

test('reopening derived texts reuses stored material and skips model requests',async t=>{
  const env=setup(t);
  addJob(env);
  for(const [p,fmt] of [['threads','text'],['telegram','post'],['x','text']]){
    add(env,p,'ready',p);
    env.sql.prepare('UPDATE calendar_slots SET format=?,body_text=? WHERE slot_id=?').run(fmt,'Saved '+p,p);
  }
  const preview=await screen(env,'cal_derive','j');
  for(const p of ['telegram','threads','x']) assert.ok(preview.text.includes('Saved '+p),preview.text);
  for(const p of ['telegram','threads']) assert.ok(preview.actions.includes('cal_pub_now:'+await slotButtonId(slot(env,p))));
  assert.ok(fetch.mock.calls.every(c=>c.arguments[0].startsWith('https://api.telegram.org/')));
});

test('manual X confirmation counted once alongside historical unknown receipts',async t=>{
  const {buildMorningPage}=await import('../src/reports.js');
  const env=setup(t);
  add(env,'old','published','instagram');add(env,'msg','ready','x');
  const key=await slotButtonId(slot(env,'msg'));
  await action(env,'cal_done',key);
  await action(env,'cal_done',key);
  assert.match(await buildMorningPage(env,{}),/API 0 · manual 1 · unspecified 1/);
});

function stock(env,n,tier='t3') {
  const insert=env.sql.prepare("INSERT INTO jobs(job_id,brand_slug,topic,status,video_meta_json) VALUES (?,'default',?,'vaulted',?)");
  for(let i=0;i<n;i++) insert.run('stock'+i,'Topic '+i,JSON.stringify({tier,drive_url:'https://example.org/'+i}));
}
test('50 materials across New Year keep unique times, captions and assignments after repeated sync and repack',async t=>{
  const env=setup(t);
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-31T07:00:00Z')});
  stock(env,50);
  for(let i=0;i<50;i++) await action(env,'cal_spread','stock'+i);
  const rows=()=>snapshot(env).filter(r=>r.job_id.startsWith('stock') && r.status!=='skipped');
  const check=()=>{
    const all=rows();
    assert.equal(all.length,200);
    assert.equal(new Set(all.map(r=>r.platform+'|'+r.scheduled_utc)).size,200);
    assert.equal(new Set(all.map(r=>r.platform+'|'+r.job_id)).size,200);
    assert.ok(all.every(r=>r.status==='ready' && r.title==='Topic '+r.job_id.slice(5) && r.body_text));
    assert.ok(all.some(r=>r.scheduled_utc.startsWith('2027-')));
    assert.ok(all.some(r=>r.scheduled_utc.startsWith('2026-12-31')));
  };
  check();
  await sync(env); await sync(env); check();
  await repack(env); check();
  assert.equal((await repack(env)).moved,0);
  assert.ok(fetch.mock.calls.every(c=>c.arguments[0].startsWith('https://api.telegram.org/')));
});
test('parallel spreads of the same job and a competing job never double-book',async t=>{
  const env=setup(t);stock(env,2);await sync(env);
  await Promise.all([0,0,1].map(i=>action(env,'cal_spread','stock'+i)));
  for(const i of [0,1]) await action(env,'cal_spread','stock'+i);
  const rows=snapshot(env).filter(r=>r.job_id.startsWith('stock'));
  assert.equal(rows.length,8);
  assert.equal(new Set(rows.map(r=>r.platform+r.scheduled_utc)).size,8);
});
test('failed spread leaves no partial platform assignments',async t=>{
  const env=setup(t);stock(env,1);await sync(env);
  for(const op of ['INSERT','UPDATE']) env.sql.exec(`CREATE TRIGGER stop_${op} AFTER ${op} ON calendar_slots
    WHEN NEW.job_id='stock0' AND NEW.platform='instagram' BEGIN SELECT RAISE(ABORT,'interrupt'); END`);
  await action(env,'cal_spread','stock0').catch(()=>{});
  assert.equal(snapshot(env).filter(r=>r.job_id==='stock0').length,0);
  assert.equal(env.sql.prepare("SELECT status FROM jobs WHERE job_id='stock0'").get().status,'vaulted');
});
test('stale repack preview cannot move new arrivals',async t=>{
  const env=setup(t); await sync(env); textPosts(env);
  const preview=await screen(env,'cal_repack','preview');
  const confirm=preview.actions.find(x=>x.startsWith('cal_repack:apply!'));
  assert.ok(confirm);
  add(env,'arrival','ready');
  const before=snapshot(env);
  await action(env,'cal_repack',confirm.split(':')[1]);
  assert.deepEqual(snapshot(env),before);
  const fresh=await screen(env,'cal_repack','preview');
  await action(env,'cal_repack',fresh.actions.find(x=>x.startsWith('cal_repack:apply!')).split(':')[1]);
  assert.notEqual(slot(env,'one').scheduled_utc,'2020-01-01T10:00:00.000Z');
});
test('mixed cards, carousels and videos keep separate media days', async t=>{
  const env=setup(t);stock(env,12);
  for(let i=0;i<12;i++){
    env.sql.prepare("UPDATE jobs SET video_meta_json=json_set(video_meta_json,'$.tier',?) WHERE job_id=?")
      .run(['t1_1','t2_1','t3'][i%3],'stock'+i);
    await action(env,'cal_spread','stock'+i);
  }
  const check=()=>{
    const rows=snapshot(env).filter(r=>r.job_id.startsWith('stock') && r.status!=='skipped');
    assert.equal(rows.length,44);
    assert.equal(new Set(rows.map(r=>r.platform+r.scheduled_utc.slice(0,10))).size,44);
  };
  check();await repack(env);check();assert.equal((await repack(env)).moved,0);
});
test('brand mismatch and snapshot outage cannot schedule a job', async t=>{
  const env=setup(t);stock(env,2);await sync(env);
  env.sql.exec("UPDATE jobs SET brand_slug='other' WHERE job_id='stock0'");
  await action(env,'cal_spread','stock0');
  env.failRead=true;
  await action(env,'cal_spread','stock1');
  assert.equal(snapshot(env).filter(r=>r.job_id.startsWith('stock')).length,0);
});
async function runner(env,patch={},secret='test'){
  const app=(await import('../src/index.js')).default;
  env.WORKER_API_SECRET='test';
  const job=env.sql.prepare("SELECT * FROM jobs WHERE job_id='j'").get();
  return app.fetch(new Request('https://example.test/api/calendar/slots/claim-run',{
    method:'POST',headers:{'X-Worker-Secret':secret},
    body:JSON.stringify({brand,slot_id:'yt',job_id:'j',platform:'youtube',
      expected_script:job.script_json,expected_meta:job.video_meta_json,...patch})
  }),env,{});
}
test('exactly one Stage 2 run wins even before GitHub acknowledgment',async t=>{
  const env=setup(t);addJob(env);add(env,'yt','publishing');
  assert.equal((await runner(env,{},'no')).status,403);
  for(const patch of [{platform:'instagram'},{brand:'other'},{slot_id:'no'}])
    assert.equal((await (await runner(env,patch)).json()).ok,false);
  const wins=await Promise.all(Array.from({length:10},async()=> (await (await runner(env)).json()).ok));
  assert.equal(wins.filter(Boolean).length,1);
  assert.equal(slot(env,'yt').status,'dispatched');
  const res=await finalize(env,'failed');
  assert.equal(res.button_id,await slotButtonId(slot(env,'yt')));
  assert.equal((await (await runner(env)).json()).ok,false);
  const calls=mockPublisher(env);
  await action(env,'cal_pub_now',res.button_id);
  assert.equal(calls(),1);
  assert.equal((await (await runner(env)).json()).ok,true);
  await finalize(env,'published');
  assert.equal((await (await runner(env)).json()).ok,false);
});
test('runner holds a changed job and respects a saved platform id',async t=>{
  const env=setup(t);addJob(env);add(env,'yt','dispatched');
  for(const duplicate of [false,true]){
    env.sql.exec(`UPDATE calendar_slots SET publish_receipt_json='{"stage":"dispatched"}'`);
    if(duplicate) env.sql.exec(`UPDATE jobs SET video_meta_json='{"youtube_video_id":"abc"}'`);
    assert.equal((await (await runner(env,duplicate?{}:{expected_script:'changed'})).json()).ok,false);
    assert.equal(JSON.parse(slot(env,'yt').publish_receipt_json).mode,duplicate?'possible_duplicate':'retry_changed');
  }
});
test('lost late notice retries only Telegram and never republishes',async t=>{
  const {flagLateDeliveries,runCalendarReminders}=await import('../src/calendar.js');
  const env=setup(t);addJob(env);add(env,'yt','publishing');
  env.sql.exec("UPDATE calendar_slots SET updated_at=datetime('now','-1 hour'), scheduled_utc='2026-01-01T00:00:00.000Z'");
  let calls=0;
  fetch.mock.mockImplementation(async url=>{
    assert.ok(url.endsWith('/sendMessage'));
    if(++calls===1) throw Error('offline');
    return Response.json({ok:true,result:{message_id:1}});
  });
  assert.equal(await flagLateDeliveries(env,'en'),0);
  assert.equal(slot(env,'yt').reminder_sent,0);
  await runCalendarReminders(env);await runCalendarReminders(env);
  assert.equal(calls,2);
  assert.equal(slot(env,'yt').status,'dispatched');
  assert.equal(slot(env,'yt').reminder_sent,1);
});
test('missing job, missing media and existing IDs block both scheduling and publish now',async t=>{
  const {runCalendarReminders}=await import('../src/calendar.js');
  const env=setup(t);add(env,'yt','ready');const calls=mockPublisher(env);
  env.sql.exec("INSERT OR REPLACE INTO settings(key,value) VALUES ('youtube_privacy','public')");
  env.sql.prepare("UPDATE calendar_slots SET scheduled_utc=?").run(new Date().toISOString());
  for(const change of [()=>{},()=>{addJob(env);env.sql.exec(`UPDATE jobs SET video_meta_json='{"media_missing":true}'`)},
    ()=>env.sql.exec("UPDATE jobs SET video_meta_json='{}';UPDATE calendar_slots SET external_id='existing'")]){
    change();env.sql.exec("UPDATE calendar_slots SET reminder_sent=0");
    await runCalendarReminders(env);await action(env,'cal_pub_now','yt');
    assert.equal(calls(),0);assert.equal(slot(env,'yt').reminder_sent,1);
  }
});
test('check compares exact analytics links while excluding X and fresh uploads',async t=>{
  const env=setup(t);
  for(const p of ['youtube','instagram','x','threads']) add(env,p,'published',p);
  env.sql.exec(`UPDATE calendar_slots SET external_id='42',scheduled_utc=datetime('now','-2 days');
    UPDATE calendar_slots SET scheduled_utc=datetime('now') WHERE platform='threads';
    INSERT INTO analytics_videos(brand_slug,platform,video_id) VALUES ('default','instagram','ig_42'),('other','youtube','42')`);
  assert.match((await screen(env,'cal_check','0')).text,/1\/2 .*X/);
});
for(const manual of [true,false]) test('Telegram album keeps ordered slides and first message ID, manual='+manual,async t=>{
  const env=setup(t);addJob(env);add(env,'album','ready','telegram');
  env.sql.exec(`INSERT OR REPLACE INTO settings(key,value) VALUES('tg_channel_default','{"chat_id":"-100001"}'),('tg_publish_mode','auto');
    UPDATE jobs SET video_meta_json='{"tier":"t2","public_urls_4x5":["https://example.org/a","https://example.org/b"]}'`);
  env.sql.prepare("UPDATE calendar_slots SET format='carousel',body_text='Hello',scheduled_utc=?").run(new Date().toISOString());
  const sent=[];
  fetch.mock.mockImplementation(async(url,init)=>{
    const body=JSON.parse(init.body);
    if(body.chat_id==='-100001') sent.push([url,body.media?.map(x=>x.media)]);
    return Response.json({ok:true,result:url.endsWith('/sendMediaGroup')?[{message_id:42},{message_id:43}]:{message_id:1}});
  });
  if(manual) await action(env,'cal_pub_now','album');
  else await (await import('../src/calendar.js')).runCalendarReminders(env);
  assert.equal(sent.length,1);
  assert.ok(sent[0][0].endsWith('/sendMediaGroup'));
  assert.deepEqual(sent[0][1],['https://example.org/a','https://example.org/b']);
  assert.equal(slot(env,'album').external_id,'42');
});
test('TikTok transport receipts do not depress public ID coverage',async t=>{
  const env=setup(t);
  for(const id of ['inbox','public','unlinked']) add(env,id,'published','tiktok');
  env.sql.exec(`UPDATE calendar_slots SET external_id=CASE slot_id WHEN 'inbox' THEN 'inbox:123' WHEN 'public' THEN '123' ELSE '456' END,
    scheduled_utc=datetime('now','-3 days'),publish_receipt_json='{"mode":"inbox"}';
    INSERT INTO analytics_videos(brand_slug,platform,video_id) VALUES ('default','tiktok','123')`);
  const check=await screen(env,'cal_check','0');
  assert.match(check.text,/1\/2 .*X/);
  assert.match(check.text,/TikTok Inbox · 1/);
  assert.equal(slot(env,'inbox').external_id,'inbox:123');
});

import {handleScheduleCommand} from '../src/vault.js';
test('single scheduling never reports an empty or unavailable asset as scheduled',async t=>{
  const env=setup(t);stock(env,1);
  env.sql.exec("UPDATE jobs SET video_meta_json='{}' WHERE job_id='stock0'");
  await handleScheduleCommand(env,1,'/schedule stock0 2027-01-07 16:00');
  assert.equal(env.sql.prepare("SELECT status FROM jobs WHERE job_id='stock0'").get().status,'vaulted');
  assert.ok(!snapshot(env).some(s=>s.job_id==='stock0'));
  env.sql.exec(`UPDATE jobs SET video_meta_json='{"tier":"t4","drive_file_id":"masterId"}' WHERE job_id='stock0'`);
  await handleScheduleCommand(env,1,'/schedule stock0 2027-01-07 16:00');
  assert.equal(snapshot(env).find(s=>s.job_id==='stock0')?.drive_url,'https://drive.google.com/file/d/masterId/view');
});
test('spread validates requested orientation before committing any assignment',async t=>{
  const env=setup(t);stock(env,4);
  for(const [i,meta] of [{tier:'t1',drive_url_9x16:'v',drive_url:'v'},{tier:'t2_1',drive_url_4x5:'p',carousel_drive_url:'root'},{tier:'t2',drive_url_9x16:'v',drive_url:'parent'},{tier:'t5',drive_url:' '}].entries()){
    env.sql.prepare("UPDATE jobs SET video_meta_json=? WHERE job_id=?").run(JSON.stringify(meta),'stock'+i);
    await action(env,'cal_spread','stock'+i);
  }
  assert.ok(!snapshot(env).some(r=>r.job_id.startsWith('stock')));
  assert.equal(env.sql.prepare("SELECT count(*) n FROM jobs WHERE status='vaulted' AND job_id LIKE 'stock%'").get().n,4);
});
test('spread reuses only remaining platforms and routes T1–T5 variants',async t=>{
  const env=setup(t);stock(env,9);
  for(const [i,tier] of ['t1','t1_1','t1_2','t2','t2_1','t2_2','t3','t4','t5'].entries()){
    const m={tier,drive_url:'https://example.org/master',telegram_message_id:71,drive_url_4x5:'https://example.org/p',drive_url_9x16:'https://example.org/v'};
    if(i>=6) Object.assign(m,{tiktok_photo_inbox_confirmed:true,youtube_video_id:'old'});
    env.sql.prepare("UPDATE jobs SET video_meta_json=? WHERE job_id=?").run(JSON.stringify(m),'stock'+i);
    await action(env,'cal_spread','stock'+i);
    const rows=snapshot(env).filter(r=>r.job_id==='stock'+i && r.status!=='skipped');
    assert.deepEqual(rows.map(r=>r.platform).sort(),i<3?['instagram','tiktok','youtube']:i<6?['instagram','tiktok']:['instagram']);
    for(const r of rows) assert.equal(r.drive_url,'https://example.org/'+(i>=6?'master':i>=3&&r.platform==='instagram'?'p':'v'));
  }
});
test('single scheduling does not recreate an already published slot without a job receipt',async t=>{
  const env=setup(t);stock(env,1);
  env.sql.prepare("INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,status,scheduled_utc,job_id) VALUES ('prior','default','youtube','shorts','published',?,'stock0')").run(later);
  await handleScheduleCommand(env,1,'/schedule stock0 2027-01-07 16:00');
  assert.deepEqual(snapshot(env).filter(r=>r.job_id==='stock0').map(r=>r.status),['published']);
  assert.equal(env.sql.prepare("SELECT status FROM jobs WHERE job_id='stock0'").get().status,'published');
});

import {checkProduction} from '../src/calendar.js';
test('production checkpoints fence stale writers and duplicate recoveries', async t=>{
  const env=setup(t);
  Object.assign(env,{WORKER_API_SECRET:'test',TELEGRAM_CHAT_ID:'1',TELEGRAM_BOT_TOKEN:'test',GH_DISPATCH_TOKEN:'x'});
  env.sql.exec("INSERT INTO jobs(job_id,brand_slug,topic,status) VALUES('recover','default','Sample','queued')");
  const app=(await import('../src/index.js')).default;
  const row=()=>env.sql.prepare("SELECT * FROM jobs WHERE job_id='recover'").get();
  const post=async data=>(await app.fetch(new Request('https://worker.test/api/jobs/recover/production',{
    method:"POST",headers:{"X-Worker-Secret":"test","Content-Type":"application/json"},
    body:JSON.stringify({run:"a".repeat(32),brand:"default",...data})}),env,{})).status;
  const start=()=>({step:'start',tier:'t3',mode:'render',updated:row().updated_at,
    expected_meta:row().video_meta_json,expected_script:row().script_json});
  const claim=start();
  assert.equal(await post(claim),200);
  assert.equal(await post(claim),409);
  assert.equal(await post({step:'script',script:{title:'Test'}}),200);
  assert.equal(await post({step:'render',audio:{id:'wav'}}),200);
  assert.equal(await post({step:'preview',media:{drive_file_id:'movie',preview_thumb_b64:'strip'}}),200);
  assert.equal(await post({step:'failed'}),200);
  await checkProduction(env);
  await checkProduction(env);
  assert.equal(fetch.mock.calls.length,1);
  const ref=(await screen(env,'cal_work','0')).actions.find(k=>k.startsWith('cal_resume:')).split(':')[1];
  await Promise.all([action(env,'cal_resume',ref),action(env,'cal_resume',ref)]);
  assert.equal(fetch.mock.calls.filter(c=>String(c.arguments[0]).includes('github.com')).length,1);
  const cp=JSON.parse(row().video_meta_json)._stage1;
  assert.ok(cp.ticket);
  assert.equal(cp.audio.id,'wav');
  assert.equal(await post({step:'finish',mid:3}),409);
  const run='b'.repeat(32);
  assert.equal(await post({...start(),run,ticket:cp.ticket}),200);
  assert.equal(await post({step:'failed'}),409);
  assert.equal(await post({step:'finish',mid:4,run}),200);
  assert.equal(row().status,'pending_approval');
  assert.deepEqual(JSON.parse(row().video_meta_json),{drive_file_id:'movie'});
  assert.equal(await post(start()),409);
});

test('native captions keep relevant terms and strip cross-platform tags in legacy copy',async()=>{
  const {ensureSlotHashtags:format}=await import('../src/calendar.js');
  const old='Як захистити особисті межі?\n\n#психологія #особистімежі #САМОПОВАГА #самоповага #Shorts #FYP #Reels #YouTubeShorts';
  for(const [p,f] of [['instagram','reels'],['instagram','carousel'],['instagram','post'],['tiktok','photo'],['tiktok','video'],['tiktok','carousel']]){
    const result=format(p,f,old);
    assert.equal(result,'Як захистити особисті межі?\n\n#особистімежі #психологія #САМОПОВАГА');
    assert.equal(format(p,f,result),result);
  }
  for(const p of ['telegram','threads','x','youtube']) assert.equal(format(p,'text',old),'Як захистити особисті межі?');
  assert.equal(format('instagram','stories',old),'Як захистити особисті межі?');
  assert.equal(format('instagram','post','Try #shorts',{instagram_hashtags:['boundaries'],tiktok_hashtags:['wrong']}),'Try\n\n#boundaries');
  assert.equal(format('youtube','description','Link https://example.org/#shorts #Reels #Topic'),'Link https://example.org/#shorts #Topic');
  assert.equal(format('x','text','Step #1. Learn #skills today. #viral'),'Step #1. Learn skills today.');
});
test('only the winning delivery receives the actual calendar copy',async t=>{
  const env=setup(t);addJob(env);add(env,'yt','publishing');
  env.sql.exec("UPDATE calendar_slots SET body_text='Edited',extra_text='My description' WHERE slot_id='yt'");
  const data=await (await runner(env)).json();
  assert.equal(data.body,'Edited');assert.equal(data.extra,'My description');
  assert.deepEqual(await (await runner(env)).json(),{ok:false});
});
