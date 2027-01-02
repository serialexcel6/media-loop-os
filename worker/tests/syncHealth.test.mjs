import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./calendar_integrity.mjs";
import { syncTelegramAnalytics, upsertAnalytics } from "../src/analytics.js";
import { syncInstagramAnalytics } from "../src/instagram.js";
import { dispatchStatus, trackSync, syncHealth, syncLines, syncAlerts, markDaily } from "../src/syncHealth.js";

function fixture(t) {
  const env = setup(t);
  env.INSTAGRAM_ACCESS_TOKEN = "test";
  env.sql.exec(`INSERT INTO settings(key,value) VALUES
    ('tg_channel_default','{"chat_id":"@Demo","username":"Demo"}'),
    ('ig_meta_default','{"api_mode":"unified","user_id":"77"}')`);
  return env;
}

test("real IG and TG collectors link only exact posts and survive repeated imports", async t => {
  const env = fixture(t);
  env.sql.exec(`INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,status,scheduled_utc,external_id)
    VALUES ('a','default','instagram','reels','published',datetime('now','-2 days'),'5'),
           ('b','default','telegram','text','published',datetime('now','-3 days'),'6'),
           ('c','default','instagram','reels','published',datetime('now','-2 hours'),'8')`);
  fetch.mock.mockImplementation(async url => {
    if (url.includes("getChatMemberCount")) return Response.json({ ok: true, result: 4 });
    if (url.includes("getChat")) return Response.json({ ok: true, result: { username: "Demo" } });
    if (url.includes("t.me/s/")) return new Response('<div data-post="demo/6"></div><div data-post="Other/2"></div>');
    if (url.includes("/insights")) return Response.json({ data: [{ name: "views", values: [{ value: 2 }] }] });
    if (url.includes("/media?")) return Response.json({ data: [{ id: "5" }] });
    return Response.json({ id: "77", media_count: 1 });
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    for (const [platform, collect] of [["instagram", syncInstagramAnalytics], ["telegram", syncTelegramAnalytics]]) {
      const result = await trackSync(env, "default", platform, collect);
      assert.equal(result.state, "ok");
    }
  }
  const rows = await syncHealth(env, "default", "uk");
  assert.equal(rows.length, 2);
  for (const row of rows) assert.match(row.line, /1\/1$/);
  assert.equal(env.sql.prepare("SELECT count(*) AS n FROM analytics_videos").get().n, 2);
  assert.deepEqual(await syncHealth(env, "other", "uk"), []);
});

test("profile success alone does not prove Telegram post collection", async t => {
  const env = fixture(t);
  fetch.mock.mockImplementation(async url => url.includes("t.me/s/") ?
    new Response("", { status: 503 }) : Response.json({ ok: true, result: 3 }));
  const result = await trackSync(env, "default", "telegram", syncTelegramAnalytics);
  assert.equal(result.state, "failed");
  assert.match((await syncLines(env, "default", "uk")).join(" "), /збій збору/);
});

test("Instagram access failure and missing insights surface without raw provider errors", async t => {
  const env = fixture(t);
  fetch.mock.mockImplementation(async () => Response.json({ error: { code: 190, message: "PRIVATE" } }));
  const collect = () => trackSync(env, "default", "instagram", syncInstagramAnalytics);
  assert.equal((await collect()).state, "access");
  const lines = (await syncLines(env, "default", "ru")).join(" ");
  assert.match(lines, /проверь доступ/);
  assert.doesNotMatch(lines, /PRIVATE/);
  fetch.mock.mockImplementation(async url => url.includes("/insights") ?
    new Response("", { status: 403 }) : Response.json({ id: "77", data: [{ id: "5" }] }));
  assert.equal((await collect()).state, "partial");
  assert.match((await syncLines(env, "default", "en")).join(" "), /partial metrics/);
});

test("one daily warning per platform, including concurrent checks", async t => {
  const env = fixture(t);
  await trackSync(env, "default", "instagram", async () => { throw Error("PRIVATE"); });
  const check = () => syncAlerts(env, "default", "en", key => markDaily(env, key, "today"));
  const alerts = (await Promise.all([check(), check()])).flat();
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /sync failed/);
  assert.throws(() => dispatchStatus({ ok: false, status: 429 }), /429/);
  assert.doesNotThrow(() => dispatchStatus({ ok: true }));
});

test("manual edits cannot mask a missed morning import, hybrid API rows recover", async t => {
  const env = fixture(t);
  const send = source => upsertAnalytics(env, { brand_slug: "default", videos: [{ platform: "tiktok", video_id: "77", source }] });
  await send("api");
  env.sql.exec("UPDATE settings SET value='2027-01-01 04:32:00' WHERE key='import_clock_tiktok_default'");
  await send("csv");
  const state = async time => (await syncHealth(env, "default", "en", Date.parse(time)))[0].state;
  assert.equal(await state("2027-01-02T04:59:00Z"), "ok");
  assert.equal(await state("2027-01-02T05:00:00Z"), "stale");
  await send("api");
  assert.equal((await syncHealth(env, "default", "en"))[0].state, "ok");
});
