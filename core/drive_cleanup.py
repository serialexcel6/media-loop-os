"""Inspect completed job assets without modifying them.

Only an explicit cleanup can trash old release ZIPs in _SYSTEM/archive.
Source files, Flow folders, masters and access permissions are review-only.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import html
import json
import re
import urllib.request
import urllib.parse
from typing import Any

from core.i18n import t
from core.gdrive import (
    PROJECT_ROOT_FOLDER,
    PROJECTS_FOLDER,
    SYSTEM_FOLDER,
    _urlopen_read_with_retry,
    _drive_json,
    list_files_in_folder,
    list_subfolders_in_folder,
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
                "brand_slug": str(jb.get("brand_slug") or "default").strip(),
                "status": status,
                "short_id": sid,
                "title": title,
                "video_meta": meta,
            }
        )

    return {
        "eligible_jobs": eligible_jobs,
        "skipped_open_slots": skipped_open_slots,
        "skipped_cooldown": skipped_cooldown,
        "protected_active_count": protected_active_count,
        "protected_job_ids": protected_job_ids,
        "protected_short_ids": protected_short_ids,
        "protected_file_ids": protected_file_ids,
    }


def _find_child_folder_id(access_token: str, parent_id: str, name: str) -> str:
    matches = [sf for sf in list_subfolders_in_folder(access_token, parent_id)
               if sf.get("name") == name]
    if len(matches) > 1:
        raise ValueError("Ambiguous Drive folder")
    return str(matches[0]["id"]) if matches else ""


def _project_root(access_token: str) -> str:
    query = f"name = '{PROJECT_ROOT_FOLDER}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
    params = urllib.parse.urlencode({"q": query, "fields": "nextPageToken,files(id)", "pageSize": "2"})
    result = _drive_json(access_token, f"https://www.googleapis.com/drive/v3/files?{params}")
    if len(result.get("files", [])) != 1 or result.get("nextPageToken"):
        raise ValueError("Missing or ambiguous project root")
    return result["files"][0]["id"]


def run_drive_cleanup(
    access_token: str,
    payload: dict[str, Any],
    *,
    cooldown_days: int = 7,
    keep_archive_zips: int = 3,
    dry_run: bool = True,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """Review job assets. Explicit apply is restricted to old release archives."""
    if not dry_run:
        from core.d1_backup import verify
        check = verify(payload)
        if check["legacy"] or check["unmatched_slots"]:
            raise ValueError("Cleanup requires a verified current export")
    sel = select_cleanup_eligible_jobs(payload, cooldown_days=cooldown_days, now_utc=now_utc)
    eligible_jobs: list[dict[str, Any]] = sel["eligible_jobs"]
    protected_job_ids: set[str] = sel["protected_job_ids"]
    protected_short_ids: set[str] = sel["protected_short_ids"]
    protected_file_ids: set[str] = sel["protected_file_ids"]

    sources_candidates: list[dict[str, str]] = []
    flow_candidates: list[dict[str, str]] = []
    archive_zip_candidates: list[dict[str, str]] = []
    seen_ids: set[str] = set()

    root_id = _project_root(access_token)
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
                    if not mf_id or not re.fullmatch(r"[0-9]{4}-(0[1-9]|1[0-2])", mf_name):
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
                if _parse_iso_utc(f.get("createdTime")) and str(f.get("name") or "").lower().endswith(".zip")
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

    trashed = []
    errors = []
    if not dry_run:
        for item in archive_zip_candidates[:MAX_TRASH_PER_RUN]:
            try:
                if not trash_drive_item(access_token, item["id"]):
                    raise RuntimeError("No trash confirmation")
                trashed.append(item)
            except Exception:
                errors.append(item["name"])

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
        "trashed": trashed,
        "total_candidates": len(archive_zip_candidates),
        "trashed_count": len(trashed),
        "errors": errors,
    }


def format_cleanup_report_html(report: dict[str, Any], lang: str | None = None) -> str:
    """Formats a compact localized Telegram HTML summary of the Drive cleanup run."""
    is_dry = bool(report.get("dry_run"))
    header = t("clean_hdr_dry", lang=lang) if is_dry else t("clean_hdr_apply", lang=lang)
    src_n = len(report.get("sources_candidates") or [])
    flow_n = len(report.get("flow_candidates") or [])
    zip_n = len(report.get("archive_zip_candidates") or [])
    total = int(report.get("total_candidates") or 0)
    trashed = int(report.get("trashed_count") or 0)
    cd_days = int(report.get("cooldown_days") or 7)
    lines = [
        header,
        t("clean_sources", lang=lang, n=src_n),
        t("clean_flow", lang=lang, n=flow_n),
        t("clean_zips", lang=lang, n=zip_n),
        t("clean_total_dry", lang=lang, total=total) if is_dry else t("clean_total_apply", lang=lang, trashed=trashed, total=total),
        t(
            "clean_protected",
            lang=lang,
            active=report.get("protected_active_count", 0),
            open_slots=report.get("skipped_open_slots_count", 0),
            days=cd_days,
            cooldown=report.get("skipped_cooldown_count", 0),
        ),
        t("clean_review_only", lang=lang),
    ]
    listed = report.get("archive_zip_candidates" if is_dry else "trashed") or []
    sample = listed[:10]
    if sample:
        lines.append("")
        lines.append(t("clean_list_dry", lang=lang) if is_dry else t("clean_list_apply", lang=lang))
        for it in sample:
            lines.append(f"• <code>{html.escape(str(it.get('name') or ''))}</code>")
        if len(listed) > len(sample):
            lines.append(t("clean_more", lang=lang, n=len(listed) - len(sample)))
    if report.get("errors"):
        lines.append(t("clean_errors", lang=lang, n=len(report["errors"])))
    return "\n".join(lines)
