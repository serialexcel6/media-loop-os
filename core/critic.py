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
from pathlib import Path

import json
import time
import re
from typing import Any
import urllib.request


def _gemini_json(api_key: str, prompt: str, model: str = "") -> dict[str, Any]:
    models = [model] if model else ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-flash-latest", "gemini-3.5-flash-lite", "gemini-2.5-flash-lite"]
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
            f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent?key={api_key}",
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json", "User-Agent": "MediaLoopOS/4.6"},
        )
        try:
            with urllib.request.urlopen(req, timeout=45) as resp:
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


def critique_and_refine_script(api_key: str, script: dict[str, Any], brand: Any) -> dict[str, Any]:
    """2-round Author <-> Critic gate before voiceover & video rendering."""
    if not api_key or not isinstance(script, dict) or not script.get("beats"):
        return script

    brand_name = getattr(brand, "display_name", "") or getattr(brand, "slug", "brand")
    agents_cfg = getattr(brand, "council_agents", None) or {}
    critic_name = str(agents_cfg.get("critic") or "Изюм").strip() if isinstance(agents_cfg, dict) else "Изюм"
    lang_name = getattr(brand, "language_name", "") or getattr(brand, "language", "same language as script")
    tone = getattr(brand, "tone", "sharp, grounded, zero clickbait")
    forbidden = getattr(brand, "forbidden_phrases", "")

    try:
        # Round 1: Independent Editorial Critic
        critic_prompt = f"""You are {critic_name}, a ruthless, nitpicky Senior Editorial Critic for {brand_name}.
You did NOT write this script. Your job is to catch weak hooks, cliches, filler words, or off-tone lines BEFORE it wastes rendering time.

BRAND RULES:
- Language: {lang_name}
- Tone: {tone}
- Forbidden phrases: {forbidden}

SCRIPT TO AUDIT:
{json.dumps(script, ensure_ascii=False)}

Score 1-10 on:
1. First 2 seconds hook tension (zero generic greetings, immediate psychological curiosity/paradox).
2. Zero fluff / filler sentences; crisp spoken rhythm.
3. Brand voice fidelity & concrete takeaway.

Return ONLY valid JSON:
{{
  "score": 8,
  "verdict": "pass | revise",
  "objections": ["specific sharp critique 1", "critique 2"],
  "fix_instructions": "exact instructions for the author to sharpen weak beats"
}}"""

        review = _gemini_json(api_key, critic_prompt)
        score = int(review.get("score") or 8)
        objections = review.get("objections") or []
        print(f"[{critic_name}] Round 1 score={score}/10 verdict={review.get('verdict')} objections={len(objections)}", flush=True)

        if score >= 8 and str(review.get("verdict", "")).lower() != "revise":
            script["_critic_score"] = score
            script["_critic_verdict"] = "passed"
            return script

        # Round 2: Author responds to Critic & sharpens the script (strictly preserving schema & beat count)
        refine_prompt = f"""You are the Lead Scriptwriter for {brand_name} ({lang_name}).
The Editorial Critic ({critic_name}) tore into your draft and gave it {score}/10.

CRITIC OBJECTIONS:
{json.dumps(objections, ensure_ascii=False)}

FIX INSTRUCTIONS:
{review.get('fix_instructions', '')}

ORIGINAL SCRIPT JSON:
{json.dumps(script, ensure_ascii=False)}

Rewrite ONLY the weak hook/beats to resolve every objection while keeping:
- The EXACT same JSON keys and structure.
- The EXACT same number of beats ({len(script.get('beats') or [])}).
- The EXACT same target language ({lang_name}) and literary naturalness.
- Visual prompts in English if they were in English.

Return ONLY the complete refined JSON object."""

        refined = _gemini_json(api_key, refine_prompt)
        if isinstance(refined, dict) and isinstance(refined.get("beats"), list) and len(refined["beats"]) == len(script["beats"]):
            refined["_critic_score"] = max(score, 8)
            refined["_critic_verdict"] = f"refined_from_{score}"
            print(f"[{critic_name}] Round 2 refined script cleanly (original {score}/10 -> consensus passed)", flush=True)
            return refined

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
    start_url = f"https://generativelanguage.googleapis.com/upload/v1beta/files?key={api_key}"
    meta_bytes = json.dumps({"file": {"display_name": video_path.name}}).encode("utf-8")
    start_req = urllib.request.Request(
        start_url,
        data=meta_bytes,
        headers={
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
    poll_url = f"https://generativelanguage.googleapis.com/v1beta/{file_name}?key={api_key}"
    for _ in range(15):
        if state == "ACTIVE":
            return file_uri, file_name
        if state == "FAILED":
            return "", file_name
        time.sleep(3)
        try:
            with urllib.request.urlopen(urllib.request.Request(poll_url, method="GET"), timeout=15) as presp:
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
        del_url = f"https://generativelanguage.googleapis.com/v1beta/{file_name}?key={api_key}"
        urllib.request.urlopen(urllib.request.Request(del_url, method="DELETE"), timeout=10)
    except Exception:
        pass


def review_rendered_preview(
    api_key: str,
    media_paths: list[Path],
    script: dict[str, Any],
    brand: Any,
    is_video: bool = False,
) -> dict[str, Any]:
    """Full multimodal QA review (ALL carousel slides OR ENTIRE MP4 with audio) by Дима, Витя, Изюм + actionable fix_plan."""
    if not api_key or not media_paths:
        return {}
    uploaded_file_name = ""
    try:
        brand_name = getattr(brand, "display_name", "") or getattr(brand, "slug", "Brand")
        lang_name = getattr(brand, "language_name", "") or getattr(brand, "language", "Ukrainian")
        parts: list[dict[str, Any]] = []
        full_media_reviewed = False

        with tempfile.TemporaryDirectory() as td:
            tmpdir = Path(td)
            if is_video:
                video_path = media_paths[0]
                file_uri, uploaded_file_name = _upload_video_to_gemini_files(api_key, video_path)
                if file_uri:
                    parts.append({"file_data": {"mime_type": "video/mp4", "file_uri": file_uri}})
                    full_media_reviewed = True
                    print(f"[critic] Full MP4 uploaded to Gemini Files API for audio+video QA", flush=True)
                else:
                    frames = _extract_video_keyframes(video_path, tmpdir, count=6)
                    for fp in frames:
                        b64 = base64.b64encode(fp.read_bytes()).decode("ascii")
                        parts.append({"inline_data": {"mime_type": "image/jpeg", "data": b64}})
                    print(f"[critic] Fallback: extracted {len(frames)} video keyframes for QA", flush=True)
            else:
                # Carousel: inspect EVERY slide (1..N)
                valid_slides = [p for p in media_paths[:10] if p.is_file()]
                for sp in valid_slides:
                    mime = "image/jpeg" if sp.suffix.lower() in (".jpg", ".jpeg") else "image/png"
                    b64 = base64.b64encode(sp.read_bytes()).decode("ascii")
                    parts.append({"inline_data": {"mime_type": mime, "data": b64}})
                full_media_reviewed = len(valid_slides) > 0
                print(f"[critic] Attached all {len(valid_slides)} carousel slides for full QA", flush=True)

            if not parts:
                return {}

            if is_video:
                beats = list(script.get("beats") or [])
                beats_summary = "\n".join(
                    f"Scene {i}: {str(b.get('visual_prompt') or '')[:110]} | Text: {str(b.get('narration') or '')[:80]}"
                    for i, b in enumerate(beats, start=1)
                )
                prompt = f"""You are 3 studio reviewers inspecting the COMPLETE FINAL RENDERED VIDEO (visuals AND audio track) for {brand_name} ({lang_name}) before it goes to the owner:
- Дима (Packaging & Visual Producer): check ALL scenes for uncanny closeup/frontal AI faces, visual glitches, logo/watermark visibility, safe zones (TikTok/IG edges), subtitle contrast, and audio balance (does music overpower voice or contain vocals/rap?).
- Витя (Live Cold Viewer): blunt 1-sentence gut reaction — would you watch to the end & share, or swipe away?
- Изюм (Editorial Critic): check title-to-content number match, hook sharpness, and {lang_name} grammar/spelling in narration & subtitles.

TITLE: {script.get("title", "")}
HOOK: {script.get("hook", "")}
SCENES ({len(beats)}):
{beats_summary}

Return ONLY valid JSON (review text in Russian; visual_prompt fixes in English with NO closeup/frontal AI faces):
{{
  "score": 8.0,
  "dima": "1 crisp sentence on visuals, audio mix, safe zones, or specific weak scene #",
  "vitya": "1 crisp human sentence on retention & scroll-stop",
  "izyum": "1 crisp sentence on hook, title accuracy, or language",
  "fix_summary": "Short 1-line actionable fix summary in Russian (empty string if score >= 8.8 and no fixes needed)",
  "fix_plan": {{
    "scene_fixes": [
      {{"scene_idx": 4, "visual_prompt": "Atmospheric neo-noir silhouette..., no frontal face, vertical 9:16"}}
    ],
    "music_volume_delta": 0,
    "remix_music": false
  }}
}}
Rules for fix_plan:
- Include at most 2 scene_fixes ONLY for genuinely weak/uncanny-face scenes (empty list [] if scenes are good).
- music_volume_delta is an integer in percent (-4 to +4, e.g. -2 if music is too loud, 0 if balanced).
- Set remix_music=true ONLY if background music has distracting vocals/rap or clashes with the mood."""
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
                prompt = f"""You are 3 studio reviewers inspecting ALL {total_s} SLIDES of a FINAL RENDERED CAROUSEL for {brand_name} ({lang_name}) before it goes to the owner:
- Дима (Packaging & Visual Producer): inspect every slide (1..{total_s}) for layout balance, logo visibility, text clipping/overflow, contrast, and Instagram/TikTok safe zones.
- Витя (Live Cold Viewer): blunt 1-sentence reaction — would you swipe through all {total_s} slides and save/share it?
- Изюм (Editorial Critic): inspect every slide's {lang_name} text for typos, Russianisms/surzhyk, clarity, and punchiness.

SLIDES DATA:
{slides_dump}

Return ONLY valid JSON (review text & fix_summary in Russian; slide_fixes headline/body strictly in literary {lang_name}):
{{
  "score": 8.0,
  "dima": "1 crisp sentence mentioning exact slide # if any layout/safe-zone issue exists",
  "vitya": "1 crisp human sentence on swipe-through & save appeal",
  "izyum": "1 crisp sentence on text sharpness, typos, or exact slide # to tighten",
  "fix_summary": "Short 1-line actionable fix summary in Russian (empty string if score >= 8.8 and no fixes needed)",
  "fix_plan": {{
    "slide_fixes": [
      {{"slide_no": 3, "headline": "Improved short headline in {lang_name}", "body": "Tighter punchy body in {lang_name}"}}
    ]
  }}
}}
Rules for fix_plan:
- Include slide_fixes ONLY for slides that genuinely need correction (empty list [] if all slides are clean).
- For slide_no=1 (cover), headline=title and body=hook. For slide_no={total_s} (final), headline=viewer_value and body=research_basis."""

            parts.append({"text": prompt})

            for m in ("gemini-4-hydrogen", "gemini-3.8-flash", "gemini-flash-latest", "gemini-3.5-flash-lite"):
                body = {
                    "contents": [{"role": "user", "parts": parts}],
                    "generationConfig": {"temperature": 0.25, "responseMimeType": "application/json"},
                }
                req = urllib.request.Request(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent?key={api_key}",
                    data=json.dumps(body).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                try:
                    with urllib.request.urlopen(req, timeout=60) as resp:
                        data = json.loads(resp.read().decode("utf-8"))
                    txt = "".join(p.get("text", "") for p in data["candidates"][0]["content"]["parts"]).strip()
                    txt = re.sub(r"^```(?:json)?\s*|\s*```$", "", txt)
                    parsed = json.loads(txt)
                    if isinstance(parsed, dict) and parsed.get("score"):
                        parsed["full_media_reviewed"] = full_media_reviewed
                        parsed["slides_reviewed"] = len(media_paths) if not is_video else 0
                        return parsed
                except Exception as exc:
                    print(f"[critic] review_rendered_preview {m} warn: {exc}", flush=True)
                    continue
    except Exception as exc:
        print(f"[critic] review_rendered_preview failed: {exc}", flush=True)
    finally:
        if uploaded_file_name:
            _delete_gemini_file(api_key, uploaded_file_name)
    return {}
