"""Shared HTTP retry helper for MediaLoop OS Python modules.

Handles transient network drops (ConnectionResetError / RemoteDisconnected /
IncompleteRead / URLError) and retryable HTTP statuses (429, 500, 502, 503, 504)
with exponential backoff + jitter. Non-retryable 4xx errors propagate immediately.
"""

from __future__ import annotations

import http.client
import random
import socket
import time
import urllib.error
import urllib.request
from typing import Any

RETRYABLE_HTTP_CODES = {429, 500, 502, 503, 504}


def _retry_after_seconds(err: urllib.error.HTTPError) -> float | None:
    try:
        hdr = err.headers.get("Retry-After") if err.headers else None
        if hdr is not None:
            val = float(str(hdr).strip())
            if 0 < val <= 30:
                return val
    except Exception:
        pass
    return None


def urlopen_with_retry(
    req: Any,
    timeout: float = 60,
    max_attempts: int = 4,
    base_delay: float = 1.5,
) -> Any:
    """Drop-in replacement for urllib.request.urlopen with transient retries."""
    last_exc: Exception | None = None
    for attempt in range(1, max(1, max_attempts) + 1):
        try:
            return urllib.request.urlopen(req, timeout=timeout)
        except urllib.error.HTTPError as exc:
            if exc.code not in RETRYABLE_HTTP_CODES or attempt >= max_attempts:
                raise
            last_exc = exc
            delay = _retry_after_seconds(exc)
            if delay is None:
                delay = base_delay * (2 ** (attempt - 1)) + random.uniform(0.0, 0.5)
            time.sleep(min(delay, 20.0))
        except (
            urllib.error.URLError,
            http.client.HTTPException,
            ConnectionResetError,
            BrokenPipeError,
            TimeoutError,
            socket.timeout,
            OSError,
        ) as exc:
            if attempt >= max_attempts:
                raise
            last_exc = exc
            delay = base_delay * (2 ** (attempt - 1)) + random.uniform(0.0, 0.5)
            time.sleep(min(delay, 15.0))
    if last_exc is not None:
        raise last_exc
    raise RuntimeError("urlopen_with_retry exhausted without result")
