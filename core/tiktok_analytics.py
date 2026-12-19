"""Stage 4.2 — TikTok Personal Hybrid Analytics (pure stdlib):
Layer 1: TikTok Display API v2 (OAuth2 via Worker, /v2/user/info/ + /v2/video/list/) + Spike Detection
Layer 2: Semi-manual deep metrics ingestion from Drive 06-ANALYTICS/inbox/ (TikTok Studio CSV + iPhone screenshots via Gemini Vision)
"""

from __future__ import annotations

import base64
import csv
from datetime import datetime, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import re
import tempfile
import time
from typing import Any
import urllib.error
import urllib.parse
import urllib.request

from core.gdrive import (
    download_file,
    ensure_project_tree,
    list_files_in_folder,
    move_file_to_folder,
)

IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp")
CSV_EXTS = (".csv", ".tsv")


def _worker_request(method: str, path: str, payload: dict[str, Any] | None = None) -> dict[str, Any] | None:
    worker_url = os.environ.get("WORKER_URL", "").strip().rstrip("/")
    worker_secret = os.environ.get("WORKER_API_SECRET", "").strip()
    if not (worker_url and worker_secret):
        return None
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {
        "X-Worker-Secret": worker_secret,
        "User-Agent": "MediaLoopOS/4.2",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{worker_url}{path}", data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=40) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _tiktok_api(access_token: str, method: str, url: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "Authorization": f"Bearer {access_token}",
        "User-Agent": "MediaLoopOS/4.2",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def sync_tiktok_display_api(brand_slug: str, max_pages: int = 5) -> dict[str, Any]:
    """Layer 1: Pulls Personal TikTok profile & video stats via Display API v2 and pushes to D1."""
    tok_resp = _worker_request("GET", f"/api/tiktok/token?brand={urllib.parse.quote(brand_slug)}")
    if not tok_resp or not tok_resp.get("connected"):
        return {"connected": False, "videos": [], "spikes": [], "profile": {}}
    if not tok_resp.get("ok") or not tok_resp.get("access_token"):
        return {
            "connected": True,
            "error": str(tok_resp.get("error", "Token unavailable")),
            "videos": [],
            "spikes": [],
            "profile": {},
        }

    access_token = str(tok_resp["access_token"])
    profile: dict[str, Any] = {}
    try:
        u_url = (
            "https://open.tiktokapis.com/v2/user/info/"
            "?fields=open_id,display_name,avatar_url,follower_count,following_count,likes_count,video_count"
        )
        u_data = _tiktok_api(access_token, "GET", u_url)
        profile = u_data.get("data", {}).get("user", {}) or {}
        if profile:
            _worker_request("POST", "/api/tiktok/profile", {"brand_slug": brand_slug, "profile": profile})
    except Exception as exc:
        print(f"[tiktok] user/info warning: {exc}", flush=True)

    videos: list[dict[str, Any]] = []
    cursor: int | None = None
    list_url = (
        "https://open.tiktokapis.com/v2/video/list/"
        "?fields=id,create_time,title,video_description,duration,share_url,"
        "view_count,like_count,comment_count,share_count"
    )
    for _ in range(max_pages):
        body: dict[str, Any] = {"max_count": 20}
        if cursor is not None:
            body["cursor"] = cursor
        res = _tiktok_api(access_token, "POST", list_url, body)
        data = res.get("data") or {}
        batch = data.get("videos") or []
        for item in batch:
            vid = str(item.get("id", "")).strip()
            if not vid:
                continue
            create_ts = item.get("create_time")
            pub_iso = (
                datetime.fromtimestamp(int(create_ts), tz=timezone.utc).isoformat()
                if create_ts
                else None
            )
            title = str(item.get("title") or item.get("video_description") or "").strip()
            videos.append(
                {
                    "platform": "tiktok",
                    "video_id": vid,
                    "title": title[:240],
                    "url": str(item.get("share_url", "")).strip(),
                    "published_at": pub_iso,
                    "duration_sec": int(item.get("duration") or 0),
                    "views": int(item.get("view_count") or 0),
                    "likes": int(item.get("like_count") or 0),
                    "comments": int(item.get("comment_count") or 0),
                    "shares": int(item.get("share_count") or 0),
                    "source": "api",
                }
            )
        if not data.get("has_more"):
            break
        cursor = data.get("cursor")
        if cursor is None:
            break

    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    daily = {
        "platform": "tiktok",
        "metric_date": today,
        "views": sum(v["views"] for v in videos),
        "likes": sum(v["likes"] for v in videos),
        "comments": sum(v["comments"] for v in videos),
        "shares": sum(v["shares"] for v in videos),
    }

    sync_res = _worker_request(
        "POST",
        "/api/analytics/sync",
        {"brand_slug": brand_slug, "videos": videos, "daily": daily},
    ) or {}
    spikes = sync_res.get("spikes") or []
    print(f"[tiktok] Display API synced {len(videos)} videos for {brand_slug}, spikes={len(spikes)}", flush=True)
    return {"connected": True, "profile": profile, "videos": videos, "spikes": spikes}


# ---------------- Layer 2: Drive Inbox Bulk Ingestion (CSV + Screenshots) ----------------


def _normalize_title(raw: str) -> str:
    cleaned = re.sub(r"[#@]\S+", "", str(raw or "").lower())
    cleaned = re.sub(r"[^a-zа-яіїєґ0-9]+", " ", cleaned, flags=re.IGNORECASE)
    return cleaned.strip()


def _parse_number(raw: Any) -> float:
    if raw is None:
        return 0.0
    if isinstance(raw, (int, float)):
        return float(raw)
    s = str(raw).strip().replace("\u00a0", "").replace(" ", "").replace("%", "")
    if not s or s in ("-", "—", "n/a", "null"):
        return 0.0
    mult = 1.0
    low = s.lower()
    if low.endswith("k") or low.endswith("тис.") or low.endswith("тыс.") or low.endswith("тис") or low.endswith("тыс"):
        mult = 1000.0
        s = re.sub(r"(k|тис\.?|тыс\.?)$", "", low)
    elif low.endswith("m") or low.endswith("млн") or low.endswith("млн."):
        mult = 1_000_000.0
        s = re.sub(r"(m|млн\.?)$", "", low)
    s = s.replace(",", ".")
    m = re.search(r"-?\d+(?:\.\d+)?", s)
    return float(m.group(0)) * mult if m else 0.0


def _parse_duration_sec(raw: Any) -> float:
    if raw is None:
        return 0.0
    if isinstance(raw, (int, float)):
        return float(raw)
    s = str(raw).strip().lower()
    if not s:
        return 0.0
    if ":" in s:
        parts = [p for p in s.split(":") if p.strip().replace(".", "").isdigit()]
        if len(parts) == 2:
            return float(parts[0]) * 60 + float(parts[1])
        if len(parts) == 3:
            return float(parts[0]) * 3600 + float(parts[1]) * 60 + float(parts[2])
    total = 0.0
    matched = False
    for pat, factor in (
        (r"(\d+(?:[.,]\d+)?)\s*(?:h|hr|год|ч)", 3600.0),
        (r"(\d+(?:[.,]\d+)?)\s*(?:m|min|хв|мин)", 60.0),
        (r"(\d+(?:[.,]\d+)?)\s*(?:s|sec|с|сек)", 1.0),
    ):
        m = re.search(pat, s)
        if m:
            total += float(m.group(1).replace(",", ".")) * factor
            matched = True
    if matched:
        return total
    return _parse_number(s)


def _match_video_id(title: str, existing_videos: list[dict[str, Any]], published_date: str | None = None, views: int = 0) -> tuple[str, str]:
    norm = _normalize_title(title)
    if norm:
        for row in existing_videos:
            ex_norm = _normalize_title(row.get("title", ""))
            if not ex_norm:
                continue
            if ex_norm == norm or (len(norm) >= 14 and norm[:24] in ex_norm) or (len(ex_norm) >= 14 and ex_norm[:24] in norm):
                return str(row["video_id"]), str(row.get("title") or title)
    basis = norm or f"views_{views}_{published_date or 'unknown'}"
    short_hash = hashlib.sha256(basis.encode("utf-8")).hexdigest()[:12]
    fallback_title = title.strip() or f"TikTok Video ({published_date or 'historical'})"
    return f"tt_hist_{short_hash}", fallback_title


def parse_tiktok_csv(file_path: Path, existing_videos: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Parses TikTok Studio exported CSV files (Content / Video exports in EN, UK, RU)."""
    raw_text = file_path.read_text(encoding="utf-8-sig", errors="replace")
    sample = raw_text[:2048]
    delimiter = ";" if sample.count(";") > sample.count(",") else ","
    reader = csv.DictReader(io.StringIO(raw_text), delimiter=delimiter)
    if not reader.fieldnames:
        return []

    def pick(row: dict[str, Any], *aliases: str) -> Any:
        low_map = {str(k or "").strip().lower(): v for k, v in row.items()}
        for alias in aliases:
            a = alias.lower()
            if a in low_map and str(low_map[a] or "").strip():
                return low_map[a]
            for k, v in low_map.items():
                if a in k and str(v or "").strip():
                    return v
        return None

    results: list[dict[str, Any]] = []
    for row in reader:
        title = str(
            pick(row, "video title", "title", "caption", "description", "назва", "название", "опис", "описание") or ""
        ).strip()
        url = str(pick(row, "video link", "link", "url", "посилання", "ссылка") or "").strip()
        vid_raw = str(pick(row, "video id", "video_id", "post id") or "").strip()
        if not vid_raw and url:
            m = re.search(r"/video/(\d+)", url)
            if m:
                vid_raw = m.group(1)

        views = int(_parse_number(pick(row, "video views", "views", "перегляди", "просмотры")))
        likes = int(_parse_number(pick(row, "likes", "лайки", "вподобання")))
        comments = int(_parse_number(pick(row, "comments", "коментарі", "комментарии")))
        shares = int(_parse_number(pick(row, "shares", "поширення", "репосты", "поделились")))
        saves = int(_parse_number(pick(row, "favorites", "saves", "bookmarks", "збереження", "сохранения", "избранное")))
        reach = int(_parse_number(pick(row, "reached audience", "reach", "охоплення", "охват")))
        avg_watch = _parse_duration_sec(pick(row, "average watch time", "avg watch time", "середній час", "среднее время"))
        total_watch = _parse_duration_sec(pick(row, "total play time", "total watch time", "загальний час", "общее время"))
        full_watch = _parse_number(pick(row, "watched full video", "full video", "повний перегляд", "досмотр", "досмотрели"))
        duration_sec = int(_parse_duration_sec(pick(row, "duration", "тривалість", "длительность")))
        pub_raw = str(pick(row, "post time", "date", "published", "дата") or "").strip() or None

        if not title and not vid_raw and views == 0:
            continue

        if vid_raw:
            video_id, final_title = vid_raw, title or f"TikTok {vid_raw}"
        else:
            video_id, final_title = _match_video_id(title, existing_videos, pub_raw, views)

        results.append(
            {
                "platform": "tiktok",
                "video_id": video_id,
                "title": final_title[:240],
                "url": url[:300],
                "published_at": pub_raw,
                "duration_sec": duration_sec,
                "views": views,
                "likes": likes,
                "comments": comments,
                "shares": shares,
                "saves": saves,
                "reach": reach,
                "avg_watch_sec": round(avg_watch, 2),
                "total_watch_sec": round(total_watch, 2),
                "full_watch_rate": round(full_watch, 2),
                "source": "csv",
            }
        )
    return results


def parse_tiktok_screenshot_gemini(file_path: Path) -> dict[str, Any] | None:
    """Extracts TikTok analytics metrics from an iPhone screenshot using Gemini 2.5 Flash Vision."""
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("Missing GEMINI_API_KEY for screenshot OCR")

    ext = file_path.suffix.lower()
    mime = "image/png" if ext == ".png" else ("image/webp" if ext == ".webp" else "image/jpeg")
    b64 = base64.b64encode(file_path.read_bytes()).decode("ascii")

    prompt = (
        "You are a precision OCR extractor for TikTok mobile/Studio analytics screenshots (English, Ukrainian, or Russian UI). "
        "Extract EVERY visible metric into strict JSON. Use 0 or null when a metric is NOT visible on this screenshot (never invent values).\n"
        "Return ONLY valid JSON with schema:\n"
        '{"is_tiktok_analytics": true, "screen_type": "overview|retention|viewers|unknown", '
        '"title": "", "published_date": null, "duration_sec": 0, "views": 0, "likes": 0, "comments": 0, '
        '"shares": 0, "saves": 0, "reach": 0, "avg_watch_sec": 0.0, "total_watch_sec": 0.0, "full_watch_rate": 0.0, '
        '"retention": {"sec_3_pct": null, "sec_10_pct": null, "drop_point_sec": null, "summary": ""}, '
        '"traffic_sources": {"for_you": null, "profile": null, "search": null, "following": null, "sound": null, "other": null}, '
        '"demographics": {"top_countries": [], "gender": {}, "top_ages": []}}'
    )

    req = urllib.request.Request(
        f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key={api_key}",
        data=json.dumps(
            {
                "contents": [
                    {
                        "role": "user",
                        "parts": [
                            {"text": prompt},
                            {"inlineData": {"mimeType": mime, "data": b64}},
                        ],
                    }
                ],
                "generationConfig": {
                    "temperature": 0.1,
                    "responseMimeType": "application/json",
                },
            }
        ).encode("utf-8"),
        headers={"Content-Type": "application/json", "User-Agent": "MediaLoopOS/4.2"},
    )
    with urllib.request.urlopen(req, timeout=45) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    raw = data.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("text", "{}")
    raw = re.sub(r"^```(?:json)?|```$", "", raw.strip(), flags=re.IGNORECASE).strip()
    start, end = raw.find("{"), raw.rfind("}")
    if start != -1 and end > start:
        raw = raw[start : end + 1]
    parsed = json.loads(raw)
    if not parsed.get("is_tiktok_analytics", True):
        return None
    return parsed


def _merge_video_record(base: dict[str, Any], inc: dict[str, Any]) -> dict[str, Any]:
    out = dict(base)
    if inc.get("title") and len(str(inc["title"])) > len(str(out.get("title", ""))):
        out["title"] = inc["title"]
    if inc.get("published_at") and not out.get("published_at"):
        out["published_at"] = inc["published_at"]
    for int_field in ("duration_sec", "views", "likes", "comments", "shares", "saves", "reach"):
        out[int_field] = max(int(out.get(int_field) or 0), int(inc.get(int_field) or 0))
    for flt_field in ("avg_watch_sec", "total_watch_sec", "full_watch_rate"):
        val = float(inc.get(flt_field) or 0)
        if val > 0:
            out[flt_field] = max(float(out.get(flt_field) or 0), val)
    for json_field in ("retention_json", "traffic_sources_json", "demographics_json"):
        merged = dict(out.get(json_field) or {})
        for k, v in (inc.get(json_field) or {}).items():
            if v not in (None, "", [], {}):
                merged[k] = v
        out[json_field] = merged
    return out


def ingest_drive_analytics_inbox(
    access_token: str,
    brand_slug: str,
    max_files: int = 40,
) -> dict[str, Any]:
    """Layer 2: Batch-parses CSVs & iPhone screenshots from 06-ANALYTICS/inbox/ -> D1 -> moves to processed/."""
    tree = ensure_project_tree(access_token, brand_slug)
    inbox_id = tree["analytics_inbox"]
    processed_id = tree["analytics_processed"]
    files = list_files_in_folder(access_token, inbox_id)
    if not files:
        return {"processed_files": 0, "remaining_files": 0, "upserted_videos": 0, "errors": 0}

    # Sort deterministically by filename then createdTime so 2-screenshot pairs stay adjacent
    files.sort(key=lambda f: (str(f.get("name", "")).lower(), str(f.get("createdTime", ""))))
    batch = files[:max_files]
    remaining = max(0, len(files) - len(batch))

    existing_resp = _worker_request(
        "GET",
        f"/api/analytics/videos?brand={urllib.parse.quote(brand_slug)}&platform=tiktok&limit=200",
    ) or {}
    existing_videos: list[dict[str, Any]] = list(existing_resp.get("videos") or [])

    merged_by_id: dict[str, dict[str, Any]] = {}
    last_screenshot_vid: str | None = None
    processed_count = 0
    error_count = 0

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        for f in batch:
            fid = str(f.get("id", ""))
            fname = str(f.get("name", "file"))
            ext = Path(fname).suffix.lower()
            if ext not in CSV_EXTS and ext not in IMAGE_EXTS:
                continue
            local_path = tmp / f"{fid[:8]}_{fname}"
            try:
                download_file(access_token, fid, local_path)
                if ext in CSV_EXTS:
                    csv_videos = parse_tiktok_csv(local_path, existing_videos)
                    for v in csv_videos:
                        vid = v["video_id"]
                        merged_by_id[vid] = _merge_video_record(merged_by_id[vid], v) if vid in merged_by_id else v
                    last_screenshot_vid = None
                elif ext in IMAGE_EXTS:
                    extracted = parse_tiktok_screenshot_gemini(local_path)
                    time.sleep(0.5)
                    if extracted:
                        title = str(extracted.get("title") or "").strip()
                        views = int(_parse_number(extracted.get("views")))
                        pub = extracted.get("published_date") or None
                        # If this is the 2nd screenshot (viewers/traffic) with no title, merge with the previous screenshot
                        if not title and last_screenshot_vid and last_screenshot_vid in merged_by_id:
                            vid = last_screenshot_vid
                            final_title = merged_by_id[vid]["title"]
                        else:
                            vid, final_title = _match_video_id(title, existing_videos, pub, views)
                            last_screenshot_vid = vid
                        rec = {
                            "platform": "tiktok",
                            "video_id": vid,
                            "title": final_title[:240],
                            "published_at": pub,
                            "duration_sec": int(_parse_duration_sec(extracted.get("duration_sec"))),
                            "views": views,
                            "likes": int(_parse_number(extracted.get("likes"))),
                            "comments": int(_parse_number(extracted.get("comments"))),
                            "shares": int(_parse_number(extracted.get("shares"))),
                            "saves": int(_parse_number(extracted.get("saves"))),
                            "reach": int(_parse_number(extracted.get("reach"))),
                            "avg_watch_sec": round(_parse_duration_sec(extracted.get("avg_watch_sec")), 2),
                            "total_watch_sec": round(_parse_duration_sec(extracted.get("total_watch_sec")), 2),
                            "full_watch_rate": round(_parse_number(extracted.get("full_watch_rate")), 2),
                            "retention_json": extracted.get("retention") or {},
                            "traffic_sources_json": extracted.get("traffic_sources") or {},
                            "demographics_json": extracted.get("demographics") or {},
                            "source": "screenshot",
                        }
                        merged_by_id[vid] = _merge_video_record(merged_by_id[vid], rec) if vid in merged_by_id else rec

                move_file_to_folder(access_token, fid, inbox_id, processed_id)
                processed_count += 1
            except Exception as exc:
                error_count += 1
                print(f"[tiktok:inbox] Failed on {fname}: {exc}", flush=True)

    videos_to_push = list(merged_by_id.values())
    upserted = 0
    if videos_to_push:
        for i in range(0, len(videos_to_push), 25):
            chunk = videos_to_push[i : i + 25]
            res = _worker_request("POST", "/api/analytics/sync", {"brand_slug": brand_slug, "videos": chunk}) or {}
            upserted += int(res.get("upserted_videos") or len(chunk))

    print(
        f"[tiktok:inbox] Processed {processed_count} files ({error_count} errors, {remaining} remaining) -> {upserted} videos upserted",
        flush=True,
    )
    return {
        "processed_files": processed_count,
        "remaining_files": remaining,
        "upserted_videos": upserted,
        "errors": error_count,
    }
