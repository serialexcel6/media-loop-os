import { caption as nativeCopy } from "./captions.js";
/**
 * MediaLoop OS — Meta Threads API ($0 Insights + Publishing + OAuth2 Auto-Refresh)
 * Uses Cloudflare Secrets `THREADS_APP_ID` and `THREADS_APP_SECRET`.
 * One-time browser OAuth via `/auth/threads/start` saves the 60-day token directly
 * into private Cloudflare D1 (never through Telegram chat) and auto-refreshes it
 * every 25 days via `th_refresh_token` on the daily cron.
 */

import { getActiveBrand } from "./brands.js";
import { getWorkerBaseUrl } from "./tiktok.js";
import { escapeHtml, sendText } from "./telegram.js";
import { upsertAnalytics } from "./analytics.js";
import { fmtNum, getUiLang, t } from "./i18n.js";

const TH_API_BASE = "https://graph.threads.net/v1.0";

function clampThreadsText(raw, maxSlots = 500) {
  const str = String(raw || "").trim();
  const enc = new TextEncoder();
  let slots = 0;
  let out = "";
  for (const ch of str) {
    const bLen = enc.encode(ch).length;
    const cost = bLen >= 4 ? bLen : 1; // Threads counts 4-byte emojis by UTF-8 bytes
    if (slots + cost > maxSlots) break;
    out += ch;
    slots += cost;
  }
  return out.trim();
}

async function signThreadsState(env, brandSlug, ts) {
  const secret = String(env.WORKER_API_SECRET || env.TELEGRAM_WEBHOOK_SECRET || env.THREADS_APP_SECRET || "").trim();
  if (!secret) throw new Error("Missing signing secret for Threads OAuth state");
  const data = new TextEncoder().encode(`th:${brandSlug}:${ts}:${secret}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  const hex = Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 24);
  return `${brandSlug}.${ts}.${hex}`;
}

async function verifyThreadsState(env, rawState) {
  const parts = String(rawState || "").split(".");
  if (parts.length !== 3) return null;
  const [brandSlug, tsStr] = parts;
  const ts = Number(tsStr);
  if (!brandSlug || !Number.isFinite(ts)) return null;
  if (Math.abs(Date.now() - ts) > 30 * 60 * 1000) return null;
  let expected;
  try {
    expected = await signThreadsState(env, brandSlug, ts);
  } catch {
    return null;
  }
  if (expected.length !== rawState.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ rawState.charCodeAt(i);
  return diff === 0 ? brandSlug : null;
}

export async function getThreadsConfig(env, brandSlug) {
  const slug = String(brandSlug || "").trim();
  try {
    if (slug) {
      const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
        .bind(`th_oauth_${slug}`)
        .first();
      if (row?.value) {
        const parsed = JSON.parse(row.value);
        if (parsed?.access_token) return parsed;
      }
    }
  } catch {}

  const envToken = String(env.THREADS_ACCESS_TOKEN || "").trim();
  if (!envToken) return null;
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
    access_token: envToken,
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

async function saveThreadsOAuth(env, brandSlug, cfg) {
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(`th_oauth_${brandSlug}`, JSON.stringify(cfg)).run();
}

export async function refreshThreadsTokenIfNeeded(env, brandSlug) {
  const cfg = await getThreadsConfig(env, brandSlug);
  if (!cfg?.access_token || cfg.from_env) return cfg;

  const now = Date.now();
  const lastRefresh = Date.parse(cfg.refreshed_at || cfg.connected_at || 0) || 0;
  const expiresAt = Date.parse(cfg.expires_at || 0) || 0;
  const ageDays = (now - lastRefresh) / (24 * 3600 * 1000);
  const daysLeft = expiresAt > 0 ? (expiresAt - now) / (24 * 3600 * 1000) : 999;

  // Meta requires token to be >= 24h old before refresh; refresh every 25 days (or <=20 days left)
  if (ageDays < 25 && daysLeft > 20) {
    return cfg;
  }

  try {
    const url =
      `https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token` +
      `&access_token=${encodeURIComponent(cfg.access_token)}`;
    const res = await fetch(url);
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.access_token) {
      const expiresSec = Number(data.expires_in || 5184000);
      const updated = {
        ...cfg,
        access_token: data.access_token,
        refreshed_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + expiresSec * 1000).toISOString(),
      };
      await saveThreadsOAuth(env, brandSlug, updated);
      return updated;
    }
    const errMsg = String(data?.error?.message || `HTTP ${res.status}`);
    if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
      const today = new Date().toISOString().slice(0, 10);
      const alertKey = `th_refresh_alert_${brandSlug}`;
      const prev = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`).bind(alertKey).first().catch(() => null);
      if (prev?.value !== today) {
        await env.DB.prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
        ).bind(alertKey, today).run().catch(() => {});
        const uiLang = await getUiLang(env);
        await sendText(
          env.TELEGRAM_BOT_TOKEN,
          String(env.TELEGRAM_CHAT_ID),
          t(uiLang, "th_refresh_warn", { brand: brandSlug, err: errMsg })
        ).catch(() => {});
      }
    }
  } catch {}
  return cfg;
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
  const cfg = await refreshThreadsTokenIfNeeded(env, slug);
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

  if (cfg.from_env) {
    await env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).bind(`th_meta_${slug}`, JSON.stringify({ user_id: userId, username })).run();
  } else if (username !== cfg.username || userId !== cfg.user_id) {
    await saveThreadsOAuth(env, slug, { ...cfg, user_id: userId, username });
  }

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
  if (!postsRes.ok || postsJson?.error || (!Array.isArray(postsJson?.data) && postsJson?.meta?.result_count !== 0)) {
    return { ok: false, reason: "posts_unavailable_" + postsRes.status };
  }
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
      published_at: p.timestamp || null,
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

