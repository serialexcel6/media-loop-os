import "./results.test.mjs";
import "./calendarReview.test.mjs";
import "./manualLinks.test.mjs";
import "./syncHealth.test.mjs";
import { setup as setupCalendarDb } from "./calendar_integrity.mjs";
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
  const calSrc = calendarSource();
  assert.ok(calSrc.includes("threads/text_am"));
  assert.ok(calSrc.includes("cal_view:grid_${d}"));
  assert.ok(pitchSrc.includes('action === "edit_menu"'));
  const ttSrc = fs.readFileSync(new URL("../src/tiktok.js", import.meta.url), "utf8");
  assert.ok(!/https:\/\/media-loop-os-hub\.[a-z0-9-]+\.workers\.dev/i.test(ttSrc));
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
  assert.ok(idxSrc.includes('const OS_VERSION = "7.1.1"'));
  assert.ok(calSrc.includes("thPubPayload") && calSrc.includes("cal_chk_ig_st2"));
  assert.ok(idxSrc.includes("/api/instagram/publish") && idxSrc.includes("/api/instagram/finish") && idxSrc.includes("/api/settings/instagram_mode"));
  const igSrc = fs.readFileSync(new URL("../src/instagram.js", import.meta.url), "utf8");
  assert.ok(igSrc.includes("export async function finishInstagramContainer") && igSrc.includes('media_type: "CAROUSEL"'));
  assert.ok(!calSrc.includes("slotIsPost"), "cal_pick_vid must not reference removed slotIsPost");
  assert.ok(calSrc.includes("isStaticReelsManual"));
  assert.ok(calSrc.includes("export async function computeTierPerformance"));
  assert.ok(calSrc.includes('callback_data: "cal_tierstats:preview"'));
  assert.ok(calSrc.includes("export function prettyTier"));
  assert.ok(calSrc.includes('id: "mon_tg"') && calSrc.includes('id: "mon_th_pm"'));
  assert.ok(pitchSrc.includes("p_btn_t1_1") && pitchSrc.includes("p_btn_t1_2") && pitchSrc.includes("p_btn_t2_1") && pitchSrc.includes("p_btn_t2_2"));
  assert.ok(calSrc.includes("skipLegacyMigrate: true"));
  assert.ok(calSrc.includes("const TEMPLATE_VERSION = 10;"));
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
  assert.ok(calSrc.includes("threadsPayload(s, linkedJobMeta)"));
  assert.ok(pitchSrc.includes("p_btn_ai_review"));
});
import workerApp from "../src/index.js";
import { dispatchWorkflow } from "../src/telegram.js";
import { getYoutubePrivacy, getTikTokPublishMode } from "../src/reports.js";
import { publishThreadsPost } from "../src/threads.js";
import { finalizeCalendarSlotResult, formatSlotTag, runCalendarReminders } from "../src/calendar.js";

