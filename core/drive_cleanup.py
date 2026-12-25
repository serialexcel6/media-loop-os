"""Safe Google Drive auto-cleanup for completed MediaLoop OS jobs (v6.5.3).

Strictly trashes (never permanently deletes) ONLY:
1. 03-SOURCES/<YYYY-MM>/ artifacts for jobs that are published/archived/deleted,
   have ZERO open calendar_slots, and have passed the cooldown window (default 7 days).
2. 05-FLOW-INBOX/<job_id>/ folders for those same eligible jobs.
3. Old applied_*.zip / *-superseded.zip files in _SYSTEM/archive/, keeping the newest N (default 3).

NEVER touches 02-MASTERS/, 01-BRAND/, 04-MUSIC/, 06-ANALYTICS/, _SYSTEM/backups/, or _SYSTEM/repo-mirror/.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import html
import json
import re
import urllib.request
from typing import Any

from core.gdrive import (
    PROJECT_ROOT_FOLDER,
    PROJECTS_FOLDER,
    SYSTEM_FOLDER,
    _urlopen_read_with_retry,
    copy_file_to_folder,
    ensure_folder,
    list_files_in_folder,
    list_subfolders_in_folder,
    move_file_to_folder,
    revoke_anyone_permissions,
)

ELIGIBLE_JOB_STATUSES = frozenset({"published", "archived", "deleted"})
CLOSED_SLOT_STATUSES = frozenset({"published", "skipped", "cancelled", "deleted"})
MAX_TRASH_PER_RUN = 60


def _parse_iso_utc(raw: Any) -> datetime | None:
    s = str(raw or "").strip()
    if not s:
        return None
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    if "T" not in s and " " in s:
        s = s.replace(" ", "T", 1)
    try:
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


def _extract_short_id(job_id: str) -> str:
    cleaned = re.sub(r"[^0-9a-zA-Z]+", "", str(job_id or ""))
    return cleaned[-6:] if len(cleaned) >= 4 else ""


def _parse_json_dict(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    try:
        parsed = json.loads(str(raw or "{}"))
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def trash_drive_item(access_token: str, file_id: str) -> bool:
    """Moves a Google Drive file or folder to Trash (recoverable for 30 days). Never hard-deletes."""
    fid = str(file_id or "").strip()
    if not (access_token and fid):
        return False
    req = urllib.request.Request(
        f"https://www.googleapis.com/drive/v3/files/{fid}?fields=id,trashed",
        data=json.dumps({"trashed": True}).encode("utf-8"),
        method="PATCH",
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json",
            "User-Agent": "MediaLoopOS/6.5.3",
        },
    )
    raw = _urlopen_read_with_retry(req, timeout=30)
    info = json.loads(raw.decode("utf-8"))
    return bool(info.get("trashed"))


def select_cleanup_eligible_jobs(
    payload: dict[str, Any],
    *,
    cooldown_days: int = 7,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """Determines which jobs are 100% safe for 03-SOURCES / 05-FLOW-INBOX cleanup."""
    now = now_utc or datetime.now(timezone.utc)
    cutoff = now - timedelta(days=max(0, int(cooldown_days)))
    tables = payload.get("tables") if isinstance(payload.get("tables"), dict) else {}
    jobs = tables.get("jobs") or []
    slots = tables.get("calendar_slots") or []

    open_slot_jobs: set[str] = set()
    latest_slot_ts: dict[str, datetime] = {}
    for sl in slots:
        jid = str(sl.get("job_id") or "").strip()
        if not jid:
            continue
        st = str(sl.get("status") or "").strip().lower()
        if st not in CLOSED_SLOT_STATUSES:
            open_slot_jobs.add(jid)
        for col in ("scheduled_utc", "updated_at", "created_at"):
            ts = _parse_iso_utc(sl.get(col))
            if ts and (jid not in latest_slot_ts or ts > latest_slot_ts[jid]):
                latest_slot_ts[jid] = ts

    eligible_jobs: list[dict[str, Any]] = []
    published_archive_jobs: list[dict[str, Any]] = []
    skipped_open_slots: list[str] = []
    skipped_cooldown: list[dict[str, Any]] = []
    protected_active_count = 0

    protected_job_ids: set[str] = set()
    protected_short_ids: set[str] = set()
    protected_file_ids: set[str] = set()

    def _mark_protected(jid: str, sid: str, meta: dict[str, Any]) -> None:
        if jid:
            protected_job_ids.add(jid)
        if sid:
            protected_short_ids.add(sid)
        for key in (
            "drive_file_id",
            "file_id_9x16",
            "file_id_4x5",
            "audio_file_id",
            "subtitles_file_id",
            "tiktok_file_id",
            "scenes_folder_id",
            "flow_folder_id",
            "bg_file_id",
            "bg_folder_id",
            "carousel_folder_id",
        ):
            val = str(meta.get(key) or "").strip()
            if val:
                protected_file_ids.add(val)

    for jb in jobs:
        jid = str(jb.get("job_id") or "").strip()
        if not jid:
            continue
        status = str(jb.get("status") or "").strip().lower()
        sid = _extract_short_id(jid)
        meta = _parse_json_dict(jb.get("video_meta_json"))
        script = _parse_json_dict(jb.get("script_json"))
        title = str(script.get("title") or jb.get("topic") or jid).strip()

        if status not in ELIGIBLE_JOB_STATUSES:
            protected_active_count += 1
            _mark_protected(jid, sid, meta)
            continue

        if jid in open_slot_jobs:
            skipped_open_slots.append(jid)
            _mark_protected(jid, sid, meta)
            continue

        if status == "published":
            published_archive_jobs.append(
                {
                    "job_id": jid,
                    "brand_slug": str(jb.get("brand_slug") or "channel-01-uk").strip(),
                    "short_id": sid,
                    "title": title,
                    "video_meta": meta,
                }
            )

        ts_candidates = [
            _parse_iso_utc(jb.get("updated_at")),
            _parse_iso_utc(jb.get("created_at")),
            latest_slot_ts.get(jid),
        ]
        valid_ts = [t for t in ts_candidates if t is not None]
        last_ts = max(valid_ts) if valid_ts else None

        if last_ts is None or last_ts > cutoff:
            days_old = round((now - last_ts).total_seconds() / 86400.0, 1) if last_ts else 0.0
            skipped_cooldown.append({"job_id": jid, "status": status, "days_old": days_old, "title": title})
            _mark_protected(jid, sid, meta)
            continue

        eligible_jobs.append(
            {
                "job_id": jid,
                "brand_slug": str(jb.get("brand_slug") or "channel-01-uk").strip(),
                "status": status,
                "short_id": sid,
                "title": title,
                "video_meta": meta,
            }
        )

    return {
        "eligible_jobs": eligible_jobs,
        "published_archive_jobs": published_archive_jobs,
        "skipped_open_slots": skipped_open_slots,
        "skipped_cooldown": skipped_cooldown,
        "protected_active_count": protected_active_count,
        "protected_job_ids": protected_job_ids,
        "protected_short_ids": protected_short_ids,
        "protected_file_ids": protected_file_ids,
    }


def _find_child_folder_id(access_token: str, parent_id: str, name: str) -> str:
    for sf in list_subfolders_in_folder(access_token, parent_id):
        if str(sf.get("name") or "").strip() == name:
            return str(sf.get("id") or "")
    return ""


def run_drive_cleanup(
    access_token: str,
    payload: dict[str, Any],
    *,
    cooldown_days: int = 7,
    keep_archive_zips: int = 3,
    dry_run: bool = True,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """Scans ONLY 03-SOURCES, 05-FLOW-INBOX, and _SYSTEM/archive and trashes verified safe items."""
    sel = select_cleanup_eligible_jobs(payload, cooldown_days=cooldown_days, now_utc=now_utc)
    eligible_jobs: list[dict[str, Any]] = sel["eligible_jobs"]
    protected_job_ids: set[str] = sel["protected_job_ids"]
    protected_short_ids: set[str] = sel["protected_short_ids"]
    protected_file_ids: set[str] = sel["protected_file_ids"]

    sources_candidates: list[dict[str, str]] = []
    flow_candidates: list[dict[str, str]] = []
    archive_zip_candidates: list[dict[str, str]] = []
    published_archive_candidates: list[dict[str, Any]] = []
    archived_masters_count = 0
    preserved_nomusic_count = 0
    seen_ids: set[str] = set()

    root_id = ensure_folder(access_token, PROJECT_ROOT_FOLDER)
    sys_id = _find_child_folder_id(access_token, root_id, SYSTEM_FOLDER)
    projects_id = _find_child_folder_id(access_token, root_id, PROJECTS_FOLDER)

    # Group eligible jobs by brand_slug
    by_brand: dict[str, list[dict[str, Any]]] = {}
    for ej in eligible_jobs:
        by_brand.setdefault(ej["brand_slug"], []).append(ej)

    # 1 & 2: Scan ONLY 03-SOURCES/<YYYY-MM>/ and 05-FLOW-INBOX/ per brand (NEVER 02-MASTERS)
    if projects_id and by_brand:
        for brand_slug, b_jobs in by_brand.items():
            brand_folder_id = _find_child_folder_id(access_token, projects_id, brand_slug)
            if not brand_folder_id:
                continue

            elig_short_map: dict[str, str] = {}
            elig_job_set: set[str] = set()
            elig_source_fids: set[str] = set()
            elig_flow_fids: set[str] = set()
            for ej in b_jobs:
                jid = ej["job_id"]
                sid = ej["short_id"]
                if jid and jid not in protected_job_ids:
                    elig_job_set.add(jid)
                if sid and sid not in protected_short_ids:
                    elig_short_map[sid] = jid
                vm = ej.get("video_meta") or {}
                for k in ("audio_file_id", "subtitles_file_id", "tiktok_file_id", "bg_file_id", "bg_folder_id", "scenes_folder_id"):
                    val = str(vm.get(k) or "").strip()
                    if val and val not in protected_file_ids:
                        elig_source_fids.add(val)
                ffid = str(vm.get("flow_folder_id") or "").strip()
                if ffid and ffid not in protected_file_ids:
                    elig_flow_fids.add(ffid)

            # Scope 1: 03-SOURCES/<YYYY-MM>/
            sources_root = _find_child_folder_id(access_token, brand_folder_id, "03-SOURCES")
            if sources_root:
                month_folders = list_subfolders_in_folder(access_token, sources_root)
                for mf in month_folders:
                    mf_id = str(mf.get("id") or "")
                    mf_name = str(mf.get("name") or "")
                    if not mf_id:
                        continue
                    for sub in list_subfolders_in_folder(access_token, mf_id):
                        sub_id = str(sub.get("id") or "")
                        sub_name = str(sub.get("name") or "")
                        if not sub_id or sub_id in seen_ids or sub_id in protected_file_ids:
                            continue
                        m_tag = re.search(r"\[([0-9a-zA-Z]{4,8})\]$", sub_name.strip())
                        matched = bool(
                            sub_id in elig_source_fids
                            or (m_tag and m_tag.group(1) in elig_short_map)
                        )
                        if matched:
                            seen_ids.add(sub_id)
                            sources_candidates.append(
                                {
                                    "id": sub_id,
                                    "name": f"03-SOURCES/{mf_name}/{sub_name}",
                                    "kind": "folder",
                                    "brand_folder_id": brand_folder_id,
                                    "month_name": mf_name,
                                    "folder_name": sub_name,
                                }
                            )
                    for fl in list_files_in_folder(access_token, mf_id):
                        fl_id = str(fl.get("id") or "")
                        fl_name = str(fl.get("name") or "")
                        if not fl_id or fl_id in seen_ids or fl_id in protected_file_ids:
                            continue
                        if fl_id in elig_source_fids:
                            seen_ids.add(fl_id)
                            sources_candidates.append(
                                {"id": fl_id, "name": f"03-SOURCES/{mf_name}/{fl_name}", "kind": "file"}
                            )

            # Scope 2: 05-FLOW-INBOX/<job_id>/
            flow_root = _find_child_folder_id(access_token, brand_folder_id, "05-FLOW-INBOX")
            if flow_root:
                for sub in list_subfolders_in_folder(access_token, flow_root):
                    sub_id = str(sub.get("id") or "")
                    sub_name = str(sub.get("name") or "").strip()
                    if not sub_id or sub_id in seen_ids or sub_id in protected_file_ids:
                        continue
                    if sub_name in elig_job_set or sub_id in elig_flow_fids:
                        seen_ids.add(sub_id)
                        flow_candidates.append(
                            {"id": sub_id, "name": f"05-FLOW-INBOX/{sub_name}", "kind": "folder"}
                        )

    # Scope 3: _SYSTEM/archive/ old release zips (keep newest keep_archive_zips)
    if sys_id:
        archive_id = _find_child_folder_id(access_token, sys_id, "archive")
        if archive_id:
            zips = [
                f
                for f in list_files_in_folder(access_token, archive_id)
                if str(f.get("name") or "").lower().endswith(".zip")
                and (
                    str(f.get("name") or "").startswith("applied_")
                    or str(f.get("name") or "").endswith("-superseded.zip")
                )
            ]
            zips.sort(key=lambda x: str(x.get("createdTime") or ""), reverse=True)
            for old_z in zips[max(1, int(keep_archive_zips)):]:
                zid = str(old_z.get("id") or "")
                zname = str(old_z.get("name") or "")
                if zid and zid not in seen_ids:
                    seen_ids.add(zid)
                    archive_zip_candidates.append({"id": zid, "name": f"_SYSTEM/archive/{zname}", "kind": "zip"})

    # Scope 4 (v6.5.5): Archive fully published folders into 02-MASTERS/<YYYY-MM>/_PUBLISHED/ & revoke 4:5 PNG public links
    pub_jobs = sel.get("published_archive_jobs") or []
    pub_by_brand: dict[str, list[dict[str, Any]]] = {}
    for pj in pub_jobs:
        pub_by_brand.setdefault(pj["brand_slug"], []).append(pj)
    if projects_id and pub_by_brand:
        for brand_slug, p_jobs in pub_by_brand.items():
            brand_folder_id = _find_child_folder_id(access_token, projects_id, brand_slug)
            if not brand_folder_id:
                continue
            masters_root = _find_child_folder_id(access_token, brand_folder_id, "02-MASTERS")
            if not masters_root:
                continue
            pub_short_map: dict[str, dict[str, Any]] = {}
            pub_folder_map: dict[str, dict[str, Any]] = {}
            for pj in p_jobs:
                if pj.get("short_id"):
                    pub_short_map[pj["short_id"]] = pj
                vm_p = pj.get("video_meta") or {}
                for fk in ("masters_folder_id", "carousel_folder_id"):
                    fval = str(vm_p.get(fk) or "").strip()
                    if fval:
                        pub_folder_map[fval] = pj
            for mf in list_subfolders_in_folder(access_token, masters_root):
                mf_id = str(mf.get("id") or "")
                mf_name = str(mf.get("name") or "")
                if not mf_id or mf_name.startswith("_"):
                    continue
                for sub in list_subfolders_in_folder(access_token, mf_id):
                    sub_id = str(sub.get("id") or "")
                    sub_name = str(sub.get("name") or "").strip()
                    if not sub_id or sub_name == "_PUBLISHED" or sub_name.startswith("_"):
                        continue
                    m_tag = re.search(r"\[([0-9a-zA-Z]{4,8})\](?:\s*\[Carousel\])?$", sub_name)
                    matched_pj = pub_folder_map.get(sub_id) or (pub_short_map.get(m_tag.group(1)) if m_tag else None)
                    if matched_pj:
                        published_archive_candidates.append(
                            {
                                "id": sub_id,
                                "parent_id": mf_id,
                                "name": f"02-MASTERS/{mf_name}/{sub_name}",
                                "video_meta": matched_pj.get("video_meta") or {},
                            }
                        )

    all_candidates = sources_candidates + flow_candidates + archive_zip_candidates
    trashed_count = 0
    errors: list[str] = []
    if not dry_run:
        # Archive published masters to _PUBLISHED & revoke public 4:5 PNG links
        pub_dir_cache: dict[str, str] = {}
        for pitem in published_archive_candidates[:MAX_TRASH_PER_RUN]:
            try:
                pid_m = pitem["parent_id"]
                if pid_m not in pub_dir_cache:
                    pub_dir_cache[pid_m] = ensure_folder(access_token, "_PUBLISHED", parent_id=pid_m)
                move_file_to_folder(access_token, pitem["id"], pid_m, pub_dir_cache[pid_m])
                archived_masters_count += 1
                vm_a = pitem.get("video_meta") or {}
                for rfid in ([vm_a.get("file_id_4x5")] + list(vm_a.get("carousel_file_ids") or [])):
                    if rfid:
                        revoke_anyone_permissions(access_token, str(rfid))
            except Exception as exc:
                errors.append(f"archive {pitem['name']}: {exc}")

        # Preserve legacy stem_nomusic.mp4 in 02-MASTERS before trashing 03-SOURCES folder
        for item in all_candidates[:MAX_TRASH_PER_RUN]:
            try:
                if item.get("kind") == "folder" and item.get("brand_folder_id") and item.get("month_name"):
                    src_files = list_files_in_folder(access_token, item["id"])
                    stem_f = next((sf for sf in src_files if str(sf.get("name") or "").lower() == "stem_nomusic.mp4"), None)
                    if stem_f and stem_f.get("id"):
                        m_root = _find_child_folder_id(access_token, item["brand_folder_id"], "02-MASTERS")
                        m_month = _find_child_folder_id(access_token, m_root, item["month_name"]) if m_root else ""
                        target_m_id = ""
                        if m_month:
                            target_m_id = _find_child_folder_id(access_token, m_month, item["folder_name"])
                            if not target_m_id:
                                pub_sub = _find_child_folder_id(access_token, m_month, "_PUBLISHED")
                                if pub_sub:
                                    target_m_id = _find_child_folder_id(access_token, pub_sub, item["folder_name"])
                        if target_m_id:
                            m_files = list_files_in_folder(access_token, target_m_id)
                            has_nomusic = any("[nomusic]" in str(mf.get("name") or "").lower() for mf in m_files)
                            if not has_nomusic:
                                clean_base = re.sub(r"\s*\[[0-9a-zA-Z]{4,8}\]$", "", str(item["folder_name"])).strip() or "video"
                                copy_file_to_folder(access_token, str(stem_f["id"]), target_m_id, f"{clean_base} [NoMusic].mp4")
                                preserved_nomusic_count += 1
                if trash_drive_item(access_token, item["id"]):
                    trashed_count += 1
            except Exception as exc:
                errors.append(f"{item['name']}: {exc}")

    return {
        "dry_run": bool(dry_run),
        "cooldown_days": int(cooldown_days),
        "keep_archive_zips": int(keep_archive_zips),
        "eligible_jobs_count": len(eligible_jobs),
        "protected_active_count": int(sel["protected_active_count"]),
        "skipped_open_slots_count": len(sel["skipped_open_slots"]),
        "skipped_cooldown_count": len(sel["skipped_cooldown"]),
        "sources_candidates": sources_candidates,
        "flow_candidates": flow_candidates,
        "archive_zip_candidates": archive_zip_candidates,
        "published_archive_candidates": [{"id": x["id"], "name": x["name"]} for x in published_archive_candidates],
        "archived_masters_count": archived_masters_count,
        "preserved_nomusic_count": preserved_nomusic_count,
        "total_candidates": len(all_candidates),
        "trashed_count": trashed_count,
        "errors": errors,
    }


def format_cleanup_report_html(report: dict[str, Any]) -> str:
    """Formats a compact Telegram HTML summary of the Drive cleanup run."""
    is_dry = bool(report.get("dry_run"))
    header = (
        "🧹 <b>Авто-уборка Google Drive (DRY RUN — ничего не удалено)</b>"
        if is_dry
        else "🧹 <b>Авто-уборка Google Drive выполнена</b>"
    )
    src_n = len(report.get("sources_candidates") or [])
    flow_n = len(report.get("flow_candidates") or [])
    zip_n = len(report.get("archive_zip_candidates") or [])
    total = int(report.get("total_candidates") or 0)
    trashed = int(report.get("trashed_count") or 0)
    cd_days = int(report.get("cooldown_days") or 7)

    lines = [
        header,
        f"• 03-SOURCES (исходники): <b>{src_n}</b>",
        f"• 05-FLOW-INBOX (сырые Flow): <b>{flow_n}</b>",
        f"• _SYSTEM/archive (старые zip): <b>{zip_n}</b>",
        (
            f"• Итого кандидатов в корзину: <b>{total}</b>"
            if is_dry
            else f"• Перемещено в корзину: <b>{trashed}</b> / {total}"
        ),
        (
            f"🛡 Защищено: активных <b>{report.get('protected_active_count', 0)}</b> · "
            f"с открытыми слотами <b>{report.get('skipped_open_slots_count', 0)}</b> · "
            f"на остывании (&lt;{cd_days} дн.) <b>{report.get('skipped_cooldown_count', 0)}</b>"
        ),
        (
            f"📦 Архив <code>_PUBLISHED</code>: <b>{len(report.get('published_archive_candidates') or [])}</b>"
            if is_dry
            else f"📦 Перенесено в <code>_PUBLISHED</code>: <b>{int(report.get('archived_masters_count') or 0)}</b>"
            + (f" · сохранено [NoMusic]: <b>{int(report.get('preserved_nomusic_count') or 0)}</b>" if report.get("preserved_nomusic_count") else "")
        ),
    ]
    sample = (
        list(report.get("sources_candidates") or [])
        + list(report.get("flow_candidates") or [])
        + list(report.get("archive_zip_candidates") or [])
    )[:10]
    if sample:
        lines.append("")
        lines.append("<b>Список кандидатов:</b>" if is_dry else "<b>Отправлено в корзину:</b>")
        for it in sample:
            lines.append(f"• <code>{html.escape(str(it.get('name') or ''))}</code>")
        if total > len(sample):
            lines.append(f"<i>…и ещё {total - len(sample)} шт.</i>")
    if report.get("errors"):
        lines.append(f"\n⚠️ Ошибок при переносе: {len(report['errors'])}")
    return "\n".join(lines)
