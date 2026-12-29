import sqlite3
import unittest
from unittest.mock import patch

from core import tiktok_screens as tt


class Screens(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.t = dict(brand="a", post_id="1", kind="carousel", axis_end=3,
                      published="2025-01-01", received="2025-01-03")
        self.d = dict(updated="2025-01-02", views=1234, comments=0)

    def test_views(self):
        self.assertIsNone(tt._views("12K", "12.3K"))
        self.assertEqual(tt._views("1,234", "1.2K"), 1234)
        with self.assertRaises(ValueError):
            tt._views("1,834", "1.2K")
        for invalid in ("", "1,2", "-1", "1.2"):
            with self.assertRaises(ValueError):
                tt._count(invalid)

    def test_history(self):
        self.assertEqual(tt._save(self.db, self.t, self.d), "saved")
        full = dict(self.d, estimated_retention_pct=[100, 49, 32])
        self.assertEqual(tt._save(self.db, self.t, full), "enriched")
        for item in (self.d, full):
            self.assertEqual(tt._save(self.db, self.t, item), "duplicate")
        with self.assertRaises(ValueError):
            tt._save(self.db, self.t, dict(full, comments=1))
        tt._save(self.db, dict(self.t, brand="b"), self.d)
        tt._save(self.db, self.t, dict(self.d, updated="2025-01-03"))
        self.assertEqual(self.db.execute("SELECT count(*) FROM tt_screen_history").fetchone()[0], 3)

    def test_confirmation(self):
        with patch.object(tt, "preview", return_value=(self.d, "digest")):
            self.assertEqual(tt.ingest(self.db, self.t, [])["review"], self.d)
            with self.assertRaises(ValueError):
                tt.ingest(self.db, self.t, [], "wrong")
            self.assertFalse(self.db.execute("SELECT name FROM sqlite_master").fetchall())
            self.assertEqual(tt.ingest(self.db, self.t, [], "digest"), "saved")

    def test_overview(self):
        cells = ["02.01.2025.", "1,234", "1.2K", "34", "0", "4", "9"]
        with patch.object(tt, "_read", side_effect=cells + ["1.8/3", "5"]):
            data = tt._overview(None, "carousel")
            self.assertEqual(data["comments"], 0)
            self.assertEqual(data["photos"], 3)
            self.assertNotIn("completion_pct", data)
        with patch.object(tt, "_read", side_effect=cells + ["42.3%", "12.6", "8"]):
            data = tt._overview(None, "video")
            self.assertEqual(data["completion_pct"], 42.3)
            self.assertEqual(data["avg_seconds"], 12.6)
        with patch.object(tt, "_read", side_effect=cells + ["101%"]):
            with self.assertRaises(ValueError):
                tt._overview(None, "video")

    def test_chart_guards(self):
        try:
            import numpy as np
        except ImportError:
            self.skipTest("optional image dependencies")
        img = np.full((900, 1290, 3), 255, dtype=np.uint8)
        img[300:477, 103] = [0, 110, 220]
        img[476:479, 110:1100] = 206
        img[388:391, 106:1098] = [0, 110, 220]
        with patch.object(tt, "_read", side_effect=["100%", "3"]):
            points = tt._curve(img, "carousel", 3)
            self.assertEqual(len(points), 3)
            self.assertAlmostEqual(points[-1], 50, delta=1)
        for labels in (["40%"], ["100%", "4"], ["100%", "00:03"]):
            with patch.object(tt, "_read", side_effect=labels):
                with self.assertRaises(ValueError):
                    tt._curve(img, "carousel", 3)
