/**
 * MediaLoop OS — Meta Threads API ($0 Insights + Text Publishing)
 * Security: reads token strictly from Cloudflare Worker Secret `env.THREADS_ACCESS_TOKEN`.
 * Only non-secret stats/metadata are cached in Cloudflare D1.
 */

import { getActiveBrand } from "./brands.js";
import { upsertAnalytics } from "./analytics.js";

const TH_API_BASE = "https://graph.threads.net/v1.0";

export async function getThreadsConfig(env, brandSlug) {
  const token = String(env.THREADS_ACCESS_TOKEN || "").trim();
  if (!token) return null;
  const slug = String(brandSlug || "").trim();
  let meta = {};
  try {
    if (slug) {
      const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
        .bind(`th_meta_${slug}`)
        .first();
      if (row?.value) meta = JSON.parse(row.value);
    }
  } catch {}
  return {
    access_token: token,
    user_id: meta.user_id || "",
    username: meta.username || "",
    from_env: true,
  };
}

export async function getThreadsStats(env, brandSlug) {
  try {
    const slug = String(brandSlug || "").trim();
    if (!slug) return null;
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
      .bind(`th_stats_${slug}`)
      .first();
    return row?.value ? JSON.parse(row.value) : null;
  } catch {
    return null;
  }
}

async function fetchThreadsPostInsights(postId, token) {
  try {
    const url = `${TH_API_BASE}/${encodeURIComponent(postId)}/insights?metric=views,likes,replies,reposts,quotes&access_token=${encodeURIComponent(token)}`;
    const res = await fetch(url);
    if (!res.ok) return { views: 0, likes: 0, replies: 0, reposts: 0, quotes: 0 };
    const data = await res.json().catch(() => ({}));
    const out = { views: 0, likes: 0, replies: 0, reposts: 0, quotes: 0 };
    for (const item of data?.data || []) {
      const name = String(item?.name || "");
      const val = Number(item?.values?.[0]?.value ?? item?.total_value?.value ?? 0);
      if (name in out) out[name] = val;
    }
    return out;
  } catch {
    return { views: 0, likes: 0, replies: 0, reposts: 0, quotes: 0 };
  }
}

export async function syncThreadsAnalytics(env, brandSlug) {
  const slug = String(brandSlug || "").trim() || (await getActiveBrand(env));
  const cfg = await getThreadsConfig(env, slug);
  if (!cfg?.access_token) {
    return { ok: false, reason: "no_token" };
  }

  const token = cfg.access_token;
  const meRes = await fetch(`${TH_API_BASE}/me?fields=id,username,name&access_token=${encodeURIComponent(token)}`);
  const meData = await meRes.json().catch(() => ({}));
  if (!meRes.ok || meData?.error || !meData?.id) {
    return { ok: false, reason: String(meData?.error?.message || `HTTP ${meRes.status}`) };
  }

  const userId = String(meData.id);
  const username = String(meData.username || cfg.username || "").replace(/^@+/, "");

  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(`th_meta_${slug}`, JSON.stringify({ user_id: userId, username })).run();

  // Account-level followers_count
  let followers = 0;
  try {
    const insRes = await fetch(
      `${TH_API_BASE}/${encodeURIComponent(userId)}/threads_insights?metric=followers_count&access_token=${encodeURIComponent(token)}`
    );
    const insData = await insRes.json().catch(() => ({}));
    for (const item of insData?.data || []) {
      if (item?.name === "followers_count") {
        followers = Number(item?.total_value?.value ?? item?.values?.[0]?.value ?? 0);
      }
    }
  } catch {}

  const postsRes = await fetch(
    `${TH_API_BASE}/${encodeURIComponent(userId)}/threads?fields=id,text,timestamp,media_type,permalink&limit=15&access_token=${encodeURIComponent(token)}`
  );
  const postsJson = await postsRes.json().catch(() => ({}));
  const items = Array.isArray(postsJson?.data) ? postsJson.data : [];

  const videos = [];
  for (const p of items.slice(0, 12)) {
    const ins = await fetchThreadsPostInsights(p.id, token);
    const cleanText = String(p.text || "").replace(/\s+/g, " ").trim();
    const title = (cleanText || `Threads post #${String(p.id).slice(-5)}`).slice(0, 90);
    videos.push({
      platform: "threads",
      video_id: `th_${p.id}`,
      title,
      url: String(p.permalink || ""),
      views: ins.views,
      likes: ins.likes,
      comments: ins.replies,
      shares: ins.reposts + ins.quotes,
      saves: 0,
      published_at: p.timestamp || new Date().toISOString(),
      source: "threads_api",
    });
  }

  if (videos.length) {
    await upsertAnalytics(env, { brand_slug: slug, videos });
  }

  const statsObj = {
    user_id: userId,
    username,
    followers,
    posts_synced: videos.length,
    updated_at: new Date().toISOString(),
  };

  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(`th_stats_${slug}`, JSON.stringify(statsObj)).run();

  return { ok: true, ...statsObj };
}

export async function publishThreadsPost(env, brandSlug, { text = "" }) {
  const cfg = await getThreadsConfig(env, brandSlug);
  if (!cfg?.access_token) {
    return { ok: false, error: "Threads не подключён (Secret THREADS_ACCESS_TOKEN)" };
  }
  const cleanText = String(text || "").trim().slice(0, 500);
  if (!cleanText) return { ok: false, error: "пустой текст поста" };

  let userId = cfg.user_id;
  if (!userId) {
    const meRes = await fetch(`${TH_API_BASE}/me?fields=id&access_token=${encodeURIComponent(cfg.access_token)}`);
    const meData = await meRes.json().catch(() => ({}));
    if (!meRes.ok || !meData?.id) return { ok: false, error: String(meData?.error?.message || "me failed") };
    userId = String(meData.id);
  }

  const createParams = new URLSearchParams({
    media_type: "TEXT",
    text: cleanText,
    access_token: cfg.access_token,
  });
  const cRes = await fetch(`${TH_API_BASE}/${encodeURIComponent(userId)}/threads`, {
    method: "POST",
    body: createParams,
  });
  const cData = await cRes.json().catch(() => ({}));
  if (!cRes.ok || !cData?.id) {
    return { ok: false, error: String(cData?.error?.message || `container HTTP ${cRes.status}`) };
  }

  const pubParams = new URLSearchParams({
    creation_id: cData.id,
    access_token: cfg.access_token,
  });
  const pRes = await fetch(`${TH_API_BASE}/${encodeURIComponent(userId)}/threads_publish`, {
    method: "POST",
    body: pubParams,
  });
  const pData = await pRes.json().catch(() => ({}));
  if (!pRes.ok || !pData?.id) {
    return { ok: false, error: String(pData?.error?.message || `publish HTTP ${pRes.status}`) };
  }
  return { ok: true, post_id: pData.id };
}
