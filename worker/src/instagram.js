import { caption as nativeCopy } from "./captions.js";
/**
 * MediaLoop OS — Instagram Platform API ($0 Insights + Publishing)
 * Supports BOTH:
 * 1) Instagram API with Unified Login (2026 default: graph.facebook.com/v27.0, System User token)
 * 2) Legacy Instagram API with Instagram Login (graph.instagram.com/v22.0, IGAA token)
 * Security: token is read strictly from Cloudflare Worker Secret `env.INSTAGRAM_ACCESS_TOKEN`
 * (never accepted via Telegram chat and never stored in D1).
 */

import { getActiveBrand } from "./brands.js";
import { upsertAnalytics } from "./analytics.js";

const IG_UNIFIED_BASE = "https://graph.facebook.com/v27.0";
const IG_LEGACY_BASE = "https://graph.instagram.com/v22.0";

function formatMetaError(data, fallback) {
  const err = data?.error;
  if (!err || typeof err !== "object") return String(fallback || "Instagram API error");
  const parts = [];
  if (err.message) parts.push(String(err.message));
  const codes = [];
  if (err.code !== undefined && err.code !== null) codes.push(`code=${err.code}`);
  if (err.error_subcode !== undefined && err.error_subcode !== null) codes.push(`subcode=${err.error_subcode}`);
  if (codes.length) parts.push(`(${codes.join(", ")})`);
  if (err.error_user_msg) parts.push(String(err.error_user_msg));
  return parts.join(" ").trim() || String(fallback || "Instagram API error");
}

export async function getInstagramConfig(env, brandSlug) {
  const envToken = String(env.INSTAGRAM_ACCESS_TOKEN || "").trim();
  if (!envToken) return null;

  const slug = String(brandSlug || "").trim();
  let meta = {};
  try {
    if (slug) {
      const mRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
        .bind(`ig_meta_${slug}`)
        .first();
      if (mRow?.value) meta = JSON.parse(mRow.value);
    }
  } catch {}

  return {
    access_token: envToken,
    api_mode: meta.api_mode || "",
    user_id: meta.user_id || "",
    username: meta.username || "",
    account_type: meta.account_type || "",
    from_env: true,
  };
}

export async function getInstagramStats(env, brandSlug) {
  try {
    const slug = String(brandSlug || "").trim();
    if (!slug) return null;
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
      .bind(`ig_stats_${slug}`)
      .first();
    return row?.value ? JSON.parse(row.value) : null;
  } catch {
    return null;
  }
}

async function saveInstagramMeta(env, brandSlug, cfg) {
  // Store ONLY non-secret metadata in D1; token remains exclusively in Cloudflare Worker Secrets
  const meta = {
    api_mode: cfg.api_mode || "",
    user_id: cfg.user_id || "",
    username: cfg.username || "",
    account_type: cfg.account_type || "",
  };
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(`ig_meta_${brandSlug}`, JSON.stringify(meta)).run();
}

