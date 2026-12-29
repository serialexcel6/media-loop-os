"""Stage 4.2 — TikTok Personal Hybrid Analytics (pure stdlib):
Layer 1: TikTok Display API v2 (OAuth2 via Worker, /v2/user/info/ + /v2/video/list/) + Spike Detection
Layer 2: Drive 06-ANALYTICS/inbox/ batch ingestion (TikTok Studio .zip & .csv exports: Overview, Content, Followers, Viewers)
"""

from __future__ import annotations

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
from core.http_retry import urlopen_with_retry
from core.i18n import get_all_locale_list, t
import zipfile

from core.gdrive import (
    download_file,
    ensure_project_tree,
    list_files_in_folder,
    move_file_to_folder,
)

CSV_EXTS = (".csv", ".tsv")
ZIP_EXTS = (".zip",)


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
    with urlopen_with_retry(req, timeout=40) as resp:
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
    with urlopen_with_retry(req, timeout=30) as resp:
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
        if (res.get("error") or {}).get("code") not in (None, "ok") or not isinstance(data.get("videos"), list):
            raise RuntimeError("TikTok video list unavailable")
        batch = data["videos"]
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
            title = _fix_mojibake(str(item.get("title") or item.get("video_description") or "").strip())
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
    if sync_res.get("ok") is not True or sync_res.get("upserted_videos") != len(videos):
        raise RuntimeError("TikTok analytics write incomplete")
    spikes = sync_res.get("spikes") or []
    print(f"[tiktok] Display API synced {len(videos)} videos for {brand_slug}, spikes={len(spikes)}", flush=True)
    return {"connected": True, "profile": profile, "videos": videos, "spikes": spikes}


# ---------------- Layer 2: Drive Inbox Bulk Ingestion (TikTok Studio .zip & .csv) ----------------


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


def _normalize_title(raw: str) -> str:
    cleaned = re.sub(r"[#@]\S+", "", str(raw or "").lower())
    cleaned = re.sub(r"[^\w]+|_", " ", cleaned, flags=re.UNICODE)
    return cleaned.strip()


def _parse_number(raw: Any) -> float:
    if raw is None:
        return 0.0
    if isinstance(raw, (int, float)):
        return float(raw)
    s = str(raw).strip().replace("\u00a0", "").replace(" ", "").replace("%", "")
    if not s or s.lower() in ("-", "—", "n/a", "null", "undefined", "nan"):
        return 0.0
    mult = 1.0
    low = s.lower()
    k_sufs = sorted(get_all_locale_list("num_k_suffixes") or ["k"], key=len, reverse=True)
    m_sufs = sorted(get_all_locale_list("num_m_suffixes") or ["m"], key=len, reverse=True)
    k_hit = next((sf for sf in k_sufs if low.endswith(sf)), "")
    m_hit = next((sf for sf in m_sufs if low.endswith(sf)), "")
    if k_hit:
        mult = 1000.0
        s = low[:-len(k_hit)]
    elif m_hit:
        mult = 1_000_000.0
        s = low[:-len(m_hit)]
    s = s.replace(",", ".")
    m = re.search(r"-?\d+(?:\.\d+)?", s)
    return float(m.group(0)) * mult if m else 0.0


