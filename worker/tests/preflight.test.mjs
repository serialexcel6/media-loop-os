import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./calendar_integrity.mjs";
import { checkUpcoming, inspectSlot, threadsPayload, readModes } from "../src/calendar/preflight.js";
import { slotActions } from "../src/calendar/slotActions.js";
import { runCalendarReminders } from "../src/calendar/reminders.js";

function fixture(t) {
  const env = setup(t);
  Object.assign(env, { TELEGRAM_CHAT_ID: "1", TELEGRAM_BOT_TOKEN: "test" });
  const now = Date.now();
  const time = minutes => new Date(now + 60000 * minutes).toISOString();
  env.sql.exec(`INSERT INTO settings(key,value) VALUES('threads_publish_mode','auto');
    INSERT INTO jobs(job_id,brand_slug,status,topic,video_meta_json)
      VALUES('j','default','scheduled','Example','{"tier":"t2","slide_count":3,"public_urls_4x5":["https://a.test","https://b.test"]}');
    INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,scheduled_utc,status,job_id,body_text)
      VALUES ('a','default','threads','carousel','${time(30)}','ready','j','Caption')`);
  const run = async () => checkUpcoming(env, "default", "uk", now, await readModes(env));
  const read = () => env.sql.prepare("SELECT * FROM calendar_slots WHERE slot_id='a'").get();
  return { env, run, read, time };
}

test("concurrent early checks group issues once and preserve the actual slot and reminder", async t => {
  const { env, run, read, time } = fixture(t);
  const before = read();
  env.sql.exec(`INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,scheduled_utc,status)
    VALUES ('b','default','instagram','carousel','${time(60)}','ready'),
    ('other','other','instagram','carousel','${time(45)}','ready'),
    ('later','default','instagram','carousel','${time(61)}','ready'),
    ('now','default','instagram','carousel','${time(15)}','ready'),
    ('x','default','x','text','${time(25)}','ready'),
    ('empty','default','youtube','shorts','${time(26)}','empty')`);
  await Promise.all([run(), run()]);
  await run();
  assert.deepEqual(read(), before);
  const buttons = fetch.mock.calls.flatMap(call =>
    JSON.parse(call.arguments[1].body).reply_markup.inline_keyboard.flat().map(button => button.callback_data));
  assert.deepEqual(buttons.sort(), ["cal_open:a","cal_open:b",...fetch.mock.calls.map(() => "cal_check:0")].sort());
  env.sql.exec(`UPDATE jobs SET video_meta_json='{"tier":"t2","public_urls_4x5":["https://a.test","https://b.test"]}';
    UPDATE calendar_slots SET status='skipped' WHERE slot_id='b'`);
  // Repaired slides now reach the independent account check.
  env.THREADS_ACCESS_TOKEN = "mock";
  fetch.mock.mockImplementation(async url => String(url).startsWith("https://graph.threads.net/")
    ? Response.json({ id:"owner" }) : Response.json({ ok:true }));
  const count = fetch.mock.calls.length;
  await run();
  const extra = fetch.mock.calls.slice(count);
  assert.equal(extra.length, 1);
  assert.match(extra[0].arguments[0], /^https:\/\/graph\.threads\.net\//);
});

test("only definite Telegram rejection releases the notice", async t => {
  const { run } = fixture(t);
  fetch.mock.mockImplementationOnce(async () => Response.json({ ok: false }, { status: 400 }));
  fetch.mock.mockImplementation(async () => Response.json({ ok: false }, { status: 503 }));
  await run();
  await run();
  await run();
  assert.equal(fetch.mock.calls.length, 2);
});

test("Threads preserves text and rejects invalid media without silently dropping slides", () => {
  const meta = { public_urls_4x5: ["https://a.test","https://b.test"], public_url_4x5: "https://c.test" };
  const payload = format => threadsPayload({ format, body_text: "Test" }, meta);
  assert.deepEqual(payload("text"), { text: "Test" });
  assert.equal(payload("image").imageUrl, meta.public_url_4x5);
  assert.deepEqual(payload("carousel").imageUrls, meta.public_urls_4x5);
  meta.public_urls_4x5[1] = "https://a.test#again";
  meta.public_url_4x5 = "https://";
  assert.equal(payload("image"), null);
  assert.equal(payload("carousel"), null);
});

test("manual and scheduled Threads actions refuse partial carousels", async t => {
  const { env, read, time } = fixture(t);
  env.sql.prepare("UPDATE calendar_slots SET scheduled_utc=?").run(time(0));
  await slotActions({ env, chatId:"1", cb:{ id:"1" }, action:"cal_pub_now", lang:"en",
    token:"test", brandSlug:"default", checkedSlot: read() });
  assert.equal(read().status, "ready");
  await runCalendarReminders(env);
  assert.equal(read().status, "ready");
  assert.equal(read().reminder_sent, 1);
  assert.ok(fetch.mock.calls.every(call => String(call.arguments[0]).startsWith("https://api.telegram.org/")));
  assert.ok(fetch.mock.calls.some(call => call.arguments[1].body.includes("Check slide set")));
});

test("preflight distinguishes invalid data, missing runner, legacy assets and confirmed drafts", async () => {
  const check = (platform, format, metadata) => inspectSlot({}, {
    platform, format, metadata, status:"ready", scheduled_utc:"2031-01-01", job_id:"j", job_state:"scheduled",
  }, 0, { ytAuto:true, ttAuto:true });
  assert.equal(await check("youtube","shorts","null"), "cal_invalid_job");
  assert.equal(await check("youtube","shorts","{}"), "cal_no_runner");
  assert.equal(await check("tiktok","photo",'{"tier":"t1","tiktok_file_id":"legacy"}'), "cal_legacy");
  assert.equal(await check("tiktok","photo",'{"tiktok_photo_inbox_confirmed":true}'), "");
  assert.equal(await check("instagram","reels",'{"tier":"t1","drive_url_4x5":"https://a.test"}'), "cal_missing");
});

test("a corrected job between scan and claim suppresses the obsolete warning", async t => {
  const { env, run } = fixture(t);
  const prepare = env.DB.prepare;
  env.DB.prepare = query => {
    if (query.includes("INSERT INTO settings(key,value)")) {
      env.sql.exec(`UPDATE jobs SET video_meta_json='{"public_urls_4x5":["https://a.test","https://b.test"]}'`);
    }
    return prepare(query);
  };
  await run();
  assert.equal(fetch.mock.calls.length, 0);
  assert.equal(env.sql.prepare("SELECT count(*) AS n FROM settings WHERE key GLOB 'preflight:*'").get().n, 0);
});