async function resolveInstagramAccount(token) {
  const t = String(token || "").trim();
  const errors = [];

  // 1) Try Unified Login (graph.facebook.com/v27.0/me/assigned_instagram_accounts)
  if (!t.startsWith("IG")) {
    try {
      const res = await fetch(
        `${IG_UNIFIED_BASE}/me/assigned_instagram_accounts?fields=id,username,followers_count,media_count&access_token=${encodeURIComponent(t)}`
      );
      const data = await res.json().catch(() => ({}));
      const first = Array.isArray(data?.data) ? data.data[0] : null;
      if (res.ok && first?.id) {
        let profile = first;
        if (!profile.username || profile.followers_count === undefined) {
          const pRes = await fetch(
            `${IG_UNIFIED_BASE}/${encodeURIComponent(first.id)}?fields=id,username,followers_count,media_count&access_token=${encodeURIComponent(t)}`
          );
          const pData = await pRes.json().catch(() => ({}));
          if (pRes.ok && pData?.id) profile = { ...profile, ...pData };
        }
        return {
          ok: true,
          api_mode: "unified",
          api_base: IG_UNIFIED_BASE,
          user_id: String(profile.id),
          username: String(profile.username || "").replace(/^@+/, ""),
          followers_count: Number(profile.followers_count || 0),
          media_count: Number(profile.media_count || 0),
          account_type: "unified",
        };
      }
      if (data?.error?.message) errors.push(`Unified: ${formatMetaError(data)}`);
    } catch (e) {
      errors.push(`Unified: ${String(e)}`);
    }

    // 1b) Fallback: Facebook Page-linked IG business account
    try {
      const res = await fetch(
        `${IG_UNIFIED_BASE}/me/accounts?fields=instagram_business_account{id,username,followers_count,media_count}&access_token=${encodeURIComponent(t)}`
      );
      const data = await res.json().catch(() => ({}));
      const igAcc = (data?.data || []).map((p) => p?.instagram_business_account).find((x) => x?.id);
      if (res.ok && igAcc?.id) {
        return {
          ok: true,
          api_mode: "unified",
          api_base: IG_UNIFIED_BASE,
          user_id: String(igAcc.id),
          username: String(igAcc.username || "").replace(/^@+/, ""),
          followers_count: Number(igAcc.followers_count || 0),
          media_count: Number(igAcc.media_count || 0),
          account_type: "business",
        };
      }
    } catch {}
  }

  // 2) Try Legacy Instagram Login (graph.instagram.com/v22.0/me)
  try {
    const res = await fetch(
      `${IG_LEGACY_BASE}/me?fields=user_id,username,account_type,followers_count,media_count&access_token=${encodeURIComponent(t)}`
    );
    const data = await res.json().catch(() => ({}));
    if (res.ok && !data?.error && (data?.username || data?.user_id || data?.id)) {
      return {
        ok: true,
        api_mode: "legacy",
        api_base: IG_LEGACY_BASE,
        user_id: String(data.user_id || data.id || ""),
        username: String(data.username || "").replace(/^@+/, ""),
        followers_count: Number(data.followers_count || 0),
        media_count: Number(data.media_count || 0),
        account_type: String(data.account_type || "pro"),
      };
    }
    if (data?.error?.message) errors.push(`IG Login: ${formatMetaError(data)}`);
  } catch (e) {
    errors.push(`IG Login: ${String(e)}`);
  }

  return { ok: false, error: errors.join(" | ") || "Could not resolve Instagram account from token" };
}

async function fetchMediaInsights(apiBase, mediaId, token) {
  const tryMetrics = ["views,reach,saved,shares", "reach,saved,shares"];
  for (const metrics of tryMetrics) {
    try {
      const url = `${apiBase}/${encodeURIComponent(mediaId)}/insights?metric=${metrics}&access_token=${encodeURIComponent(token)}`;
      const res = await fetch(url);
      if (!res.ok) continue;
      const data = await res.json().catch(() => ({}));
      if (!Array.isArray(data?.data) || !data.data.length) continue;
      const out = { views: 0, reach: 0, saved: 0, shares: 0 };
      for (const item of data?.data || []) {
        const name = String(item?.name || "");
        const val = Number(item?.values?.[0]?.value ?? item?.total_value?.value ?? 0);
        if (name in out) out[name] = val;
      }
      return out;
    } catch {}
  }
  return { unavailable: true };
}

