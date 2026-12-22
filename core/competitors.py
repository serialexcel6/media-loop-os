"""Stage 4.1.2 Brand-Agnostic Competitor Intelligence & Outlier Engine (pure stdlib).

Discovers niche competitors, computes Outlier Scores (views / channel median),
deconstructs winning hooks via Gemini, syncs results to Cloudflare D1, archives
portable self-learning reports into MediaLoop-OS/PROJECTS/<brand>/06-ANALYTICS/,
and sends human-friendly localized Telegram reports (en / uk / ru).
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import statistics
import tempfile
from typing import Any
import urllib.error
import urllib.parse
import urllib.request
from core.http_retry import urlopen_with_retry

from core.analytics import parse_iso8601_duration
from core.gdrive import ensure_project_tree, get_google_access_token, upsert_file_in_folder
from core.telegram_handoff import send_alert


UI_STRINGS: dict[str, dict[str, str]] = {
    "en": {
        "lang_label": "English",
        "no_comps": "No competitors tracked yet for {brand}. Tap «Discover Competitors» inside 🕵️ Competitors.",
        "scan_title": "✅ Competitor analysis ready ({brand})",
        "scan_stats": "Channels checked: {ch} | Breakthrough videos found: {cnt}",
        "scan_top_hdr": "🔥 Top 3 hits (how many times above the channel's usual views):",
        "scan_item": "{i}. {score}× above normal ({views} instead of usual {med}) — {handle}\n   «{title}»",
        "scan_why": "   💡 Why it worked: {hook}",
        "scan_footer": "🧠 Saved to system memory & Google Drive — AI will automatically reuse these winning hook mechanics in «📡 Daily Signals» and «🎬 New Post».",
        "btn_signals": "📡 Generate 3 topics from these hits",
        "btn_manage": "📋 Manage competitor list",
        "disc_title": "🔎 Found strong competitors for {brand} (query: {query}):",
        "disc_hint": "Tap any channel below to add it to your tracking list:",
        "disc_subs": "subs",
        "disc_add_btn": "➕ Add {handle} ({subs} subs)",
        "disc_none": "No YouTube channels found for query: {query}",
        "disc_no_handles": "Found channels for «{query}», but none had public @handles.",
    },
    "uk": {
        "lang_label": "Ukrainian",
        "no_comps": "Для {brand} ще немає конкурентів. Натисни «🔎 Знайти ще» в розділі 🕵️ Конкуренти.",
        "scan_title": "✅ Аналіз конкурентів готовий ({brand})",
        "scan_stats": "Перевірено каналів: {ch} | Знайдено роликів, що вистрілили: {cnt}",
        "scan_top_hdr": "🔥 Топ-3 хіти (у скільки разів ролик набрав більше норми свого каналу):",
        "scan_item": "{i}. У {score}× більше норми ({views} замість звичайних {med}) — {handle}\n   «{title}»",
        "scan_why": "   💡 Чому спрацювало: {hook}",
        "scan_footer": "🧠 Розбори збережено в пам'ять системи та на Google Диск — бот автоматично використає ці прийоми у «📡 Теми дня» та «🎬 Новий ролик».",
        "btn_signals": "📡 Зробити 3 теми на основі цих хітів",
        "btn_manage": "📋 Керувати списком конкурентів",
        "disc_title": "🔎 Знайдено конкурентів для {brand} (запит: {query}):",
        "disc_hint": "Натисни на потрібний канал, щоб додати його у свій список:",
        "disc_subs": "підп.",
        "disc_add_btn": "➕ Додати {handle} ({subs} підп.)",
        "disc_none": "За запитом «{query}» YouTube-каналів не знайдено.",
        "disc_no_handles": "Знайдено канали за «{query}», але без публічних @handle.",
    },
    "ru": {
        "lang_label": "Russian",
        "no_comps": "Для {brand} пока нет конкурентов. Нажми «🔎 Найти ещё» в разделе 🕵️ Конкуренты.",
        "scan_title": "✅ Анализ конкурентов готов ({brand})",
        "scan_stats": "Проверено каналов: {ch} | Найдено выстреливших роликов: {cnt}",
        "scan_top_hdr": "🔥 Топ-3 хита (во сколько раз ролик набрал больше обычного для своего канала):",
        "scan_item": "{i}. В {score}× больше обычного ({views} вместо обычных {med}) — {handle}\n   «{title}»",
        "scan_why": "   💡 Почему сработало: {hook}",
        "scan_footer": "🧠 Разборы сохранены в память системы и на Google Диск — бот автоматически использует эти приёмы в «📡 Темы дня» и «🎬 Новый ролик».",
        "btn_signals": "📡 Сделать 3 темы на основе этих хитов",
        "btn_manage": "📋 Управлять списком конкурентов",
        "disc_title": "🔎 Найдены конкуренты для {brand} (запрос: {query}):",
        "disc_hint": "Нажми на нужный канал ниже, чтобы добавить его в отслеживание:",
        "disc_subs": "подп.",
        "disc_add_btn": "➕ Добавить {handle} ({subs} подп.)",
        "disc_none": "По запросу «{query}» YouTube-каналов не найдено.",
        "disc_no_handles": "Найдены каналы по «{query}», но у них нет публичных @handle.",
    },
}


def _fmt_num(n: int) -> str:
    return f"{int(n or 0):,}".replace(",", " ")


def _ui(lang: str) -> dict[str, str]:
    return UI_STRINGS.get(str(lang or "en").lower(), UI_STRINGS["en"])


def _send_tg_message(tg_token: str, tg_chat: str, text: str, keyboard: list[list[dict[str, str]]] | None = None) -> None:
    payload: dict[str, Any] = {"chat_id": tg_chat, "text": text}
    if keyboard:
        payload["reply_markup"] = {"inline_keyboard": keyboard}
    req = urllib.request.Request(
        f"https://api.telegram.org/bot{tg_token}/sendMessage",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    urlopen_with_retry(req, timeout=20).read()


def _yt_get(access_token: str, endpoint: str, params: dict[str, Any]) -> dict[str, Any]:
    qs = urllib.parse.urlencode(params)
    req = urllib.request.Request(
        f"https://www.googleapis.com/youtube/v3/{endpoint}?{qs}",
        headers={
            "Authorization": f"Bearer {access_token}",
            "Accept": "application/json",
            "User-Agent": "MediaLoopOS/4.1",
        },
    )
    with urlopen_with_retry(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _worker_api(method: str, path: str, payload: dict[str, Any] | None = None) -> dict[str, Any] | None:
    worker_url = os.environ.get("WORKER_URL", "").strip().rstrip("/")
    worker_secret = os.environ.get("WORKER_API_SECRET", "").strip()
    if not (worker_url and worker_secret):
        return None
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {"X-Worker-Secret": worker_secret, "User-Agent": "MediaLoopOS/4.1"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{worker_url}{path}", data=data, method=method, headers=headers)
    with urlopen_with_retry(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def compute_outlier_score(views: int, median_views: int) -> float:
    """Computes views / median_views safely (returns 1.0 if median is 0)."""
    if median_views <= 0:
        return 1.0
    return round(float(views) / float(median_views), 2)


def fetch_competitor_channel(access_token: str, handle: str, max_videos: int = 20) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Fetches a public YouTube channel by @handle, its median views, and Outlier Scores."""
    clean_handle = handle.strip().lstrip("@")
    if not clean_handle:
        return {}, []

    ch_data = _yt_get(
        access_token,
        "channels",
        {"part": "snippet,contentDetails,statistics", "forHandle": clean_handle},
    )
    items = ch_data.get("items") or []
    if not items:
        return {}, []

    ch = items[0]
    stats = ch.get("statistics") or {}
    uploads = ch.get("contentDetails", {}).get("relatedPlaylists", {}).get("uploads", "")
    ch_info: dict[str, Any] = {
        "handle": f"@{clean_handle}",
        "channel_id": str(ch.get("id", "")),
        "channel_title": str(ch.get("snippet", {}).get("title", "")),
        "subscribers": int(stats.get("subscriberCount", 0) or 0),
        "median_views": 0,
    }
    if not uploads:
        return ch_info, []

    pl = _yt_get(
        access_token,
        "playlistItems",
        {"part": "contentDetails", "playlistId": uploads, "maxResults": max(5, min(30, max_videos))},
    )
    vids = [
        str(it.get("contentDetails", {}).get("videoId", "")).strip()
        for it in (pl.get("items") or [])
    ]
    vids = [v for v in vids if v]
    if not vids:
        return ch_info, []

    vd = _yt_get(
        access_token,
        "videos",
        {"part": "snippet,statistics,contentDetails", "id": ",".join(vids[:30])},
    )

    rows: list[dict[str, Any]] = []
    for item in vd.get("items") or []:
        vid = str(item.get("id", "")).strip()
        if not vid:
            continue
        snip = item.get("snippet") or {}
        vst = item.get("statistics") or {}
        dur = parse_iso8601_duration(str(item.get("contentDetails", {}).get("duration", "")))
        views = int(vst.get("viewCount", 0) or 0)
        rows.append(
            {
                "platform": "youtube",
                "handle": ch_info["handle"],
                "video_id": vid,
                "title": str(snip.get("title", "")).strip(),
                "url": f"https://www.youtube.com/shorts/{vid}" if dur <= 180 else f"https://www.youtube.com/watch?v={vid}",
                "published_at": str(snip.get("publishedAt", "")).strip() or None,
                "duration_sec": dur,
                "views": views,
                "likes": int(vst.get("likeCount", 0) or 0),
                "comments": int(vst.get("commentCount", 0) or 0),
            }
        )

    view_counts = [r["views"] for r in rows if r["views"] > 0]
    median_v = int(statistics.median(view_counts)) if view_counts else 0
    ch_info["median_views"] = median_v
    for r in rows:
        r["median_views"] = median_v
        r["outlier_score"] = compute_outlier_score(r["views"], median_v)

    rows.sort(key=lambda x: (x["outlier_score"], x["views"]), reverse=True)
    return ch_info, rows


