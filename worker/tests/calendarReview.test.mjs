import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./calendar_integrity.mjs";
import { handleCalendarCallback } from "../src/calendar.js";

async function screen(env, callback) {
  const [action, arg] = callback.split(":");
  const start = fetch.mock.callCount();
  await handleCalendarCallback(env, {}, 1, { id: "demo", message: { message_id: 55 } }, action, arg);
  const calls = fetch.mock.calls.slice(start);
  const result = calls.map(call => JSON.parse(call.arguments[1].body)).find(body => body.reply_markup);
  assert.ok(result.text.length < 4096);
  const buttons = result.reply_markup.inline_keyboard.flat().map(button => button.callback_data);
  for (const data of buttons) assert.ok(Buffer.byteLength(data) <= 64);
  return { text: result.text, buttons };
}

test("today counts all pages and shows the next Kyiv slot without changing old controls", async t => {
  const env = setup(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-02T12:00:00Z") });
  env.sql.exec("INSERT OR REPLACE INTO settings(key,value) VALUES ('ui_lang','uk')");
  for (let i = 0; i < 9; i++) {
    env.sql.prepare(`INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status)
      VALUES(?,'default',?,'instagram','reels',?)`).run("row" + i, new Date(Date.now() + (i - 7) * 3600000).toISOString(), i < 8 ? "published" : "ready");
  }
  env.sql.exec("PRAGMA query_only=ON");
  const view = await screen(env, "cal_view:today");
  assert.match(view.text, /Вийшло 8\/9.*Далі о 15:00/);
  for (const action of ["cal_view:today~1", "cal_view:grid", "cal_add:start", "cal_plan:0", "cal_check:0"]) {
    assert.ok(view.buttons.includes(action));
  }
  assert.match((await screen(env, "cal_open:row8")).text, /15:00/);
});

test("read-only review paginates, isolates brands, excludes X, stories and exact links, returns to page", async t => {
  const env = setup(t);
  for (let i = 0; i < 10; i++) {
    env.sql.prepare(`INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,title,external_id)
      VALUES(?,?,datetime('now','-2 days'),?,?,'published',?,?)`).run("row" + i, i === 6 ? "other" : "default",
      i === 7 ? "x" : "instagram", i === 8 ? "stories" : "reels", "Title" + i, i === 9 ? "77" : "");
  }
  env.sql.exec(`INSERT INTO analytics_videos(brand_slug,platform,video_id) VALUES ('default','instagram','ig_77');
    PRAGMA query_only=ON`);
  const first = await screen(env, "cal_links:0");
  assert.match(first.text, /Unlinked calendar posts · 6/);
  assert.match(first.text, /No import/);
  assert.ok(first.buttons.includes("cal_links:1"));
  const second = await screen(env, "cal_links:1");
  assert.match(second.text, /Title5/);
  assert.doesNotMatch(second.text, /Title[6789]/);
  const card = await screen(env, second.buttons.find(item => item.startsWith("cal_open:")));
  assert.ok(card.buttons.includes("cal_links:1"));
});

test("review explains fresh slots, Inbox receipts and ambiguous imports without guessing", async t => {
  const env = setup(t);
  env.sql.exec(`INSERT OR REPLACE INTO settings(key,value) VALUES ('ui_lang','ru');
    INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,external_id,publish_receipt_json)
    VALUES ('a','default',datetime('now','-2 hours'),'threads','text','published','','{}'),
           ('b','default',datetime('now','-3 days'),'tiktok','video','published','draft:1','{"mode":"inbox"}'),
           ('c','default',datetime('now','-5 days'),'youtube','shorts','published','','{}');
    INSERT INTO analytics_videos(brand_slug,platform,video_id,published_at)
    VALUES ('default','youtube','one',datetime('now','-5 days')),('default','youtube','two',datetime('now','-5 days'));
    PRAGMA query_only=ON`);
  const report = await screen(env, "cal_links:0");
  for (const text of ["Первые 24", "ID черновика", "Несколько возможных"]) assert.ok(report.text.includes(text));
});

test("linked imports cannot be proposed for a second slot", async t => {
  const env = setup(t);
  env.sql.exec(`INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,external_id)
    VALUES ('linked','default',datetime('now','-2 days'),'threads','text','published','41'),
           ('manual','default',datetime('now','-2 days'),'threads','text','published','');
    INSERT INTO analytics_videos(brand_slug,platform,video_id,published_at)
    VALUES ('default','threads','th_41',datetime('now','-2 days'));
    PRAGMA query_only=ON`);
  const review = await screen(env, "cal_links:0");
  assert.match(review.text, /Unlinked calendar posts · 1/);
  assert.match(review.text, /No import available/);
});

test("missing mode stays visible, draft transport is not an API publication, X stays manual", async t => {
  const { syncHealth } = await import("../src/syncHealth.js");
  const { buildMorningPage } = await import("../src/reports.js");
  const env = setup(t);
  env.sql.exec(`INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,external_id,publish_receipt_json)
    VALUES ('a','default',datetime('now','-2 days'),'tiktok','video','published','legacy','{}'),
           ('b','default',datetime('now','-2 days'),'tiktok','video','published','draft:1','{"mode":"inbox"}'),
           ('x','default',datetime('now','-2 days'),'x','text','published','','{"confirmed_by":"owner"}');
    UPDATE calendar_slots SET updated_at=datetime('now','-2 days') WHERE slot_id='a';`);
  const health = await syncHealth(env, "default", "en");
  assert.match(health.find(row => row.platform === "tiktok").line, /0\/1/);
  assert.equal(health.some(row => row.platform === "x"), false);
  assert.match(await buildMorningPage(env), /API 0 · manual 1 · unspecified 1/);
});

test("platform copy prioritizes topic tags and preserves URL fragments", async () => {
  const { caption } = await import("../src/captions.js");
  const body = "Особисті межі https://example.org/#shorts\n#блог #особистімежі #shorts_youtube #reelsUA";
  const script = { instagram_hashtags: ["#особистімежі", "#БЛОГ"] };
  assert.equal(caption("instagram", "reels", body, script), "Особисті межі https://example.org/#shorts\n\n#особистімежі #блог");
  assert.equal(caption("instagram", "story", body, script), "Особисті межі https://example.org/#shorts");
});
