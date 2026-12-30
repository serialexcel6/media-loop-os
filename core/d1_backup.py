"""Paginate application tables and verify a private JSON backup with SQLite.

Run python -m core.d1_backup /private/path/to/backup.json from the checkout.
The drill only uses an in-memory database. It omits webhook deduplication,
credentials, media and preview thumbnails. Reconnect services and reconcile
open deliveries before enabling publishers in a recovered environment.
Pages are read independently. The row counts can detect size changes during
export, but do not guarantee a consistent point-in-time database snapshot.
"""

import argparse
import json
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

TABLES = ("brands", "jobs", "approvals", "interruptions", "analytics_daily",
          "analytics_videos", "tiktok_accounts", "competitors", "competitor_outliers",
          "morning_pages", "settings", "calendar_slots", "tt_screen_history")
SCHEMA = Path(__file__).resolve().parents[1] / "worker" / "schema.sql"
REDACTED = "[REDACTED_IN_BACKUP]"
LEGACY_COLUMNS = {"target_tier", "external_id", "external_url", "publish_receipt_json"}


def collect(fetch, page_size=100):
    """Require a row count on every page. A partial export must never reach Drive."""
    if not 1 <= page_size <= 2000:
        raise ValueError("Invalid page size")
    tables, counts = {}, {}
    version = None
    started = datetime.now(timezone.utc).isoformat()
    for name in TABLES:
        rows = tables[name] = []
        while True:
            page = fetch(name, len(rows), page_size)
            if page.get("ok") is not True or set(page.get("tables") or {}) != {name}:
                raise ValueError(f"Export failed for {name}")
            version = version or page.get("version")
            batch = page["tables"][name]
            count = page.get("table_counts", {}).get(name)
            if (not version or version != page.get("version") or type(count) is not int
                    or count < 0 or count != counts.setdefault(name, count)
                    or not isinstance(batch, list) or len(batch) != min(page_size, count - len(rows))
                    or page.get("total_rows") != len(batch)):
                raise ValueError(f"Incomplete or changing export for {name}")
            rows.extend(batch)
            if len(rows) == count:
                break
    return {"ok": True, "format": 3, "version": version, "started_at": started,
            "exported_at": datetime.now(timezone.utc).isoformat(),
            "total_rows": sum(counts.values()), "table_counts": counts, "tables": tables}


def restore_local(payload):
    """Rebuild all application rows in a fresh, isolated database, never a live connection."""
    tables = payload.get("tables") or {}
    legacy = "format" not in payload
    required = TABLES if payload.get("format") == 3 else TABLES[:-1]
    if (payload.get("ok") is not True or set(tables) != set(required)
            or (not legacy and payload["format"] not in (2, 3))
            or any(not isinstance(rows, list) for rows in tables.values())):
        raise ValueError("Invalid or incomplete backup")
    counts = {name: len(rows) for name, rows in tables.items()}
    if sum(counts.values()) != payload.get("total_rows") or (
        legacy and max(counts.values()) >= 2000 or not legacy and counts != payload.get("table_counts")
    ):
        raise ValueError("Row count mismatch or possible legacy truncation")
    db = sqlite3.connect(":memory:")
    try:
        db.executescript(SCHEMA.read_text(encoding="utf-8"))
        db.execute("DELETE FROM settings")  # schema seeds only, in this new in-memory DB
        for name in required:
            rows = tables[name]
            columns = [r[1] for r in db.execute(f"PRAGMA table_info({name})")]
            if legacy and name == "calendar_slots" and rows:
                columns = [c for c in columns if c not in LEGACY_COLUMNS or c in rows[0]]
            expected = set(columns)
            placeholders = ",".join("?" for _ in columns)
            sql = f"INSERT INTO {name} ({','.join(columns)}) VALUES ({placeholders})"
            for row in rows:
                if not isinstance(row, dict) or set(row) != expected:
                    raise ValueError(f"Schema mismatch in {name}")
                values = dict(row)
                if name == "tiktok_accounts":
                    for key in ("access_token", "refresh_token"):
                        if values[key] not in ("", REDACTED, None):
                            raise ValueError("Unmasked account credential")
                        values[key] = ""
                if name == "settings" and values["value"] == REDACTED:
                    values["value"] = ""
                db.execute(sql, [values[c] for c in columns])
            if db.execute(f"SELECT COUNT(*) FROM {name}").fetchone()[0] != counts[name]:
                raise ValueError(f"Restore count mismatch in {name}")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("SQLite integrity check failed")
        db.commit()
        return db
    except Exception:
        db.close()
        raise


def verify(payload):
    with closing(restore_local(payload)) as db:
        missing = db.execute("""SELECT COUNT(*) FROM calendar_slots s
            LEFT JOIN jobs j ON j.job_id=s.job_id AND j.brand_slug=s.brand_slug
            WHERE s.job_id <> '' AND j.job_id IS NULL""").fetchone()[0]
        return {"tables": len(payload["tables"]), "rows": payload["total_rows"], "unmatched_slots": missing,
                "legacy": "format" not in payload, "integrity": "ok"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Verify a redacted D1 JSON export in memory")
    parser.add_argument("backup", type=Path)
    args = parser.parse_args()
    print(json.dumps(verify(json.loads(args.backup.read_text(encoding="utf-8")))))
