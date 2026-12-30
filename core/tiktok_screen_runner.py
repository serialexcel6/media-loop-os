"""Process a single private Telegram reply in memory. No content in runner logs."""
import io
import json
import os
import re
import urllib.request

from core.tiktok_screens import _overview


def recognize(raw):
    from PIL import Image
    with Image.open(io.BytesIO(raw), formats=["PNG", "JPEG"]) as image:
        if not 800 <= image.width <= 1800 or abs(image.height/image.width - 2796/1290) > .005:
            raise ValueError("Unsupported layout")
        image = image.convert("RGB").resize((1290, 2796))
    for version in (image, image.convert("L").point(lambda x: 255 if x > 175 else 0)):
        found = []
        for kind in ("video", "carousel"):
            try:
                data = _overview(version, kind)
            except ValueError:
                continue
            found.append(dict(data, kind=kind))
        if len(found) == 1:
            return found[0]
        if found:
            break
    raise ValueError("Ambiguous or unreadable screenshot")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def request(url, body=None, secret=None, limit=65536):
    headers = {"Content-Type": "application/json"}
    if secret:
        headers["X-Worker-Secret"] = secret
    req = urllib.request.Request(url, json.dumps(body).encode() if body else None, headers)
    with urllib.request.build_opener(NoRedirect).open(req, timeout=20) as response:
        data = response.read(limit+1)
    if len(data) > limit:
        raise ValueError("Oversize response")
    return data


def run():
    rid = os.environ["REQUEST_ID"]
    base = os.environ["WORKER_URL"].rstrip("/")
    secret = os.environ["WORKER_API_SECRET"]
    token = os.environ["TELEGRAM_BOT_TOKEN"]
    if not (token and secret and re.fullmatch(r"[a-f0-9-]{36}", rid)
            and re.fullmatch(r"https://[a-zA-Z0-9.-]+", base)):
        raise ValueError("Invalid configuration")

    def worker(op, **kwargs):
        return json.loads(request(base+"/api/tiktok/screen", dict(request_id=rid, op=op, **kwargs), secret))

    claim = worker("claim")
    if not claim.get("ok") or not claim.get("file_id"):
        raise ValueError("No pending request")
    try:
        bot = "https://api.telegram.org/"
        info = json.loads(request(bot+"bot"+token+"/getFile", {"file_id": claim["file_id"]}))["result"]
        path = info["file_path"]
        if not re.fullmatch(r"(photos|documents)/[a-zA-Z0-9_-]+\.(png|jpe?g)", path, re.I):
            raise ValueError("Unsupported file")
        metrics = recognize(request(bot+"file/bot"+token+"/"+path, limit=12_000_000))
    except Exception:
        metrics = None
    if not worker("result", metrics=metrics).get("ok"):
        raise ValueError("Review unavailable")


if __name__ == "__main__":
    try:
        run()
    except Exception:
        raise SystemExit("Screen review unavailable. No automatic retry.") from None