def _parse_duration_sec(raw: Any) -> float:
    if raw is None:
        return 0.0
    if isinstance(raw, (int, float)):
        return float(raw)
    s = str(raw).strip().lower()
    if not s or s in ("undefined", "n/a", "-", "—"):
        return 0.0
    if ":" in s:
        parts = [p for p in s.split(":") if p.strip().replace(".", "").isdigit()]
        if len(parts) == 2:
            return float(parts[0]) * 60 + float(parts[1])
        if len(parts) == 3:
            return float(parts[0]) * 3600 + float(parts[1]) * 60 + float(parts[2])
    total = 0.0
    matched = False
    h_pat = "|".join(re.escape(u) for u in (get_all_locale_list("dur_h_units") or ["h", "hr"]))
    m_pat = "|".join(re.escape(u) for u in (get_all_locale_list("dur_m_units") or ["m", "min"]))
    s_pat = "|".join(re.escape(u) for u in (get_all_locale_list("dur_s_units") or ["s", "sec"]))
    for pat, factor in (
        (rf"(\d+(?:[.,]\d+)?)\s*(?:{h_pat})", 3600.0),
        (rf"(\d+(?:[.,]\d+)?)\s*(?:{m_pat})", 60.0),
        (rf"(\d+(?:[.,]\d+)?)\s*(?:{s_pat})", 1.0),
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


def _open_csv_rows(raw_text: str) -> tuple[list[str], list[dict[str, Any]]]:
    sample = raw_text[:2048]
    delimiter = ";" if sample.count(";") > sample.count(",") else ","
    reader = csv.DictReader(io.StringIO(raw_text), delimiter=delimiter)
    fields = [str(f or "").strip() for f in (reader.fieldnames or [])]
    rows = list(reader)
    return fields, rows


def _pick_col(row: dict[str, Any], *aliases: str) -> Any:
    low_map = {str(k or "").strip().lower(): v for k, v in row.items()}
    for alias in aliases:
        a = alias.lower()
        if a in low_map and str(low_map[a] or "").strip():
            return low_map[a]
        for k, v in low_map.items():
            if a in k and str(v or "").strip():
                return v
    return None


def parse_tiktok_csv_text(
    raw_text: str,
    existing_videos: list[dict[str, Any]],
    filename_hint: str = "",
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Parses any TikTok Studio CSV export (Content, Overview, FollowerGender, FollowerTopTerritories, FollowerActivity, FollowerHistory, Viewers)."""
    fields, rows = _open_csv_rows(raw_text)
    if not fields or not rows:
        return [], {}

    low_fields = {f.lower() for f in fields}
    low_name = filename_hint.lower()
    audience_patch: dict[str, Any] = {}

    # 1. FollowerGender.csv -> {"Gender", "Distribution"}
    if "gender" in low_fields and "distribution" in low_fields:
        gender_map: dict[str, float] = {}
        for row in rows:
            g = str(_pick_col(row, "gender") or "").strip()
            raw_dist = _pick_col(row, "distribution")
            val = _parse_number(raw_dist)
            if g:
                pct = round(val, 1) if "%" in str(raw_dist or "") else (round(val * 100, 1) if 0 < val <= 1.0 else round(val, 1))
                gender_map[g] = pct
        if gender_map:
            audience_patch["gender_pct"] = gender_map
        return [], audience_patch

    # 2. FollowerTopTerritories.csv -> {"Top territories", "Distribution"}
    if any("territor" in f or "countr" in f for f in low_fields) and "distribution" in low_fields:
        terr: list[dict[str, Any]] = []
        for row in rows:
            code = str(_pick_col(row, "top territories", "territories", "country") or "").strip()
            raw_dist = _pick_col(row, "distribution")
            val = _parse_number(raw_dist)
            if code and val > 0:
                pct = round(val, 1) if "%" in str(raw_dist or "") else (round(val * 100, 1) if 0 < val <= 1.0 else round(val, 1))
                terr.append({"code": code, "pct": pct})
        terr.sort(key=lambda x: x["pct"], reverse=True)
        if terr:
            audience_patch["top_territories"] = terr[:6]
        return [], audience_patch

    # 3. FollowerActivity.csv -> {"Date", "Hour", "Active followers"}
    if "hour" in low_fields and any("active" in f for f in low_fields):
        hour_sums: dict[int, list[float]] = {}
        for row in rows:
            h_raw = _pick_col(row, "hour")
            act = _parse_number(_pick_col(row, "active followers", "active"))
            try:
                h = int(float(str(h_raw).strip()))
            except Exception:
                continue
            if 0 <= h <= 23 and act > 0:
                hour_sums.setdefault(h, []).append(act)
        if hour_sums:
            avgs = [(h, round(sum(vals) / len(vals), 1)) for h, vals in hour_sums.items()]
            avgs.sort(key=lambda x: x[1], reverse=True)
            audience_patch["peak_hours"] = [{"hour": h, "avg_active": v} for h, v in avgs[:5]]
        return [], audience_patch

    # 4. FollowerHistory.csv -> {"Date", "Followers", "Difference in followers..."}
    if "followers" in low_fields and any("difference" in f for f in low_fields):
        latest_followers = 0
        net_gain = 0
        active_days = 0
        for row in rows:
            f_cnt = int(_parse_number(_pick_col(row, "followers")))
            diff = int(_parse_number(_pick_col(row, "difference")))
            if f_cnt > 0:
                latest_followers = f_cnt
            if diff != 0:
                net_gain += diff
                active_days += 1
        audience_patch["follower_history"] = {
            "latest_followers": latest_followers,
            "net_gain_period": net_gain,
            "growth_days": active_days,
        }
        return [], audience_patch

    # 5. Viewers.csv -> {"Date", "Total Viewers", "New Viewers", "Returning Viewers"}
    if any("new viewers" in f for f in low_fields) or any("returning viewers" in f for f in low_fields):
        tot_v = 0
        new_v = 0
        ret_v = 0
        active_days = 0
        for row in rows:
            tv = int(_parse_number(_pick_col(row, "total viewers")))
            nv = int(_parse_number(_pick_col(row, "new viewers")))
            rv = int(_parse_number(_pick_col(row, "returning viewers")))
            if tv > 0 or nv > 0 or rv > 0:
                active_days += 1
            tot_v += tv
            new_v += nv
            ret_v += rv
        denom = new_v + ret_v
        audience_patch["viewers_summary"] = {
            "total_viewers": tot_v or denom,
            "new_viewers": new_v,
            "returning_viewers": ret_v,
            "returning_pct": round((ret_v / denom) * 100, 1) if denom > 0 else 0.0,
            "active_days": active_days,
        }
        return [], audience_patch

    # 6. Overview.csv -> {"Date", "Video Views", "Profile Views", "Likes", "Comments", "Shares"}
    if "profile views" in low_fields and not any("video title" in f or "video link" in f for f in low_fields):
        sum_views = 0
        sum_profile = 0
        sum_likes = 0
        sum_comments = 0
        sum_shares = 0
        peak_day = ""
        peak_views = 0
        active_days = 0
        for row in rows:
            dt = str(_pick_col(row, "date") or "").strip()
            vw = int(_parse_number(_pick_col(row, "video views", "views")))
            pv = int(_parse_number(_pick_col(row, "profile views")))
            lk = int(_parse_number(_pick_col(row, "likes")))
            cm = int(_parse_number(_pick_col(row, "comments")))
            sh = int(_parse_number(_pick_col(row, "shares")))
            if vw > 0 or pv > 0:
                active_days += 1
            if vw > peak_views:
                peak_views = vw
                peak_day = dt
            sum_views += vw
            sum_profile += pv
            sum_likes += lk
            sum_comments += cm
            sum_shares += sh
        audience_patch["overview_summary"] = {
            "video_views": sum_views,
            "profile_views": sum_profile,
            "likes": sum_likes,
            "comments": sum_comments,
            "shares": sum_shares,
            "active_days": active_days,
            "peak_day": peak_day,
            "peak_day_views": peak_views,
        }
        return [], audience_patch

    # 7. Content.csv / Per-video export
    results: list[dict[str, Any]] = []
    for row in rows:
        title = str(_pick_col(row, *get_all_locale_list("csv_cols", "title")) or "").strip()
        url = str(_pick_col(row, *get_all_locale_list("csv_cols", "url")) or "").strip()
        vid_raw = str(_pick_col(row, "video id", "video_id", "post id") or "").strip()
        if not vid_raw and url:
            m = re.search(r"/video/(\d+)", url)
            if m:
                vid_raw = m.group(1)

        views = int(_parse_number(_pick_col(row, *get_all_locale_list("csv_cols", "views"))))
        likes = int(_parse_number(_pick_col(row, *get_all_locale_list("csv_cols", "likes"))))
        comments = int(_parse_number(_pick_col(row, *get_all_locale_list("csv_cols", "comments"))))
        shares = int(_parse_number(_pick_col(row, *get_all_locale_list("csv_cols", "shares"))))
        saves = int(_parse_number(_pick_col(row, *get_all_locale_list("csv_cols", "saves"))))
        reach = int(_parse_number(_pick_col(row, *get_all_locale_list("csv_cols", "reach"))))
        avg_watch = _parse_duration_sec(_pick_col(row, *get_all_locale_list("csv_cols", "avg_watch")))
        total_watch = _parse_duration_sec(_pick_col(row, *get_all_locale_list("csv_cols", "total_watch")))
        full_watch = _parse_number(_pick_col(row, *get_all_locale_list("csv_cols", "full_watch")))
        duration_sec = int(_parse_duration_sec(_pick_col(row, *get_all_locale_list("csv_cols", "duration"))))
        pub_raw = str(_pick_col(row, *get_all_locale_list("csv_cols", "date")) or "").strip() or None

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
    if not results and "content" in low_name:
        return [], {}
    return results, audience_patch


def parse_tiktok_csv(file_path: Path, existing_videos: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Backwards-compatible wrapper returning parsed video records from a CSV file."""
    raw_text = file_path.read_text(encoding="utf-8-sig", errors="replace")
    videos, _ = parse_tiktok_csv_text(raw_text, existing_videos, filename_hint=file_path.name)
    return videos


def parse_tiktok_zip(
    zip_path: Path,
    existing_videos: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, Any], int]:
    """Unpacks a TikTok Studio .zip export and parses all nested CSV/TSV reports."""
    videos: list[dict[str, Any]] = []
    audience: dict[str, Any] = {}
    csv_count = 0
    with zipfile.ZipFile(zip_path, "r") as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            inner_name = Path(info.filename).name
            if not inner_name or inner_name.startswith(".") or "__MACOSX" in info.filename:
                continue
            if Path(inner_name).suffix.lower() not in CSV_EXTS:
                continue
            raw_text = zf.read(info.filename).decode("utf-8-sig", errors="replace")
            vids, aud = parse_tiktok_csv_text(raw_text, existing_videos, filename_hint=inner_name)
            csv_count += 1
            videos.extend(vids)
            for k, v in aud.items():
                if v:
                    audience[k] = v
    return videos, audience, csv_count


def _merge_video_record(base: dict[str, Any], inc: dict[str, Any]) -> dict[str, Any]:
    out = dict(base)
    if inc.get("title") and len(str(inc["title"])) > len(str(out.get("title", ""))):
        out["title"] = inc["title"]
    if inc.get("published_at") and not out.get("published_at"):
        out["published_at"] = inc["published_at"]
    if inc.get("url") and not out.get("url"):
        out["url"] = inc["url"]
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


def format_audience_brief(audience: dict[str, Any]) -> str:
    """Formats compact one-line summary of TikTok Studio audience profile."""
    if not audience:
        return ""
    bits: list[str] = []
    g = audience.get("gender_pct") or {}
    if g:
        f_pct = g.get("Female") or g.get("female") or 0
        m_pct = g.get("Male") or g.get("male") or 0
        if f_pct or m_pct:
            bits.append(t("aud_brief_gender", f=f_pct, m=m_pct))
    terr = audience.get("top_territories") or []
    if terr:
        real_terr = [t for t in terr if str(t.get("code", "")).lower() != "others"] or terr
        top2 = ", ".join(f"{t['code']} {t['pct']:.0f}%" for t in real_terr[:3])
        bits.append(f"🌍 {top2}")
    peaks = audience.get("peak_hours") or []
    if peaks:
        top_h = ", ".join(f"{int(p['hour']):02d}:00" for p in peaks[:3])
        bits.append(t("aud_brief_peak", hours=top_h))
    return " | ".join(bits)


def ingest_drive_analytics_inbox(
    access_token: str,
    brand_slug: str,
    max_files: int = 40,
) -> dict[str, Any]:
    """Layer 2: Batch-parses TikTok Studio .zip & .csv exports from 06-ANALYTICS/inbox/ -> D1 -> moves to processed/."""
    tree = ensure_project_tree(access_token, brand_slug)
    inbox_id = tree["analytics_inbox"]
    processed_id = tree["analytics_processed"]
    files = [f for f in list_files_in_folder(access_token, inbox_id)
             if Path(str(f.get("name", ""))).suffix.lower() in (*ZIP_EXTS, *CSV_EXTS)]
    if not files:
        return {
            "processed_files": 0,
            "remaining_files": 0,
            "upserted_videos": 0,
            "csv_tables": 0,
            "audience_profile": {},
            "errors": 0,
        }

    files.sort(key=lambda f: (str(f.get("name", "")).lower(), str(f.get("createdTime", ""))))
    batch = files[:max_files]

    existing_resp = _worker_request(
        "GET",
        f"/api/analytics/videos?brand={urllib.parse.quote(brand_slug)}&platform=tiktok&limit=200",
    ) or {}
    if (existing_resp.get("ok") is not True or existing_resp.get("brand_slug") != brand_slug
            or not isinstance(existing_resp.get("videos"), list)):
        raise RuntimeError("TikTok reference data unavailable")
    existing_videos: list[dict[str, Any]] = existing_resp["videos"]

    merged_by_id: dict[str, dict[str, Any]] = {}
    audience_profile: dict[str, Any] = {}
    processed_count = 0
    csv_tables = 0
    error_count = 0
    parsed_files: list[tuple[str, str]] = []

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        for f in batch:
            fid = str(f.get("id", ""))
            fname = str(f.get("name", "file"))
            ext = Path(fname).suffix.lower()
            if ext not in ZIP_EXTS and ext not in CSV_EXTS:
                continue
            local_path = tmp / f"{fid[:8]}_{fname}"
            try:
                download_file(access_token, fid, local_path)
                if ext in ZIP_EXTS:
                    rows, profile, count = parse_tiktok_zip(local_path, existing_videos)
                    csv_tables += count
                else:
                    raw_text = _fix_mojibake(local_path.read_text(encoding="utf-8-sig", errors="replace"))
                    rows, profile = parse_tiktok_csv_text(raw_text, existing_videos, filename_hint=fname)
                    csv_tables += 1
                profile = {k: v for k, v in profile.items() if v}
                if not rows and not profile:
                    raise ValueError("No recognized analytics records")
                for v in rows:
                    vid = v["video_id"]
                    merged_by_id[vid] = _merge_video_record(merged_by_id[vid], v) if vid in merged_by_id else v
                audience_profile.update(profile)
                parsed_files.append((fid, fname))
            except Exception as exc:
                error_count += 1
                print(f"[tiktok:inbox] Failed on {fname}: {exc}", flush=True)

    videos_to_push = list(merged_by_id.values())
    upserted = 0
    sync_ok = True
    if videos_to_push:
        for i in range(0, len(videos_to_push), 25):
            chunk = videos_to_push[i : i + 25]
            payload: dict[str, Any] = {"brand_slug": brand_slug, "videos": chunk}
            if i == 0 and audience_profile:
                payload["audience_profile"] = audience_profile
            res = _worker_request("POST", "/api/analytics/sync", payload)
            if not isinstance(res, dict) or not res.get("ok") or res.get("upserted_videos") != len(chunk):
                sync_ok = False
                error_count += 1
                print(f"[tiktok:inbox] Worker sync failed on chunk {i // 25 + 1}; keeping files in inbox/", flush=True)
                break
            upserted += res["upserted_videos"]
    elif audience_profile:
        res = _worker_request(
            "POST",
            "/api/analytics/sync",
            {"brand_slug": brand_slug, "videos": [], "audience_profile": audience_profile},
        )
        if not isinstance(res, dict) or not res.get("ok"):
            sync_ok = False
            error_count += 1
            print("[tiktok:inbox] Worker audience sync failed; keeping files in inbox/", flush=True)

    if sync_ok and parsed_files:
        for fid, fname in parsed_files:
            try:
                move_file_to_folder(access_token, fid, inbox_id, processed_id)
                processed_count += 1
            except Exception as move_exc:
                error_count += 1
                print(f"[tiktok:inbox] Move to processed/ skipped for {fname}: {move_exc}", flush=True)

    remaining = len(files) - processed_count
    print(
        f"[tiktok:inbox] Processed {processed_count} files ({csv_tables} CSVs, {error_count} errors, {remaining} remaining) "
        f"-> {upserted} videos upserted, audience_keys={list(audience_profile.keys())}",
        flush=True,
    )
    return {
        "processed_files": processed_count,
        "remaining_files": remaining,
        "upserted_videos": upserted,
        "csv_tables": csv_tables,
        "audience_profile": audience_profile,
        "errors": error_count,
    }
