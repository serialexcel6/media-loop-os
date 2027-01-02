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

test("one atomic recheck after a Drive error, late old callbacks cannot replace recovery", async t => {
  const { env, run, api, now, row } = fixture(t);
  const ticketAt = index => JSON.parse(fetch.mock.calls[index].arguments[1].body).inputs.job_id;
  await run();
  const ticket = ticketAt(0);
  const { tasks } = await (await api({ ticket })).json();
  const report = (id, code) => api({ ticket:id, results:{ [tasks[0].key]:code } });
  await report(ticket, "missing");
  const later = minutes => run(now + minutes * 60000);
  assert.equal((await later(9)).get("slot"), "cal_probe_drive");
  assert.equal(fetch.mock.calls.length, 1);
  await Promise.all([later(10), later(10)]);
  assert.equal(fetch.mock.calls.length, 2);
  assert.equal((await report(ticket, "missing")).status, 404);
  assert.equal((await report(ticketAt(1), "ok")).status, 200);
  assert.equal((await later(20)).size, 0);
  assert.equal(fetch.mock.calls.length, 2);
  assert.equal(env.sql.prepare("SELECT count(*) n FROM calendar_slots").get().n, 0);
  assert.equal(row.job_id,"j");
});

test("a failed second probe never loops, and the latest issue is visible on the calendar", async t => {
  const { run, api, now, env, row } = fixture(t);
  const { readiness } = await import("../src/calendar/delivery.js");
  env.sql.prepare("INSERT INTO jobs(job_id,brand_slug,status,topic,video_meta_json) VALUES('j','default','scheduled','Topic',?)").run(row.metadata);
  env.sql.prepare(`INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,status,scheduled_utc,job_id)
    VALUES ('slot','default','youtube','shorts','ready',?,'j')`).run(row.scheduled_utc);
  for (const delay of [0,10]) {
    await run(now + delay * 60000);
    const ticket = JSON.parse(fetch.mock.calls.at(-1).arguments[1].body).inputs.job_id;
    const { tasks } = await (await api({ ticket })).json();
    await api({ ticket, results:{ [tasks[0].key]:"missing" } });
  }
  await run(now + 21 * 60000);
  const check = await readiness(env,"default","en");
  assert.match(check.alerts[0].reason,/Drive file unreadable/);
  assert.equal(fetch.mock.calls.length, 2);
});

test("T1 to T5 use the intended Drive variant for each platform", () => {
  for (const tier of ["t1","t1_1","t1_2"]) {
    const media = { tier, file_id_9x16:"portrait", file_id_4x5:"feed" };
    assert.deepEqual(driveIds({ platform:"instagram", format:"reels" },media), ["portrait"]);
    assert.deepEqual(driveIds({ platform:"telegram", format:"photo" },media), ["feed"]);
  }
  for (const tier of ["t2","t2_1","t2_2"]) {
    const media = { tier, carousel_file_ids_9x16:["a","b"], carousel_file_ids:["c","d"] };
    assert.deepEqual(driveIds({ platform:"tiktok", format:"carousel" },media), ["a","b"]);
    assert.deepEqual(driveIds({ platform:"instagram", format:"carousel" },media), ["c","d"]);
  }
  for (const tier of ["t3","t4","t5"]) {
    const media = { tier, drive_file_id:"master", tiktok_file_id:"clean" };
    assert.deepEqual(driveIds({ platform:"youtube", format:"shorts" },media), ["master"]);
  }
});

test("a transport or missing ID never marks a public TikTok post, owner stays in control", async t => {
  const { env, row } = fixture(t);
  env.sql.prepare(`INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,status,scheduled_utc,job_id)
    VALUES ('slot','default','tiktok','video','dispatched',?,'j')`).run(row.scheduled_utc);
  const post = payload => app.fetch(new Request("https://worker.test/api/calendar/slots/finalize-by-job", {
    method:"POST", headers:{ "X-Worker-Secret":"test" },
    body:JSON.stringify({ slot_id:"slot", platform:"tiktok", job_id:"j", status:"published", ...payload }),
  }), env, {});
  for (const payload of [{}, { external_id:"inbox_123" }, { external_id:"123", receipt:{ mode:"inbox" } },
      { external_id:"123", receipt:{ external_id:"456" } }, { external_id:{} }]) {
    assert.equal((await post(payload)).status, 400);
  }
  const read = () => env.sql.prepare("SELECT * FROM calendar_slots WHERE slot_id='slot'").get();
  assert.equal(read().status, "dispatched");
  assert.equal((await post({ external_id:"123456789" })).status, 200);
  assert.equal(read().status, "published");
  assert.equal((await post({ external_id:"98765" })).status, 404);
  assert.equal(read().external_id, "123456789");
});

