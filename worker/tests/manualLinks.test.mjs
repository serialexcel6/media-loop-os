import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./calendar_integrity.mjs";
import { handleCalendarCallback, runCalendarReminders, slotButtonId } from "../src/calendar.js";
import { linkManual } from "../src/calendar/manualLinks.js";
import { upsertAnalytics } from "../src/analytics.js";
import { syncHealth } from "../src/syncHealth.js";

const caption = "Чому ми постійно шукаємо прихований підтекст у чужих словах та паузах? Спробуймо розібратись разом.";
const slot = env => env.sql.prepare("SELECT * FROM calendar_slots WHERE slot_id='a'").get();
const links = env => env.sql.prepare("SELECT count(*) AS n FROM analytics_slot_links").get().n;

function fixture(t, platform = "instagram", source = "ig_graph", id = "ig_987") {
  const env = setup(t);
  env.sql.prepare(`INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,status,scheduled_utc,body_text)
    VALUES ('a','default',?,'post','published',datetime('now','-2 days'),?)`).run(platform, caption + " #психологія");
  env.sql.prepare(`INSERT INTO analytics_videos(brand_slug,platform,video_id,title,published_at,source)
    VALUES ('default',?,?,?,datetime('now','-2 days','+5 minutes'),?)`).run(platform, id, caption.slice(0,90), source);
  return env;
}

test("manual confirmation links an existing Instagram import once", async t => {
  const env = fixture(t);
  env.sql.exec("UPDATE calendar_slots SET status='ready'");
  await handleCalendarCallback(env, {}, 1, { id: "test" }, "cal_done", await slotButtonId(slot(env)));
  assert.equal(slot(env).external_id, "987");
  assert.equal(links(env), 1);
  const saved = slot(env);
  await linkManual(env, "default", ["instagram"]);
  assert.deepEqual(slot(env), saved);
});

test("YouTube import after confirmation ignores format tags and preserves totals", async t => {
  const env = fixture(t, "youtube", "api", "a1234567890");
  env.sql.exec("DELETE FROM analytics_videos; UPDATE calendar_slots SET format='shorts'");
  await upsertAnalytics(env, { brand_slug: "default", videos: [{
    platform: "youtube", video_id: "a1234567890", title: caption + " #shorts",
    published_at: slot(env).scheduled_utc, source: "api", views: 55
  }] });
  assert.equal(links(env), 1);
  assert.equal(env.sql.prepare("SELECT sum(views) AS n FROM analytics_videos").get().n, 55);
});

test("TikTok requires owner confirmation and keeps the Inbox receipt", async t => {
  const env = fixture(t, "tiktok", "api", "1234567890123456789");
  env.sql.exec(`UPDATE calendar_slots SET external_id='draft:123',
    publish_receipt_json='{"mode":"photo_inbox","confirmed_status":"manual_required","external_id":"draft:123"}'`);
  await linkManual(env, "default", ["tiktok"]);
  assert.equal(links(env), 0);
  env.sql.exec("UPDATE calendar_slots SET publish_receipt_json=json_set(publish_receipt_json,'$.confirmed_by','owner')");
  await linkManual(env, "default", ["tiktok"]);
  assert.equal(links(env), 1);
  assert.equal(JSON.parse(slot(env).publish_receipt_json).external_id, "draft:123");
});

test("Telegram requires the configured channel", async t => {
  const env = fixture(t, "telegram", "tg_public", "tg_My_channel_45");
  await linkManual(env, "default", ["telegram"]);
  assert.equal(links(env), 0);
  env.sql.exec(`INSERT INTO settings(key,value) VALUES('tg_channel_default','{"username":"My_channel"}')`);
  await linkManual(env, "default", ["telegram"]);
  assert.equal(links(env), 1);
});

test("Threads freshness and coverage are visible without automatic linking", async t => {
  const env = fixture(t, "threads", "threads_api", "th_789");
  await linkManual(env, "default", ["threads"]);
  const rows = await syncHealth(env, "default", "uk");
  assert.match(rows[0].line, /Threads .*0\/1/);
  env.sql.exec("UPDATE calendar_slots SET external_id='789'");
  assert.match((await syncHealth(env, "default", "uk"))[0].line, /Threads .*1\/1/);
});

