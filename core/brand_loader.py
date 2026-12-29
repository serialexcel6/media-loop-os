"""Brand-agnostic Knowledge Layer loader (reads Private Brand Cartridge from Worker D1 API first, fallback to local brands/<slug>/)."""

from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import urllib.error
import urllib.request
from core.http_retry import urlopen_with_retry
from typing import Any

KNOWLEDGE_FILES = (
    "voice.md",
    "audience.md",
    "offer.md",
    "rules.md",
    "formats.md",
    "channels.yaml",
    "compliance.md",
    "reporting.md",
    "design.md",
)


@dataclass(frozen=True)
class BrandKnowledge:
    slug: str
    language: str
    default_voice: str
    files: dict[str, str]
    config: dict[str, Any] | None = None

    @property
    def display_name(self) -> str:
        cfg = self.config or {}
        return str(cfg.get("display_name") or cfg.get("watermark") or self.slug).strip()

    @property
    def language_name(self) -> str:
        cfg = self.config or {}
        return str(cfg.get("language_name") or self.language or "Ukrainian").strip()

    @property
    def niche(self) -> str:
        cfg = self.config or {}
        return str(cfg.get("niche") or "").strip()

    @property
    def editorial_persona(self) -> str:
        cfg = self.config or {}
        return str(cfg.get("editorial_persona") or "").strip()

    @property
    def tone(self) -> str:
        cfg = self.config or {}
        val = str(cfg.get("tone") or "").strip()
        return val or "sharp, grounded, zero clickbait"

    @property
    def hook_style(self) -> str:
        cfg = self.config or {}
        return str(cfg.get("hook_style") or "").strip()

    @property
    def forbidden_topics(self) -> str:
        cfg = self.config or {}
        return str(cfg.get("forbidden_topics") or "").strip()

    @property
    def forbidden_phrases(self) -> str:
        cfg = self.config or {}
        return str(cfg.get("forbidden_phrases") or "").strip()

    @property
    def council_agents(self) -> dict[str, Any]:
        cfg = self.config or {}
        agents = cfg.get("council_agents")
        return agents if isinstance(agents, dict) else {}

    @property
    def council_directives(self) -> list[str]:
        cfg = self.config or {}
        raw = cfg.get("council_directives") or []
        if not isinstance(raw, list):
            return []
        return [str(x).strip() for x in raw if str(x).strip()][:5]

    @property
    def cast(self) -> list[dict[str, Any]]:
        cfg = self.config or {}
        raw = cfg.get("cast") or []
        if not isinstance(raw, list):
            return []
        return [c for c in raw if isinstance(c, dict) and (c.get("name") or c.get("raw"))]

    @property
    def language_rules(self) -> list[dict[str, str]]:
        cfg = self.config or {}
        raw = cfg.get("language_rules") or []
        return [r for r in raw if isinstance(r, dict) and r.get("wrong") and r.get("right")] if isinstance(raw, list) else []

    @property
    def card_labels(self) -> dict[str, Any]:
        cfg = self.config or {}
        raw = cfg.get("card_labels") or {}
        return raw if isinstance(raw, dict) else {}

    @property
    def cast_rules(self) -> list[str]:
        cfg = self.config or {}
        raw = cfg.get("cast_rules") or []
        if not isinstance(raw, list):
            return []
        return [str(x).strip() for x in raw if str(x).strip()]

    def as_prompt_context(self) -> str:
        sections: list[str] = []
        if self.config:
            cfg = self.config
            lines = [
                f"- **Brand:** {cfg.get('display_name', self.slug)} (`{self.slug}`)",
                f"- **Language:** {cfg.get('language_name', self.language)}",
                f"- **Niche:** {cfg.get('niche', '')}",
                f"- **Editorial Persona:** {cfg.get('editorial_persona', '')}",
                f"- **Tone:** {cfg.get('tone', '')}",
                f"- **Hook Style:** {cfg.get('hook_style', '')}",
            ]
            if cfg.get("content_pillars"):
                lines.append("- **Content Pillars:**\n" + "\n".join(f"  - {p}" for p in cfg["content_pillars"]))
            if cfg.get("research_sources"):
                lines.append("- **Research Sources:**\n" + "\n".join(f"  - {s}" for s in cfg["research_sources"]))
            if cfg.get("forbidden_topics"):
                lines.append(f"- **Forbidden Topics:** {cfg['forbidden_topics']}")
            if cfg.get("forbidden_phrases"):
                lines.append(f"- **Forbidden Phrases:** {cfg['forbidden_phrases']}")
            if cfg.get("base_hashtags"):
                lines.append(f"- **Base Hashtags:** {cfg['base_hashtags']}")
            if self.cast:
                cast_lines = []
                for ch in self.cast:
                    cast_lines.append(f"  - {ch.get('raw') or ch.get('name')}")
                lines.append("- **Recurring Cinema Cast (T5 — 01-BRAND/cast/):**\n" + "\n".join(cast_lines))
            if self.cast_rules:
                lines.append("- **Cast & Wardrobe Rules:**\n" + "\n".join(f"  - {r}" for r in self.cast_rules))
            sections.append("### Brand Passport (Private Cartridge)\n" + "\n".join(lines))

        for filename in KNOWLEDGE_FILES:
            content = self.files.get(filename, "").strip()
            if content:
                sections.append(f"### {filename}\n{content}")
        return "\n\n".join(sections)