export async function syncInstagramAnalytics(env, brandSlug) {
  const slug = String(brandSlug || "").trim() || (await getActiveBrand(env));
  let cfg = await getInstagramConfig(env, slug);
  if (!cfg?.access_token) {
    return { ok: false, reason: "no_token" };
  }

  if (!cfg.api_mode || !cfg.user_id) {
    const resolved = await resolveInstagramAccount(cfg.access_token);
    if (!resolved.ok) {
      return { ok: false, reason: resolved.error || "resolve_failed" };
    }
    cfg = {
      ...cfg,
      api_mode: resolved.api_mode,
      user_id: resolved.user_id,
      username: resolved.username || resolved.user_id,
      account_type: resolved.account_type,
    };
    await saveInstagramMeta(env, slug, cfg);
  }

  const token = cfg.access_token;
  const apiBase = cfg.api_mode === "unified" ? IG_UNIFIED_BASE : IG_LEGACY_BASE;
  const profileTarget = cfg.api_mode === "unified" && cfg.user_id ? encodeURIComponent(cfg.user_id) : "me";
  const profileFields = cfg.api_mode === "unified"
    ? "id,username,followers_count,media_count"
    : "user_id,username,account_type,followers_count,media_count";

  const meRes = await fetch(`${apiBase}/${profileTarget}?fields=${profileFields}&access_token=${encodeURIComponent(token)}`);
  const meData = await meRes.json().catch(() => ({}));
  if (!meRes.ok || meData?.error || !(meData.id || meData.user_id)) {
    return { ok: false, reason: formatMetaError(meData, `HTTP ${meRes.status}`) };
  }

  const username = String(meData.username || cfg.username || "").replace(/^@+/, "");
  const userId = String(meData.user_id || meData.id || cfg.user_id || "");
  const followers = Number(meData.followers_count || 0);
  const mediaCount = Number(meData.media_count || 0);
  const accountType = String(meData.account_type || cfg.account_type || "");

  const mediaUrl = `${apiBase}/${profileTarget}/media?fields=id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count&limit=15&access_token=${encodeURIComponent(token)}`;
  const mediaRes = await fetch(mediaUrl);
  const mediaJson = await mediaRes.json().catch(() => ({}));
  if (!mediaRes.ok || mediaJson?.error || (!Array.isArray(mediaJson?.data) && mediaJson?.meta?.result_count !== 0)) {
    return { ok: false, reason: "posts_unavailable_" + mediaRes.status };
  }
  const items = Array.isArray(mediaJson?.data) ? mediaJson.data : [];

  const videos = [];
  let missingInsights = 0;
  for (const m of items.slice(0, 12)) {
    if (!m?.id) return { ok: false, reason: "invalid_media" };
    const ins = await fetchMediaInsights(apiBase, m.id, token);
    if (ins.unavailable) missingInsights++;
    const caption = String(m.caption || "").replace(/\s+/g, " ").trim();
    const kind = String(m.media_product_type || m.media_type || "POST").toUpperCase();
    const title = (caption || `Instagram ${kind} #${String(m.id).slice(-5)}`).slice(0, 90);
    videos.push({
      platform: "instagram",
      video_id: `ig_${m.id}`,
      title,
      url: String(m.permalink || ""),
      views: ins.views || 0,
      likes: Number(m.like_count || 0),
      comments: Number(m.comments_count || 0),
      shares: Number(ins.shares || 0),
      saves: Number(ins.saved || 0),
      reach: Number(ins.reach || 0),
      published_at: m.timestamp || null,
      source: "ig_graph",
    });
  }

  if (videos.length) {
    await upsertAnalytics(env, { brand_slug: slug, videos });
  }

  const statsObj = {
    user_id: userId,
    username,
    account_type: accountType,
    followers,
    media_count: mediaCount,
    posts_synced: videos.length,
    partial: missingInsights > 0 || (!videos.length && mediaCount > 0),
    updated_at: new Date().toISOString(),
  };

  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(`ig_stats_${slug}`, JSON.stringify(statsObj)).run();

  if (username !== cfg.username || userId !== cfg.user_id || accountType !== cfg.account_type) {
    await saveInstagramMeta(env, slug, { ...cfg, user_id: userId, username, account_type: accountType });
  }

  return { ok: true, ...statsObj };
}

async function _ensureIgReadyConfig(env, brandSlug) {
  let cfg = await getInstagramConfig(env, brandSlug);
  if (!cfg?.access_token) {
    return { ok: false, error: "Instagram is not connected (add INSTAGRAM_ACCESS_TOKEN in Cloudflare Secrets)" };
  }
  if (!cfg.user_id || !cfg.api_mode) {
    const resolved = await resolveInstagramAccount(cfg.access_token);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    cfg = { ...cfg, api_mode: resolved.api_mode, user_id: resolved.user_id, username: resolved.username };
    await saveInstagramMeta(env, brandSlug, cfg);
  }
  return {
    ok: true,
    cfg,
    apiBase: cfg.api_mode === "unified" ? IG_UNIFIED_BASE : IG_LEGACY_BASE,
  };
}