test("do not guess missing or conflicting evidence", async t => {
  const env = fixture(t);
  for (const edit of [
    "UPDATE calendar_slots SET publish_receipt_json='broken'",
    "UPDATE calendar_slots SET external_id='99'",
    "UPDATE calendar_slots SET status='dispatched'",
    "UPDATE analytics_videos SET title='інша тема'",
    "UPDATE analytics_videos SET source='manual'",
    "UPDATE analytics_videos SET published_at=datetime('now')",
    "UPDATE analytics_videos SET brand_slug='other'",
    "INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,status,scheduled_utc) SELECT 'b',brand_slug,platform,format,status,scheduled_utc FROM calendar_slots"
  ]) {
    env.sql.exec("SAVEPOINT demo");
    env.sql.exec(edit);
    const before = slot(env);
    await linkManual(env, "default", ["instagram"]);
    assert.deepEqual(slot(env), before, edit);
    env.sql.exec("ROLLBACK TO demo; RELEASE demo");
  }
});

test("a competing import arriving after selection cancels the write", async t => {
  const env = fixture(t);
  const batch = env.DB.batch;
  let called = false;
  env.DB.batch = statements => {
    called = true;
    env.sql.exec(`INSERT INTO analytics_videos(brand_slug,platform,video_id,title,published_at,source)
      SELECT brand_slug,platform,'ig_999',title,published_at,source FROM analytics_videos`);
    return batch(statements);
  };
  await linkManual(env, "default", ["instagram"]);
  assert.ok(called);
  assert.equal(slot(env).external_id, "");
});

import { reconcileRecent } from "../src/calendar/manualLinks.js";
import { slotMetrics } from "../src/calendar/coverage.js";

test("stored imports reconcile without rewriting yesterday as today or sending messages", async t => {
  const env = fixture(t);
  env.sql.exec(`UPDATE calendar_slots SET updated_at=scheduled_utc;
    UPDATE analytics_videos SET views=43,likes=7,comments=3;
    INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,status,scheduled_utc)
    SELECT 'story',brand_slug,platform,'stories',status,scheduled_utc FROM calendar_slots`);
  const original = slot(env);
  await reconcileRecent(env, "default");
  await reconcileRecent(env, "default");
  assert.equal(slot(env).updated_at, original.updated_at);
  assert.equal(links(env), 1);
  assert.equal(fetch.mock.callCount(), 0);
  assert.match(await slotMetrics(env, slot(env)), /43.*7.*3/);
  assert.equal(await slotMetrics(env, { ...slot(env), brand_slug: "other" }), "");
  assert.match((await syncHealth(env, "default", "uk"))[0].line, /1\/1$/);
});

test("do not overwrite damaged receipts on confirmation or snooze", async t => {
  const env = fixture(t);
  env.sql.exec("UPDATE calendar_slots SET status='ready',publish_receipt_json='broken'");
  const original = slot(env);
  for (const action of ["cal_done", "cal_snooze", "cal_pub_now"]) {
    await handleCalendarCallback(env, {}, 1, { id: "test" }, action, await slotButtonId(original));
    assert.deepEqual(slot(env), original);
  }
});

test("missing IDs stay visible, while Stories and community posts stay outside video coverage", async t => {
  const env = fixture(t, "youtube", "hybrid", "a1234567890");
  await reconcileRecent(env, "default");
  assert.equal(links(env), 0);
  env.sql.exec("UPDATE calendar_slots SET format='shorts'; UPDATE analytics_videos SET source='api'");
  assert.match((await syncHealth(env, "default", "en"))[0].line, /0\/1/);
});

test("a carousel edited between reading the job and claiming the upload cannot dispatch stale slides", async t => {
  const env = setup(t);
  Object.assign(env, {
    GH_DISPATCH_TOKEN: "mock", TT_PHOTO_INBOX: "enabled",
    TIKTOK_VERIFIED_PHOTO_ORIGIN: "https://media.example.org", TT_PHOTOS: {}
  });
  env.sql.exec(`
    INSERT INTO settings(key,value) VALUES ('tiktok_publish_mode','inbox');
    INSERT INTO jobs(job_id,brand_slug,topic,status,video_meta_json)
      VALUES ('j','default','Sample','scheduled','{"tier":"t2_1","carousel_file_ids_9x16":["one","two"]}');`);
  env.sql.prepare(`INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,job_id,target_tier)
    VALUES('a','default',?,'tiktok','carousel','ready','j','t2_1')`).run(new Date().toISOString());
  let changed = false;
  const prepare = env.DB.prepare;
  env.DB.prepare = query => {
    if (!changed && query.includes("SET status='dispatched', reminder_sent=1, publish_receipt_json=?")) {
      changed = true;
      env.sql.exec("UPDATE jobs SET video_meta_json='{}'");
    }
    return prepare(query);
  };
  await runCalendarReminders(env);
  assert.ok(changed);
  assert.equal(slot(env).status, "ready");
  assert.equal(slot(env).reminder_sent, 0);
  assert.ok(!fetch.mock.calls.some(call => String(call.arguments[0]).includes("dispatches")));
});
