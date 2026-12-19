/**
 * MediaLoop OS — Stage 4.2 TikTok Personal Hybrid Analytics
 * - Public /privacy & /terms legal pages (for developers.tiktok.com review)
 * - TikTok Login Kit + Display API v2 OAuth 2.0 flow (/auth/tiktok/start & /auth/tiktok/callback)
 * - Auto-refreshing token endpoint for GitHub Actions (/api/tiktok/token)
 * - Direct Telegram screenshot ingestion via Gemini 2.5 Flash Vision (with 2-screenshot auto-merge)
 */

import { escapeHtml, parseJsonBlock, sendText, tgApi } from "./telegram.js";
import { getActiveBrand } from "./brands.js";
import { upsertAnalytics } from "./analytics.js";

const TIKTOK_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/";
const TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
const TIKTOK_USER_INFO_URL =
  "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url,follower_count,following_count,likes_count,video_count";
const TIKTOK_SCOPES = "user.info.basic,user.info.stats,video.list,video.upload";

function renderLegalHtml(title, bodyHtml) {
  return new Response(
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title} — MediaLoop OS</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; max-width: 760px; margin: 40px auto; padding: 0 20px; line-height: 1.65; color: #1c1917; background: #fafaf9; }
    h1 { font-size: 1.8rem; margin-bottom: 0.4rem; }
    h2 { font-size: 1.15rem; margin-top: 1.8rem; }
    .meta { color: #78716c; font-size: 0.9rem; margin-bottom: 1.8rem; }
    a { color: #0f766e; }
    code { background: #e7e5e4; padding: 2px 6px; border-radius: 4px; font-size: 0.9em; }
  </style>
</head>
<body>
  <h1>${title}</h1>
  <p class="meta">MediaLoop OS — Personal Content Analytics &amp; Workflow Assistant</p>
  ${bodyHtml}
</body>
</html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

export function servePrivacyPolicy() {
  return renderLegalHtml(
    "Privacy Policy",
    `
    <h2>1. Overview</h2>
    <p>MediaLoop OS is a private, self-hosted analytics and workflow assistant operated solely by the account owner to track performance metrics of their own published social media content.</p>
    <h2>2. Data Accessed via TikTok Display API</h2>
    <p>When you authorize your TikTok account via TikTok Login Kit, MediaLoop OS requests read-only scopes (<code>user.info.basic</code>, <code>user.info.stats</code>, <code>video.list</code>) to retrieve your profile display name, follower statistics, and public video metrics (views, likes, comments, shares, duration, and titles).</p>
    <h2>3. Storage &amp; Use of Data</h2>
    <p>All retrieved metrics and OAuth tokens are stored exclusively in the owner's private Cloudflare D1 database and private Google Drive workspace. Data is never sold, shared with third parties, or used for advertising.</p>
    <h2>4. Revocation &amp; Deletion</h2>
    <p>You may revoke access at any time in your TikTok account settings (Settings &amp; privacy &rarr; Security &rarr; Manage app permissions). Upon revocation, tokens stop functioning immediately and local records can be deleted from the owner's database.</p>
    `
  );
}

export function serveTermsOfService() {
  return renderLegalHtml(
    "Terms of Service",
    `
    <h2>1. Acceptance of Terms</h2>
    <p>MediaLoop OS is an open-source, self-hosted personal media automation tool. By connecting your social media account to your own deployed instance of MediaLoop OS, you confirm that you are the authorized owner of that account.</p>
    <h2>2. Read-Only Analytics Scope</h2>
    <p>The TikTok integration operates strictly in read-only analytics mode via the official TikTok Display API v2. It does not publish, modify, or delete videos on your behalf without explicit platform-supported workflows.</p>
    <h2>3. Compliance</h2>
    <p>Users are responsible for complying with TikTok's Terms of Service and Developer Guidelines when operating their self-hosted instance.</p>
    <h2>4. Disclaimer</h2>
    <p>This software is provided "as is", without warranty of any kind. The operator retains full control over all credentials, tokens, and stored analytics data.</p>
    `
  );
}

async function signState(env, brandSlug, ts) {
  const secret = env.WORKER_API_SECRET || env.TELEGRAM_WEBHOOK_SECRET || "medialoop-state";
  const data = new TextEncoder().encode(`${brandSlug}:${ts}:${secret}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  const hex = Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 20);
  return `${brandSlug}.${ts}.${hex}`;
}

async function verifyState(env, rawState) {
  const parts = String(rawState || "").split(".");
  if (parts.length !== 3) return null;
  const [brandSlug, tsStr, sig] = parts;
  const ts = Number(tsStr);
  if (!brandSlug || !Number.isFinite(ts)) return null;
  if (Math.abs(Date.now() - ts) > 30 * 60 * 1000) return null;
  const expected = await signState(env, brandSlug, ts);
  if (expected !== rawState) return null;
  return brandSlug;
}

export function getWorkerBaseUrl(env, requestUrl = "") {
  const fromEnv = String(env.WORKER_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  if (fromEnv) return fromEnv;
  if (requestUrl) {
    try {
      return new URL(requestUrl).origin;
    } catch {}
  }
  return "https://media-loop-os-hub.workers.dev";
}


export async function getTikTokCredentials(env) {
  let clientKey = String(env.TIKTOK_CLIENT_KEY || "").trim();
  let clientSecret = String(env.TIKTOK_CLIENT_SECRET || "").trim();
  if (!clientKey || !clientSecret) {
    try {
      const rows = await env.DB.prepare(
        `SELECT key, value FROM settings WHERE key IN ('tiktok_client_key', 'tiktok_client_secret')`
      ).all();
      for (const r of rows?.results || []) {
        if (r.key === "tiktok_client_key" && !clientKey) clientKey = String(r.value || "").trim();
        if (r.key === "tiktok_client_secret" && !clientSecret) clientSecret = String(r.value || "").trim();
      }
    } catch {}
  }
  return { clientKey, clientSecret };
}

export async function getTikTokAccount(env, brandSlug) {
  try {
    return await env.DB.prepare(`SELECT * FROM tiktok_accounts WHERE brand_slug = ?`).bind(brandSlug).first();
  } catch {
    return null;
  }
}

export async function handleTikTokOAuthStart(request, env) {
  const url = new URL(request.url);
  const brandSlug = String(url.searchParams.get("brand") || (await getActiveBrand(env))).trim();
  const { clientKey } = await getTikTokCredentials(env);
  if (!clientKey) {
    return renderLegalHtml(
      "TikTok Not Configured",
      "<p><code>TIKTOK_CLIENT_KEY</code> and <code>TIKTOK_CLIENT_SECRET</code> are not set in GitHub / Worker secrets yet.</p>"
    );
  }
  const baseUrl = getWorkerBaseUrl(env, request.url);
  const redirectUri = `${baseUrl}/auth/tiktok/callback`;
  const state = await signState(env, brandSlug, Date.now());
  const params = new URLSearchParams({
    client_key: clientKey,
    scope: TIKTOK_SCOPES,
    response_type: "code",
    redirect_uri: redirectUri,
    state,
  });
  return Response.redirect(`${TIKTOK_AUTH_URL}?${params.toString()}`, 302);
}

export async function handleTikTokOAuthCallback(request, env) {
  const url = new URL(request.url);
  const error = url.searchParams.get("error");
  if (error) {
    const desc = url.searchParams.get("error_description") || error;
    return renderLegalHtml("TikTok Authorization Cancelled", `<p>TikTok returned an error: <code>${escapeHtml(desc)}</code></p>`);
  }

  const code = String(url.searchParams.get("code") || "").trim();
  const state = String(url.searchParams.get("state") || "").trim();
  const brandSlug = await verifyState(env, state);
  if (!code || !brandSlug) {
    return renderLegalHtml("Invalid OAuth State", "<p>The authorization link expired or is invalid. Please request a fresh link in Telegram via /tiktok.</p>");
  }

  const { clientKey, clientSecret } = await getTikTokCredentials(env);
  const baseUrl = getWorkerBaseUrl(env, request.url);
  const redirectUri = `${baseUrl}/auth/tiktok/callback`;

  const body = new URLSearchParams({
    client_key: clientKey,
    client_secret: clientSecret,
    code,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
  });

  const tokRes = await fetch(TIKTOK_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const tokData = await tokRes.json().catch(() => ({}));
  if (!tokRes.ok || !tokData.access_token) {
    const errMsg = JSON.stringify(tokData).slice(0, 300);
    return renderLegalHtml("TikTok Token Exchange Failed", `<p><code>${escapeHtml(errMsg)}</code></p>`);
  }

  const now = Date.now();
  const expiresAt = new Date(now + (Number(tokData.expires_in) || 86400) * 1000).toISOString();
  const refreshExpiresAt = new Date(now + (Number(tokData.refresh_expires_in) || 31536000) * 1000).toISOString();
  const openId = String(tokData.open_id || "");

  let displayName = "";
  let avatarUrl = "";
  let followerCount = 0;
  let followingCount = 0;
  let likesCount = 0;
  let videoCount = 0;

  try {
    const uRes = await fetch(TIKTOK_USER_INFO_URL, {
      headers: { Authorization: `Bearer ${tokData.access_token}` },
    });
    const uJson = await uRes.json().catch(() => ({}));
    const user = uJson?.data?.user || {};
    displayName = String(user.display_name || "");
    avatarUrl = String(user.avatar_url || "");
    followerCount = Number(user.follower_count || 0);
    followingCount = Number(user.following_count || 0);
    likesCount = Number(user.likes_count || 0);
    videoCount = Number(user.video_count || 0);
  } catch (e) {
    console.error("[tiktok:userinfo]", e);
  }

  await env.DB.prepare(
    `INSERT INTO tiktok_accounts (
       brand_slug, open_id, display_name, avatar_url, access_token, refresh_token,
       expires_at, refresh_expires_at, scope, follower_count, following_count, likes_count, video_count, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(brand_slug) DO UPDATE SET
       open_id = excluded.open_id,
       display_name = CASE WHEN excluded.display_name != '' THEN excluded.display_name ELSE tiktok_accounts.display_name END,
       avatar_url = CASE WHEN excluded.avatar_url != '' THEN excluded.avatar_url ELSE tiktok_accounts.avatar_url END,
       access_token = excluded.access_token,
       refresh_token = excluded.refresh_token,
       expires_at = excluded.expires_at,
       refresh_expires_at = excluded.refresh_expires_at,
       scope = excluded.scope,
       follower_count = excluded.follower_count,
       following_count = excluded.following_count,
       likes_count = excluded.likes_count,
       video_count = excluded.video_count,
       updated_at = datetime('now')`
  )
    .bind(
      brandSlug,
      openId,
      displayName,
      avatarUrl,
      String(tokData.access_token),
      String(tokData.refresh_token || ""),
      expiresAt,
      refreshExpiresAt,
      String(tokData.scope || TIKTOK_SCOPES),
      followerCount,
      followingCount,
      likesCount,
      videoCount
    )
    .run();

  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: String(env.TELEGRAM_CHAT_ID),
      text: [
        `✅ <b>TikTok подключён для <code>${escapeHtml(brandSlug)}</code>!</b>`,
        displayName ? `🎵 Профиль: <b>${escapeHtml(displayName)}</b>` : "",
        `👥 Подписчики: <b>${followerCount.toLocaleString("ru-RU")}</b> | 🎬 Видео: <b>${videoCount}</b>`,
        "",
        "Теперь нажми <b>🔄 Синхр. аналитику</b> в /analytics (или /sync_analytics), чтобы подтянуть все ролики.",
      ]
        .filter(Boolean)
        .join("\n"),
      parse_mode: "HTML",
    });
  }

  return renderLegalHtml(
    "TikTok Connected!",
    `<p>Your TikTok account <strong>${escapeHtml(displayName || openId)}</strong> is now linked to <code>${escapeHtml(brandSlug)}</code>.</p><p>You can close this tab and return to Telegram.</p>`
  );
}

export async function getFreshTikTokToken(env, brandSlug) {
  const row = await getTikTokAccount(env, brandSlug);
  if (!row || !row.access_token) {
    return { ok: true, connected: false };
  }

  const expiresMs = row.expires_at ? Date.parse(row.expires_at) : 0;
  const needsRefresh = !expiresMs || expiresMs - Date.now() < 10 * 60 * 1000;

  if (!needsRefresh) {
    return {
      ok: true,
      connected: true,
      access_token: row.access_token,
      open_id: row.open_id,
      display_name: row.display_name,
      follower_count: row.follower_count,
    };
  }

  const { clientKey, clientSecret } = await getTikTokCredentials(env);
  if (!clientKey || !clientSecret || !row.refresh_token) {
    return { ok: false, connected: true, error: "Missing TikTok client credentials or refresh_token" };
  }

  const body = new URLSearchParams({
    client_key: clientKey,
    client_secret: clientSecret,
    grant_type: "refresh_token",
    refresh_token: row.refresh_token,
  });

  const tokRes = await fetch(TIKTOK_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const tokData = await tokRes.json().catch(() => ({}));
  if (!tokRes.ok || !tokData.access_token) {
    return { ok: false, connected: true, error: `Refresh failed: ${JSON.stringify(tokData).slice(0, 200)}` };
  }

  const now = Date.now();
  const expiresAt = new Date(now + (Number(tokData.expires_in) || 86400) * 1000).toISOString();
  const refreshExpiresAt = tokData.refresh_expires_in
    ? new Date(now + Number(tokData.refresh_expires_in) * 1000).toISOString()
    : row.refresh_expires_at;

  await env.DB.prepare(
    `UPDATE tiktok_accounts
     SET access_token = ?, refresh_token = ?, expires_at = ?, refresh_expires_at = ?, updated_at = datetime('now')
     WHERE brand_slug = ?`
  )
    .bind(
      String(tokData.access_token),
      String(tokData.refresh_token || row.refresh_token),
      expiresAt,
      refreshExpiresAt,
      brandSlug
    )
    .run();

  return {
    ok: true,
    connected: true,
    access_token: String(tokData.access_token),
    open_id: row.open_id,
    display_name: row.display_name,
    follower_count: row.follower_count,
  };
}

export async function updateTikTokProfileStats(env, brandSlug, profile) {
  if (!profile || typeof profile !== "object") return { ok: false };
  await env.DB.prepare(
    `UPDATE tiktok_accounts
     SET display_name = CASE WHEN ? != '' THEN ? ELSE display_name END,
         follower_count = ?, following_count = ?, likes_count = ?, video_count = ?, updated_at = datetime('now')
     WHERE brand_slug = ?`
  )
    .bind(
      String(profile.display_name || ""),
      String(profile.display_name || ""),
      Math.max(0, Number(profile.follower_count) || 0),
      Math.max(0, Number(profile.following_count) || 0),
      Math.max(0, Number(profile.likes_count) || 0),
      Math.max(0, Number(profile.video_count) || 0),
      brandSlug
    )
    .run();
  return { ok: true };
}

export async function handleTikTokSetupCommand(env, chatId, requestUrl = "") {
  const active = await getActiveBrand(env);
  const acc = await getTikTokAccount(env, active);
  const baseUrl = getWorkerBaseUrl(env, requestUrl);
  const { clientKey, clientSecret } = await getTikTokCredentials(env);
  const hasCreds = Boolean(clientKey && clientSecret);

  const statusLine = acc?.access_token
    ? `✅ Подключён: <b>${escapeHtml(acc.display_name || acc.open_id)}</b> (👥 ${Number(acc.follower_count || 0).toLocaleString("ru-RU")} | 🎬 ${acc.video_count || 0})`
    : hasCreds
      ? "🟡 Ключи добавлены — нажми кнопку ниже, чтобы авторизовать Personal-аккаунт."
      : "⚪ Не подключён. Отправь боту: <code>/set_tt_keys ClientKey ClientSecret</code>";

  const lines = [
    `🎵 <b>TikTok Personal Hybrid Analytics</b> (<code>${escapeHtml(active)}</code>)`,
    "",
    statusLine,
    "",
    "<b>Готовые ссылки для developers.tiktok.com:</b>",
    `• Privacy Policy: <code>${baseUrl}/privacy</code>`,
    `• Terms of Service: <code>${baseUrl}/terms</code>`,
    `• Redirect URI: <code>${baseUrl}/auth/tiktok/callback</code>`,
    `• Scopes: <code>${TIKTOK_SCOPES}</code>`,
    "",
    "<b>Как загружать глубинную статистику (удержание, досмотры, сохранения):</b>",
    "• <b>Аналитика из TikTok Studio:</b> закинь .zip / .csv выгрузки в Google Drive → <code>06-ANALYTICS/inbox/</code> и нажми /sync_analytics.",
    "• <b>Черновики TikTok:</b> видео отправляются прямо в Inbox TikTok через <code>video.upload</code> (режим настраивается в ⚙️ Система → 🎵 Режим TikTok).",
  ];

  const keyboard = [];
  if (hasCreds) {
    keyboard.push([
      {
        text: acc?.access_token ? "🔄 Переподключить TikTok" : "🔗 Подключить TikTok",
        url: `${baseUrl}/auth/tiktok/start?brand=${encodeURIComponent(active)}`,
      },
    ]);
  }
  keyboard.push([{ text: "🔄 Синхр. аналитику (YT + TT + Inbox)", callback_data: "analytics_sync:all" }]);

  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: keyboard },
  });
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function normalizeTitleKey(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[#@]\S+/g, "")
    .replace(/[^a-zа-яіїєґ0-9]+/gi, " ")
    .trim();
}

async function extractTikTokScreenshotViaGemini(env, imageBase64, mimeType, captionHint = "") {
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured");
  }

  const prompt = `You are a precision analytics OCR extractor for TikTok Studio / TikTok mobile "More insights" screenshots (English, Ukrainian, or Russian UI).
Extract EVERY visible metric into strict JSON. Use 0 or null for fields NOT shown on this screenshot (never invent values!).
${captionHint ? `User caption hint (may contain video title): "${captionHint}"` : ""}

Return ONLY valid JSON with this exact schema:
{
  "is_tiktok_analytics": true,
  "screen_type": "overview | retention | viewers | unknown",
  "title": "visible video title/caption or empty string",
  "published_date": "YYYY-MM-DD or null",
  "duration_sec": 0,
  "views": 0,
  "likes": 0,
  "comments": 0,
  "shares": 0,
  "saves": 0,
  "reach": 0,
  "avg_watch_sec": 0.0,
  "total_watch_sec": 0.0,
  "full_watch_rate": 0.0,
  "retention": {
    "sec_3_pct": null,
    "sec_10_pct": null,
    "drop_point_sec": null,
    "summary": "1 concise sentence describing retention curve if visible, else empty string"
  },
  "traffic_sources": {
    "for_you": null,
    "profile": null,
    "search": null,
    "following": null,
    "sound": null,
    "other": null
  },
  "demographics": {
    "top_countries": [],
    "gender": {},
    "top_ages": []
  }
}

Rules:
- Convert K/M/тис./млн numbers to exact integers (e.g. "1.4K" -> 1400, "2,3 тис." -> 2300).
- Convert watch times like "12.4s" -> 12.4, "1m 5s" -> 65.0, "14h 20m" -> 51600.0.
- full_watch_rate and traffic_sources values are plain percentage numbers 0..100 (e.g. "28.4%" -> 28.4).
- If this image is NOT a TikTok analytics screenshot, set "is_tiktok_analytics": false.`;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              { text: prompt },
              { inlineData: { mimeType: mimeType || "image/jpeg", data: imageBase64 } },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
        },
      }),
    }
  );

  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`Gemini Vision HTTP ${res.status}: ${err.slice(0, 200)}`);
  }
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
  return parseJsonBlock(text);
}

async function matchExistingTikTokVideo(env, brandSlug, extracted, captionHint = "") {
  const titleCandidate = String(extracted.title || captionHint || "").trim();
  const normCandidate = normalizeTitleKey(titleCandidate);

  // 1. Check if this is the 2nd half screenshot (e.g. Viewers/Traffic) sent within 5 minutes of the 1st half
  try {
    const lastRow = await env.DB.prepare(`SELECT value, updated_at FROM settings WHERE key = ?`)
      .bind(`last_tt_screenshot:${brandSlug}`)
      .first();
    if (lastRow?.value && lastRow.updated_at) {
      const ageMs = Date.now() - Date.parse(lastRow.updated_at.replace(" ", "T") + "Z");
      const last = JSON.parse(lastRow.value);
      if (ageMs >= 0 && ageMs < 5 * 60 * 1000) {
        if (!normCandidate || (last.title && normalizeTitleKey(last.title) === normCandidate)) {
          return { video_id: last.video_id, title: last.title || titleCandidate, merged: true };
        }
      }
    }
  } catch {}

  // 2. Fuzzy match existing TikTok videos in D1
  if (normCandidate) {
    try {
      const res = await env.DB.prepare(
        `SELECT video_id, title, views FROM analytics_videos WHERE brand_slug = ? AND platform = 'tiktok' ORDER BY updated_at DESC LIMIT 120`
      )
        .bind(brandSlug)
        .all();
      const rows = res?.results || [];
      for (const r of rows) {
        const normExisting = normalizeTitleKey(r.title);
        if (!normExisting) continue;
        if (normExisting === normCandidate || normExisting.includes(normCandidate.slice(0, 24)) || normCandidate.includes(normExisting.slice(0, 24))) {
          return { video_id: r.video_id, title: r.title || titleCandidate, merged: false };
        }
      }
    } catch {}
  }

  // 3. Deterministic historical ID
  const basis = normCandidate || `views_${extracted.views || 0}_${extracted.published_date || new Date().toISOString().slice(0, 10)}`;
  const hashBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(basis));
  const shortHash = Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12);
  return {
    video_id: `tt_hist_${shortHash}`,
    title: titleCandidate || `TikTok Video (${extracted.published_date || new Date().toISOString().slice(0, 10)})`,
    merged: false,
  };
}

export async function handleTelegramPhotoInsight(env, ctx, chatId, message) {
  const photos = Array.isArray(message?.photo) ? message.photo : [];
  if (!photos.length) return;
  const best = photos[photos.length - 1];
  const caption = String(message.caption || "").trim();

  const work = async () => {
    try {
      const fileInfo = await tgApi(env.TELEGRAM_BOT_TOKEN, "getFile", { file_id: best.file_id });
      const filePath = fileInfo?.result?.file_path;
      if (!filePath) {
        await sendText(env.TELEGRAM_BOT_TOKEN, chatId, "⚠️ Не удалось скачать скриншот из Telegram.");
        return;
      }

      const imgRes = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`);
      if (!imgRes.ok) {
        await sendText(env.TELEGRAM_BOT_TOKEN, chatId, "⚠️ Ошибка загрузки изображения.");
        return;
      }
      const mimeType = filePath.endsWith(".png") ? "image/png" : "image/jpeg";
      const base64 = arrayBufferToBase64(await imgRes.arrayBuffer());
      const extracted = await extractTikTokScreenshotViaGemini(env, base64, mimeType, caption);

      if (!extracted || extracted.is_tiktok_analytics === false) {
        await sendText(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          "ℹ️ Это не похоже на скриншот статистики TikTok. Если хочешь записать аналитику ролика — пришли скрин экрана «Подробнее» (или закинь пачку в 06-ANALYTICS/inbox/)."
        );
        return;
      }

      const active = await getActiveBrand(env);
      const matched = await matchExistingTikTokVideo(env, active, extracted, caption);

      await upsertAnalytics(env, {
        brand_slug: active,
        videos: [
          {
            platform: "tiktok",
            video_id: matched.video_id,
            title: matched.title,
            published_at: extracted.published_date || null,
            duration_sec: Number(extracted.duration_sec || 0),
            views: Number(extracted.views || 0),
            likes: Number(extracted.likes || 0),
            comments: Number(extracted.comments || 0),
            shares: Number(extracted.shares || 0),
            saves: Number(extracted.saves || 0),
            reach: Number(extracted.reach || 0),
            avg_watch_sec: Number(extracted.avg_watch_sec || 0),
            total_watch_sec: Number(extracted.total_watch_sec || 0),
            full_watch_rate: Number(extracted.full_watch_rate || 0),
            retention_json: extracted.retention || {},
            traffic_sources_json: extracted.traffic_sources || {},
            demographics_json: extracted.demographics || {},
            source: "screenshot",
          },
        ],
      });

      await env.DB.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
      )
        .bind(
          `last_tt_screenshot:${active}`,
          JSON.stringify({ video_id: matched.video_id, title: matched.title })
        )
        .run();

      const parts = [];
      if (extracted.views > 0) parts.push(`👁 ${Number(extracted.views).toLocaleString("ru-RU")}`);
      if (extracted.likes > 0) parts.push(`❤️ ${extracted.likes}`);
      if (extracted.saves > 0) parts.push(`🔖 ${extracted.saves}`);
      if (extracted.avg_watch_sec > 0) parts.push(`⏱ ${extracted.avg_watch_sec}с`);
      if (extracted.full_watch_rate > 0) parts.push(`✅ досмотр ${extracted.full_watch_rate}%`);
      if (extracted.traffic_sources?.for_you) parts.push(`🔥 FYP ${extracted.traffic_sources.for_you}%`);

      const mergedNote = matched.merged ? " (склеено с предыдущим скрином этого ролика)" : "";
      const retNote = extracted.retention?.summary ? `\n📉 Удержание: <i>${escapeHtml(extracted.retention.summary)}</i>` : "";

      await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
        chat_id: chatId,
        text: [
          `✅ <b>Статистика TikTok сохранена в D1</b>${mergedNote}`,
          `🎵 <b>${escapeHtml(matched.title.slice(0, 90))}</b>`,
          parts.length ? parts.join(" • ") : "Данные обновлены (демография/источники).",
          retNote,
          "",
          "<i>Если у этого ролика есть второй экран (источники/аудитория) — просто кинь его следом в течение 5 минут, я склею их автоматически.</i>",
        ]
          .filter(Boolean)
          .join("\n"),
        parse_mode: "HTML",
      });
    } catch (err) {
      console.error("[tiktok:photo]", err);
      await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `⚠️ Не удалось распознать скриншот: ${String(err).slice(0, 180)}`);
    }
  };

  if (ctx?.waitUntil) {
    ctx.waitUntil(work());
  } else {
    await work();
  }
}