def analyze_outliers_with_gemini(
    gemini_key: str,
    brand_profile: dict[str, Any],
    outliers: list[dict[str, Any]],
    ui_lang: str = "en",
) -> list[dict[str, Any]]:
    """Deconstructs top outlier titles/metrics into reusable hook patterns & original brand adaptations."""
    if not (gemini_key and outliers):
        return outliers

    top_slice = outliers[:6]
    summary_lines = [
        f"{i + 1}. id={o['video_id']} | {o['handle']} | {o['outlier_score']}x ({o['views']} views vs {o['median_views']} median, {o['duration_sec']}s) | title: {o['title']}"
        for i, o in enumerate(top_slice)
    ]
    niche = str(brand_profile.get("niche") or "editorial media")
    lang = str(brand_profile.get("language_name") or "English")
    tone = str(brand_profile.get("tone") or "clear, grounded")
    report_lang = _ui(ui_lang)["lang_label"]

    prompt = (
        f"You are a data-driven media analyst for a brand in this niche: {niche}.\n"
        f"Brand content language: {lang}. Brand tone: {tone}.\n"
        f"Write hook_pattern and retention_driver in clear, concise {report_lang}.\n\n"
        f"Analyze these high-Outlier-Score competitor videos:\n"
        + "\n".join(summary_lines)
        + "\n\nReturn ONLY valid JSON: {\"items\": [{\"video_id\": \"...\", "
        "\"hook_pattern\": \"short plain-language explanation of why the title/hook stopped the scroll\", "
        "\"retention_driver\": \"core structural or curiosity mechanism\", "
        "\"adaptation_angle\": \"an ORIGINAL, non-copied topic angle tailored to our brand\"}]}"
    )

    body = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": 0.4, "responseMimeType": "application/json"},
    }
    last_exc: Exception | None = None
    for model in ("gemini-4-hydrogen", "gemini-3.8-flash", "gemini-flash-latest", "gemini-3.5-flash-lite"):
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        req = urllib.request.Request(
            url,
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json", "x-goog-api-key": gemini_key},
        )
        try:
            with urlopen_with_retry(req, timeout=45) as resp:
                raw = json.loads(resp.read().decode("utf-8"))
            text = str(raw["candidates"][0]["content"]["parts"][0]["text"] or "").strip()
            if text.startswith("```"):
                text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.I).strip()
            s_idx, e_idx = text.find("{"), text.rfind("}")
            if s_idx != -1 and e_idx > s_idx:
                text = text[s_idx : e_idx + 1]
            parsed = json.loads(text)
            by_id = {str(it.get("video_id", "")): it for it in (parsed.get("items") or [])}
            for o in top_slice:
                if o["video_id"] in by_id:
                    o["analysis"] = by_id[o["video_id"]]
            last_exc = None
            break
        except Exception as exc:
            last_exc = exc
            continue
    if last_exc is not None:
        print(f"[competitors] Gemini analysis warning (continuing): {last_exc}", flush=True)
    return outliers


