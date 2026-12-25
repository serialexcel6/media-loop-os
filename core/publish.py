"""Stage 2.4 Publisher: executes on Approve or Selective Retry (--only all|telegram|youtube|tiktok) for T1/T2/T3/T5."""

from __future__ import annotations

import argparse
import html
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from core.http_retry import urlopen_with_retry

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
        with urlopen_with_retry(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Worker API HTTP {exc.code}: {body[:400]}") from exc




def _publish_instagram_via_worker(
    brand_slug: str,
    fmt: str,
    caption: str = "",
    media_url: str = "",
    media_urls: list[str] | None = None,
    is_video: bool = False,
    max_wait_sec: int = 90,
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
    tags_raw = script.get("tiktok_hashtags") or script.get("hashtags") or []
    tags = " ".join(str(t).strip() if str(t).strip().startswith("#") else f"#{str(t).strip()}" for t in tags_raw[:5] if str(t).strip())
    parts = [p for p in (hook, body) if p]
    base = "\n\n".join(parts)
    if tags and "#" not in base:
        base = f"{base}\n\n{tags}" if base else tags
    return base[:2150]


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
    parser.add_argument(
        "--only",
        default="all",
        choices=("all", "telegram", "youtube", "tiktok", "instagram"),
        help="Target platform(s) to publish or retry",
    )
    parser.add_argument("--slot-id", default="", help="Optional calendar slot_id to finalize")
    args = parser.parse_args()

    job_id = args.job_id.strip()
    only = args.only.strip() or "all"
    slot_id = str(args.slot_id or "").strip()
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

    out_dir = Path("build_publish").resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    g_token = get_google_access_token("GOOGLE_REFRESH_TOKEN")
    yt_token = get_google_access_token("YT_REFRESH_TOKEN") or get_google_access_token("YOUTUBE_REFRESH_TOKEN") or g_token

    published_targets: list[str] = []
    manual_notes: list[str] = []
    errors: list[tuple[str, str]] = []
    external_ids: dict[str, str] = {}
    slot_outcomes: dict[str, dict] = {}

    is_static_t1 = tier in ("t1", "t1_1") and bool(video_meta.get("is_static_card") or video_meta.get("file_id_4x5") or video_meta.get("file_id_9x16"))
    brand_slug_pub = str(job.get("brand_slug") or os.environ.get("DEFAULT_BRAND") or "default").strip()

    # --- STATIC CARD PATH (T1 / T1.1): Telegram 4:5 Photo + Threads 4:5 IMAGE + Dual Drive Kit ---
    if is_static_t1:
        fid_4x5 = str(video_meta.get("file_id_4x5") or video_meta.get("drive_file_id") or "").strip()
        url_9x16 = str(video_meta.get("drive_url_9x16") or video_meta.get("drive_url") or "").strip()
        url_4x5 = str(video_meta.get("drive_url_4x5") or "").strip()
        pub_url_4x5 = str(video_meta.get("public_url_4x5") or "").strip()
        tg_caption = (script.get("telegram_caption") or script.get("caption") or "").strip()

        if only in ("all", "telegram"):
            if only == "all" and tg_mode != "auto":
                manual_notes.append("📎 Telegram-канал (вручную): автопостинг отключён в настройках")
            elif tg_channel and g_token and fid_4x5:
                try:
                    photo_4x5 = download_file(g_token, fid_4x5, out_dir / f"{job_id}_4x5.png")
                    pub_resp = publish_photo_to_channel(tg_token, tg_channel, photo_4x5, tg_caption)
                    if pub_resp.get("ok"):
                        tg_mid = str((pub_resp.get("result") or {}).get("message_id") or "")
                        if tg_mid:
                            external_ids["telegram_message_id"] = tg_mid
                        slot_outcomes["telegram"] = {"status": "published", "external_id": tg_mid}
                        published_targets.append(f"✅ Telegram-канал ({tg_channel}): фото 4:5")
                    else:
                        errors.append(("tg", f"Telegram-канал: {pub_resp.get('description', 'error')}"))
                except Exception as exc:
                    errors.append(("tg", f"Telegram-канал: {exc}"))
            else:
                errors.append(("tg", "Telegram-канал: нет TG_CHANNEL_ID или PNG 4:5 на Drive"))

        if only == "all":
            if th_mode == "auto" and pub_url_4x5:
                try:
                    th_res = _worker_request("POST", "/api/threads/publish", {
                        "brand_slug": brand_slug_pub,
                        "text": tg_caption or str(script.get("title") or ""),
                        "image_url": pub_url_4x5,
                    })
                    if th_res.get("ok"):
                        th_pid = str(th_res.get("post_id") or "")
                        if th_pid:
                            external_ids["threads_post_id"] = th_pid
                        slot_outcomes["threads"] = {"status": "published", "external_id": th_pid}
                        published_targets.append("✅ Threads: автопост фото 4:5")
                    else:
                        errors.append(("th", f"Threads: {th_res.get('error', 'error')}"))
                except Exception as exc:
                    errors.append(("th", f"Threads: {exc}"))
            manual_notes.append("⏭ YouTube Shorts: пропущен (статика T1/T1.1 — для YT Дописів)")

        if only == "instagram":
            manual_notes.append("📎 Instagram (T1.1/T1.2 — вручную): сделай 8с Reels из 9:16 PNG со звуком")
            slot_outcomes["instagram"] = {"status": "manual_required"}
        if only in ("all", "tiktok"):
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
                manual_notes.append("📎 Publish Kit отправлен (ссылки 9:16 + 4:5 + описание/хэштеги)")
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
        tg_caption = (script.get("telegram_caption") or script.get("caption") or "").strip()

        if only in ("all", "telegram"):
            if only == "all" and tg_mode != "auto":
                manual_notes.append("📎 Telegram-канал (вручную): автопостинг отключён в настройках")
            elif tg_channel and g_token and carousel_file_ids:
                try:
                    slide_paths: list[Path] = []
                    for idx, fid in enumerate(carousel_file_ids, start=1):
                        slide_paths.append(download_file(g_token, str(fid), out_dir / f"slide_{idx:02d}.png"))
                    pub_resp = send_media_group(tg_token, tg_channel, slide_paths, caption=tg_caption)
                    if pub_resp.get("ok"):
                        tg_res = pub_resp.get("result")
                        tg_mid = str(tg_res[0].get("message_id") or "") if isinstance(tg_res, list) and tg_res else ""
                        if tg_mid:
                            external_ids["telegram_message_id"] = tg_mid
                        slot_outcomes["telegram"] = {"status": "published", "external_id": tg_mid}
                        published_targets.append(f"✅ Telegram-канал ({tg_channel}): альбом 4:5 ({len(slide_paths)} сл.)")
                    else:
                        errors.append(("tg", f"Telegram-канал: {pub_resp.get('description', 'error')}"))
                except Exception as exc:
                    errors.append(("tg", f"Telegram-канал: {exc}"))
            else:
                errors.append(("tg", "Telegram-канал: нет TG_CHANNEL_ID или слайдов на Drive"))

        if only == "all":
            if th_mode == "auto" and len(pub_urls_4x5) >= 2:
                try:
                    th_res = _worker_request("POST", "/api/threads/publish", {
                        "brand_slug": brand_slug_pub,
                        "text": tg_caption or str(script.get("title") or ""),
                        "image_urls": pub_urls_4x5[:10],
                    })
                    if th_res.get("ok"):
                        th_pid = str(th_res.get("post_id") or "")
                        if th_pid:
                            external_ids["threads_post_id"] = th_pid
                        slot_outcomes["threads"] = {"status": "published", "external_id": th_pid}
                        published_targets.append(f"✅ Threads: автопост карусели 4:5 ({len(pub_urls_4x5)} сл.)")
                    else:
                        errors.append(("th", f"Threads: {th_res.get('error', 'error')}"))
                except Exception as exc:
                    errors.append(("th", f"Threads: {exc}"))
            manual_notes.append("⏭ YouTube Shorts: пропущен (карусель T2/T2.1 — YT Дописи 1×/2 нед)")

        if only == "instagram" or (only == "all" and ig_mode == "auto"):
            if len(pub_urls_4x5) >= 2:
                try:
                    ig_cap = _build_ig_caption(script)
                    ig_res = _publish_instagram_via_worker(
                        brand_slug_pub,
                        "carousel",
                        caption=ig_cap,
                        media_urls=pub_urls_4x5[:10],
                    )
                    if ig_res.get("ok"):
                        ig_mid = str(ig_res.get("media_id") or ig_res.get("id") or "")
                        if ig_mid:
                            external_ids["instagram_media_id"] = ig_mid
                        slot_outcomes["instagram"] = {"status": "published", "external_id": ig_mid}
                        st_ok = False
                        try:
                            st_res = _publish_instagram_via_worker(brand_slug_pub, "stories", media_url=pub_urls_4x5[0])
                            st_ok = bool(st_res.get("ok"))
                        except Exception as st_exc:
                            manual_notes.append(f"⚠️ IG Stories репост (некритично): {st_exc}")
                        st_tag = " + Stories ✅" if st_ok else " (без Stories)"
                        published_targets.append(f"✅ Instagram: карусель 4:5 ({len(pub_urls_4x5)} сл.){st_tag}")
                    else:
                        errors.append(("ig", f"Instagram карусель: {ig_res.get('error', 'error')}"))
                except Exception as exc:
                    errors.append(("ig", f"Instagram карусель: {exc}"))
            elif only == "instagram":
                errors.append(("ig", "Instagram карусель: нет публичных URL слайдов 4:5"))
        if only in ("all", "tiktok"):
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
                manual_notes.append("📎 Carousel Kit отправлен (папки 9:16 + 4:5 + обложка X)")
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
            master_mp4 = download_file(g_token, drive_file_id, out_dir / readable_name)

        if only in ("all", "telegram"):
            if only == "all" and tg_mode != "auto":
                manual_notes.append("📎 Telegram-канал (вручную): автопостинг отключён в настройках")
            elif tg_channel and master_mp4:
                try:
                    tg_caption = (script.get("telegram_caption") or script.get("caption") or "").strip()
                    tg_video = _ensure_telegram_size_limit(master_mp4)
                    pub_resp = publish_video_to_channel(tg_token, tg_channel, tg_video, tg_caption)
                    if pub_resp.get("ok"):
                        tg_mid = str((pub_resp.get("result") or {}).get("message_id") or "")
                        if tg_mid:
                            external_ids["telegram_message_id"] = tg_mid
                        slot_outcomes["telegram"] = {"status": "published", "external_id": tg_mid}
                        published_targets.append(f"✅ Telegram-канал ({tg_channel})")
                    else:
                        errors.append(("tg", f"Telegram-канал: {pub_resp.get('description', 'error')}"))
                except Exception as exc:
                    errors.append(("tg", f"Telegram-канал: {exc}"))
            elif not tg_channel:
                errors.append(("tg", "Telegram-канал: не задан секрет TG_CHANNEL_ID"))
            else:
                errors.append(("tg", "Telegram-канал: не найден видеофайл на Google Drive"))

        if only in ("all", "youtube"):
            if yt_privacy in ("manual", "off"):
                manual_notes.append("📎 YouTube Shorts (вручную): автопостинг отключён — выложи с телефона из Google Диска")
            elif yt_token and master_mp4:
                try:
                    yt_title = script.get("youtube_title") or script.get("title") or "Video"
                    yt_desc = script.get("youtube_description") or script.get("tiktok_seo_caption") or ""
                    yt_tags = script.get("tiktok_hashtags") or script.get("hashtags") or []
                    is_ai_video = tier in ("t3", "t4", "t5")
                    eff_privacy = "unlisted" if yt_privacy in ("manual", "off") else yt_privacy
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
                    if yt_vid:
                        external_ids["youtube_video_id"] = yt_vid
                    if yt_url:
                        external_ids["youtube_url"] = yt_url
                    slot_outcomes["youtube"] = {"status": "published", "external_id": yt_vid, "external_url": yt_url}
                    published_targets.append(f"✅ YouTube Shorts ({eff_privacy}): {yt_url}")
                except Exception as exc:
                    errors.append(("yt", f"YouTube Shorts: {exc}"))
            else:
                errors.append(("yt", "YouTube Shorts: отсутствует Google OAuth токен или оригинал на Drive"))

        if only in ("all", "tiktok"):
            if only == "all" and tt_mode in ("manual", "off"):
                if video_meta.get("tiktok_kit_sent"):
                    manual_notes.append("📎 TikTok (вручную): Publish Kit уже отправлен в чат")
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
                        manual_notes.append("📎 TikTok (вручную): ссылка на Drive + описание/хэштеги отправлены в чат")
                    except Exception as exc:
                        errors.append(("tt", f"TikTok Kit: {exc}"))
            else:
                brand_slug = str(job.get("brand_slug") or os.environ.get("DEFAULT_BRAND") or "default").strip()

                tt_uploaded = False
                if master_mp4:
                    try:
                        tt_info = upload_video_to_tiktok_inbox(brand_slug, master_mp4)
                        tt_uploaded = bool(tt_info.get("ok"))
                        tt_st = str(tt_info.get("status") or "UNKNOWN")
                        if tt_uploaded:
                            tt_pid = str(tt_info.get("publish_id") or "")
                            if tt_pid:
                                external_ids["tiktok_publish_id"] = tt_pid
                            slot_outcomes["tiktok"] = {"status": "published", "external_id": tt_pid, "mode": "inbox"}
                            manual_notes.append(
                                f"📥 TikTok Черновик (Inbox, ждёт выхода в приложении): загружено ({tt_info['size_mb']} MB, {tt_st})"
                            )
                        else:
                            errors.append(
                                ("tt", f"TikTok Черновики: загрузка не подтверждена ({tt_st}, publish_id={tt_info.get('publish_id', '')})")
                            )
                        # Send copy-ready caption + hashtags for 1-tap paste in TikTok
                        seo = str(script.get("tiktok_seo_caption") or script.get("caption") or "").strip()
                        tags = " ".join(script.get("tiktok_hashtags") or script.get("hashtags") or []).strip()
                        copy_text = "\n\n".join(x for x in (seo, tags) if x)
                        if copy_text and tg_token and tg_chat:
                            send_alert(
                                tg_token,
                                tg_chat,
                                f"🎵 <b>Подпись для черновика TikTok</b> <i>(нажми на блок, чтобы скопировать)</i>:\n\n<pre>{html.escape(copy_text)}</pre>",
                                parse_mode="HTML",
                            )
                    except Exception as exc:
                        errors.append(("tt", f"TikTok Черновики: {exc}"))
                if not tt_uploaded and not (only == "all" and video_meta.get("tiktok_kit_sent")):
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
                        manual_notes.append("📎 TikTok резерв: ссылка на Drive + SEO отправлена в чат")
                    except Exception as exc:
                        errors.append(("tt", f"TikTok Kit: {exc}"))
        if only == "instagram" or (only == "all" and ig_mode == "auto"):
            if g_token and drive_file_id:
                pub_vid_url, perm_id = make_file_public_video(g_token, drive_file_id)
                try:
                    ig_cap = _build_ig_caption(script)
                    ig_res = _publish_instagram_via_worker(
                        brand_slug_pub,
                        "reels",
                        caption=ig_cap,
                        media_url=pub_vid_url,
                        is_video=True,
                    )
                    if ig_res.get("ok"):
                        ig_mid = str(ig_res.get("media_id") or ig_res.get("id") or "")
                        if ig_mid:
                            external_ids["instagram_media_id"] = ig_mid
                        slot_outcomes["instagram"] = {"status": "published", "external_id": ig_mid}
                        st_ok = False
                        try:
                            st_res = _publish_instagram_via_worker(
                                brand_slug_pub,
                                "stories",
                                media_url=pub_vid_url,
                                is_video=True,
                            )
                            st_ok = bool(st_res.get("ok"))
                            if st_ok and (st_res.get("media_id") or st_res.get("id")):
                                external_ids["instagram_story_id"] = str(st_res.get("media_id") or st_res.get("id"))
                        except Exception as st_exc:
                            manual_notes.append(f"⚠️ IG Stories репост (Reels уже вышел, не повторяй): {st_exc}")
                        st_tag = " + Stories ✅" if st_ok else " (без Stories)"
                        published_targets.append(f"✅ Instagram Reels{st_tag}")
                    else:
                        errors.append(("ig", f"Instagram Reels: {ig_res.get('error', 'error')}"))
                except Exception as exc:
                    errors.append(("ig", f"Instagram Reels: {exc}"))
                finally:
                    revoke_file_permission(g_token, drive_file_id, perm_id)
            elif only == "instagram":
                errors.append(("ig", "Instagram Reels: отсутствует Google OAuth токен или Master MP4 на Drive"))

    report_lines = [f"📊 Отчёт публикации (Job: {job_id})"]
    if published_targets:
        report_lines.append("\n".join(published_targets))
    if manual_notes:
        report_lines.append("\n".join(manual_notes))
    if errors:
        report_lines.append("⚠️ Ошибки:\n" + "\n".join(f"• {msg}" for _, msg in errors))

    retry_buttons = []
    label_map = {
        "yt": "🔁 Повторить только YouTube",
        "tg": "🔁 Повторить только Telegram",
        "tt": "🔁 Повторить только TikTok",
        "ig": "🔁 Повторить только Instagram",
    }
    for plat_key, _ in errors:
        if plat_key in label_map:
            retry_buttons.append([{"text": label_map[plat_key], "callback_data": f"retry_{plat_key}:{job_id}"}])

    if errors:
        try:
            err_summary = "; ".join(f"{k}: {m}" for k, m in errors)[:380]
            _worker_request("POST", "/api/interruptions", {
                "brand_slug": brand_slug_pub,
                "job_id": job_id,
                "rule_number": 6,
                "reason": f"publish({only}): {err_summary}",
            })
        except Exception:
            pass

    reply_markup = {"inline_keyboard": retry_buttons} if retry_buttons else None
    send_alert(tg_token, tg_chat, "\n\n".join(report_lines), reply_markup=reply_markup)

    # Finalize any dispatched calendar_slots with confirmed external receipts (or revert to ready on error)
    err_by_plat = {"tg": "telegram", "yt": "youtube", "tt": "tiktok", "ig": "instagram", "th": "threads"}
    failed_plats = {err_by_plat[k]: msg for k, msg in errors if k in err_by_plat}
    target_plats = [only] if only in ("telegram", "youtube", "tiktok", "instagram") else list(set(list(slot_outcomes.keys()) + list(failed_plats.keys())))
    for plat in target_plats:
        out = slot_outcomes.get(plat)
        err_msg = failed_plats.get(plat, "")
        if out:
            payload_fin = {
                "slot_id": slot_id,
                "job_id": job_id,
                "platform": plat,
                "status": out.get("status", "published"),
                "external_id": out.get("external_id", ""),
                "external_url": out.get("external_url", ""),
                "receipt": out,
            }
        elif err_msg:
            payload_fin = {
                "slot_id": slot_id,
                "job_id": job_id,
                "platform": plat,
                "status": "ready",
                "error": err_msg,
            }
        else:
            continue
        try:
            _worker_request("POST", "/api/calendar/slots/finalize-by-job", payload_fin)
        except Exception as fin_exc:
            print(f"[publish] slot finalize ({plat}) skipped/warn: {fin_exc}", flush=True)

    cur_status = str(job.get("status") or "").strip().lower()
    if only in ("tiktok", "telegram", "instagram") and cur_status in ("vault", "vaulted", "scheduled"):
        # Keep video available in Vault / Queue for YouTube & Telegram publishing
        if external_ids:
            try:
                _worker_request("POST", f"/api/jobs/{job_id}/status", {"status": cur_status, "external_ids": external_ids})
            except Exception:
                pass
    else:
        if not errors and published_targets:
            final_status = "published"
        elif errors and published_targets:
            final_status = "partial_error"
        elif errors:
            final_status = "failed"
        elif manual_notes:
            final_status = "manual_required"
        else:
            final_status = "skipped"
        status_payload: dict = {"status": final_status}
        if external_ids:
            status_payload["external_ids"] = external_ids
        _worker_request("POST", f"/api/jobs/{job_id}/status", status_payload)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
