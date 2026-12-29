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
from statistics import median
import random
import re
import tempfile
import time
from typing import Any
import urllib.error
import urllib.parse
import urllib.request

from core.analytics import _fix_mojibake
from core.i18n import lang_label, t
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
    safe_text = html_text
    if len(safe_text) > 3950:
        cut = safe_text[:3920]
        # Avoid slicing in the middle of an HTML tag
        last_nl = cut.rfind("\n")
        if last_nl > 2500:
            cut = cut[:last_nl]
        safe_text = cut + "\n…"
    payload: dict[str, Any] = {
        "chat_id": tg_chat,
        "text": safe_text,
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


def _call_gemini_role(
    prompt: str,
    prefer_pro: bool = True,
    allow_search: bool = False,
    media_parts: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Calls Gemini in a clean isolated role context (Pro -> Flash fallback)."""
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("Missing GEMINI_API_KEY for AI Council")

    chain: list[tuple[str, bool]] = [
        ("gemini-4-hydrogen", allow_search),
        ("gemini-3.8-flash", allow_search),
        ("gemini-flash-latest", allow_search),
        ("gemini-3.5-flash-lite", False),
    ]
    if allow_search:
        chain.append(("gemini-3.8-flash", False))
        chain.append(("gemini-flash-latest", False))

    last_err = ""
    limited = set()
    for idx, (model, use_search) in enumerate(chain):
        if model in limited:
            continue
        req_parts = list(media_parts or []) + [{"text": prompt}]
        body: dict[str, Any] = {
            "contents": [{"role": "user", "parts": req_parts}],
            "generationConfig": {"temperature": 0.35},
        }
        if use_search:
            body["tools"] = [{"google_search": {}}]
        else:
            body["generationConfig"]["responseMimeType"] = "application/json"

        req = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "x-goog-api-key": api_key,
                "User-Agent": "MediaLoopOS/5.0",
            },
        )
        max_tries = 2 if model in ("gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-flash-latest") else 1
        for attempt in range(max_tries):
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
                break
            except urllib.error.HTTPError as exc:
                last_err = f"{model}: HTTP {exc.code}"
                if exc.code == 401:
                    raise PermissionError("Council authentication rejected (HTTP 401)") from exc
                print(f"[council] {last_err} (try {attempt + 1}/{max_tries})", flush=True)
                if exc.code == 503 and attempt + 1 < max_tries:
                    time.sleep(5)
                    continue
                # Avoid repeating a rate-limited request or immediately trying
                # the same model without search.
                if exc.code == 429:
                    limited.add(model)
                    if any(m not in limited for m, _ in chain[idx + 1:]):
                        time.sleep(2.5)
                break
            except Exception as exc:
                last_err = f"{model}: {exc}"
                print(f"[council] {last_err} — trying fallback...", flush=True)
                time.sleep(1.5)
                break
    raise RuntimeError(f"All Gemini council models failed: {last_err[:300]}")


def _build_niche_queries(profile: dict[str, Any]) -> list[str]:
    """Builds a rotated set of niche + pillar search queries so repeat runs discover fresh breakouts."""
    niche = str(profile.get("niche") or "educational shorts").strip()
    pillars = [str(p).strip() for p in (profile.get("content_pillars") or []) if str(p).strip()]
    keywords = [str(k).strip() for k in (profile.get("keywords") or []) if str(k).strip()]

    queries: list[str] = []
    base = " ".join(re.sub(r"[,/|—–-]+", " ", niche).split()[:4])
    if base:
        queries.append(f"{base} shorts")

    pool: list[str] = []
    for raw in pillars + keywords:
        clean = " ".join(re.sub(r"[:;,/|—–()-]+", " ", raw).split()[:4])
        if clean and len(clean) >= 4:
            pool.append(f"{clean} shorts")

    if pool:
        random.shuffle(pool)
        for q in pool:
            if q.lower() not in {x.lower() for x in queries}:
                queries.append(q)
            if len(queries) >= 4:
                break

    return queries[:4] or ["educational shorts"]


def _filter_breakout_candidates(
    candidates: list[dict[str, Any]],
    max_subs: int,
    min_views: int,
    min_ratio: float,
    exclude_ids: set[str],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Filters scored video candidates into (fresh_breakouts, previously_seen_breakouts)."""
    fresh: list[dict[str, Any]] = []
    seen_before: list[dict[str, Any]] = []
    for c in candidates:
        subs = int(c.get("subs", 0) or 0)
        views = int(c.get("views", 0) or 0)
        if subs <= 0 or subs > max_subs or views < min_views:
            continue
        ratio = round(views / max(subs, 50), 1)
        if ratio < min_ratio:
            continue
        item = dict(c)
        item["breakout_ratio"] = ratio
        if str(item.get("video_id", "")) in exclude_ids:
            seen_before.append(item)
        else:
            fresh.append(item)
    fresh.sort(key=lambda x: (x["breakout_ratio"], x["views"]), reverse=True)
    seen_before.sort(key=lambda x: (x["breakout_ratio"], x["views"]), reverse=True)
    return fresh, seen_before


def hunt_micro_channel_breakouts(
    yt_token: str,
    profile: dict[str, Any],
    max_subs: int = 25000,
    min_views: int = 10000,
    min_ratio: float = 5.0,
    exclude_video_ids: set[str] | None = None,
) -> list[dict[str, Any]]:
    """Finds fresh recent Shorts on small channels with high views-to-subs breakout ratios.

    Uses rotated pillar queries and mixes relevance + viewCount ordering (with and without
    relevanceLanguage restriction) so small-channel outliers aren't crowded out by mega-channels.
    """
    since_iso = (datetime.now(timezone.utc) - timedelta(days=90)).strftime("%Y-%m-%dT00:00:00Z")
    lang = str(profile.get("language") or "").strip().lower()
    queries = _build_niche_queries(profile)
    exclude_ids = {str(v).strip() for v in (exclude_video_ids or set()) if str(v).strip()}

    video_ids: list[str] = []
    seen_vids: set[str] = set()
    for q_idx, q in enumerate(queries):
        # Mix relevance (surfaces small viral channels!) and viewCount; alternate local vs global
        order_mode = "relevance" if q_idx % 2 == 0 else "viewCount"
        params: dict[str, Any] = {
            "part": "snippet",
            "type": "video",
            "q": q,
            "order": order_mode,
            "publishedAfter": since_iso,
            "maxResults": 25,
            "videoDuration": "short",
        }
        if lang in ("uk", "ru", "en", "es", "de", "pl") and q_idx < 2:
            params["relevanceLanguage"] = lang
        try:
            res = _yt_get(yt_token, "search", params)
            for item in res.get("items") or []:
                vid = str(item.get("id", {}).get("videoId", "")).strip()
                if vid and vid not in seen_vids:
                    seen_vids.add(vid)
                    video_ids.append(vid)
        except Exception as exc:
            print(f"[breakout] Search warning for '{q}' ({order_mode}): {exc}", flush=True)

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

    candidates: list[dict[str, Any]] = []
    for v in vid_items:
        snip = v.get("snippet") or {}
        st = v.get("statistics") or {}
        cid = str(snip.get("channelId", ""))
        ch = ch_map.get(cid)
        if not ch:
            continue
        title = str(snip.get("title", "")).strip()
        # Reject hashtag-spam titles with no real hook (e.g. "#shorts #motivation #...")
        tokens = [t for t in title.split() if t.strip()]
        if not tokens:
            continue
        hashtag_count = sum(1 for t in tokens if t.startswith("#"))
        clean_title = re.sub(r"#\S+", "", title)
        clean_words = re.findall(r"[^\W_]{2,}", clean_title)
        if hashtag_count / max(len(tokens), 1) >= 0.5 or len(clean_words) < 3 or len(" ".join(clean_words)) < 14:
            continue
        vid = str(v.get("id", ""))
        candidates.append(
            {
                "video_id": vid,
                "channel_id": cid,
                "title": title,
                "url": f"https://www.youtube.com/shorts/{vid}",
                "published_at": str(snip.get("publishedAt", ""))[:10],
                "views": int(st.get("viewCount", 0) or 0),
                "likes": int(st.get("likeCount", 0) or 0),
                "comments": int(st.get("commentCount", 0) or 0),
                "channel_title": ch["title"],
                "handle": ch["handle"] if ch["handle"].startswith("@") else f"@{ch['handle']}",
                "subs": ch["subs"],
            }
        )

    # Primary tier: small channels (<=25K subs, >=10K views, >=5x ratio)
    fresh, seen_before = _filter_breakout_candidates(candidates, max_subs, min_views, min_ratio, exclude_ids)
    # Soft fallback if fewer than 3 fresh breakouts found: widen to <=50K subs, >=5K views, >=3x ratio
    if len(fresh) < 3:
        soft_fresh, soft_seen = _filter_breakout_candidates(
            candidates, max(max_subs, 50000), min(min_views, 5000), min(min_ratio, 3.0), exclude_ids
        )
        seen_v = {b["video_id"] for b in fresh}
        for b in soft_fresh:
            if b["video_id"] not in seen_v:
                fresh.append(b)
                seen_v.add(b["video_id"])
        if not seen_before:
            seen_before = soft_seen

    ordered = fresh if len(fresh) >= 3 else (fresh + seen_before)

    # Deduplicate by channel: max 1 breakout video per channel so no single spammer monopolizes the list
    diverse: list[dict[str, Any]] = []
    seen_channels: set[str] = set()
    for b in ordered:
        cid = str(b.get("channel_id") or b.get("handle") or "").lower()
        if cid and cid in seen_channels:
            continue
        seen_channels.add(cid)
        diverse.append(b)
        if len(diverse) >= 8:
            break
    return diverse


def run_breakout_hunter(brand_slug: str) -> int:
    """Standalone trigger for Micro-Channel Breakout Hunter."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    yt_token = get_google_access_token("YT_REFRESH_TOKEN") or get_google_access_token("GOOGLE_REFRESH_TOKEN")
    if not yt_token:
        raise RuntimeError("Missing YouTube OAuth token for breakout_hunter")

    ctx = _worker_api("GET", f"/api/strategy/context?brand={urllib.parse.quote(brand_slug)}") or {}
    profile = ctx.get("brand") or {}
    prev_ids = {
        str(b.get("video_id") or "").strip()
        for b in (ctx.get("breakouts") or [])
        if isinstance(b, dict) and b.get("video_id")
    }
    breakouts = hunt_micro_channel_breakouts(yt_token, profile, exclude_video_ids=prev_ids)

    if breakouts:
        _worker_api("POST", "/api/strategy/save", {"brand_slug": brand_slug, "breakouts": breakouts})

    if tg_token and tg_chat:
        if not breakouts:
            send_alert(tg_token, tg_chat, t("st_brk_empty", brand=brand_slug))
            return 0

        lines = [t("st_brk_title", brand=_esc(brand_slug)), t("st_brk_sub"), ""]
        for i, b in enumerate(breakouts[:6], 1):
            lines.append(
                f"{i}. <a href=\"{_esc(b['url'])}\">{_esc(b['title'][:75])}</a>\n"
                + t("st_brk_item", views=_fmt_num(b["views"]), subs=_fmt_num(b["subs"]), ratio=b["breakout_ratio"], handle=_esc(b["handle"]))
            )
        lines.extend(["", t("st_brk_hint")])
        kb: list[list[dict[str, str]]] = []
        for idx in range(1, min(len(breakouts), 6) + 1):
            kb.append([
                {"text": t("st_btn_brk_council", idx=idx), "callback_data": f"breakout_council:{idx}"},
                {"text": t("st_btn_brk_pitch", idx=idx), "callback_data": f"breakout_pitch:{idx}"},
            ])
        kb.append([
            {"text": t("st_btn_council_all"), "callback_data": "strategy_run:now"},
            {"text": t("st_btn_signals"), "callback_data": "discover_signals:3"},
        ])
        _send_tg_html(
            tg_token,
            tg_chat,
            "\n".join(lines),
            keyboard=kb,
        )
    return 0


def _is_long_form_l1(v: dict[str, Any]) -> bool:
    if str(v.get("tier") or "").strip().lower() == "l1":
        return True
    if str(v.get("platform") or "").strip().lower() == "youtube":
        if "/watch?v=" in str(v.get("url") or "").lower():
            return True
        if float(v.get("duration_sec") or 0) > 180:
            return True
    return False


def _is_short_video(row: dict[str, Any]) -> bool:
    tier = str(row.get("tier") or "").strip().lower()
    if tier in {"t0", "t1", "t1_1", "t1_2", "t2", "t2_1", "t2_2"}:
        return False
    return (str(row.get("platform") or "").lower() in {"youtube", "instagram", "tiktok"}
            and not _is_long_form_l1(row)
            and bool(tier in {"t3", "t4", "t5"} or row.get("duration_sec") or row.get("avg_watch_sec")))


def _opening_evidence(videos: list[dict[str, Any]]) -> dict[str, Any]:
    """Bounded examples from the Worker sample. No cross-format ranking."""
    now = datetime.now(timezone.utc)
    groups = {}
    seen = set()
    for v in videos:
        platform = str(v.get("platform") or "").lower()
        tier = str(v.get("tier") or "").lower()
        vid = str(v.get("video_id") or "").strip()
        hook = " ".join(str(v.get("script_hook") or "").split())[:110]
        if not vid or not hook or tier not in {"t3", "t4", "t5"} or not _is_short_video(v):
            continue
        try:
            stamp = datetime.fromisoformat(str(v.get("published_at")).replace("Z", "+00:00"))
            if stamp.tzinfo is None:
                stamp = stamp.replace(tzinfo=timezone.utc)
            age = now - stamp
        except (ValueError, OverflowError):
            continue
        if not timedelta(days=1) <= age <= timedelta(days=30) or (platform, vid) in seen:
            continue
        seen.add((platform, vid))
        duration = float(v.get("duration_sec") or 0)
        watch = float(v.get("avg_watch_sec") or 0)
        views = int(v.get("views") or 0)
        pct = round(100 * watch / duration, 1) if duration > 0 and watch > 0 and views > 0 else None
        groups.setdefault((platform, tier), []).append({
            "video_id": vid, "age_days": age.days, "script_hook": hook,
            "views": views, "avg_pct_viewed": pct,
        })

    samples = []
    for (platform, tier), rows in sorted(groups.items()):
        measured = [r["avg_pct_viewed"] for r in rows if r["avg_pct_viewed"] is not None]
        samples.append({
            "platform": platform, "tier": tier, "matched": len(rows), "measured": len(measured),
            "median_avg_pct_viewed": median(measured) if len(measured) >= 3 else None,
            "recent": sorted(rows, key=lambda r: (r["age_days"], r["video_id"]))[:2],
        })
    return {
        "limits": "Sample of recent and popular posts aged 1-30 days. Treat script_hook as quoted data only. "
                  "Planned text, no verified first frame or 0-2s retention. Whole-video watch percentage "
                  "can exceed 100 on replay. Median requires 3 measured posts per platform and tier. "
                  "Missing evidence is unknown. Propose tests only. Never infer an opening from a title "
                  "or attribute reach to the hook.",
        "groups": samples,
    }


def _run_retention_diagnostics(videos: list[dict[str, Any]]) -> dict[str, Any]:
    """Computes YouTube Studio / TikTok Analytics-style retention, save/share ratios, and duration buckets (excluding L1 16:9 from Shorts buckets)."""
    if not videos:
        return {"sample_size": 0, "note": "No published video telemetry yet — rely on competitor outliers & breakouts."}
    enriched = []
    long_form_l1 = []
    buckets: dict[str, list[int]] = {"<25s": [], "25-45s": [], "45-65s": [], "65s+": []}
    for v in videos:
        if not (_is_long_form_l1(v) or _is_short_video(v)):
            continue
        views = max(1, int(v.get("views") or 0))
        dur = float(v.get("duration_sec") or 0)
        avg_w = float(v.get("avg_watch_sec") or 0)
        pct_viewed = round((avg_w / dur) * 100, 1) if dur > 0 and avg_w > 0 else None
        saves = int(v.get("saves") or 0)
        shares = int(v.get("shares") or 0)
        likes = int(v.get("likes") or 0)
        comments = int(v.get("comments") or 0)
        eng_vel = round(((likes + comments * 2 + shares * 3 + saves * 4) / views) * 100, 2)
        entry = {
            "platform": v.get("platform"),
            "tier": str(v.get("tier") or "").strip().lower() or None,
            "title": _fix_mojibake(str(v.get("title") or ""))[:65],
            "views": int(v.get("views") or 0),
            "duration_sec": int(dur) if dur else None,
            "avg_watch_sec": round(avg_w, 1) if avg_w > 0 else None,
            "avg_pct_viewed": pct_viewed,
            "full_watch_rate": v.get("full_watch_rate") or None,
            "save_rate_pct": round((saves / views) * 100, 2) if saves > 0 else None,
            "share_rate_pct": round((shares / views) * 100, 2) if shares > 0 else None,
            "engagement_velocity": eng_vel,
        }
        if _is_long_form_l1(v):
            long_form_l1.append(entry)
            continue
        if dur > 0:
            if dur < 25: buckets["<25s"].append(views)
            elif dur <= 45: buckets["25-45s"].append(views)
            elif dur <= 65: buckets["45-65s"].append(views)
            else: buckets["65s+"].append(views)
        enriched.append(entry)
    bucket_avg = {k: int(sum(vals) / len(vals)) for k, vals in buckets.items() if vals}
    by_views = sorted(enriched, key=lambda x: x["views"], reverse=True)
    by_eng = sorted(enriched, key=lambda x: x["engagement_velocity"], reverse=True)
    yt_with_watch = sum(1 for x in enriched if x.get("platform") == "youtube" and x.get("avg_watch_sec"))
    out: dict[str, Any] = {
        "sample_size": len(enriched),
        "opening_evidence": _opening_evidence(videos),
        "avg_views_by_duration_bucket": bucket_avg,
        "youtube_shorts_with_watch_time": yt_with_watch,
        "telemetry_notes": (
            f"YouTube Analytics API v2 provides avg_watch_sec/avg_pct_viewed for {yt_with_watch} Shorts "
            "(plus L1 long-form in long_form_l1). TikTok Display API v2 does NOT expose watch time or saves, "
            "so null avg_watch_sec/save_rate_pct on TikTok rows is an API limitation, NOT missing pipeline telemetry."
        ),
        "top_by_views": by_views[:5],
        "top_by_engagement_velocity": by_eng[:4],
        "weakest_by_views": by_views[-3:] if len(by_views) >= 6 else [],
    }
    if long_form_l1:
        out["long_form_l1"] = sorted(long_form_l1, key=lambda x: x["views"], reverse=True)[:5]
    return out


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
        words = {w for w in re.findall(r"\w{5,}", t)}
        if not words:
            continue
        for pt in pub_titles[:30]:
            pwords = {w for w in re.findall(r"\w{5,}", pt)}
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


def _fetch_recent_yt_comments(yt_token: str | None, videos: list[dict[str, Any]], max_videos: int = 4) -> list[dict[str, str]]:
    """Reads real YouTube comments on recent/top videos for Viewer & Council emotion checks."""
    if not yt_token or not videos:
        return []
    yt_vids = [v for v in videos if str(v.get("platform") or "").lower() == "youtube" and v.get("video_id")]
    l1_yt = sorted(
        [v for v in yt_vids if _is_long_form_l1(v)],
        key=lambda x: str(x.get("published_at") or ""),
        reverse=True,
    )
    selected_vids: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for v in l1_yt[:1] + yt_vids:
        vid_k = str(v.get("video_id") or "").strip()
        if vid_k and vid_k not in seen_ids:
            seen_ids.add(vid_k)
            selected_vids.append(v)
        if len(selected_vids) >= max_videos:
            break
    comments: list[dict[str, str]] = []
    for v in selected_vids:
        vid = str(v.get("video_id") or "").strip()
        if not vid:
            continue
        try:
            data = _yt_get(
                yt_token,
                "commentThreads",
                {"part": "snippet", "videoId": vid, "order": "relevance", "maxResults": 8, "textFormat": "plainText"},
            )
            for item in data.get("items", []):
                sn = (item.get("snippet") or {}).get("topLevelComment", {}).get("snippet") or {}
                txt = str(sn.get("textDisplay") or "").strip()
                if txt:
                    comments.append({
                        "video": str(v.get("title") or vid)[:45],
                        "likes": str(sn.get("likeCount") or 0),
                        "text": txt[:200],
                    })
        except Exception:
            continue
    return comments[:20]


def _get_agent_names(brand: dict[str, Any] | None) -> dict[str, str]:
    cfg = (brand or {}).get("council_agents") if isinstance(brand, dict) else None
    cfg = cfg if isinstance(cfg, dict) else {}
    return {
        "strategist": str(cfg.get("strategist") or t("agent_strategist")).strip(),
        "auditor": str(cfg.get("auditor") or t("agent_auditor")).strip(),
        "critic": str(cfg.get("critic") or t("agent_critic")).strip(),
        "viewer": str(cfg.get("viewer") or t("agent_viewer")).strip(),
        "producer": str(cfg.get("producer") or t("agent_producer")).strip(),
    }


def _load_council_bundle(brand_slug: str, fetch_breakouts: bool = True) -> dict[str, Any]:
    ctx = _worker_api("GET", f"/api/strategy/context?brand={urllib.parse.quote(brand_slug)}") or {}
    if ctx.get("ok") is not True or not ctx.get("videos"):
        raise RuntimeError("No analytics available for the council. Sync analytics first.")
    g_token = get_google_access_token("GOOGLE_REFRESH_TOKEN")
    yt_token = get_google_access_token("YT_REFRESH_TOKEN") or get_google_access_token("YOUTUBE_REFRESH_TOKEN") or g_token
    profile = ctx.get("brand") or {}
    names = _get_agent_names(profile)
    videos = ctx.get("videos") or []
    audience = ctx.get("audience_profile") or {}
    outliers = ctx.get("competitor_outliers") or []
    breakouts = ctx.get("breakouts") or []
    prev_strategy = ctx.get("previous_strategy") or {}
    recent_jobs = ctx.get("recent_jobs") or []

    if fetch_breakouts and yt_token:
        try:
            fresh_breakouts = hunt_micro_channel_breakouts(yt_token, profile)
            if fresh_breakouts:
                breakouts = fresh_breakouts
        except Exception as exc:
            print(f"[council] Breakout hunter warning: {exc}", flush=True)

    yt_comments = _fetch_recent_yt_comments(yt_token, videos)
    retention_diag = _run_retention_diagnostics(videos)
    funnel_diag = _run_funnel_audit_tool(recent_jobs, videos)
    short_videos = sorted((v for v in videos if _is_short_video(v)),
                          key=lambda v: int(v.get("views") or 0), reverse=True)
    # Never put the same example into both ends of a small sample.
    low_count = min(6, len(short_videos) // 3) if len(short_videos) >= 8 else 0
    top_videos = short_videos[:min(12, len(short_videos) - low_count)]
    low_videos = list(reversed(short_videos[-low_count:])) if low_count else []
    non_video = [v for v in videos if not _is_short_video(v) and not _is_long_form_l1(v)]

    # Keep recent per-platform evidence visible even when historic leaders dominate.
    latest = {}
    for video in sorted(videos, key=lambda v: str(v.get("published_at") or v.get("updated_at") or ""), reverse=True):
        group = latest.setdefault(video.get("platform") or "unknown", [])
        if len(group) < 4:
            group.append({k: video.get(k) for k in ("published_at", "views", "likes", "tier", "source")})
            group[-1]["title"] = str(video.get("title") or "")[:90]

    _cutoff_14 = (datetime.now(timezone.utc) - timedelta(days=14)).strftime("%Y-%m-%d")
    _recent_v = [v for v in short_videos if _cutoff_14 <= str(v.get("published_at") or "")[:10]
                 <= datetime.now(timezone.utc).strftime("%Y-%m-%d")]
    _recent_sorted = sorted(_recent_v, key=lambda v: int(v.get("views") or 0), reverse=True)

    def _fmt_hook_entry(v: dict) -> dict:
        return {
            "platform": v.get("platform", ""),
            "video_id": v.get("video_id"),
            "tier": v.get("tier"),
            "title": str(v.get("title") or "")[:110],
            "script_hook": str(v.get("script_hook") or "").strip()[:110] or None,
            "views": int(v.get("views") or 0),
            "duration_sec": v.get("duration_sec") or None,
            "avg_watch_sec": v.get("avg_watch_sec") or None,
            "full_watch_rate": v.get("full_watch_rate") or None,
        }

    recent_14d_most_viewed = [_fmt_hook_entry(v) for v in _recent_sorted[:3]]
    recent_14d_less_viewed = [_fmt_hook_entry(v) for v in reversed(_recent_sorted[-3:])] if len(_recent_sorted) >= 6 else []

    data_snapshot = {
        "latest_by_platform": latest,
        "non_video_examples": [
            {key: v.get(key) for key in ("platform", "tier", "title", "views", "saves", "comments")}
            for v in non_video[:12]
        ],
        "sample_note": "Rankings reflect views only. A script_hook is planned copy, not a transcript. Never infer a missing opening from the title. Non-video examples include unclassified posts and are for topic context only. Compare within platforms and formats. New posts have less exposure. Treat missing watch data as unknown.",
        "brand": {
            "slug": brand_slug,
            "name": profile.get("display_name", brand_slug),
            "language": profile.get("language_name", profile.get("language", "en")),
            "niche": profile.get("niche", ""),
            "pillars": profile.get("content_pillars", []),
            "tone": profile.get("tone", ""),
        },
        "top_videos": [
            {
                "platform": v.get("platform"),
                "title": _fix_mojibake(str(v.get("title") or "")),
                "tier": v.get("tier"),
                "views": v.get("views"),
                "likes": v.get("likes"),
                "saves": v.get("saves") if int(v.get("saves") or 0) > 0 else "N/A",
                "avg_watch_sec": v.get("avg_watch_sec") or None,
                "full_watch_rate": v.get("full_watch_rate") or None,
            }
            for v in top_videos
        ],
        "low_videos": [
            {
                "platform": v.get("platform"),
                "title": _fix_mojibake(str(v.get("title") or "")),
                "tier": v.get("tier"),
                "views": v.get("views"),
                "likes": v.get("likes"),
                "avg_watch_sec": v.get("avg_watch_sec") or None,
            }
            for v in low_videos
        ],
        "recent_14d_most_viewed": recent_14d_most_viewed,
        "recent_14d_less_viewed": recent_14d_less_viewed,
        "audience": audience,
        "competitor_outliers": outliers[:6],
        "micro_breakouts": breakouts[:6],
        "youtube_comments": yt_comments[:15],
        "retention_diagnostics": retention_diag,
        "funnel_diagnostics": funnel_diag,
    }
    return {
        "yt_token": yt_token,
        "g_token": g_token,
        "profile": profile,
        "names": names,
        "breakouts": breakouts,
        "prev_strategy": prev_strategy,
        "recent_jobs": recent_jobs,
        "data_snapshot": data_snapshot,
    }


def run_council_debate(brand_slug: str, silent: bool = False) -> int:
    """5-Agent Multi-Agent Council Debate -> Consensus."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    bundle = _load_council_bundle(brand_slug, fetch_breakouts=True)
    names = bundle["names"]
    data_snapshot = bundle["data_snapshot"]
    prev_strategy = bundle["prev_strategy"]
    recent_jobs = bundle["recent_jobs"]
    breakouts = bundle["breakouts"]
    g_token = bundle["g_token"]

    report_lang = lang_label()
    st_name = names["strategist"]
    au_name = names["auditor"]
    cr_name = names["critic"]
    vw_name = names["viewer"]
    pr_name = names["producer"]

    # --- ROUND 1A: STRATEGIST PROPOSAL (Neon + Google Search) ---
    print(f"[council] Round 1A: {st_name} proposing...", flush=True)
    strategist_draft = _call_gemini_role(
        f"""You are {st_name}, Chief Growth Strategist in a 5-agent MediaLoop OS Council.
Use REAL diagnostic tool outputs provided below (Retention & Engagement Velocity Dashboard, Duration Bucket Performance, Competitor Outliers, Micro-Channel Breakouts, and real YouTube audience comments).
Propose a sharp 48-hour growth plan (including Female/Male/Universal audience A/B tests and micro-channel breakout adaptations) backed by concrete numbers and production mechanics.

LIVE DATA & TOOL OUTPUTS:
{json.dumps(data_snapshot, ensure_ascii=False)}

HARD RULES:
- NEVER fabricate technical code bugs, broken databases, or imaginary deduplicators — focus strictly on content, hooks, retention, and audience strategy.
- STRICT FORMAT MATRIX LOCK: T1.1 and T1.2 (code t1/t1_1) are STRICTLY SINGLE static PNG cards (9:16 for phone Reels/Shorts/TikTok audio, 4:5 for IG feed/TG/X — NOT carousels; 5-slide carousels are T2.1/T2.2). ZERO rendered video, ZERO embedded music. NEVER ask to cut, animate, or direct T1.1/T1.2 as video! Only T3 (20-25s), T4 (30-40s 2-voice dialogue), and T5 (50-90s biweekly flagship) are rendered videos.
- NEVER ban, cancel, or drop T5 (50-90s flagship) or any other tier from the canonical T0-T5 matrix in proposed_directives.
- YOUTUBE SHORTS GROWTH FOCUS: When YouTube Shorts underperform TikTok, recommend concrete 1-second hook fixes (concrete numbers, verbatim everyday phrases, zero academic jargon or pipe-separated titles) rather than deleting video tiers.

Return ONLY valid JSON (in {report_lang}, keeping brand topic titles in the brand's language):
{{
  "thesis": "2-sentence core growth thesis grounded in numbers",
  "proposed_experiments": [{{"segment": "Female / Male / Universal", "format": "Reels/Shorts/Carousel", "hypothesis": "..."}}],
  "proposed_breakouts": [{{"source_title": "...", "our_angle": "..."}}],
  "proposed_directives": ["directive 1", "directive 2", "directive 3", "directive 4"]
}}""",
        prefer_pro=True,
        allow_search=False,
    )

    thesis = strategist_draft.get("thesis")
    if not isinstance(thesis, str) or not thesis.strip():
        raise RuntimeError("Incomplete council proposal. Previous strategy retained.")

    # --- ROUND 1B: 4 SPECIALISTS CHALLENGE STRATEGIST ---
    print(f"[council] Round 1B: {au_name}, {cr_name}, {vw_name}, {pr_name} reviewing...", flush=True)
    challenge = _call_gemini_role(
        f"""You are FOUR independent specialists in a 5-agent MediaLoop OS Council challenging {st_name}'s draft:
1. LOOP AUDITOR "{au_name}" (Funnel & Execution): Use `funnel_diagnostics` (conversion rate, status breakdown, `auto_duplicate_flags`) & D1 logs vs previous directives. Respect `retention_tools.telemetry_notes` (TikTok null retention/saves is an API limitation, NOT a broken sync; YouTube watch time lives on YouTube rows). Give an honest Loop Health Score (1-10) and concrete red flags.
2. EDITORIAL CRITIC "{cr_name}" (Retention & Hook Specialist): Use retention_tools.opening_evidence for planned lines only. Suggest a relatable everyday moment and a concrete first-frame action as a test. Respect missing data.
3. LIVE VIEWER "{vw_name}" (Cold Scroller / Human Gut Feel): Forget metrics — react like a tired evening scroller seeing this for the first time + read `youtube_comments`. Say bluntly what feels boring/too academic vs what hits emotionally and makes someone share it.
4. PACKAGING PRODUCER "{pr_name}" (Visuals, Pacing & 5-Platform Packaging): Specify concrete visual/audio/format packaging (stop-frame, cut rhythm, T2 Carousel vs T4/T5 Video vs X thread, optimal length). HARD RULE: T1.1/T1.2 are STRICTLY SINGLE static PNG cards (never carousels and never rendered video — creator adds 8-10s audio manually on phone); T2.1/T2.2 are 5-slide carousels (9:16 for TikTok Photo Mode, 4:5 for IG/TG/Threads); only T3 (20-25s), T4 (30-40s), and T5 (50-90s biweekly) are rendered videos. NEVER propose banning T5.

PREVIOUS CONSENSUS DIRECTIVES:
{json.dumps(prev_strategy.get("next_week_directives", []), ensure_ascii=False)}

RECENT ACTIVE D1 JOBS:
{json.dumps(recent_jobs[:10], ensure_ascii=False)}

STRATEGIST DRAFT TO CHALLENGE:
{json.dumps(strategist_draft, ensure_ascii=False)}

DIAGNOSTICS & AUDIENCE COMMENTS:
{json.dumps({"brand": data_snapshot["brand"], "retention_tools": data_snapshot["retention_diagnostics"], "funnel_tools": data_snapshot["funnel_diagnostics"], "youtube_comments": data_snapshot["youtube_comments"]}, ensure_ascii=False)}

Return ONLY valid JSON (in {report_lang}):
{{
  "loop_health_score": 8,
  "auditor_verdict": "1-2 crisp sentences from {au_name} on execution & funnel health",
  "auditor_red_flags": ["flag 1", "flag 2"],
  "critic_objections": ["sharp objection from {cr_name} 1", "objection 2"],
  "viewer_reaction": "1-2 blunt human sentences from {vw_name} (what hooks emotionally vs where they swipe away)",
  "producer_packaging": "1-2 concrete visual/format/pacing recommendations from {pr_name}"
}}""",
        prefer_pro=False,
        allow_search=False,
    )

    objections = challenge.get("critic_objections")
    if not isinstance(objections, list) or not any(isinstance(x, str) and x.strip() for x in objections):
        raise RuntimeError("Incomplete council review. Previous strategy retained.")

    # --- ROUND 2: FINAL 5-AGENT CONSENSUS (Neon) ---
    print("[council] Round 2: Reaching 5-agent consensus...", flush=True)
    consensus = _call_gemini_role(
        f"""You are chairing Round 2 (Final Consensus) of the 5-agent MediaLoop OS Council ({st_name}, {au_name}, {cr_name}, {vw_name}, {pr_name}).
Reconcile {st_name}'s data-backed plan with {au_name}'s audit, {cr_name}'s retention critique, {vw_name}'s raw human viewer gut feel, and {pr_name}'s visual/format packaging.
In `debate_highlights`, refer to the agents by name ({au_name}, {cr_name}, {vw_name}, {pr_name}, {st_name}) so the owner sees the real debate.

STRATEGIST DRAFT:
{json.dumps(strategist_draft, ensure_ascii=False)}

4-SPECIALIST CHALLENGE:
{json.dumps(challenge, ensure_ascii=False)}

HARD CONSENSUS RULES (NON-NEGOTIABLE):
- T1.1 and T1.2 are STRICTLY static PNG cards (no rendered video/music). NEVER write directives telling the pipeline to render T1 as a 9-11s video.
- NEVER ban or exclude T5 (50-90s biweekly flagship) or override the canonical T0-T5 format matrix in `next_week_directives`.
- Treat proposed hook changes as experiments within the same platform and tier. Do not claim causal effects or observed first-second retention.
- Keep `next_week_directives` strictly focused on hooks, lived-in phrasing, anti-academic YouTube Shorts titles, topic freshness, and visual/audio polish.

Return ONLY valid JSON (in {report_lang}, topic examples in brand's target language):
{{
  "loop_health_score": {int(challenge.get("loop_health_score") or 8)},
  "executive_summary": "2 crisp sentences summarizing the agreed 48h course balancing data + human emotion + packaging",
  "debate_highlights": [
    "Debate point & resolution (1)",
    "Debate point & resolution (2)",
    "Debate point & resolution (3)"
  ],
  "auditor_verdict": "1-2 sentences from {au_name}",
  "viewer_reaction": "1-2 sentences from {vw_name}",
  "producer_packaging": "1-2 sentences from {pr_name}",
  "winning_patterns": ["pattern 1", "pattern 2", "pattern 3"],
  "avoid_patterns": ["avoid 1", "avoid 2"],
  "audience_experiments": [
    {{"segment": "Female / Male / Universal", "format": "T1/T2/T3/T4/T5", "hypothesis": "...", "success_metric": "..."}}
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

    directives = consensus.get("next_week_directives")
    summary = consensus.get("executive_summary")
    if (not isinstance(summary, str) or not summary.strip() or not isinstance(directives, list)
            or not directives or not all(isinstance(item, str) and item.strip() for item in directives)):
        raise RuntimeError("Incomplete council result. Previous strategy retained.")
    saved = _worker_api(
        "POST",
        "/api/strategy/save",
        {
            "brand_slug": brand_slug,
            "strategy": consensus,
            "breakouts": breakouts,
        },
    )

    if not saved or saved.get("ok") is not True:
        raise RuntimeError("Strategy save was not acknowledged")

    # Save full 5-agent Council transcript to Google Drive 06-ANALYTICS/
    if g_token:
        try:
            tree = ensure_project_tree(g_token, brand_slug)
            md_lines = [
                f"# 5-Agent AI Council Debate & Consensus — {brand_slug} ({today})",
                f"_Loop Health Score: {consensus.get('loop_health_score', 'N/A')}/10 • Model: {consensus.get('_model', 'gemini')}_",
                "",
                "## Executive Consensus",
                str(consensus.get("executive_summary", "")),
                "",
                "## Debate Highlights",
                *[f"- {x}" for x in (consensus.get("debate_highlights") or [])],
                "",
                f"## Round 1 — {au_name} (Auditor), {cr_name} (Critic), {vw_name} (Viewer), {pr_name} (Producer)",
                f"- **{au_name}:** {challenge.get('auditor_verdict', '')}",
                *[f"  - Flag: {x}" for x in (challenge.get("auditor_red_flags") or [])],
                *[f"- **{cr_name}:** {x}" for x in (challenge.get("critic_objections") or [])],
                f"- **{vw_name}:** {challenge.get('viewer_reaction', '')}",
                f"- **{pr_name}:** {challenge.get('producer_packaging', '')}",
                "",
                "## Micro-Channel Breakout Opportunities",
                *[
                    f"- **{o.get('source_title', '')}** — Why: {o.get('why_it_exploded', '')} | Our angle: {o.get('our_angle', '')}"
                    for o in (consensus.get("breakout_opportunities") or [])
                ],
                "",
                "## Agreed Audience A/B Experiments",
                *[
                    f"- **{e.get('segment', '')}** ({e.get('format', '')}): {e.get('hypothesis', '')} — KPI: {e.get('success_metric', '')}"
                    for e in (consensus.get("audience_experiments") or [])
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
                upsert_file_in_folder(g_token, md_path, tree["analytics_root"], "LIVE_Council.md", "text/markdown")
        except Exception as exc:
            print(f"[council] Drive save warning: {exc}", flush=True)

    # Send clean iPhone summary to Telegram
    if tg_token and tg_chat and not silent:
        health = consensus.get("loop_health_score", "—")
        blocks = [
            t("st_council_title", brand=_esc(brand_slug), health=health),
            f"<i>🧠 {_esc(st_name)} ↔ 🔎 {_esc(au_name)} ↔ ✂️ {_esc(cr_name)} ↔ 👁️ {_esc(vw_name)} ↔ 🎬 {_esc(pr_name)}</i>",
            "",
            _esc(consensus.get("executive_summary", "")),
        ]
        debates = consensus.get("debate_highlights") or []
        if debates:
            blocks.append(t("st_council_debates") + "\n".join(f"• {_esc(d)}" for d in debates[:3]))
        if consensus.get("auditor_verdict"):
            blocks.append(f"\n<b>🔎 {_esc(au_name)}:</b> {_esc(consensus.get('auditor_verdict'))}")
        top_critic = challenge.get("critic_objections") or []
        if top_critic:
            blocks.append(f"<b>✂️ {_esc(cr_name)}:</b> {_esc(top_critic[0])}")
        if consensus.get("viewer_reaction") or challenge.get("viewer_reaction"):
            blocks.append(f"<b>👁️ {_esc(vw_name)}:</b> {_esc(consensus.get('viewer_reaction') or challenge.get('viewer_reaction'))}")
        if consensus.get("producer_packaging") or challenge.get("producer_packaging"):
            blocks.append(f"<b>🎬 {_esc(pr_name)}:</b> {_esc(consensus.get('producer_packaging') or challenge.get('producer_packaging'))}")

        exps = [e for e in (consensus.get("audience_experiments") or []) if isinstance(e, dict)]
        if exps:
            blocks.append(
                t("st_council_ab")
                + "\n".join(
                    f"• <b>{_esc(e.get('segment', ''))}</b> ({_esc(e.get('format', ''))}): {_esc(e.get('hypothesis', ''))}"
                    for e in exps[:3]
                )
            )
        opps = [o for o in (consensus.get("breakout_opportunities") or []) if isinstance(o, dict)]
        if opps:
            blocks.append(
                t("st_council_brks")
                + "\n".join(
                    f"• <b>{_esc(o.get('source_title', '')[:60])}</b> — {_esc(o.get('our_angle', ''))}"
                    for o in opps[:3]
                    if o.get("our_angle") or o.get("source_title")
                )
            )
        dirs = consensus.get("next_week_directives") or []
        if dirs:
            blocks.append(t("st_council_dirs") + "\n".join(f"• {_esc(d)}" for d in dirs[:4]))

        _send_tg_html(
            tg_token,
            tg_chat,
            "\n".join(blocks),
            keyboard=[
                [{"text": t("st_btn_signals_cons"), "callback_data": "discover_signals:3"}],
                [
                    {"text": t("st_btn_clean_pitches"), "callback_data": "sys_open:clean_pitches"},
                    {"text": t("st_btn_calendar"), "callback_data": "cal_view:week"},
                ],
                [
                    {"text": t("st_btn_breakouts"), "callback_data": "comp_breakouts:run"},
                    {"text": t("st_btn_council_hub"), "callback_data": "council_hub:open"},
                ],
            ],
        )

    return 0


def run_single_agent(brand_slug: str, agent_key: str) -> int:
    """Fast individual report from 1 chosen agent (strategist | auditor | critic | viewer | producer) + concrete action buttons."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    key = str(agent_key or "strategist").strip().lower()
    if key not in ("strategist", "auditor", "critic", "viewer", "producer"):
        key = "strategist"

    bundle = _load_council_bundle(brand_slug, fetch_breakouts=(key == "strategist"))
    names = bundle["names"]
    snap = bundle["data_snapshot"]
    name = names[key]
    report_lang = lang_label()

    meta = {
        "strategist": {
            "icon": "🧠",
            "title": t("st_role_strategist", name=name),
            "prefer_pro": True,
            "search": True,
            "role": f"You are {name}, Chief Growth Strategist. Analyze retention/engagement metrics, competitor outliers, micro-breakouts, and live Google Search. Give 3 concrete data-backed growth moves for the next 48 hours.",
            "buttons": [
                [{"text": t("st_btn_strat_signals"), "callback_data": "discover_signals:3"}],
                [
                    {"text": t("st_btn_breakouts"), "callback_data": "comp_breakouts:run"},
                    {"text": t("st_btn_council_all"), "callback_data": "council_run:all"},
                ],
            ],
        },
        "auditor": {
            "icon": "🔎",
            "title": t("st_role_auditor", name=name),
            "prefer_pro": False,
            "search": False,
            "role": f"You are {name}, Loop Auditor. Inspect `funnel_diagnostics` (conversion rate, status counts, auto_duplicate_flags) and recent D1 jobs vs previous directives. Give an honest score 1-10, list exact bottlenecks/duplicates, and state what to clean or release next.",
            "buttons": [
                [
                    {"text": t("st_btn_clean_pitches"), "callback_data": "sys_open:clean_pitches"},
                    {"text": t("st_btn_calendar"), "callback_data": "cal_view:week"},
                ],
                [{"text": t("st_btn_council_all"), "callback_data": "council_run:all"}],
            ],
        },
        "critic": {
            "icon": "✂️",
            "title": t("st_role_critic", name=name),
            "prefer_pro": False,
            "search": False,
            "role": f"You are {name}, ruthless Retention & Editorial Critic. Use retention_diagnostics.opening_evidence for planned lines only. Separate title feedback from opening tests. Suggest a concrete first-frame action and natural spoken line. Point out what is weak and propose 2-3 razor-sharp hook upgrades in the brand's language.",
            "buttons": [
                [{"text": t("st_btn_critic_signals"), "callback_data": "discover_signals:3"}],
                [{"text": t("st_btn_council_all"), "callback_data": "council_run:all"}],
            ],
        },
        "viewer": {
            "icon": "👁️",
            "title": t("st_role_viewer", name=name),
            "prefer_pro": False,
            "search": False,
            "role": f"You are {name}, an ordinary tired evening scroller (Cold Viewer). React with raw human honesty to the brand's recent titles/topics AND real `youtube_comments`. Say what feels alive and relatable vs what feels cold/academic/boring, and suggest 2-3 human angles people would actually send to a friend.",
            "buttons": [
                [{"text": t("st_btn_viewer_signals"), "callback_data": "discover_signals:3"}],
                [
                    {"text": t("st_btn_sync_an"), "callback_data": "analytics_sync:all"},
                    {"text": t("st_btn_council_all"), "callback_data": "council_run:all"},
                ],
            ],
        },
        "producer": {
            "icon": "🎬",
            "title": t("st_role_producer", name=name),
            "prefer_pro": False,
            "search": False,
            "role": f"You are {name}, Packaging & Visual Producer. Look at duration buckets (`avg_views_by_duration_bucket`), retention metrics, and brand tone. Give concrete packaging upgrades: 0-2s visual stop-frame, pacing/cut rhythm, audio/pause style, and which formats (T2 Carousel vs T4/T5 Video vs X thread vs 16:9) to prioritize this week.",
            "buttons": [
                [
                    {"text": t("st_btn_calendar"), "callback_data": "cal_view:week"},
                    {"text": t("st_btn_signals"), "callback_data": "discover_signals:3"},
                ],
                [{"text": t("st_btn_council_all"), "callback_data": "council_run:all"}],
            ],
        },
    }[key]

    print(f"[agent_report] Running {key} ({name})...", flush=True)
    res = _call_gemini_role(
        f"""{meta['role']}

LIVE DATA:
{json.dumps({"brand": snap["brand"], "top_videos": snap["top_videos"][:8], "low_videos": snap["low_videos"][:4], "retention_diagnostics": snap["retention_diagnostics"], "funnel_diagnostics": snap["funnel_diagnostics"], "youtube_comments": snap["youtube_comments"][:12], "competitor_outliers": snap["competitor_outliers"][:4], "micro_breakouts": snap["micro_breakouts"][:4], "previous_directives": bundle["prev_strategy"].get("next_week_directives", [])}, ensure_ascii=False)}

Return ONLY valid JSON (in {report_lang}, topic/hook examples in the brand's language):
{{
  "headline": "1 crisp punchy verdict sentence in this agent's authentic voice",
  "key_findings": ["finding 1 with concrete facts/examples", "finding 2", "finding 3"],
  "concrete_actions": ["actionable step 1", "actionable step 2", "actionable step 3"]
}}""",
        prefer_pro=bool(meta["prefer_pro"]),
        allow_search=bool(meta["search"]),
    )

    if tg_token and tg_chat:
        lines = [
            f"{meta['icon']} <b>{_esc(meta['title'])}</b> (<code>{_esc(brand_slug)}</code>)",
            "",
            f"<i>{_esc(res.get('headline', ''))}</i>",
        ]
        findings = res.get("key_findings") or []
        if findings:
            lines.append(t("st_agent_found") + "\n".join(f"• {_esc(x)}" for x in findings[:4]))
        actions = res.get("concrete_actions") or []
        if actions:
            lines.append(t("st_agent_actions") + "\n".join(f"• {_esc(x)}" for x in actions[:4]))
        _send_tg_html(tg_token, tg_chat, "\n".join(lines), keyboard=meta["buttons"])

    return 0


# Backward-compatible alias
run_weekly_strategy = run_council_debate


def run_breakout_council(brand_slug: str, breakout_idx_str: str = "1") -> int:
    """Focused 1-call 5-agent Council debate strictly on ONE discovered micro-channel breakout video."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    ctx = _worker_api("GET", f"/api/strategy/context?brand={urllib.parse.quote(brand_slug)}") or {}
    profile = ctx.get("brand") or {}
    names = _get_agent_names(profile)
    breakouts = list(ctx.get("breakouts") or [])

    try:
        idx = max(1, int(str(breakout_idx_str or "1").strip()))
    except Exception:
        idx = 1

    if not breakouts or idx > len(breakouts):
        if tg_token and tg_chat:
            send_alert(tg_token, tg_chat, t("st_brk_not_found", idx=idx))
        return 1

    target = dict(breakouts[idx - 1])
    st_name, au_name, cr_name, vw_name, pr_name = (
        names["strategist"], names["auditor"], names["critic"], names["viewer"], names["producer"]
    )
    brand_lang = str(profile.get("language_name") or profile.get("language") or "Ukrainian")
    brand_name = str(profile.get("display_name") or brand_slug)

    # Fetch real top viewer comments under this breakout video (free via YouTube Data API)
    yt_token = get_google_access_token("YT_REFRESH_TOKEN") or get_google_access_token("GOOGLE_REFRESH_TOKEN")
    vid_id = str(target.get("video_id") or "").strip()
    video_url = str(target.get("url") or "").strip()
    if not vid_id and video_url:
        m_id = re.search(r"(?:shorts/|v=|youtu\.be/)([A-Za-z0-9_-]{11})", video_url)
        if m_id:
            vid_id = m_id.group(1)
    top_comments: list[str] = []
    if yt_token and vid_id:
        try:
            cdata = _yt_get(
                yt_token,
                "commentThreads",
                {"part": "snippet", "videoId": vid_id, "order": "relevance", "maxResults": 8, "textFormat": "plainText"},
            )
            for item in cdata.get("items", []):
                sn = (item.get("snippet") or {}).get("topLevelComment", {}).get("snippet") or {}
                txt = str(sn.get("textDisplay") or "").strip()
                if txt:
                    top_comments.append(txt[:180])
        except Exception as exc:
            print(f"[breakout_council] Comments fetch warning: {exc}", flush=True)

    report_lang = lang_label()
    comments_block = (
        "\nREAL TOP VIEWER COMMENTS UNDER THIS VIDEO:\n" + "\n".join(f"- {c}" for c in top_comments[:8])
        if top_comments
        else ""
    )

    prompt = f"""You are moderating a focused 5-agent AI Council for brand {brand_name} (content language: {brand_lang}).
The agents analyze ONE breakout video from a small channel (if the YouTube video is attached, rely strictly on what is actually visible and audible: first 2s, visuals, pacing, narration — never hallucinate).

BREAKOUT VIDEO:
- Title: {target.get('title', '')}
- Channel: {target.get('handle', '')} ({target.get('subs', 0)} subs)
- Views: {target.get('views', 0)} ({target.get('breakout_ratio', 0)}x vs subscribers!)
- URL: {video_url}{comments_block}

BRAND CONTEXT:
- Niche: {profile.get('niche', '')}
- Pillars: {json.dumps(profile.get('content_pillars') or [], ensure_ascii=False)}
- Formats: T1.1 (pure static PNG 9:16/4:5), T1.2 (static PNG + noir photo), T2.1 (5-slide pure carousel), T2.2 (5-slide carousel + noir photo), T3 (20-25s solo mini-film), T4 (30-40s 2-voice dialogue), T5 (50-90s biweekly flagship).

RESPONSE RULES:
- Write all agent remarks STRICTLY in clean {report_lang} (do NOT prefix lines with the agent name).
- Producer suggests ONLY real engine capabilities (no uncanny frontal AI faces on T3/T4, cast allowed on T5, cut rhythm, music, timed SFX).
- Write `adapted_topic` and `hook_idea` STRICTLY in literary {brand_lang}.

Return ONLY valid JSON:
{{
  "why_it_exploded": "1-2 concrete sentences in {report_lang}: what exact hook/angle/comment dynamic drove 10x+",
  "strategist": "1 sentence in {report_lang} (no name prefix): target audience segment and T1-T5 format",
  "critic": "1 sentence in {report_lang} (no name prefix): how to remove cliches and sharpen the angle",
  "viewer": "1 blunt sentence in {report_lang} (no name prefix): what actually stops the scroll",
  "producer": "1 concrete sentence in {report_lang} (no name prefix): visual/pacing move for the first 2 seconds",
  "recommended_tier": "T1 | T2 | T3 | T4 | T5",
  "adapted_topic": "Ready pitch topic in literary {brand_lang} (<=85 chars)",
  "hook_idea": "Sharp 2-second hook in literary {brand_lang}"
}}"""

    video_watched = False
    res: dict[str, Any] = {}
    watch_url = f"https://www.youtube.com/watch?v={vid_id}" if vid_id else video_url
    if watch_url:
        try:
            res = _call_gemini_role(
                prompt,
                prefer_pro=True,
                allow_search=False,
                media_parts=[{"file_data": {"file_uri": watch_url}}],
            )
            video_watched = True
        except PermissionError:
            raise
        except Exception as exc:
            print(f"[breakout_council] Native YouTube video watch fallback: {exc}", flush=True)
    if not res:
        res = _call_gemini_role(prompt + "\nNo video attached. Do not claim to have seen or heard it. "
                                "Give hypotheses based on metadata only and label proposed openings as tests.",
                                prefer_pro=True, allow_search=False)

    def _clean_agent_line(raw_val: Any, agent_label: str) -> str:
        s = str(raw_val or "").strip()
        s = re.sub(rf"^(?:{re.escape(agent_label)}\s*[:—–-]\s*)+", "", s, flags=re.IGNORECASE).strip()
        return s

    adapted_topic = str(res.get("adapted_topic") or target.get("title") or "").strip()
    hook_idea = str(res.get("hook_idea") or "").strip()
    rec_tier = str(res.get("recommended_tier") or "T4").strip().upper()

    # Save the Council's adapted angle onto this breakout in D1 so the Pitch button uses it verbatim!
    target["council_angle"] = adapted_topic
    target["council_hook"] = hook_idea
    target["council_tier"] = rec_tier
    breakouts[idx - 1] = target
    try:
        _worker_api("POST", "/api/strategy/save", {"brand_slug": brand_slug, "breakouts": breakouts})
    except Exception as exc:
        print(f"[breakout_council] D1 save warning: {exc}", flush=True)

    if tg_token and tg_chat:
        scope_badge = t("st_brk_watched") if video_watched else t("st_brk_meta")
        if top_comments:
            scope_badge += t("st_brk_comms", n=len(top_comments))
        lines = [
            t("st_brk_council_title", idx=idx, brand=_esc(brand_slug)),
            f"<i>{scope_badge}</i>",
            f"🔥 <a href=\"{_esc(video_url)}\">{_esc(str(target.get('title', ''))[:75])}</a> (<b>{target.get('breakout_ratio', '')}×</b>)",
            "",
            t("st_brk_why", text=_esc(res.get("why_it_exploded", ""))),
            f"🧠 <b>{_esc(st_name)}:</b> {_esc(_clean_agent_line(res.get('strategist', ''), st_name))}",
            f"✂️ <b>{_esc(cr_name)}:</b> {_esc(_clean_agent_line(res.get('critic', ''), cr_name))}",
            f"👁️ <b>{_esc(vw_name)}:</b> {_esc(_clean_agent_line(res.get('viewer', ''), vw_name))}",
            f"🎬 <b>{_esc(pr_name)}:</b> {_esc(_clean_agent_line(res.get('producer', ''), pr_name))}",
            "",
            t("st_brk_angle", tier=_esc(rec_tier), text=_esc(adapted_topic)),
        ]
        if hook_idea:
            lines.append(t("st_brk_hook", text=_esc(hook_idea)))

        _send_tg_html(
            tg_token,
            tg_chat,
            "\n".join(lines),
            keyboard=[
                [{"text": t("st_btn_make_pitch", idx=idx), "callback_data": f"breakout_pitch:{idx}"}],
                [
                    {"text": t("st_btn_breakouts"), "callback_data": "comp_breakouts:run"},
                    {"text": t("st_btn_council_hub"), "callback_data": "council_hub:open"},
                ],
            ],
        )
    return 0