def _extract_field(text: str, field_name: str, default: str) -> str:
    pattern = rf"\*\*{re.escape(field_name)}:\*\*\s*`?([^`\n(]+)`?"
    match = re.search(pattern, text, flags=re.IGNORECASE)
    if not match:
        return default
    value = match.group(1).strip()
    return value if value and value.upper() != "TBD" else default


def _fetch_brand_from_worker(brand_slug: str) -> dict[str, Any] | None:
    worker_url = os.environ.get("WORKER_URL", "").strip().rstrip("/")
    worker_secret = os.environ.get("WORKER_API_SECRET", "").strip()
    if not (worker_url and worker_secret):
        return None
    req = urllib.request.Request(
        f"{worker_url}/api/brands/{brand_slug}",
        headers={
            "X-Worker-Secret": worker_secret,
            "User-Agent": "MediaLoopOS/3.1",
        },
        method="GET",
    )
    try:
        with urlopen_with_retry(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            brand = data.get("brand")
            if isinstance(brand, dict) and brand.get("is_synced"):
                return brand
    except Exception as exc:
        print(f"[brand_loader] Worker D1 lookup skipped ({exc}); using local fallback if present.", flush=True)
    return None


def load_brand(repo_root: Path, brand_slug: str, *, offline: bool = False) -> BrandKnowledge:
    # 1. Primary: Private Brand Cartridge from Cloudflare D1 via Worker API (~150ms)
    remote = None if offline else _fetch_brand_from_worker(brand_slug)
    if remote:
        cfg = remote.get("raw_config") or {}
        files = {k: "" for k in KNOWLEDGE_FILES}
        if remote.get("design_md"):
            files["design.md"] = str(remote["design_md"])
        return BrandKnowledge(
            slug=brand_slug,
            language=str(remote.get("language") or cfg.get("language") or "en"),
            default_voice=str(remote.get("default_voice") or cfg.get("default_voice") or "Algenib"),
            files=files,
            config={
                "display_name": remote.get("display_name", brand_slug),
                "language_name": remote.get("language_name", remote.get("language", "en")),
                "niche": remote.get("niche", ""),
                "editorial_persona": remote.get("editorial_persona", ""),
                "tone": remote.get("tone", ""),
                "hook_style": remote.get("hook_style", ""),
                "content_pillars": remote.get("content_pillars", []),
                "research_sources": remote.get("research_sources", []),
                "council_agents": remote.get("council_agents") or cfg.get("council_agents") or {},
                "council_directives": remote.get("council_directives") or [],
                "forbidden_topics": remote.get("forbidden_topics", ""),
                "forbidden_phrases": remote.get("forbidden_phrases", ""),
                "base_hashtags": cfg.get("base_hashtags", ""),
                "cast": remote.get("cast") or cfg.get("cast") or [],
                "cast_rules": remote.get("cast_rules") or cfg.get("cast_rules") or [],
                "language_rules": remote.get("language_rules") or cfg.get("language_rules") or [],
                "card_labels": remote.get("card_labels") or cfg.get("card_labels") or {},
            },
        )

    # 2. Fallback: Local brands/<slug>/ folder (if running offline or before first /sync_brands)
    brand_dir = repo_root / "brands" / brand_slug
    if not brand_dir.is_dir():
        brand_dir = repo_root / "brands" / "_template"
    files: dict[str, str] = {}
    for filename in KNOWLEDGE_FILES:
        file_path = brand_dir / filename
        if file_path.is_file():
            files[filename] = file_path.read_text(encoding="utf-8")
        else:
            files[filename] = ""

    voice_md = files.get("voice.md", "")
    language = _extract_field(voice_md, "Content Language", "uk" if brand_slug.endswith("-uk") else "en")
    default_voice = _extract_field(voice_md, "Voice ID", "Algenib")
    if default_voice == "Charon":
        default_voice = "Algenib"

    return BrandKnowledge(
        slug=brand_slug,
        language=language,
        default_voice=default_voice,
        files=files,
        config=None,
    )
