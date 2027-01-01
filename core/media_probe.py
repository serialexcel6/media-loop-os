"""Read-only Stage 2 mode. Never import or invoke a publishing implementation."""
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
import http.client
import json
import os
import re
import urllib.parse


def read(host, path, headers, body=None, limit=16384):
    # No redirects. Credentials stay on the requested Google endpoint.
    client = http.client.HTTPSConnection(host, timeout=8)
    try:
        client.request("GET" if body is None else "POST", path, body=body, headers=headers)
        response = client.getresponse()
        return response.status, response.read(limit)
    finally:
        client.close()


def grant(name):
    fields = {
        "client_id": os.getenv("GOOGLE_CLIENT_ID", ""),
        "client_secret": os.getenv("GOOGLE_CLIENT_SECRET", ""),
        "refresh_token": os.getenv(name, ""),
        "grant_type": "refresh_token",
    }
    if not all(fields.values()):
        return "auth", {}
    try:
        status, raw = read("oauth2.googleapis.com", "/token",
                           {"Content-Type": "application/x-www-form-urlencoded"},
                           urllib.parse.urlencode(fields))
        if status in (400, 401, 403):
            return "auth", {}
        if status == 200:
            data = json.loads(raw)
            if data.get("access_token"):
                return "ok", data
    except Exception:
        pass
    return "unknown", {}


def drive_check(token, file_id):
    if not isinstance(file_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,200}", file_id):
        return "unknown"
    try:
        status, data = read("www.googleapis.com",
                            f"/drive/v3/files/{file_id}?alt=media&supportsAllDrives=true",
                            {"Authorization": "Bearer " + token, "Range": "bytes=0-15"}, limit=16)
        if status in (200, 206):
            return "ok" if data else "missing"
        if status == 401:
            return "auth"
        if status in (403, 404, 416):
            return "missing"
    except Exception:
        pass
    return "unknown"


def youtube_check(credentials):
    # Follow the publisher's credential precedence. Do not create an upload session.
    for name in ("YT_REFRESH_TOKEN", "YOUTUBE_REFRESH_TOKEN", "GOOGLE_REFRESH_TOKEN"):
        status, account = credentials(name)
        if status == "auth":
            continue
        if status != "ok":
            return status
        scopes = account.get("scope", "").split()
        if not scopes:
            return "unknown"
        allowed = {"https://www.googleapis.com/auth/" + suffix for suffix in
                   ("youtube", "youtube.upload", "youtube.force-ssl", "youtubepartner")}
        return "ok" if allowed.intersection(scopes) else "auth"
    return "auth"


def run_probe(ticket, request):
    if not re.fullmatch(r"[a-f0-9-]{36}", ticket):
        return 2
    path = "/api/calendar/probe"
    try:
        tasks = request("POST", path, {"ticket": ticket})["tasks"]
        if not tasks:
            return 0
        credentials = lru_cache(maxsize=3)(grant)
        ids = list(dict.fromkeys(item for task in tasks for item in task["ids"]))
        if len(tasks) > 12 or len(ids) > 420:
            return 2
        files = {}
        if ids:
            status, account = credentials("GOOGLE_REFRESH_TOKEN")
            if status == "ok":
                with ThreadPoolExecutor(max_workers=5) as pool:
                    checks = pool.map(lambda item: drive_check(account["access_token"], item), ids)
                    files = dict(zip(ids, checks))
            else:
                files = dict.fromkeys(ids, status)
        youtube = youtube_check(credentials) if any(task["youtube"] for task in tasks) else "ok"
        results = {}
        for task in tasks:
            states = {files[item] for item in task["ids"]}
            if task["youtube"]:
                states.add(youtube)
            results[task["key"]] = next((s for s in ("auth", "missing", "unknown") if s in states), "ok")
        request("POST", path, {"ticket": ticket, "results": results})
        print(f"[preflight] checked {len(ids)} files across {len(tasks)} slots")
        return 0
    except Exception:
        print("[preflight] unable to finish check")
        return 1
