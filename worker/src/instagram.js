/**
 * MediaLoop OS — Instagram Platform API ($0 Insights + Publishing)
 * Supports BOTH:
 *  1) Instagram API with Unified Login (2026 default: graph.facebook.com/v27.0, System User token)
 *  2) Legacy Instagram API with Instagram Login (graph.instagram.com/v22.0, IGAA token + auto-refresh)
 * Token source priority:
 *  - Per-brand D1 `ig_account_<brandSlug>` (optional via /set_ig_token)
 *  - Cloudflare Worker Secret `env.INSTAGRAM_ACCESS_TOKEN` (token never stored in D1 or Telegram)
 */

import { escapeHtml, sendText, tgApi } from "./telegram.js";
import { getActiveBrand } from "./brands.js";
import { upsertAnalytics } from "./analytics.js";

const IG_UNIFIED_BASE = "https://graph.facebook.com/v27.0";
const IG_LEGACY_BASE = "https://graph.instagram.com/v22.0";
const IG_REFRESH_URL = "https://graph.instagram.com/refresh_access_token";

export async function getInstagramConfig(env, brandSlug) {
  const slug = String(brandSlug || "").trim();
  try {
    if (slug) {
      const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
        .bind(`ig_account_${slug}`)
        .first();
      if (row?.value) {
        const parsed = JSON.parse(row.value);
        if (parsed?.access_token) return parsed;
      }
    }
  } catch {}

  const envToken = String(env.INSTAGRAM_ACCESS_TOKEN || "").trim();
  if (envToken) {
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
  return null;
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

async function saveInstagramConfig(env, brandSlug, cfg) {
  if (cfg?.from_env) {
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
    return;
  }
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(`ig_account_${brandSlug}`, JSON.stringify(cfg)).run();
}

export async function refreshInstagramTokenIfNeeded(env, brandSlug) {
  const cfg = await getInstagramConfig(env, brandSlug);
  if (!cfg?.access_token) return null;

  // Unified Login System User tokens & env Secrets must NOT use ig_refresh_token
  if (cfg.api_mode === "unified" || cfg.from_env) {
    return cfg;
  }

  const now = Date.now();
  const lastRefresh = Date.parse(cfg.refreshed_at || cfg.connected_at || 0) || 0;
  const expiresAt = Date.parse(cfg.expires_at || 0) || 0;
  const ageDays = (now - lastRefresh) / (24 * 3600 * 1000);
  const daysLeft = expiresAt > 0 ? (expiresAt - now) / (24 * 3600 * 1000) : 999;

  if (ageDays < 25 && daysLeft > 20) {
    return cfg;
  }

  try {
    const url = `${IG_REFRESH_URL}?grant_type=ig_refresh_token&access_token=${encodeURIComponent(cfg.access_token)}`;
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
      await saveInstagramConfig(env, brandSlug, updated);
      return updated;
    }
  } catch {}
  return cfg;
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
      if (data?.error?.message) errors.push(`Unified: ${data.error.message}`);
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
    if (data?.error?.message) errors.push(`IG Login: ${data.error.message}`);
  } catch (e) {
    errors.push(`IG Login: ${String(e)}`);
  }

  return { ok: false, error: errors.join(" | ") || "Не удалось определить Instagram-аккаунт по токену" };
}

async function fetchMediaInsights(apiBase, mediaId, token) {
  const tryMetrics = ["views,reach,saved,shares", "reach,saved,shares"];
  for (const metrics of tryMetrics) {
    try {
      const url = `${apiBase}/${encodeURIComponent(mediaId)}/insights?metric=${metrics}&access_token=${encodeURIComponent(token)}`;
      const res = await fetch(url);
      if (!res.ok) continue;
      const data = await res.json().catch(() => ({}));
      const out = { views: 0, reach: 0, saved: 0, shares: 0 };
      for (const item of data?.data || []) {
        const name = String(item?.name || "");
        const val = Number(item?.values?.[0]?.value ?? item?.total_value?.value ?? 0);
        if (name in out) out[name] = val;
      }
      return out;
    } catch {}
  }
  return { views: 0, reach: 0, saved: 0, shares: 0 };
}

