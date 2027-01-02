"""Native platform copy. Match worker/src/captions.js for calendar and API delivery."""
import re
import unicodedata

TOKEN = re.compile(r"https?://[^\s<>]+|(?<![\w&/])#(\w+)", re.I)
NOISE = re.compile(
    r"(?:(?:yt|youtube)?shorts?(?:video|feed|viral|ua)?|(?:ig|insta|instagram)?reels?(?:instagram|video)?"
    r"|shortsyoutube|reelsig|reelsua|tiktok(?:viral|video|ua|ukraine)?|youtube|instagram|facebook|threads|twitter|reelsviral|tiktoktrend|viralreels|fyp(?:age)?|foryou(?:page)?"
    r"|viral(?:video)?|explore(?:page)?|trending|trend|tag\d+|\u0448\u043e\u0440\u0442\u0441|\u0440\u0456\u043b\u0441|\u0440\u0438\u043b\u0441)", re.I)


def compact(value):
    return value.lower().replace("_", "")


def caption(platform, body, script=None):
    script = script or {}
    limit = {"instagram": 4, "tiktok": 5, "youtube": 3}.get(platform, 0)
    tags = {}

    def add(tag):
        key = compact(tag)
        if key and not NOISE.fullmatch(key) and any(c.isalpha() for c in tag) and len(tag) <= 50:
            tags.setdefault(key, "#" + tag)

    def extract(match):
        tag = match[1]
        if not tag or tag.isdigit():
            return match[0]
        if NOISE.fullmatch(compact(tag)):
            return ""
        if re.sub(r"#\w+", "", match.string[match.end():]).strip():
            return tag
        add(tag)
        return ""

    original = unicodedata.normalize("NFC", str(body or "")).strip()
    text = TOKEN.sub(extract, original)
    inline = bool(tags and "\n" not in original and len(tags) == 1)
    text = re.sub(r" +(?=[\n.,!?])", "", re.sub(r"[ \t]+", " ", text)).strip()
    if not text or not limit:
        return text
    raw = script.get(platform + "_hashtags")
    if raw is None:
        raw = script.get("hashtags")
        if platform != "tiktok" and raw == script.get("tiktok_hashtags"):
            raw = []
    if not tags:
        for item in raw if isinstance(raw, list) else [raw]:
            if isinstance(item, str) and (len(item.split()) == 1 or "#" in item):
                for part in re.split(r"[\s,]+", unicodedata.normalize("NFC", item)):
                    if re.fullmatch(r"#?\w+", part):
                        add(part.lstrip("#"))
    words = re.sub(r"\W", "", compact(text))
    ranked = sorted(tags, key=lambda k: -len(k) if k in words else 0)
    return (" " if inline else "\n\n").join(filter(None, (text, " ".join(tags[k] for k in ranked[:limit]))))


def youtube_keywords(script, description):
    values = script.get("youtube_keywords")
    result = {}
    for raw in (values if isinstance(values, list) else []):
        if not isinstance(raw, str):
            continue
        phrase = " ".join(raw.lstrip("#").split())
        if 2 <= len(phrase) <= 48 and not NOISE.fullmatch(compact(phrase.replace(" ", ""))) and not re.search(r"[<>#]", phrase):
            result.setdefault(phrase.lower(), phrase)
    if not result:
        for m in TOKEN.finditer(description):
            tag = m[1]
            if tag and 2 <= len(tag) <= 48 and any(c.isalpha() for c in tag) and not NOISE.fullmatch(compact(tag)):
                result.setdefault(compact(tag), tag)
    return list(result.values())[:8]
