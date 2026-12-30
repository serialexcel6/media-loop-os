"""One-shot TikTok photo draft. Public URLs are temporary and never logged."""
import base64
import json
import hashlib
from pathlib import Path
import tempfile
import time
import urllib.request
import urllib.error

from core.tiktok_publish import _worker_get_tiktok_token, _tiktok_json_post, TIKTOK_STATUS_URL

PHOTO_INIT = "https://open.tiktokapis.com/v2/post/publish/content/init/"


def jpeg(path, *, instagram=False):
    # Only decode the PNG masters produced by the carousel renderer.
    with path.open("rb") as f:
        header = f.read(24)
    size = "0000043800000546" if instagram else "0000043800000780"
    if header[:8] != b"\x89PNG\r\n\x1a\n" or header[16:24] != bytes.fromhex(size):
        raise ValueError("Unexpected PNG slide dimensions")
    from PIL import Image
    from io import BytesIO
    buf=BytesIO()
    with Image.open(path,formats=['PNG']) as im:
        rgba=im.convert('RGBA')
        bg=Image.new('RGB',rgba.size,'white')
        bg.paste(rgba,mask=rgba.getchannel('A'))
        bg.save(buf,format='JPEG',quality=94)
    data=buf.getvalue()
    if not data.startswith(b"\xff\xd8") or not data.endswith(b"\xff\xd9") or len(data)>4_000_000:
        raise ValueError("Invalid JPEG")
    return base64.b64encode(data).decode("ascii")


def limit(text, n):
    return str(text or "").encode("utf-16-le")[:2*n].decode("utf-16-le","ignore")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def submit(token, urls, title, caption):
    payload = {"media_type":"PHOTO", "post_mode":"MEDIA_UPLOAD",
               "post_info":{"title":limit(title,90),"description":limit(caption,4000)},
               "source_info":{"source":"PULL_FROM_URL","photo_images":urls,"photo_cover_index":0}}
    req = urllib.request.Request(PHOTO_INIT, data=json.dumps(payload).encode(),
          headers={"Authorization":"Bearer "+token,"Content-Type":"application/json; charset=UTF-8"})
    try:
        with urllib.request.build_opener(NoRedirect).open(req,timeout=30) as resp:
            result = json.loads(resp.read(65536))
    except urllib.error.HTTPError as exc:
        print('TikTok photo HTTP', exc.code, flush=True)
        try:
            code=json.loads(exc.read(8192))['error']['code']
            if code in ('url_ownership_unverified','scope_not_authorized','invalid_params','access_token_invalid','spam_risk_too_many_pending_share','rate_limit_exceeded'):
                print('TikTok reason',code,flush=True)
        except Exception:
            pass
        if exc.code in (400,401,403,422,429):
            return "FAILED",""
        raise
    pid = str((result.get("data") or {}).get("publish_id") or "")
    if not pid:
        return "UNKNOWN",""
    status = "PROCESSING_DOWNLOAD"
    for _ in range(8):
        time.sleep(4)
        try:
            response = _tiktok_json_post(token,TIKTOK_STATUS_URL,{"publish_id":pid})
            status = (response.get("data") or {}).get("status") or "UNKNOWN"
        except Exception:
            break
        if status not in ("PROCESSING_DOWNLOAD","PROCESSING_UPLOAD"):
            break
    return status,pid


def deliver(worker, download, drive_token, brand, job, slot, ids, script, *, instagram=False):
    base = {"brand":brand,"job_id":job,"slot_id":slot}
    if instagram:
        base["platform"] = "instagram"
    def stage(op, **values):
        return worker("POST","/api/tiktok/photos",dict(base,op=op,**values))

    # A rejected claim must stop the runner without changing the original receipt.
    claim = stage("claim",ids=ids)
    if not claim.get("lease"):
        raise RuntimeError("Photo claim unavailable")
    try:
        if not instagram:
            token,_ = _worker_get_tiktok_token(brand)
            if not token:
                return "FAILED",""
        if not drive_token:
            return "FAILED",""
        urls, digests = [], []
        with tempfile.TemporaryDirectory() as tmp:
            for i,fid in enumerate(ids):
                path = download(drive_token,fid,Path(tmp)/f"{i}.png")
                encoded = jpeg(path, instagram=True) if instagram else jpeg(path)
                digests.append(hashlib.sha256(base64.b64decode(encoded, validate=True)).digest())
                url = stage("slide", lease=claim["lease"], index=i, jpeg=encoded)["url"]
                if not url.startswith(claim["origin"]+"/tt-slides/") or url in urls:
                    return "FAILED",""
                urls.append(url)
        # KV may take time to replicate. Never initialize on a missing or redirected slide.
        opener = urllib.request.build_opener(NoRedirect)
        # Retry only a missing copy once, before making any TikTok submission.
        # Use a single wait budget for the entire carousel.
        waited = False
        for url, digest in zip(urls, digests):
            req = urllib.request.Request(url, method="GET", headers={"User-Agent":"MediaLoopOS/2.4","Accept":"image/jpeg"})
            try:
                response = opener.open(req, timeout=8)
            except urllib.error.HTTPError as exc:
                if exc.code != 404 or waited:
                    raise
                exc.close()
                waited = True
                time.sleep(65)
                response = opener.open(req, timeout=8)
            with response as resp:
                if resp.status != 200 or resp.headers.get_content_type() != "image/jpeg":
                    return "FAILED",""
                if hashlib.sha256(resp.read(4_000_001)).digest() != digest:
                    return "FAILED",""
        if instagram:
            if stage("seal", lease=claim["lease"]).get("sealed") is not True:
                return "FAILED",""
            return "STAGED", (urls, claim.get("caption") or "", claim.get("mirror") is True)
        caption = claim.get("caption") or script.get("tiktok_seo_caption") or script.get("caption") or ""
        if "#" not in caption:
            tags = script.get("tiktok_hashtags") or script.get("hashtags") or []
            caption = (caption+"\n\n"+" ".join("#"+tag.lstrip("#") for tag in tags[:5])).strip()
        if stage("seal", lease=claim["lease"]).get("sealed") is not True:
            return "FAILED",""
    except Exception:
        return "FAILED",""
    try:
        return submit(token,urls,claim.get("title") or script.get("title"),caption)
    except Exception:
        return "UNKNOWN",""
