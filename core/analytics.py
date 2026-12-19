"""Stage 4 Analytics Collector — YouTube Data API v3 -> Cloudflare D1 Closed Loop (pure stdlib)."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
import re
from typing import Any
import urllib.error
import urllib.parse
import urllib.request

from pathlib import Path
import tempfile

from core.gdrive import ensure_project_tree, get_google_access_token, upload_file_to_folder
from core.telegram_handoff import send_alert


def _yt_get_json(access_token: str, endpoint: str, params: dict[str, Any]) -> dict[str, Any]:
    qs = urllib.parse.urlencode(params)
    url = f"https://www.googleapis.com/youtube/v3/{endpoint}?{qs}"
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {access_token}",
            "Accept": "application/json",
            "User-Agent": "MediaLoopOS/4.0",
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
            "User-Agent": "MediaLoopOS/4.0",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))




def build_self_learning_markdown(brand_slug: str, today: str, ch_summary: dict[str, Any], videos: list[dict[str, Any]]) -> str:
    """Builds a portable, 100% brand-agnostic self-learning analytics report for PROJECTS/<slug>/06-ANALYTICS/."""
    total_views = sum(v["views"] for v in videos)
    total_likes = sum(v["likes"] for v in videos)
    total_comments = sum(v["comments"] for v in videos)
    avg_views = round(total_views / len(videos)) if videos else 0

    lines = [
        f"# Analytics & Self-Learning Snapshot — {brand_slug} ({today})",
        "",
        "## Channel Summary",
        f"- Channel: {ch_summary.get('channel_title') or brand_slug}",
        f"- Subscribers: {ch_summary.get('subscribers', 0)}",
        f"- Tracked Videos: {len(videos)}",
        f"- Combined Views (tracked): {total_views} (avg {avg_views}/video)",
        f"- Combined Likes: {total_likes} | Comments: {total_comments}",
        "",
        "## Top Performers (Winning Patterns for Future Signals & Scripts)",
    ]
    for i, v in enumerate(videos[:10], 1):
        eng = round(((v["likes"] + v["comments"] + v.get("saves", 0)) / v["views"]) * 100, 2) if v["views"] > 0 else 0.0
        lines.append(
            f"{i}. **{v['title']}** — {v['views']} views, {v['likes']} likes, {v['comments']} comments "
            f"({eng}% eng, {v['duration_sec']}s, published {v.get('published_at') or 'n/a'})"
        )
    if len(videos) > 10:
        lines.extend(["", "## Lower Performers (Angles/Formats to Rethink)"])
        for v in videos[-5:]:
            lines.append(f"- {v['title']} — {v['views']} views, {v['likes']} likes ({v['duration_sec']}s)")
    lines.append("")
    return "\n".join(lines)


def save_analytics_to_project_drive(
    access_token: str,
    brand_slug: str,
    today: str,
    ch_summary: dict[str, Any],
    videos: list[dict[str, Any]],
    daily: dict[str, Any],
) -> dict[str, str]:
    """Saves structured JSON + Markdown self-learning snapshot into MediaLoop-OS/PROJECTS/<slug>/06-ANALYTICS/."""
    tree = ensure_project_tree(access_token, brand_slug)
    folder_id = tree["analytics_root"]
    md_text = build_self_learning_markdown(brand_slug, today, ch_summary, videos)
    json_payload = {
        "brand_slug": brand_slug,
        "snapshot_date": today,
        "channel": ch_summary,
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
    """Syncs YouTube channel metrics to Cloudflare D1 and reports summary to Telegram."""
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    yt_token = get_google_access_token("YT_REFRESH_TOKEN") or get_google_access_token("GOOGLE_REFRESH_TOKEN")
    g_token = get_google_access_token("GOOGLE_REFRESH_TOKEN")
    if not yt_token:
        raise RuntimeError("Missing YT_REFRESH_TOKEN / GOOGLE_REFRESH_TOKEN for sync_analytics")

    try:
        ch_summary, videos = fetch_youtube_channel_videos(yt_token, max_results=30)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        if exc.code == 403 and ("insufficient" in body.lower() or "scope" in body.lower()):
            msg = (
                "⚠️ YouTube API вернул 403 (недостаточно прав токена для чтения статистики).\n"
                "Нужно один раз перевыпустить GOOGLE_REFRESH_TOKEN с правом youtube.readonly "
                "(в дополнение к drive и youtube.upload)."
            )
            print(f"[analytics] {msg}\n{body[:300]}", flush=True)
            if tg_token and tg_chat and not silent:
                send_alert(tg_token, tg_chat, msg)
            return 0
        raise RuntimeError(f"YouTube Analytics HTTP {exc.code}: {body[:400]}") from exc

    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    daily = {
        "platform": "youtube",
        "metric_date": today,
        "views": sum(v["views"] for v in videos),
        "likes": sum(v["likes"] for v in videos),
        "comments": sum(v["comments"] for v in videos),
        "shares": 0,
    }

    res = _push_analytics_to_worker(
        {
            "brand_slug": brand_slug,
            "channel": ch_summary,
            "videos": videos,
            "daily": daily,
        }
    )
    drive_saved = {}
    try:
        if g_token:
            drive_saved = save_analytics_to_project_drive(g_token, brand_slug, today, ch_summary, videos, daily)
    except Exception as exc:
        print(f"[analytics] Drive 06-ANALYTICS save warning (continuing): {exc}", flush=True)
    print(
        f"[analytics] Synced {len(videos)} YouTube videos for {brand_slug} -> D1 ok={bool(res and res.get('ok'))}, Drive={bool(drive_saved)}",
        flush=True,
    )

    if tg_token and tg_chat and not silent:
        if not videos:
            send_alert(
                tg_token,
                tg_chat,
                f"ℹ️ На YouTube-канале для {brand_slug} пока не найдено опубликованных видео.",
            )
            return 0
        top3 = videos[:3]
        top_lines = "\n".join(
            f"{i + 1}. {v['views']:,} просм. • ❤️{v['likes']} — {v['title'][:58]}".replace(",", " ")
            for i, v in enumerate(top3)
        )
        total_views = f"{daily['views']:,}".replace(",", " ")
        subs = ch_summary.get("subscribers", 0)
        msg = (
            f"✅ Аналитика YouTube обновлена ({brand_slug})!\n"
            f"📊 Роликов: {len(videos)} | Просмотров: {total_views} | Подписчиков: {subs}\n\n"
            f"🏆 Топ-3 (уже переданы в /signals и /new):\n{top_lines}\n\n"
            f"Открой /analytics для полной сводки или /signals для новых тем."
        )
        send_alert(tg_token, tg_chat, msg)

    return 0
