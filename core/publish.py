"""Stage 2.4 Publisher: executes on Approve or Selective Retry (--only all|telegram|youtube|tiktok) for T1/T2/T3/T5."""

from __future__ import annotations

import argparse
import html
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from core.http_retry import urlopen_with_retry
from core.i18n import t
from core.captions import caption as native_copy, youtube_keywords

from core.gdrive import (
    download_file,
    get_google_access_token,
    make_file_public_video,
    make_readable_basename,
    revoke_file_permission,
)
from core.telegram_handoff import (
    publish_photo_to_channel,
    publish_video_to_channel,
    send_alert,
    send_media_group,
    send_tiktok_publish_kit,
)
from core.tiktok_publish import upload_video_to_tiktok_inbox
from core.youtube_pub import upload_youtube_short


def _worker_request(method: str, path: str, payload: dict | None = None) -> dict:
    worker_url = os.environ.get("WORKER_URL", "").strip().rstrip("/")
    worker_secret = os.environ.get("WORKER_API_SECRET", "").strip()
    if not (worker_url and worker_secret):
        raise RuntimeError("Missing WORKER_URL or WORKER_API_SECRET")

    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {
        "X-Worker-Secret": worker_secret,
        "User-Agent": "MediaLoopOS/2.4",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{worker_url}{path}", data=data, method=method, headers=headers)
    try:
        # Publishing POSTs cannot be replayed safely after a lost response.
        publish_post = method == "POST" and path in {
            "/api/calendar/slots/claim-run", "/api/tiktok/photos", "/api/instagram/publish", "/api/instagram/finish", "/api/threads/publish",
        }
        with urlopen_with_retry(req, timeout=150 if path in ("/api/threads/publish", "/api/instagram/publish") else 30, max_attempts=1 if publish_post else 4) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Worker API HTTP {exc.code}: {body[:400]}") from exc


def _norm_title_key(raw: str) -> str:
    cleaned = re.sub(r"\s*#\S+", "", str(raw or "").lower())
    cleaned = re.sub(r"[^\w]+", "", cleaned, flags=re.UNICODE)
    return cleaned[:24]


def _already_live_on_platform(brand_slug: str, platform: str, candidate_titles: list[str]) -> str | None:
    """Checks analytics_videos via Worker API to prevent re-uploading a video already live on the channel."""
    keys = [k for k in (_norm_title_key(x) for x in candidate_titles) if len(k) >= 12]
    if not keys:
        return None
    try:
        qs = urllib.parse.urlencode({"brand": brand_slug, "platform": platform, "limit": 120})
        resp = _worker_request("GET", f"/api/analytics/videos?{qs}")
        videos = resp.get("videos") or []
    except Exception as exc:
        print(f"[publish] Live duplicate check skipped ({platform}): {exc}", flush=True)
        return None
    for v in videos:
        v_title = str(v.get("title") or "").strip()
        vk = _norm_title_key(v_title)
        if len(vk) < 12:
            continue
        for k in keys:
            if k == vk or k[:16] in vk or vk[:16] in k:
                return v_title or str(v.get("video_id") or "live_video")
    return None


def _get_video_duration_sec(video_path: Path | None, video_meta: dict) -> float:
    for key in ("duration_sec", "duration", "video_duration"):
        val = video_meta.get(key)
        if val is not None:
            try:
                f = float(val)
                if f > 0:
                    return f
            except (TypeError, ValueError):
                pass
    if video_path and video_path.is_file() and shutil.which("ffprobe"):
        try:
            res = subprocess.run(
                [
                    "ffprobe", "-v", "error",
                    "-show_entries", "format=duration",
                    "-of", "default=noprint_wrappers=1:nokey=1",
                    str(video_path),
                ],
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            val = float((res.stdout or "").strip())
            if val > 0:
                return val
        except Exception:
            pass
    return 0.0


def _publish_instagram_via_worker(
    brand_slug: str,
    fmt: str,
    caption: str = "",
    media_url: str = "",
    media_urls: list[str] | None = None,
    is_video: bool = False,
    max_wait_sec: int = 90,
    is_ai_generated: bool = False,
    cover_url: str = "",
    thumb_offset: int | None = None,
) -> dict:
    """Calls Cloudflare Worker /api/instagram/publish + polls /api/instagram/finish until Meta finishes transcoding."""
    payload: dict = {
        "brand_slug": brand_slug,
        "format": fmt,
        "caption": caption,
        "is_video": is_video,
        "async_container": True,
    }
    if media_url:
        payload["media_url"] = media_url
    if media_urls:
        payload["media_urls"] = media_urls
    if is_ai_generated:
        payload["is_ai_generated"] = True
    if cover_url:
        payload["cover_url"] = cover_url
    if thumb_offset is not None and thumb_offset >= 0:
        payload["thumb_offset"] = int(thumb_offset)
    res = _worker_request("POST", "/api/instagram/publish", payload)
    if not res.get("ok"):
        return res
    if not res.get("pending"):
        return res
    cid = str(res.get("container_id") or "").strip()
    if not cid:
        return {"ok": False, "error": "IG pending without container_id"}
    deadline = time.monotonic() + max_wait_sec
    while time.monotonic() < deadline:
        time.sleep(5)
        fin = _worker_request(
            "POST",
            "/api/instagram/finish",
            {"brand_slug": brand_slug, "container_id": cid},
        )
        if not fin.get("ok"):
            return fin
        if not fin.get("pending"):
            return fin
    return {"ok": False, "error": f"IG container timeout after {max_wait_sec}s (id={cid})"}


def _build_ig_caption(script: dict) -> str:
    hook = str(script.get("hook") or script.get("title") or "").strip()
    body = str(script.get("tiktok_seo_caption") or script.get("youtube_description") or script.get("caption") or "").strip()
    base = script.get("instagram_caption") or "\n\n".join(dict.fromkeys(p for p in (hook, native_copy("plain", body)) if p))
    return native_copy("instagram", base, script)[:2150]


def _slot_copy(script, platform, claim):
    updated = dict(script)
    body = str(claim.get("body") or "").strip()
    if body:
        field = {"instagram":"instagram_caption", "tiktok":"tiktok_seo_caption",
                 "telegram":"telegram_caption", "youtube":"youtube_title"}.get(platform)
        if field:
            updated[field] = body
    if platform == "youtube" and claim.get("extra"):
        updated["youtube_description"] = claim["extra"]
    return updated


def _ensure_telegram_size_limit(video_path: Path, max_mb: float = 48.0) -> Path:
    """Ensures video is under Telegram Bot API's 50 MB limit by transcoding a compact copy if needed."""
    size_mb = video_path.stat().st_size / (1024 * 1024)
    if size_mb <= max_mb:
        return video_path
    if not shutil.which("ffmpeg"):
        print(f"[publish] Warning: {video_path.name} is {size_mb:.1f} MB (>48 MB) and ffmpeg not found.", flush=True)
        return video_path
    compact_path = video_path.with_name(f"{video_path.stem}_tg48mb.mp4")
    print(f"[publish] Compressing {video_path.name} ({size_mb:.1f} MB -> <48 MB) for Telegram...", flush=True)
    cmd = [
        "ffmpeg", "-y", "-i", str(video_path),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
        "-maxrate", "4M", "-bufsize", "8M",
        "-c:a", "aac", "-b:a", "128k",
        "-movflags", "+faststart",
        str(compact_path),
    ]
    subprocess.run(cmd, check=True, capture_output=True)
    new_mb = compact_path.stat().st_size / (1024 * 1024)
    print(f"[publish] Telegram compact video ready: {new_mb:.1f} MB", flush=True)
    return compact_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Publish approved MediaLoop OS job.")
    parser.add_argument("--job-id", required=True, help="Approved job ID from D1")
    parser.add_argument("--only", default="all",
                        choices=("all", "telegram", "youtube", "tiktok", "instagram", "preflight"))
    parser.add_argument("--slot-id", default="", help="Optional calendar slot_id to finalize")
    args = parser.parse_args()

    if args.only == "preflight":
        from core.media_probe import run_probe
        return run_probe(args.job_id, _worker_request) if not args.slot_id else 2
    job_id = args.job_id.strip()
    only = args.only.strip() or "all"
    slot_id = str(args.slot_id or "").strip()
    if slot_id and only == "all":
        parser.error("--slot-id requires one specific --only platform")
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    tg_channel = os.environ.get("TG_CHANNEL_ID", "").strip()
    yt_privacy = os.environ.get("YOUTUBE_PRIVACY_STATUS", "").strip().lower()
    if yt_privacy not in ("public", "unlisted", "manual", "off"):
        try:
            st = _worker_request("GET", "/api/settings/youtube_privacy")
            yt_privacy = str(st.get("youtube_privacy") or "manual").strip().lower()
        except Exception:
            # Fail-closed: never auto-upload to YouTube if settings fetch fails
            yt_privacy = "manual"
    if yt_privacy not in ("public", "unlisted", "manual", "off"):
        yt_privacy = "manual"

    tg_mode = "manual"
    try:
        st_tg = _worker_request("GET", "/api/settings/telegram_mode")
        tg_mode = str(st_tg.get("telegram_mode") or "manual").strip().lower()
    except Exception:
        tg_mode = "manual"
    if tg_mode not in ("auto", "manual"):
        tg_mode = "manual"

    tt_mode = "inbox"
    if only == "all":
        try:
            st_tt = _worker_request("GET", "/api/settings/tiktok_mode")
            tt_mode = str(st_tt.get("tiktok_mode") or "manual").strip().lower()
        except Exception:
            # Fail-closed: never upload to TikTok Inbox if settings fetch fails
            tt_mode = "manual"
    if tt_mode not in ("inbox", "inbox_draft", "manual", "off"):
        tt_mode = "manual"

    th_mode = "manual"
    try:
        st_th = _worker_request("GET", "/api/settings/threads_mode")
        th_mode = str(st_th.get("threads_mode") or "manual").strip().lower()
    except Exception:
        th_mode = "manual"
    if th_mode not in ("auto", "manual"):
        th_mode = "manual"

    ig_mode = "manual"
    try:
        st_ig = _worker_request("GET", "/api/settings/instagram_mode")
        ig_mode = str(st_ig.get("instagram_mode") or "manual").strip().lower()
    except Exception:
        ig_mode = "manual"
    if ig_mode not in ("auto", "manual"):
        ig_mode = "manual"

    job = _worker_request("GET", f"/api/jobs/{job_id}")
    script = json.loads(job.get("script_json") or "{}")
    video_meta = json.loads(job.get("video_meta_json") or "{}")
    tier = str(video_meta.get("tier") or "t3").lower()

    if slot_id:
        claim = _worker_request("POST", "/api/calendar/slots/claim-run", {
            "slot_id": slot_id, "job_id": job_id, "platform": only,
            "brand": job.get("brand_slug") or os.environ.get("DEFAULT_BRAND") or "default",
            "expected_meta": job.get("video_meta_json"), "expected_script": job.get("script_json"),
        })
        if claim.get("ok") is not True:
            print("[publish] Slot already claimed or no longer eligible. No upload.", flush=True)
            return 0

        script = _slot_copy(script, only, claim)

    out_dir = Path("build_publish").resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    g_token = get_google_access_token("GOOGLE_REFRESH_TOKEN")
    yt_token = get_google_access_token("YT_REFRESH_TOKEN") or get_google_access_token("YOUTUBE_REFRESH_TOKEN") or g_token

    published_targets: list[str] = []
    manual_notes: list[str] = []
    errors: list[tuple[str, str]] = []
    external_ids: dict[str, str] = {}
    slot_outcomes: dict[str, dict] = {}
    attempted: set[str] = set()
    caption_notice = ""

    is_static_t1 = tier in ("t1", "t1_1") and bool(video_meta.get("is_static_card") or video_meta.get("file_id_4x5") or video_meta.get("file_id_9x16"))
    brand_slug_pub = str(job.get("brand_slug") or os.environ.get("DEFAULT_BRAND") or "default").strip()
    dedup_titles = [
        str(script.get("title") or "").strip(),
        str(script.get("youtube_title") or "").strip(),
        str(job.get("topic") or "").strip(),
    ]

    photo_mode = ""
    if only == "tiktok" and slot_id and (is_static_t1 or tier in ("t2","t2_1")):
        from core.tiktok_photos import deliver
        try:
            status, pid = deliver(_worker_request, download_file, g_token, brand_slug_pub,
                                  job_id, slot_id, [video_meta["file_id_9x16"]] if is_static_t1 else video_meta.get("carousel_file_ids_9x16"), script)
        except Exception:
            print("[publish] Photo request not claimed. Check calendar before retrying.", flush=True)
            return 1
        if status != "FAILED":
            photo_mode = {"SEND_TO_USER_INBOX":"inbox", "PROCESSING_DOWNLOAD":"processing",
                          "PROCESSING_UPLOAD":"processing"}.get(status, "unconfirmed")
            if pid:
                external_ids["tiktok_publish_id"] = pid
            slot_outcomes["tiktok"] = {"status":"manual_required", "mode":photo_mode, "external_id":pid}
            if photo_mode == "inbox":
                manual_notes.append(t("pub_tt_single_inbox" if is_static_t1 else "pub_tt_photos_inbox"))
            elif photo_mode == "processing":
                manual_notes.append(t("pub_tt_processing", st=status))
            else:
                manual_notes.append(t("pub_check_platform"))

    # --- STATIC CARD PATH (T1 / T1.1): Telegram 4:5 Photo + Threads 4:5 IMAGE + Dual Drive Kit ---
    if is_static_t1:
        fid_4x5 = str(video_meta.get("file_id_4x5") or video_meta.get("drive_file_id") or "").strip()
        url_9x16 = str(video_meta.get("drive_url_9x16") or video_meta.get("drive_url") or "").strip()
        url_4x5 = str(video_meta.get("drive_url_4x5") or "").strip()
        pub_url_4x5 = str(video_meta.get("public_url_4x5") or "").strip()
        tg_caption = native_copy("telegram", script.get("telegram_caption") or script.get("caption"))

        if only in ("all", "telegram"):
            if only == "all" and tg_mode != "auto":
                manual_notes.append(t("pub_tg_manual"))
            elif tg_channel and g_token and fid_4x5:
                try:
                    photo_4x5 = download_file(g_token, fid_4x5, out_dir / f"{job_id}_4x5.png")
                    attempted.add("tg")
                    pub_resp = publish_photo_to_channel(tg_token, tg_channel, photo_4x5, tg_caption)
                    if pub_resp.get("ok"):
                        tg_mid = str((pub_resp.get("result") or {}).get("message_id") or "")
                        if not tg_mid:
                            raise RuntimeError("Platform did not return a receipt ID")
                        external_ids["telegram_message_id"] = tg_mid
                        slot_outcomes["telegram"] = {"status": "published", "external_id": tg_mid}
                        published_targets.append(t("pub_tg_photo_ok", ch=tg_channel))
                    else:
                        errors.append(("tg", f"Telegram: {pub_resp.get('description', 'error')}"))
                except Exception as exc:
                    errors.append(("tg", f"Telegram: {exc}"))
            else:
                errors.append(("tg", t("pub_tg_no_media")))

        if only == "all":
            if th_mode == "auto" and pub_url_4x5:
                try:
                    attempted.add("th")
                    th_res = _worker_request("POST", "/api/threads/publish", {
                        "brand_slug": brand_slug_pub,
                        "text": tg_caption or str(script.get("title") or ""),
                        "image_url": pub_url_4x5,
                    })
                    if th_res.get("ok"):
                        th_pid = str(th_res.get("post_id") or "")
                        if not th_pid:
                            raise RuntimeError("Platform did not return a receipt ID")
                        external_ids["threads_post_id"] = th_pid
                        slot_outcomes["threads"] = {"status": "published", "external_id": th_pid}
                        published_targets.append(t("pub_th_photo_ok"))
                    else:
                        errors.append(("th", f"Threads: {th_res.get('error', 'error')}"))
                except Exception as exc:
                    errors.append(("th", f"Threads: {exc}"))
            manual_notes.append(t("pub_yt_skip_t1"))

        if only == "instagram":
            manual_notes.append(t("pub_ig_t1_manual"))
            slot_outcomes["instagram"] = {"status": "manual_required"}
        if only in ("all", "tiktok") and not photo_mode:
            try:
                send_tiktok_publish_kit(
                    bot_token=tg_token,
                    chat_id=tg_chat,
                    script=script,
                    job_id=job_id,
                    drive_url_9x16=url_9x16,
                    drive_url_4x5=url_4x5,
                    is_static_card=True,
                )
                manual_notes.append(t("pub_kit_sent_t1"))
            except Exception as exc:
                errors.append(("tt", f"Publish Kit: {exc}"))

    # --- CAROUSEL PATH (T2 / T2.1): Telegram 4:5 Album + Threads 4:5 CAROUSEL + Dual Drive Kit ---
    elif tier in ("t2", "t2_1"):
        carousel_file_ids = list(video_meta.get("carousel_file_ids") or [])
        carousel_drive_url = str(video_meta.get("carousel_drive_url") or video_meta.get("drive_url") or "")
        url_9x16 = str(video_meta.get("drive_url_9x16") or "")
        url_4x5 = str(video_meta.get("drive_url_4x5") or carousel_drive_url)
        cover_4x5_url = str(video_meta.get("cover_4x5_url") or "")
        pub_urls_4x5 = [str(u) for u in (video_meta.get("public_urls_4x5") or []) if str(u).startswith("http")]
        tg_caption = native_copy("telegram", script.get("telegram_caption") or script.get("caption"))

        if only in ("all", "telegram"):
            if only == "all" and tg_mode != "auto":
                manual_notes.append(t("pub_tg_manual"))
            elif tg_channel and g_token and carousel_file_ids:
                try:
                    slide_paths: list[Path] = []
                    for idx, fid in enumerate(carousel_file_ids, start=1):
                        slide_paths.append(download_file(g_token, str(fid), out_dir / f"slide_{idx:02d}.png"))
                    attempted.add("tg")
                    pub_resp = send_media_group(tg_token, tg_channel, slide_paths, caption=tg_caption)
                    if pub_resp.get("ok"):
                        tg_res = pub_resp.get("result")
                        tg_mid = str(tg_res[0].get("message_id") or "") if isinstance(tg_res, list) and tg_res else ""
                        if not tg_mid:
                            raise RuntimeError("Platform did not return a receipt ID")
                        external_ids["telegram_message_id"] = tg_mid
                        slot_outcomes["telegram"] = {"status": "published", "external_id": tg_mid}
                        published_targets.append(t("pub_tg_album_ok", ch=tg_channel, n=len(slide_paths)))
                    else:
                        errors.append(("tg", f"Telegram: {pub_resp.get('description', 'error')}"))
                except Exception as exc:
                    errors.append(("tg", f"Telegram: {exc}"))
            else:
                errors.append(("tg", t("pub_tg_no_media")))

        if only == "all":
            if th_mode == "auto" and len(pub_urls_4x5) >= 2:
                try:
                    attempted.add("th")
                    th_res = _worker_request("POST", "/api/threads/publish", {
                        "brand_slug": brand_slug_pub,
                        "text": tg_caption or str(script.get("title") or ""),
                        "image_urls": pub_urls_4x5[:10],
                    })
                    if th_res.get("ok"):
                        th_pid = str(th_res.get("post_id") or "")
                        if not th_pid:
                            raise RuntimeError("Platform did not return a receipt ID")
                        external_ids["threads_post_id"] = th_pid
                        slot_outcomes["threads"] = {"status": "published", "external_id": th_pid}
                        published_targets.append(t("pub_th_car_ok", n=len(pub_urls_4x5)))
                    else:
                        errors.append(("th", f"Threads: {th_res.get('error', 'error')}"))
                except Exception as exc:
                    errors.append(("th", f"Threads: {exc}"))
            manual_notes.append(t("pub_yt_skip_t2"))

        if only == "instagram" or (only == "all" and ig_mode == "auto"):
            slot_caption, mirror = "", False
            if only == "instagram" and slot_id:
                from core.tiktok_photos import deliver
                try:
                    state, staged = deliver(_worker_request, download_file, g_token, brand_slug_pub,
                                            job_id, slot_id, carousel_file_ids, script, instagram=True)
                except Exception:
                    # A replay or cancelled slot cannot finalize the original attempt.
                    print("[publish] Instagram claim unavailable", flush=True)
                    return 1
                pub_urls_4x5 = []
                if state == "STAGED":
                    pub_urls_4x5, slot_caption, mirror = staged
            if 2 <= len(pub_urls_4x5) <= 10:
                try:
                    ig_cap = native_copy("instagram", slot_caption, script) or _build_ig_caption(script)
                    attempted.add("ig")
                    ig_res = _publish_instagram_via_worker(
                        brand_slug_pub,
                        "carousel",
                        caption=ig_cap,
                        media_urls=pub_urls_4x5[:10],
                    )
                    if ig_res.get("ok"):
                        ig_mid = str(ig_res.get("media_id") or ig_res.get("id") or "")
                        if not ig_mid:
                            raise RuntimeError("Platform did not return a receipt ID")
                        external_ids["instagram_media_id"] = ig_mid
                        slot_outcomes["instagram"] = {"status": "published", "external_id": ig_mid}
                        if mirror and th_mode == "auto" and not video_meta.get("threads_post_id"):
                            try:
                                shared = _worker_request("POST", "/api/threads/publish", {
                                    "brand_slug": brand_slug_pub, "image_urls": pub_urls_4x5,
                                    "text": native_copy("threads", ig_cap)[:500]})
                                if not shared.get("ok") or not shared.get("post_id"):
                                    raise RuntimeError("Missing Threads ID")
                                external_ids["threads_post_id"] = str(shared["post_id"])
                                slot_outcomes["instagram"]["threads_post_id"] = str(shared["post_id"])
                                published_targets.append(t("pub_th_car_ok", n=len(pub_urls_4x5)))
                            except Exception:
                                slot_outcomes["instagram"]["threads_share"] = "unconfirmed"
                                manual_notes.append("Threads · " + t("pub_check_platform"))
                        st_ok = False
                        try:
                            time.sleep(4)
                            st_res = _publish_instagram_via_worker(brand_slug_pub, "stories", media_url=pub_urls_4x5[0])
                            st_ok = bool(st_res.get("ok"))
                        except Exception as st_exc:
                            manual_notes.append(t("pub_ig_stories_warn", err=type(st_exc).__name__))
                        st_tag = t("pub_ig_stories_ok") if st_ok else t("pub_ig_no_stories")
                        published_targets.append(t("pub_ig_car_ok", n=len(pub_urls_4x5), tag=st_tag))
                    else:
                        errors.append(("ig", "Instagram carousel: "+t("pub_check_platform")))
                except Exception as exc:
                    errors.append(("ig", f"Instagram carousel: {type(exc).__name__}"))
            elif only == "instagram":
                errors.append(("ig", t("pub_ig_preflight" if slot_id else "pub_ig_car_no_urls")))
        if only in ("all", "tiktok") and not photo_mode:
            try:
                send_tiktok_publish_kit(
                    bot_token=tg_token,
                    chat_id=tg_chat,
                    script=script,
                    job_id=job_id,
                    drive_url=carousel_drive_url,
                    drive_url_9x16=url_9x16,
                    drive_url_4x5=url_4x5,
                    cover_4x5_url=cover_4x5_url,
                    is_carousel=True,
                )
                manual_notes.append(t("pub_kit_sent_t2"))
            except Exception as exc:
                errors.append(("tt", f"Carousel Kit: {exc}"))
    else:
        # --- VIDEO PATH (T3, T4, T5, legacy T1 MP4) ---
        drive_file_id = video_meta.get("drive_file_id", "")
        drive_url = video_meta.get("drive_url", "")
        tiktok_drive_url = drive_url or video_meta.get("tiktok_drive_url") or ""
        nomusic_drive_url = str(video_meta.get("tiktok_drive_url") or "").strip() or (
            f"https://drive.google.com/file/d/{video_meta['tiktok_file_id']}/view"
            if video_meta.get("tiktok_file_id")
            else ""
        )
        readable_name = video_meta.get("readable_filename") or f"{make_readable_basename(script.get('title', ''), job_id)}.mp4"

        need_media_download = (
            (only in ("all", "telegram") and (only == "telegram" or tg_mode == "auto"))
            or (only in ("all", "youtube") and yt_privacy not in ("manual", "off"))
            or (only in ("all", "tiktok") and (only == "tiktok" or tt_mode in ("inbox", "inbox_draft")))
        )
        master_mp4: Path | None = None
        if need_media_download and g_token and drive_file_id:
            try:
                master_mp4 = download_file(g_token, drive_file_id, out_dir / readable_name)
            except Exception as exc:
                print(f"[publish] media download failed ({type(exc).__name__})", flush=True)

        if only in ("all", "telegram"):
            if only == "all" and tg_mode != "auto":
                manual_notes.append(t("pub_tg_manual"))
            elif tg_channel and master_mp4:
                try:
                    tg_caption = native_copy("telegram", script.get("telegram_caption") or script.get("caption"))
                    tg_video = _ensure_telegram_size_limit(master_mp4)
                    attempted.add("tg")
                    pub_resp = publish_video_to_channel(tg_token, tg_channel, tg_video, tg_caption)
                    if pub_resp.get("ok"):
                        tg_mid = str((pub_resp.get("result") or {}).get("message_id") or "")
                        if not tg_mid:
                            raise RuntimeError("Platform did not return a receipt ID")
                        external_ids["telegram_message_id"] = tg_mid
                        slot_outcomes["telegram"] = {"status": "published", "external_id": tg_mid}
                        published_targets.append(t("pub_tg_vid_ok", ch=tg_channel))
                    else:
                        errors.append(("tg", f"Telegram: {pub_resp.get('description', 'error')}"))
                except Exception as exc:
                    errors.append(("tg", f"Telegram: {exc}"))
            elif not tg_channel:
                errors.append(("tg", t("pub_tg_no_channel")))
            else:
                errors.append(("tg", t("pub_tg_no_video")))

        if only in ("all", "youtube"):
            if yt_privacy in ("manual", "off"):
                manual_notes.append(t("pub_yt_manual"))
            elif yt_token and master_mp4:
                live_yt = _already_live_on_platform(brand_slug_pub, "youtube", dedup_titles)
                if live_yt:
                    slot_outcomes["youtube"] = {"status": "manual_required", "mode": "possible_duplicate"}
                    manual_notes.append(t("pub_yt_dup_blocked", title=live_yt[:60]))
                else:
                    try:
                        yt_title = native_copy("title", script.get("youtube_title")) or native_copy("title", script.get("title")) or "Video"
                        yt_desc = script.get("youtube_description") or native_copy("plain", script.get("tiktok_seo_caption"))
                        yt_desc = native_copy("youtube", yt_desc, script)
                        yt_tags = youtube_keywords(script, yt_desc)
                        is_ai_video = tier in ("t3", "t4", "t5")
                        eff_privacy = "unlisted" if yt_privacy in ("manual", "off") else yt_privacy
                        attempted.add("yt")
                        yt_info = upload_youtube_short(
                            access_token=yt_token,
                            video_path=master_mp4,
                            title=yt_title,
                            description=yt_desc,
                            tags=yt_tags,
                            privacy_status=eff_privacy,
                            contains_synthetic_media=is_ai_video,
                        )
                        yt_vid = str(yt_info.get("video_id") or yt_info.get("id") or "")
                        yt_url = str(yt_info.get("url") or "")
                        if not yt_vid:
                            raise RuntimeError("Platform did not return a receipt ID")
                        external_ids["youtube_video_id"] = yt_vid
                        if yt_url:
                            external_ids["youtube_url"] = yt_url
                        slot_outcomes["youtube"] = {"status": "published", "external_id": yt_vid, "external_url": yt_url}
                        published_targets.append(f"✅ YouTube Shorts ({eff_privacy}): {yt_url}")
                    except Exception as exc:
                        errors.append(("yt", f"YouTube Shorts: {exc}"))
            else:
                errors.append(("yt", t("pub_yt_no_token" if not yt_token else "pub_media_missing")))

        if only in ("all", "tiktok"):
            if only == "all" and tt_mode in ("manual", "off"):
                if video_meta.get("tiktok_kit_sent"):
                    manual_notes.append(t("pub_tt_kit_already"))
                else:
                    try:
                        send_tiktok_publish_kit(
                            bot_token=tg_token,
                            chat_id=tg_chat,
                            script=script,
                            job_id=job_id,
                            drive_url=tiktok_drive_url,
                            is_carousel=False,
                            nomusic_url=nomusic_drive_url,
                        )
                        manual_notes.append(t("pub_tt_kit_sent"))
                    except Exception as exc:
                        errors.append(("tt", f"TikTok Kit: {exc}"))
            else:
                brand_slug = str(job.get("brand_slug") or os.environ.get("DEFAULT_BRAND") or "default").strip()
                live_tt = _already_live_on_platform(brand_slug, "tiktok", dedup_titles)
                if live_tt:
                    slot_outcomes["tiktok"] = {"status": "manual_required", "mode": "possible_duplicate"}
                    manual_notes.append(t("pub_tt_dup_blocked", title=live_tt[:60]))
                else:
                    tt_uploaded = False
                    if master_mp4:
                        try:
                            attempted.add("tt")
                            tt_info = upload_video_to_tiktok_inbox(brand_slug, master_mp4)
                            tt_uploaded = bool(tt_info.get("ok"))
                            tt_st = str(tt_info.get("status") or "UNKNOWN")
                            if tt_uploaded:
                                tt_pid = str(tt_info.get("publish_id") or "")
                                if not tt_pid:
                                    raise RuntimeError("Platform did not return a receipt ID")
                                external_ids["tiktok_publish_id"] = tt_pid
                                mode = {
                                    "SEND_TO_USER_INBOX": "inbox",
                                    "PROCESSING_UPLOAD": "processing",
                                    "PROCESSING_DOWNLOAD": "processing",
                                }.get(tt_st, "unconfirmed")
                                slot_outcomes["tiktok"] = {
                                    "status": "manual_required", "external_id": tt_pid, "mode": mode,
                                }
                                if mode == "inbox":
                                    manual_notes.append(t("pub_tt_inbox_ok", mb=tt_info.get("size_mb", "?"), st=tt_st))
                                else:
                                    manual_notes.append(t("pub_tt_processing", st=tt_st))
                            else:
                                errors.append(
                                    ("tt", t("pub_tt_inbox_fail", st=tt_st, pid=tt_info.get("publish_id", "")))
                                )
                            # Send copy-ready caption + hashtags for 1-tap paste in TikTok
                            copy_text = native_copy("tiktok", script.get("tiktok_seo_caption") or script.get("caption"), script)
                            if tt_uploaded and copy_text and tg_token and tg_chat:
                                caption_notice = t("pub_tt_caption_hdr", text=html.escape(copy_text))
                        except Exception as exc:
                            errors.append(("tt", f"TikTok Drafts: {exc}"))
                    if "tt" not in attempted and not (only == "all" and video_meta.get("tiktok_kit_sent")):
                        try:
                            send_tiktok_publish_kit(
                                bot_token=tg_token,
                                chat_id=tg_chat,
                                script=script,
                                job_id=job_id,
                                drive_url=tiktok_drive_url,
                                is_carousel=False,
                                nomusic_url=nomusic_drive_url,
                            )
                            manual_notes.append(t("pub_tt_fallback_kit"))
                        except Exception as exc:
                            errors.append(("tt", f"TikTok Kit: {exc}"))
        if only == "instagram" or (only == "all" and ig_mode == "auto"):
            if g_token and drive_file_id:
                perm_id = ""
                try:
                    pub_vid_url, perm_id = make_file_public_video(g_token, drive_file_id)
                    ig_cap = _build_ig_caption(script)
                    dur_sec = _get_video_duration_sec(master_mp4, video_meta)
                    ig_is_ai = tier in ("t3", "t4", "t5", "t1_2", "t2_2")
                    ig_cover = str(video_meta.get("cover_url") or video_meta.get("public_url_9x16") or "").strip()
                    if not ig_cover.lower().startswith("https://"):
                        ig_cover = ""
                    ig_thumb_ms = int(min(2000, max(500, dur_sec * 150))) if dur_sec > 0 else 2000
                    attempted.add("ig")
                    ig_res = _publish_instagram_via_worker(
                        brand_slug_pub,
                        "reels",
                        caption=ig_cap,
                        media_url=pub_vid_url,
                        is_video=True,
                        is_ai_generated=ig_is_ai,
                        cover_url=ig_cover,
                        thumb_offset=ig_thumb_ms,
                    )
                    if ig_res.get("ok"):
                        ig_mid = str(ig_res.get("media_id") or ig_res.get("id") or "")
                        if not ig_mid:
                            raise RuntimeError("Platform did not return a receipt ID")
                        external_ids["instagram_media_id"] = ig_mid
                        slot_outcomes["instagram"] = {"status": "published", "external_id": ig_mid}
                        st_ok = False
                        if dur_sec > 59.0:
                            manual_notes.append(t("pub_ig_stories_too_long", sec=int(round(dur_sec))))
                        else:
                            try:
                                time.sleep(5)
                                st_res = _publish_instagram_via_worker(
                                    brand_slug_pub,
                                    "stories",
                                    media_url=pub_vid_url,
                                    is_video=True,
                                )
                                st_ok = bool(st_res.get("ok"))
                                if st_ok and (st_res.get("media_id") or st_res.get("id")):
                                    external_ids["instagram_story_id"] = str(st_res.get("media_id") or st_res.get("id"))
                                elif not st_ok and st_res.get("error"):
                                    manual_notes.append(t("pub_ig_stories_reels_warn", err=st_res.get("error")))
                            except Exception as st_exc:
                                manual_notes.append(t("pub_ig_stories_reels_warn", err=st_exc))
                        st_tag = t("pub_ig_stories_ok") if st_ok else t("pub_ig_no_stories")
                        published_targets.append(t("pub_ig_reels_ok", tag=st_tag))
                    else:
                        errors.append(("ig", f"Instagram Reels: {ig_res.get('error', 'error')}"))
                except Exception as exc:
                    errors.append(("ig", f"Instagram Reels: {exc}"))
                finally:
                    if perm_id:
                        try:
                            revoke_file_permission(g_token, drive_file_id, perm_id)
                        except Exception:
                            errors.append(("cleanup", t("pub_cleanup_error")))
            elif only == "instagram":
                errors.append(("ig", t("pub_ig_reels_no_media")))

    # A preflight failure can be retried. After a send, require verification.
    codes = {"telegram": "tg", "youtube": "yt", "tiktok": "tt", "instagram": "ig"}
    if slot_id and only not in slot_outcomes:
        if not errors:
            slot_outcomes[only] = {"status": "manual_required", "mode": "manual"}
        elif codes[only] in attempted:
            slot_outcomes[only] = {"status": "manual_required", "mode": "unconfirmed"}
        else:
            slot_outcomes[only] = {"status": "failed", "mode": "preflight"}
    uncertain = any(key in attempted for key, _ in errors)
    if uncertain:
        manual_notes.append(t("pub_check_platform"))

    # Record the outcome before sending any optional Telegram notification.
    saved = True
    button_id = slot_id
    for plat, out in slot_outcomes.items():
        try:
            result = _worker_request("POST", "/api/calendar/slots/finalize-by-job", {
                "slot_id": slot_id, "job_id": job_id, "platform": plat,
                "status": out["status"], "external_id": out.get("external_id", ""),
                "external_url": out.get("external_url", ""), "receipt": out,
            })
            if slot_id:
                button_id = result.get("button_id") or slot_id
                replay = (out["status"] == "published" and result.get("status") == "published"
                          and out.get("external_id") and result.get("external_id") == out["external_id"])
                if not result.get("ok") or (result.get("ignored") and not replay):
                    raise RuntimeError("calendar result rejected")
        except Exception as exc:
            print(f"[publish] calendar acknowledgment unavailable for {plat} ({type(exc).__name__})", flush=True)
            if slot_id:
                saved = False
                errors.append(("calendar", t("pub_save_error")))

    cur_status = str(job.get("status") or "").strip().lower()
    status_payload: dict = {}
    if only in ("tiktok", "telegram", "instagram") and cur_status in ("vault", "vaulted", "scheduled"):
        # Keep other scheduled platforms available when one delivery finishes.
        if external_ids:
            status_payload["status"] = "vaulted" if cur_status == "vault" else cur_status
    elif errors and published_targets:
        status_payload["status"] = "partial_error"
    elif errors:
        status_payload["status"] = "manual_required" if uncertain else "failed"
    elif published_targets:
        status_payload["status"] = "published"
    else:
        status_payload["status"] = "manual_required" if manual_notes else "skipped"

    if external_ids:
        status_payload["external_ids"] = external_ids
    if status_payload:
        try:
            result = _worker_request("POST", f"/api/jobs/{job_id}/status", status_payload)
            if result.get("ok") is False:
                raise RuntimeError("job result rejected")
        except Exception:
            saved = False
            errors.append(("job", t("pub_save_error")))

    report_lines = [t("pub_report_title", job_id=job_id)]
    if published_targets:
        report_lines.append("\n".join(published_targets))
    if manual_notes:
        report_lines.append("\n".join(manual_notes))
    if errors:
        report_lines.append(t("pub_errors_hdr") + "\n".join(f"• {msg}" for _, msg in errors))

    retry_buttons = []
    label_map = {
        "yt": t("pub_btn_retry_yt"),
        "tg": t("pub_btn_retry_tg"),
        "tt": t("pub_btn_retry_tt"),
        "ig": t("pub_btn_retry_ig"),
    }
    for key in dict.fromkeys(k for k, _ in errors):
        if not saved or key not in label_map or key in attempted:
            continue
        if slot_id and slot_outcomes[only]["status"] != "failed":
            continue
        callback = f"cal_pub_now:{button_id}" if slot_id else f"retry_{key}:{job_id}"
        retry_buttons.append([{"text": label_map[key], "callback_data": callback}])
    tt_mode = slot_outcomes.get("tiktok", {}).get("mode")
    if saved and slot_id and (tt_mode == "inbox" or (tt_mode == "manual" and (is_static_t1 or tier in ("t2", "t2_1")))):
        retry_buttons.append([{"text": t("pub_btn_mark_done"), "callback_data": f"cal_done:{button_id}"}])

    reply_markup = {"inline_keyboard": retry_buttons} if retry_buttons else None
    notices = [("\n\n".join(report_lines), {"reply_markup": reply_markup})]
    if caption_notice:
        notices.append((caption_notice, {"parse_mode": "HTML"}))
    issues = [key for key, _ in errors]
    for message, options in notices:
        try:
            response = send_alert(tg_token, tg_chat, message, **options)
            if response and response.get("ok") is False:
                raise RuntimeError("notification rejected")
        except Exception:
            issues.append("notification")
    if issues:
        try:
            _worker_request("POST", "/api/interruptions", {
                "brand_slug": brand_slug_pub, "job_id": job_id, "rule_number": 6,
                "reason": f"publish({only}) slot={slot_id or '-'}: {', '.join(dict.fromkeys(issues))}",
            })
        except Exception:
            print("[publish] failed to record incident", flush=True)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