export async function finishInstagramContainer(env, brandSlug, containerId) {
  const cid = String(containerId || "").trim();
  if (!cid) return { ok: false, error: "missing container_id" };
  const ready = await _ensureIgReadyConfig(env, brandSlug);
  if (!ready.ok) return ready;
  const { cfg, apiBase } = ready;

  const stRes = await fetch(
    `${apiBase}/${encodeURIComponent(cid)}?fields=status_code,status&access_token=${encodeURIComponent(cfg.access_token)}`
  );
  const stData = await stRes.json().catch(() => ({}));
  const statusCode = String(stData?.status_code || "").toUpperCase();
  if (statusCode === "ERROR" || statusCode === "EXPIRED") {
    return { ok: false, error: `IG container ${statusCode}${stData?.status ? `: ${stData.status}` : ""}` };
  }
  if (statusCode && statusCode !== "FINISHED") {
    return { ok: true, pending: true, status: statusCode, container_id: cid };
  }

  const pubParams = new URLSearchParams({
    creation_id: cid,
    access_token: cfg.access_token,
  });
  const pubRes = await fetch(`${apiBase}/${encodeURIComponent(cfg.user_id)}/media_publish`, {
    method: "POST",
    body: pubParams,
  });
  const pubData = await pubRes.json().catch(() => ({}));
  if (!pubRes.ok || !pubData?.id) {
    return { ok: false, uncertain: pubRes.ok || pubRes.status===408 || pubRes.status>=500, error: formatMetaError(pubData, `publish HTTP ${pubRes.status}`) };
  }
  return { ok: true, published: true, media_id: pubData.id };
}

