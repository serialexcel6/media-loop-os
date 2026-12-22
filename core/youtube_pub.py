"""YouTube Shorts auto-publisher via YouTube Data API v3 (pure stdlib resumable upload)."""

from __future__ import annotations

import json
import re
from pathlib import Path
import urllib.error
import urllib.request
from core.http_retry import urlopen_with_retry


def upload_youtube_short(
    access_token: str,
    video_path: Path,
    title: str,
    description: str,
    tags: list[str],
    privacy_status: str = "unlisted",
    contains_synthetic_media: bool = False,
) -> dict[str, str]:
    """Uploads an MP4 to YouTube Shorts and returns {'video_id', 'url'}."""
    clean_title = re.sub(r"\s*#shorts\b", "", title.strip(), flags=re.IGNORECASE).strip()[:100]

    clean_tags = [t.lstrip("#").strip() for t in tags if t.strip()][:10]
    metadata = {
        "snippet": {
            "title": clean_title,
            "description": description.strip()[:4500],
            "tags": clean_tags,
            "categoryId": "22",  # People & Blogs / Education-friendly default
        },
        "status": {
            "privacyStatus": privacy_status,
            "selfDeclaredMadeForKids": False,
            "containsSyntheticMedia": bool(contains_synthetic_media),
        },
    }

    video_bytes = video_path.read_bytes()
    init_req = urllib.request.Request(
        "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
        data=json.dumps(metadata).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json; charset=UTF-8",
            "X-Upload-Content-Length": str(len(video_bytes)),
            "X-Upload-Content-Type": "video/mp4",
        },
    )
    try:
        with urlopen_with_retry(init_req, timeout=60) as init_resp:
            upload_url = init_resp.headers.get("Location")
            if not upload_url:
                raise RuntimeError("YouTube resumable upload did not return Location header")
    except urllib.error.HTTPError as exc:
        err = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"YouTube upload init HTTP {exc.code}: {err[:500]}") from exc

    put_req = urllib.request.Request(
        upload_url,
        data=video_bytes,
        method="PUT",
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "video/mp4",
            "Content-Length": str(len(video_bytes)),
        },
    )
    try:
        with urlopen_with_retry(put_req, timeout=240) as put_resp:
            info = json.loads(put_resp.read().decode("utf-8"))
            video_id = str(info["id"])
            url = f"https://youtube.com/shorts/{video_id}"
            print(f"[youtube] Uploaded Short ({privacy_status}): {url}", flush=True)
            return {"video_id": video_id, "url": url}
    except urllib.error.HTTPError as exc:
        err = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"YouTube upload PUT HTTP {exc.code}: {err[:500]}") from exc