function createMockDb(initial = {}) {
  const state = {
    settings: new Map(Object.entries(initial.settings || {})),
    jobs: new Map(Object.entries(initial.jobs || {})),
    slots: new Map(Object.entries(initial.slots || {})),
    approvals: [],
    webhookDedup: new Set(),
  };
  return {
    _state: state,
    prepare(sql) {
      const q = String(sql || "").trim();
      const stmt = {
        args: [],
        bind(...a) { this.args = a; return this; },
        async first() {
          if (/FROM settings WHERE key = 'active_brand'/i.test(q)) return { value: state.settings.get('active_brand') };
          if (/FROM settings WHERE key = 'youtube_privacy'/i.test(q)) {
            const v = state.settings.get("youtube_privacy");
            return v !== undefined ? { value: v } : null;
          }
          if (/FROM settings WHERE key = 'tiktok_publish_mode'/i.test(q)) {
            const v = state.settings.get("tiktok_publish_mode");
            return v !== undefined ? { value: v } : null;
          }
          if (/FROM settings WHERE key = 'tg_publish_mode'/i.test(q)) {
            const v = state.settings.get("tg_publish_mode");
            return v !== undefined ? { value: v } : null;
          }
          if (/FROM settings WHERE key = 'threads_publish_mode'/i.test(q)) {
            const v = state.settings.get("threads_publish_mode");
            return v !== undefined ? { value: v } : null;
          }
          if (/FROM settings WHERE key = 'ig_publish_mode'/i.test(q)) {
            const v = state.settings.get("ig_publish_mode");
            return v !== undefined ? { value: v } : null;
          }
          if (/FROM settings WHERE key = 'x_publish_mode'/i.test(q)) {
            const v = state.settings.get("x_publish_mode");
            return v !== undefined ? { value: v } : null;
          }
          if (/FROM settings WHERE key = 'ui_lang'/i.test(q)) {
            const v = state.settings.get("ui_lang");
            return v !== undefined ? { value: v } : null;
          }
          if (/FROM settings WHERE key = \?/i.test(q)) {
            const v = state.settings.get(String(this.args[0]));
            return v !== undefined ? { value: v } : null;
          }
          if (/FROM jobs WHERE job_id = \?/i.test(q)) {
            return state.jobs.get(String(this.args[0])) || null;
          }
          if (/FROM calendar_slots WHERE slot_id = \?/i.test(q)) {
            return state.slots.get(String(this.args[0])) || null;
          }
          if (/FROM calendar_slots WHERE job_id = \? AND platform = \? AND status IN/i.test(q)) {
            const [jid, plat] = this.args;
            for (const s of state.slots.values()) {
              if (s.job_id === jid && s.platform === plat && (s.status === "dispatched" || s.status === "publishing")) return s;
            }
            return null;
          }
          if (/COUNT\(\*\) AS c FROM calendar_slots/i.test(q)) {
            const jid = this.args[0];
            let c = 0;
            for (const s of state.slots.values()) {
              if (s.job_id === jid && s.status !== "published" && s.status !== "skipped") c++;
            }
            return { c };
          }
          return null;
        },
        async all() {
          if (/FROM settings WHERE key IN/i.test(q)) {
            return { results: Array.from(state.settings, ([key, value]) => ({ key, value })) };
          }
          if (/FROM calendar_slots\s+WHERE status = 'ready' AND reminder_sent = 0/i.test(q)) {
            return { results: Array.from(state.slots.values()).filter((s) => s.status === "ready" && !s.reminder_sent) };
          }
          return { results: [] };
        },
        async run() {
          if (/INSERT OR IGNORE INTO webhook_dedup/i.test(q)) {
            const id = Number(this.args[0]);
            if (state.webhookDedup.has(id)) return { meta: { changes: 0 } };
            state.webhookDedup.add(id);
            return { meta: { changes: 1 } };
          }
          if (/INSERT INTO approvals/i.test(q)) {
            state.approvals.push({ job_id: this.args[0], chat_id: this.args[1] });
            return { meta: { changes: 1 } };
          }
          if (/UPDATE jobs SET status = 'publishing'.*WHERE job_id = \? AND status NOT IN/i.test(q)) {
            const j = state.jobs.get(String(this.args[0]));
            if (!j || ["publishing", "published", "deleted", "archived", "skipped"].includes(j.status)) {
              return { meta: { changes: 0 } };
            }
            j.status = "publishing";
            return { meta: { changes: 1 } };
          }
          if (/UPDATE jobs SET status = \?, video_meta_json = \?/i.test(q)) {
            const [st, meta, jid] = this.args;
            const j = state.jobs.get(String(jid));
            if (!j) return { meta: { changes: 0 } };
            j.status = st;
            j.video_meta_json = meta;
            return { meta: { changes: 1 } };
          }
          if (/UPDATE jobs SET status = \?, updated_at/i.test(q)) {
            const [st, jid] = this.args;
            const j = state.jobs.get(String(jid));
            if (!j) return { meta: { changes: 0 } };
            j.status = st;
            return { meta: { changes: 1 } };
          }
          if (/UPDATE calendar_slots SET status = 'publishing'.*WHERE slot_id = \? AND status = 'ready'/i.test(q)) {
            const s = state.slots.get(String(this.args[0]));
            if (!s || s.status !== "ready") return { meta: { changes: 0 } };
            s.status = "publishing";
            return { meta: { changes: 1 } };
          }
          if (/UPDATE calendar_slots SET status = 'dispatched'/i.test(q)) {
            const [rec, sid] = this.args;
            const s = state.slots.get(String(sid));
            if (!s) return { meta: { changes: 0 } };
            s.status = "dispatched";
            s.reminder_sent = 1;
            s.publish_receipt_json = rec;
            return { meta: { changes: 1 } };
          }
          if (/UPDATE calendar_slots\s+SET status = \?, reminder_sent = \?, external_id = \?/i.test(q)) {
            const [st, rem, extId, extUrl, rec, sid] = this.args;
            const s = state.slots.get(String(sid));
            if (!s) return { meta: { changes: 0 } };
            s.status = st;
            s.reminder_sent = rem;
            s.external_id = extId;
            s.external_url = extUrl;
            s.publish_receipt_json = rec;
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  };
}

test("v6.5.0 dispatchWorkflow accepts both HTTP 204 and HTTP 200", async () => {
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(null, { status: 204 });
    const r204 = await dispatchWorkflow({ GH_DISPATCH_TOKEN: "t", GITHUB_OWNER: "o", GITHUB_REPO: "r" }, "w.yml", {});
    assert.equal(r204.ok, true);
    globalThis.fetch = async () => new Response(JSON.stringify({ workflow_run_id: 123 }), { status: 200 });
    const r200 = await dispatchWorkflow({ GH_DISPATCH_TOKEN: "t", GITHUB_OWNER: "o", GITHUB_REPO: "r" }, "w.yml", {});
    assert.equal(r200.ok, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("v6.5.0 getYoutubePrivacy & getTikTokPublishMode fail closed to manual on D1 error", async () => {
  const brokenDb = { prepare() { throw new Error("D1 down"); } };
  assert.equal(await getYoutubePrivacy({ DB: brokenDb }), "manual");
  assert.equal(await getTikTokPublishMode({ DB: brokenDb }), "manual");
});

test("v6.5.0 /api/jobs/:id/status rejects empty status (400) and missing job (404), merges external_ids", async t => {
  const env = setupCalendarDb(t);
  env.WORKER_API_SECRET = "sec123";
  env.sql.exec("INSERT INTO jobs(job_id, brand_slug, topic, status, video_meta_json) VALUES ('j1','default','test','publishing','{}')");
  const r400 = await workerApp.fetch(new Request("https://w.test/api/jobs/j1/status", {
    method: "POST", headers: { "X-Worker-Secret": "sec123", "Content-Type": "application/json" }, body: JSON.stringify({}),
  }), env, {});
  assert.equal(r400.status, 400);
  const r404 = await workerApp.fetch(new Request("https://w.test/api/jobs/missing/status", {
    method: "POST", headers: { "X-Worker-Secret": "sec123", "Content-Type": "application/json" }, body: JSON.stringify({ status: "published" }),
  }), env, {});
  assert.equal(r404.status, 404);
  const r200 = await workerApp.fetch(new Request("https://w.test/api/jobs/j1/status", {
    method: "POST", headers: { "X-Worker-Secret": "sec123", "Content-Type": "application/json" },
    body: JSON.stringify({ status: "published", external_ids: { youtube_video_id: "yt_abc" } }),
  }), env, {});
  assert.equal(r200.status, 200);
  assert.equal(JSON.parse(env.sql.prepare("SELECT video_meta_json FROM jobs WHERE job_id='j1'").get().video_meta_json).youtube_video_id, "yt_abc");
});

test("v6.5.0 telegram webhook: tg_channel_help no ReferenceError, retry_ig dispatches, stale approve blocked, update_id deduped", async () => {
  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? String(init.body) : "" });
    if (String(url).includes("/dispatches")) return new Response(null, { status: 204 });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
  };
  try {
    const db = createMockDb({
      settings: { active_brand: "demo-brand" },
      jobs: { job_xyz: { job_id: "job_xyz", brand_slug: "demo-brand", status: "failed" },
              del1: { job_id: "del1", brand_slug: "demo-brand", status: "deleted", video_meta_json: JSON.stringify({ drive_file_id: "f1" }) } },
    });
    const env = {
      DB: db,
      TELEGRAM_WEBHOOK_SECRET: "whsec",
      TELEGRAM_BOT_TOKEN: "tok",
      TELEGRAM_CHAT_ID: "42",
      GH_DISPATCH_TOKEN: "gh",
      GITHUB_OWNER: "demo-owner",
      GITHUB_REPO: "media-loop-os",
    };
    const sendCb = (update_id, data) => workerApp.fetch(new Request("https://w.test/telegram/webhook", {
      method: "POST",
      headers: { "X-Telegram-Bot-Api-Secret-Token": "whsec", "Content-Type": "application/json" },
      body: JSON.stringify({
        update_id,
        callback_query: { id: `cb_${update_id}`, data, from: { id: 42 }, message: { chat: { id: 42 }, message_id: 10 } },
      }),
    }), env, {});

    // 1. tg_channel_help must not throw ReferenceError
    const rHelp = await sendCb(101, "sys_open:tg_channel_help");
    assert.equal(rHelp.status, 200);
    assert.ok(calls.some((c) => c.url.includes("sendMessage") && c.body.includes("/set_tg_channel")));

    // 2. retry_ig dispatches stage2-publish.yml with only=instagram
    calls.length = 0;
    const rIg = await sendCb(102, "retry_ig:job_xyz");
    assert.equal(rIg.status, 200);
    assert.equal(calls.filter((c) => c.url.includes("/dispatches") && c.body.includes('"instagram"')).length, 1);

    // 3. Duplicate update_id (102 again) is deduplicated — zero new dispatches
    calls.length = 0;
    const rDup = await sendCb(102, "retry_ig:job_xyz");
    assert.equal(rDup.status, 200);
    assert.equal(calls.length, 0);

    // 4. Stale approve on deleted job does NOT insert approval and does NOT dispatch
    calls.length = 0;
    const rDel = await sendCb(103, "approve:del1");
    assert.equal(rDel.status, 200);
    assert.equal(db._state.approvals.length, 0);
    assert.equal(calls.filter((c) => c.url.includes("/dispatches")).length, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("v6.5.0 Threads retries transient 'The requested resource does not exist' after container check", async () => {
  const origFetch = globalThis.fetch;
  let pubCalls = 0;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/threads_publish")) {
      pubCalls++;
      if (pubCalls === 1) {
        return new Response(JSON.stringify({ error: { message: "The requested resource does not exist" } }), { status: 404 });
      }
      return new Response(JSON.stringify({ id: "th_post_999" }), { status: 200 });
    }
    if (u.includes("fields=status")) {
      return new Response(JSON.stringify({ status: "FINISHED" }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: "cont_123" }), { status: 200 });
  };
  try {
    const db = createMockDb({
      settings: { th_oauth_b1: JSON.stringify({ access_token: "t", user_id: "u1", connected_at: new Date().toISOString() }) },
    });
    const res = await publishThreadsPost({ DB: db, THREADS_POLL_DELAY_MS: 0 }, "b1", { text: "Hello Threads" });
    assert.equal(res.ok, true);
    assert.equal(res.post_id, "th_post_999");
    assert.equal(pubCalls, 2);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("v6.5.0 Calendar TG video dispatch sets 'dispatched' (not 'published') until Stage 2 finalize receipt", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes("/dispatches")) return new Response(null, { status: 204 });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
  };
  try {
    const db = createMockDb({
      settings: { tg_publish_mode: "auto" },
      jobs: { jv1: { job_id: "jv1", status: "scheduled", video_meta_json: JSON.stringify({ tier: "t3" }), script_json: "{}" } },
      slots: {
        s1: {
          slot_id: "s1", brand_slug: "b1", platform: "telegram", format: "video", target_tier: "t3",
          status: "ready", reminder_sent: 0, job_id: "jv1", title: "Vid", body_text: "Cap",
          scheduled_utc: new Date(Date.now() - 60_000).toISOString(),
        },
      },
    });
    const env = {
      DB: db, TELEGRAM_BOT_TOKEN: "tok", TELEGRAM_CHAT_ID: "42",
      GH_DISPATCH_TOKEN: "gh", GITHUB_OWNER: "o", GITHUB_REPO: "r",
    };
    await runCalendarReminders(env);
    assert.equal(db._state.slots.get("s1").status, "dispatched");
    assert.notEqual(db._state.slots.get("s1").status, "published");

    const fin = await finalizeCalendarSlotResult(env, { jobId: "jv1", platform: "telegram", status: "published", externalId: "777" });
    assert.equal(fin.ok, true);
    assert.equal(db._state.slots.get("s1").status, "published");
    assert.equal(db._state.slots.get("s1").external_id, "777");
  } finally {
    globalThis.fetch = origFetch;
  }
});
import { upsertAnalytics } from "../src/analytics.js";
import { getCompetitorInsightsForPrompt } from "../src/competitors.js";
import { buildLimitsReport } from "../src/reports.js";
import { computeTierPerformance } from "../src/calendar.js";

test("v6.5.1 upsertAnalytics maps YT channel_title/total_views/video_count, cleans full_watch_rate > 100, and drops MAX() stickiness", async () => {
  const savedSettings = new Map();
  const capturedSql = [];
  const capturedBinds = [];
  const db = {
    prepare(sql) {
      const q = String(sql || "");
      return {
        args: [],
        bind(...a) { this.args = a; return this; },
        async first() { return null; },
        async all() { return { results: [] }; },
        async run() {
          if (/INSERT INTO settings/i.test(q)) {
            savedSettings.set(String(this.args[0]), String(this.args[1]));
          }
          return { meta: { changes: 1 } };
        },
        _sql: q,
      };
    },
    async batch(stmts) {
      for (const st of stmts) {
        capturedSql.push(st._sql);
        capturedBinds.push(st.args);
      }
      return [];
    },
  };
  const res = await upsertAnalytics({ DB: db }, {
    brand_slug: "demo-brand",
    channel: { channel_title: "DEMO.BRAND", subscribers: 22, total_views: 20210, video_count: 18 },
    videos: [
      { platform: "youtube", video_id: "vid1", title: "Test", views: 132, full_watch_rate: 193.6 },
    ],
  });
  assert.equal(res.ok, true);
  const ytStats = JSON.parse(savedSettings.get("yt_stats_demo-brand") || "{}");
  assert.equal(ytStats.title, "DEMO.BRAND");
  assert.equal(ytStats.views, 20210);
  assert.equal(ytStats.videos, 18);
  assert.equal(ytStats.subscribers, 22);
  assert.ok(capturedSql.some((s) => s.includes("views = CASE WHEN excluded.views > 0 THEN excluded.views")));
  assert.ok(!capturedSql.some((s) => s.includes("MAX(excluded.views")));
  const b = capturedBinds[0];
  assert.equal(b[16], 0);
  assert.equal(JSON.parse(b[18]).average_view_pct, 193.6);
});

test("v6.5.1 getCompetitorInsightsForPrompt separates unmeasured web radar ideas from measured outliers", async () => {
  const db = {
    prepare() {
      return {
        bind() { return this; },
        async all() {
          return {
            results: [
              { platform: "youtube", handle: "@real", video_id: "yt_1", title: "Real Hit", views: 15000, median_views: 1000, outlier_score: 15.0, analysis_json: "{}" },
              { platform: "threads", handle: "@threads_radar", video_id: "radar_threads_20261224_1", title: "Web Topic", views: 0, median_views: 0, outlier_score: 0, analysis_json: JSON.stringify({ source_kind: "web_search_idea" }) },
            ],
          };
        },
      };
    },
  };
  const prompt = await getCompetitorInsightsForPrompt({ DB: db }, "demo-brand");
  assert.ok(prompt.includes("[15.0x outlier]"));
  assert.ok(prompt.includes("[web trend idea — views unmeasured]"));
  assert.ok(!prompt.includes("2.5x outlier"));
});

test("v6.5.1 computeTierPerformance reads analytics_videos.tier directly and ignores polluted full_watch_rate > 100", async () => {
  const db = {
    prepare(sql) {
      const q = String(sql || "");
      return {
        bind() { return this; },
        async run() { return { meta: { changes: 1 } }; },
        async all() {
          if (/FROM analytics_videos/i.test(q)) {
            return {
              results: [
                { platform: "youtube", video_id: "v1", title: "Unrelated Title 1", tier: "t3", views: 1000, full_watch_rate: 250 },
                { platform: "youtube", video_id: "v2", title: "Unrelated Title 2", tier: "t3", views: 1200, full_watch_rate: 62 },
              ],
            };
          }
          return { results: [] };
        },
      };
    },
  };
  const perf = await computeTierPerformance({ DB: db }, "demo-brand");
  assert.equal(perf.matched, 2);
});

test("v6.5.1 Phase 1A cron (04:30 UTC) dispatches sync_analytics before Phase 1B strategy", async () => {
  const origFetch = globalThis.fetch;
  const dispatched = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("/dispatches")) {
      dispatched.push(JSON.parse(String(init?.body || "{}")));
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
  };
  try {
    const db = createMockDb({ settings: { active_brand: "demo-brand" } });
    await workerApp.scheduled({ cron: "30 4 * * *" }, {
      DB: db, GH_DISPATCH_TOKEN: "gh", GITHUB_OWNER: "o", GITHUB_REPO: "r",
    });
    assert.ok(dispatched.some((d) => d.inputs?.mode === "sync_analytics"));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("v6.5.1 buildLimitsReport clearly separates D1 facts, estimates (~), and reference notes", async () => {
  const dbEn = createMockDb({ settings: { active_brand: "demo-brand" } });
  const textEn = await buildLimitsReport({ DB: dbEn });
  assert.ok(textEn.includes("Facts (D1 counters & tokens)"));
  assert.ok(textEn.includes("Estimates (~approximate"));
  assert.ok(textEn.includes("Reference caps"));
  const dbRu = createMockDb({ settings: { active_brand: "demo-brand", ui_lang: "ru" } });
  const textRu = await buildLimitsReport({ DB: dbRu });
  assert.ok(textRu.includes("Факт (счётчики D1 и токены)"));
});
// === v6.5.2 INTERRUPTIONS LOGGING BEHAVIORAL TEST ===
import { recordInterruption } from "../src/telegram.js";

test("v6.5.2 /api/interruptions and recordInterruption persist Loop Interruptions to D1", async () => {
  const inserted = [];
  const db = {
    prepare(sql) {
      const q = String(sql || "");
      return {
        args: [],
        bind(...a) { this.args = a; return this; },
        async first() { return { value: "demo-brand" }; },
        async run() {
          if (/INSERT INTO interruptions/i.test(q)) {
            inserted.push({ job_id: this.args[0], brand_slug: this.args[1], rule_number: this.args[2], reason: this.args[3] });
          }
          return { meta: { changes: 1 } };
        },
      };
    },
  };
  const env = { DB: db, WORKER_API_SECRET: "sec123" };
  const okDirect = await recordInterruption(env, { brandSlug: "demo-brand", jobId: "j99", ruleNumber: 6, reason: "Threads HTTP 500" });
  assert.equal(okDirect, true);
  const rApi = await workerApp.fetch(new Request("https://w.test/api/interruptions", {
    method: "POST",
    headers: { "X-Worker-Secret": "sec123", "Content-Type": "application/json" },
    body: JSON.stringify({ brand_slug: "demo-brand", job_id: "j100", rule_number: 1, reason: "Editorial QA block" }),
  }), env, {});
  assert.equal(rApi.status, 200);
  assert.equal(inserted.length, 2);
  assert.equal(inserted[0].rule_number, 6);
  assert.equal(inserted[1].rule_number, 1);
  assert.equal(inserted[1].job_id, "j100");
});

test("v6.5.4 formatSlotTag keeps format with tier and runCalendarReminders dispatches TikTok Inbox & YouTube Shorts", async () => {
  assert.ok(formatSlotTag("instagram", "reels", "t1").includes("IG Reels [T1.1]"));
  assert.ok(formatSlotTag("instagram", "post", "t1").includes("IG Post 4:5 [T1.1]"));
  assert.ok(formatSlotTag("tiktok", "video", "t4").includes("TT Video [T4]"));

  const origFetch = globalThis.fetch;
  const dispatches = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("/dispatches")) {
      dispatches.push(JSON.parse(String(init?.body || "{}")));
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
  };
  try {
    const db = createMockDb({
      settings: { tiktok_publish_mode: "inbox", youtube_privacy: "unlisted" },
      jobs: {
        jtt: { job_id: "jtt", status: "scheduled", video_meta_json: JSON.stringify({ tier: "t4" }), script_json: "{}" },
        jyt: { job_id: "jyt", status: "scheduled", video_meta_json: JSON.stringify({ tier: "t3" }), script_json: "{}" },
      },
      slots: {
        stt: {
          slot_id: "stt", brand_slug: "b1", platform: "tiktok", format: "video", target_tier: "t4",
          status: "ready", reminder_sent: 0, job_id: "jtt", title: "TT Vid", body_text: "Cap",
          scheduled_utc: new Date(Date.now() - 60_000).toISOString(),
        },
        syt: {
          slot_id: "syt", brand_slug: "b1", platform: "youtube", format: "shorts", target_tier: "t3",
          status: "ready", reminder_sent: 0, job_id: "jyt", title: "YT Vid", body_text: "Title",
          scheduled_utc: new Date(Date.now() - 60_000).toISOString(),
        },
      },
    });
    const env = {
      DB: db, TELEGRAM_BOT_TOKEN: "tok", TELEGRAM_CHAT_ID: "42",
      GH_DISPATCH_TOKEN: "gh", GITHUB_OWNER: "o", GITHUB_REPO: "r",
    };
    await runCalendarReminders(env);
    assert.equal(db._state.slots.get("stt").status, "dispatched");
    assert.equal(db._state.slots.get("syt").status, "dispatched");
    assert.ok(dispatches.some((d) => d.inputs?.job_id === "jtt" && d.inputs?.only === "tiktok"));
    assert.ok(dispatches.some((d) => d.inputs?.job_id === "jyt" && d.inputs?.only === "youtube"));
  } finally {
    globalThis.fetch = origFetch;
  }
});


test("v6.5.5 calendar manual video reminder includes both Master and NoMusic links (including legacy tiktok_file_id)", async () => {
  const origFetch = globalThis.fetch;
  const tgMsgs = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("/sendMessage")) {
      tgMsgs.push(JSON.parse(String(init?.body || "{}")));
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
  };
  try {
    const db = createMockDb({
      settings: { tiktok_publish_mode: "manual", youtube_privacy: "manual" },
      jobs: {
        jv: {
          job_id: "jv", status: "scheduled",
          video_meta_json: JSON.stringify({ tier: "t3", drive_url: "https://drive/master", tiktok_file_id: "LEGACY_CLEAN_ID" }),
          script_json: JSON.stringify({ title: "Dual Link Video" }),
        },
      },
      slots: {
        sv: {
          slot_id: "sv", brand_slug: "b1", platform: "tiktok", format: "video", target_tier: "t3",
          status: "ready", reminder_sent: 0, job_id: "jv", title: "Dual Link Video", body_text: "Cap",
          scheduled_utc: new Date(Date.now() + 2 * 60_000).toISOString(),
        },
      },
    });
    const env = { DB: db, TELEGRAM_BOT_TOKEN: "tok", TELEGRAM_CHAT_ID: "42" };
    await runCalendarReminders(env);
    assert.ok(tgMsgs.length >= 1);
    const txt = String(tgMsgs[0].text || "");
    assert.ok(txt.includes("https://drive/master"));
    assert.ok(txt.includes("https://drive.google.com/file/d/LEGACY_CLEAN_ID/view"));
    assert.ok(txt.includes("voice only, no music") || txt.includes("только озвучка, без музыки"));
  } finally {
    globalThis.fetch = origFetch;
  }
});

import { tavilySearch } from "../src/tavily.js";

test("v6.5.6 tavilySearch does not increment usage on failed HTTP response and buildLimitsReport marks IG Secret", async () => {
  const origFetch = globalThis.fetch;
  let usageWrites = 0;
  const db = {
    prepare(sql) {
      const q = String(sql || "");
      return {
        bind() { return this; },
        async first() { return null; },
        async all() { return { results: [] }; },
        async run() {
          if (/INSERT INTO settings/i.test(q)) usageWrites++;
          return { meta: { changes: 1 } };
        },
      };
    },
  };
  try {
    globalThis.fetch = async () => new Response("err", { status: 500 });
    const failRes = await tavilySearch({ DB: db, TAVILY_API_KEY: "k" }, "psychology trends");
    assert.equal(failRes.ok, false);
    assert.equal(usageWrites, 0);

    globalThis.fetch = async () => new Response(JSON.stringify({ results: [{ title: "Ok", url: "https://example.com", content: "c" }] }), { status: 200 });
    const okRes = await tavilySearch({ DB: db, TAVILY_API_KEY: "k" }, "psychology trends");
    assert.equal(okRes.ok, true);
    assert.equal(usageWrites, 1);

    const limText = await buildLimitsReport({ DB: db, INSTAGRAM_ACCESS_TOKEN: "ig_secret_tok" });
    assert.ok(limText.includes("Secret active"));
  } finally {
    globalThis.fetch = origFetch;
  }
});

import { t as i18nT, langPromptName, getAllLocaleList } from "../src/i18n.js";
import { getMainReplyKeyboard, getBotMenuCommands } from "../src/telegram.js";
import { formatSignalCardHtml } from "../src/signals.js";

test("v6.6.0 Worker i18n locales & zero Cyrillic in 12 core Worker modules", () => {
  const cleanModules = [
    "uk_purity.js", "tavily.js", "i18n.js", "telegram.js", "x.js",
    "instagram.js", "threads.js", "tiktok.js", "brands.js",
    "queue.js", "signals.js", "reports.js",
    "pitch.js", "competitors.js", "index.js",
    "vault.js", "analytics.js", "calendar.js",
  ];
  for (const fname of cleanModules) {
    const src = fs.readFileSync(new URL(`../src/${fname}`, import.meta.url), "utf8");
    const m = src.match(/[\u0400-\u04FF]+/);
    assert.equal(m, null, `Unexpected Cyrillic in worker/src/${fname}: ${m ? m[0] : ""}`);
  }
  assert.equal(langPromptName("en"), "English");
  assert.equal(langPromptName("uk"), "Ukrainian");
  assert.equal(langPromptName("ru"), "Russian");
  assert.ok(i18nT("en", "br_switched", { name: "Demo", slug: "demo" }).includes("Demo (demo)"));
  assert.notEqual(i18nT("en", "q_week1"), i18nT("uk", "q_week1"));
  assert.notEqual(i18nT("en", "q_week1"), i18nT("ru", "q_week1"));
  for (const lang of ["en", "ru", "uk"]) {
    const keyboard = getMainReplyKeyboard(lang).keyboard;
    assert.equal(keyboard.length, 3);
    assert.deepEqual(keyboard[0].map(button => button.text), ["idx_btn_calendar", "kb_analytics"].map(key => i18nT(lang, key)));
  }
  assert.equal(getBotMenuCommands("uk").length, 8);
  assert.ok(getAllLocaleList("stop_words").length >= 40);
  const sigEn = formatSignalCardHtml("j1", "demo", { title: "Hook", hook: "Test" }, 0, 3, "en");
  const sigUk = formatSignalCardHtml("j1", "demo", { title: "Hook", hook: "Test" }, 0, 3, "uk");
  assert.ok(sigEn.includes("Signal 1/3"));
  assert.notEqual(sigEn, sigUk);
});

test("v6.6.5: X is enforced as 1-post/day in isMainFeedSlot & IG auto-post reports missing assets", async () => {
  const { isMainFeedSlot } = await import("../src/calendar.js");
  assert.equal(isMainFeedSlot("x", "text"), true);
  assert.equal(isMainFeedSlot("x", "image"), true);
  assert.equal(isMainFeedSlot("x", "video"), true);
  assert.equal(isMainFeedSlot("x", "thread"), true);
  assert.equal(isMainFeedSlot("instagram", "stories"), false);
  const { readFileSync } = await import("node:fs");
  const calSrc = calendarSource();
  assert.ok(calSrc.includes("cal_fail_ig_car_url"));
});

test("v6.7.0: slot_id dispatch, clampYtTitle, L1 separation, localized checklists & cal_pub_now TT/YT", async () => {
  const { clampYtTitle } = await import("../src/calendar.js");
  const { isLongFormL1 } = await import("../src/analytics.js");
  const en = (await import("../src/locales/en.js")).default;
  const ru = (await import("../src/locales/ru.js")).default;
  const uk = (await import("../src/locales/uk.js")).default;

  const longTitle = "Very long YouTube Shorts title that exceeds one hundred characters easily when combined with hashtags and extra words for testing truncation";
  const clamped = clampYtTitle(longTitle, 100, true);
  assert.ok(clamped.length <= 100, `Expected <=100 chars, got ${clamped.length}`);
  assert.ok(clamped.endsWith("#shorts"), `Expected #shorts suffix: ${clamped}`);
  assert.equal(clampYtTitle("Short title #shorts", 100, true), "Short title #shorts");

  assert.equal(isLongFormL1({ platform: "youtube", duration_sec: 197, url: "https://www.youtube.com/watch?v=abc" }), true);
  assert.equal(isLongFormL1({ platform: "youtube", duration_sec: 18, url: "https://www.youtube.com/shorts/xyz" }), false);
  assert.equal(isLongFormL1({ platform: "tiktok", duration_sec: 220, tier: "t5" }), false);
  assert.equal(isLongFormL1({ platform: "youtube", duration_sec: 90, tier: "l1" }), true);

  const { readFileSync } = await import("node:fs");
  const calSrc = calendarSource();
  const slotIdCount = (calSrc.match(/slot_id:\s*s\.slot_id/g) || []).length;
  assert.ok(slotIdCount >= 7, `Expected >=7 slot_id dispatches in calendar.js, got ${slotIdCount}`);
  assert.ok(calSrc.includes("cal_btn_retry_pub"));
  assert.ok(calSrc.includes("cal_chk_yt_sh_s1"));
  assert.ok(!calSrc.includes("→ Download 9:16 PNG → YouTube"), "Hardcoded English checklist must be localized");

  for (const k of ["cal_fail_ig_car_url", "cal_chk_yt_sh_s1", "cal_btn_retry_pub", "an_yt_l1_hdr"]) {
    assert.ok(en[k] && ru[k] && uk[k], `Missing locale key ${k}`);
  }
});

test("v6.7.1: morning briefing 24h published counter uses calendar_slots & Trend Scout follows ui_lang", async () => {
  const { buildMorningPage } = await import("../src/reports.js");
  const { readFileSync } = await import("node:fs");
  const calSrc = calendarSource();
  assert.ok(!calSrc.includes("1-2 concise Russian sentences"), "runMorningTrendScout must not hardcode Russian");
  assert.ok(calSrc.includes("const scoutRepLang = langPromptName(scoutUiLang)"));

  const fakeEnv = {
    DB: {
      prepare(sql) {
        return {
          bind() { return this; },
          async first() {
            if (sql.includes("key = 'ui_lang'")) return { value: "uk" };
            if (sql.includes("key = 'active_brand'")) return { value: "brand-demo" };
            if (sql.includes("FROM calendar_slots WHERE status = 'published'")) return { cnt: 6 };
            if (sql.includes("status = 'vaulted'")) return { cnt: 1 };
            if (sql.includes("status = 'idea'")) return { cnt: 12 };
            if (sql.includes("SUM(views)")) return { vids: 100, v: 50000, l: 1000 };
            if (sql.includes("ORDER BY views DESC LIMIT 1")) return { title: "Demo Top", views: 10000 };
            return null;
          },
          async all() {
            if (sql.includes("GROUP BY status")) return { results: [] };
            return { results: [] };
          },
        };
      },
    },
  };
  const out = await buildMorningPage(fakeEnv, {
    ok: true,
    trend_summary: "У тренді короткі побутові сцени про особисті межі.",
    ideas: [{ title: "Тестова ідея" }],
  });
  assert.ok(out.includes("6"), `Expected 24h published count 6 in briefing:\n${out}`);
  assert.ok(out.includes("У тренді короткі побутові сцени"), "Expected localized trend_summary in briefing");
});

test("v6.7.2: playbook dynamic i18n, anti-dup openings & cal_pick_vid media_missing/receipt guard", async () => {
  const { readFileSync } = await import("node:fs");
  const calSrc = calendarSource();
  assert.ok(!calSrc.includes("(in Russian,"), "runWeeklyPlaybookUpdate must not hardcode Russian");
  assert.ok(!calSrc.includes("2 concise Russian sentences"), "playbook summary must use pbRepLang");
  assert.ok(calSrc.includes("recentPlatOpenings"));
  assert.ok(calSrc.includes("isDupAuto"));
  assert.ok(calSrc.includes("m.media_missing || m.broken_link"));
  assert.ok(calSrc.includes("hasExternalReceiptForPlat"));
});

test("v6.7.3: IG AI label + cover/thumb_offset fallback, conditional YT checklist & X uniform address", async () => {
  const { readFileSync } = await import("node:fs");
  const igSrc = readFileSync(new URL("../src/instagram.js", import.meta.url), "utf8");
  const calSrc = calendarSource();
  assert.ok(igSrc.includes('params.set("is_ai_generated", "true")'));
  assert.ok(igSrc.includes('params.delete("is_ai_generated")'));
  assert.ok(igSrc.includes('params.set("thumb_offset"'));
  assert.ok(igSrc.includes('params.set("cover_url"'));
  assert.ok(calSrc.includes("hasFirstCmt"));
  assert.ok(calSrc.includes("informal singular you across BOTH the main post and extra_text"));
});

test("v6.7.4: Calendar 2.3 (TG 7/7 + L1 crosspost, Threads 11:30 & 20:30 both materialized, X pure text, human tone)", async () => {
  const { readFileSync } = await import("node:fs");
  const calSrc = calendarSource();
  assert.ok(calSrc.includes("const TEMPLATE_VERSION = 10;"));
  assert.ok(calSrc.includes("sameDayTplCount"));
  assert.ok(calSrc.includes("igAnchorRef"));
  assert.ok(calSrc.includes("yt_l1_crosspost"));
  assert.ok(calSrc.includes("STRICTLY 80-240 characters"));
  // Verify template block has 7 telegram/post, 14 threads/text, 7 x/text, and 0 manual stories
  const tplMatch = calSrc.match(/const DEFAULT_TEMPLATE = \[([\s\S]*?)\n\];/);
  assert.ok(tplMatch, "DEFAULT_TEMPLATE block must exist");
  const tplBody = tplMatch[1];
  assert.equal((tplBody.match(/platform:\s*"telegram",\s*format:\s*"post"/g) || []).length, 7);
  assert.equal((tplBody.match(/platform:\s*"threads",\s*format:\s*"text"/g) || []).length, 14);
  assert.equal((tplBody.match(/platform:\s*"x",\s*format:\s*"text"/g) || []).length, 7);
  assert.equal((tplBody.match(/format:\s*"stories"/g) || []).length, 0);
  assert.equal((tplBody.match(/platform:\s*"x",\s*format:\s*"(image|video)"/g) || []).length, 0);

  // Behavioral check: syncCalendarWindow materializes BOTH 11:30 and 20:30 threads/text on the same day
  const { syncCalendarWindow } = await import("../src/calendar.js");
  const inserted = [];
  const fakeEnv = {
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              sql,
              args,
              async run() { return { meta: { changes: 0 } }; },
              async first() {
                if (/FROM settings WHERE key = 'calendar_tpl_ver_/i.test(sql)) return { value: "10" };
                return null;
              },
              async all() { return { results: [] }; },
            };
          },
          async run() { return { meta: { changes: 0 } }; },
          async first() { return null; },
          async all() { return { results: [] }; },
        };
      },
      async batch(stmts) {
        for (const st of stmts) {
          if (/INSERT OR IGNORE INTO calendar_slots/i.test(st.sql || "")) {
            inserted.push({ platform: st.args[3], format: st.args[4], tKey: st.args[5] });
          }
        }
        return [];
      },
    },
  };
  await syncCalendarWindow(fakeEnv, "test-brand-v674", { force: true, skipLegacyMigrate: true });
  const thSlots = inserted.filter((x) => x.platform === "threads" && x.format === "text");
  const amCount = thSlots.filter((x) => String(x.tKey).endsWith("|11:30")).length;
  const pmCount = thSlots.filter((x) => String(x.tKey).endsWith("|20:30")).length;
  assert.ok(amCount >= 6 && pmCount >= 6, `Expected both 11:30 (${amCount}) and 20:30 (${pmCount}) Threads slots across 7d window`);
  const tgSlots = inserted.filter((x) => x.platform === "telegram" && x.format === "post");
  assert.ok(tgSlots.length >= 6, `Expected daily Telegram posts (${tgSlots.length})`);
});


function calendarSource() {
  const folder = new URL("../src/calendar/", import.meta.url);
  return fs.readdirSync(folder).filter(name => name.endsWith(".js")).sort()
    .map(name => fs.readFileSync(new URL(name, folder), "utf8")).join("\n");
}

import "./production.test.mjs";
import "./delivery.test.mjs";
import "./preflight.test.mjs";
import "./remoteChecks.test.mjs";
