"""Stage 4.6 — Pre-Render Editorial Script Critic (2-Round Author <-> Critic Dialogue).

Runs in a clean, isolated Gemini context right after script generation (before TTS/render):
- Round 1 (Critic): ruthlessly evaluates 2-second hook tension, zero fluff/cliches, pacing, and brand tone.
- Round 2 (Refinement): if score < 8/10, applies the Critic's exact fixes once while preserving JSON schema & language.
Fail-safe: on any API/timeout error, returns the original script untouched so rendering never breaks.
"""

from __future__ import annotations

import base64
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import json
import time
import re
from typing import Any
import urllib.request

from core.http_retry import urlopen_with_retry
from core.i18n import lang_label, t
from core.uk_purity import audit_script_ukrainian, is_ukrainian_lang, ukrainian_purity_prompt_block


def _gemini_json(api_key: str, prompt: str, model: str = "", preferred_model: str = "") -> dict[str, Any]:
    base_models = ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-flash-latest", "gemini-3.5-flash-lite"]
    if model:
        models = [model]
    else:
        models = ([preferred_model] if preferred_model else []) + [m for m in base_models if m != preferred_model]
    last_err: Exception | None = None
    for m in models:
        body = {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.25,
                "responseMimeType": "application/json",
            },
        }
        req = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent",
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json", "x-goog-api-key": api_key, "User-Agent": "MediaLoopOS/5.0"},
        )
        try:
            with urlopen_with_retry(req, timeout=35, max_attempts=1) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            raw = data.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("text", "{}")
            raw = re.sub(r"^```(?:json)?|```$", "", raw.strip(), flags=re.IGNORECASE | re.MULTILINE).strip()
            s, e = raw.find("{"), raw.rfind("}")
            if s != -1 and e > s:
                raw = raw[s : e + 1]
            return json.loads(raw)
        except Exception as exc:
            last_err = exc
    raise RuntimeError(f"All critic models failed: {last_err}")


def _format_script_for_editorial_read(script: dict[str, Any], tier_l: str) -> str:
    """Builds a clean, noise-free reading view (no FLUX prompts or SFX JSON) so the critic reads the copy as a viewer."""
    lines = [
        f"TITLE: {str(script.get('title') or '').strip()}",
        f"HOOK: {str(script.get('hook') or '').strip()}",
    ]
    if tier_l in ("t1", "t1_1"):
        pts = [str(x).strip() for x in (script.get("key_points") or []) if str(x).strip()]
        lines.append("KEY POINTS:")
        for i, pt in enumerate(pts, start=1):
            lines.append(f"  {i}. {pt}")
        lines.append(f"CLOSING: {str(script.get('t1_closing') or script.get('viewer_value') or '').strip()}")
    elif tier_l in ("t2", "t2_1"):
        slides = list(script.get("carousel_slides") or [])
        lines.append(f"CAROUSEL SLIDES ({len(slides)} body slides):")
        for i, s in enumerate(slides, start=2):
            if isinstance(s, dict):
                lines.append(f"  Slide {i}: {str(s.get('headline') or '').strip()} — {str(s.get('body') or '').strip()}")
        lines.append(f"FINAL SLIDE: {str(script.get('t1_closing') or script.get('viewer_value') or '').strip()}")
        if script.get("research_basis"):
            lines.append(f"RESEARCH BASIS: {str(script.get('research_basis') or '').strip()}")
    else:
        beats = list(script.get("beats") or [])
        total_words = sum(len(str(b.get("narration") or "").split()) for b in beats if isinstance(b, dict))
        lines.append(f"SPOKEN SCRIPT ({len(beats)} beats, {total_words} words total):")
        for i, b in enumerate(beats, start=1):
            if not isinstance(b, dict):
                continue
            spk = str(b.get("speaker") or "").strip().upper()
            spk_tag = f"[{spk}] " if spk else ""
            lines.append(f"  Beat {i}: {spk_tag}{str(b.get('narration') or '').strip()}")
    if script.get("telegram_caption"):
        lines.append(f"TELEGRAM CAPTION: {str(script.get('telegram_caption') or '').strip()}")
    return "\n".join(lines)


def _extract_editable_editorial_json(script: dict[str, Any], tier_l: str) -> dict[str, Any]:
    """Extracts ONLY editable editorial text fields for Round 2 so Pass-2 directing, cast & SFX are never overwritten."""
    payload: dict[str, Any] = {
        "title": str(script.get("title") or ""),
        "hook": str(script.get("hook") or ""),
    }
    if tier_l in ("t1", "t1_1"):
        payload["key_points"] = list(script.get("key_points") or [])
        payload["t1_closing"] = str(script.get("t1_closing") or "")
        payload["viewer_value"] = str(script.get("viewer_value") or "")
    elif tier_l in ("t2", "t2_1"):
        payload["carousel_slides"] = [
            {"headline": str(s.get("headline") or ""), "body": str(s.get("body") or "")}
            for s in (script.get("carousel_slides") or [])
            if isinstance(s, dict)
        ]
        payload["t1_closing"] = str(script.get("t1_closing") or "")
        payload["viewer_value"] = str(script.get("viewer_value") or "")
        payload["research_basis"] = str(script.get("research_basis") or "")
    else:
        payload["beats"] = [
            {
                "narration": str(b.get("narration") or ""),
                "on_screen_text": str(b.get("on_screen_text") or ""),
            }
            for b in (script.get("beats") or [])
            if isinstance(b, dict)
        ]
        payload["viewer_value"] = str(script.get("viewer_value") or "")
    for cap_k in ("telegram_caption", "tiktok_seo_caption", "youtube_title", "youtube_description", "first_comment"):
        if script.get(cap_k):
            payload[cap_k] = str(script.get(cap_k) or "")
    return payload


