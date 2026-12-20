"""Stage 4.6 — Multi-Agent AI Council & Micro-Channel Breakout Hunter (pure stdlib, 100% brand-agnostic).

1. Micro-Channel Breakout Hunter (`run_breakout_hunter`):
   Searches YouTube Data API v3 in the active brand's niche for recent (90d) videos from SMALL channels
   (<= 15,000 subscribers) with massive breakout ratios (views / subscribers >= 8x and views >= 10,000).

2. Multi-Agent Council Debate (`run_council_debate`, alias `run_weekly_strategy`):
   Runs a structured 3-role debate every 48 hours (odd UTC days) or on demand:
   - Role 1 (Strategist): analyzes analytics, audience demographics (F/M), competitor outliers, breakouts & live Search.
   - Role 2 (Loop Auditor): checks real D1 execution logs & previous directives, flags missed tests or metric drops (1-10 health).
   - Role 3 (Editorial Critic): challenges weak hooks, topic fatigue, and off-brand ideas in the Strategist's draft.
   - Round 2 Consensus: Strategist responds to Auditor + Critic objections and outputs agreed directives for /signals & /new.
   Full debate transcript saved to Drive 06-ANALYTICS/council_debate_YYYY-MM-DD.md; consensus saved to D1.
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
    headers = {"X-Worker-Secret": worker_secret, "User-Agent": "MediaLoopOS/4.6"}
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
            "User-Agent": "MediaLoopOS/4.6",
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
        headers={"Content-Type": "application/json", "User-Agent": "MediaLoopOS/4.6"},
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


def _call_gemini_role(prompt: str, prefer_pro: bool = True, allow_search: bool = False) -> dict[str, Any]:
    """Calls Gemini in a clean isolated role context (Pro -> Flash fallback)."""
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("Missing GEMINI_API_KEY for AI Council")

    chain: list[tuple[str, bool]] = []
    if prefer_pro:
        chain.append(("gemini-4-neon", allow_search))
        chain.append(("gemini-4-hydrogen", allow_search))
        chain.append(("gemini-3.8-flash", allow_search))
    else:
        chain.append(("gemini-4-hydrogen", allow_search))
        chain.append(("gemini-3.8-flash", allow_search))
    chain.append(("gemini-3.6-flash", allow_search))
    chain.append(("gemini-flash-latest", allow_search))
    if allow_search:
        chain.append(("gemini-3.8-flash", False))
        chain.append(("gemini-flash-latest", False))
    chain.append(("gemini-3.5-flash-lite", False))
    chain.append(("gemini-2.5-flash-lite", False))

    last_err = ""
    for model, use_search in chain:
        body: dict[str, Any] = {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {"temperature": 0.35},
        }
        if use_search:
            body["tools"] = [{"google_search": {}}]
        else:
            body["generationConfig"]["responseMimeType"] = "application/json"

        req = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}",
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json", "User-Agent": "MediaLoopOS/4.6"},
        )
        try:
            with urllib.request.urlopen(req, timeout=110) as resp:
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
            print(f"[council] {last_err} — trying fallback...", flush=True)
    raise RuntimeError(f"All Gemini council models failed: {last_err[:300]}")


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
    """Standalone trigger for Micro-Channel Breakout Hunter."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    yt_token = get_google_access_token("YT_REFRESH_TOKEN") or get_google_access_token("GOOGLE_REFRESH_TOKEN")
    if not yt_token:
        raise RuntimeError("Missing YouTube OAuth token for breakout_hunter")

    ctx = _worker_api("GET", f"/api/strategy/context?brand={urllib.parse.quote(brand_slug)}") or {}
    profile = ctx.get("brand") or {}
    breakouts = hunt_micro_channel_breakouts(yt_token, profile)

    if breakouts:
        _worker_api("POST", "/api/strategy/save", {"brand_slug": brand_slug, "breakouts": breakouts})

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
        lines.extend(["", "<i>Сохранено в базу — автоматически учтётся в 🏛 Совете ИИ и 📡 Темах дня.</i>"])
        _send_tg_html(
            tg_token,
            tg_chat,
            "\n".join(lines),
            keyboard=[
                [
                    {"text": "🏛 Запустить Совет ИИ", "callback_data": "strategy_run:now"},
                    {"text": "📡 Подобрать темы", "callback_data": "discover_signals:3"},
                ]
            ],
        )
    return 0


