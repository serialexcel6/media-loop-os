"""Core internationalization (i18n) loader for MediaLoop OS Python modules (100% English engine).

Reads UI strings and multi-language parser dictionaries from `core/locales/{en,uk,ru}.json`.
Resolves the active Telegram UI language once per process from Worker `/api/brands/default`
(falling back to `DEFAULT_UI_LANG` env var or `"en"`).
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import urllib.request
from typing import Any

SUPPORTED_LANGS = ("en", "uk", "ru")
_LOCALES_DIR = Path(__file__).resolve().parent / "locales"
_LOCALE_CACHE: dict[str, dict[str, Any]] = {}
_UI_LANG_CACHE: str | None = None


def _normalize_lang(lang: str | None) -> str:
    clean = str(lang or "").strip().lower()
    return clean if clean in SUPPORTED_LANGS else "en"


def load_locale(lang: str) -> dict[str, Any]:
    code = _normalize_lang(lang)
    if code in _LOCALE_CACHE:
        return _LOCALE_CACHE[code]
    path = _LOCALES_DIR / f"{code}.json"
    data: dict[str, Any] = {}
    if path.is_file():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                data = loaded
        except Exception:
            data = {}
    _LOCALE_CACHE[code] = data
    return data


def get_ui_lang(explicit: str | None = None) -> str:
    """Returns active UI language (`en`, `uk`, or `ru`), cached per process."""
    if explicit and str(explicit).strip().lower() in SUPPORTED_LANGS:
        return str(explicit).strip().lower()
    global _UI_LANG_CACHE
    if _UI_LANG_CACHE is not None:
        return _UI_LANG_CACHE

    env_lang = os.environ.get("DEFAULT_UI_LANG", "").strip().lower()
    worker_url = os.environ.get("WORKER_URL", "").strip().rstrip("/")
    worker_secret = os.environ.get("WORKER_API_SECRET", "").strip()
    if worker_url and worker_secret:
        try:
            req = urllib.request.Request(
                f"{worker_url}/api/brands/default",
                headers={"X-Worker-Secret": worker_secret, "User-Agent": "MediaLoopOS/6.5.9"},
                method="GET",
            )
            with urllib.request.urlopen(req, timeout=4) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                w_lang = str(data.get("ui_lang") or "").strip().lower()
                if w_lang in SUPPORTED_LANGS:
                    _UI_LANG_CACHE = w_lang
                    return w_lang
        except Exception:
            pass

    _UI_LANG_CACHE = env_lang if env_lang in SUPPORTED_LANGS else "en"
    return _UI_LANG_CACHE


def set_cached_ui_lang(lang: str | None) -> None:
    """Overrides process-wide cached UI language (used in tests or explicit callers)."""
    global _UI_LANG_CACHE
    _UI_LANG_CACHE = _normalize_lang(lang) if lang is not None else None


def lang_label(lang: str | None = None) -> str:
    """Returns the English LLM-facing language name (`English`, `Ukrainian`, or `Russian`)."""
    code = get_ui_lang(lang)
    pack = load_locale(code)
    return str(pack.get("_lang_prompt_name") or "English")


def t(key: str, lang: str | None = None, **kwargs: Any) -> str:
    """Fetches a localized string by key with automatic fallback to `en` and safe formatting."""
    code = get_ui_lang(lang)
    pack = load_locale(code)
    raw = pack.get(key)
    if raw is None:
        raw = load_locale("en").get(key, key)
    text = str(raw)
    if kwargs:
        try:
            return text.format(**kwargs)
        except Exception:
            return text
    return text


def get_all_locale_list(key: str, subkey: str | None = None) -> list[str]:
    """Merges string lists across all supported locales (for multi-language CSV/passport/stopword parsing)."""
    out: list[str] = []
    seen: set[str] = set()
    for code in SUPPORTED_LANGS:
        pack = load_locale(code)
        val = pack.get(key)
        if subkey is not None:
            val = val.get(subkey) if isinstance(val, dict) else None
        if isinstance(val, list):
            for item in val:
                s = str(item or "").strip()
                if s and s.lower() not in seen:
                    seen.add(s.lower())
                    out.append(s)
    return out


def get_all_locale_map(key: str) -> dict[str, str]:
    """Merges string maps across all supported locales (e.g. localized voice gender aliases)."""
    out: dict[str, str] = {}
    for code in SUPPORTED_LANGS:
        pack = load_locale(code)
        val = pack.get(key)
        if isinstance(val, dict):
            for k, v in val.items():
                ks = str(k or "").strip().lower()
                vs = str(v or "").strip()
                if ks and vs:
                    out[ks] = vs
    return out