def build_competitors_markdown(
    brand_slug: str,
    today: str,
    channels: list[dict[str, Any]],
    outliers: list[dict[str, Any]],
) -> str:
    """Builds portable self-learning competitor breakdown for PROJECTS/<slug>/06-ANALYTICS/."""
    lines = [
        f"# Competitor Intelligence & Outlier Report — {brand_slug} ({today})",
        "",
        "## Tracked Channels",
    ]
    for c in channels:
        lines.append(
            f"- **{c['handle']}** ({c.get('channel_title', '')}) — "
            f"{c.get('subscribers', 0)} subs | median {c.get('median_views', 0)} views"
        )
    lines.extend(["", "## Top Breakthrough Outliers (Views / Channel Median)"])
    for i, o in enumerate(outliers[:10], 1):
        lines.append(
            f"{i}. **{o['outlier_score']}x** | {o['handle']} — **{o['title']}** "
            f"({o['views']} views vs {o['median_views']} median, {o['likes']} likes, {o['duration_sec']}s)"
        )
        an = o.get("analysis") or {}
        if an.get("hook_pattern"):
            lines.append(f"   - Hook pattern: {an['hook_pattern']}")
        if an.get("retention_driver"):
            lines.append(f"   - Retention driver: {an['retention_driver']}")
        if an.get("adaptation_angle"):
            lines.append(f"   - Original adaptation: {an['adaptation_angle']}")
    lines.append("")
    return "\n".join(lines)