def _run_retention_diagnostics(videos: list[dict[str, Any]]) -> dict[str, Any]:
    """Computes YouTube Studio / TikTok Analytics-style retention, save/share ratios, and duration buckets."""
    if not videos:
        return {"sample_size": 0, "note": "No published video telemetry yet — rely on competitor outliers & breakouts."}
    enriched = []
    buckets: dict[str, list[int]] = {"<25s": [], "25-45s": [], "45-65s": [], "65s+": []}
    for v in videos:
        views = max(1, int(v.get("views") or 0))
        dur = float(v.get("duration_sec") or 0)
        avg_w = float(v.get("avg_watch_sec") or 0)
        pct_viewed = round((avg_w / dur) * 100, 1) if dur > 0 and avg_w > 0 else None
        saves = int(v.get("saves") or 0)
        shares = int(v.get("shares") or 0)
        likes = int(v.get("likes") or 0)
        comments = int(v.get("comments") or 0)
        eng_vel = round(((likes + comments * 2 + shares * 3 + saves * 4) / views) * 100, 2)
        if dur > 0:
            if dur < 25: buckets["<25s"].append(views)
            elif dur <= 45: buckets["25-45s"].append(views)
            elif dur <= 65: buckets["45-65s"].append(views)
            else: buckets["65s+"].append(views)
        enriched.append({
            "platform": v.get("platform"),
            "title": str(v.get("title") or "")[:65],
            "views": int(v.get("views") or 0),
            "duration_sec": int(dur) if dur else None,
            "avg_pct_viewed": pct_viewed,
            "full_watch_rate": v.get("full_watch_rate"),
            "save_rate_pct": round((saves / views) * 100, 2),
            "share_rate_pct": round((shares / views) * 100, 2),
            "engagement_velocity": eng_vel,
        })
    bucket_avg = {k: int(sum(vals) / len(vals)) for k, vals in buckets.items() if vals}
    by_views = sorted(enriched, key=lambda x: x["views"], reverse=True)
    by_eng = sorted(enriched, key=lambda x: x["engagement_velocity"], reverse=True)
    return {
        "sample_size": len(enriched),
        "avg_views_by_duration_bucket": bucket_avg,
        "top_by_views": by_views[:5],
        "top_by_engagement_velocity": by_eng[:4],
        "weakest_by_views": by_views[-3:] if len(by_views) >= 6 else [],
    }


def _run_funnel_audit_tool(recent_jobs: list[dict[str, Any]], videos: list[dict[str, Any]]) -> dict[str, Any]:
    """Computes production funnel conversion, status breakdown, and automatic duplicate-topic flags."""
    status_counts: dict[str, int] = {}
    for j in recent_jobs:
        st = str(j.get("status") or "unknown")
        status_counts[st] = status_counts.get(st, 0) + 1
    pub_titles = [str(v.get("title") or "").lower() for v in videos if v.get("title")]
    dup_flags = []
    for j in recent_jobs:
        t = str(j.get("topic") or "").lower()
        words = {w for w in re.findall(r"[\wа-яіїєґ]{5,}", t)}
        if not words:
            continue
        for pt in pub_titles[:30]:
            pwords = {w for w in re.findall(r"[\wа-яіїєґ]{5,}", pt)}
            overlap = words & pwords
            if len(overlap) >= 2 and str(j.get("status")) != "published":
                dup_flags.append(f"Job {j.get('job_id')} overlaps published '{pt[:45]}' on {sorted(list(overlap))[:3]}")
                break
    total = len(recent_jobs)
    published = status_counts.get("published", 0)
    return {
        "active_jobs_checked": total,
        "status_breakdown": status_counts,
        "publish_conversion_pct": round((published / total) * 100, 1) if total else 0.0,
        "auto_duplicate_flags": dup_flags[:5],
    }


def _get_agent_names(brand: dict[str, Any] | None) -> tuple[str, str, str]:
    cfg = (brand or {}).get("council_agents") if isinstance(brand, dict) else None
    cfg = cfg if isinstance(cfg, dict) else {}
    strategist = str(cfg.get("strategist") or "Стратег").strip()
    auditor = str(cfg.get("auditor") or "Коля").strip()
    critic = str(cfg.get("critic") or "Изюм").strip()
    return strategist, auditor, critic


