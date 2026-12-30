"""Offline TikTok Studio iPhone import pilot. Never writes to the live collector."""
import argparse
import hashlib
import io
import json
import os
import re
import sqlite3
import subprocess
from datetime import date, datetime
from pathlib import Path


def _read(image, box):
    buf = io.BytesIO()
    image.crop(box).save(buf, format="PNG")
    result = subprocess.run(
        ["tesseract", "stdin", "stdout", "--psm", "7", "-c",
         "tessedit_char_whitelist=0123456789,K.%/:"],
        input=buf.getvalue(), capture_output=True, check=True, timeout=4,
        env={**os.environ, "OMP_THREAD_LIMIT": "1"})
    return result.stdout.decode().strip()


def _count(value):
    if not re.fullmatch(r"[0-9]{1,10}|[0-9]{1,3}(?:,[0-9]{3}){1,3}", value):
        raise ValueError("unreadable counter")
    return int(value.replace(",", ""))


def _views(header, card):
    def interval(raw):
        if re.fullmatch(r"[0-9]{1,3}(?:[.][0-9])?K", raw):
            n = round(float(raw[:-1]) * 1000)
            step = 100 if "." in raw else 1000
            return n - step // 2, n + step - 1
        return _count(raw), _count(raw)
    a, b = interval(header), interval(card)
    if max(a[0], b[0]) > min(a[1], b[1]):
        raise ValueError("view counters disagree")
    return next((x for x, y in (a, b) if x == y), None)


def _number(raw):
    if not re.fullmatch(r"[0-9]{1,4}(?:[.][0-9]{1,2})?", raw):
        raise ValueError("unreadable metric")
    return float(raw)


def _overview(im, kind):
    video = kind == "video"
    offset = 0 if video else -94

    def field(x, y, right, bottom):
        return _read(im, (x, y + offset, right, bottom + offset))

    day = datetime.strptime(field(254, 1250, 515, 1300).rstrip("."), "%d.%m.%Y")
    header = field(80, 870, 254, 952)
    card = field(75, 1430, 358, 1530)
    data = dict(updated=day.date().isoformat(), views=_views(header, card),
                views_display=[header, card])
    for name, x in zip(("likes", "comments", "shares", "saves"), (322, 557, 795, 1036)):
        data[name] = _count(field(x, 870, x + 176, 942))
    if video:
        pct = field(690, 1690, 965, 1785)
        if not pct.endswith("%") or _number(pct[:-1]) > 100:
            raise ValueError("invalid completion")
        data.update(completion_pct=float(pct[:-1]), avg_seconds=_number(field(75, 1690, 258, 1785)),
                    followers=_count(field(53, 1940, 251, 2038)))
    else:
        avg, total = field(680, 1434, 930, 1534).split("/")
        if not 1 <= _number(avg) <= _count(total) <= 100:
            raise ValueError("invalid photo count")
        data.update(avg_photos=float(avg), photos=_count(total),
                    followers=_count(field(681, 1710, 783, 1784)))
    return data