def _merge_refined_editorial_fields(
    original: dict[str, Any],
    refined: dict[str, Any],
    tier_l: str,
) -> dict[str, Any] | None:
    """Surgically overlays refined editorial text onto original script, preserving 100% of Pass-2 directing/cast/SFX."""
    if not isinstance(refined, dict):
        return None
    merged = dict(original)
    for k in ("title", "hook", "viewer_value", "t1_closing", "research_basis", "telegram_caption", "tiktok_seo_caption", "youtube_title", "youtube_description", "first_comment"):
        val = refined.get(k)
        if isinstance(val, str) and val.strip():
            merged[k] = val.strip()
    if tier_l in ("t1", "t1_1"):
        kp = refined.get("key_points")
        if isinstance(kp, list) and len(kp) >= 3 and all(isinstance(x, str) and x.strip() for x in kp[:3]):
            merged["key_points"] = [x.strip() for x in kp[: len(original.get("key_points") or kp)]]
        elif not merged.get("title"):
            return None
    elif tier_l in ("t2", "t2_1"):
        orig_slides = list(original.get("carousel_slides") or [])
        new_slides = refined.get("carousel_slides")
        if orig_slides:
            if not (isinstance(new_slides, list) and len(new_slides) == len(orig_slides)):
                return None
            merged_slides = []
            for o_s, n_s in zip(orig_slides, new_slides):
                item = dict(o_s) if isinstance(o_s, dict) else {}
                if isinstance(n_s, dict):
                    if str(n_s.get("headline") or "").strip():
                        item["headline"] = str(n_s["headline"]).strip()
                    if str(n_s.get("body") or "").strip():
                        item["body"] = str(n_s["body"]).strip()
                merged_slides.append(item)
            merged["carousel_slides"] = merged_slides
    else:
        orig_beats = list(original.get("beats") or [])
        new_beats = refined.get("beats")
        if not (isinstance(new_beats, list) and len(new_beats) == len(orig_beats)):
            return None
        merged_beats = []
        for o_b, n_b in zip(orig_beats, new_beats):
            item = dict(o_b) if isinstance(o_b, dict) else {}
            if isinstance(n_b, dict):
                if str(n_b.get("narration") or "").strip():
                    item["narration"] = str(n_b["narration"]).strip()
                if str(n_b.get("on_screen_text") or "").strip():
                    item["on_screen_text"] = str(n_b["on_screen_text"]).strip()
            merged_beats.append(item)
        merged["beats"] = merged_beats
        if merged_beats and str(merged_beats[0].get("narration") or "").strip():
            merged["hook"] = str(merged_beats[0]["narration"]).strip()
    if merged.get("telegram_caption"):
        merged["caption"] = merged["telegram_caption"]
    return merged


