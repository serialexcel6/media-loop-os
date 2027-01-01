import sys
import unittest
from unittest.mock import Mock, patch

from core import media_probe as probe, publish


class MediaProbeTests(unittest.TestCase):
    def test_preflight_cli_never_publishes(self):
        ticket = "a" * 36
        tasks = [{"ids": ["a", "b"], "key": "one", "youtube": False},
                 {"ids": ["a"], "key": "two", "youtube": True}]
        request = Mock(return_value={"tasks": tasks})
        grant = ("ok", {"access_token": "private", "scope": "https://www.googleapis.com/auth/youtube.upload"})
        with patch.object(sys, "argv", ["publish", "--only", "preflight", "--job-id", ticket]), \
                patch.object(publish, "_worker_request", request), patch.object(probe, "grant", return_value=grant), \
                patch.object(probe, "drive_check", side_effect=lambda token, item: "ok" if item == "a" else "missing") as check:
            self.assertEqual(publish.main(), 0)
        self.assertEqual(check.call_count, 2)
        self.assertEqual(request.call_count, 2)
        request.assert_called_with("POST", "/api/calendar/probe", {
            "ticket": ticket, "results": {"one": "missing", "two": "ok"}})

    def test_drive_only_reads_a_prefix(self):
        with patch.object(probe, "read", return_value=(206, b"preview")) as read:
            self.assertEqual(probe.drive_check("token", "file_1"), "ok")
            self.assertEqual(read.call_args.args[2]["Range"], "bytes=0-15")
            self.assertEqual(read.call_args.kwargs["limit"], 16)
            self.assertEqual(probe.drive_check("token", "../bad"), "unknown")
            read.assert_called_once()
            for status, expected in [(404, "missing"), (401, "auth"), (503, "unknown"), (200, "missing")]:
                read.return_value = (status, b"")
                self.assertEqual(probe.drive_check("token", "file_1"), expected)

    def test_scope_and_invalid_ticket(self):
        self.assertEqual(probe.youtube_check(lambda name: ("ok", {"scope": "read"})), "auth")
        request = Mock()
        self.assertEqual(probe.run_probe("job", request), 2)
        request.assert_not_called()
