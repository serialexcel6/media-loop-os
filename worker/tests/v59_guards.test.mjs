import fs from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { getKyivDateParts } from "../src/telegram.js";
import { partitionEternalTopics } from "../src/signals.js";
import { currentMonthKey, TAVILY_MONTHLY_LIMIT } from "../src/tavily.js";
import { ukrainianPurityRule } from "../src/uk_purity.js";

test("Kyiv DST timezone parts handle winter EET (+2) and summer EEST (+3)", () => {
  const winter = getKyivDateParts(new Date("2026-12-22T05:00:00Z"));
  assert.equal(winter.hour, 7);
  const summer = getKyivDateParts(new Date("2026-07-15T05:00:00Z"));
  assert.equal(summer.hour, 8);
});

test("Eternal Topic Ledger separates viral sequel hits from permanently blocked topics", () => {
  const jobs = [
    { topic: "Ordinary topic A", script_json: JSON.stringify({ title: "Ordinary topic A" }) },
    { topic: "Viral hit B", script_json: JSON.stringify({ title: "Viral hit B" }) },
    { topic: "Weak topic C", script_json: JSON.stringify({ title: "Weak topic C" }) },
  ];
  const videos = [
    { title: "Ordinary topic A", platform: "youtube", views: 400 },
    { title: "Viral hit B", platform: "tiktok", views: 12500 },
    { title: "Weak topic C", platform: "youtube", views: 250 },
    { title: "Average video D", platform: "instagram", views: 600 },
  ];
  const ledger = partitionEternalTopics(jobs, videos);
  assert.equal(ledger.sequels.length, 1);
  assert.equal(ledger.sequels[0].title, "Viral hit B");
  assert.ok(ledger.blocked.includes("Ordinary topic A"));
  assert.ok(ledger.blocked.includes("Weak topic C"));
  assert.ok(!ledger.blocked.includes("Viral hit B"));
});

test("Tavily monthly counter key format and free-tier limit", () => {
  assert.equal(TAVILY_MONTHLY_LIMIT, 1000);
  assert.equal(currentMonthKey(new Date("2026-12-22T12:00:00Z")), "tavily_usage_2026-12");
});

test("Ukrainian purity guard triggers for Ukrainian language and skips English", () => {
  const ukRule = ukrainianPurityRule("Ukrainian");
  assert.ok(ukRule.length > 40);
  const enRule = ukrainianPurityRule("English");
  assert.equal(enRule, "");
});

test("OS_VERSION in worker/src/index.js matches STATE.md version", () => {
  const indexSrc = fs.readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  const stateSrc = fs.readFileSync(new URL("../../STATE.md", import.meta.url), "utf8");
  const m1 = indexSrc.match(/const OS_VERSION = "([^"]+)"/);
  const m2 = stateSrc.match(/\*\*Version:\*\* v([^\s(]+)/);
  assert.ok(m1 && m2, "Version markers must exist in index.js and STATE.md");
  assert.equal(m1[1], m2[1]);
});

test("v5.9.1 critical worker guards (pitch ReferenceError, strategy script_json, threads_am)", () => {
  const pitchSrc = fs.readFileSync(new URL("../src/pitch.js", import.meta.url), "utf8");
  assert.ok(!pitchSrc.includes("getTelegramChannelConfig(env, job.brand_slug)"));
  const idxSrc = fs.readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  assert.ok(idxSrc.includes("SELECT job_id, topic, status, script_json, created_at FROM jobs"));
  const calSrc = fs.readFileSync(new URL("../src/calendar.js", import.meta.url), "utf8");
  assert.ok(calSrc.includes("threads/text_am"));
  assert.ok(calSrc.includes("cal_view:grid_${d}"));
  assert.ok(pitchSrc.includes('action === "edit_menu"'));
  const ttSrc = fs.readFileSync(new URL("../src/tiktok.js", import.meta.url), "utf8");
  assert.ok(!ttSrc.includes("serial-excel-6e.workers.dev"));
  const repSrc = fs.readFileSync(new URL("../src/reports.js", import.meta.url), "utf8");
  assert.ok(repSrc.includes("sys_open:tiktok"));
  assert.ok(repSrc.includes("sys_open:tg_channel_help"));
  assert.ok(repSrc.includes("/auth/threads/start"));
  assert.ok(pitchSrc.includes("tier_t1_1"));
  assert.ok(pitchSrc.includes("tier_t2_1"));
  assert.ok(pitchSrc.includes("toggle_visual"));
  const thSrc = fs.readFileSync(new URL("../src/threads.js", import.meta.url), "utf8");
  assert.ok(thSrc.includes('media_type: "CAROUSEL"'));
  assert.ok(thSrc.includes('media_type: "IMAGE"'));
  assert.ok(idxSrc.includes("/api/threads/publish"));
  assert.ok(idxSrc.includes('const OS_VERSION = "6.4.1"'));
  assert.ok(calSrc.includes("activeOnlyWeek") && calSrc.includes("thPubPayload") && calSrc.includes("Modern или Classic"));
  assert.ok(idxSrc.includes("/api/instagram/publish") && idxSrc.includes("/api/instagram/finish") && idxSrc.includes("/api/settings/instagram_mode"));
  const igSrc = fs.readFileSync(new URL("../src/instagram.js", import.meta.url), "utf8");
  assert.ok(igSrc.includes("export async function finishInstagramContainer") && igSrc.includes('media_type: "CAROUSEL"'));
  assert.ok(!calSrc.includes("slotIsPost"), "cal_pick_vid must not reference removed slotIsPost");
  assert.ok(calSrc.includes("isStaticReelsManual"));
  assert.ok(calSrc.includes("export async function computeTierPerformance"));
  assert.ok(calSrc.includes('callback_data: "cal_tierstats:preview"'));
  assert.ok(calSrc.includes("export function prettyTier"));
  assert.ok(calSrc.includes('id: "mon_tt_st"') && calSrc.includes('id: "tue_ig_st"'));
  assert.ok(pitchSrc.includes("T1.1 Карточка") && pitchSrc.includes("T1.2 + Фото") && pitchSrc.includes("T2.1 Карусель") && pitchSrc.includes("T2.2 + Фото"));
  assert.ok(calSrc.includes("skipLegacyMigrate: true"));
  assert.ok(calSrc.includes("const TEMPLATE_VERSION = 9;"));
  assert.ok(calSrc.includes("export function isMainFeedSlot"));
  assert.ok(calSrc.includes("export async function repackUnpublishedCalendar"));
  assert.ok(calSrc.includes('callback_data: "cal_repack:preview"'));
  assert.ok(calSrc.includes('time: "19:25"') && calSrc.includes('time: "19:30"') && calSrc.includes('time: "19:35"'));
  assert.ok(calSrc.includes('s.platform === "telegram" && s.format === "video" && tgAuto'));
  assert.ok(calSrc.includes("export function ensureSlotHashtags"));
  assert.ok(pitchSrc.includes("t4_kit"));
  assert.ok(pitchSrc.includes("t4_assemble"));
  assert.ok(pitchSrc.includes("t4_auto_render"));
  assert.ok(calSrc.includes("resolveAssetForSlot"));
  assert.ok(calSrc.includes("resolveTemplateTier"));
  assert.ok(calSrc.includes("thPayload.imageUrls"));
  assert.ok(pitchSrc.includes("🏛 Разбор ИИ"));
});