async function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForThreadsContainer(containerId, accessToken, { maxAttempts = 5, delayMs = 1400 } = {}) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) await sleepMs(delayMs);
    const stRes = await fetch(
      `${TH_API_BASE}/${encodeURIComponent(containerId)}?fields=status,error_message&access_token=${encodeURIComponent(accessToken)}`
    );
    const stData = await stRes.json().catch(() => ({}));
    if (!stRes.ok) {
      // Transient 404/indexing lag on brand-new container: wait and retry
      const msg = String(stData?.error?.message || "");
      if (attempt < maxAttempts - 1 && /does not exist|not found|temporarily/i.test(msg)) {
        continue;
      }
      return { ok: true, status: "UNKNOWN" };
    }
    const status = String(stData?.status || "").toUpperCase();
    if (!status || status === "FINISHED" || status === "PUBLISHED") {
      return { ok: true, status: status || "FINISHED" };
    }
    if (status === "ERROR" || status === "EXPIRED") {
      return { ok: false, error: String(stData?.error_message || `container ${status}`) };
    }
  }
  return { ok: true, status: "IN_PROGRESS_TIMEOUT" };
}

export async function publishThreadsPost(env, brandSlug, { text = "", imageUrl = "", imageUrls = [] } = {}) {
  const cfg = await refreshThreadsTokenIfNeeded(env, brandSlug);
  if (!cfg?.access_token) {
    return { ok: false, error: "Threads is not connected (/auth/threads/start)" };
  }
  const cleanText = clampThreadsText(nativeCopy("threads","text",text), 500);
  const validUrls = (Array.isArray(imageUrls) ? imageUrls : [])
    .map((u) => String(u || "").trim())
    .filter((u) => /^https:\/\//i.test(u))
    .slice(0, 10);
  const singleUrl = /^https:\/\//i.test(String(imageUrl || "").trim()) ? String(imageUrl).trim() : "";
  if (!cleanText && !singleUrl && !validUrls.length) {
    return { ok: false, error: "empty text and no images" };
  }

  let userId = cfg.user_id;
  if (!userId) {
    const meRes = await fetch(`${TH_API_BASE}/me?fields=id&access_token=${encodeURIComponent(cfg.access_token)}`);
    const meData = await meRes.json().catch(() => ({}));
    if (!meRes.ok || !meData?.id) return { ok: false, error: `me: ${String(meData?.error?.message || "me failed")}` };
    userId = String(meData.id);
  }

  const pollDelay = Number(env?.THREADS_POLL_DELAY_MS ?? 1400);
  let creationId = "";
  let mediaType = "TEXT";

  if (validUrls.length >= 2) {
    mediaType = "CAROUSEL";
    const childIds = [];
    for (let idx = 0; idx < validUrls.length; idx++) {
      const imgU = validUrls[idx];
      const itemParams = new URLSearchParams({
        media_type: "IMAGE",
        image_url: imgU,
        is_carousel_item: "true",
        access_token: cfg.access_token,
      });
      const iRes = await fetch(`${TH_API_BASE}/${encodeURIComponent(userId)}/threads`, { method: "POST", body: itemParams });
      const iData = await iRes.json().catch(() => ({}));
      if (!iRes.ok || !iData?.id) {
        return { ok: false, error: `carousel_item[${idx + 1}]: ${String(iData?.error?.message || `HTTP ${iRes.status}`)}` };
      }
      childIds.push(String(iData.id));
    }
    if (pollDelay > 0) await sleepMs(Math.min(2000, pollDelay));
    for (let idx = 0; idx < childIds.length; idx++) {
      const chk = await waitForThreadsContainer(childIds[idx], cfg.access_token, { maxAttempts: 4, delayMs: pollDelay });
      if (!chk.ok) {
        return { ok: false, error: `carousel_item_status[${idx + 1}]: ${chk.error}` };
      }
    }
    const carParams = new URLSearchParams({
      media_type: "CAROUSEL",
      children: childIds.join(","),
      access_token: cfg.access_token,
    });
    if (cleanText) carParams.set("text", cleanText);
    const cRes = await fetch(`${TH_API_BASE}/${encodeURIComponent(userId)}/threads`, { method: "POST", body: carParams });
    const cData = await cRes.json().catch(() => ({}));
    if (!cRes.ok || !cData?.id) {
      return { ok: false, error: `carousel_container: ${String(cData?.error?.message || `HTTP ${cRes.status}`)}` };
    }
    creationId = String(cData.id);
    const carChk = await waitForThreadsContainer(creationId, cfg.access_token, { maxAttempts: 5, delayMs: pollDelay });
    if (!carChk.ok) {
      return { ok: false, error: `carousel_status: ${carChk.error}` };
    }
  } else if (singleUrl || validUrls.length === 1) {
    mediaType = "IMAGE";
    const imgParams = new URLSearchParams({
      media_type: "IMAGE",
      image_url: singleUrl || validUrls[0],
      access_token: cfg.access_token,
    });
    if (cleanText) imgParams.set("text", cleanText);
    const cRes = await fetch(`${TH_API_BASE}/${encodeURIComponent(userId)}/threads`, { method: "POST", body: imgParams });
    const cData = await cRes.json().catch(() => ({}));
    if (!cRes.ok || !cData?.id) {
      return { ok: false, error: `image_container: ${String(cData?.error?.message || `HTTP ${cRes.status}`)}` };
    }
    creationId = String(cData.id);
    const imgChk = await waitForThreadsContainer(creationId, cfg.access_token, { maxAttempts: 5, delayMs: pollDelay });
    if (!imgChk.ok) {
      return { ok: false, error: `image_status: ${imgChk.error}` };
    }
  } else {
    const createParams = new URLSearchParams({
      media_type: "TEXT",
      text: cleanText,
      access_token: cfg.access_token,
    });
    const cRes = await fetch(`${TH_API_BASE}/${encodeURIComponent(userId)}/threads`, { method: "POST", body: createParams });
    const cData = await cRes.json().catch(() => ({}));
    if (!cRes.ok || !cData?.id) {
      return { ok: false, error: `text_container: ${String(cData?.error?.message || `HTTP ${cRes.status}`)}` };
    }
    creationId = String(cData.id);
    if (pollDelay > 0) await sleepMs(Math.min(1000, pollDelay));
    const txtChk = await waitForThreadsContainer(creationId, cfg.access_token, { maxAttempts: 3, delayMs: pollDelay });
    if (!txtChk.ok) {
      return { ok: false, error: `text_status: ${txtChk.error}` };
    }
  }

  let lastPubErr = "";
  for (let pubAttempt = 0; pubAttempt < 3; pubAttempt++) {
    if (pubAttempt > 0 && pollDelay > 0) await sleepMs(pollDelay);
    const pubParams = new URLSearchParams({
      creation_id: creationId,
      access_token: cfg.access_token,
    });
    const pRes = await fetch(`${TH_API_BASE}/${encodeURIComponent(userId)}/threads_publish`, {
      method: "POST",
      body: pubParams,
    });
    const pData = await pRes.json().catch(() => ({}));
    if (pRes.ok && pData?.id) {
      return { ok: true, post_id: String(pData.id), media_type: mediaType };
    }
    if(pRes.ok || pRes.status===408 || pRes.status>=500) return {ok:false,uncertain:true,error:"Threads publication unconfirmed"};
    lastPubErr = String(pData?.error?.message || `HTTP ${pRes.status}`);
    if (!/does not exist|not ready|processing|temporarily/i.test(lastPubErr)) {
      break;
    }
  }
  return { ok: false, error: `publish(${mediaType}): ${lastPubErr}` };
}

export async function handleThreadsOAuthStart(request, env) {
  const appId = String(env.THREADS_APP_ID || "").trim();
  if (!appId) {
    return new Response(
      "<h3>THREADS_APP_ID not set</h3><p>Add <code>THREADS_APP_ID</code> and <code>THREADS_APP_SECRET</code> in Cloudflare Worker Variables and Secrets.</p>",
      { status: 500, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  }
  const reqUrl = new URL(request.url);
  const baseUrl = getWorkerBaseUrl(env, request.url);
  const rawBrand = String(reqUrl.searchParams.get("brand") || (await getActiveBrand(env))).trim();
  const brandSlug = /^[a-zA-Z0-9_-]{1,40}$/.test(rawBrand) ? rawBrand : (await getActiveBrand(env));
  const state = await signThreadsState(env, brandSlug, Date.now());
  const redirectUri = `${baseUrl}/auth/threads/callback`;
  const scope = "threads_basic,threads_manage_insights,threads_content_publish";
  const authUrl =
    `https://threads.net/oauth/authorize?client_id=${encodeURIComponent(appId)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&scope=${encodeURIComponent(scope)}` +
    `&response_type=code` +
    `&state=${encodeURIComponent(state)}`;
  return Response.redirect(authUrl, 302);
}

export async function handleThreadsOAuthCallback(request, env) {
  const url = new URL(request.url);
  const err = url.searchParams.get("error_description") || url.searchParams.get("error");
  if (err) {
    return new Response(`<h3>Threads OAuth error</h3><p>${escapeHtml(err)}</p>`, {
      status: 400,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
  const rawState = String(url.searchParams.get("state") || "").trim();
  const verifiedBrand = await verifyThreadsState(env, rawState);
  if (!verifiedBrand) {
    return new Response(
      "<h3>Invalid or expired OAuth state</h3><p>Open <code>/auth/threads/start</code> again to authorize Threads.</p>",
      { status: 400, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  }
  const code = String(url.searchParams.get("code") || "").replace(/#_$/, "").trim();
  const appId = String(env.THREADS_APP_ID || "").trim();
  const appSecret = String(env.THREADS_APP_SECRET || "").trim();
  if (!code || !appId || !appSecret) {
    return new Response(
      "<h3>Missing code or credentials</h3><p>Check <code>THREADS_APP_ID</code> and <code>THREADS_APP_SECRET</code> in Cloudflare Secrets.</p>",
      { status: 400, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  }

  const redirectUri = `${getWorkerBaseUrl(env, request.url)}/auth/threads/callback`;
  const form = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
    code,
  });

  const tokRes = await fetch("https://graph.threads.net/oauth/access_token", {
    method: "POST",
    body: form,
  });
  const tokData = await tokRes.json().catch(() => ({}));
  if (!tokRes.ok || !tokData?.access_token) {
    return new Response(
      `<h3>Token exchange failed</h3><pre>${escapeHtml(JSON.stringify(tokData, null, 2))}</pre>`,
      { status: 400, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  }

  // Upgrade to 60-day long-lived token
  let finalToken = tokData.access_token;
  let expiresSec = 3600;
  try {
    const llUrl =
      `https://graph.threads.net/access_token?grant_type=th_exchange_token` +
      `&client_secret=${encodeURIComponent(appSecret)}` +
      `&access_token=${encodeURIComponent(tokData.access_token)}`;
    const llRes = await fetch(llUrl);
    const llData = await llRes.json().catch(() => ({}));
    if (llRes.ok && llData?.access_token) {
      finalToken = llData.access_token;
      expiresSec = Number(llData.expires_in || 5184000);
    }
  } catch {}

  const active = verifiedBrand;
  const nowIso = new Date().toISOString();
  await saveThreadsOAuth(env, active, {
    access_token: finalToken,
    user_id: String(tokData.user_id || ""),
    username: "",
    connected_at: nowIso,
    refreshed_at: nowIso,
    expires_at: new Date(Date.now() + expiresSec * 1000).toISOString(),
  });

  const sync = await syncThreadsAnalytics(env, active).catch(() => ({ ok: false }));
  const handle = sync?.username ? `@${sync.username}` : active;
  const uiLang = await getUiLang(env);
  const subs = fmtNum(uiLang, sync?.followers || 0);
  const posts = Number(sync?.posts_synced || 0);

  const html = `<!doctype html>
<html lang="${uiLang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(t(uiLang, "th_html_title"))}</title>
<style>
  body{font-family:-apple-system,system-ui,sans-serif;background:#0e0f14;color:#f3f4f6;padding:28px;max-width:480px;margin:0 auto;}
  .card{background:#181b24;border:1px solid #2d3345;border-radius:16px;padding:20px;margin-top:16px;}
  p{color:#cbd5e1;font-size:15px;line-height:1.5;margin:8px 0;}
</style></head><body>
<h2>${t(uiLang, "th_html_hdr")}</h2>
<div class="card">
  <p>${t(uiLang, "th_html_acc", { handle: escapeHtml(handle) })}</p>
  <p>${t(uiLang, "th_html_subs", { subs })}</p>
  <p>${t(uiLang, "th_html_posts", { posts })}</p>
  <p>${t(uiLang, "th_html_auto")}</p>
</div>
<p style="margin-top:18px;font-size:13px;color:#94a3b8;">${t(uiLang, "th_html_close")}</p>
</body></html>`;
  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}