def run_council_debate(brand_slug: str, silent: bool = False) -> int:
    """3-Role Multi-Agent Council Debate (Strategist <-> Loop Auditor <-> Editorial Critic) -> Consensus."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    yt_token = get_google_access_token("YT_REFRESH_TOKEN") or get_google_access_token("GOOGLE_REFRESH_TOKEN")
    g_token = get_google_access_token("GOOGLE_REFRESH_TOKEN")

    ctx = _worker_api("GET", f"/api/strategy/context?brand={urllib.parse.quote(brand_slug)}") or {}
    profile = ctx.get("brand") or {}
    strategist_name, auditor_name, critic_name = _get_agent_names(profile)
    videos = ctx.get("videos") or []
    audience = ctx.get("audience_profile") or {}
    outliers = ctx.get("competitor_outliers") or []
    breakouts = ctx.get("breakouts") or []
    prev_strategy = ctx.get("previous_strategy") or {}
    recent_jobs = ctx.get("recent_jobs") or []

    if yt_token:
        try:
            fresh_breakouts = hunt_micro_channel_breakouts(yt_token, profile)
            if fresh_breakouts:
                breakouts = fresh_breakouts
        except Exception as exc:
            print(f"[council] Breakout hunter warning: {exc}", flush=True)

    retention_diag = _run_retention_diagnostics(videos)
    funnel_diag = _run_funnel_audit_tool(recent_jobs, videos)
    top_videos = sorted(videos, key=lambda v: int(v.get("views") or 0), reverse=True)[:12]
    low_videos = sorted(videos, key=lambda v: int(v.get("views") or 0))[:6] if len(videos) >= 8 else []

    data_snapshot = {
        "brand": {
            "slug": brand_slug,
            "name": profile.get("display_name", brand_slug),
            "language": profile.get("language_name", profile.get("language", "en")),
            "niche": profile.get("niche", ""),
            "pillars": profile.get("content_pillars", []),
            "tone": profile.get("tone", ""),
        },
        "top_videos": [{k: v.get(k) for k in ("platform", "title", "views", "likes", "saves", "avg_watch_sec", "full_watch_rate")} for v in top_videos],
        "low_videos": [{k: v.get(k) for k in ("platform", "title", "views", "likes", "avg_watch_sec")} for v in low_videos],
        "audience": audience,
        "competitor_outliers": outliers[:6],
        "micro_breakouts": breakouts[:6],
        "retention_diagnostics": retention_diag,
        "funnel_diagnostics": funnel_diag,
    }

    # --- ROUND 1A: STRATEGIST PROPOSAL (Pro + Google Search) ---
    print("[council] Round 1A: Strategist proposing...", flush=True)
    strategist_draft = _call_gemini_role(
        f"""You are the Chief Growth Strategist in a 3-agent MediaLoop OS Council.
Operate strictly like a data-driven YouTube/TikTok growth analyst using REAL diagnostic tool outputs provided below (Retention & Engagement Velocity Dashboard, Duration Bucket Performance, Competitor Outlier Multiplier 1of10/vidIQ-style data, Micro-Channel Breakout Scanner, and live Google Search).
NEVER rely on vague opinions or subjective taste — ground EVERY proposal in concrete metrics (views, save/share rates, duration buckets, breakout ratios) and specify the exact winning production mechanics (0-2s hook structure, visual format, pacing, length).

LIVE DATA:
{json.dumps(data_snapshot, ensure_ascii=False)}

