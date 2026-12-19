"""Stage 4.2 Unified Analytics Collector — YouTube + TikTok Display API v2 + Drive Inbox -> Cloudflare D1 Closed Loop (pure stdlib)."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import tempfile
from typing import Any
import urllib.error
import urllib.parse
import urllib.request

from core.gdrive import ensure_project_tree, get_google_access_token, upload_file_to_folder
from core.telegram_handoff import send_alert
from core.tiktok_analytics import format_audience_brief, ingest_drive_analytics_inbox, sync_tiktok_display_api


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
    with urllib.request.urlopen(req, timeout=30) as resp:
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
    channel_summary = {
        "channel_id": str(channel.get("id", "")),
        "channel_title": str(channel.get("snippet", {}).get("title", "")),
        "subscribers": int(ch_stats.get("subscriberCount", 0) or 0),
        "total_views": int(ch_stats.get("viewCount", 0) or 0),
        "video_count": int(ch_stats.get("videoCount", 0) or 0),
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
        url = f"https://www.youtube.com/shorts/{vid}" if dur_sec <= 180 else f"https://www.youtube.com/watch?v={vid}"
        videos.append(
            {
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
        )

    videos.sort(key=lambda x: (x["views"], x["likes"]), reverse=True)
    return channel_summary, videos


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
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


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
        f"- YouTube Channel: {ch_summary.get('channel_title') or brand_slug} (Subscribers: {ch_summary.get('subscribers', 0)})",
    ]
    if tt_profile:
        lines.append(
            f"- TikTok Profile: {tt_profile.get('display_name') or brand_slug} "
            f"(Followers: {tt_profile.get('follower_count', 0)}, Videos: {tt_profile.get('video_count', 0)})"
        )
    lines.extend(
        [
            f"- Tracked Videos: {len(videos)}",
            f"- Combined Views (tracked): {total_views} (avg {avg_views}/video)",
            f"- Combined Likes: {total_likes} | Comments: {total_comments} | Saves: {total_saves}",
            "",
            "## Top Performers (Winning Patterns for Future Signals & Scripts)",
        ]
    )
    sorted_vids = sorted(videos, key=lambda x: (x.get("views", 0), x.get("likes", 0)), reverse=True)
    for i, v in enumerate(sorted_vids[:12], 1):
        views = v.get("views", 0)
        eng = round(((v.get("likes", 0) + v.get("comments", 0) + v.get("saves", 0)) / views) * 100, 2) if views > 0 else 0.0
        deep = []
        if v.get("avg_watch_sec"):
            deep.append(f"avg_watch={v['avg_watch_sec']}s")
        if v.get("full_watch_rate"):
            deep.append(f"full_watch={v['full_watch_rate']}%")
        if v.get("saves"):
            deep.append(f"saves={v['saves']}")
        deep_str = f" | {', '.join(deep)}" if deep else ""
        lines.append(
            f"{i}. **[{v.get('platform', 'yt')}] {v.get('title', '')}** — {views} views, {v.get('likes', 0)} likes "
            f"({eng}% eng, {v.get('duration_sec', 0)}s{deep_str})"
        )
    if len(sorted_vids) > 12:
        lines.extend(["", "## Lower Performers (Angles/Formats to Rethink)"])
        for v in sorted_vids[-5:]:
            lines.append(
                f"- [{v.get('platform', 'yt')}] {v.get('title', '')} — {v.get('views', 0)} views, {v.get('likes', 0)} likes"
            )
    if audience_profile:
        lines.extend(["", "## Audience Profile (TikTok Studio Export)"])
        brief = format_audience_brief(audience_profile)
        if brief:
            lines.append(f"- Summary: {brief}")
        if audience_profile.get("viewers_summary"):
            vs = audience_profile["viewers_summary"]
            lines.append(
                f"- Viewers: {vs.get('total_viewers', 0)} total "
                f"(New: {vs.get('new_viewers', 0)}, Returning: {vs.get('returning_viewers', 0)} / {vs.get('returning_pct', 0)}%)"
            )
        if audience_profile.get("overview_summary"):
            ov = audience_profile["overview_summary"]
            lines.append(
                f"- Period Overview: {ov.get('video_views', 0)} views, {ov.get('profile_views', 0)} profile views, "
                f"peak day {ov.get('peak_day', '')} ({ov.get('peak_day_views', 0)} views)"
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
    md_text = build_self_learning_markdown(brand_slug, today, ch_summary, videos, tt_profile=tt_profile, audience_profile=audience_profile)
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
        j_info = upload_file_to_folder(access_token, json_path, folder_id, json_path.name, "application/json")
        m_info = upload_file_to_folder(access_token, md_path, folder_id, md_path.name, "text/markdown")
    return {"json_url": j_info.get("webViewLink", ""), "md_url": m_info.get("webViewLink", "")}


def run_sync_analytics(brand_slug: str, silent: bool = False) -> int:
    """Unified Stage 4.2 Sync: YouTube + TikTok Display API v2 (+ Spike Alerts) + Drive 06-ANALYTICS/inbox/."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    yt_token = get_google_access_token("YT_REFRESH_TOKEN") or get_google_access_token("GOOGLE_REFRESH_TOKEN")
    g_token = get_google_access_token("GOOGLE_REFRESH_TOKEN")

    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    ch_summary: dict[str, Any] = {}
    yt_videos: list[dict[str, Any]] = []
    yt_warning = ""

    # 1. YouTube Data API v3
    if yt_token:
        try:
            ch_summary, yt_videos = fetch_youtube_channel_videos(yt_token, max_results=30)
            yt_daily = {
                "platform": "youtube",
                "metric_date": today,
                "views": sum(v["views"] for v in yt_videos),
                "likes": sum(v["likes"] for v in yt_videos),
                "comments": sum(v["comments"] for v in yt_videos),
                "shares": 0,
            }
            _push_analytics_to_worker(
                {"brand_slug": brand_slug, "channel": ch_summary, "videos": yt_videos, "daily": yt_daily}
            )
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")
            if exc.code == 403 and ("insufficient" in body.lower() or "scope" in body.lower()):
                yt_warning = "⚠️ YouTube API 403 (нужен scope youtube.readonly)."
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

    # 3. TikTok Layer 2 (Drive 06-ANALYTICS/inbox/ CSV + Screenshots batch)
    inbox_res = {"processed_files": 0, "remaining_files": 0, "upserted_videos": 0, "csv_tables": 0, "audience_profile": {}, "errors": 0}
    if g_token:
        try:
            inbox_res = ingest_drive_analytics_inbox(g_token, brand_slug, max_files=40)
        except Exception as exc:
            print(f"[analytics] Drive inbox warning: {exc}", flush=True)

    # 4. Save portable snapshot to Drive 06-ANALYTICS/
    all_videos = yt_videos + list(tt_res.get("videos") or [])
    if g_token and all_videos:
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
                audience_profile=inbox_res.get("audience_profile"),
            )
        except Exception as exc:
            print(f"[analytics] Drive 06-ANALYTICS save warning (continuing): {exc}", flush=True)

    # 5. Proactive Spike Alerts (sent even on silent daily cron!)
    spikes = tt_res.get("spikes") or []
    if spikes and tg_token and tg_chat:
        spike_lines = "\n".join(
            f"🔥 <b>{s['title'][:64]}</b>: {s['old_views']:,} → {s['new_views']:,} (+{s['delta']:,} / +{s['pct']}%)".replace(",", " ")
            for s in spikes[:5]
        )
        send_alert(
            tg_token,
            tg_chat,
            f"🚨 Всплеск просмотров на старых роликах TikTok ({brand_slug})!\n\n"
            f"{spike_lines}\n\n"
            f"При желании закинь свежую выгрузку из TikTok Studio (.zip / .csv) в Drive → 06-ANALYTICS/inbox/ и нажми /sync_analytics.",
        )

    # 6. Summary message on manual /sync_analytics
    if tg_token and tg_chat and not silent:
        parts = [f"✅ Синхронизация аналитики завершена ({brand_slug})!"]
        if yt_videos:
            yt_views = f"{sum(v['views'] for v in yt_videos):,}".replace(",", " ")
            parts.append(f"▶️ YouTube: {len(yt_videos)} видео | {yt_views} просм. | 👥 {ch_summary.get('subscribers', 0)}")
        elif yt_warning:
            parts.append(yt_warning)

        if tt_res.get("connected"):
            tt_vids = tt_res.get("videos") or []
            tt_views = f"{sum(v['views'] for v in tt_vids):,}".replace(",", " ")
            tt_subs = (tt_res.get("profile") or {}).get("follower_count", 0)
            parts.append(f"🎵 TikTok API: {len(tt_vids)} видео | {tt_views} просм. | 👥 {tt_subs}")
        elif tt_res.get("error"):
            parts.append(f"⚠️ TikTok API ошибка: {tt_res['error']}")
        else:
            parts.append("🎵 TikTok API: пока не подключён (/tiktok)")

        if inbox_res["processed_files"] > 0 or inbox_res["errors"] > 0:
            rem_note = (
                f" (осталось ещё {inbox_res['remaining_files']} — нажми /sync_analytics ещё раз)"
                if inbox_res["remaining_files"] > 0
                else ""
            )
            csv_note = f" ({inbox_res.get('csv_tables', 0)} CSV)" if inbox_res.get("csv_tables") else ""
            parts.append(
                f"📥 06-ANALYTICS/inbox/: обработано {inbox_res['processed_files']} файлов{csv_note} → "
                f"обновлено {inbox_res['upserted_videos']} роликов{rem_note}"
            )
            aud_brief = format_audience_brief(inbox_res.get("audience_profile") or {})
            if aud_brief:
                parts.append(f"👥 Аудитория (TikTok Studio): {aud_brief}")
        else:
            parts.append("📥 06-ANALYTICS/inbox/: новых файлов нет")

        parts.append("\nОткрой /analytics для сводки или /signals для новых тем на основе статистики.")
        send_alert(tg_token, tg_chat, "\n".join(parts))

    return 0
