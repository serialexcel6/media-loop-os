"""Stage 4.5 — Deep AI Strategist & Micro-Channel Breakout Hunter (pure stdlib, 100% brand-agnostic).

1. Micro-Channel Breakout Hunter (`run_breakout_hunter`):
   Searches YouTube Data API v3 in the active brand's niche for recent (90d) videos from SMALL channels
   (<= 15,000 subscribers) that achieved massive breakout ratios (views / subscribers >= 8x and views >= 10,000),
   meaning the IDEA and HOOK drove viral reach rather than channel size.

2. Deep AI Strategist (`run_weekly_strategy`):
   Synthesizes own-channel winners/losers, audience demographics (gender/geo/peak hours), competitor outliers,
   and micro-channel breakouts using Gemini 2.5 Pro (with Google Search grounding + graceful fallback to 2.5 Flash).
   Outputs structured A/B audience & format tests + next-week directives saved to Cloudflare D1 and Drive 06-ANALYTICS/.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import tempfile
from typing import Any
import urllib.error
import urllib.parse
import urllib.request

from core.gdrive import ensure_project_tree, get_google_access_token, upsert_file_in_folder
from core.telegram_handoff import send_alert


def _fmt_num(n: int | float) -> str:
    return f"{int(round(n)):,}".replace(",", " ")


def _worker_api(method: str, path: str, payload: dict[str, Any] | None = None) -> dict[str, Any] | None:
    worker_url = os.environ.get("WORKER_URL", "").strip().rstrip("/")
    worker_secret = os.environ.get("WORKER_API_SECRET", "").strip()
    if not (worker_url and worker_secret):
        return None
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {"X-Worker-Secret": worker_secret, "User-Agent": "MediaLoopOS/4.5"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{worker_url}{path}", data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=45) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _yt_get(access_token: str, endpoint: str, params: dict[str, Any]) -> dict[str, Any]:
    qs = urllib.parse.urlencode(params)
    req = urllib.request.Request(
        f"https://www.googleapis.com/youtube/v3/{endpoint}?{qs}",
        headers={
            "Authorization": f"Bearer {access_token}",
            "Accept": "application/json",
            "User-Agent": "MediaLoopOS/4.5",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _send_tg_html(tg_token: str, tg_chat: str, html_text: str, keyboard: list[list[dict[str, str]]] | None = None) -> None:
    payload: dict[str, Any] = {
        "chat_id": tg_chat,
        "text": html_text[:3950],
        "parse_mode": "HTML",
        "disable_web_page_preview": True,
    }
    if keyboard:
        payload["reply_markup"] = {"inline_keyboard": keyboard}
    req = urllib.request.Request(
        f"https://api.telegram.org/bot{tg_token}/sendMessage",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json", "User-Agent": "MediaLoopOS/4.5"},
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        resp.read()


def _esc(s: Any) -> str:
    return (
        str(s or "")
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
    )


def _call_gemini_deep(prompt: str) -> dict[str, Any]:
    """Calls Gemini 2.5 Pro with Google Search grounding; falls back cleanly to 2.5 Flash on quota/429."""
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("Missing GEMINI_API_KEY for AI Strategist")

    models = [
        ("gemini-2.5-pro", True),
        ("gemini-2.5-flash", True),
        ("gemini-2.5-flash", False),
    ]
    last_err = ""
    for model, use_search in models:
        body: dict[str, Any] = {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {"temperature": 0.4},
        }
        if use_search:
            body["tools"] = [{"google_search": {}}]
        else:
            body["generationConfig"]["responseMimeType"] = "application/json"

        req = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}",
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json", "User-Agent": "MediaLoopOS/4.5"},
        )
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            parts = data.get("candidates", [{}])[0].get("content", {}).get("parts", [])
            raw = "\n".join(str(p.get("text", "")) for p in parts if p.get("text")).strip()
            raw = re.sub(r"^```(?:json)?|```$", "", raw, flags=re.IGNORECASE | re.MULTILINE).strip()
            s, e = raw.find("{"), raw.rfind("}")
            if s != -1 and e > s:
                parsed = json.loads(raw[s : e + 1])
                parsed["_model"] = model
                return parsed
            last_err = f"{model}: non-JSON response"
        except Exception as exc:
            last_err = f"{model}: {exc}"
            print(f"[strategist] {last_err} — trying fallback...", flush=True)
    raise RuntimeError(f"All Gemini strategist models failed: {last_err[:300]}")


def _build_niche_queries(profile: dict[str, Any]) -> list[str]:
    niche = str(profile.get("niche") or "educational psychology shorts").strip()
    pillars = profile.get("content_pillars") or []
    queries = []
    base = " ".join(niche.replace(",", " ").split()[:5])
    if base:
        queries.append(f"{base} shorts")
    for p in pillars[:2]:
        clean = " ".join(str(p).replace(":", " ").replace(",", " ").split()[:4])
        if clean:
            queries.append(clean)
    return queries[:3] or ["psychology shorts"]


def hunt_micro_channel_breakouts(
    yt_token: str,
    profile: dict[str, Any],
    max_subs: int = 15000,
    min_views: int = 10000,
    min_ratio: float = 8.0,
) -> list[dict[str, Any]]:
    """Finds recent videos on small channels (<=15K subs) with massive views-to-subs breakout ratios."""
    since_iso = (datetime.now(timezone.utc) - timedelta(days=90)).strftime("%Y-%m-%dT00:00:00Z")
    lang = str(profile.get("language") or "").strip().lower()
    queries = _build_niche_queries(profile)

    video_ids: list[str] = []
    seen_vids: set[str] = set()
    for q in queries:
        params: dict[str, Any] = {
            "part": "snippet",
            "type": "video",
            "q": q,
            "order": "viewCount",
            "publishedAfter": since_iso,
            "maxResults": 15,
            "videoDuration": "short",
        }
        if lang in ("uk", "ru", "en", "es", "de", "pl"):
            params["relevanceLanguage"] = lang
        try:
            res = _yt_get(yt_token, "search", params)
            for item in res.get("items") or []:
                vid = str(item.get("id", {}).get("videoId", "")).strip()
                if vid and vid not in seen_vids:
                    seen_vids.add(vid)
                    video_ids.append(vid)
        except Exception as exc:
            print(f"[breakout] Search warning for '{q}': {exc}", flush=True)

    if not video_ids:
        return []

    # Fetch video stats in batches of 45
    vid_items: list[dict[str, Any]] = []
    for i in range(0, len(video_ids), 45):
        batch = video_ids[i : i + 45]
        try:
            vdata = _yt_get(yt_token, "videos", {"part": "snippet,statistics", "id": ",".join(batch)})
            vid_items.extend(vdata.get("items") or [])
        except Exception as exc:
            print(f"[breakout] Videos stats warning: {exc}", flush=True)

    ch_ids = sorted({str(v.get("snippet", {}).get("channelId", "")).strip() for v in vid_items if v.get("snippet", {}).get("channelId")})
    ch_map: dict[str, dict[str, Any]] = {}
    for i in range(0, len(ch_ids), 45):
        batch = ch_ids[i : i + 45]
        try:
            cdata = _yt_get(yt_token, "channels", {"part": "snippet,statistics", "id": ",".join(batch)})
            for c in cdata.get("items") or []:
                cid = str(c.get("id", ""))
                st = c.get("statistics") or {}
                snip = c.get("snippet") or {}
                if st.get("hiddenSubscriberCount"):
                    continue
                subs = int(st.get("subscriberCount", 0) or 0)
                ch_map[cid] = {
                    "title": str(snip.get("title", "")).strip(),
                    "handle": str(snip.get("customUrl", "")).strip() or cid,
                    "subs": subs,
                }
        except Exception as exc:
            print(f"[breakout] Channels stats warning: {exc}", flush=True)

    breakouts: list[dict[str, Any]] = []
    for v in vid_items:
        snip = v.get("snippet") or {}
        st = v.get("statistics") or {}
        cid = str(snip.get("channelId", ""))
        ch = ch_map.get(cid)
        if not ch:
            continue
        subs = ch["subs"]
        views = int(st.get("viewCount", 0) or 0)
        if subs <= 0 or subs > max_subs or views < min_views:
            continue
        ratio = round(views / max(subs, 50), 1)
        if ratio < min_ratio:
            continue
        vid = str(v.get("id", ""))
        breakouts.append(
            {
                "video_id": vid,
                "title": str(snip.get("title", "")).strip(),
                "url": f"https://www.youtube.com/shorts/{vid}",
                "published_at": str(snip.get("publishedAt", ""))[:10],
                "views": views,
                "likes": int(st.get("likeCount", 0) or 0),
                "comments": int(st.get("commentCount", 0) or 0),
                "channel_title": ch["title"],
                "handle": ch["handle"] if ch["handle"].startswith("@") else f"@{ch['handle']}",
                "subs": subs,
                "breakout_ratio": ratio,
            }
        )

    breakouts.sort(key=lambda x: (x["breakout_ratio"], x["views"]), reverse=True)
    return breakouts[:8]


def run_breakout_hunter(brand_slug: str) -> int:
    """Standalone trigger for Micro-Channel Breakout Hunter (small channels with viral videos)."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    yt_token = get_google_access_token("YT_REFRESH_TOKEN") or get_google_access_token("GOOGLE_REFRESH_TOKEN")
    if not yt_token:
        raise RuntimeError("Missing YouTube OAuth token for breakout_hunter")

    ctx = _worker_api("GET", f"/api/strategy/context?brand={urllib.parse.quote(brand_slug)}") or {}
    profile = ctx.get("brand") or {}
    breakouts = hunt_micro_channel_breakouts(yt_token, profile)

    if breakouts:
        _worker_api(
            "POST",
            "/api/strategy/save",
            {
                "brand_slug": brand_slug,
                "breakouts": breakouts,
            },
        )

    if tg_token and tg_chat:
        if not breakouts:
            send_alert(
                tg_token,
                tg_chat,
                f"🚀 Малые прорывы ({brand_slug}): за последние 90 дней не нашлось роликов с соотношением ≥8× на малых каналах (≤15K подп.).",
            )
            return 0

        lines = [
            f"🚀 <b>Малые каналы-прорывы ({_esc(brand_slug)})</b>",
            "<i>Каналы до 15K подписчиков, у которых выстрелила именно ИДЕЯ и ХУК:</i>",
            "",
        ]
        for i, b in enumerate(breakouts[:6], 1):
            lines.append(
                f"{i}. <a href=\"{_esc(b['url'])}\">{_esc(b['title'][:75])}</a>\n"
                f"   🔥 <b>{_fmt_num(b['views'])}</b> просм. при <b>{_fmt_num(b['subs'])}</b> подп. (<b>{b['breakout_ratio']}×</b>) • {_esc(b['handle'])}"
            )
        lines.extend(
            [
                "",
                "<i>Эти прорывы сохранены в базу и автоматически учтутся в 🧠 ИИ-Стратегии и 📡 Темах дня.</i>",
            ]
        )
        _send_tg_html(
            tg_token,
            tg_chat,
            "\n".join(lines),
            keyboard=[
                [
                    {"text": "🧠 Запустить ИИ-Стратегию", "callback_data": "strategy_run:now"},
                    {"text": "📡 Подобрать темы", "callback_data": "discover_signals:3"},
                ]
            ],
        )
    return 0


