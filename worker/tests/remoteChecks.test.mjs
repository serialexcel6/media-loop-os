import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./calendar_integrity.mjs";
import app from "../src/index.js";
import { connection, driveIds, remoteChecks } from "../src/calendar/remoteChecks.js";
import { checkUpcoming } from "../src/calendar/preflight.js";

function fixture(t) {
  const env = setup(t);
  Object.assign(env, { WORKER_API_SECRET: "test", GH_DISPATCH_TOKEN: "mock",
    GITHUB_OWNER: "owner", GITHUB_REPO: "repo", TELEGRAM_CHAT_ID: "1", TELEGRAM_BOT_TOKEN: "bot" });
  const now = Date.now();
  const row = { platform:"youtube", format:"shorts", slot_id:"slot", job_id:"j",
    metadata:'{"tier":"t3","drive_file_id":"media"}', scheduled_utc:new Date(now + 36 * 60000).toISOString() };
  const run = (time = now) => remoteChecks(env, "default", [row], { ytAuto:true }, time);
  const api = (body, auth = "test") => app.fetch(new Request("https://worker.test/api/calendar/probe", {
    method:"POST", headers:{ "X-Worker-Secret":auth }, body:JSON.stringify(body),
  }), env, {});
  return { env, row, run, api, now };
}

test("only one read-only workflow per revision, authenticated ticket and immutable result", async t => {
  const { run, api, row } = fixture(t);
  await Promise.all([run(),run()]);
  assert.equal(fetch.mock.calls.length, 1);
  const { inputs } = JSON.parse(fetch.mock.calls[0].arguments[1].body);
  assert.equal(inputs.only, "preflight");
  assert.equal(inputs.slot_id, undefined);
  const ticket = inputs.job_id;
  assert.equal((await api({ ticket }, "denied")).status, 403);
  const { tasks } = await (await api({ ticket })).json();
  assert.deepEqual(tasks[0].ids, ["media"]);
  assert.equal(tasks[0].youtube, true);
  const result = code => api({ ticket, results:{ [tasks[0].key]:code } });
  assert.equal((await result("invalid")).status, 400);
  assert.equal((await result("missing")).status, 200);
  await result("ok");
  assert.equal((await run()).get("slot"), "cal_probe_drive");
  row.metadata = '{"drive_file_id":"replacement"}';
  assert.equal((await run()).size, 0);
  assert.equal(fetch.mock.calls.length, 2);
});

test("late runner becomes inconclusive once and never claims a publication", async t => {
  const { env, now, row } = fixture(t);
  env.sql.prepare("INSERT INTO jobs(job_id,brand_slug,status,topic,video_meta_json) VALUES('j','default','scheduled','Topic',?)").run(row.metadata);
  env.sql.prepare(`INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,status,scheduled_utc,job_id)
    VALUES ('slot','default','youtube','shorts','ready',?,'j')`).run(row.scheduled_utc);
  for (const delay of [0, 11, 12]) await checkUpcoming(env,"default","en",now + delay * 60000,{ ytAuto:true });
  assert.equal(fetch.mock.calls.length, 2);
  assert.match(fetch.mock.calls[1].arguments[1].body, /inconclusive/);
  assert.equal(env.sql.prepare("SELECT count(*) n FROM calendar_slots WHERE status='ready' AND reminder_sent=0").get().n, 1);
});

test("manual X, received draft and static Reels need no account check", async t => {
  const { row, env, now } = fixture(t);
  const slots = [{ platform:"x", format:"text" },
    { platform:"tiktok", format:"photo", metadata:'{"tiktok_photo_inbox_confirmed":true}' },
    { platform:"instagram", format:"reels", metadata:'{"tier":"t1_2"}' }];
  await remoteChecks(env,"default",slots,{ ttAuto:true,igAuto:true },now);
  assert.equal(fetch.mock.calls.length, 0);
  const meta = { tier:"t2", carousel_file_ids:["a","b"], carousel_file_ids_9x16:["c","d"] };
  assert.deepEqual(driveIds({ ...row, platform:"instagram", format:"carousel" },meta),["a","b"]);
  assert.deepEqual(driveIds({ ...row, platform:"tiktok", format:"carousel" },meta),["c","d"]);
});

test("profile reads separate authentication failures from outages without caching tokens", async t => {
  const { env, now } = fixture(t);
  env.THREADS_ACCESS_TOKEN = "private";
  const row = { platform:"threads", format:"text", slot_id:"a" };
  fetch.mock.mockImplementationOnce(async () => Response.json({}, { status:503 }));
  assert.equal(await connection(env,"default","threads",now), "cal_probe_unknown");
  fetch.mock.mockImplementation(async () => Response.json({}, { status:401 }));
  for (let i = 0; i < 2; i++) {
    const result = await remoteChecks(env,"default",[row],{ thAuto:true },now);
    assert.equal(result.get("a"),"cal_probe_auth");
  }
  assert.equal(fetch.mock.calls.length, 2);
  assert.equal(env.sql.prepare("SELECT count(*) n FROM settings WHERE value LIKE '%private%'").get().n, 0);
});

test("auto-text account is checked before generation with no content creation", async t => {
  const { env, now, row } = fixture(t);
  env.sql.prepare(`INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,status,scheduled_utc)
    VALUES ('morning','default','threads','text','empty',?)`).run(row.scheduled_utc);
  await checkUpcoming(env,"default","en",now,{ thAuto:true });
  assert.equal(fetch.mock.calls.length, 1);
  assert.match(fetch.mock.calls[0].arguments[1].body, /cal_open:morning/);
  assert.equal(env.sql.prepare("SELECT status FROM calendar_slots WHERE slot_id='morning'").get().status, "empty");
});