Return ONLY valid JSON (in Russian, keeping brand topic titles in the brand's language):
{{
  "thesis": "2-sentence core growth thesis",
  "proposed_experiments": [{{"segment": "Женская / Мужская / Универсальная", "format": "Reels/Shorts/Carousel", "hypothesis": "..."}}],
  "proposed_breakouts": [{{"source_title": "...", "our_angle": "..."}}],
  "proposed_directives": ["directive 1", "directive 2", "directive 3", "directive 4"]
}}""",
        prefer_pro=True,
        allow_search=True,
    )

    # --- ROUND 1B: LOOP AUDITOR + EDITORIAL CRITIC CHALLENGE (Isolated clean context!) ---
    print("[council] Round 1B: Auditor & Critic challenging Strategist...", flush=True)
    challenge = _call_gemini_role(
        f"""You are TWO independent strict reviewers in a 3-agent Council:
1. LOOP AUDITOR "{auditor_name}" (Analytics & Funnel Auditor): Rely strictly on the `funnel_audit_tools` output (conversion rate, status breakdown, `auto_duplicate_flags`) and real D1 logs vs previous directives. Verify execution with numbers, not opinions. Give an honest Loop Health Score (1-10) and concrete red flags.
2. EDITORIAL CRITIC "{critic_name}" (Retention & Hook Specialist): Audit the Strategist's draft using real retention-engineering frameworks (0-2s Pattern Interrupt, 2-5s Stakes, pacing density, save/share triggers from `retention_tools`, and outlier mechanics). Reject any idea that lacks proven retention structure, specific visual/hook mechanics, or relies on clichés.

PREVIOUS CONSENSUS DIRECTIVES:
{json.dumps(prev_strategy.get("next_week_directives", []), ensure_ascii=False)}

RECENT D1 JOBS (actual production history):
{json.dumps(recent_jobs[:10], ensure_ascii=False)}

STRATEGIST DRAFT PROPOSAL TO CHALLENGE:
{json.dumps(strategist_draft, ensure_ascii=False)}

BRAND TONE & RETENTION DIAGNOSTICS:
{json.dumps({"brand": data_snapshot["brand"], "retention_tools": data_snapshot["retention_diagnostics"], "funnel_audit_tools": data_snapshot["funnel_diagnostics"]}, ensure_ascii=False)}

Return ONLY valid JSON (in Russian):
{{
  "loop_health_score": 8,
  "auditor_verdict": "2 crisp sentences on whether the loop is genuinely learning and executing",
  "auditor_red_flags": ["flag 1", "flag 2"],
  "critic_objections": ["sharp objection to strategist draft 1", "objection 2", "objection 3"],
  "critic_counter_proposals": ["sharper alternative 1", "sharper alternative 2"]
}}""",
        prefer_pro=False,
        allow_search=False,
    )

    # --- ROUND 2: FINAL CONSENSUS (Strategist responds to Auditor & Critic) ---
    print("[council] Round 2: Reaching final consensus...", flush=True)
    consensus = _call_gemini_role(
        f"""You are chairing Round 2 (Final Consensus) of the 3-agent MediaLoop OS Council ({strategist_name} + Loop Auditor {auditor_name} + Editorial Critic {critic_name}).
Reconcile {strategist_name}'s draft with {auditor_name}'s factual red flags and {critic_name}'s ruthless objections.
Drop weak ideas, sharpen hooks, incorporate valid counter-proposals, and in debate_highlights refer to the agents by name ({auditor_name}, {critic_name}, {strategist_name}) so the owner sees who caught what.

STRATEGIST DRAFT:
{json.dumps(strategist_draft, ensure_ascii=False)}

AUDITOR & CRITIC CHALLENGE:
{json.dumps(challenge, ensure_ascii=False)}

Return ONLY valid JSON (in Russian, topic examples in brand's target language):
{{
  "loop_health_score": {int(challenge.get("loop_health_score") or 8)},
  "executive_summary": "2 crisp sentences summarizing the agreed course for the next 48 hours",
  "debate_highlights": [
    "О чём спорили и какое решение приняли (1)",
    "О чём спорили и какое решение приняли (2)"
  ],
  "auditor_verdict": "1-2 sentences on loop execution health",
  "winning_patterns": ["pattern 1", "pattern 2", "pattern 3"],
  "avoid_patterns": ["avoid 1", "avoid 2"],
  "audience_experiments": [
    {{"segment": "Женская / Мужская / Универсальная", "format": "Reels/Shorts/Carousel", "hypothesis": "...", "success_metric": "..."}}
  ],
  "breakout_opportunities": [
    {{"source_title": "...", "why_it_exploded": "...", "our_angle": "..."}}
  ],
  "next_week_directives": [
    "Agreed Directive 1 for /signals and /new",
    "Agreed Directive 2",
    "Agreed Directive 3",
    "Agreed Directive 4"
  ]
}}""",
        prefer_pro=True,
        allow_search=False,
    )

    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    consensus["generated_at"] = datetime.now(timezone.utc).isoformat()
    consensus["date"] = today

    _worker_api(
        "POST",
        "/api/strategy/save",
        {
            "brand_slug": brand_slug,
            "strategy": consensus,
            "breakouts": breakouts,
        },
    )

    # Save full Council Debate transcript to Google Drive 06-ANALYTICS/
    if g_token:
        try:
            tree = ensure_project_tree(g_token, brand_slug)
            md_lines = [
                f"# AI Council Debate & Consensus — {brand_slug} ({today})",
                f"_Loop Health Score: {consensus.get('loop_health_score', 'N/A')}/10 • Model: {consensus.get('_model', 'gemini')}_",
                "",
                "## Executive Consensus",
                str(consensus.get("executive_summary", "")),
                "",
                "## Debate Highlights (Consensus Protocol)",
                *[f"- {x}" for x in (consensus.get("debate_highlights") or [])],
                "",
                "## Round 1 — Strategist Initial Thesis",
                str(strategist_draft.get("thesis", "")),
                "",
                f"## Round 1 — {auditor_name} (Auditor) & {critic_name} (Critic) Objections",
                f"**{auditor_name} (Auditor) Verdict:** {challenge.get('auditor_verdict', '')}",
                *[f"- [{auditor_name}] {x}" for x in (challenge.get("auditor_red_flags") or [])],
                *[f"- [{critic_name}] {x}" for x in (challenge.get("critic_objections") or [])],
                "",
                "## Agreed Audience A/B Experiments",
                *[
                    f"- **{e.get('segment', '')}** ({e.get('format', '')}): {e.get('hypothesis', '')} — KPI: {e.get('success_metric', '')}"
                    for e in (consensus.get("audience_experiments") or [])
                ],
                "",
                "## Micro-Channel Breakout Angles",
                *[
                    f"- **{b.get('source_title', '')}** → {b.get('our_angle', '')}"
                    for b in (consensus.get("breakout_opportunities") or [])
                ],
                "",
                "## Final Directives (Injected into /signals & /new)",
                *[f"- {d}" for d in (consensus.get("next_week_directives") or [])],
                "",
            ]
            with tempfile.TemporaryDirectory() as tmpdir:
                md_path = Path(tmpdir) / f"council_debate_{today}.md"
                md_path.write_text("\n".join(md_lines), encoding="utf-8")
                upsert_file_in_folder(g_token, md_path, tree["analytics_root"], md_path.name, "text/markdown")
        except Exception as exc:
            print(f"[council] Drive save warning: {exc}", flush=True)

    # Send clean iPhone summary to Telegram
    if tg_token and tg_chat and not silent:
        health = consensus.get("loop_health_score", "—")
        blocks = [
            f"🏛 <b>Совет ИИ ({_esc(brand_slug)}) • Петля: {health}/10</b>",
            f"<i>🧠 {_esc(strategist_name)} ↔ 🔎 {_esc(auditor_name)} (аудитор) ↔ ✂️ {_esc(critic_name)} (критик) • {today}</i>",
            "",
            _esc(consensus.get("executive_summary", "")),
        ]
        debates = consensus.get("debate_highlights") or []
        if debates:
            blocks.append("\n<b>💬 О чём спорили и к чему пришли:</b>\n" + "\n".join(f"• {_esc(d)}" for d in debates[:3]))
        if consensus.get("auditor_verdict"):
            blocks.append(f"\n<b>🔎 {_esc(auditor_name)} (аудитор):</b> {_esc(consensus.get('auditor_verdict'))}")
        top_critic = (challenge.get("critic_objections") or [])
        if top_critic:
            blocks.append(f"<b>✂️ {_esc(critic_name)} (критик):</b> {_esc(top_critic[0])}")
        exps = consensus.get("audience_experiments") or []
        if exps:
            blocks.append(
                "\n<b>🧪 A/B-тесты (48ч):</b>\n"
                + "\n".join(
                    f"• <b>{_esc(e.get('segment', ''))}</b> ({_esc(e.get('format', ''))}): {_esc(e.get('hypothesis', ''))}"
                    for e in exps[:3]
                )
            )
        opps = consensus.get("breakout_opportunities") or []
        if opps:
            blocks.append(
                "\n<b>🚀 Малые прорывы:</b>\n"
                + "\n".join(f"• {_esc(o.get('our_angle', ''))}" for o in opps[:2])
            )
        dirs = consensus.get("next_week_directives") or []
        if dirs:
            blocks.append("\n<b>🎯 Согласовано для /signals:</b>\n" + "\n".join(f"• {_esc(d)}" for d in dirs[:4]))

        _send_tg_html(
            tg_token,
            tg_chat,
            "\n".join(blocks),
            keyboard=[
                [{"text": "📡 Подобрать 3 темы по консенсусу", "callback_data": "discover_signals:3"}],
                [
                    {"text": "🚀 Малые прорывы", "callback_data": "comp_breakouts:run"},
                    {"text": "📅 Календарь 14 дн.", "callback_data": "queue_view:14d"},
                ],
            ],
        )

    return 0


# Backward-compatible alias
run_weekly_strategy = run_council_debate