def run_weekly_strategy(brand_slug: str, silent: bool = False) -> int:
    """Runs the Deep AI Strategist (Gemini 2.5 Pro + Search) across analytics, audience, competitors & breakouts."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    yt_token = get_google_access_token("YT_REFRESH_TOKEN") or get_google_access_token("GOOGLE_REFRESH_TOKEN")
    g_token = get_google_access_token("GOOGLE_REFRESH_TOKEN")

    ctx = _worker_api("GET", f"/api/strategy/context?brand={urllib.parse.quote(brand_slug)}") or {}
    profile = ctx.get("brand") or {}
    videos = ctx.get("videos") or []
    audience = ctx.get("audience_profile") or {}
    outliers = ctx.get("competitor_outliers") or []
    breakouts = ctx.get("breakouts") or []

    # Refresh micro-channel breakouts live if YouTube token is present
    if yt_token:
        try:
            fresh_breakouts = hunt_micro_channel_breakouts(yt_token, profile)
            if fresh_breakouts:
                breakouts = fresh_breakouts
        except Exception as exc:
            print(f"[strategist] Breakout hunter warning (continuing): {exc}", flush=True)

    top_videos = sorted(videos, key=lambda v: int(v.get("views") or 0), reverse=True)[:12]
    low_videos = sorted(videos, key=lambda v: int(v.get("views") or 0))[:6] if len(videos) >= 8 else []

    prompt = f"""You are the Chief Content Strategist & Growth Researcher for a faceless digital media brand.