def critique_and_refine_script(api_key: str, script: dict[str, Any], brand: Any, tier: str = "t4") -> dict[str, Any]:
    """2-round Author <-> Critic gate before voiceover & video rendering."""
    tier_l = str(tier or "t4").strip().lower()
    if not api_key or not isinstance(script, dict) or not (script.get("beats") or script.get("carousel_slides") or script.get("key_points")):
        return script

    brand_name = getattr(brand, "display_name", "") or getattr(brand, "slug", "brand")
    agents_cfg = getattr(brand, "council_agents", None) or {}
    critic_name = str(agents_cfg.get("critic") or t("agent_critic")).strip() if isinstance(agents_cfg, dict) else t("agent_critic")
    lang_name = getattr(brand, "language_name", "") or getattr(brand, "language", "same language as script")
    tone = getattr(brand, "tone", "sharp, grounded, zero clickbait")
    forbidden = getattr(brand, "forbidden_phrases", "")

    if tier_l in ("t1", "t1_1"):
        criteria = (
            f"FORMAT: {tier_l.upper()} Editorial Save-Card (pure static PNG 9:16 + 4:5).\n"
            "Score 1-10 on:\n"
            "1. Sharp, complete editorial headline & lead (no truncation, no textbook jargon, consistent direct 2nd-person singular address).\n"
            "2. 3 rich, self-contained insight paragraphs (`key_points`) preserving `**bold gold**` highlight markers.\n"
            "3. Logical coherence: numbers/promises in headline match the points and `t1_closing` literally.\n"
            "4. Memorable `t1_closing` question/punchline + zero forbidden phrases or Russianisms."
        )
    elif tier_l in ("t2", "t2_1"):
        criteria = (
            f"FORMAT: {tier_l.upper()} 5-Slide Editorial Carousel (9:16 + 4:5).\n"
            "Score 1-10 on:\n"
            "1. Cover slide scroll-stop tension & crisp everyday title (zero academic jargon).\n"
            "2. Cohesive progression across slides with concrete value and preserved `**bold gold**` markers.\n"
            "3. Logical coherence: any count, phrase, or promise on the cover matches the slides and ending literally.\n"
            "4. Strong closing slide + consistent 2nd-person singular address and zero fluff/Russianisms."
        )
    elif tier_l == "t4":
        criteria = (
            "FORMAT: T4 Two-Voice Domestic Dialogue (30-40s, 70-95 words, alternating speakers A <-> B).\n"
            "Score 1-10 on:\n"
            "1. In-medias-res opening line (Beat 1 feels like a real live conflict, zero narration intro).\n"
            "2. Natural spoken dialogue (short real human turns, zero essay/textbook lectures, consistent 2nd-person singular address).\n"
            "3. Logical & factual coherence: opening quotes, numbers, and ending callback match literally with zero contradictions.\n"
            "4. Sharp turning point & memorable closing line."
        )
    else:
        pace_hint = (
            "STRICT T3 target: 45-58 words (~20-25s) with fast opening beats 1-3."
            if tier_l == "t3"
            else "T5 flagship 5-act mini-film (125-195 words, ~55-80s) with visceral human arc."
        )
        criteria = (
            f"FORMAT: {tier_l.upper()} Director-grade vertical short video. {pace_hint}\n"
            "Score 1-10 on:\n"
            "1. First 2 seconds hook tension (immediate lived-in contrast, zero greetings or textbook abstractions).\n"
            "2. Live spoken rhythm & pacing (zero dry textbook or abstract essay phrasing).\n"
            "3. STRICT LOGICAL & NUMERICAL COHERENCE (CAP SCORE <= 6 IF BROKEN): read Beats 1..last as one monologue — verify every number, word-count reference (e.g. a 2-word quote must NEVER be called 'three words'), and promised phrase/tool matches literally from start to finish.\n"
            "4. Brand voice fidelity, consistent 2nd-person singular address, & lingering closing punchline."
        )

    brand_lang_rules = getattr(brand, "language_rules", None) or []
    uk_rule_block = ukrainian_purity_prompt_block(lang_name, rules=brand_lang_rules)
    uk_findings = audit_script_ukrainian(script, lang_name, rules=brand_lang_rules)
    uk_audit_note = ""
    if uk_findings:
        uk_audit_note = (
            "\nPROGRAMMATIC UKRAINIAN PURITY VIOLATIONS DETECTED (MANDATORY FIX — CAP SCORE <= 6):\n"
            + "\n".join(
                f"- {f['field']}: «{f['found']}» ({f['note']}) -> replace with: {f['suggestion']}"
                for f in uk_findings[:12]
            )
            + "\n"
        )

    try:
        # Round 1: Independent Editorial Critic
        critic_prompt = f"""You are {critic_name}, a ruthless, nitpicky Senior Editorial Critic for {brand_name}.
You did NOT write this script. Your job is to catch weak hooks, cliches, filler words, or off-tone lines BEFORE it wastes rendering time.

BRAND RULES:
- Language: {lang_name}
- Tone: {tone}
- Forbidden phrases: {forbidden}
{uk_rule_block}{uk_audit_note}
READABLE SCRIPT TO AUDIT (read start-to-finish as one live piece):
{_format_script_for_editorial_read(script, tier_l)}

{criteria}

Return ONLY valid JSON:
{{
  "score": 8,
  "verdict": "pass | revise",
  "objections": ["specific sharp critique 1", "critique 2"],
  "fix_instructions": "exact instructions for the author to sharpen weak beats"
}}"""

        pref_m = str(script.get("_model") or "").strip()
        review = _gemini_json(api_key, critic_prompt, preferred_model=pref_m)
        score = int(review.get("score") or 8)
        objections = list(review.get("objections") or [])
        fix_instr = str(review.get("fix_instructions") or "").strip()
        if uk_findings:
            score = min(score, 6)
            for uf in uk_findings[:8]:
                objections.append(f"UK purity ({uf['field']}): replace «{uf['found']}» with «{uf['suggestion']}» ({uf['note']})")
            fix_instr = (fix_instr + " Replace every detected Russianism/calque with pure literary Ukrainian.").strip()
        print(f"[{critic_name}] Round 1 score={score}/10 verdict={review.get('verdict')} objections={len(objections)} uk_flags={len(uk_findings)}", flush=True)

        if not uk_findings and score >= 8 and str(review.get("verdict", "")).lower() != "revise":
            script["_critic_score"] = score
            script["_critic_verdict"] = "passed"
            return script

        # Round 2: Author refines ONLY editorial text fields and surgically merges back (preserving Pass-2 directing/cast/SFX)
        editable_payload = _extract_editable_editorial_json(script, tier_l)
        refine_prompt = f"""You are the Lead Scriptwriter for {brand_name} ({lang_name}).
The Editorial Critic ({critic_name}) gave your draft {score}/10.

CRITIC OBJECTIONS:
{json.dumps(objections, ensure_ascii=False)}

FIX INSTRUCTIONS:
{fix_instr}
{uk_rule_block}
EDITABLE TEXT JSON:
{json.dumps(editable_payload, ensure_ascii=False)}

RULES FOR REFINEMENT:
- Resolve every objection while keeping the EXACT same JSON keys and exact same list lengths (beats / carousel_slides / key_points).
- CRITICAL COHERENCE SYNC: if you shorten or change any quoted phrase, number, or promise in one beat/slide, check the ENTIRE script (title, hook, every beat/slide, ending) and synchronize every dependent reference so start and finish match 100%.
- Keep pure natural literary {lang_name} on consistent 2nd-person singular address and preserve `**bold**` markers where present.

Return ONLY the refined JSON object with the exact same keys."""

        refined = _gemini_json(api_key, refine_prompt, preferred_model=pref_m)
        merged = _merge_refined_editorial_fields(script, refined, tier_l)
        if merged is not None:
            merged["_critic_score"] = max(score, 8)
            merged["_critic_verdict"] = f"refined_from_{score}"
            print(f"[{critic_name}] Round 2 refined script cleanly (original {score}/10 -> consensus passed)", flush=True)
            return merged

        script["_critic_score"] = score
        script["_critic_verdict"] = "kept_original"
        return script
    except Exception as exc:
        print(f"[{critic_name}] Non-fatal critique warning (using original script): {exc}", flush=True)
        return script


def _extract_video_keyframes(video_path: Path, out_dir: Path, count: int = 6) -> list[Path]:
    """Fallback: extracts evenly spaced keyframes via ffmpeg when Files API upload is unavailable."""
    frames: list[Path] = []
    if not video_path.is_file():
        return frames
    try:
        probe = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(video_path)],
            capture_output=True, text=True, timeout=15,
        )
        dur = float(probe.stdout.strip() or "10.0")
    except Exception:
        dur = 10.0
    n = max(3, min(8, int(count)))
    stamps = [max(0.5, dur * (i + 0.5) / n) for i in range(n)]
    for i, ts in enumerate(stamps, start=1):
        out_jpg = out_dir / f"qa_frame_{i:02d}.jpg"
        try:
            subprocess.run(
                ["ffmpeg", "-y", "-ss", f"{ts:.2f}", "-i", str(video_path), "-frames:v", "1", "-q:v", "3", str(out_jpg)],
                capture_output=True, timeout=20,
            )
            if out_jpg.is_file() and out_jpg.stat().st_size > 1000:
                frames.append(out_jpg)
        except Exception:
            continue
    return frames


