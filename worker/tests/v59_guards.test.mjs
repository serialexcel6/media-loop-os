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