Think deeply and analytically (do NOT give generic advice — base EVERY conclusion on the real numbers below and live Google Search trends).

BRAND PASSPORT:
- Slug: {brand_slug}
- Display Name: {profile.get('display_name', brand_slug)}
- Language: {profile.get('language_name', profile.get('language', 'en'))}
- Niche: {profile.get('niche', '')}
- Pillars: {json.dumps(profile.get('content_pillars', []), ensure_ascii=False)}

OWN CHANNEL TOP PERFORMERS:
{json.dumps([{k: v.get(k) for k in ('platform', 'title', 'views', 'likes', 'saves', 'shares', 'avg_watch_sec', 'full_watch_rate', 'duration_sec')} for v in top_videos], ensure_ascii=False)}

OWN CHANNEL LOWER PERFORMERS:
{json.dumps([{k: v.get(k) for k in ('platform', 'title', 'views', 'likes', 'avg_watch_sec', 'full_watch_rate')} for v in low_videos], ensure_ascii=False)}

AUDIENCE DEMOGRAPHICS & PEAK HOURS:
{json.dumps(audience, ensure_ascii=False)}

COMPETITOR OUTLIERS (already tracked channels):
{json.dumps(outliers[:8], ensure_ascii=False)}

MICRO-CHANNEL BREAKOUTS (small channels <=15K subs with 8x-1000x viral videos — proof of strong idea/hook):
{json.dumps(breakouts[:6], ensure_ascii=False)}