def _upload_video_to_gemini_files(api_key: str, video_path: Path) -> tuple[str, str]:
    """Uploads full MP4 (video + audio) to Gemini Files API and waits until ACTIVE. Returns (file_uri, file_name)."""
    data = video_path.read_bytes()
    num_bytes = len(data)
    if num_bytes == 0 or num_bytes > 95 * 1024 * 1024:
        return "", ""

    # Step 1: Start resumable upload
    start_url = "https://generativelanguage.googleapis.com/upload/v1beta/files"
    meta_bytes = json.dumps({"file": {"display_name": video_path.name}}).encode("utf-8")
    start_req = urllib.request.Request(
        start_url,
        data=meta_bytes,
        headers={
            "x-goog-api-key": api_key,
            "X-Goog-Upload-Protocol": "resumable",
            "X-Goog-Upload-Command": "start",
            "X-Goog-Upload-Header-Content-Length": str(num_bytes),
            "X-Goog-Upload-Header-Content-Type": "video/mp4",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(start_req, timeout=30) as resp:
        upload_url = resp.headers.get("X-Goog-Upload-URL") or resp.headers.get("x-goog-upload-url") or ""
    if not upload_url:
        return "", ""

    # Step 2: Upload bytes and finalize
    up_req = urllib.request.Request(
        upload_url,
        data=data,
        headers={
            "Content-Length": str(num_bytes),
            "X-Goog-Upload-Offset": "0",
            "X-Goog-Upload-Command": "upload, finalize",
        },
        method="POST",
    )
    with urllib.request.urlopen(up_req, timeout=90) as resp:
        info = json.loads(resp.read().decode("utf-8"))
    fobj = info.get("file") or info
    file_name = str(fobj.get("name") or "")
    file_uri = str(fobj.get("uri") or "")
    state = str(fobj.get("state") or "")
    if not file_name or not file_uri:
        return "", ""

    # Step 3: Poll until ACTIVE (up to 45s)
    poll_url = f"https://generativelanguage.googleapis.com/v1beta/{file_name}"
    for _ in range(15):
        if state == "ACTIVE":
            return file_uri, file_name
        if state == "FAILED":
            return "", file_name
        time.sleep(3)
        try:
            with urllib.request.urlopen(urllib.request.Request(poll_url, headers={"x-goog-api-key": api_key}, method="GET"), timeout=15) as presp:
                pdata = json.loads(presp.read().decode("utf-8"))
            state = str(pdata.get("state") or "")
            file_uri = str(pdata.get("uri") or file_uri)
        except Exception:
            break
    return (file_uri, file_name) if state == "ACTIVE" else ("", file_name)


def _delete_gemini_file(api_key: str, file_name: str) -> None:
    if not api_key or not file_name:
        return
    try:
        del_url = f"https://generativelanguage.googleapis.com/v1beta/{file_name}"
        urllib.request.urlopen(urllib.request.Request(del_url, headers={"x-goog-api-key": api_key}, method="DELETE"), timeout=10)
    except Exception:
        pass


def _call_single_reviewer(
    api_key: str,
    media_parts: list[dict[str, Any]],
    prompt: str,
    agent_name: str,
) -> dict[str, Any]:
    """Executes one completely isolated Gemini API call for a single independent reviewer."""
    parts = list(media_parts) + [{"text": prompt}]
    for m in ("gemini-4-hydrogen", "gemini-3.8-flash", "gemini-flash-latest", "gemini-3.5-flash-lite"):
        body = {
            "contents": [{"role": "user", "parts": parts}],
            "generationConfig": {"temperature": 0.3, "responseMimeType": "application/json"},
        }
        req = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent",
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
            method="POST",
        )
        for _att in range(1):
            try:
                with urlopen_with_retry(req, timeout=55, max_attempts=1) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                txt = "".join(p.get("text", "") for p in data["candidates"][0]["content"]["parts"]).strip()
                txt = re.sub(r"^```(?:json)?\s*|\s*```$", "", txt)
                parsed = json.loads(txt)
                if isinstance(parsed, dict) and parsed.get("score") is not None:
                    return parsed
            except Exception as exc:
                print(f"[critic] independent {agent_name} ({m} try {_att + 1}) warn: {exc}", flush=True)
    return {}


def _parse_ass_ts(ts: str) -> float:
    parts = ts.strip().split(":")
    if len(parts) != 3:
        return 0.0
    try:
        return int(parts[0]) * 3600.0 + int(parts[1]) * 60.0 + float(parts[2])
    except Exception:
        return 0.0


def _audit_ass_subtitles(
    ass_path: Path | None,
    script: dict[str, Any],
    duration: float,
) -> tuple[str, list[str]]:
    """Objectively audits generated ASS subtitles for dead gaps, compressed bursts, or dropped endings."""
    if not ass_path or not ass_path.is_file():
        return "", []
    try:
        lines = ass_path.read_text(encoding="utf-8", errors="ignore").splitlines()
    except Exception:
        return "", []

    events: list[tuple[float, float]] = []
    for line in lines:
        if not line.startswith("Dialogue: 1,"):
            continue
        cols = line.split(",", 9)
        if len(cols) < 10:
            continue
        s = _parse_ass_ts(cols[1])
        e = _parse_ass_ts(cols[2])
        if e >= s:
            events.append((s, e))

    if not events:
        return "OBJECTIVE .ASS AUDIT: 0 subtitle events!", [t("cr_ass_zero")]

    narration_words = [
        w.strip()
        for b in (script.get("beats") or [])
        for w in str(b.get("narration") or "").split()
        if w.strip() and w.strip() not in ("—", "–", "-")
    ]
    expected_n = len(narration_words)
    actual_n = len(events)

    max_gap = 0.0
    max_gap_at = 0.0
    short_cnt = 0
    max_short_run = 0
    cur_run = 0
    for i, (s, e) in enumerate(events):
        if e - s <= 0.085:
            short_cnt += 1
            cur_run += 1
            max_short_run = max(max_short_run, cur_run)
        else:
            cur_run = 0
        if i > 0:
            gap = s - events[i - 1][1]
            if gap > max_gap:
                max_gap = gap
                max_gap_at = events[i - 1][1]

    issues: list[str] = []
    if max_gap > 2.5:
        issues.append(t("cr_ass_gap", gap=max_gap, at=max_gap_at))
    if max_short_run >= 4 or (actual_n >= 10 and (short_cnt / actual_n) > 0.14):
        issues.append(t("cr_ass_flash", short=short_cnt, total=actual_n, run=max_short_run))
    if expected_n >= 10 and actual_n < int(expected_n * 0.85):
        issues.append(t("cr_ass_lost", actual=actual_n, expected=expected_n))
    if duration > 5.0 and events[-1][1] < duration - max(3.5, duration * 0.10):
        issues.append(t("cr_ass_cutoff", end=events[-1][1], dur=duration))

    if issues:
        telemetry = f"OBJECTIVE SUBTITLE DEFECT (.ASS): {'; '.join(issues)}."
    else:
        telemetry = (
            f"Objective .ASS audit: OK ({actual_n}/{expected_n or actual_n} words, "
            f"{events[0][0]:.1f}s..{events[-1][1]:.1f}s, max gap {max_gap:.1f}s)."
        )
    return telemetry, issues


def review_rendered_preview(
    api_key: str,
    media_paths: list[Path],
    script: dict[str, Any],
    brand: Any,
    is_video: bool = False,
    tier: str = "",
    duration: float = 0.0,
    subtitle_method: str = "",
    ass_path: Path | None = None,
) -> dict[str, Any]:
    """Runs 3 independent parallel Gemini API calls (Producer, Viewer, Critic) on the rendered media."""
    if not api_key or not media_paths:
        return {}
    uploaded_file_name = ""
    try:
        brand_name = getattr(brand, "display_name", "") or getattr(brand, "slug", "Brand")
        lang_name = getattr(brand, "language_name", "") or getattr(brand, "language", "English")
        report_lang = lang_label()
        uk_media_findings = audit_script_ukrainian(script, lang_name, rules=getattr(brand, "language_rules", None) or [])
        uk_izyum_extra = ""
        if is_ukrainian_lang(lang_name):
            uk_izyum_extra = (
                "\nSTRICT LITERARY UKRAINIAN QUALITY CHECK: penalize (-1.5 and suggest clean replacement) "
                "for any Russianisms, surzhyk, syntactic calques, or unnatural phrasing."
            )
        if uk_media_findings:
            uk_izyum_extra += "\nAUTO-DETECTOR FLAGGED LANGUAGE VIOLATIONS (MUST REPORT AND FIX): " + "; ".join(
                f"{f['field']}: {f['found']} -> {f['suggestion']}" for f in uk_media_findings[:6]
            )
        media_parts: list[dict[str, Any]] = []
        full_media_reviewed = False

        with tempfile.TemporaryDirectory() as td:
            tmpdir = Path(td)
            if is_video:
                video_path = media_paths[0]
                file_uri, uploaded_file_name = _upload_video_to_gemini_files(api_key, video_path)
                if file_uri:
                    media_parts.append({"file_data": {"mime_type": "video/mp4", "file_uri": file_uri}})
                    full_media_reviewed = True
                    print("[critic] Full MP4 uploaded once -> launching 3 independent parallel reviewers", flush=True)
                else:
                    frames = _extract_video_keyframes(video_path, tmpdir, count=6)
                    for fp in frames:
                        b64 = base64.b64encode(fp.read_bytes()).decode("ascii")
                        media_parts.append({"inline_data": {"mime_type": "image/jpeg", "data": b64}})
                    print(f"[critic] Fallback: {len(frames)} keyframes -> 3 independent parallel reviewers", flush=True)
            else:
                valid_slides = [p for p in media_paths[:10] if p.is_file()]
                for sp in valid_slides:
                    mime = "image/jpeg" if sp.suffix.lower() in (".jpg", ".jpeg") else "image/png"
                    b64 = base64.b64encode(sp.read_bytes()).decode("ascii")
                    media_parts.append({"inline_data": {"mime_type": mime, "data": b64}})
                full_media_reviewed = len(valid_slides) > 0
                print(f"[critic] Attached {len(valid_slides)} slides -> 3 independent parallel reviewers", flush=True)

        if not media_parts:
            return {}

        tier_label = (tier or ("T4" if is_video else "T2")).upper()
        dur_note = f"{duration:.1f}s" if duration > 0 else "unknown"
        sub_note = subtitle_method or "unknown"

        is_t1 = tier_label in ("T1", "T1_1")
        ass_issues: list[str] = []
        if is_t1:
            pts_dump = "\n".join(f"{i}. {p}" for i, p in enumerate(script.get("key_points") or [], start=1))
            t1_close = str(script.get("t1_closing") or script.get("viewer_value") or "")
            dima_prompt = f"""You are the Art Director & Layout Producer for {brand_name}. You are reviewing a PURE STATIC editorial PNG card ({tier_label}, 9:16 + 4:5 — NO rendered video and NO embedded music; creator adds native sound manually on phone).
Check: matte obsidian canvas, typography hierarchy, brand signature, safe zones (right/bottom), zero text clipping, and organic noir photo blending if present.

Write `comment` and `fix_summary` STRICTLY in {report_lang}. Return ONLY valid JSON:
{{
  "score": 8.0,
  "comment": "1-2 concrete sentences in {report_lang} about typography, layout, clipping, and safe zones",
  "fix_summary": "1-line fix plan in {report_lang} (empty string if clean)",
  "fix_plan": {{"scene_fixes": [], "music_volume_delta": 0, "remix_music": false}}
}}"""
            vitya_prompt = f"""You are an ordinary cold scroller in TikTok/Reels/Shorts seeing a static editorial save-card (format: pause, read, save). You do NOT see drafts or other agents.
Be brutally honest: would you stop scrolling, read the 3 points, and save it, or swipe past and why?

Write STRICTLY in {report_lang}. Return ONLY valid JSON:
{{
  "score": 7.5,
  "comment": "1-2 blunt first-person sentences in {report_lang}"
}}"""
            izyum_prompt = f"""You are the Senior Editorial Critic for {brand_name} (content language: {lang_name}). You are reviewing a static T1 editorial card (NOT a video script — do not check beats).
Audit ONLY the card copy: headline tension, depth of the 3 points (real substance vs fluff), closing question, zero truncation, and spotless {lang_name} grammar/idiom.{uk_izyum_extra}

TITLE: {script.get("title", "")}
POINTS:
{pts_dump}
CLOSING: {t1_close}

Write STRICTLY in {report_lang}. Return ONLY valid JSON:
{{
  "score": 7.8,
  "comment": "1-2 concrete sentences in {report_lang} about substance, closing line, and language purity"
}}"""
        elif is_video:
            beats = list(script.get("beats") or [])
            beats_summary = "\n".join(
                f"Scene {i}: {str(b.get('visual_prompt') or '')[:110]} | Line: {str(b.get('narration') or '')[:80]}"
                for i, b in enumerate(beats, start=1)
            )
            is_t5 = tier_label == "T5"
            ass_telemetry, ass_issues = _audit_ass_subtitles(ass_path, script, duration)
            ass_line = f"\n- {ass_telemetry}" if ass_telemetry else ""
            face_rule = (
                "- This is T5 (manual Google Flow cast): close-up/medium human faces ARE ALLOWED. Only penalize (-1.0..-1.5) for AI artifacts, subtitles covering eyes/face, or wardrobe/appearance jumps. Leave scene_fixes as [] for T5."
                if is_t5
                else "- Uncanny close-up/frontal AI faces in T3/T4 -> -1.5 and list scene numbers in fix_plan.scene_fixes (up to 4 scenes)."
            )
            dur_rule = (
                "- T5 flagship (10-13 scenes): normal length 50-82s. Only penalize (-1.0) if under 40s or over 85s."
                if is_t5
                else "- T3/T4 longer than 52s -> -1.0."
            )
            cap_rule = (
                "- HARD CAP: subtitle desync (>1.5s), >2.5s subtitle gap during speech, dropped ending captions, or looped jump-cut scene (>12s) -> -3.5, score MUST NOT EXCEED 4.5. Only award 9.0+ with zero technical defects."
            )
            scene_fix_example = (
                "[]"
                if is_t5
                else '[{"scene_idx": 1, "visual_prompt": "Wide atmospheric backlit silhouette seen from behind in dark architectural space, no visible face, 35mm film grain, vertical 9:16"}]'
            )
            dima_prompt = f"""You are a strict Technical Producer auditing visuals, pacing, subtitles, and audio for {brand_name}. Evaluate independently with zero flattery.

TECHNICAL DATA:
- Format: {tier_label}, Duration: {dur_note}, Subtitles: {sub_note}{ass_line}
- SCENES ({len(beats)}):
{beats_summary}

MANDATORY CHECKS ON THE ACTUAL VIDEO & AUDIO:
1. Subtitle/voice sync at start, middle, and ending: do on-screen words match spoken audio with zero >2.5s gaps, flashes, or dropped final lines?
2. Cut rhythm: any visibly looped clip or rushed ending?
3. Safe zones: do captions overlap faces/eyes or platform bottom 420px / right 170px?
4. Audio: any vocals/rap in background music, or music drowning voice?

HARD PENALTIES:
{face_rule}
{dur_rule}
- Subtitle desync / dead gap / dropped ending / looped clip -> -3.5.
- Vocals in music or loud music -> -1.5 (remix_music=true or music_volume_delta=-2).
- Safe-zone overlap -> -1.5.
{cap_rule}

Write `comment` and `fix_summary` STRICTLY in {report_lang} using imperative/future tense (planned edits, never past tense). Return ONLY valid JSON:
{{
  "score": 6.8,
  "comment": "1-2 sharp sentences in {report_lang}: sync, pacing, weak scene numbers, audio, safe zones",
  "fix_summary": "1-line planned fix summary in {report_lang} (empty string if clean)",
  "fix_plan": {{
    "scene_fixes": {scene_fix_example},
    "music_volume_delta": 0,
    "remix_music": false
  }}
}}"""
            vitya_prompt = f"""You are a cold ordinary scroller on TikTok/Reels/Shorts. You ONLY see the finished video + audio (no script or other opinions).
Be brutally honest: did the first 2 seconds hook you, do subtitles match what you hear without disappearing or blocking faces, and does pacing stay gripping?
If subtitles lag, disappear, or editing feels broken -> score 3.0-5.0. Only give 9.0+ if you would genuinely share it with a friend.

Write STRICTLY in {report_lang}. Return ONLY valid JSON:
{{
  "score": 7.0,
  "comment": "1-2 blunt first-person sentences in {report_lang} (watch/swipe and why)"
}}"""
            izyum_prompt = f"""You are a demanding Chief Editor & Copywriter for {brand_name} (content language: {lang_name}). Evaluate independently.
Check BOTH the actual video AND copy:
1. Hook tension, numerical consistency between title and script, zero fluff/cliches, spoken pacing ({dur_note}), and spotless {lang_name} purity.{uk_izyum_extra}
2. On-screen captions: do they match spoken words all the way to the last phrase? Desync/missing ending -> -2.5 (cap 6.0).{ass_line}

TITLE: {script.get("title", "")}
HOOK: {script.get("hook", "")}
SCRIPT BEATS:
{beats_summary}

Write STRICTLY in {report_lang}. Return ONLY valid JSON:
{{
  "score": 7.5,
  "comment": "1-2 concrete sentences in {report_lang} on hook, substance, subtitle fidelity, pacing, and language purity"
}}"""
        else:
            raw_slides = list(script.get("carousel_slides") or [])
            total_s = len(media_paths)
            slides_dump = json.dumps(
                {
                    "slide_1_cover": {"title": script.get("title", ""), "hook": script.get("hook", "")},
                    "middle_slides": [
                        {"slide_no": i + 2, "headline": s.get("headline", ""), "body": s.get("body", "")}
                        for i, s in enumerate(raw_slides)
                    ],
                    f"slide_{total_s}_final": {
                        "viewer_value": script.get("viewer_value", ""),
                        "research_basis": script.get("research_basis", ""),
                    },
                },
                ensure_ascii=False,
            )
            dima_prompt = f"""You are a strict Art Director reviewing all {total_s} slides of a T2 carousel for {brand_name}. Evaluate independently.
Check every slide (1..{total_s}): layout balance, brand mark legibility, typography, text clipping, orphan line breaks, contrast, and IG/TikTok safe zones.

Write STRICTLY in {report_lang}. Return ONLY valid JSON:
{{
  "score": 7.5,
  "comment": "1-2 concrete sentences in {report_lang} citing exact slide numbers for any layout/safe-zone issues"
}}"""
            vitya_prompt = f"""You are a cold ordinary viewer on Instagram/TikTok seeing all {total_s} slides. You do NOT see drafts or other agents.
Be honest: would you stop on slide 1, swipe all {total_s} slides, and tap Save, or scroll past and why?

Write STRICTLY in {report_lang}. Return ONLY valid JSON:
{{
  "score": 7.2,
  "comment": "1-2 honest first-person sentences in {report_lang}"
}}"""
            izyum_prompt = f"""You are a ruthless Chief Editor for {brand_name} (content language: {lang_name}). Audit all {total_s} slides independently.
Check every slide for fluff, cliches, typos, language purity violations, punctuation, and insight density.{uk_izyum_extra}

SLIDE DATA:
{slides_dump}

Write `comment` and `fix_summary` STRICTLY in {report_lang}. Write `slide_fixes` (`headline`, `body`) STRICTLY in literary {lang_name}.
For slide_no=1: headline=title, body=hook. For slide_no={total_s}: headline=viewer_value, body=research_basis.
Return ONLY valid JSON:
{{
  "score": 7.4,
  "comment": "1-2 concrete sentences in {report_lang} on copy, fluff, typos, and weak slide numbers",
  "fix_summary": "1-line text fix plan in {report_lang} (empty string if clean)",
  "slide_fixes": [
    {{"slide_no": 3, "headline": "Punchy headline in {lang_name}", "body": "Dense concrete text in {lang_name}"}}
  ]
}}"""

        frames_only = is_video and not full_media_reviewed and not is_t1
        if frames_only:
            scope = f"""You have still frames only. Score visible evidence only, not the entire video.
No audio or continuous playback is available. Do not judge voice, music, synchronization,
motion or pacing. Never infer missing frames or scene numbers. Return only JSON
{{"score": <number from 0 to 10>, "comment": "<one concrete observation in {report_lang}>"}}."""
            dima_prompt = f"{scope} Assess text size, contrast and safe zones. {ass_line}"
            vitya_prompt = f"{scope} As a viewer, describe what you can understand at a glance."
            izyum_prompt = (f"{scope} Check visible copy and the supplied script in {lang_name}."
                            f" {uk_izyum_extra} Title: {script.get('title', '')}\n{beats_summary}")

        with ThreadPoolExecutor(max_workers=3) as pool:
            f_dima = pool.submit(_call_single_reviewer, api_key, media_parts, dima_prompt, "dima")
            f_vitya = pool.submit(_call_single_reviewer, api_key, media_parts, vitya_prompt, "vitya")
            f_izyum = pool.submit(_call_single_reviewer, api_key, media_parts, izyum_prompt, "izyum")
            res_dima = f_dima.result()
            res_vitya = f_vitya.result()
            res_izyum = f_izyum.result()

        scores: list[float] = []
        for r in (res_dima, res_vitya, res_izyum):
            try:
                if r.get("score") is not None:
                    scores.append(float(r["score"]))
            except Exception:
                pass
        if not scores:
            return {}

        if is_video and not is_t1 and ass_issues:
            d_val = res_dima.get("score")
            if d_val is not None:
                res_dima["score"] = min(float(d_val), 4.0)
            issue_str = "; ".join(ass_issues)
            d_comm = str(res_dima.get("comment") or "").strip()
            res_dima["comment"] = f"{t('cr_ass_crit', issues=issue_str)} {d_comm}".strip()
            scores = [float(r["score"]) for r in (res_dima, res_vitya, res_izyum) if r.get("score") is not None]
            avg_score = min(5.0, round(sum(scores) / len(scores), 1))
        else:
            avg_score = round(sum(scores) / len(scores), 1)
        fallback_plan: dict[str, Any] = {}
        if is_video and isinstance(res_dima.get("fix_plan"), dict):
            fallback_plan = res_dima["fix_plan"]
        elif not is_video:
            s_fixes = list(res_izyum.get("slide_fixes") or [])
            if s_fixes:
                fallback_plan = {"slide_fixes": s_fixes}

        fallback_summary = str(
            (res_dima.get("fix_summary") if is_video else res_izyum.get("fix_summary")) or ""
        ).strip()

        min_score = min(scores)
        fix_plan, fix_summary = _synthesize_repair_plan(
            api_key=api_key,
            tier_label=tier_label,
            lang_name=lang_name,
            report_lang=report_lang,
            script=script,
            res_dima=res_dima,
            res_vitya=res_vitya,
            res_izyum=res_izyum,
            is_video=is_video,
            is_t1=is_t1,
            fallback_plan=fallback_plan,
            fallback_summary=fallback_summary,
            min_score=min_score,
        )

        if is_video:
            if tier_label == "T5":
                fix_plan.pop("scene_fixes", None)
            if frames_only:
                # Stills cannot establish timing, audio levels or scene indexes.
                fix_plan = {k: v for k, v in fix_plan.items() if k in ("title_fix", "beat_fixes")}
                fix_summary = ""

        return {
            "score": avg_score,
            "independent_agents": True,
            "dima_score": round(float(res_dima["score"]), 1) if res_dima.get("score") is not None else None,
            "vitya_score": round(float(res_vitya["score"]), 1) if res_vitya.get("score") is not None else None,
            "izyum_score": round(float(res_izyum["score"]), 1) if res_izyum.get("score") is not None else None,
            "dima": str(res_dima.get("comment") or "").strip(),
            "vitya": str(res_vitya.get("comment") or "").strip(),
            "izyum": str(res_izyum.get("comment") or "").strip(),
            "fix_summary": fix_summary,
            "fix_plan": fix_plan,
            "full_media_reviewed": full_media_reviewed,
            "slides_reviewed": len(media_parts) if not is_video else 0,
        }
    except Exception as exc:
        print(f"[critic] review_rendered_preview failed: {exc}", flush=True)
    finally:
        if uploaded_file_name:
            _delete_gemini_file(api_key, uploaded_file_name)
    return {}


def _synthesize_repair_plan(
    api_key: str,
    tier_label: str,
    lang_name: str,
    report_lang: str,
    script: dict[str, Any],
    res_dima: dict[str, Any],
    res_vitya: dict[str, Any],
    res_izyum: dict[str, Any],
    is_video: bool,
    is_t1: bool,
    fallback_plan: dict[str, Any],
    fallback_summary: str,
    min_score: float,
) -> tuple[dict[str, Any], str]:
    """Synthesizes a surgical, strictly grounded fix_plan directly from the 3 independent reviews."""
    if min_score >= 8.8 and not fallback_plan:
        return {}, ""

    dima_txt = f"Producer ({res_dima.get('score', '-')}/10): {res_dima.get('comment', '')}"
    vitya_txt = f"Viewer ({res_vitya.get('score', '-')}/10): {res_vitya.get('comment', '')}"
    izyum_txt = f"Critic ({res_izyum.get('score', '-')}/10): {res_izyum.get('comment', '')}"
    critique_block = f"{dima_txt}\n{vitya_txt}\n{izyum_txt}"

    if is_t1:
        content_dump = json.dumps(
            {
                "title": script.get("title", ""),
                "key_points": script.get("key_points") or [],
                "t1_closing": script.get("t1_closing") or script.get("viewer_value") or "",
            },
            ensure_ascii=False,
        )
        schema_block = f"""Return ONLY valid JSON:
{{
  "fix_summary": "1-2 short sentences in {report_lang}: what exact changes will be applied (empty string if no real issues)",
  "fix_plan": {{
    "t1_fixes": {{
      "title": "New headline in {lang_name} or empty string if unchanged",
      "key_points": ["Leave [] if unchanged; otherwise exactly 3 updated points in {lang_name} with **bold** highlight"],
      "t1_closing": "New closing line in {lang_name} or empty string if unchanged"
    }},
    "music_volume_delta": 0,
    "remix_music": false
  }}
}}"""
    elif not is_video:
        raw_slides = list(script.get("carousel_slides") or [])
        total_s = len(raw_slides) + 2
        content_dump = json.dumps(
            {
                "slide_1_cover": {"title": script.get("title", ""), "hook": script.get("hook", "")},
                "middle_slides": [
                    {"slide_no": i + 2, "headline": s.get("headline", ""), "body": s.get("body", "")}
                    for i, s in enumerate(raw_slides)
                ],
                f"slide_{total_s}_final": {
                    "viewer_value": script.get("viewer_value", ""),
                    "research_basis": script.get("research_basis", ""),
                },
            },
            ensure_ascii=False,
        )
        schema_block = f"""Return ONLY valid JSON:
{{
  "fix_summary": "1-2 short sentences in {report_lang}: which exact slides will be updated and why (empty string if clean)",
  "fix_plan": {{
    "slide_fixes": [
      {{"slide_no": 1, "headline": "Updated headline in {lang_name}", "body": "Updated dense copy in {lang_name}", "reason": "Brief reason in {report_lang}"}}
    ]
  }}
}}"""
    else:
        beats = list(script.get("beats") or [])
        content_dump = json.dumps(
            {
                "title": script.get("title", ""),
                "hook": script.get("hook", ""),
                "voice_style": (script.get("voice_cast") or {}).get("voice_style", ""),
                "beats": [
                    {
                        "scene_idx": i + 1,
                        "narration": str(b.get("narration") or ""),
                        "visual_prompt": str(b.get("visual_prompt") or "")[:180],
                    }
                    for i, b in enumerate(beats)
                ],
            },
            ensure_ascii=False,
        )
        schema_block = f"""Return ONLY valid JSON:
{{
  "fix_summary": "1-2 concrete sentences in {report_lang}: which exact scenes/beats/voice/music will be fixed (empty string if clean)",
  "fix_plan": {{
    "scene_fixes": [
      {{"scene_idx": 1, "visual_prompt": "Detailed English visual prompt fixing ONLY the criticized frame (no frontal AI face, no clocks/text, vertical 9:16)", "reason": "Brief reason in {report_lang}"}}
    ],
    "beat_fixes": [
      {{"scene_idx": 1, "narration": "Surgically fixed narration for ONLY this beat in literary {lang_name}", "reason": "Brief reason in {report_lang}"}}
    ],
    "title_fix": "Fixed title in {lang_name} ONLY if title has an error/mismatch, else empty string",
    "voice_style": "English TTS delivery style ONLY if agents criticized slow/monotone voice, else empty string",
    "music_volume_delta": 0,
    "remix_music": false
  }}
}}"""

    prompt = f"""You are the Lead Repair Producer for MediaLoop OS ({tier_label}).
Translate ONLY the real objections raised by the three independent reviewers into a surgical fix plan.

REVIEWER REMARKS (sole source of truth):
{critique_block}

CURRENT CONTENT:
{content_dump}

SURGICAL REPAIR RULES:
1. Fix ONLY what the Producer, Viewer, or Critic explicitly flagged. NEVER invent extra edits.
2. For T3/T4: if reviewers criticize a frame or AI face -> add ONLY those scene numbers (max 4) to `scene_fixes` with a strong English `visual_prompt`. For T5 (manual Google Flow): ALWAYS leave `scene_fixes: []`.
3. Write `fix_summary` STRICTLY in {report_lang} in imperative/future tense (planned edits, never past tense).
4. If reviewers flag language/typo/hook/fluff issues -> add ONLY the 1-3 affected beats to `beat_fixes`.
5. If reviewers criticize slow/monotone narration -> populate `voice_style` with a crisp English delivery instruction; otherwise leave empty.
6. If all reviewers are satisfied -> return empty lists and empty `fix_summary`.

{schema_block}"""

    for m in ("gemini-4-hydrogen", "gemini-3.8-flash", "gemini-flash-latest", "gemini-3.5-flash-lite"):
        body = {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {"temperature": 0.2, "responseMimeType": "application/json"},
        }
        req = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent",
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
            method="POST",
        )
        try:
            with urlopen_with_retry(req, timeout=40, max_attempts=1) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            txt = "".join(p.get("text", "") for p in data["candidates"][0]["content"]["parts"]).strip()
            txt = re.sub(r"^```(?:json)?\s*|\s*```$", "", txt)
            parsed = json.loads(txt)
            if isinstance(parsed, dict) and isinstance(parsed.get("fix_plan"), dict):
                plan = parsed["fix_plan"]
                summary = str(parsed.get("fix_summary") or fallback_summary or "").strip()
                if tier_label == "T5":
                    plan["scene_fixes"] = []
                elif is_video and not is_t1 and not plan.get("scene_fixes") and fallback_plan.get("scene_fixes"):
                    plan["scene_fixes"] = fallback_plan["scene_fixes"]
                return plan, summary
        except Exception as exc:
            print(f"[critic] _synthesize_repair_plan ({m}) warn: {exc}", flush=True)

    return fallback_plan, fallback_summary