def run_sync_competitors(brand_slug: str) -> int:
    """Scans tracked competitors for brand_slug, computes Outlier Scores, syncs D1 + Drive 06-ANALYTICS/."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    yt_token = get_google_access_token("YT_REFRESH_TOKEN") or get_google_access_token("GOOGLE_REFRESH_TOKEN")
    g_token = get_google_access_token("GOOGLE_REFRESH_TOKEN")
    if not yt_token:
        raise RuntimeError("Missing YouTube OAuth token for sync_competitors")

    comp_resp = _worker_api("GET", f"/api/competitors?brand={urllib.parse.quote(brand_slug)}") or {}
    comp_list = comp_resp.get("competitors") or []
    ui_lang = str(comp_resp.get("ui_lang") or "en").lower()
    strings = _ui(ui_lang)

    brand_resp = _worker_api("GET", f"/api/brands/{urllib.parse.quote(brand_slug)}") or {}
    brand_profile = brand_resp.get("brand") or {}

    if not comp_list:
        if tg_token and tg_chat:
            send_alert(tg_token, tg_chat, strings["no_comps"].format(brand=brand_slug))
        return 0

    scanned_channels: list[dict[str, Any]] = []
    all_outliers: list[dict[str, Any]] = []
    yt_comps = [c for c in comp_list if str(c.get("platform") or "youtube").strip().lower() == "youtube"]
    for c in yt_comps[:15]:
        handle = str(c.get("handle", "")).strip()
        if not handle:
            continue
        try:
            ch_info, vids = fetch_competitor_channel(yt_token, handle, max_videos=20)
            if ch_info:
                scanned_channels.append(ch_info)
            strong = [v for v in vids if v["outlier_score"] >= 2.0]
            all_outliers.extend(strong[:4] if strong else vids[:2])
        except Exception as exc:
            print(f"[competitors] Skipping {handle}: {exc}", flush=True)

    all_outliers.sort(key=lambda x: (x["outlier_score"], x["views"]), reverse=True)
    top_outliers = analyze_outliers_with_gemini(gemini_key, brand_profile, all_outliers[:12], ui_lang=ui_lang)

    _worker_api(
        "POST",
        "/api/competitors/sync",
        {"brand_slug": brand_slug, "channels": scanned_channels, "outliers": top_outliers},
    )

    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if g_token and scanned_channels:
        try:
            tree = ensure_project_tree(g_token, brand_slug)
            folder_id = tree["analytics_root"]
            md_text = build_competitors_markdown(brand_slug, today, scanned_channels, top_outliers)
            with tempfile.TemporaryDirectory() as tmpdir:
                tmp = Path(tmpdir)
                md_path = tmp / f"competitors_{today}.md"
                json_path = tmp / f"competitors_{today}.json"
                md_path.write_text(md_text, encoding="utf-8")
                json_path.write_text(
                    json.dumps({"brand_slug": brand_slug, "date": today, "channels": scanned_channels, "outliers": top_outliers}, ensure_ascii=False, indent=2),
                    encoding="utf-8",
                )
                upsert_file_in_folder(g_token, md_path, folder_id, md_path.name, "text/markdown")
                upsert_file_in_folder(g_token, json_path, folder_id, json_path.name, "application/json")
        except Exception as exc:
            print(f"[competitors] Drive archive warning: {exc}", flush=True)

    if tg_token and tg_chat:
        top3 = top_outliers[:3]
        lines = [
            strings["scan_title"].format(brand=brand_slug),
            strings["scan_stats"].format(ch=len(scanned_channels), cnt=len(top_outliers)),
            "",
            strings["scan_top_hdr"],
        ]
        for i, o in enumerate(top3, 1):
            lines.append(
                strings["scan_item"].format(
                    i=i,
                    score=f"{float(o['outlier_score']):.1f}",
                    views=_fmt_num(o["views"]),
                    med=_fmt_num(o["median_views"]),
                    handle=o["handle"],
                    title=str(o["title"])[:65],
                )
            )
            an = o.get("analysis") or {}
            if an.get("hook_pattern"):
                lines.append(strings["scan_why"].format(hook=str(an["hook_pattern"])[:110]))
        lines.extend(["", strings["scan_footer"]])
        _send_tg_message(
            tg_token,
            tg_chat,
            "\n".join(lines),
            keyboard=[
                [{"text": strings["btn_signals"], "callback_data": "discover_signals:3"}],
                [{"text": strings["btn_manage"], "callback_data": "comp_manage:list"}],
            ],
        )

    return 0


def run_discover_competitors(brand_slug: str) -> int:
    """Uses the active brand's Niche from D1 to discover strong YouTube channels and sends 1-tap add buttons."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    yt_token = get_google_access_token("YT_REFRESH_TOKEN") or get_google_access_token("GOOGLE_REFRESH_TOKEN")
    if not yt_token:
        raise RuntimeError("Missing YouTube OAuth token for discover_competitors")

    brand_resp = _worker_api("GET", f"/api/brands/{urllib.parse.quote(brand_slug)}") or {}
    profile = brand_resp.get("brand") or {}
    ui_lang = str(brand_resp.get("ui_lang") or "en").lower()
    strings = _ui(ui_lang)

    niche = str(profile.get("niche") or "educational shorts").strip()
    query = " ".join(niche.replace(",", " ").split()[:5])

    search = _yt_get(
        yt_token,
        "search",
        {"part": "snippet", "type": "channel", "q": query, "maxResults": 8, "order": "relevance"},
    )
    ch_ids = [
        str(it.get("id", {}).get("channelId", "")).strip()
        for it in (search.get("items") or [])
    ]
    ch_ids = [c for c in ch_ids if c]
    if not ch_ids:
        if tg_token and tg_chat:
            send_alert(tg_token, tg_chat, strings["disc_none"].format(query=query))
        return 0

    details = _yt_get(
        yt_token,
        "channels",
        {"part": "snippet,statistics", "id": ",".join(ch_ids[:8])},
    )
    candidates: list[dict[str, Any]] = []
    for item in details.get("items") or []:
        snip = item.get("snippet") or {}
        st = item.get("statistics") or {}
        custom = str(snip.get("customUrl", "")).strip()
        if not custom:
            continue
        handle = custom if custom.startswith("@") else f"@{custom}"
        candidates.append(
            {
                "handle": handle,
                "title": str(snip.get("title", "")).strip(),
                "subs": int(st.get("subscriberCount", 0) or 0),
                "views": int(st.get("viewCount", 0) or 0),
            }
        )

    candidates.sort(key=lambda x: x["subs"], reverse=True)
    top = candidates[:6]

    if tg_token and tg_chat:
        if not top:
            send_alert(tg_token, tg_chat, strings["disc_no_handles"].format(query=query))
            return 0
        lines = [
            strings["disc_title"].format(brand=brand_slug, query=query),
            "",
        ]
        keyboard = []
        for c in top:
            subs_fmt = _fmt_num(c["subs"])
            lines.append(f"• {c['handle']} ({c['title'][:35]}) — {subs_fmt} {strings['disc_subs']}")
            keyboard.append(
                [
                    {
                        "text": strings["disc_add_btn"].format(handle=c["handle"], subs=subs_fmt),
                        "callback_data": f"comp_add:{c['handle']}",
                    }
                ]
            )
        lines.extend(["", strings["disc_hint"]])
        _send_tg_message(tg_token, tg_chat, "\n".join(lines), keyboard=keyboard)

    return 0
