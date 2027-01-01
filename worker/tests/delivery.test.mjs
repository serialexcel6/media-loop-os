import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./calendar_integrity.mjs";
import { sendManualReminder } from "../src/calendar/manual.js";
import { caption } from "../src/captions.js";
import { handleCalendarCallback, finalizeCalendarSlotResult, runCalendarReminders } from "../src/calendar.js";
import { deliveryLabel, slotReceipt } from "../src/calendar/base.js";
import { claimCalendarRun } from "../src/calendar/receipts.js";

function fixture(t) {
  const env = setup(t);
  env.TELEGRAM_CHAT_ID = "1";
  env.sql.exec(`INSERT INTO jobs(job_id,brand_slug,status,topic,video_meta_json) VALUES('media','default','scheduled','Example','{"tier":"t2"}');
    INSERT INTO calendar_slots(slot_id,brand_slug,platform,format,scheduled_utc,job_id,status,body_text)
    VALUES('a','default','instagram','carousel','2027-01-01T12:00:00.000Z','media','ready','Caption #shorts #focus')`);
  const read = () => env.sql.prepare("SELECT * FROM calendar_slots WHERE slot_id='a'").get();
  const messages = () => fetch.mock.calls.filter(call => String(call.arguments[0]).endsWith("/sendMessage"))
    .map(call => JSON.parse(call.arguments[1].body));
  return { env, read, messages };
}

test("manual reminder claims once and checklist reopens without dispatch", async t => {
  const { env, read, messages } = fixture(t);
  const send = () => sendManualReminder(env, "en", read(), { tier: "t2", slide_count: 7 }, {}, "");
  await Promise.all([send(), send()]);
  assert.equal(messages().length, 1);
  const [card] = messages();
  assert.match(card.text, /Slides · 7/);
  assert.doesNotMatch(card.text, /#shorts|Download all slides/);
  const help = card.reply_markup.inline_keyboard.flat().find(button => button.callback_data.startsWith("cal_help:"));
  const before = read();
  await handleCalendarCallback(env, {}, 1, { id: "tap" }, "cal_help", help.callback_data.split(":")[1]);
  assert.match(messages()[1].text, /Download all slides/);
  assert.deepEqual(read(), before);
});

test("Telegram rejection unlocks only the unchanged reminder", async t => {
  const { env, read } = fixture(t);
  fetch.mock.mockImplementation(async () => Response.json({ ok: false }, { status: 400 }));
  await sendManualReminder(env, "en", read(), {}, {}, "");
  assert.equal(read().reminder_sent, 0);
  const old = read();
  env.sql.exec("UPDATE calendar_slots SET body_text='changed'");
  await sendManualReminder(env, "en", old, {}, {}, "");
  assert.equal(fetch.mock.calls.length, 1);
});

test("confirmed drafts do not regress to processing, ready or failed", async t => {
  const { env, read } = fixture(t);
  env.sql.exec("UPDATE calendar_slots SET platform='tiktok',status='publishing'");
  const save = (status, mode) => finalizeCalendarSlotResult(env, { slotId: "a", status, receipt: { mode } });
  await save("manual_required", "photo_inbox");
  const before = read();
  assert.equal(deliveryLabel(slotReceipt(before)), "cal_st_inbox");
  for (const status of ["manual_required", "ready", "failed"]) {
    assert.equal((await save(status, "processing")).ignored, true);
    assert.deepEqual(read(), before);
  }
  await save("published", "public");
  assert.equal(read().status, "published");
});

test("invalid persisted JSON blocks the runner without overwriting original data", async t => {
  const { env, read } = fixture(t);
  env.sql.exec("UPDATE calendar_slots SET status='publishing', publish_receipt_json='{'");
  const before = read();
  const claim = await claimCalendarRun(env, { brand: "default", job_id: "media", platform: "instagram", slot_id: "a" });
  assert.equal(claim.ok, false);
  assert.deepEqual(read(), before);
});

test("legacy mirrored TikTok tags remain local to TikTok", () => {
  const script = { hashtags: ["#niche"], tiktok_hashtags: ["#niche"] };
  for (const platform of ["instagram", "youtube", "x", "threads", "telegram"]) {
    assert.equal(caption(platform, "description", "Test #viralreels", script), "Test");
  }
  assert.equal(caption("tiktok", "video", "Test", script), "Test\n\n#niche");
});

test("a move during text generation preserves the owner's edits", async t => {
  const { env, read } = fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-01T11:50:00Z") });
  env.GEMINI_API_KEY = "mock";
  env.sql.exec("UPDATE calendar_slots SET platform='x',format='text',status='empty',job_id='',title='',body_text=''");
  const prepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    const statement = prepare(sql);
    if (sql.includes("SET status = 'draft'") && sql.includes("status = 'empty'")) {
      const run = statement.run.bind(statement);
      statement.run = async () => {
        const change = await run();
        env.sql.exec("UPDATE calendar_slots SET scheduled_utc='2027-01-02T12:00:00.000Z',extra_text='Edited'");
        return change;
      };
    }
    return statement;
  };
  await runCalendarReminders(env);
  assert.equal(read().extra_text, "Edited");
  assert.equal(read().status, "draft");
});

test("diagnostics flags stalled jobs by brand and reports missing analytics without dispatch", async t => {
  const { env, messages } = fixture(t);
  env.sql.exec(`UPDATE jobs SET status='queued',video_meta_json='{"dispatch_uncertain":1}';
    INSERT INTO jobs(job_id,brand_slug,topic,status) VALUES('foreign','other','Other','queued');
    DROP VIEW analytics_slot_links`);
  await handleCalendarCallback(env, {}, 1, { id: "tap" }, "cal_check", "0");
  assert.match(messages()[0].text, /Production · active 1 · check 1/);
  assert.match(messages()[0].text, /Could not check analytics links/);
  assert.ok(messages()[0].reply_markup.inline_keyboard.flat().some(btn => btn.callback_data === "cal_work:0"));
});