test("a second page issue opens its slot with a working return path, external URL invalidates old actions", async t => {
  const { env, row } = fixture(t);
  const { handleCalendarCallback } = await import("../src/calendar.js");
  const insert = env.sql.prepare(`INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,status,scheduled_utc,job_id)
    VALUES (?,'default','youtube','shorts','ready',?,'gone')`);
  for (let i = 0; i < 8; i++) insert.run("item"+i, row.scheduled_utc);
  const tap = async data => {
    const [action, arg] = data.split(":");
    await handleCalendarCallback(env, {}, 1, { id:"tap" }, action, arg);
    const message = JSON.parse(fetch.mock.calls.at(-1).arguments[1].body);
    return message.reply_markup.inline_keyboard.flat().map(button => button.callback_data);
  };
  assert.ok((await tap("cal_check:0")).includes("cal_check:1"));
  const next = await tap("cal_check:1");
  assert.equal(next.filter(data => data.startsWith("cal_open:")).length, 2);
  const target = next.find(data => data.startsWith("cal_open:"));
  const card = await tap(target);
  assert.ok(card.includes("cal_check:1"));
  assert.deepEqual(await tap("cal_check:1"), next);
  env.sql.exec("UPDATE calendar_slots SET external_url='https://example.org/post'");
  await tap(card.find(data => data.startsWith("cal_done:")));
  assert.equal(env.sql.prepare("SELECT count(*) n FROM calendar_slots WHERE status='published'").get().n, 0);
});

test("one outage stays quiet and repeated uncertainty is advisory", async t => {
  const { env, now } = fixture(t);
  env.THREADS_ACCESS_TOKEN = "private";
  fetch.mock.mockImplementation(async () => Response.json({}, { status: 503 }));
  const run = minutes => remoteChecks(env, "default", [{ platform: "threads", format: "text", slot_id: "a" }],
    { thAuto: true }, now + minutes * 60000);
  assert.equal((await run(0)).size, 0);
  assert.equal((await run(2)).size, 0);
  assert.equal((await run(5)).size, 0);
  const state = JSON.parse(env.sql.prepare("SELECT value FROM settings WHERE key GLOB 'probeAccount:*'").get().value);
  assert.equal(state.code, "http_503");
  assert.equal(state.reason, "cal_probe_inconclusive");
  assert.equal(fetch.mock.calls.length, 2);
  fetch.mock.mockImplementation(async () => Response.json({ id: "ok" }));
  assert.equal((await run(12)).size, 0);
});

for (const [platform, format, tier] of [["instagram", "reels", "t3"], ["tiktok", "video", "t4"]]) {
  test(platform + " starts once on schedule without a click despite an inconclusive check", async t => {
    const { runCalendarReminders } = await import("../src/calendar.js");
    const { env, now } = fixture(t);
    t.mock.timers.enable({ apis: ["Date"], now });
    env.sql.exec("INSERT INTO settings(key,value) VALUES ('ig_publish_mode','auto'),('tiktok_publish_mode','inbox')");
    env.sql.prepare("INSERT INTO jobs(job_id,brand_slug,topic,status,video_meta_json) VALUES ('j','default','Sample','scheduled',?)")
      .run(JSON.stringify({ tier, drive_file_id: "file" }));
    env.sql.prepare("INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,title,target_tier) VALUES ('a','default',?,?,?,'ready','j','Sample',?)")
      .run(new Date(now + 3600000).toISOString(), platform, format, tier);
    env.sql.prepare("INSERT INTO settings(key,value) VALUES (?,?)").run("probeAccount:" + JSON.stringify(["default", platform]),
      JSON.stringify({ reason: "cal_probe_inconclusive", until: now + 3700000 }));
    const dispatches = () => fetch.mock.calls.filter(call => JSON.parse(call.arguments[1].body || "{}").inputs?.only === platform);
    await runCalendarReminders(env);
    t.mock.timers.tick(55 * 60000);
    await runCalendarReminders(env);
    assert.equal(dispatches().length, 0);
    t.mock.timers.tick(5 * 60000);
    await runCalendarReminders(env);
    await runCalendarReminders(env);
    assert.equal(dispatches().length, 1);
    assert.equal(env.sql.prepare("SELECT status FROM calendar_slots WHERE slot_id='a'").get().status, "dispatched");
  });
}