TASK:
1. Analyze WHY top videos won and WHY lower performers lost (psychological tension, hook structure, pacing, topic fatigue).
2. Design concrete A/B AUDIENCE & FORMAT TESTS for the next 7 days — explicitly balancing gender/segment targeting based on real demographics (e.g., female-focused trigger vs male-focused trigger vs universal trigger, short video vs carousel).
3. Extract actionable niche gaps from the Micro-Channel Breakouts & live trends (what ideas to ethically adapt into our brand's unique voice).
4. Write 4-5 razor-sharp DIRECTIVES for our daily signal generator (/signals) and scriptwriter (/new) for the coming week.

Return ONLY valid JSON (in Russian for executive readability, while keeping any topic titles in the brand's target language):
{{
  "executive_summary": "2-3 crisp sentences on the channel's exact state and biggest growth lever right now",
  "winning_patterns": ["pattern 1 with concrete reason", "pattern 2", "pattern 3"],
  "avoid_patterns": ["weak pattern 1", "weak pattern 2"],
  "audience_experiments": [
    {{"segment": "Женская аудитория / Мужская / Универсальный", "hypothesis": "what we test this week", "format": "Reels/Shorts/Carousel", "success_metric": "досмотр / сохранения / подписки"}}
  ],
  "breakout_opportunities": [
    {{"source_title": "...", "why_it_exploded": "...", "our_angle": "how to adapt cleanly for our brand"}}
  ],
  "next_week_directives": [
    "Directive 1 for /signals and /new",
    "Directive 2",
    "Directive 3",
    "Directive 4"
  ]
}}"""

    strategy = _call_gemini_deep(prompt)
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    strategy["generated_at"] = datetime.now(timezone.utc).isoformat()
    strategy["date"] = today

    # Save to D1 via Worker
    _worker_api(
        "POST",
        "/api/strategy/save",
        {
            "brand_slug": brand_slug,
            "strategy": strategy,
            "breakouts": breakouts,
        },
    )

    # Save full Markdown brief to Google Drive 06-ANALYTICS/ (overwrite same-day cleanly)
    if g_token:
        try:
            tree = ensure_project_tree(g_token, brand_slug)
            md_lines = [
                f"# Weekly AI Strategy Brief — {brand_slug} ({today})",
                f"_Model: {strategy.get('_model', 'gemini')}_",
                "",
                "## Executive Summary",
                str(strategy.get("executive_summary", "")),
                "",
                "## Winning Patterns",
                *[f"- {x}" for x in (strategy.get("winning_patterns") or [])],
                "",
                "## Avoid / Fatigued Patterns",
                *[f"- {x}" for x in (strategy.get("avoid_patterns") or [])],
                "",
                "## Audience & Format A/B Experiments",
                *[
                    f"- **{e.get('segment', '')}** ({e.get('format', '')}): {e.get('hypothesis', '')} — KPI: {e.get('success_metric', '')}"
                    for e in (strategy.get("audience_experiments") or [])
                ],
                "",
                "## Micro-Channel Breakout Opportunities",
                *[
                    f"- **{b.get('source_title', '')}** → {b.get('our_angle', '')} _(Почему выстрелило: {b.get('why_it_exploded', '')})_"
                    for b in (strategy.get("breakout_opportunities") or [])
                ],
                "",
                "## Directives for /signals & /new",
                *[f"- {d}" for d in (strategy.get("next_week_directives") or [])],
                "",
            ]
            with tempfile.TemporaryDirectory() as tmpdir:
                md_path = Path(tmpdir) / f"weekly_strategy_{today}.md"
                md_path.write_text("\n".join(md_lines), encoding="utf-8")
                upsert_file_in_folder(g_token, md_path, tree["analytics_root"], md_path.name, "text/markdown")
        except Exception as exc:
            print(f"[strategist] Drive save warning: {exc}", flush=True)

    # Send crisp iPhone report to Telegram
    if tg_token and tg_chat and not silent:
        blocks = [
            f"🧠 <b>ИИ-Стратегия недели ({_esc(brand_slug)})</b>",
            f"<i>Модель: {_esc(strategy.get('_model', 'gemini'))} • Обновлено: {today}</i>",
            "",
            _esc(strategy.get("executive_summary", "")),
        ]
        wins = strategy.get("winning_patterns") or []
        if wins:
            blocks.append("\n<b>🔥 Что усиливаем:</b>\n" + "\n".join(f"• {_esc(w)}" for w in wins[:3]))
        exps = strategy.get("audience_experiments") or []
        if exps:
            blocks.append(
                "\n<b>🧪 A/B-тесты аудитории:</b>\n"
                + "\n".join(
                    f"• <b>{_esc(e.get('segment', ''))}</b> ({_esc(e.get('format', ''))}): {_esc(e.get('hypothesis', ''))}"
                    for e in exps[:3]
                )
            )
        opps = strategy.get("breakout_opportunities") or []
        if opps:
            blocks.append(
                "\n<b>🚀 Идеи из малых каналов-прорывов:</b>\n"
                + "\n".join(f"• {_esc(o.get('our_angle', ''))}" for o in opps[:3])
            )
        dirs = strategy.get("next_week_directives") or []
        if dirs:
            blocks.append("\n<b>🎯 Директивы (уже вшиты в /signals):</b>\n" + "\n".join(f"• {_esc(d)}" for d in dirs[:4]))

        _send_tg_html(
            tg_token,
            tg_chat,
            "\n".join(blocks),
            keyboard=[
                [
                    {"text": "📡 Подобрать 3 темы по стратегии", "callback_data": "discover_signals:3"},
                ],
                [
                    {"text": "🚀 Малые прорывы", "callback_data": "comp_breakouts:run"},
                    {"text": "📅 Календарь 14 дн.", "callback_data": "queue_view:14d"},
                ],
            ],
        )

    return 0
