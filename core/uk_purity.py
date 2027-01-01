"""Brand-agnostic language purity & custom replacement guard (100% English engine).

Loads brand-specific `wrong -> right` replacement rules and style guidelines from
private Google Drive (`01-BRAND/Language Rules` -> D1 `brands.config_json.language_rules`).
Zero target-language wordlists are hardcoded in this repository.
"""

from __future__ import annotations

import re
from typing import Any


def is_ukrainian_lang(lang: str | None) -> bool:
    s = str(lang or "").strip().lower()
    if not s:
        return False
    return s in ("uk", "ua", "ukr", "uk-ua", "ukrainian") or "ukrainian" in s


def parse_language_rules(raw_text: str) -> tuple[list[dict[str, str]], dict[str, Any]]:
    """Parses `wrong -> right` replacement lines and `key: value` card labels from a brand Language Rules doc."""
    rules: list[dict[str, str]] = []
    card_labels: dict[str, Any] = {}
    seen: set[str] = set()
    label_keys = {
        "cover_cta",
        "swipe_hooks",
        "final_label",
        "save_cta",
        "basis_prefix",
        "fallback_point",
        "fallback_step",
    }
    for raw_line in (raw_text or "").splitlines():
        line = re.sub(r"^\s*[-•*]\s+", "", raw_line).strip()
        if not line or line.startswith("#"):
            continue
        m_rule = re.match(r"^(.+?)\s*(?:->|=>|\u2192)\s*(.+)$", line)
        if m_rule:
            wrong = re.sub(r"^[\*`\"']+|[\*`\"']+$", "", m_rule.group(1)).strip()
            right = re.sub(r"^[\*`\"']+|[\*`\"']+$", "", m_rule.group(2)).strip()
            if wrong and right and len(wrong) >= 2 and wrong.lower() not in seen:
                seen.add(wrong.lower())
                rules.append({"wrong": wrong, "right": right, "note": "brand language rule"})
            continue
        if ":" in line:
            k, v = line.split(":", 1)
            nk = re.sub(r"[\*`]+", "", k).strip().lower()
            nv = v.strip()
            if nk in label_keys and nv:
                if nk == "swipe_hooks":
                    hooks = [h.strip() for h in re.split(r"[|;]", nv) if h.strip()]
                    if hooks:
                        card_labels[nk] = hooks
                else:
                    card_labels[nk] = nv
    return rules, card_labels


def ukrainian_purity_prompt_block(
    lang: str | None,
    rules: list[dict[str, str]] | None = None,
    rules_md: str = "",
) -> str:
    """Returns a 100% English literary-purity instruction block plus any private brand replacement rules."""
    rule_list = [r for r in (rules or []) if isinstance(r, dict) and r.get("wrong") and r.get("right")]
    is_uk = is_ukrainian_lang(lang)
    if not is_uk and not rule_list and not str(rules_md or "").strip():
        return ""

    lines = [
        "",
        "LANGUAGE LITERARY PURITY & STYLE GUARD (MANDATORY — ZERO TOLERANCE):",
    ]
    if is_uk:
        lines.append(
            "- Write EXCLUSIVELY in modern literary Ukrainian (2019 standard orthography), natural live cadence, "
            "consistent direct 2nd-person singular address (gender-neutral; never mix informal and formal address)."
        )
        lines.append(
            "- STRICTLY FORBID foreignisms, Russianisms, surzhyk, syntactic calques, and bureaucratic participles."
        )
    else:
        lines.append(
            f"- Write EXCLUSIVELY in clean, natural, idiomatic {lang or 'target language'} with consistent tone and zero calques."
        )
    if rule_list:
        lines.append("- MANDATORY BRAND REPLACEMENTS (NEVER use the left-hand phrase; replace with the right-hand phrase):")
        for r in rule_list[:45]:
            lines.append(f"  * {r['wrong']} -> {r['right']}")
    lines.append(
        "- Before returning JSON, perform a dedicated final editorial proofread of every title, hook, slide, narration, and caption."
    )
    return "\n".join(lines) + "\n"


def audit_ukrainian_text(
    text: str,
    rules: list[dict[str, str]] | None = None,
) -> list[dict[str, str]]:
    """Scans text against dynamic brand replacement rules (`[{"wrong", "right", "note"}]`)."""
    if not text or not isinstance(text, str) or not rules:
        return []
    findings: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in rules:
        if not isinstance(item, dict):
            continue
        wrong = str(item.get("wrong") or "").strip()
        right = str(item.get("right") or "").strip()
        note = str(item.get("note") or "brand language rule").strip()
        if not (wrong and right):
            continue
        pat = re.compile(rf"(?<!\w){re.escape(wrong)}(?!\w)", re.IGNORECASE | re.UNICODE)
        for match in pat.finditer(text):
            found = match.group(0).strip()
            key = f"{found.lower()}|{right}"
            if key in seen:
                continue
            seen.add(key)
            findings.append({"found": found, "suggestion": right, "note": note})
    return findings


def audit_script_ukrainian(
    script: dict[str, Any] | None,
    lang: str | None,
    rules: list[dict[str, str]] | None = None,
) -> list[dict[str, str]]:
    """Audits all user-facing text fields of a generated script against the brand's language rules."""
    if not isinstance(script, dict) or not rules:
        return []

    fields: list[tuple[str, str]] = []
    for k in (
        "title",
        "hook",
        "t1_closing",
        "telegram_caption",
        "instagram_caption", "tiktok_seo_caption",
        "caption",
        "youtube_title",
        "youtube_description",
        "pitch_summary",
        "viewer_value",
    ):
        val = script.get(k)
        if isinstance(val, str) and val.strip():
            fields.append((k, val))

    for idx, kp in enumerate(script.get("key_points") or [], start=1):
        if isinstance(kp, str) and kp.strip():
            fields.append((f"key_points[{idx}]", kp))

    for idx, beat in enumerate(script.get("beats") or [], start=1):
        if not isinstance(beat, dict):
            continue
        for bk in ("narration", "on_screen_text"):
            val = beat.get(bk)
            if isinstance(val, str) and val.strip():
                fields.append((f"beats[{idx}].{bk}", val))

    for list_key in ("carousel_slides", "slides"):
        for idx, sl in enumerate(script.get(list_key) or [], start=1):
            if not isinstance(sl, dict):
                continue
            for sk in ("headline", "title", "body", "text", "subtext", "cta"):
                val = sl.get(sk)
                if isinstance(val, str) and val.strip():
                    fields.append((f"{list_key}[{idx}].{sk}", val))

    all_findings: list[dict[str, str]] = []
    seen_global: set[str] = set()
    for field_name, text in fields:
        for item in audit_ukrainian_text(text, rules=rules):
            gkey = f"{field_name}|{item['found'].lower()}"
            if gkey in seen_global:
                continue
            seen_global.add(gkey)
            all_findings.append(
                {
                    "field": field_name,
                    "found": item["found"],
                    "suggestion": item["suggestion"],
                    "note": item["note"],
                }
            )
    return all_findings
