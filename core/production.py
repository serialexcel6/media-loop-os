"""Stage 1 progress and reconciliation. Never repeat media generation or Telegram sends."""

import json
import uuid


def make_checkpoint(request, enabled, job_id, brand, mode):
    run = uuid.uuid4().hex
    path = f"/api/jobs/{job_id}"

    def checkpoint(step, **data):
        if not enabled:
            return
        payload = dict(run=run, brand=brand, step=step, **data)
        attempts = 2 if step == "finish" else 1
        for _ in range(attempts):
            result = request("POST", path + "/production", payload)
            if result and result.get("ok"):
                return
            if step not in ("start", "finish"):
                break
            row = request("GET", path) or {}
            if row.get("brand_slug") != brand:
                break
            status = "waiting_flow_assets" if mode.endswith("_kit") else "pending_approval"
            if step == "finish" and row.get("status") == status and data["mid"] and row.get("telegram_message_id") == data["mid"]:
                return
            if row.get("status") != "queued":
                break
            try:
                current = json.loads(row.get("video_meta_json") or "{}")["_stage1"]
            except (TypeError, ValueError, KeyError):
                break
            if not isinstance(current, dict) or current.get("run") != run or current.get("failed") or current.get("ticket"):
                break
            if step == "start":
                return
            # Only repeat the conditional registration for the exact run with saved media.
            if not current.get("media"):
                break
        raise RuntimeError(f"Production checkpoint rejected at {step}")

    return checkpoint
