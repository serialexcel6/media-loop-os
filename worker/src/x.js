/**
 * MediaLoop OS — X API v2 Analytics Connector (api.x.com/2)
 * Security: reads token strictly from Cloudflare Worker Secret `env.X_BEARER_TOKEN`
 * (and optional plain variable `env.X_USERNAME` without @).
 * Budget-conscious: fetches max_results=10 tweets per sync to keep pay-per-use credits minimal.
 */

import { getActiveBrand } from "./brands.js";
import { upsertAnalytics } from "./analytics.js";

const X_API_BASE = "https://api.x.com/2";

export async function getXConfig(env, brandSlug) {
  const token = String(env.X_BEARER_TOKEN || "").trim();
  if (!token) return null;
  const slug = String(brandSlug || "").trim();
  let meta = {};
  try {
    if (slug) {
      const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
        .bind(`x_meta_${slug}`)
        .first();
      if (row?.value) meta = JSON.parse(row.value);
    }
  } catch {}
  const envUser = String(env.X_USERNAME || "").replace(/^@+/, "").trim();
  return {
    bearer_token: token,
    user_id: meta.user_id || "",
    username: envUser || meta.username || "",
    from_env: true,
  };
}

export async function getXStats(env, brandSlug) {
  try {
    const slug = String(brandSlug || "").trim();
    if (!slug) return null;
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
      .bind(`x_stats_${slug}`)
      .first();
    return row?.value ? JSON.parse(row.value) : null;
  } catch {
    return null;
  }
}

export async function syncXAnalytics(env, brandSlug) {
  const slug = String(brandSlug || "").trim() || (await getActiveBrand(env));
  const cfg = await getXConfig(env, slug);
  if (!cfg?.bearer_token) {
    return { ok: false, reason: "no_token" };
  }

  const headers = {
    Authorization: `Bearer ${cfg.bearer_token}`,
    Accept: "application/json",
  };

  let userData = null;
  if (cfg.username) {
    const uRes = await fetch(
      `${X_API_BASE}/users/by/username/${encodeURIComponent(cfg.username)}?user.fields=public_metrics,username,name`,
      { headers }
    );
    const uJson = await uRes.json().catch(() => ({}));
    if (!uRes.ok || !uJson?.data?.id) {
      return { ok: false, reason: String(uJson?.detail || uJson?.title || `HTTP ${uRes.status}`) };
    }
    userData = uJson.data;
  } else {
    const meRes = await fetch(`${X_API_BASE}/users/me?user.fields=public_metrics,username,name`, { headers });
    const meJson = await meRes.json().catch(() => ({}));
    if (!meRes.ok || !meJson?.data?.id) {
      return {
        ok: false,
        reason: String(meJson?.detail || "Add X_USERNAME in Cloudflare variables (or use a User Token)"),
      };
    }
    userData = meJson.data;
  }

  const userId = String(userData.id);
  const username = String(userData.username || cfg.username || "").replace(/^@+/, "");
  const followers = Number(userData?.public_metrics?.followers_count || 0);

  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(`x_meta_${slug}`, JSON.stringify({ user_id: userId, username })).run();

  const tRes = await fetch(
    `${X_API_BASE}/users/${encodeURIComponent(userId)}/tweets?max_results=10&exclude=retweets&tweet.fields=created_at,public_metrics`,
    { headers }
  );
  const tJson = await tRes.json().catch(() => ({}));
  if (!tRes.ok || tJson?.error || (!Array.isArray(tJson?.data) && tJson?.meta?.result_count !== 0)) {
    return { ok: false, reason: "posts_unavailable_" + tRes.status };
  }
  const tweets = Array.isArray(tJson?.data) ? tJson.data : [];

  const videos = tweets.map((tw) => {
    const pm = tw.public_metrics || {};
    const cleanText = String(tw.text || "").replace(/\s+/g, " ").trim();
    return {
      platform: "x",
      video_id: `x_${tw.id}`,
      title: (cleanText || `X post #${String(tw.id).slice(-5)}`).slice(0, 90),
      url: username ? `https://x.com/${username}/status/${tw.id}` : "",
      views: Number(pm.impression_count || 0),
      likes: Number(pm.like_count || 0),
      comments: Number(pm.reply_count || 0),
      shares: Number(pm.retweet_count || 0) + Number(pm.quote_count || 0),
      saves: Number(pm.bookmark_count || 0),
      published_at: tw.created_at || null,
      source: "x_api_v2",
    };
  });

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
  ).bind(`x_stats_${slug}`, JSON.stringify(statsObj)).run();

  return { ok: true, ...statsObj };
}
