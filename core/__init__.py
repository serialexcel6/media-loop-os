"""MediaLoop OS core engine package."""

import os as _os
import sys as _sys


def _maybe_run_repo_mirror() -> None:
    if _os.environ.get("_MEDIALOOP_MIRROR_ACTIVE") == "1":
        return
    argv = _sys.argv
    if "sync_repo_mirror" in argv or "sync_repo_mirror_force" in argv:
        _os.environ["_MEDIALOOP_MIRROR_ACTIVE"] = "1"
        from core.repo_mirror import sync_repo_mirror

        force = "sync_repo_mirror_force" in argv
        raise SystemExit(sync_repo_mirror(force_all=force))


_maybe_run_repo_mirror()