test("early TikTok Inbox launch retires the card and cannot replay at the scheduled time", async t => {
  const { handleCalendarCallback, slotButtonId, runCalendarReminders } = await import("../src/calendar.js");
  const { env, now } = fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now });
  env.sql.exec(`INSERT INTO settings(key,value) VALUES ('tiktok_publish_mode','inbox');
    INSERT INTO jobs(job_id,brand_slug,topic,status,video_meta_json) VALUES ('j','default','Sample','scheduled','{"tier":"t4","drive_file_id":"file"}')`);
  env.sql.prepare("INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,title,target_tier) VALUES ('a','default',?,'tiktok','video','ready','j','Sample','t4')")
    .run(new Date(now + 53 * 60000).toISOString());
  const revision = await slotButtonId(env.sql.prepare("SELECT * FROM calendar_slots WHERE slot_id='a'").get());
  const tap = () => handleCalendarCallback(env, {}, 1, { id: "test", message: { message_id: 8 } }, "cal_pub_now", revision);
  await tap();
  const edit = fetch.mock.calls.find(call => String(call.arguments[0]).includes("editMessageReplyMarkup"));
  assert.equal(JSON.parse(edit.arguments[1].body).reply_markup.inline_keyboard[0][0].callback_data, "cal_open:a");
  await tap();
  t.mock.timers.tick(53 * 60000);
  await runCalendarReminders(env);
  assert.equal(fetch.mock.calls.filter(call => JSON.parse(call.arguments[1].body || "{}").inputs?.only === "tiktok").length, 1);
});

test("an inconclusive IG profile does not mask Drive or trigger an early owner alert", async t => {
  const { savedIssue } = await import("../src/calendar/remoteChecks.js");
  const { env, now, row } = fixture(t);
  const slot = { ...row, brand_slug: "default", platform: "instagram", format: "reels", status: "ready" };
  env.sql.prepare("INSERT INTO settings(key,value) VALUES (?,?)")
    .run('probeAccount:["default","instagram"]', JSON.stringify({ reason: "cal_probe_inconclusive", until: now + 360000 }));
  env.sql.prepare("INSERT INTO jobs(job_id,brand_slug,topic,status,video_meta_json) VALUES ('j','default','Sample','scheduled',?)")
    .run(slot.metadata);
  env.sql.prepare("INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,title,target_tier,drive_url) VALUES ('slot','default',?,'instagram','reels','ready','j','Sample','t3','https://drive.google.com/file/d/media/view')")
    .run(slot.scheduled_utc);
  const modes = { igAuto: true };
  await checkUpcoming(env, "default", "uk", now, modes);
  assert.equal(fetch.mock.calls.some(call => String(call.arguments[0]).includes("sendMessage")), false);
  assert.equal(await savedIssue(env, slot, modes, now), "");
  const updated = env.sql.prepare("UPDATE settings SET value=? WHERE key GLOB 'mediaCheck:*'")
    .run(JSON.stringify({ start: now, result: "missing" }));
  assert.equal(updated.changes, 1);
  assert.equal(await savedIssue(env, slot, modes, now), "cal_probe_drive");
  await checkUpcoming(env, "default", "uk", now, modes);
  assert.ok(fetch.mock.calls.some(call => String(call.arguments[0]).includes("sendMessage")));
});

test("profile exceptions never store tokens or send a false reconnect alert", async t => {
  const { env, now } = fixture(t);
  env.THREADS_ACCESS_TOKEN = "private";
  fetch.mock.mockImplementation(async () => { throw new TypeError("private"); });
  const run = minutes => remoteChecks(env, "default", [{ platform: "threads", format: "text", slot_id: "a" }],
    { thAuto: true }, now + minutes * 60000);
  assert.equal((await run(0)).size, 0);
  assert.equal((await run(5)).size, 0);
  const logged = env.sql.prepare("SELECT value FROM settings WHERE key GLOB 'probeAccount:*'").get().value;
  assert.doesNotMatch(logged, /private/);
  assert.equal(JSON.parse(logged).code, "TypeError");
  fetch.mock.mockImplementation(async () => Response.json({}));
  assert.equal((await run(12)).size, 0);
  fetch.mock.mockImplementation(async () => Response.json({}, { status: 401 }));
  assert.equal((await run(17)).get("a"), "cal_probe_auth");
});
