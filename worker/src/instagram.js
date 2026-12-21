/**
 * MediaLoop OS — Instagram API with Instagram Login ($0 Insights + Auto-Refresh + Publishing)
 * Uses graph.instagram.com (no Facebook Page required for Business/Creator accounts).
 * Tokens are stored per brand in Cloudflare D1 `settings` (`ig_account_<brandSlug>`).
 */

import { escapeHtml, sendText, tgApi } from "./telegram.js";
import { getActiveBrand } from "./brands.js";
import { upsertAnalytics } from "./analytics.js";

const IG_API_BASE = "https://graph.instagram.com/v22.0";
const IG_REFRESH_URL = "https://graph.instagram.com/refresh_access_token";

export async function getInstagramConfig(env, brandSlug) {
  try {
    const slug = String(brandSlug || "").trim();
    if (!slug) return null;
    const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = ?`)
      .bind(`ig_account_${slug}`)
      .first();
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value);
    return parsed?.access_token ? parsed : null;
  } catch {
    return null;
  }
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
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).bind(`ig_account_${brandSlug}`, JSON.stringify(cfg)).run();
}

export async function refreshInstagramTokenIfNeeded(env, brandSlug) {
  const cfg = await getInstagramConfig(env, brandSlug);
  if (!cfg?.access_token) return null;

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

async function fetchMediaInsights(mediaId, token) {
  const tryMetrics = ["views,reach,saved,shares", "reach,saved,shares"];
  for (const metrics of tryMetrics) {
    try {
      const url = `${IG_API_BASE}/${encodeURIComponent(mediaId)}/insights?metric=${metrics}&access_token=${encodeURIComponent(token)}`;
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
  const cfg = await refreshInstagramTokenIfNeeded(env, slug);
  if (!cfg?.access_token) {
    return { ok: false, reason: "no_token" };
  }

  const token = cfg.access_token;
  const meUrl = `${IG_API_BASE}/me?fields=user_id,username,account_type,followers_count,media_count&access_token=${encodeURIComponent(token)}`;
  const meRes = await fetch(meUrl);
  const meData = await meRes.json().catch(() => ({}));
  if (!meRes.ok || meData?.error) {
    return { ok: false, reason: String(meData?.error?.message || `HTTP ${meRes.status}`) };
  }

  const username = String(meData.username || cfg.username || "").replace(/^@+/, "");
  const userId = String(meData.user_id || meData.id || cfg.user_id || "");
  const followers = Number(meData.followers_count || 0);
  const mediaCount = Number(meData.media_count || 0);
  const accountType = String(meData.account_type || cfg.account_type || "");

  const mediaUrl = `${IG_API_BASE}/me/media?fields=id,caption,media_type,media_product_type,timestamp,like_count,comments_count&limit=15&access_token=${encodeURIComponent(token)}`;
  const mediaRes = await fetch(mediaUrl);
  const mediaJson = await mediaRes.json().catch(() => ({}));
  const items = Array.isArray(mediaJson?.data) ? mediaJson.data : [];

  const videos = [];
  for (const m of items.slice(0, 12)) {
    const ins = await fetchMediaInsights(m.id, token);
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
  const cfg = await refreshInstagramTokenIfNeeded(env, brandSlug);
  if (!cfg?.access_token || !cfg?.user_id) {
    return { ok: false, error: "Instagram не подключён (/set_ig_token)" };
  }
  if (!mediaUrl || !/^https:\/\//i.test(mediaUrl)) {
    return { ok: false, error: "нужен прямой публичный HTTPS-файл для IG API" };
  }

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

  const createRes = await fetch(`${IG_API_BASE}/${encodeURIComponent(cfg.user_id)}/media`, {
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
      `${IG_API_BASE}/${encodeURIComponent(containerId)}?fields=status_code&access_token=${encodeURIComponent(cfg.access_token)}`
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
  const pubRes = await fetch(`${IG_API_BASE}/${encodeURIComponent(cfg.user_id)}/media_publish`, {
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
    const curLine = cur?.username
      ? `Сейчас подключён: <b>@${escapeHtml(cur.username)}</b> (${escapeHtml(cur.account_type || "pro")})`
      : "Сейчас Instagram не подключён.";
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: [
        `📸 <b>Instagram API для ${escapeHtml(active)} ($0)</b>`,
        curLine,
        "",
        "Как подключить с iPhone (без Facebook-страницы):",
        "1. Аккаунт Instagram должен быть <b>Профессиональным</b> (Автор или Бизнес).",
        "2. В Meta for Developers → создай приложение → добавь <b>Instagram</b> → <i>API setup with Instagram login</i>.",
        "3. Нажми <b>Generate token</b> для своего аккаунта и скопируй токен.",
        "4. Отправь сюда: <code>/set_ig_token ТВОЙ_ТОКЕН</code>",
        "",
        "<i>Токен обновляется ботом автоматически каждые 25 дней. Отвязать: <code>/set_ig_token off</code></i>",
      ].join("\n"),
      parse_mode: "HTML",
    });
    return;
  }

  if (arg.toLowerCase() === "off" || arg.toLowerCase() === "clear") {
    await env.DB.prepare(`DELETE FROM settings WHERE key IN (?, ?)`).bind(`ig_account_${active}`, `ig_stats_${active}`).run();
    await sendText(env.TELEGRAM_BOT_TOKEN, chatId, `✅ Привязка Instagram для ${active} сброшена.`);
    return;
  }

  const meRes = await fetch(
    `${IG_API_BASE}/me?fields=user_id,username,account_type,followers_count,media_count&access_token=${encodeURIComponent(arg)}`
  );
  const meData = await meRes.json().catch(() => ({}));
  if (!meRes.ok || meData?.error || !meData?.username) {
    await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: [
        "⚠️ Токен Instagram не прошёл проверку.",
        `Ответ Meta: <i>${escapeHtml(String(meData?.error?.message || `HTTP ${meRes.status}`))}</i>`,
        "",
        "Убедись, что токен выдан в <b>Instagram API with Instagram login</b> (начинается с <code>IGAA...</code>) и скопирован целиком.",
      ].join("\n"),
      parse_mode: "HTML",
    });
    return;
  }

  const nowIso = new Date().toISOString();
  const cfg = {
    access_token: arg,
    user_id: String(meData.user_id || meData.id || ""),
    username: String(meData.username || "").replace(/^@+/, ""),
    account_type: String(meData.account_type || ""),
    connected_at: nowIso,
    refreshed_at: nowIso,
    expires_at: new Date(Date.now() + 60 * 24 * 3600 * 1000).toISOString(),
  };
  await saveInstagramConfig(env, active, cfg);

  const sync = await syncInstagramAnalytics(env, active);
  await tgApi(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text: [
      `✅ <b>Instagram подключён для ${escapeHtml(active)}!</b>`,
      `• Аккаунт: <b>@${escapeHtml(cfg.username)}</b> (${escapeHtml(cfg.account_type || "pro")})`,
      `• Подписчиков: <b>${Number(sync.followers || meData.followers_count || 0).toLocaleString("ru-RU")}</b>`,
      `• Считано публикаций: <b>${Number(sync.posts_synced || 0)}</b>`,
      "",
      "<i>🔒 Рекомендую удалить своё сообщение выше с токеном из истории чата. Бот будет авто-продлевать токен сам.</i>",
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
