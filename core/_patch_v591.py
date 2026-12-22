"""Verified surgical patch builder for MediaLoop OS v5.9.1.

Reads exact UTF-8 files from git checkout, applies asserted replacements,
runs syntax + unit guard suites (Python + Node.js), and only on 100% pass
uploads stage5-9-1-full-audit-fixes.zip into MediaLoop-OS/_SYSTEM/updates/.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.parse
import urllib.request
import uuid
import zipfile

ZIP_NAME = "stage5-9-1-full-audit-fixes.zip"


def _replace_once(path: Path, old: str, new: str, label: str) -> None:
    txt = path.read_text(encoding="utf-8")
    cnt = txt.count(old)
    if cnt != 1:
        raise RuntimeError(f"[{path}] '{label}' expected 1 match, found {cnt}")
    path.write_text(txt.replace(old, new, 1), encoding="utf-8")
    print(f"[v591] OK {path} :: {label}", flush=True)


def _replace_regex_once(path: Path, pattern: str, repl: str, label: str, flags: int = 0) -> None:
    txt = path.read_text(encoding="utf-8")
    matches = list(re.finditer(pattern, txt, flags=flags))
    if len(matches) != 1:
        raise RuntimeError(f"[{path}] regex '{label}' expected 1 match, found {len(matches)}")
    new_txt = re.sub(pattern, repl, txt, count=1, flags=flags)
    path.write_text(new_txt, encoding="utf-8")
    print(f"[v591] OK {path} :: {label}", flush=True)


def _patch_all(root: Path) -> list[str]:
    changed: list[str] = []

    def mark(rel: str) -> Path:
        if rel not in changed:
            changed.append(rel)
        return root / rel

    # 1. core/publish.py — fix P0 UnboundLocalError on tt_mode + "inbox" check
    p = mark("core/publish.py")
    _replace_once(
        p,
        '    if tg_mode not in ("auto", "manual"):\n        tg_mode = "manual"\n',
        '    if tg_mode not in ("auto", "manual"):\n'
        '        tg_mode = "manual"\n\n'
        '    tt_mode = "inbox"\n'
        '    if only == "all":\n'
        '        try:\n'
        '            st_tt = _worker_request("GET", "/api/settings/tiktok_mode")\n'
        '            tt_mode = str(st_tt.get("tiktok_mode") or "manual").strip().lower()\n'
        '        except Exception:\n'
        '            # Fail-closed: never upload to TikTok Inbox if settings fetch fails\n'
        '            tt_mode = "manual"\n'
        '    if tt_mode not in ("inbox", "inbox_draft", "manual", "off"):\n'
        '        tt_mode = "manual"\n',
        "hoist tt_mode fetch before need_media_download",
    )
    _replace_once(
        p,
        '            or (only in ("all", "tiktok") and (only == "tiktok" or tt_mode == "inbox_draft"))',
        '            or (only in ("all", "tiktok") and (only == "tiktok" or tt_mode in ("inbox", "inbox_draft")))',
        "fix tt_mode inbox check in need_media_download",
    )
    _replace_once(
        p,
        '        if only in ("all", "tiktok"):\n'
        '            tt_mode = "inbox"\n'
        '            if only == "all":\n'
        '                try:\n'
        '                    st_tt = _worker_request("GET", "/api/settings/tiktok_mode")\n'
        '                    tt_mode = str(st_tt.get("tiktok_mode") or "manual").strip().lower()\n'
        '                except Exception:\n'
        '                    # Fail-closed: never upload to TikTok Inbox if settings fetch fails\n'
        '                    tt_mode = "manual"\n',
        '        if only in ("all", "tiktok"):\n',
        "remove duplicate tt_mode fetch",
    )

    # 2. core/gdrive.py — fix P0 NameError ROOT_FOLDER_NAME -> PROJECT_ROOT_FOLDER + _SYSTEM/backups/
    p = mark("core/gdrive.py")
    _replace_once(
        p,
        'def upload_d1_backup(access_token: str, backup_path: Path) -> dict[str, str]:\n'
        '    """Uploads a weekly/manual Cloudflare D1 JSON backup into MediaLoop-OS/_SYSTEM/archive/d1-backups/."""\n'
        '    root_id = ensure_folder(access_token, ROOT_FOLDER_NAME)\n'
        '    sys_id = ensure_folder(access_token, "_SYSTEM", parent_id=root_id)\n'
        '    arch_id = ensure_folder(access_token, "archive", parent_id=sys_id)\n'
        '    bkp_id = ensure_folder(access_token, "d1-backups", parent_id=arch_id)\n'
        '    info = upload_file_to_folder(access_token, backup_path, bkp_id, backup_path.name, "application/json")\n'
        '    return {"id": str(info.get("id") or ""), "webViewLink": str(info.get("webViewLink") or ""), "name": backup_path.name}',
        'def upload_d1_backup(access_token: str, backup_path: Path) -> dict[str, str]:\n'
        '    """Uploads a weekly/manual Cloudflare D1 JSON backup into MediaLoop-OS/_SYSTEM/backups/."""\n'
        '    root_id = ensure_folder(access_token, PROJECT_ROOT_FOLDER)\n'
        '    sys_id = ensure_folder(access_token, SYSTEM_FOLDER, parent_id=root_id)\n'
        '    bkp_id = ensure_folder(access_token, "backups", parent_id=sys_id)\n'
        '    info = upsert_file_in_folder(access_token, backup_path, bkp_id, backup_path.name, "application/json")\n'
        '    return {"id": str(info.get("id") or ""), "webViewLink": str(info.get("webViewLink") or ""), "name": backup_path.name}',
        "fix upload_d1_backup PROJECT_ROOT_FOLDER and upsert to _SYSTEM/backups/",
    )

    # 3. core/pipeline.py — fix P0 X-Worker-Secret, save subtitles_file_id, remix SFX, T1 volume
    p = mark("core/pipeline.py")
    _replace_once(
        p,
        '    req = urllib.request.Request(\n'
        '        f"{worker_url}/api/backup/export",\n'
        '        headers={"X-API-Secret": api_secret, "User-Agent": "MediaLoop-OS-Backup/5.9"},\n'
        '    )\n'
        '    with urllib.request.urlopen(req, timeout=45) as resp:',
        '    req = urllib.request.Request(\n'
        '        f"{worker_url}/api/backup/export",\n'
        '        headers={"X-Worker-Secret": api_secret, "User-Agent": "MediaLoop-OS-Backup/5.9.1"},\n'
        '    )\n'
        '    with urlopen_with_retry(req, timeout=45) as resp:',
        "fix d1_backup X-Worker-Secret + retry",
    )
    _replace_once(
        p,
        '    if drive_info.get("tiktok_id"):\n'
        '        qa_info["tiktok_file_id"] = drive_info["tiktok_id"]\n'
        '    thumb_b64 = _extract_preview_thumb_b64(output_mp4, out_dir)',
        '    if drive_info.get("tiktok_id"):\n'
        '        qa_info["tiktok_file_id"] = drive_info["tiktok_id"]\n'
        '    if drive_info.get("subtitles_file_id"):\n'
        '        qa_info["subtitles_file_id"] = drive_info["subtitles_file_id"]\n'
        '    thumb_b64 = _extract_preview_thumb_b64(output_mp4, out_dir)',
        "save subtitles_file_id in _run_repair_video",
    )
    _replace_once(
        p,
        '                if drive_info.get("audio_file_id"):\n'
        '                    qa_info["audio_file_id"] = drive_info["audio_file_id"]\n'
        '                if drive_info.get("scenes_folder_id"):\n'
        '                    qa_info["scenes_folder_id"] = drive_info["scenes_folder_id"]\n'
        '        except Exception as exc:',
        '                if drive_info.get("audio_file_id"):\n'
        '                    qa_info["audio_file_id"] = drive_info["audio_file_id"]\n'
        '                if drive_info.get("subtitles_file_id"):\n'
        '                    qa_info["subtitles_file_id"] = drive_info["subtitles_file_id"]\n'
        '                if drive_info.get("scenes_folder_id"):\n'
        '                    qa_info["scenes_folder_id"] = drive_info["scenes_folder_id"]\n'
        '        except Exception as exc:',
        "save subtitles_file_id in main render",
    )
    _replace_once(
        p,
        '    duration = float(video_meta.get("duration") or 30.0)\n'
        '    mix_background_music(\n'
        '        clean_mp4,\n'
        '        new_music_path,\n'
        '        music_mp4,\n'
        '        duration,\n'
        '        music_only=is_t1,\n'
        '        music_volume=vol_pct / 100.0,\n'
        '    )',
        '    duration = float(video_meta.get("duration") or 30.0)\n'
        '    sfx_map, sfx_files = (\n'
        '        ({"hook": None, "whoosh": None}, {})\n'
        '        if is_t1\n'
        '        else _prepare_sound_design_assets(g_token, brand_slug, script, out_dir / "sfx")\n'
        '    )\n'
        '    mix_background_music(\n'
        '        clean_mp4,\n'
        '        new_music_path,\n'
        '        music_mp4,\n'
        '        duration,\n'
        '        music_only=is_t1,\n'
        '        music_volume=vol_pct / 100.0,\n'
        '        sfx_hook=sfx_map.get("hook"),\n'
        '        sfx_whoosh=sfx_map.get("whoosh"),\n'
        '        scene_count=int(video_meta.get("scene_count") or 0),\n'
        '        sound_design=script.get("sound_design") if isinstance(script.get("sound_design"), dict) else None,\n'
        '        sfx_files=sfx_files,\n'
        '    )',
        "preserve AI Sound Design & SFX in _run_remix_music",
    )
    _replace_once(
        p,
        '        qa_info["readable_filename"] = output_mp4.name\n'
        '        qa_info["music_volume_pct"] = 10\n'
        '        print(f"[pipeline] T1 Render QA passed:',
        '        qa_info["readable_filename"] = output_mp4.name\n'
        '        qa_info["music_volume_pct"] = 28\n'
        '        print(f"[pipeline] T1 Render QA passed:',
        "set T1 default music_volume_pct=28",
    )
    _replace_once(
        p,
        '    qa_info["readable_filename"] = output_mp4.name\n'
        '    qa_info["music_volume_pct"] = int(video_meta.get("music_volume_pct") or 10)',
        '    qa_info["readable_filename"] = output_mp4.name\n'
        '    qa_info["music_volume_pct"] = int(video_meta.get("music_volume_pct") or 28)',
        "set T1 repair default music_volume_pct=28",
    )

    # 4. core/cards.py — remove hard max_lines=4 clipping on T1 title/lead + normalize em-dash
    p = mark("core/cards.py")
    _replace_once(
        p,
        'def _strip_md(text: str) -> str:\n'
        '    return re.sub(r"\\*\\*", "", str(text or "")).strip()',
        'def _strip_md(text: str) -> str:\n'
        '    s = re.sub(r"\\*\\*", "", str(text or "")).strip()\n'
        '    return re.sub(r"(?<=\\S)\\s-\\s(?=\\S)", " — ", s)',
        "normalize spaced hyphens to em-dash in _strip_md",
    )
    _replace_once(
        p,
        '    for scale in (1.0, 0.93, 0.87, 0.81, 0.75):\n'
        '        f_brand = _load_font(int(round(30 * scale)), bold=True)\n'
        '        f_title = _load_font(int(round(56 * scale)), bold=True)\n'
        '        f_lead = _load_font(int(round(40 * scale)), bold=True)\n'
        '        f_body_reg = _load_font(int(round(33 * scale)), bold=False)\n'
        '        f_body_bold = _load_font(int(round(33 * scale)), bold=True)\n'
        '        f_close_bold = _load_font(int(round(39 * scale)), bold=True)\n'
        '\n'
        '        title_lines = _wrap_text(draw, title, f_title, max_w, max_lines=4, prefer_colon_break=False)\n'
        '        lead_lines = _wrap_text(draw, lead, f_lead, max_w, max_lines=4) if lead else []',
        '    for scale in (1.0, 0.93, 0.87, 0.81, 0.75, 0.69, 0.64):\n'
        '        f_brand = _load_font(int(round(30 * scale)), bold=True)\n'
        '        f_title = _load_font(int(round(56 * scale)), bold=True)\n'
        '        f_lead = _load_font(int(round(40 * scale)), bold=True)\n'
        '        f_body_reg = _load_font(int(round(33 * scale)), bold=False)\n'
        '        f_body_bold = _load_font(int(round(33 * scale)), bold=True)\n'
        '        f_close_bold = _load_font(int(round(39 * scale)), bold=True)\n'
        '\n'
        '        title_lines = _wrap_text(draw, title, f_title, max_w, max_lines=0, prefer_colon_break=False)\n'
        '        lead_lines = _wrap_text(draw, lead, f_lead, max_w, max_lines=0) if lead else []',
        "prevent T1 title/lead mid-sentence truncation via auto-fit",
    )

    # 5. core/render.py — Champagne Gold #D4B483 highlight + T3/T4 lower-third safe zone + T1 default 0.28 music
    p = mark("core/render.py")
    _replace_once(
        p,
        'Style: Caption,{sub_font},76,&H00FFFFFF,&H000000FF,&H00090D16,&H80000000,1,0,0,0,100,100,0,0,1,6,3,5,100,100,260,1',
        'Style: Caption,{sub_font},74,&H00FFFFFF,&H000000FF,&H00090D16,&H80000000,1,0,0,0,100,100,0,0,1,6,3,2,95,135,520,1',
        "move T3/T4 Caption style to lower-third safe zone",
    )
    _replace_once(
        p,
        'active_open = r"{\\c&H0066D1FF&}"',
        'active_open = r"{\\c&H0083B4D4&}"',
        "set active subtitle highlight to brand Champagne Gold #D4B483",
    )
    _replace_once(
        p,
        '    if bg_path:\n'
        '        mix_background_music(output_clean_mp4, bg_path, output_music_mp4, duration, music_only=True)',
        '    if bg_path:\n'
        '        mix_background_music(output_clean_mp4, bg_path, output_music_mp4, duration, music_only=True, music_volume=0.28)',
        "set T1 music_only default volume to 0.28",
    )

    # 6. core/analytics.py — Saves: N/A when unavailable + persistent LIVE_Analytics.md
    p = mark("core/analytics.py")
    _replace_once(
        p,
        '            f"- Combined Likes: {total_likes} | Comments: {total_comments} | Saves: {total_saves}",',
        '            f"- Combined Likes: {total_likes} | Comments: {total_comments} | Saves: {total_saves if total_saves > 0 else \'N/A (API unavailable)\'}",',
        "avoid misleading Saves: 0 when API omits saves",
    )
    _replace_once(
        p,
        '        j_info = upsert_file_in_folder(access_token, json_path, folder_id, json_path.name, "application/json")\n'
        '        m_info = upsert_file_in_folder(access_token, md_path, folder_id, md_path.name, "text/markdown")\n'
        '    return {"json_url": j_info.get("webViewLink", ""), "md_url": m_info.get("webViewLink", "")}',
        '        j_info = upsert_file_in_folder(access_token, json_path, folder_id, json_path.name, "application/json")\n'
        '        m_info = upsert_file_in_folder(access_token, md_path, folder_id, md_path.name, "text/markdown")\n'
        '        try:\n'
        '            upsert_file_in_folder(access_token, md_path, folder_id, "LIVE_Analytics.md", "text/markdown")\n'
        '        except Exception as live_exc:\n'
        '            print(f"[analytics] LIVE_Analytics.md upsert warning: {live_exc}", flush=True)\n'
        '    return {"json_url": j_info.get("webViewLink", ""), "md_url": m_info.get("webViewLink", "")}',
        "maintain permanent LIVE_Analytics.md in 06-ANALYTICS/",
    )

    # 7. core/competitors.py — filter YouTube-only channels + upsert_file_in_folder
    p = mark("core/competitors.py")
    _replace_once(
        p,
        'from core.gdrive import ensure_project_tree, get_google_access_token, upload_file_to_folder',
        'from core.gdrive import ensure_project_tree, get_google_access_token, upsert_file_in_folder',
        "import upsert_file_in_folder in competitors.py",
    )
    _replace_once(
        p,
        '    for c in comp_list[:15]:\n'
        '        handle = str(c.get("handle", "")).strip()\n'
        '        if not handle:\n'
        '            continue',
        '    yt_comps = [c for c in comp_list if str(c.get("platform") or "youtube").strip().lower() == "youtube"]\n'
        '    for c in yt_comps[:15]:\n'
        '        handle = str(c.get("handle", "")).strip()\n'
        '        if not handle:\n'
        '            continue',
        "skip non-YouTube handles during YouTube competitor scan",
    )
    _replace_once(
        p,
        '                upload_file_to_folder(g_token, md_path, folder_id, md_path.name, "text/markdown")\n'
        '                upload_file_to_folder(g_token, json_path, folder_id, json_path.name, "application/json")',
        '                upsert_file_in_folder(g_token, md_path, folder_id, md_path.name, "text/markdown")\n'
        '                upsert_file_in_folder(g_token, json_path, folder_id, json_path.name, "application/json")',
        "upsert daily competitor reports without Drive duplicates",
    )

    # 8. worker/src/pitch.js — fix P0 ReferenceError job.brand_slug -> existing.brand_slug + Algieba in help
    p = mark("worker/src/pitch.js")
    _replace_once(
        p,
        '    const tgCfg = await getTelegramChannelConfig(env, job.brand_slug).catch(() => null);',
        '    const tgCfg = await getTelegramChannelConfig(env, existing.brand_slug).catch(() => null);',
        "fix ReferenceError job.brand_slug -> existing.brand_slug",
    )
    _replace_once(
        p,
        '      "/fix_voice Algenib (♂ нуар) | Orus (♂) | Enceladus (♂)",',
        '      "/fix_voice Algenib (♂ нуар) | Orus (♂) | Enceladus (♂) | Algieba (♂)",',
        "add Algieba to repair_help",
    )

    # 9. worker/src/tavily.js — move trackTavilyUsage after resp.ok
    p = mark("worker/src/tavily.js")
    _replace_once(
        p,
        '  try {\n'
        '    await trackTavilyUsage(env);\n'
        '    const resp = await fetch("https://api.tavily.com/search", {\n'
        '      method: "POST",\n'
        '      headers: {\n'
        '        "Content-Type": "application/json",\n'
        '        Authorization: `Bearer ${apiKey}`,\n'
        '      },\n'
        '      signal: controller.signal,\n'
        '      body: JSON.stringify(payload),\n'
        '    });\n'
        '    clearTimeout(timer);\n'
        '    if (!resp.ok) {\n'
        '      return { ok: false, results: [], error: `Tavily HTTP ${resp.status}` };\n'
        '    }',
        '  try {\n'
        '    const resp = await fetch("https://api.tavily.com/search", {\n'
        '      method: "POST",\n'
        '      headers: {\n'
        '        "Content-Type": "application/json",\n'
        '        Authorization: `Bearer ${apiKey}`,\n'
        '      },\n'
        '      signal: controller.signal,\n'
        '      body: JSON.stringify(payload),\n'
        '    });\n'
        '    clearTimeout(timer);\n'
        '    if (!resp.ok) {\n'
        '      return { ok: false, results: [], error: `Tavily HTTP ${resp.status}` };\n'
        '    }\n'
        '    await trackTavilyUsage(env);',
        "track Tavily usage only on successful responses",
    )

    # 10. worker/src/threads.js — fail-closed OAuth state signing
    p = mark("worker/src/threads.js")
    _replace_once(
        p,
        'async function signThreadsState(env, brandSlug, ts) {\n'
        '  const secret = String(env.WORKER_API_SECRET || env.TELEGRAM_WEBHOOK_SECRET || env.THREADS_APP_SECRET || "");',
        'async function signThreadsState(env, brandSlug, ts) {\n'
        '  const secret = String(env.WORKER_API_SECRET || env.TELEGRAM_WEBHOOK_SECRET || env.THREADS_APP_SECRET || "").trim();\n'
        '  if (!secret) throw new Error("Missing signing secret for Threads OAuth state");',
        "fail-closed Threads OAuth state signing",
    )
    _replace_once(
        p,
        '  const expected = await signThreadsState(env, brandSlug, ts);',
        '  let expected;\n'
        '  try {\n'
        '    expected = await signThreadsState(env, brandSlug, ts);\n'
        '  } catch {\n'
        '    return null;\n'
        '  }',
        "safe catch in verifyThreadsState",
    )

    # 11. worker/src/vault.js — prevent double 5-min reminders + unify /schedule + Algieba in help
    p = mark("worker/src/vault.js")
    _replace_once(
        p,
        '      "Мужские (♂): Algenib (хриплый нуар), Orus (твёрдый), Enceladus (тихий ночной)",',
        '      "Мужские (♂): Algenib (хриплый нуар), Orus (твёрдый), Enceladus (тихий ночной), Algieba (статусный)",',
        "add Algieba to /fix_voice help",
    )
    _replace_once(
        p,
        '  meta.scheduled_utc = utcIso;\n'
        '  delete meta.manual_reminder_sent;\n'
        '  await env.DB.prepare(\n'
        '    `UPDATE jobs SET status = \'scheduled\', video_meta_json = ?, updated_at = datetime(\'now\') WHERE job_id = ?`\n'
        '  ).bind(JSON.stringify(meta), targetJobId).run();\n'
        '  await sendText(\n'
        '    token,\n'
        '    chatId,\n'
        '    `⏰ Ролик ${targetJobId} запланирован на ${dateStr} ${timeStr} (Киев) и сохранён в Хранилище.`\n'
        '  );',
        '  meta.scheduled_utc = utcIso;\n'
        '  const bound = await bindScheduledJobToCalendar(env, job.brand_slug || (await getActiveBrand(env)), targetJobId, utcIso).catch(() => ({ ok: false }));\n'
        '  if (bound?.ok) meta.manual_reminder_sent = true;\n'
        '  else delete meta.manual_reminder_sent;\n'
        '  await env.DB.prepare(\n'
        '    `UPDATE jobs SET status = \'scheduled\', video_meta_json = ?, updated_at = datetime(\'now\') WHERE job_id = ?`\n'
        '  ).bind(JSON.stringify(meta), targetJobId).run();\n'
        '  await sendText(\n'
        '    token,\n'
        '    chatId,\n'
        '    `⏰ Ролик ${targetJobId} запланирован на ${dateStr} ${timeStr} (Киев) и добавлен в Календарь.`\n'
        '  );',
        "bind /schedule to calendar_slots and avoid double reminder",
    )
    _replace_once(
        p,
        '  meta.scheduled_utc = utcIso;\n'
        '  delete meta.manual_reminder_sent;\n'
        '  await env.DB.prepare(\n'
        '    `UPDATE jobs SET status = \'scheduled\', video_meta_json = ?, updated_at = datetime(\'now\') WHERE job_id = ?`\n'
        '  ).bind(JSON.stringify(meta), targetJobId).run();\n'
        '  await sendText(\n'
        '    env.TELEGRAM_BOT_TOKEN,\n'
        '    chatId,\n'
        '    `⏰ Готово! Ролик ${targetJobId} запланирован на ${dateStr} ${timeStr} (Киев).`\n'
        '  );',
        '  meta.scheduled_utc = utcIso;\n'
        '  const bound = await bindScheduledJobToCalendar(env, job.brand_slug || (await getActiveBrand(env)), targetJobId, utcIso).catch(() => ({ ok: false }));\n'
        '  if (bound?.ok) meta.manual_reminder_sent = true;\n'
        '  else delete meta.manual_reminder_sent;\n'
        '  await env.DB.prepare(\n'
        '    `UPDATE jobs SET status = \'scheduled\', video_meta_json = ?, updated_at = datetime(\'now\') WHERE job_id = ?`\n'
        '  ).bind(JSON.stringify(meta), targetJobId).run();\n'
        '  await sendText(\n'
        '    env.TELEGRAM_BOT_TOKEN,\n'
        '    chatId,\n'
        '    `⏰ Готово! Ролик ${targetJobId} запланирован на ${dateStr} ${timeStr} (Киев).`\n'
        '  );',
        "bind manual date entry to calendar_slots and avoid double reminder",
    )
    _replace_once(
        p,
        '    meta.scheduled_utc = utcIso;\n'
        '    delete meta.manual_reminder_sent;\n'
        '    await env.DB.prepare(\n'
        '      `UPDATE jobs SET status = \'scheduled\', video_meta_json = ?, updated_at = datetime(\'now\') WHERE job_id = ?`\n'
        '    ).bind(JSON.stringify(meta), targetJobId).run();\n'
        '    await bindScheduledJobToCalendar(env, schedCfg.brandSlug, targetJobId, utcIso).catch(() => {});',
        '    meta.scheduled_utc = utcIso;\n'
        '    const bound = await bindScheduledJobToCalendar(env, schedCfg.brandSlug, targetJobId, utcIso).catch(() => ({ ok: false }));\n'
        '    if (bound?.ok) meta.manual_reminder_sent = true;\n'
        '    else delete meta.manual_reminder_sent;\n'
        '    await env.DB.prepare(\n'
        '      `UPDATE jobs SET status = \'scheduled\', video_meta_json = ?, updated_at = datetime(\'now\') WHERE job_id = ?`\n'
        '    ).bind(JSON.stringify(meta), targetJobId).run();',
        "prevent duplicate 5-min reminder on vault_sched_set",
    )

    # 12. worker/src/calendar.js — fix threads/text_am, cal_clear_job status, X auto-fill guard, ctx.waitUntil on heavy callbacks
    p = mark("worker/src/calendar.js")
    _replace_once(
        p,
        '  const thModeRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = \'threads_publish_mode\'`).first().catch(() => null);\n'
        '  const thAuto = String(thModeRow?.value || "").trim().toLowerCase() === "auto";',
        '  const thModeRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = \'threads_publish_mode\'`).first().catch(() => null);\n'
        '  const thAuto = String(thModeRow?.value || "").trim().toLowerCase() === "auto";\n'
        '  const xModeRow = await env.DB.prepare(`SELECT value FROM settings WHERE key = \'x_publish_mode\'`).first().catch(() => null);\n'
        '  const xAuto = String(xModeRow?.value || "").trim().toLowerCase() === "auto";',
        "read x_publish_mode in runCalendarReminders",
    )
    _replace_once(
        p,
        '    const shouldAutoFill =\n'
        '      (es.platform === "threads" && thAuto) ||\n'
        '      (es.platform === "telegram" && tgAuto) ||\n'
        '      es.platform === "x";\n'
        '    if (!shouldAutoFill) continue;\n'
        '    try {\n'
        '      const gen = await generateSlotContent(env, es.brand_slug, es, null);\n'
        '      if (gen.ok && gen.body_text) {\n'
        '        await env.DB.prepare(\n'
        '          `UPDATE calendar_slots\n'
        '           SET status = \'ready\', title = ?, body_text = ?, extra_text = ?, reminder_sent = 0, updated_at = datetime(\'now\')\n'
        '           WHERE slot_id = ? AND status = \'empty\'`\n'
        '        ).bind(gen.title || es.platform.toUpperCase(), gen.body_text, gen.extra_text || "", es.slot_id).run();\n'
        '      }\n'
        '    } catch {}',
        '    const shouldAutoFill =\n'
        '      (es.platform === "threads" && thAuto) ||\n'
        '      (es.platform === "telegram" && tgAuto) ||\n'
        '      (es.platform === "x" && xAuto);\n'
        '    if (!shouldAutoFill) continue;\n'
        '    const claimGen = await env.DB.prepare(\n'
        '      `UPDATE calendar_slots SET status = \'draft\', updated_at = datetime(\'now\') WHERE slot_id = ? AND status = \'empty\'`\n'
        '    ).bind(es.slot_id).run().catch(() => null);\n'
        '    if (!(claimGen?.meta?.changes > 0)) continue;\n'
        '    try {\n'
        '      const gen = await generateSlotContent(env, es.brand_slug, es, null);\n'
        '      if (gen.ok && gen.body_text) {\n'
        '        await env.DB.prepare(\n'
        '          `UPDATE calendar_slots\n'
        '           SET status = \'ready\', title = ?, body_text = ?, extra_text = ?, reminder_sent = 0, updated_at = datetime(\'now\')\n'
        '           WHERE slot_id = ? AND status = \'draft\'`\n'
        '        ).bind(gen.title || es.platform.toUpperCase(), gen.body_text, gen.extra_text || "", es.slot_id).run();\n'
        '      } else {\n'
        '        await env.DB.prepare(\n'
        '          `UPDATE calendar_slots SET status = \'empty\', updated_at = datetime(\'now\') WHERE slot_id = ? AND status = \'draft\'`\n'
        '        ).bind(es.slot_id).run().catch(() => {});\n'
        '      }\n'
        '    } catch {\n'
        '      await env.DB.prepare(\n'
        '        `UPDATE calendar_slots SET status = \'empty\', updated_at = datetime(\'now\') WHERE slot_id = ? AND status = \'draft\'`\n'
        '      ).bind(es.slot_id).run().catch(() => {});\n'
        '    }',
        "respect x_publish_mode and add atomic claim lock for auto-fill",
    )
    _replace_once(
        p,
        '      for (const item of tpl) {\n'
        '        const key = `${item.platform}/${item.format}`;\n'
        '        if (analysis.recommended[key]) {\n'
        '          // Keep Tuesday Telegram lunch slot at 13:30, apply prime evening to others\n'
        '          if (key === "telegram/post" && item.dow === 2) continue;\n'
        '          item.time = analysis.recommended[key];\n'
        '        }\n'
        '      }',
        '      for (const item of tpl) {\n'
        '        const isThAm = item.platform === "threads" && String(item.id || "").endsWith("_th_am");\n'
        '        const key = isThAm ? "threads/text_am" : `${item.platform}/${item.format}`;\n'
        '        if (analysis.recommended[key]) {\n'
        '          // Keep Tuesday Telegram lunch slot at 13:30, apply prime evening to others\n'
        '          if (key === "telegram/post" && item.dow === 2) continue;\n'
        '          item.time = analysis.recommended[key];\n'
        '        }\n'
        '      }',
        "preserve morning Threads slot time in cal_autotime:apply",
    )
    _replace_once(
        p,
        '    await env.DB.prepare(\n'
        '      `DELETE FROM calendar_slots WHERE brand_slug = ? AND job_id = ? AND status != \'published\'`\n'
        '    ).bind(brandSlug, jobId).run();\n'
        '    await syncCalendarWindow(env, brandSlug, { force: true });',
        '    await env.DB.prepare(\n'
        '      `DELETE FROM calendar_slots WHERE brand_slug = ? AND job_id = ? AND status != \'published\'`\n'
        '    ).bind(brandSlug, jobId).run();\n'
        '    if (j && String(j.status || "") === "scheduled") {\n'
        '      let jm = {};\n'
        '      try { jm = JSON.parse(j.video_meta_json || "{}"); } catch {}\n'
        '      delete jm.scheduled_utc;\n'
        '      delete jm.manual_reminder_sent;\n'
        '      const pubRem = await env.DB.prepare(\n'
        '        `SELECT COUNT(*) AS cnt FROM calendar_slots WHERE job_id = ? AND status = \'published\'`\n'
        '      ).bind(jobId).first().catch(() => ({ cnt: 0 }));\n'
        '      const nextJobStatus = Number(pubRem?.cnt || 0) > 0 ? "published" : "vaulted";\n'
        '      await env.DB.prepare(\n'
        '        `UPDATE jobs SET status = ?, video_meta_json = ?, updated_at = datetime(\'now\') WHERE job_id = ?`\n'
        '      ).bind(nextJobStatus, JSON.stringify(jm), jobId).run().catch(() => {});\n'
        '    }\n'
        '    await syncCalendarWindow(env, brandSlug, { force: true });',
        "restore job status to vaulted in cal_clear_job",
    )
    _replace_once(
        p,
        '    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "✨ Генерирую (5–8 сек)..." });\n'
        '    const gen = await generateSlotContent(env, brandSlug, s, null);\n'
        '    if (!gen.ok) {\n'
        '      await sendText(token, chatId, `⚠️ Не удалось сгенерировать пост: ${gen.error}`);\n'
        '      return true;\n'
        '    }\n'
        '    const nextStatus = needsManualVisual(s.platform, s.format) ? "draft" : "ready";\n'
        '    await env.DB.prepare(\n'
        '      `UPDATE calendar_slots SET status = ?, title = ?, body_text = ?, extra_text = ?, reminder_sent = 0, updated_at = datetime(\'now\')\n'
        '       WHERE slot_id = ?`\n'
        '    ).bind(nextStatus, gen.title || "Новый пост", gen.body_text, gen.extra_text, s.slot_id).run();\n'
        '    await sendSlotCard(env, chatId, s.slot_id, msgId);\n'
        '    return true;',
        '    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "✨ Генерирую (5–8 сек)..." });\n'
        '    const work = async () => {\n'
        '      try {\n'
        '        const gen = await generateSlotContent(env, brandSlug, s, null);\n'
        '        if (!gen.ok) {\n'
        '          await sendText(token, chatId, `⚠️ Не удалось сгенерировать пост: ${gen.error}`);\n'
        '          return;\n'
        '        }\n'
        '        const nextStatus = needsManualVisual(s.platform, s.format) ? "draft" : "ready";\n'
        '        await env.DB.prepare(\n'
        '          `UPDATE calendar_slots SET status = ?, title = ?, body_text = ?, extra_text = ?, reminder_sent = 0, updated_at = datetime(\'now\')\n'
        '           WHERE slot_id = ?`\n'
        '        ).bind(nextStatus, gen.title || "Новый пост", gen.body_text, gen.extra_text, s.slot_id).run();\n'
        '        await sendSlotCard(env, chatId, s.slot_id, msgId);\n'
        '      } catch (err) {\n'
        '        await sendText(token, chatId, `⚠️ Ошибка генерации: ${String(err).slice(0, 160)}`);\n'
        '      }\n'
        '    };\n'
        '    if (ctx?.waitUntil) ctx.waitUntil(work());\n'
        '    else await work();\n'
        '    return true;',
        "run cal_gen inside ctx.waitUntil to prevent Telegram webhook retries",
    )
    _replace_once(
        p,
        '    const thGen = await generateSlotContent(env, brandSlug, { platform: "threads", format: "text" }, j);\n'
        '    if (thGen.ok && thGen.body_text) {\n'
        '      const resTh = await placeDerived("threads", "text", thFallback, thGen);\n'
        '      const tagTh = resTh.skipped ? `уже в сетке (${formatKyivLabel(resTh.schedUtc)})` : formatKyivLabel(resTh.schedUtc);\n'
        '      out.push("", `🧵 <b>Threads (${tagTh}):</b>`, `<code>${escapeHtml(thGen.body_text.slice(0, 500))}</code>`);\n'
        '      if (resTh.slotId) pubRow.push({ text: "🚀 В Threads", callback_data: `cal_pub_now:${resTh.slotId}` });\n'
        '    }\n'
        '    const tgGen = await generateSlotContent(env, brandSlug, { platform: "telegram", format: "post" }, j);\n'
        '    if (tgGen.ok && tgGen.body_text) {\n'
        '      const resTg = await placeDerived("telegram", "post", tgFallback, tgGen);\n'
        '      const tagTg = resTg.skipped ? `уже в сетке (${formatKyivLabel(resTg.schedUtc)})` : formatKyivLabel(resTg.schedUtc);\n'
        '      out.push("", `💬 <b>Telegram (${tagTg}):</b>`, `<code>${escapeHtml(tgGen.body_text.slice(0, 900))}</code>`);\n'
        '      if (resTg.slotId) pubRow.push({ text: "🚀 В Telegram", callback_data: `cal_pub_now:${resTg.slotId}` });\n'
        '    }\n'
        '    const xGen = await generateSlotContent(env, brandSlug, { platform: "x", format: "text" }, j);\n'
        '    if (xGen.ok && xGen.body_text) {\n'
        '      const resX = await placeDerived("x", "text", xFallback, xGen);\n'
        '      const tagX = resX.skipped ? `уже в сетке (${formatKyivLabel(resX.schedUtc)})` : formatKyivLabel(resX.schedUtc);\n'
        '      out.push("", `𝕏 <b>X (${tagX}, вручную):</b>`, `<code>${escapeHtml(xGen.body_text.slice(0, 300))}</code>`);\n'
        '    }\n'
        '\n'
        '    const kb = [];\n'
        '    if (pubRow.length) kb.push(pubRow);\n'
        '    kb.push([{ text: "📅 Календарь", callback_data: "cal_view:week" }]);\n'
        '    await tgApi(token, "sendMessage", {\n'
        '      chat_id: chatId,\n'
        '      text: out.join("\\n"),\n'
        '      parse_mode: "HTML",\n'
        '      reply_markup: { inline_keyboard: kb },\n'
        '    });\n'
        '    return true;',
        '    const work = async () => {\n'
        '      try {\n'
        '        const [thGen, tgGen, xGen] = await Promise.all([\n'
        '          generateSlotContent(env, brandSlug, { platform: "threads", format: "text" }, j).catch((e) => ({ ok: false, error: String(e) })),\n'
        '          generateSlotContent(env, brandSlug, { platform: "telegram", format: "post" }, j).catch((e) => ({ ok: false, error: String(e) })),\n'
        '          generateSlotContent(env, brandSlug, { platform: "x", format: "text" }, j).catch((e) => ({ ok: false, error: String(e) })),\n'
        '        ]);\n'
        '        if (thGen.ok && thGen.body_text) {\n'
        '          const resTh = await placeDerived("threads", "text", thFallback, thGen);\n'
        '          const tagTh = resTh.skipped ? `уже в сетке (${formatKyivLabel(resTh.schedUtc)})` : formatKyivLabel(resTh.schedUtc);\n'
        '          out.push("", `🧵 <b>Threads (${tagTh}):</b>`, `<code>${escapeHtml(thGen.body_text.slice(0, 500))}</code>`);\n'
        '          if (resTh.slotId) pubRow.push({ text: "🚀 В Threads", callback_data: `cal_pub_now:${resTh.slotId}` });\n'
        '        }\n'
        '        if (tgGen.ok && tgGen.body_text) {\n'
        '          const resTg = await placeDerived("telegram", "post", tgFallback, tgGen);\n'
        '          const tagTg = resTg.skipped ? `уже в сетке (${formatKyivLabel(resTg.schedUtc)})` : formatKyivLabel(resTg.schedUtc);\n'
        '          out.push("", `💬 <b>Telegram (${tagTg}):</b>`, `<code>${escapeHtml(tgGen.body_text.slice(0, 900))}</code>`);\n'
        '          if (resTg.slotId) pubRow.push({ text: "🚀 В Telegram", callback_data: `cal_pub_now:${resTg.slotId}` });\n'
        '        }\n'
        '        if (xGen.ok && xGen.body_text) {\n'
        '          const resX = await placeDerived("x", "text", xFallback, xGen);\n'
        '          const tagX = resX.skipped ? `уже в сетке (${formatKyivLabel(resX.schedUtc)})` : formatKyivLabel(resX.schedUtc);\n'
        '          out.push("", `𝕏 <b>X (${tagX}, вручную):</b>`, `<code>${escapeHtml(xGen.body_text.slice(0, 300))}</code>`);\n'
        '        }\n'
        '        const kb = [];\n'
        '        if (pubRow.length) kb.push(pubRow);\n'
        '        kb.push([{ text: "📅 Календарь", callback_data: "cal_view:week" }]);\n'
        '        await tgApi(token, "sendMessage", {\n'
        '          chat_id: chatId,\n'
        '          text: out.join("\\n"),\n'
        '          parse_mode: "HTML",\n'
        '          reply_markup: { inline_keyboard: kb },\n'
        '        });\n'
        '      } catch (err) {\n'
        '        await sendText(token, chatId, `⚠️ Ошибка генерации постов: ${String(err).slice(0, 160)}`);\n'
        '      }\n'
        '    };\n'
        '    if (ctx?.waitUntil) ctx.waitUntil(work());\n'
        '    else await work();\n'
        '    return true;',
        "parallelize cal_derive (3x faster) inside ctx.waitUntil",
    )

    # 13. worker/src/index.js — strategy/context script_json, backup pagination + OS_VERSION, backup button in System, pass ctx to competitors
    p = mark("worker/src/index.js")
    _replace_once(
        p,
        'const OS_VERSION = "5.9.0";',
        'const OS_VERSION = "5.9.1";',
        "bump OS_VERSION to 5.9.1",
    )
    _replace_once(
        p,
        '        [\n'
        '          { text: "🧹 Очистить", callback_data: "sys_open:clean_pitches" },\n'
        '          { text: t(lang, "sys_btn_update"), callback_data: "os_update:run" },\n'
        '        ],',
        '        [\n'
        '          { text: "💾 Бекап D1", callback_data: "sys_open:backup" },\n'
        '          { text: "🧹 Очистить", callback_data: "sys_open:clean_pitches" },\n'
        '        ],\n'
        '        [\n'
        '          { text: "🎵 TikTok OAuth", callback_data: "sys_open:tiktok" },\n'
        '          { text: t(lang, "sys_btn_update"), callback_data: "os_update:run" },\n'
        '        ],',
        "add D1 Backup and TikTok OAuth buttons to System Hub",
    )
    _replace_once(
        p,
        '    "💾 Запустил резервный бекап Cloudflare D1 → <code>MediaLoop-OS/_SYSTEM/archive/d1-backups/</code> (~15 сек)."',
        '    "💾 Запустил резервный бекап Cloudflare D1 → <code>MediaLoop-OS/_SYSTEM/backups/</code> (~15 сек)."',
        "update backup folder path message in /backup",
    )
    _replace_once(
        p,
        '    } else if (jobId === "clean_pitches") {',
        '    } else if (jobId === "backup") {\n'
        '      const active = await getActiveBrand(env);\n'
        '      await dispatchWorkflow(env, RENDER_WORKFLOW, {\n'
        '        brand: active,\n'
        '        topic: "manual_d1_backup",\n'
        '        voice: env.DEFAULT_VOICE || "Algenib",\n'
        '        job_id: `bkp_${new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 12)}`,\n'
        '        mode: "d1_backup",\n'
        '        tier: "t4",\n'
        '      });\n'
        '      await sendText(\n'
        '        env.TELEGRAM_BOT_TOKEN,\n'
        '        chatId,\n'
        '        "💾 Запустил резервный бекап Cloudflare D1 → MediaLoop-OS/_SYSTEM/backups/ (~15 сек)."\n'
        '      );\n'
        '    } else if (jobId === "clean_pitches") {',
        "handle sys_open:backup callback",
    )
    _replace_once(
        p,
        '  if (await handleCompetitorsCallback(env, chatId, callbackQuery, action, jobId)) {',
        '  if (await handleCompetitorsCallback(env, ctx, chatId, callbackQuery, action, jobId)) {',
        "pass ctx to handleCompetitorsCallback",
    )
    _replace_once(
        p,
        '      const tables = [\n'
        '        "brands", "jobs", "approvals", "interruptions",\n'
        '        "analytics_daily", "analytics_videos", "tiktok_accounts",\n'
        '        "competitors", "competitor_outliers", "morning_pages",\n'
        '        "settings", "calendar_slots",\n'
        '      ];\n'
        '      const dump = {};\n'
        '      let totalRows = 0;\n'
        '      for (const tbl of tables) {\n'
        '        try {\n'
        '          const res = await env.DB.prepare(`SELECT * FROM ${tbl}`).all();\n'
        '          let rows = res?.results || [];',
        '      const allTables = [\n'
        '        "brands", "jobs", "approvals", "interruptions",\n'
        '        "analytics_daily", "analytics_videos", "tiktok_accounts",\n'
        '        "competitors", "competitor_outliers", "morning_pages",\n'
        '        "settings", "calendar_slots",\n'
        '      ];\n'
        '      const reqTable = String(url.searchParams.get("table") || "").trim();\n'
        '      const tables = reqTable && allTables.includes(reqTable) ? [reqTable] : allTables;\n'
        '      const rowLimit = Math.max(1, Math.min(2000, Number(url.searchParams.get("limit")) || 2000));\n'
        '      const rowOffset = Math.max(0, Number(url.searchParams.get("offset")) || 0);\n'
        '      const dump = {};\n'
        '      let totalRows = 0;\n'
        '      for (const tbl of tables) {\n'
        '        try {\n'
        '          const res = await env.DB.prepare(`SELECT * FROM ${tbl} LIMIT ? OFFSET ?`).bind(rowLimit, rowOffset).all();\n'
        '          let rows = res?.results || [];',
        "add safe limit/offset pagination to /api/backup/export",
    )
    _replace_once(
        p,
        '        version: "v5.9.0",',
        '        version: `v${OS_VERSION}`,',
        "use dynamic OS_VERSION in /api/backup/export",
    )
    _replace_once(
        p,
        '      const jobsRes = await env.DB.prepare(\n'
        '        `SELECT job_id, topic, status, created_at FROM jobs WHERE brand_slug = ? AND status NOT IN (\'archived\', \'rejected\') ORDER BY created_at DESC LIMIT 10`\n'
        '      ).bind(brandSlug).all().catch(() => ({ results: [] }));',
        '      const jobsRes = await env.DB.prepare(\n'
        '        `SELECT job_id, topic, status, script_json, created_at FROM jobs WHERE brand_slug = ? AND status NOT IN (\'archived\', \'rejected\') ORDER BY created_at DESC LIMIT 30`\n'
        '      ).bind(brandSlug).all().catch(() => ({ results: [] }));',
        "include script_json in /api/strategy/context so 14-day hooks loop works in Python",
    )

    # 14. worker/src/competitors.js — accept ctx and run heavy social radar inside ctx.waitUntil
    p = mark("worker/src/competitors.js")
    _replace_once(
        p,
        'export async function handleCompetitorsCallback(env, chatId, cb, action, arg) {',
        'export async function handleCompetitorsCallback(env, ctx, chatId, cb, action, arg) {',
        "add ctx parameter to handleCompetitorsCallback",
    )
    _replace_once(
        p,
        '  if (action === "comp_social_scan") {\n'
        '    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🌐 Ищу свежие прорывы..." });\n'
        '    const [tgRes, radarRes] = await Promise.all([',
        '  if (action === "comp_social_scan") {\n'
        '    await tgApi(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "🌐 Ищу свежие прорывы..." });\n'
        '    const work = async () => {\n'
        '    const [tgRes, radarRes] = await Promise.all([',
        "start ctx.waitUntil wrapper for comp_social_scan",
    )
    _replace_once(
        p,
        '    await tgApi(token, "sendMessage", {\n'
        '      chat_id: chatId,\n'
        '      parse_mode: "HTML",\n'
        '      disable_web_page_preview: true,\n'
        '      text: lines.join("\\n"),\n'
        '      reply_markup: { inline_keyboard: kb },\n'
        '    });\n'
        '    return true;\n'
        '  }\n\n'
        '  if (action === "comp_scan" || action === "comp_discover") {',
        '    await tgApi(token, "sendMessage", {\n'
        '      chat_id: chatId,\n'
        '      parse_mode: "HTML",\n'
        '      disable_web_page_preview: true,\n'
        '      text: lines.join("\\n"),\n'
        '      reply_markup: { inline_keyboard: kb },\n'
        '    });\n'
        '    };\n'
        '    if (ctx?.waitUntil) ctx.waitUntil(work());\n'
        '    else await work();\n'
        '    return true;\n'
        '  }\n\n'
        '  if (action === "comp_scan" || action === "comp_discover") {',
        "finish ctx.waitUntil wrapper for comp_social_scan",
    )

    # 15. STATE.md — compact v5.9.1 checkpoint (<50 lines)
    p = mark("STATE.md")
    p.write_text(
        "# MediaLoop OS — Current State\n\n"
        "- **Version:** v5.9.1 (2026-12-22)\n"
        "- **Architecture:** `$0` serverless, brand-agnostic content OS controlled from iPhone via Telegram Bot + Cloudflare Worker (`media-loop-os-hub`) + Cloudflare D1 (`media-loop-os-db`) + GitHub Actions + private Google Drive (`MediaLoop-OS/`).\n"
        "- **Live AI Stack:** `$0` Gemini Free Tier (`gemini-flash-latest` / `gemini-3.5-flash-lite` / `gemini-3.8-flash` in Worker with `thinkingBudget: 0`; `gemini-4-hydrogen` / `gemini-3.8-flash` / `gemini-flash-latest` / `gemini-3.5-flash-lite` in Python) + `$0` Tavily Search API (`TAVILY_API_KEY`, tracked on 2xx in D1).\n"
        "- **Tiers:** `T1` (Editorial Card / 9s video, 28% music, auto-fit), `T2` (Carousel 5–7 slides), `T3` (20–25s short), `T4` (36–46s daily voiced vertical, lower-third `#D4B483` captions), `T5` (Flagship Human Cinema via Google Flow, auto-archiving unique inbox audio into `04-MUSIC/t5/`).\n"
        "- **Cron Schedule (4/5 Free Tier):** `*/5 * * * *` (Vault/Calendar reminders + 30-min capped morning catch-up), `30 4 * * *` (own-channel analytics sync), `40 4 * * *` (competitor radar + workflow dispatch + Sunday D1 backup), `0 5 * * *` (Morning Page + Weekly Playbook + Health/Token alerts).\n\n"
        "## Recent Releases\n"
        "- **v5.9.1 (2026-12-22):** Deep Audit Hotfix — fixed 3 P0 crashes (`publish.py` `tt_mode` UnboundLocalError + `inbox` check, `pipeline.py`/`gdrive.py` D1 backup `X-Worker-Secret` & `PROJECT_ROOT_FOLDER` -> `_SYSTEM/backups/`, `pitch.js` `existing.brand_slug`), restored `.ass` subtitle audit (`subtitles_file_id`) & 14-day spoken hooks in Python Council (`/api/strategy/context`), eliminated duplicate 5-min reminders, fixed `threads/text_am` autotime & `cal_clear_job` vaulted restore, moved `cal_gen`/`cal_derive`/`comp_social_scan` to `ctx.waitUntil`, fixed T1 lead auto-fit & `#D4B483` lower-third captions, added `LIVE_Analytics.md` & `Saves: N/A`, YouTube-only competitor filter, and System Hub `/backup` button.\n"
        "- **v5.9.0 (2026-12-22):** Reliability & Self-Learning Upgrade — D1 backup, cron alerts, Tavily counter, 14-day hooks loop, Eternal Topic Memory, T5 audio archiving, JS/Python guard suites.\n"
        "- **v5.8.1 (2026-12-22):** Full audit remediation across Worker, Python Core, GitHub Workflows, and Google Drive docs.\n",
        encoding="utf-8",
    )
    print("[v591] OK STATE.md :: updated to v5.9.1", flush=True)

    # 16. Expand guard test suites (Python + JS)
    p = mark("core/test_v59_guards.py")
    p.write_text(
        '"""Automated regression guard tests for MediaLoop OS Core (v5.9.1)."""\n'
        'import subprocess\n'
        'import sys\n'
        'import unittest\n'
        'from pathlib import Path\n\n'
        'from core.uk_purity import audit_ukrainian_text, is_ukrainian_lang\n\n\n'
        'class MediaLoopCoreGuardsTest(unittest.TestCase):\n'
        '    def test_uk_purity_detects_surzhyk_and_language(self):\n'
        '        self.assertTrue(is_ukrainian_lang("uk"))\n'
        '        self.assertTrue(is_ukrainian_lang("Ukrainian"))\n'
        '        self.assertFalse(is_ukrainian_lang("en"))\n'
        '        issues = audit_ukrainian_text("Це самий кращий спосіб прийняти рішення.")\n'
        '        self.assertIsInstance(issues, list)\n'
        '        self.assertTrue(len(issues) >= 1)\n\n'
        '    def test_pipeline_cli_supports_d1_backup_mode(self):\n'
        '        repo_root = Path(__file__).resolve().parent.parent\n'
        '        res = subprocess.run(\n'
        '            [sys.executable, "-m", "core.pipeline", "--help"],\n'
        '            cwd=str(repo_root),\n'
        '            capture_output=True,\n'
        '            text=True,\n'
        '            check=True,\n'
        '        )\n'
        '        self.assertIn("d1_backup", res.stdout)\n'
        '        self.assertIn("t5_assemble", res.stdout)\n\n'
        '    def test_v591_critical_invariants(self):\n'
        '        repo_root = Path(__file__).resolve().parent.parent\n'
        '        pub_src = (repo_root / "core" / "publish.py").read_text(encoding="utf-8")\n'
        '        self.assertLess(pub_src.index("tt_mode = "), pub_src.index("need_media_download = "))\n'
        '        self.assertIn(\'tt_mode in ("inbox", "inbox_draft")\', pub_src)\n'
        '        pipe_src = (repo_root / "core" / "pipeline.py").read_text(encoding="utf-8")\n'
        '        self.assertNotIn("X-API-Secret", pipe_src)\n'
        '        self.assertIn(\'qa_info["subtitles_file_id"]\', pipe_src)\n'
        '        gd_src = (repo_root / "core" / "gdrive.py").read_text(encoding="utf-8")\n'
        '        self.assertNotIn("ROOT_FOLDER_NAME", gd_src)\n'
        '        rnd_src = (repo_root / "core" / "render.py").read_text(encoding="utf-8")\n'
        '        self.assertIn("&H0083B4D4&", rnd_src)\n'
        '        self.assertNotIn("&H0066D1FF&", rnd_src)\n\n'
        '    def test_state_md_compact_under_50_lines(self):\n'
        '        repo_root = Path(__file__).resolve().parent.parent\n'
        '        lines = (repo_root / "STATE.md").read_text(encoding="utf-8").splitlines()\n'
        '        self.assertLess(len(lines), 50)\n'
        '        self.assertTrue(any("v5.9.1" in line for line in lines))\n\n\n'
        'if __name__ == "__main__":\n'
        '    unittest.main()\n',
        encoding="utf-8",
    )
    print("[v591] OK core/test_v59_guards.py :: added v5.9.1 regression guards", flush=True)

    p = mark("worker/tests/v59_guards.test.mjs")
    _replace_once(
        p,
        '  assert.equal(m1[1], m2[1]);\n});',
        '  assert.equal(m1[1], m2[1]);\n'
        '});\n\n'
        'test("v5.9.1 critical worker guards (pitch ReferenceError, strategy script_json, threads_am)", () => {\n'
        '  const pitchSrc = fs.readFileSync(new URL("../src/pitch.js", import.meta.url), "utf8");\n'
        '  assert.ok(!pitchSrc.includes("getTelegramChannelConfig(env, job.brand_slug)"));\n'
        '  const idxSrc = fs.readFileSync(new URL("../src/index.js", import.meta.url), "utf8");\n'
        '  assert.ok(idxSrc.includes("SELECT job_id, topic, status, script_json, created_at FROM jobs"));\n'
        '  const calSrc = fs.readFileSync(new URL("../src/calendar.js", import.meta.url), "utf8");\n'
        '  assert.ok(calSrc.includes("threads/text_am"));\n'
        '});',
        "add v5.9.1 worker regression guards",
    )

    return changed


def _verify_all(root: Path, changed: list[str]) -> None:
    print("[v591] Running syntax & unit verification...", flush=True)
    for rel in changed:
        if rel.endswith(".py"):
            subprocess.run([sys.executable, "-m", "py_compile", str(root / rel)], check=True)
        elif rel.endswith(".js") or rel.endswith(".mjs"):
            subprocess.run(["node", "--check", str(root / rel)], check=True)
    subprocess.run([sys.executable, "-m", "unittest", "core/test_v59_guards.py", "-v"], cwd=str(root), check=True)
    subprocess.run(["node", "--test", "worker/tests/v59_guards.test.mjs"], cwd=str(root), check=True)
    diff_stat = subprocess.run(["git", "diff", "--stat"], cwd=str(root), capture_output=True, text=True)
    print(diff_stat.stdout, flush=True)


def _upload_zip_to_drive_updates(zip_path: Path) -> str:
    body = urllib.parse.urlencode({
        "client_id": os.environ["GOOGLE_CLIENT_ID"].strip(),
        "client_secret": os.environ["GOOGLE_CLIENT_SECRET"].strip(),
        "refresh_token": os.environ["GOOGLE_REFRESH_TOKEN"].strip(),
        "grant_type": "refresh_token",
    }).encode("utf-8")
    req = urllib.request.Request("https://oauth2.googleapis.com/token", data=body)
    with urllib.request.urlopen(req, timeout=30) as resp:
        token = json.loads(resp.read().decode("utf-8"))["access_token"]

    def drive_json(url: str, data: bytes | None = None, ctype: str | None = None, method: str = "GET") -> dict:
        hdrs = {"Authorization": f"Bearer {token}"}
        if ctype:
            hdrs["Content-Type"] = ctype
        r = urllib.request.Request(url, data=data, headers=hdrs, method=method)
        with urllib.request.urlopen(r, timeout=60) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def find_folder(name: str, parent_id: str | None = None) -> str:
        q = f"name = '{name}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
        if parent_id:
            q += f" and '{parent_id}' in parents"
        url = "https://www.googleapis.com/drive/v3/files?" + urllib.parse.urlencode({"q": q, "fields": "files(id,name)", "pageSize": 5})
        files = drive_json(url).get("files") or []
        if not files:
            raise RuntimeError(f"Drive folder not found: {name}")
        return str(files[0]["id"])

    root_id = find_folder("MediaLoop-OS")
    sys_id = find_folder("_SYSTEM", root_id)
    upd_id = find_folder("updates", sys_id)

    boundary = f"medialoop_zip_{uuid.uuid4().hex}"
    meta = json.dumps({"name": zip_path.name, "parents": [upd_id]}).encode("utf-8")
    payload = (
        f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n".encode("utf-8")
        + meta
        + f"\r\n--{boundary}\r\nContent-Type: application/zip\r\n\r\n".encode("utf-8")
        + zip_path.read_bytes()
        + f"\r\n--{boundary}--\r\n".encode("utf-8")
    )
    info = drive_json(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name",
        data=payload,
        ctype=f"multipart/related; boundary={boundary}",
        method="POST",
    )
    print(f"[v591] Uploaded {info.get('name')} (id={info.get('id')}) to _SYSTEM/updates/", flush=True)
    return str(info.get("id") or "")


def run_patch_v591() -> int:
    root = Path(__file__).resolve().parent.parent
    changed = _patch_all(root)
    _verify_all(root, changed)
    zip_path = Path("/tmp") / ZIP_NAME
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for rel in changed:
            zf.write(root / rel, arcname=rel)
    print(f"[v591] Packed {len(changed)} verified files into {zip_path.name} ({zip_path.stat().st_size} bytes)", flush=True)
    _upload_zip_to_drive_updates(zip_path)
    return 0