export async function syncInstagramAnalytics(env, brandSlug) {
  const slug = String(brandSlug || "").trim() || (await getActiveBrand(env));
  let cfg = await refreshInstagramTokenIfNeeded(env, slug);
  if (!cfg?.access_token) {
    return { ok: false, reason: "no_token" };
  }

  // Auto-resolve account metadata on first sync (especially when token is provided via Cloudflare Secret)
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
    await saveInstagramConfig(env, slug, cfg);
  }

  const token = cfg.access_token;
  const apiBase = cfg.api_mode === "unified" ? IG_UNIFIED_BASE : IG_LEGACY_BASE;
  const profileTarget = cfg.api_mode === "unified" && cfg.user_id ? encodeURIComponent(cfg.user_id) : "me";
  const profileFields = cfg.api_mode === "unified"
    ? "id,username,followers_count,media_count"
    : "user_id,username,account_type,followers_count,media_count";

  const meRes = await fetch(`${apiBase}/${profileTarget}?fields=${profileFields}&access_token=${encodeURIComponent(token)}`);
  const meData = await meRes.json().catch(() => ({}));
  if (!meRes.ok || meData?.error) {
    return { ok: false, reason: String(meData?.error?.message || `HTTP ${meRes.status}`) };
  }

  const username = String(meData.username || cfg.username || "").replace(/^@+/, "");
  const userId = String(meData.user_id || meData.id || cfg.user_id || "");
  const followers = Number(meData.followers_count || 0);
  const mediaCount = Number(meData.media_count || 0);
  const accountType = String(meData.account_type || cfg.account_type || "");

  const mediaUrl = `${apiBase}/${profileTarget}/media?fields=id,caption,media_type,media_product_type,timestamp,like_count,comments_count&limit=15&access_token=${encodeURIComponent(token)}`;
  const mediaRes = await fetch(mediaUrl);
  const mediaJson = await mediaRes.json().catch(() => ({}));
  const items = Array.isArray(mediaJson?.data) ? mediaJson.data : [];

  const videos = [];
  for (const m of items.slice(0, 12)) {
    const ins = await fetchMediaInsights(apiBase, m.id, token);
    const caption = String(m.caption || "").replace(/\s+/g, " ").trim();
    const kind = String(m.media_product_type || m.media_type || "POST").toUpperCase();
    const title = (caption || `Instagram ${kind} #${String(m.id).slice(-5)}`).slice(0, 90);
    videos.push({
      platform: "instagram",
      video_id: `ig_${m.id}`,
      title,
      views: ins.views || ins.reach || 0,
      likes: Number(m.like_count || 0),
      comments: Number(m.comments_count || 0),
      saves: Number(ins.saved || 0),
      published_at: m.timestamp || new Date().toISOString(),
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
    updated_at: new Date().toISOString(),
  };

  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(`ig_stats_${slug}`, JSON.stringify(statsObj)).run();

  if (username !== cfg.username || userId !== cfg.user_id || accountType !== cfg.account_type) {
    await saveInstagramConfig(env, slug, { ...cfg, user_id: userId, username, account_type: accountType });
  }

  return { ok: true, ...statsObj };
}

export async function publishInstagramMedia(env, brandSlug, { format = "reels", mediaUrl = "", caption = "" }) {
  let cfg = await refreshInstagramTokenIfNeeded(env, brandSlug);
  if (!cfg?.access_token) {
    return { ok: false, error: "Instagram не подключён (добавь INSTAGRAM_ACCESS_TOKEN в Secrets)" };
  }
  if (!cfg.user_id || !cfg.api_mode) {
    const resolved = await resolveInstagramAccount(cfg.access_token);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    cfg = { ...cfg, api_mode: resolved.api_mode, user_id: resolved.user_id, username: resolved.username };
    await saveInstagramConfig(env, brandSlug, cfg);
  }
  if (!mediaUrl || !/^https:\/\//i.test(mediaUrl)) {
    return { ok: false, error: "нужен прямой публичный HTTPS-файл для IG API" };
  }

  const apiBase = cfg.api_mode === "unified" ? IG_UNIFIED_BASE : IG_LEGACY_BASE;
  const params = new URLSearchParams({ access_token: cfg.access_token });
  if (caption && format !== "stories") params.set("caption", caption);

  if (format === "reels") {
    params.set("media_type", "REELS");
    params.set("video_url", mediaUrl);
  } else if (format === "stories") {
    params.set("media_type", "STORIES");
    if (/\.(mp4|mov)(\?|$)/i.test(mediaUrl)) params.set("video_url", mediaUrl);
    else params.set("image_url", mediaUrl);
  } else {
    params.set("image_url", mediaUrl);
  }

  const createRes = await fetch(`${apiBase}/${encodeURIComponent(cfg.user_id)}/media`, {
    method: "POST",
    body: params,
  });
  const createData = await createRes.json().catch(() => ({}));
  if (!createRes.ok || !createData?.id) {
    return { ok: false, error: String(createData?.error?.message || `container HTTP ${createRes.status}`) };
  }

  const containerId = createData.id;
  for (let i = 0; i < 6; i++) {
    const stRes = await fetch(
      `${apiBase}/${encodeURIComponent(containerId)}?fields=status_code&access_token=${encodeURIComponent(cfg.access_token)}`
    );
    const stData = await stRes.json().catch(() => ({}));
    const code = String(stData?.status_code || "");
    if (code === "FINISHED") break;
    if (code === "ERROR" || code === "EXPIRED") {
      return { ok: false, error: `IG container ${code}` };
    }
    await new Promise((r) => setTimeout(r, 2500));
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
    return { ok: false, error: String(pubData?.error?.message || `publish HTTP ${pubRes.status}`) };
  }
  return { ok: true, media_id: pubData.id };
}

export async function handleSetIgTokenCommand(env, chatId, trimmed) {
  const active = await getActiveBrand(env);
  const arg = String(trimmed || "").replace(/^\/set_ig_token(@\S+)?\s*/i, "").trim();
  if (!arg) {
    const cur = await getInstagramConfig(env, active);
    const curLine = cur?.access_token
      ? `Сейчас подключён: <b>${cur.username ? `@${escapeHtml(cur.username)}` : "через Cloudflare Secret"}</b>${cur.from_env ? " (Secret)" : ""}`
      : "Сейчас Instagram не подключён.";
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: [
        `📸 <b>Instagram API для ${escapeHtml(active)} ($0)</b>`,
        curLine,
        "",
        "Безопасный способ (без чата): добавь секрет <code>INSTAGRAM_ACCESS_TOKEN</code> в Cloudflare Worker → Variables and Secrets и нажми <b>🔄 Синхр. аналитику</b>.",
      ].join("\n"),
      parse_mode: "HTML",
    });
    return;
  }

  if (arg.toLowerCase() === "off" || arg.toLowerCase() === "clear") {
    await env.DB.prepare(`DELETE FROM settings WHERE key IN (?, ?, ?)`).bind(`ig_account_${active}`, `ig_meta_${active}`, `ig_stats_${active}`).run();
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `✅ Привязка Instagram в D1 для ${active} сброшена.`);
    return;
  }

  const resolved = await resolveInstagramAccount(arg);
  if (!resolved.ok) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: [
        "⚠️ Токен Instagram не прошёл проверку.",
        `Ответ Meta: <i>${escapeHtml(String(resolved.error || "unknown"))}</i>`,
      ].join("\n"),
      parse_mode: "HTML",
    });
    return;
  }

  const nowIso = new Date().toISOString();
  const cfg = {
    access_token: arg,
    api_mode: resolved.api_mode,
    user_id: resolved.user_id,
    username: resolved.username || resolved.user_id,
    account_type: resolved.account_type,
    connected_at: nowIso,
    refreshed_at: nowIso,
    expires_at: resolved.api_mode === "legacy"
      ? new Date(Date.now() + 60 * 24 * 3600 * 1000).toISOString()
      : "",
  };
  await saveInstagramConfig(env, active, cfg);

  const sync = await syncInstagramAnalytics(env, active);
  const modeLabel = resolved.api_mode === "unified" ? "Unified Login" : "Instagram Login";
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: [
      `✅ <b>Instagram подключён для ${escapeHtml(active)}!</b>`,
      `• Аккаунт: <b>@${escapeHtml(cfg.username)}</b> (${modeLabel})`,
      `• Подписчиков: <b>${Number(sync.followers || resolved.followers_count || 0).toLocaleString("ru-RU")}</b>`,
      `• Считано публикаций: <b>${Number(sync.posts_synced || 0)}</b>`,
    ].join("\n"),
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[
        { text: "📈 Моя аналитика", callback_data: "analytics_open:dashboard" },
        { text: "📡 Режим публикаций", callback_data: "sys_open:pub_modes" },
      ]],
    },
  });
}
