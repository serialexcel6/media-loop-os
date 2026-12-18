"""Brand-agnostic Knowledge Layer loader (reads brands/<slug>/)."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import re

KNOWLEDGE_FILES = (
    "voice.md",
    "audience.md",
    "offer.md",
    "rules.md",
    "formats.md",
    "channels.yaml",
    "compliance.md",
    "reporting.md",
)


@dataclass(frozen=True)
class BrandKnowledge:
    slug: str
    language: str
    default_voice: str
    files: dict[str, str]

    def as_prompt_context(self) -> str:
        sections: list[str] = []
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


def load_brand(repo_root: Path, brand_slug: str) -> BrandKnowledge:
    brand_dir = repo_root / "brands" / brand_slug
    if not brand_dir.is_dir():
        raise FileNotFoundError(f"Brand directory not found: {brand_dir}")

    files: dict[str, str] = {}
    for filename in KNOWLEDGE_FILES:
        file_path = brand_dir / filename
        if file_path.is_file():
            files[filename] = file_path.read_text(encoding="utf-8")
        else:
            files[filename] = ""

    voice_md = files.get("voice.md", "")
    language = _extract_field(voice_md, "Content Language", "uk")
    default_voice = _extract_field(voice_md, "Voice ID", "Charon")

    return BrandKnowledge(
        slug=brand_slug,
        language=language,
        default_voice=default_voice,
        files=files,
    )
