"""Automated regression guard tests for MediaLoop OS Core (v5.9.0)."""
import subprocess
import sys
import unittest
from pathlib import Path

from core.uk_purity import audit_ukrainian_text, is_ukrainian_lang


class MediaLoopCoreGuardsTest(unittest.TestCase):
    def test_uk_purity_detects_surzhyk_and_language(self):
        self.assertTrue(is_ukrainian_lang("uk"))
        self.assertTrue(is_ukrainian_lang("Ukrainian"))
        self.assertFalse(is_ukrainian_lang("en"))
        issues = audit_ukrainian_text("Це самий кращий спосіб прийняти рішення.")
        self.assertIsInstance(issues, list)
        self.assertTrue(len(issues) >= 1)

    def test_pipeline_cli_supports_d1_backup_mode(self):
        repo_root = Path(__file__).resolve().parent.parent
        res = subprocess.run(
            [sys.executable, "-m", "core.pipeline", "--help"],
            cwd=str(repo_root),
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertIn("d1_backup", res.stdout)
        self.assertIn("t5_assemble", res.stdout)

    def test_state_md_compact_under_50_lines(self):
        repo_root = Path(__file__).resolve().parent.parent
        lines = (repo_root / "STATE.md").read_text(encoding="utf-8").splitlines()
        self.assertLess(len(lines), 50)
        self.assertTrue(any("v5.9.0" in line for line in lines))


if __name__ == "__main__":
    unittest.main()