export async function publishInstagramMedia(
  env,
  brandSlug,
  { format = "reels", mediaUrl = "", mediaUrls = [], caption = "", isVideo = false, asyncContainer = false, isAiGenerated = false, coverUrl = "", thumbOffset = null } = {}
) {
  const ready = await _ensureIgReadyConfig(env, brandSlug);
  if (!ready.ok) return ready;
  const { cfg, apiBase } = ready;

  const fmt = String(format || "reels").toLowerCase();
  const validUrls = (Array.isArray(mediaUrls) ? mediaUrls : [])
    .map((u) => String(u || "").trim())
    .filter((u) => /^https:\/\//i.test(u))
    .slice(0, 10);
  const singleUrl = /^https:\/\//i.test(String(mediaUrl || "").trim()) ? String(mediaUrl).trim() : "";

  let containerId = "";

  if (fmt === "carousel") {
    if (validUrls.length < 2) {
      return { ok: false, error: "Instagram carousel requires at least 2 public HTTPS slides" };
    }
    const childIds = [];
    for (const imgU of validUrls) {
      const cParams = new URLSearchParams({
        image_url: imgU,
        is_carousel_item: "true",
        access_token: cfg.access_token,
      });
      const cRes = await fetch(`${apiBase}/${encodeURIComponent(cfg.user_id)}/media`, {
        method: "POST",
        body: cParams,
      });
      const cData = await cRes.json().catch(() => ({}));
      if (!cRes.ok || !cData?.id) {
        return { ok: false, error: formatMetaError(cData, `carousel item HTTP ${cRes.status}`) };
      }
      childIds.push(String(cData.id));
    }
    await new Promise((r) => setTimeout(r, 2000));
    const parentParams = new URLSearchParams({
      media_type: "CAROUSEL",
      children: childIds.join(","),
      access_token: cfg.access_token,
    });
    if (caption) parentParams.set("caption", nativeCopy("instagram",fmt,caption));
    const pRes = await fetch(`${apiBase}/${encodeURIComponent(cfg.user_id)}/media`, {
      method: "POST",
      body: parentParams,
    });
    const pData = await pRes.json().catch(() => ({}));
    if (!pRes.ok || !pData?.id) {
      return { ok: false, error: formatMetaError(pData, `carousel container HTTP ${pRes.status}`) };
    }
    containerId = String(pData.id);
  } else {
    const targetUrl = singleUrl || validUrls[0] || "";
    if (!targetUrl) {
      return { ok: false, error: "Direct public HTTPS media URL required for IG API" };
    }
    const params = new URLSearchParams({ access_token: cfg.access_token });
    if (caption && fmt !== "stories") params.set("caption", nativeCopy("instagram",fmt,caption));
    const treatAsVideo = isVideo || /\.(mp4|mov)(\?|$)/i.test(targetUrl);
    if (fmt === "reels") {
      params.set("media_type", "REELS");
      params.set("video_url", targetUrl);
      params.set("share_to_feed", "true");
      const cleanCover = /^https:\/\//i.test(String(coverUrl || "").trim()) ? String(coverUrl).trim() : "";
      if (cleanCover) {
        params.set("cover_url", cleanCover);
      } else if (thumbOffset !== null && thumbOffset !== undefined && Number.isFinite(Number(thumbOffset)) && Number(thumbOffset) >= 0) {
        params.set("thumb_offset", String(Math.round(Number(thumbOffset))));
      }
    } else if (fmt === "stories") {
      params.set("media_type", "STORIES");
      if (treatAsVideo) params.set("video_url", targetUrl);
      else params.set("image_url", targetUrl);
    } else {
      params.set("image_url", targetUrl);
    }
    if (isAiGenerated) {
      params.set("is_ai_generated", "true");
    }
    let createRes = await fetch(`${apiBase}/${encodeURIComponent(cfg.user_id)}/media`, {
      method: "POST",
      body: params,
    });
    let createData = await createRes.json().catch(() => ({}));
    if ((!createRes.ok || !createData?.id) && isAiGenerated) {
      // Safe fallback: if Meta rejects is_ai_generated on this endpoint/app, retry without breaking publish
      params.delete("is_ai_generated");
      createRes = await fetch(`${apiBase}/${encodeURIComponent(cfg.user_id)}/media`, {
        method: "POST",
        body: params,
      });
      createData = await createRes.json().catch(() => ({}));
    }
    if (!createRes.ok || !createData?.id) {
      return { ok: false, error: formatMetaError(createData, `container HTTP ${createRes.status}`) };
    }
    containerId = String(createData.id);
  }

  const maxPolls = asyncContainer ? 2 : 6;
  let lastStatus = "";
  for (let i = 0; i < maxPolls; i++) {
    const stRes = await fetch(
      `${apiBase}/${encodeURIComponent(containerId)}?fields=status_code,status&access_token=${encodeURIComponent(cfg.access_token)}`
    );
    const stData = await stRes.json().catch(() => ({}));
    lastStatus = String(stData?.status_code || "").toUpperCase();
    if (lastStatus === "FINISHED") break;
    if (lastStatus === "ERROR" || lastStatus === "EXPIRED") {
      return { ok: false, error: `IG container ${lastStatus}${stData?.status ? `: ${stData.status}` : ""}` };
    }
    await new Promise((r) => setTimeout(r, 2200));
  }
  if (lastStatus && lastStatus !== "FINISHED") {
    if (asyncContainer) {
      return { ok: true, pending: true, status: lastStatus, container_id: containerId };
    }
    return { ok: false, error: `IG container not ready: ${lastStatus}` };
  }

  const pubParams = new URLSearchParams({
    creation_id: containerId,
    access_token: cfg.access_token,
  });
  const pubRes = await fetch(`${apiBase}/${encodeURIComponent(cfg.user_id)}/media_publish`, {
    method: "POST",
    body: pubParams,
  });
  const pubData = await pubRes.json().catch(() => ({}));
  if (!pubRes.ok || !pubData?.id) {
    return { ok: false, uncertain: pubRes.ok || pubRes.status===408 || pubRes.status>=500, error: formatMetaError(pubData, `publish HTTP ${pubRes.status}`) };
  }
  return { ok: true, published: true, media_id: pubData.id, media_type: fmt.toUpperCase() };
}