def _curve(im, kind, length):
    import numpy as np
    r, g, b = np.asarray(im).transpose(2, 0, 1)
    blue = (r < 151) & (b > 150) & (b > r.astype(int) + 60) & (g > r.astype(int) + 15)
    rows = np.flatnonzero(blue[:, 99:107].any(axis=1))
    for run in np.split(rows, np.flatnonzero(np.diff(rows) > 2) + 1):
        if len(run) < 110:
            continue
        end = int(run[-1]) + 2
        # Compression can erase the last pixels of the thin blue axis.
        baseline = np.flatnonzero(np.median(g[end-6:end+10, 130:1050], axis=1) < 230)
        if not 1 <= len(baseline) <= 5:
            continue
        end += round(float(np.median(baseline))) - 6
        top = end - 177
        if top < 27 or end + 166 > g.shape[0]:
            continue
        if _read(im, (1098, top - 27, 1220, top + 27)) != "100%":
            continue
        label = _read(im, (966, end + 93, 1130, end + 166))
        video = kind == "video"
        expected = "%02d:%02d" % divmod(length, 60) if video else str(length)
        if label != expected or not blue[top:top+12, 96:111].any():
            raise ValueError("retention type or endpoint mismatch")
        points = [100.0]
        for x in np.linspace(103, 1096, length + int(video))[1:]:
            ys = np.where(blue[top:end, int(x)-1:int(x)+2])[0]
            if not len(ys) or np.ptp(ys) > 16:
                raise ValueError("unclear curve")
            points.append(round(float(100 * (1 - np.median(ys) / 177)), 1))
        return points
    raise ValueError("need a full retention chart")


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def preview(target, screens):
    """Trusted request context supplies identity. Operator verifies both thumbnails."""
    from PIL import Image
    kind = target["kind"]
    length = target["axis_end"]
    if (kind not in ("video", "carousel") or type(length) is not int
            or not (1 if kind == "video" else 2) <= length <= 100
            or not 1 <= len(screens) <= 2):
        raise ValueError("unsupported target or album")
    for key in ("brand", "post_id"):
        if not isinstance(target[key], str) or not target[key].strip():
            raise ValueError("missing identity")
    images = []
    for raw in screens:
        if len(raw) > 12_000_000:
            raise ValueError("file too large")
        with Image.open(io.BytesIO(raw), formats=["PNG", "JPEG"]) as img:
            if not 800 <= img.width <= 1800 or abs(img.height / img.width - 2796/1290) > .005:
                raise ValueError("unsupported screenshot size")
            images.append(img.convert("RGB").resize((1290, 2796)))
    candidates = []
    for i, image in enumerate(images):
        try:
            data = _overview(image, kind)
        except ValueError:
            continue
        candidates.append((i, data))
    if len(candidates) != 1:
        raise ValueError("need one readable overview")
    i, data = candidates[0]
    if data.get("photos", length) != length:
        raise ValueError("wrong carousel size")
    if not date.fromisoformat(target["published"]) <= date.fromisoformat(data["updated"]) <= date.fromisoformat(target["received"]):
        raise ValueError("invalid update date")
    if len(images) == 2:
        data["estimated_retention_pct"] = _curve(images[1-i], kind, length)
    token = _digest([target, data, sorted(hashlib.sha256(x).hexdigest() for x in screens)])
    return data, token


def ingest(db, target, screens, confirmation=None):
    data, token = preview(target, screens)
    if confirmation is None:
        return {"review": data, "target": target, "token": token}
    if confirmation != token:
        raise ValueError("preview changed")
    return _save(db, target, data)


def _save(db, target, data):
    key = (target["brand"], target["post_id"], data["updated"])
    payload = dict(data, kind=target["kind"], axis_end=target["axis_end"], published=target["published"])
    with db:
        db.execute("CREATE TABLE IF NOT EXISTS tt_screen_history (brand TEXT, post TEXT, day TEXT, "
                   "payload TEXT NOT NULL, PRIMARY KEY(brand, post, day))")
        inserted = db.execute("INSERT INTO tt_screen_history VALUES (?,?,?,?) ON CONFLICT DO NOTHING",
                              (*key, json.dumps(payload)))
        if inserted.rowcount:
            return "saved"
        where = " WHERE brand=? AND post=? AND day=?"
        old = json.loads(db.execute("SELECT payload FROM tt_screen_history" + where, key).fetchone()[0])
        if all(old.get(k) == v for k, v in payload.items()):
            return "duplicate"
        if not all(payload.get(k) == v for k, v in old.items()):
            raise ValueError("conflicting snapshot, review required")
        db.execute("UPDATE tt_screen_history SET payload=?" + where, (json.dumps(payload), *key))
        return "enriched"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--history", type=Path)
    args = parser.parse_args()
    with sqlite3.connect(args.history or ":memory:") as db:
        for index, item in enumerate(json.loads(args.manifest.read_text())):
            try:
                paths = [args.manifest.parent / f for f in item["screens"]]
                if not 1 <= len(paths) <= 2 or any(p.stat().st_size > 12_000_000 for p in paths):
                    raise ValueError("invalid album")
                result = ingest(db, item["target"], [p.read_bytes() for p in paths],
                                item.get("confirm") if args.history else None)
                print(json.dumps([index, result]))
            except (OSError, KeyError, ValueError, TypeError, subprocess.SubprocessError) as exc:
                print(json.dumps([index, "review required", type(exc).__name__]))


if __name__ == "__main__":
    main()
