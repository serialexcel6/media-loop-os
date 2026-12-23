"""Automated regression guard tests for MediaLoop OS Core (v5.9.1)."""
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

    def test_v591_critical_invariants(self):
        repo_root = Path(__file__).resolve().parent.parent
        pub_src = (repo_root / "core" / "publish.py").read_text(encoding="utf-8")
        self.assertLess(pub_src.index("tt_mode = "), pub_src.index("need_media_download = "))
        self.assertIn('tt_mode in ("inbox", "inbox_draft")', pub_src)
        pipe_src = (repo_root / "core" / "pipeline.py").read_text(encoding="utf-8")
        self.assertNotIn("X-API-Secret", pipe_src)
        self.assertIn('qa_info["subtitles_file_id"]', pipe_src)
        gd_src = (repo_root / "core" / "gdrive.py").read_text(encoding="utf-8")
        self.assertNotIn("ROOT_FOLDER_NAME", gd_src)
        rnd_src = (repo_root / "core" / "render.py").read_text(encoding="utf-8")
        self.assertIn("&H0083B4D4&", rnd_src)
        self.assertNotIn("&H0066D1FF&", rnd_src)

    def test_state_md_compact_under_50_lines(self):
        repo_root = Path(__file__).resolve().parent.parent
        lines = (repo_root / "STATE.md").read_text(encoding="utf-8").splitlines()
        self.assertLess(len(lines), 50)
        self.assertTrue(any("v6.1.0" in line for line in lines))

    def test_v600_dual_png_and_organic_noir_blending(self):
        import tempfile
        from PIL import Image
        from core.cards import render_t1_dual, render_t2_dual
        sample_script = {
            "title": "4 фрази проти тихого тиску",
            "pitch_summary": "Коли співрозмовник маскує докір під жарт.",
            "hook": "Тобі здалося, я просто пожартував — як відповісти спокійно?",
            "key_points": [
                "Поверни **сенс фрази** без виправдань і крику.",
                "Витримай **коротку паузу** перед відповіддю.",
                "Зафіксуй **особисту межу** одним реченням.",
            ],
            "t1_closing": "А яка фраза **найчастіше вибиває** тебе з рівноваги?",
            "research_basis": "Дослідження деескалації у міжособистісних конфліктах.",
            "carousel_slides": [
                {"headline": "Я просто пожартував", "body": "Запитай спокійно: **у чому саме жарт?** Тиск зникає миттєво."},
                {"headline": "Ти занадто чутливий", "body": "Відповідь: **я чітко бачу різницю** між гумором і неповагою."},
                {"headline": "Я ж як краще", "body": "Відповідь: **дякую, але це рішення** я ухвалю самостійно."},
            ],
        }
        with tempfile.TemporaryDirectory() as td:
            td_p = Path(td)
            bg = td_p / "test_noir.jpg"
            Image.new("RGB", (768, 1024), (90, 82, 74)).save(bg, format="JPEG")
            t1 = render_t1_dual(sample_script, td_p / "t1", bg_image=None, brand_label="UA.DARKMIND")
            t1_1 = render_t1_dual(sample_script, td_p / "t1_1", bg_image=bg, brand_label="UA.DARKMIND")
            self.assertEqual(Image.open(t1["9x16"]).size, (1080, 1920))
            self.assertEqual(Image.open(t1["4x5"]).size, (1080, 1350))
            self.assertEqual(Image.open(t1_1["9x16"]).size, (1080, 1920))
            self.assertEqual(Image.open(t1_1["4x5"]).size, (1080, 1350))
            # Top edge of T1.1 must melt cleanly to matte obsidian #0E0F11 (no sharp border)
            self.assertEqual(Image.open(t1_1["9x16"]).getpixel((540, 10)), (14, 15, 17))
            t2 = render_t2_dual(sample_script, td_p / "t2", bg_images=None, brand_label="UA.DARKMIND")
            t2_1 = render_t2_dual(sample_script, td_p / "t2_1", bg_images=[bg] * 5, brand_label="UA.DARKMIND")
            self.assertEqual(len(t2["slides_4x5"]), 5)
            self.assertEqual(len(t2["slides_9x16"]), 5)
            self.assertTrue(t2["cover_4x5"].is_file())
            self.assertEqual(len(t2_1["slides_4x5"]), 5)
            self.assertEqual(Image.open(t2_1["slides_4x5"][0]).size, (1080, 1350))
            self.assertEqual(Image.open(t2_1["slides_9x16"][0]).size, (1080, 1920))
            from core.uk_purity import audit_ukrainian_text
            hits = audit_ukrainian_text("Ви зможете попередити можливий біль.")
            self.assertTrue(any("попередити" in h["found"].lower() for h in hits))
            from core.pipeline import _extract_preview_thumb_b64
            self.assertTrue(len(_extract_preview_thumb_b64(t1_1["9x16"], td_p)) > 100)
            th_src = (Path(__file__).resolve().parent / "telegram_handoff.py").read_text(encoding="utf-8")
            self.assertIn("<blockquote expandable>", th_src)
            self.assertIn("🏛 Разбор ИИ", th_src)

    def test_v592_ux_and_security_invariants(self):
        repo_root = Path(__file__).resolve().parent.parent
        tg_src = (repo_root / "core" / "telegram_handoff.py").read_text(encoding="utf-8")
        self.assertIn("edit_menu:{job_id}", tg_src)
        br_src = (repo_root / "core" / "brain.py").read_text(encoding="utf-8")
        self.assertNotIn("?key={api_key}", br_src)
        self.assertIn("x-goog-api-key", br_src)
        st_src = (repo_root / "core" / "strategist.py").read_text(encoding="utf-8")
        self.assertNotIn("queue_view:14d", st_src)


if __name__ == "__main__":
    unittest.main()
