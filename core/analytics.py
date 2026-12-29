"""Stage 4.2.5 Unified Analytics Collector — YouTube Data + YouTube Analytics API v2 + TikTok Display API v2 + Drive Inbox -> D1 (pure stdlib)."""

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
from core.http_retry import urlopen_with_retry
from core.i18n import t

from core.gdrive import ensure_project_tree, get_google_access_token, upsert_file_in_folder
from core.telegram_handoff import send_alert
from core.tiktok_analytics import format_audience_brief, ingest_drive_analytics_inbox, sync_tiktok_display_api


def _fmt_num(n: int | float) -> str:
    return f"{int(round(n)):,}".replace(",", " ")


def _yt_get_json(access_token: str, endpoint: str, params: dict[str, Any]) -> dict[str, Any]:
    qs = urllib.parse.urlencode(params)
    url = f"https://www.googleapis.com/youtube/v3/{endpoint}?{qs}"
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {access_token}",
            "Accept": "application/json",
            "User-Agent": "MediaLoopOS/4.2",
        },
    )
    with urlopen_with_retry(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _yt_analytics_get_json(access_token: str, params: dict[str, Any]) -> dict[str, Any]:
    qs = urllib.parse.urlencode(params)
    url = f"https://youtubeanalytics.googleapis.com/v2/reports?{qs}"
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {access_token}",
            "Accept": "application/json",
            "User-Agent": "MediaLoopOS/4.2",
        },
    )
    with urlopen_with_retry(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def parse_iso8601_duration(raw: str) -> int:
    """Parses YouTube ISO-8601 duration (e.g. 'PT12S', 'PT1M35S', 'PT1H2M3S') into seconds."""
    if not raw:
        return 0
    m = re.match(r"^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$", raw.strip())
    if not m:
        return 0
    hours = int(m.group(1) or 0)
    minutes = int(m.group(2) or 0)
    seconds = int(m.group(3) or 0)
    return hours * 3600 + minutes * 60 + seconds


def fetch_youtube_channel_videos(access_token: str, max_results: int = 30) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Fetches channel stats + up to max_results latest uploads with views/likes/comments/duration."""
    ch_data = _yt_get_json(
        access_token,
        "channels",
        {"part": "snippet,contentDetails,statistics", "mine": "true"},
    )
    items = ch_data.get("items") or []
    if not items:
        return {}, []

    channel = items[0]
    ch_stats = channel.get("statistics") or {}
    uploads_playlist = (
        channel.get("contentDetails", {})
        .get("relatedPlaylists", {})
        .get("uploads", "")
    )
    ch_title = str(channel.get("snippet", {}).get("title", ""))
    ch_views = int(ch_stats.get("viewCount", 0) or 0)
    ch_videos = int(ch_stats.get("videoCount", 0) or 0)
    channel_summary = {
        "channel_id": str(channel.get("id", "")),
        "title": ch_title,
        "channel_title": ch_title,
        "subscribers": int(ch_stats.get("subscriberCount", 0) or 0),
        "views": ch_views,
        "total_views": ch_views,
        "videos": ch_videos,
        "video_count": ch_videos,
    }

    if not uploads_playlist:
        return channel_summary, []

    pl_data = _yt_get_json(
        access_token,
        "playlistItems",
        {
            "part": "contentDetails",
            "playlistId": uploads_playlist,
            "maxResults": max(1, min(50, int(max_results))),
        },
    )
    video_ids = [
        str(it.get("contentDetails", {}).get("videoId", "")).strip()
        for it in (pl_data.get("items") or [])
    ]
    video_ids = [vid for vid in video_ids if vid]
    if not video_ids:
        return channel_summary, []

    v_data = _yt_get_json(
        access_token,
        "videos",
        {
            "part": "snippet,statistics,contentDetails",
            "id": ",".join(video_ids[:50]),
        },
    )

    videos: list[dict[str, Any]] = []
    for item in v_data.get("items") or []:
        vid = str(item.get("id", "")).strip()
        if not vid:
            continue
        snip = item.get("snippet") or {}
        stats = item.get("statistics") or {}
        cdet = item.get("contentDetails") or {}
        dur_sec = parse_iso8601_duration(str(cdet.get("duration", "")))
        is_short = _is_youtube_short_video(vid, dur_sec)
        url = f"https://www.youtube.com/shorts/{vid}" if is_short else f"https://www.youtube.com/watch?v={vid}"
        item_obj: dict[str, Any] = {
            "platform": "youtube",
            "video_id": vid,
            "title": str(snip.get("title", "")).strip(),
            "url": url,
            "published_at": str(snip.get("publishedAt", "")).strip() or None,
            "duration_sec": dur_sec,
            "views": int(stats.get("viewCount", 0) or 0),
            "likes": int(stats.get("likeCount", 0) or 0),
            "comments": int(stats.get("commentCount", 0) or 0),
            "shares": 0,
            "saves": 0,
            "source": "api",
        }
        if not is_short:
            item_obj["tier"] = "l1"
        videos.append(item_obj)

    videos.sort(key=lambda x: (x["views"], x["likes"]), reverse=True)
    return channel_summary, videos


def fetch_youtube_deep_analytics(
    access_token: str,
    yt_videos: list[dict[str, Any]],
) -> dict[str, Any]:
    """Pulls per-video retention (avg view duration, % viewed, shares) + channel demographics via YouTube Analytics API v2."""
    end_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    start_date = (datetime.now(timezone.utc) - timedelta(days=365)).strftime("%Y-%m-%d")
    result: dict[str, Any] = {
        "ok": False,
        "needs_scope": False,
        "enriched_count": 0,
        "avg_view_pct": 0.0,
        "avg_view_sec": 0.0,
        "yt_audience": {},
    }

    try:
        rep = _yt_analytics_get_json(
            access_token,
            {
                "ids": "channel==MINE",
                "startDate": start_date,
                "endDate": end_date,
                "metrics": "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,shares",
                "dimensions": "video",
                "sort": "-views",
                "maxResults": 50,
            },
        )
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        if exc.code in (401, 403):
            result["needs_scope"] = True
            result["error"] = f"HTTP {exc.code}"
        else:
            result["error"] = f"HTTP {exc.code}: {body[:160]}"
        print(f"[analytics:yt-deep] Unavailable ({exc.code}): {body[:200]}", flush=True)
        return result
    except Exception as exc:
        result["error"] = str(exc)[:160]
        print(f"[analytics:yt-deep] Warning: {exc}", flush=True)
        return result

    headers = [str(h.get("name", "")) for h in (rep.get("columnHeaders") or [])]
    rows = rep.get("rows") or []
    by_vid: dict[str, dict[str, Any]] = {}
    for row in rows:
        item = dict(zip(headers, row))
        vid = str(item.get("video", "")).strip()
        if vid:
            by_vid[vid] = item

    enriched = 0
    pct_sum = 0.0
    sec_sum = 0.0
    for v in yt_videos:
        m = by_vid.get(v["video_id"])
        if not m:
            continue
        avg_sec = float(m.get("averageViewDuration") or 0)
        avg_pct = float(m.get("averageViewPercentage") or 0)
        tot_sec = float(m.get("estimatedMinutesWatched") or 0) * 60.0
        shares = int(m.get("shares") or 0)
        if avg_sec > 0 or avg_pct > 0:
            v["avg_watch_sec"] = round(avg_sec, 1)
            v["average_view_pct"] = round(avg_pct, 1)
            ret = v.get("retention_json")
            if not isinstance(ret, dict):
                ret = {}
            ret["average_view_pct"] = round(avg_pct, 1)
            v["retention_json"] = ret
            v["total_watch_sec"] = round(tot_sec, 1)
            if shares > 0:
                v["shares"] = max(int(v.get("shares") or 0), shares)
            v["source"] = "api+deep"
            enriched += 1
            pct_sum += avg_pct
            sec_sum += avg_sec

    yt_aud: dict[str, Any] = {}
    # Optional channel demographics (gender & top countries)
    try:
        g_rep = _yt_analytics_get_json(
            access_token,
            {
                "ids": "channel==MINE",
                "startDate": start_date,
                "endDate": end_date,
                "metrics": "viewerPercentage",
                "dimensions": "gender",
            },
        )
        g_map: dict[str, float] = {}
        for r in g_rep.get("rows") or []:
            if len(r) >= 2:
                key = "Female" if str(r[0]).lower() == "female" else ("Male" if str(r[0]).lower() == "male" else str(r[0]))
                g_map[key] = round(float(r[1]), 1)
        if g_map:
            yt_aud["gender_pct"] = g_map
    except Exception:
        pass

    try:
        c_rep = _yt_analytics_get_json(
            access_token,
            {
                "ids": "channel==MINE",
                "startDate": start_date,
                "endDate": end_date,
                "metrics": "views",
                "dimensions": "country",
                "sort": "-views",
                "maxResults": 5,
            },
        )
        c_rows = c_rep.get("rows") or []
        total_c = sum(float(r[1]) for r in c_rows if len(r) >= 2) or 1.0
        terr = [
            {"code": str(r[0]).upper(), "pct": round((float(r[1]) / total_c) * 100, 1)}
            for r in c_rows
            if len(r) >= 2 and float(r[1]) > 0
        ]
        if terr:
            yt_aud["top_territories"] = terr
    except Exception:
        pass

    result["ok"] = True
    result["enriched_count"] = enriched
    if enriched > 0:
        result["avg_view_pct"] = round(pct_sum / enriched, 1)
        result["avg_view_sec"] = round(sec_sum / enriched, 1)
    result["yt_audience"] = yt_aud
    print(
        f"[analytics:yt-deep] Enriched {enriched}/{len(yt_videos)} YT videos "
        f"(avg_pct={result['avg_view_pct']}%, avg_sec={result['avg_view_sec']}s)",
        flush=True,
    )
    return result


def _push_analytics_to_worker(payload: dict[str, Any]) -> dict[str, Any] | None:
    worker_url = os.environ.get("WORKER_URL", "").strip().rstrip("/")
    worker_secret = os.environ.get("WORKER_API_SECRET", "").strip()
    if not (worker_url and worker_secret):
        return None
    req = urllib.request.Request(
        f"{worker_url}/api/analytics/sync",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        method="POST",
        headers={
            "X-Worker-Secret": worker_secret,
            "Content-Type": "application/json",
            "User-Agent": "MediaLoopOS/4.2",
        },
    )
    with urlopen_with_retry(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _is_youtube_short_video(video_id: str, dur_sec: int) -> bool:
    """Determines whether a YouTube video is a Short or Long-Form (16:9 L1) via duration + /shorts/ redirect check."""
    if dur_sec > 180:
        return False
    vid = str(video_id or "").strip()
    if not vid:
        return True
    try:
        opener = urllib.request.build_opener(_NoRedirectHandler())
        req = urllib.request.Request(
            f"https://www.youtube.com/shorts/{vid}",
            method="HEAD",
            headers={"User-Agent": "Mozilla/5.0 (compatible; MediaLoopOS/1.0)"},
        )
        with opener.open(req, timeout=4) as resp:
            return int(getattr(resp, "status", 200)) == 200
    except urllib.error.HTTPError as exc:
        if exc.code in (301, 302, 303, 307, 308):
            loc = str(exc.headers.get("Location") or "").lower()
            if "/watch" in loc:
                return False
            if "/shorts/" in loc:
                return True
        return dur_sec <= 180
    except Exception:
        return dur_sec <= 180


def _is_long_form_l1(v: dict[str, Any]) -> bool:
    """Returns True if a video record represents a horizontal 16:9 YouTube Long-Form (L1) release."""
    if str(v.get("tier") or "").strip().lower() == "l1":
        return True
    if str(v.get("platform") or "").strip().lower() == "youtube":
        if "/watch?v=" in str(v.get("url") or "").lower():
            return True
        if float(v.get("duration_sec") or 0) > 180:
            return True
    return False


def _fix_mojibake(text: str) -> str:
    """Repairs double-encoded UTF-8 emoji/symbols (e.g. TikTok 'ð\x9f§\xa0' -> '🧠') without altering valid Cyrillic."""
    s = str(text or "")
    if not s:
        return s
    def _repair_match(m: re.Match[str]) -> str:
        chunk = m.group(0)
        try:
            return chunk.encode("latin-1").decode("utf-8")
        except Exception:
            return chunk
    return re.sub(r"[\xc2-\xf4][\x80-\xbf]{1,3}", _repair_match, s)


def build_self_learning_markdown(
    brand_slug: str,
    today: str,
    ch_summary: dict[str, Any],
    videos: list[dict[str, Any]],
    tt_profile: dict[str, Any] | None = None,
    audience_profile: dict[str, Any] | None = None,
) -> str:
    """Builds a portable, 100% brand-agnostic self-learning analytics report for PROJECTS/<slug>/06-ANALYTICS/."""
    total_views = sum(v.get("views", 0) for v in videos)
    total_likes = sum(v.get("likes", 0) for v in videos)
    total_comments = sum(v.get("comments", 0) for v in videos)
    total_saves = sum(v.get("saves", 0) for v in videos)
    avg_views = round(total_views / len(videos)) if videos else 0

    lines = [
        f"# Analytics & Self-Learning Snapshot — {brand_slug} ({today})",
        "",
        "## Channel Summary",
        f"- YouTube Channel: {_fix_mojibake(ch_summary.get('channel_title') or ch_summary.get('title') or brand_slug)} (Subscribers: {ch_summary.get('subscribers', 0)})",
    ]
    if tt_profile:
        lines.append(
            f"- TikTok Profile: {_fix_mojibake(tt_profile.get('display_name') or brand_slug)} "
            f"(Followers: {tt_profile.get('follower_count', 0)}, Videos: {tt_profile.get('video_count', 0)})"
        )
    lines.extend(
        [
            f"- Tracked Videos: {len(videos)}",
            f"- Combined Views (tracked): {total_views} (avg {avg_views}/video)",
            f"- Combined Likes: {total_likes} | Comments: {total_comments} | Saves: {total_saves if total_saves > 0 else 'N/A (API unavailable)'}",
            "",
            "## Top Performers (Winning Patterns for Future Signals & Scripts)",
        ]
    )
    l1_vids = [v for v in videos if _is_long_form_l1(v)]
    short_vids = [v for v in videos if not _is_long_form_l1(v)]
    sorted_vids = sorted(short_vids or videos, key=lambda x: (x.get("views", 0), x.get("likes", 0)), reverse=True)
    for i, v in enumerate(sorted_vids[:12], 1):
        views = v.get("views", 0)
        eng = round(((v.get("likes", 0) + v.get("comments", 0) + v.get("saves", 0)) / views) * 100, 2) if views > 0 else 0.0
        deep = []
        if v.get("avg_watch_sec"):
            deep.append(f"avg_watch={v['avg_watch_sec']}s")
        if v.get("average_view_pct"):
            deep.append(f"avg_pct={v['average_view_pct']}%")
        if v.get("full_watch_rate"):
            deep.append(f"full_watch={v['full_watch_rate']}%")
        if v.get("saves"):
            deep.append(f"saves={v['saves']}")
        deep_str = f" | {', '.join(deep)}" if deep else ""
        lines.append(
            f"{i}. **[{v.get('platform', 'yt')}] {_fix_mojibake(v.get('title', ''))}** — {views} views, {v.get('likes', 0)} likes "
            f"({eng}% eng, {v.get('duration_sec', 0)}s{deep_str})"
        )
    if len(sorted_vids) > 12:
        lines.extend(["", "## Lower Performers (Angles/Formats to Rethink)"])
        for v in sorted_vids[-5:]:
            lines.append(
                f"- [{v.get('platform', 'yt')}] {_fix_mojibake(v.get('title', ''))} — {v.get('views', 0)} views, {v.get('likes', 0)} likes"
            )
    if l1_vids:
        lines.extend(["", "## Long-Form YouTube (L1 — 16:9)"])
        for i, v in enumerate(sorted(l1_vids, key=lambda x: (x.get("views", 0), x.get("likes", 0)), reverse=True)[:8], 1):
            views = v.get("views", 0)
            eng = round(((v.get("likes", 0) + v.get("comments", 0) + v.get("saves", 0)) / views) * 100, 2) if views > 0 else 0.0
            deep = []
            if v.get("avg_watch_sec"):
                deep.append(f"avg_watch={v['avg_watch_sec']}s")
            if v.get("average_view_pct"):
                deep.append(f"avg_pct={v['average_view_pct']}%")
            deep_str = f" | {', '.join(deep)}" if deep else ""
            lines.append(
                f"{i}. **[youtube/L1] {_fix_mojibake(v.get('title', ''))}** — {views} views, {v.get('likes', 0)} likes "
                f"({eng}% eng, {v.get('duration_sec', 0)}s{deep_str})"
            )
    if audience_profile:
        lines.extend(["", "## Audience Profile"])
        brief = format_audience_brief(audience_profile)
        if brief:
            lines.append(f"- TikTok Studio: {_fix_mojibake(brief)}")
        if audience_profile.get("youtube_audience"):
            yt_brief = format_audience_brief(audience_profile["youtube_audience"])
            if yt_brief:
                lines.append(f"- YouTube Analytics: {_fix_mojibake(yt_brief)}")
        if audience_profile.get("viewers_summary"):
            vs = audience_profile["viewers_summary"]
            lines.append(
                f"- TikTok Viewers: {vs.get('total_viewers', 0)} total "
                f"(New: {vs.get('new_viewers', 0)}, Returning: {vs.get('returning_viewers', 0)} / {vs.get('returning_pct', 0)}%)"
            )
    lines.append("")
    return "\n".join(lines)


def save_analytics_to_project_drive(
    access_token: str,
    brand_slug: str,
    today: str,
    ch_summary: dict[str, Any],
    videos: list[dict[str, Any]],
    daily: dict[str, Any],
    tt_profile: dict[str, Any] | None = None,
    audience_profile: dict[str, Any] | None = None,
) -> dict[str, str]:
    """Saves structured JSON + Markdown self-learning snapshot into MediaLoop-OS/PROJECTS/<slug>/06-ANALYTICS/."""
    tree = ensure_project_tree(access_token, brand_slug)
    folder_id = tree["analytics_root"]
    md_text = build_self_learning_markdown(
        brand_slug, today, ch_summary, videos, tt_profile=tt_profile, audience_profile=audience_profile
    )
    json_payload = {
        "brand_slug": brand_slug,
        "snapshot_date": today,
        "channel": ch_summary,
        "tiktok_profile": tt_profile or {},
        "audience_profile": audience_profile or {},
        "daily": daily,
        "videos": videos,
    }
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        json_path = tmp / f"analytics_{today}.json"
        md_path = tmp / f"self_learning_{today}.md"
        json_path.write_text(json.dumps(json_payload, ensure_ascii=False, indent=2), encoding="utf-8")
        md_path.write_text(md_text, encoding="utf-8")
        j_info = upsert_file_in_folder(access_token, json_path, folder_id, json_path.name, "application/json")
        m_info = upsert_file_in_folder(access_token, md_path, folder_id, md_path.name, "text/markdown")
        if not (j_info.get("id") and m_info.get("id")):
            raise RuntimeError("Drive snapshot incomplete")
        live = upsert_file_in_folder(access_token, md_path, folder_id, "LIVE_Analytics.md", "text/markdown")
        if not live.get("id"):
            raise RuntimeError("Drive live summary unconfirmed")
    return {"json_url": j_info.get("webViewLink", ""), "md_url": m_info.get("webViewLink", "")}


def _format_audience_lines(aud: dict[str, Any]) -> list[str]:
    lines: list[str] = []
    g = aud.get("gender_pct") or {}
    f_pct = float(g.get("Female") or g.get("female") or 0)
    m_pct = float(g.get("Male") or g.get("male") or 0)
    if f_pct > 0 or m_pct > 0:
        lines.append(t("aud_gender", f=f_pct, m=m_pct))
    terr = aud.get("top_territories") or []
    real_terr = [item for item in terr if str(item.get("code", "")).lower() != "others"] or terr
    if real_terr:
        lines.append(t("aud_countries", list=", ".join(f"{item['code']} {item['pct']:.0f}%" for item in real_terr[:3])))
    peaks = aud.get("peak_hours") or []
    if peaks:
        top_h = sorted(int(p["hour"]) for p in peaks[:3])
        if len(top_h) >= 2 and top_h[-1] - top_h[0] == len(top_h) - 1:
            hours_s = f"{top_h[0]:02d}:00 – {top_h[-1]:02d}:00"
        else:
            hours_s = ", ".join(f"{h:02d}:00" for h in top_h)
        lines.append(t("aud_peak", hours=hours_s))
    return lines


def run_sync_analytics(brand_slug: str, silent: bool = False) -> int:
    """Unified Stage 4.2.5 Sync: YouTube Data + YouTube Analytics API v2 + TikTok Display API v2 + Drive Inbox."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    ch_summary: dict[str, Any] = {}
    yt_videos: list[dict[str, Any]] = []
    yt_deep: dict[str, Any] = {"ok": False, "needs_scope": False, "enriched_count": 0, "yt_audience": {}}
    yt_warning = ""
    yt_saved = False
    g_token: str | None = None
    yt_token: str | None = None
    try:
        g_token = get_google_access_token("GOOGLE_REFRESH_TOKEN")
    except Exception as exc:
        print(f"[analytics] Google Drive OAuth warning (continuing without Drive): {exc}", flush=True)
    try:
        yt_token = get_google_access_token("YT_REFRESH_TOKEN") or get_google_access_token("YOUTUBE_REFRESH_TOKEN") or g_token
    except Exception as exc:
        yt_warning = f"⚠️ YouTube OAuth error: {exc}"
        print(f"[analytics] {yt_warning}", flush=True)
        yt_token = g_token

    # 1. YouTube Data API v3 + YouTube Analytics API v2
    if yt_token:
        try:
            ch_summary, yt_videos = fetch_youtube_channel_videos(yt_token, max_results=30)
            if not ch_summary:
                raise RuntimeError("Channel unavailable")
            if yt_videos:
                yt_deep = fetch_youtube_deep_analytics(yt_token, yt_videos)
            yt_daily = {
                "platform": "youtube",
                "metric_date": today,
                "views": sum(v["views"] for v in yt_videos),
                "likes": sum(v["likes"] for v in yt_videos),
                "comments": sum(v["comments"] for v in yt_videos),
                "shares": sum(v.get("shares", 0) for v in yt_videos),
            }
            sync_payload: dict[str, Any] = {
                "brand_slug": brand_slug,
                "channel": ch_summary,
                "videos": yt_videos,
                "daily": yt_daily,
            }
            if yt_deep.get("yt_audience"):
                sync_payload["audience_profile"] = {"youtube_audience": yt_deep["yt_audience"]}
            result = _push_analytics_to_worker(sync_payload) or {}
            if not result.get("ok") or result.get("upserted_videos") != len(yt_videos):
                raise RuntimeError("YouTube analytics write incomplete")
            yt_saved = True
            yt_warning = ""
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")
            if exc.code == 403 and ("insufficient" in body.lower() or "scope" in body.lower()):
                yt_warning = t("an_yt_403")
            else:
                yt_warning = f"⚠️ YouTube API HTTP {exc.code}."
            print(f"[analytics] YouTube warning: {yt_warning} {body[:250]}", flush=True)
        except Exception as exc:
            yt_warning = f"⚠️ YouTube sync error: {exc}"
            print(f"[analytics] {yt_warning}", flush=True)

    # 2. TikTok Layer 1 (Display API v2 + Spike Detection)
    tt_res: dict[str, Any] = {"connected": False, "videos": [], "spikes": [], "profile": {}}
    try:
        tt_res = sync_tiktok_display_api(brand_slug)
    except Exception as exc:
        tt_res["error"] = str(exc)[:180]
        print(f"[analytics] TikTok Display API warning: {exc}", flush=True)

    # 3. TikTok Layer 2 (Drive 06-ANALYTICS/inbox/ .zip & .csv batch)
    inbox_res = {
        "processed_files": 0,
        "remaining_files": 0,
        "upserted_videos": 0,
        "csv_tables": 0,
        "audience_profile": {},
        "errors": 0,
    }
    if g_token:
        try:
            inbox_res = ingest_drive_analytics_inbox(g_token, brand_slug, max_files=40)
        except Exception as exc:
            inbox_res["errors"] = 1
            print(f"[analytics] Drive inbox warning: {exc}", flush=True)

    combined_aud = dict(inbox_res.get("audience_profile") or {})
    if yt_deep.get("yt_audience"):
        combined_aud["youtube_audience"] = yt_deep["yt_audience"]

    # 4. Save portable snapshot to Drive 06-ANALYTICS/
    tt_saved = bool(tt_res.get("connected") and not tt_res.get("error"))
    all_videos = yt_videos + list(tt_res.get("videos") or [])
    # Keep the last complete report when one feed is missing or unconfirmed.
    snapshot_saved = False
    if g_token and yt_saved and tt_saved and yt_videos and tt_res.get("videos"):
        try:
            combined_daily = {
                "platform": "all",
                "metric_date": today,
                "views": sum(v.get("views", 0) for v in all_videos),
                "likes": sum(v.get("likes", 0) for v in all_videos),
                "comments": sum(v.get("comments", 0) for v in all_videos),
                "shares": sum(v.get("shares", 0) for v in all_videos),
            }
            save_analytics_to_project_drive(
                g_token,
                brand_slug,
                today,
                ch_summary,
                all_videos,
                combined_daily,
                tt_profile=tt_res.get("profile"),
                audience_profile=combined_aud or None,
            )
            snapshot_saved = True
        except Exception as exc:
            print(f"[analytics] Drive 06-ANALYTICS save warning (continuing): {exc}", flush=True)

    # 5. Proactive Spike Alerts
    spikes = tt_res.get("spikes") or []
    if spikes and tg_token and tg_chat:
        spike_lines = "\n".join(
            f"🔥 {s['title'][:58]}\n   {_fmt_num(s['old_views'])} → {_fmt_num(s['new_views'])} (+{_fmt_num(s['delta'])} / +{s['pct']}%)"
            for s in spikes[:5]
        )
        send_alert(tg_token, tg_chat, t("an_spike_title", brand=brand_slug, lines=spike_lines))

    saved_any = yt_saved or tt_saved or bool(inbox_res.get("processed_files"))
    issues = []
    if not yt_saved:
        issues.append("YouTube")
    if not tt_saved:
        issues.append("TikTok")
    if inbox_res.get("errors") or not snapshot_saved:
        issues.append("Drive")
    if issues:
        print("[analytics] Unconfirmed sources: " + ", ".join(issues), flush=True)

    # 6. Clean iPhone-native summary message on manual /sync_analytics
    if tg_token and tg_chat and not silent:
        blocks: list[str] = [t("an_sync_warning", sources=", ".join(issues)) if issues
                             else t("an_updated_title", brand=brand_slug)]

        if yt_saved and yt_videos:
            yt_lines = [
                "▶️ YouTube",
                t("an_videos_views", cnt=len(yt_videos), views=_fmt_num(sum(v["views"] for v in yt_videos))),
                t("an_subs", subs=_fmt_num(ch_summary.get("subscribers", 0))),
            ]
            if yt_deep.get("ok") and yt_deep.get("enriched_count", 0) > 0:
                yt_lines.append(t("an_avg_watch", pct=yt_deep["avg_view_pct"], sec=yt_deep["avg_view_sec"]))
            elif yt_deep.get("needs_scope"):
                yt_lines.append(t("an_needs_scope"))
            blocks.append("\n".join(yt_lines))
        elif yt_warning == t("an_yt_403"):
            blocks.append(yt_warning)

        if tt_saved:
            tt_vids = tt_res.get("videos") or []
            tt_subs = (tt_res.get("profile") or {}).get("follower_count", 0)
            blocks.append(
                "\n".join(
                    [
                        "🎵 TikTok",
                        t("an_videos_views", cnt=len(tt_vids), views=_fmt_num(sum(v["views"] for v in tt_vids))),
                        t("an_subs", subs=_fmt_num(tt_subs)),
                    ]
                )
            )

        if inbox_res["processed_files"] > 0:
            rem_note = t("an_inbox_rem", n=inbox_res["remaining_files"]) if inbox_res["remaining_files"] > 0 else ""
            blocks.append(t("an_inbox", files=inbox_res["processed_files"], vids=inbox_res["upserted_videos"], rem=rem_note))

        aud_lines = _format_audience_lines(inbox_res.get("audience_profile") or {})
        if aud_lines:
            blocks.append(t("an_aud_tt", lines="\n".join(aud_lines)))

        yt_aud_lines = _format_audience_lines(yt_deep.get("yt_audience") or {})
        if yt_aud_lines:
            blocks.append(t("an_aud_yt", lines="\n".join(yt_aud_lines)))

        blocks.append(t("an_footer"))
        send_alert(tg_token, tg_chat, "\n\n".join(blocks))

    return 0 if saved_any else 1
