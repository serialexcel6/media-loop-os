import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { setup } from "./calendar_integrity.mjs";
import app from "../src/index.js";
import { checkProduction } from "../src/calendar.js";

function fixture(t) {
  const env = setup(t);
  Object.assign(env, { WORKER_API_SECRET: "test", TELEGRAM_CHAT_ID: "1", TELEGRAM_BOT_TOKEN: "test" });
  env.sql.exec("INSERT INTO jobs(job_id,brand_slug,topic,status) VALUES('probe','default','Sample','queued')");
  const read = () => env.sql.prepare("SELECT * FROM jobs WHERE job_id='probe'").get();
  const post = async patch => {
    const row = read();
    const response = await app.fetch(new Request("https://worker.test/api/jobs/probe/production", {
      method: "POST",
      headers: { "X-Worker-Secret": "test", "Content-Type": "application/json" },
      body: JSON.stringify({
        brand: "default", run: "a".repeat(32), step: "start", tier: "t3", mode: "render",
        updated: row.updated_at, expected_meta: row.video_meta_json, expected_script: row.script_json, ...patch,
      }),
    }), env, {});
    return response.status;
  };
  return { env, read, post };
}

test("Stage 1 preserves malformed rows and never offers unsafe recovery", async t => {
  const { env, read, post } = fixture(t);
  for (const raw of ["{", "[]", "null", '"str"', "1", "false", '{"_stage1":[]}', '{"_stage1":{}}',
    '{"_stage1":{"failed":true,"run":"bad"}}']) {
    env.sql.prepare("UPDATE jobs SET video_meta_json=?, updated_at=datetime('now','-2 hours')").run(raw);
    const before = read();
    assert.equal(await post({}), 409);
    assert.deepEqual(read(), before);
  }
  await checkProduction(env);
  await checkProduction(env);
  assert.equal(fetch.mock.calls.length, 1);
  assert.doesNotMatch(fetch.mock.calls[0].arguments[1].body, /cal_resume/);
});

test("Invalid payloads never advance a checkpoint or finish without media", async t => {
  const { read, post } = fixture(t);
  assert.equal(await post({ mode: "pitch" }), 409);
  assert.equal(await post({}), 200);
  const before = read();
  for (const payload of [{ step: "script", script: [] }, { step: "preview", media: "bad" },
    { step: "preview", media: { preview_thumb_b64: "thumb" } }, { step: "render", audio: [] },
    { step: "finish", mid: 1 }, { step: "preview", media: { _stage1: {} } }]) {
    assert.equal(await post(payload), 409);
    assert.deepEqual(read(), before);
  }
});

for (const [mode, tier] of [["full", "t3"], ["render", "t1"], ["render", "t1_1"], ["render", "t2"],
  ["render", "t2_1"], ["render", "t3"], ["t4_kit", "t4"], ["t5_kit", "t5"],
  ["t4_assemble", "t4"], ["t5_assemble", "t5"]]) {
  test("Production round trip " + mode + " " + tier, async t => {
    const { read, post } = fixture(t);
    assert.equal(await post({ mode, tier }), 200);
    assert.equal(await post({ step: "script", script: { title: "Sample" } }), 200);
    assert.equal(await post({ step: "preview", media: { tier, drive_url: "https://example.org/demo" } }), 200);
    assert.equal(await post({ step: "finish", mid: 123 }), 200);
    assert.equal(read().status, mode.endsWith("_kit") ? "waiting_flow_assets" : "pending_approval");
    assert.equal(await post({ step: "finish", mid: 123 }), 409);
  });
}

test("Schema probe reports an absent view without exposing records or breaking liveness", async t => {
  const env = setup(t);
  const probe = (suffix = "?check=schema") => app.fetch(new Request("https://worker.test/health" + suffix), env, {});
  assert.equal((await (await probe()).json()).schema, true);
  env.sql.exec("DROP VIEW analytics_slot_links");
  assert.equal((await probe()).status, 503);
  assert.equal((await probe("")).status, 200);
});

test("Calendar modules have bounded size and acyclic local imports", () => {
  const dir = new URL("../src/calendar/", import.meta.url);
  const visited = new Set();
  function visit(name, path = []) {
    assert.ok(!path.includes(name), [...path, name].join(" -> "));
    if (visited.has(name)) return;
    const source = fs.readFileSync(new URL(name, dir), "utf8");
    assert.ok(source.trimEnd().split("\n").length <= 600, name);
    assert.doesNotMatch(source, /from ["']\.\.\/calendar\.js["']/);
    for (const match of source.matchAll(/from ["']\.\/([^"']+\.js)["']/g)) visit(match[1], [...path, name]);
    visited.add(name);
  }
  for (const name of fs.readdirSync(dir).filter(file => file.endsWith(".js"))) visit(name);
});
