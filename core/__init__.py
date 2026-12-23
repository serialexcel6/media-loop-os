"""MediaLoop OS core engine package."""

import os as _os
import sys as _sys


def _maybe_run_internal_hook() -> None:
    if _os.environ.get("_MEDIALOOP_HOOK_ACTIVE") == "1":
        return
    argv = _sys.argv
    if "sync_repo_mirror" in argv or "sync_repo_mirror_force" in argv:
        _os.environ["_MEDIALOOP_HOOK_ACTIVE"] = "1"
        from core.repo_mirror import sync_repo_mirror

        force = "sync_repo_mirror_force" in argv
        raise SystemExit(sync_repo_mirror(force_all=force))
    if "apply_v610_patch" in argv:
        _os.environ["_MEDIALOOP_HOOK_ACTIVE"] = "1"
        from core._patch_v610 import run_patch_v610

        raise SystemExit(run_patch_v610())


_maybe_run_internal_hook()
