import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./calendar_integrity.mjs";
import { buildAnalyticsKeyboard, resultsReport } from "../src/analyticsView.js";
import { handleAnalyticsCallback } from "../src/analytics.js";
import { t as translate } from "../src/i18n.js";

function seed(env, views, age = 4, brand = "default", format = "reels") {
  for (const value of views) {
    const id = String(env.sql.prepare("SELECT count(*) AS n FROM analytics_videos").get().n + 1);
    env.sql.prepare(`INSERT INTO calendar_slots(slot_id,brand_slug,scheduled_utc,platform,format,status,external_id)
      VALUES(?,?,datetime('now'),'instagram',?,'published',?)`).run(id, brand, format, id);
    env.sql.prepare(`INSERT INTO analytics_videos(brand_slug,platform,video_id,title,views,published_at)
      VALUES(?,'instagram',?,'<example> & test',?,datetime('now',?))`).run(brand, "ig_" + id, value, "-" + age + " days");
  }
}

test("results isolate ages, formats, brands, unlinked posts and recompute on demand", async t => {
  const env = setup(t);
  seed(env, [30, 10, 20, 19]);
  seed(env, [500], 7);
  seed(env, [600], 1);
  seed(env, [700], 4, "other");
  seed(env, [800], 4, "default", "carousel");
  env.sql.exec("INSERT INTO analytics_videos(brand_slug,platform,video_id,views,published_at) VALUES ('default','instagram','ig_99',900,datetime('now','-4 days'))");
  const result = await resultsReport(env, "default", "en");
  assert.match(result, /Top views — 30 · median of others — 19/);
  assert.match(result, /&lt;example&gt; &amp; test/);
  assert.match(result, /7–29 \(1\/4\)/);
  assert.match(result, /Carousel · 2–6 \(1\/4\)/);
  seed(env, [30]);
  env.sql.exec("PRAGMA query_only=ON");
  const tied = await resultsReport(env, "default", "en");
  assert.match(tied, /median of others — 19.5/);
  assert.doesNotMatch(tied, /Test a different/);
  assert.equal(fetch.mock.callCount(), 0);
});

test("menu, results callback and overview navigation work with an empty sample", async t => {
  const env = setup(t);
  for (const lang of ["en", "uk", "ru"]) {
    const buttons = buildAnalyticsKeyboard("results", lang).inline_keyboard.flat();
    assert.ok(buttons.some(button => button.callback_data === "analytics_tab:overview"));
    assert.ok(buttons.some(button => button.callback_data === "analytics_tab:results"));
    assert.doesNotMatch(translate(lang, "menu_hint"), /4 /);
    assert.ok((await resultsReport(env, "default", lang)).includes(translate(lang, "results_empty")));
  }
  await handleAnalyticsCallback(env, {}, 1, { id: "abc", message: { message_id: 3 } }, "analytics_tab", "results");
  const body = JSON.parse(fetch.mock.calls.at(-1).arguments[1].body);
  assert.equal(body.message_id, 3);
  assert.match(body.text, /What worked/);
  env.sql.exec("DROP VIEW analytics_slot_links");
  assert.equal((await resultsReport(env, "default", "en")).includes(translate("en", "cal_links_unavailable")), true);
});

test("prompt memory separates comparable leaders from newest titles by brand", async t => {
  const { performanceMemory } = await import("../src/analyticsView.js");
  const env = setup(t);
  seed(env, [300, 10, 20, 19]);
  seed(env, [5], 1);
  seed(env, [999], 1, "other");
  env.sql.exec("UPDATE analytics_videos SET title='topic-' || id");
  const memory = await performanceMemory(env, "default");
  assert.match(memory, /instagram\/reels\/2–6.*topic-1/);
  assert.doesNotMatch(memory, /topic-6/);
  assert.match(memory.split("Already Published")[1], /\[\{"platform":"instagram","title":"topic-5"/);
  env.sql.exec("UPDATE analytics_videos SET views=300");
  assert.doesNotMatch(await performanceMemory(env, "default"), /View leaders/);
});

test("idea memory covers pending ideas, recent posts and scheduled work without crossing brands", async t => {
  const { topicHistory, freshSignals } = await import("../src/signalMemory.js");
  const env = setup(t);
  seed(env, [1]);
  env.sql.exec(`UPDATE analytics_videos SET title='Особисті межі';
    UPDATE calendar_slots SET title='Розмова про довіру', status='ready';
    INSERT INTO jobs(job_id,brand_slug,topic,status) VALUES ('p','default','Зв’язок','signal_pitch'),('q','other','Нова тема','signal_pitch')`);
  const history = await topicHistory(env, "default", { blocked: ["Вчора"], sequels: [{ title: "Пауза" }] });
  const candidates = ["Особисті МЕЖІ!", "Розмова про довіру", "Зв'язок", "вчора", "Пауза", "Нова тема", "нова тема…", "Пауза перед сваркою"]
    .map((title, index) => ({ title, index }));
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(freshSignals(candidates, history).map(row => row.index), [5, 7]);
  }
});

test("a post below the stated threshold is not offered as a hit", async () => {
  const { partitionEternalTopics } = await import("../src/signals.js");
  const ledger = partitionEternalTopics([], [{ title: "Звичайна тема", views: 850 }]);
  assert.equal(ledger.sequels.length, 0);
});
