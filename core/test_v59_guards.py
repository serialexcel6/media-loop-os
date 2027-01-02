"""Automated regression guard tests for MediaLoop OS Core (v5.9.1)."""
import subprocess
import sys
import unittest
from pathlib import Path

from core.uk_purity import audit_ukrainian_text, is_ukrainian_lang


class MediaLoopCoreGuardsTest(unittest.TestCase):
    def test_platform_copy_with_embedded_tags(self):
        from core.captions import caption
        script = {"instagram_hashtags": ["#\u043e\u0441\u043e\u0431\u0438\u0441\u0442\u0456\u043c\u0435\u0436\u0456", "#\u0411\u041b\u041e\u0413"]}
        body = "\u041e\u0441\u043e\u0431\u0438\u0441\u0442\u0456 \u043c\u0435\u0436\u0456 https://example.org/#shorts\n#\u0431\u043b\u043e\u0433 #\u043e\u0441\u043e\u0431\u0438\u0441\u0442\u0456\u043c\u0435\u0436\u0456 #shorts_youtube #reelsUA"
        self.assertEqual(caption("instagram", body, script),
                         "\u041e\u0441\u043e\u0431\u0438\u0441\u0442\u0456 \u043c\u0435\u0436\u0456 https://example.org/#shorts\n\n#\u043e\u0441\u043e\u0431\u0438\u0441\u0442\u0456\u043c\u0435\u0436\u0456 #\u0431\u043b\u043e\u0433")

    def test_uk_purity_detects_surzhyk_and_language(self):
        self.assertTrue(is_ukrainian_lang("uk"))
        self.assertTrue(is_ukrainian_lang("Ukrainian"))
        self.assertFalse(is_ukrainian_lang("en"))
        sample_rules = [{"wrong": "bad phrase", "right": "clean phrase", "note": "test"}]
        issues = audit_ukrainian_text("This uses a bad phrase here.", rules=sample_rules)
        self.assertIsInstance(issues, list)
        self.assertEqual(len(issues), 1)
        self.assertEqual(issues[0]["suggestion"], "clean phrase")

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
        self.assertTrue(any("v6.8.2" in line for line in lines))

    def test_v600_dual_png_and_organic_noir_blending(self):
        import tempfile
        from PIL import Image
        from core.cards import render_t1_dual, render_t2_dual
        sample_script = {
            "title": "4 phrases against quiet pressure",
            "pitch_summary": "When someone disguises a jab as a joke.",
            "hook": "I was just joking \u2014 how to respond calmly?",
            "key_points": [
                "Reflect the **exact phrase** without excuses or shouting.",
                "Hold a **brief pause** before answering.",
                "State your **personal boundary** in one sentence.",
            ],
            "t1_closing": "Which phrase **throws you off balance** most often?",
            "research_basis": "Research on de-escalation in interpersonal conflicts.",
            "carousel_slides": [
                {"headline": "I was just joking", "body": "Ask calmly: **what is the joke?** The pressure drops instantly."},
                {"headline": "You are too sensitive", "body": "Reply: **I see the difference** between humor and disrespect."},
                {"headline": "I only meant well", "body": "Reply: **thanks, but I will make** this decision myself."},
            ],
        }
        with tempfile.TemporaryDirectory() as td:
            td_p = Path(td)
            bg = td_p / "test_noir.jpg"
            Image.new("RGB", (768, 1024), (90, 82, 74)).save(bg, format="JPEG")
            t1 = render_t1_dual(sample_script, td_p / "t1", bg_image=None, brand_label="DEMO.BRAND")
            t1_1 = render_t1_dual(sample_script, td_p / "t1_1", bg_image=bg, brand_label="DEMO.BRAND")
            with Image.open(t1["9x16"]) as im:
                self.assertEqual(im.size, (1080, 1920))
            with Image.open(t1["4x5"]) as im:
                self.assertEqual(im.size, (1080, 1350))
            with Image.open(t1_1["9x16"]) as im:
                self.assertEqual(im.size, (1080, 1920))
                # Top edge of T1.2 must melt cleanly to matte obsidian #0E0F11 (no sharp border)
                self.assertEqual(im.getpixel((540, 10)), (14, 15, 17))
            with Image.open(t1_1["4x5"]) as im:
                self.assertEqual(im.size, (1080, 1350))
            t2 = render_t2_dual(sample_script, td_p / "t2", bg_images=None, brand_label="DEMO.BRAND")
            t2_1 = render_t2_dual(sample_script, td_p / "t2_1", bg_images=[bg] * 5, brand_label="DEMO.BRAND")
            self.assertEqual(len(t2["slides_4x5"]), 5)
            self.assertEqual(len(t2["slides_9x16"]), 5)
            self.assertTrue(t2["cover_4x5"].is_file())
            self.assertEqual(len(t2_1["slides_4x5"]), 5)
            with Image.open(t2_1["slides_4x5"][0]) as im:
                self.assertEqual(im.size, (1080, 1350))
            with Image.open(t2_1["slides_9x16"][0]) as im:
                self.assertEqual(im.size, (1080, 1920))
            for bundle in (t2, t2_1):
                for ratio, size in (("4x5", (1080,1350)), ("9x16", (1080,1920))):
                    slides = bundle["slides_"+ratio]
                    self.assertEqual(len(set(slides)),5)
                    for slide in slides:
                        with Image.open(slide) as im:
                            self.assertEqual(im.format,"PNG")
                            self.assertEqual(im.size,size)
                            im.verify()
                self.assertEqual(bundle["cover_4x5"].read_bytes(),bundle["slides_4x5"][0].read_bytes())
            for ratio in ("4x5","9x16"):
                self.assertNotEqual(t1[ratio].read_bytes(), t1_1[ratio].read_bytes())
            self.assertFalse(list(td_p.rglob("*.mp4")))
            from core.uk_purity import audit_ukrainian_text
            hits = audit_ukrainian_text("Avoid old cliche phrase.", rules=[{"wrong": "old cliche", "right": "fresh line"}])
            self.assertTrue(any("old cliche" in h["found"].lower() for h in hits))
            from core.pipeline import _extract_preview_thumb_b64
            self.assertTrue(len(_extract_preview_thumb_b64(t1_1["9x16"], td_p)) > 100)
            th_src = (Path(__file__).resolve().parent / "telegram_handoff.py").read_text(encoding="utf-8")
            self.assertIn("<blockquote expandable>", th_src)
            self.assertIn("th_btn_ai_review", th_src)

    def test_v620_t3_cinema_and_t4_dialogue_engine(self) -> None:
        import math
        import struct
        import tempfile
        import wave
        from core.tts import stitch_dialogue_wavs
        from core.subtitles import (
            WordTiming,
            _strip_whisper_hallucination_tokens,
            align_dialogue_turns,
            group_word_chunks,
        )
        from core.render import _compute_scene_durations, build_interactive_ass

        raw_w = [
            WordTiming("Silence", 0.1, 0.4),
            WordTiming("breaks", 0.4, 0.8),
            WordTiming("pressure.", 0.8, 1.2),
            WordTiming("Yeah.", 1.5, 1.8),
        ]
        cleaned = _strip_whisper_hallucination_tokens(raw_w, "Silence breaks pressure.")
        self.assertEqual([w.text for w in cleaned], ["Silence", "breaks", "pressure."])

        with tempfile.TemporaryDirectory() as td:
            td_p = Path(td)
            def _make_wav(path: Path, dur: float, freq: float) -> Path:
                sr = 24000
                n = int(sr * dur)
                pcm = [int(3000 * math.sin(2 * math.pi * freq * i / sr)) for i in range(n)]
                with wave.open(str(path), "wb") as wf:
                    wf.setnchannels(1)
                    wf.setsampwidth(2)
                    wf.setframerate(sr)
                    wf.writeframes(struct.pack(f"<{n}h", *pcm))
                return path
            w1 = _make_wav(td_p / "a.wav", 1.8, 220.0)
            w2 = _make_wav(td_p / "b.wav", 2.0, 330.0)
            stitched = td_p / "dialogue.wav"
            total_d, segs = stitch_dialogue_wavs(
                [
                    {"beat_idx": 0, "speaker": "A", "voice_name": "Algenib", "narration": "You are twisting my words again.", "wav_path": w1},
                    {"beat_idx": 1, "speaker": "B", "voice_name": "Kore", "narration": "Is that all you wanted to say?", "wav_path": w2, "pause_before_ms": 420},
                ],
                stitched,
            )
            self.assertGreater(total_d, 3.0)
            self.assertEqual(len(segs), 2)
            self.assertGreater(segs[1]["start"] - segs[0]["end"], 0.35)

            aligned, method = align_dialogue_turns(segs, total_duration=total_d)
            self.assertEqual(method, "dialogue-forced-align")
            self.assertEqual(aligned[0].speaker, "A")
            self.assertEqual(aligned[-1].speaker, "B")
            chunks = group_word_chunks(aligned, max_words=3, max_chars=22)
            for ch in chunks:
                self.assertEqual(len({w.speaker for w in ch}), 1)
            ass_p = td_p / "dialogue.ass"
            build_interactive_ass(ass_p, "DEMO.BRAND", chunks, total_d)
            ass_txt = ass_p.read_text(encoding="utf-8")
            self.assertIn("SpeakerA", ass_txt)
            self.assertIn("SpeakerB", ass_txt)
            self.assertIn("&H0083B4D4&", ass_txt)

            durs_t4 = _compute_scene_durations(
                [{"narration": "a"}, {"narration": "b"}], aligned, total_d, 2, min_scene_dur=1.15, turn_segments=segs
            )
            self.assertIsNotNone(durs_t4)
            self.assertEqual(len(durs_t4), 2)
            from core.subtitles import _decode_wav_to_16k_f32_bytes
            f32_bytes = _decode_wav_to_16k_f32_bytes(w1)
            # 1.8s at 16kHz float32 = ~28800 samples * 4 bytes = ~115200 bytes
            self.assertGreater(len(f32_bytes), 100000)
            br_src = (Path(__file__).resolve().parent / "brain.py").read_text(encoding="utf-8")
            self.assertIn("Tightened T3 script", br_src)
            cr_src = (Path(__file__).resolve().parent / "critic.py").read_text(encoding="utf-8")
            self.assertIn("preferred_model", cr_src)
            from core.visuals import QUALITY_GUARD_SUFFIX, sanitize_flux_prompt
            self.assertNotIn("silhouette", QUALITY_GUARD_SUFFIX.lower())
            self.assertNotIn("from behind", sanitize_flux_prompt("Raindrops sliding down dark window glass").lower())
            self.assertIn("from behind", sanitize_flux_prompt("A man looking straight at camera").lower())
            from core.subtitles import join_beats_narration
            joined, b_ends = join_beats_narration([
                {"narration": "Silence creates uncertainty"},
                {"narration": "What do you feel right now?"},
            ])
            self.assertIn("uncertainty. What", joined)
            self.assertIn(2, b_ends)
            w_pair = [
                WordTiming("Silence", 0.0, 0.4),
                WordTiming("creates", 0.4, 0.8),
                WordTiming("uncertainty.", 0.8, 1.2),
                WordTiming("What", 1.2, 1.5),
            ]
            ch_pair = group_word_chunks(w_pair, max_words=3, max_chars=40, break_after_indices=b_ends)
            self.assertEqual([w.text for w in ch_pair[0]], ["Silence", "creates", "uncertainty."])
            self.assertEqual([w.text for w in ch_pair[1]], ["What"])
            q_joined, _ = join_beats_narration([
                {"narration": "Ask calmly: \"What drains you?\""},
                {"narration": "And hold the pause."},
            ])
            self.assertIn("drains you?\" And", q_joined)
            self.assertNotIn("?\xbb.", q_joined)
            from core.visuals import enforce_scene_prompt_diversity
            div = enforce_scene_prompt_diversity([
                "Raindrops on dark glass",
                "Silhouette of a man from behind in mist",
                "Shadowed figure standing on metro platform",
                "Concrete stairwell with amber light",
                "Woman silhouette walking away",
            ])
            self.assertIn("Silhouette", div[1])
            self.assertIn("zero people", div[2])
            self.assertIn("Woman silhouette", div[4])
            self.assertIn("YCbCr Matrix: TV.709", ass_txt)
            self.assertIn("&H00110F0E", ass_txt)
            from core.critic import _format_script_for_editorial_read, _merge_refined_editorial_fields
            orig_t3 = {
                "title": "Old title",
                "hook": "When they say it is fine.",
                "beats": [
                    {"narration": "When they say it is fine.", "on_screen_text": "It is fine", "visual_prompt": "Rainy cafe", "camera_move": "Slow dolly push-in", "cut_type": "hard_cut", "shot_type": "Wide", "subtitle_layout": "center_hero"},
                    {"narration": "Silence in three words.", "on_screen_text": "Silence", "visual_prompt": "Bridge", "camera_move": "Slow pull-back", "cut_type": "fade_black", "shot_type": "Detail", "subtitle_layout": "lower_safe"},
                ],
            }
            read_view = _format_script_for_editorial_read(orig_t3, "t3")
            self.assertIn("Beat 1: When they say", read_view)
            self.assertNotIn("Rainy cafe", read_view)
            merged_t3 = _merge_refined_editorial_fields(
                orig_t3,
                {"title": "New title", "beats": [{"narration": "When they say it is fine.", "on_screen_text": "It is fine"}, {"narration": "Silence in two words.", "on_screen_text": "Silence"}]},
                "t3",
            )
            self.assertIsNotNone(merged_t3)
            self.assertEqual(merged_t3["beats"][1]["narration"], "Silence in two words.")
            self.assertEqual(merged_t3["beats"][0]["camera_move"], "Slow dolly push-in")
            self.assertEqual(merged_t3["beats"][1]["cut_type"], "fade_black")
            self.assertEqual(merged_t3["beats"][0]["visual_prompt"], "Rainy cafe")
            br_src2 = (Path(__file__).resolve().parent / "brain.py").read_text(encoding="utf-8")
            self.assertIn("def _call_pass2_with_failover", br_src2)
            self.assertGreaterEqual(br_src2.count("_call_pass2_with_failover("), 4)
            pub_src2 = (Path(__file__).resolve().parent / "publish.py").read_text(encoding="utf-8")
            self.assertIn('if only in ("tiktok", "telegram", "instagram")', pub_src2)

    def test_v592_ux_and_security_invariants(self):
        repo_root = Path(__file__).resolve().parent.parent
        tg_src = (repo_root / "core" / "telegram_handoff.py").read_text(encoding="utf-8")
        self.assertIn("edit_menu:{job_id}", tg_src)
        br_src = (repo_root / "core" / "brain.py").read_text(encoding="utf-8")
        self.assertNotIn("?key={api_key}", br_src)
        self.assertIn("x-goog-api-key", br_src)
        st_src = (repo_root / "core" / "strategist.py").read_text(encoding="utf-8")
        self.assertNotIn("queue_view:14d", st_src)



    def test_v650_publish_honest_manual_status_and_ig_stories_isolation(self):
        import json as _json
        import os as _os
        import tempfile as _tf
        from unittest import mock
        import core.publish as pub

        # Scenario 1: All manual modes -> final_status MUST be 'manual_required', NEVER 'published'
        status_posts = []
        def fake_worker(method, path, payload=None):
            if path == "/api/settings/youtube_privacy":
                return {"youtube_privacy": "manual"}
            if path == "/api/settings/telegram_mode":
                return {"telegram_mode": "manual"}
            if path == "/api/settings/tiktok_mode":
                return {"tiktok_mode": "manual"}
            if path == "/api/settings/threads_mode":
                return {"threads_mode": "manual"}
            if path == "/api/settings/instagram_mode":
                return {"instagram_mode": "manual"}
            if path == "/api/jobs/job_man":
                return {
                    "job_id": "job_man",
                    "brand_slug": "demo-brand",
                    "status": "publishing",
                    "script_json": _json.dumps({"title": "Test"}),
                    "video_meta_json": _json.dumps({"tier": "t3", "drive_file_id": "f1", "tiktok_kit_sent": True}),
                }
            if path == "/api/jobs/job_man/status":
                status_posts.append(payload)
                return {"ok": True}
            return {"ok": True}

        with mock.patch.object(pub, "_worker_request", side_effect=fake_worker), \
             mock.patch.object(pub, "get_google_access_token", return_value=""), \
             mock.patch.object(pub, "send_alert", return_value={}), \
             mock.patch.dict(_os.environ, {"TELEGRAM_BOT_TOKEN": "t", "TELEGRAM_CHAT_ID": "1"}, clear=False), \
             mock.patch.object(sys, "argv", ["core.publish", "--job-id", "job_man", "--only", "all"]):
            rc = pub.main()
        self.assertEqual(rc, 0)
        self.assertEqual(len(status_posts), 1)
        self.assertEqual(status_posts[0]["status"], "manual_required")

        # Scenario 2: IG Reels succeeds, Stories throws -> Reels stays published, slot finalized, NO ig error
        ig_status_posts = []
        slot_fin_posts = []
        def fake_worker_ig(method, path, payload=None):
            if path.startswith("/api/settings/"):
                return {path.rsplit("/", 1)[-1]: "auto"}
            if path == "/api/jobs/job_ig":
                return {
                    "job_id": "job_ig",
                    "brand_slug": "demo-brand",
                    "status": "publishing",
                    "script_json": _json.dumps({"title": "Reels Test"}),
                    "video_meta_json": _json.dumps({"tier": "t3", "drive_file_id": "f1"}),
                }
            if path == "/api/jobs/job_ig/status":
                ig_status_posts.append(payload)
                return {"ok": True}
            if path == "/api/calendar/slots/finalize-by-job":
                slot_fin_posts.append(payload)
                return {"ok": True}
            return {"ok": True}

        def fake_ig_pub(brand, fmt, **kw):
            if fmt == "reels":
                return {"ok": True, "media_id": "ig_reel_555"}
            raise RuntimeError("Stories endpoint 500")

        with mock.patch.object(pub, "_worker_request", side_effect=fake_worker_ig), \
             mock.patch.object(pub, "get_google_access_token", return_value="gtok"), \
             mock.patch.object(pub, "make_file_public_video", return_value=("https://ex/v.mp4", "perm1")), \
             mock.patch.object(pub, "revoke_file_permission", return_value=None), \
             mock.patch.object(pub, "_publish_instagram_via_worker", side_effect=fake_ig_pub), \
             mock.patch.object(pub, "send_alert", return_value={}), \
             mock.patch.dict(_os.environ, {"TELEGRAM_BOT_TOKEN": "t", "TELEGRAM_CHAT_ID": "1"}, clear=False), \
             mock.patch.object(sys, "argv", ["core.publish", "--job-id", "job_ig", "--only", "instagram"]):
            rc2 = pub.main()
        self.assertEqual(rc2, 0)
        self.assertEqual(ig_status_posts[-1]["status"], "published")
        self.assertEqual(ig_status_posts[-1]["external_ids"]["instagram_media_id"], "ig_reel_555")
        self.assertEqual(len(slot_fin_posts), 1)
        self.assertEqual(slot_fin_posts[0]["status"], "published")
        self.assertEqual(slot_fin_posts[0]["external_id"], "ig_reel_555")



    def test_v651_yt_channel_keys_and_render_loudness_qa(self):
        import json as _json
        import tempfile as _tf
        from unittest import mock
        import core.analytics as an
        import core.render as rnd

        # 1. fetch_youtube_channel_videos returns both title/views/videos and legacy keys
        def fake_yt_get(tok, ep, params):
            if ep == "channels":
                return {
                    "items": [{
                        "id": "UC123",
                        "snippet": {"title": "DEMO.BRAND"},
                        "statistics": {"subscriberCount": "22", "viewCount": "20210", "videoCount": "18"},
                        "contentDetails": {"relatedPlaylists": {"uploads": ""}},
                    }]
                }
            return {"items": []}

        with mock.patch.object(an, "_yt_get_json", side_effect=fake_yt_get):
            ch, vids = an.fetch_youtube_channel_videos("tok")
        self.assertEqual(ch["title"], "DEMO.BRAND")
        self.assertEqual(ch["views"], 20210)
        self.assertEqual(ch["videos"], 18)
        self.assertEqual(ch["channel_title"], "DEMO.BRAND")

        # 2. verify_render_qa rejects nearly-inaudible track (mean_volume < -42 dB) even if max_volume passes
        with _tf.TemporaryDirectory() as td:
            fake_mp4 = Path(td) / "quiet.mp4"
            fake_mp4.write_bytes(b"0" * 20_000)
            ffprobe_out = _json.dumps({
                "streams": [
                    {"codec_type": "video", "width": 1080, "height": 1920},
                    {"codec_type": "audio"},
                ],
                "format": {"duration": "9.0"},
            })
            def fake_subproc(cmd, **kw):
                res = mock.MagicMock()
                if cmd[0] == "ffprobe":
                    res.stdout = ffprobe_out
                    res.stderr = ""
                elif "volumedetect" in cmd:
                    res.stdout = ""
                    res.stderr = "mean_volume: -48.5 dB\nmax_volume: -12.0 dB\n"
                else:
                    res.stdout = ""
                    res.stderr = ""
                return res
            with mock.patch.object(rnd.subprocess, "run", side_effect=fake_subproc):
                with self.assertRaises(RuntimeError) as ctx:
                    rnd.verify_render_qa(fake_mp4, expected_duration=9.0)
                self.assertIn("too quiet", str(ctx.exception))

        # 3. T1 music_only loudness uses 0.85 instead of quiet 0.28
        rnd_src = (Path(__file__).resolve().parent / "render.py").read_text(encoding="utf-8")
        self.assertIn("music_only=True, music_volume=0.85", rnd_src)



    def test_v652_revoke_anyone_permissions_only_deletes_public_links(self):
        from unittest import mock
        import core.gdrive as gd

        revoked_calls = []
        fake_perms = {
            "permissions": [
                {"id": "owner_1", "type": "user"},
                {"id": "anyoneWithLink", "type": "anyone"},
            ]
        }
        with mock.patch.object(gd, "_drive_json", return_value=fake_perms), \
             mock.patch.object(gd, "revoke_file_permission", side_effect=lambda tok, fid, pid: revoked_calls.append((fid, pid))):
            cnt = gd.revoke_anyone_permissions("tok", "file_abc")
        self.assertEqual(cnt, 1)
        self.assertEqual(revoked_calls, [("file_abc", "anyoneWithLink")])


    def test_v653_drive_cleanup_guards_and_dry_run(self):
        from datetime import datetime, timezone
        from unittest import mock
        import core.drive_cleanup as dc

        now = datetime(2026, 12, 31, 12, 0, 0, tzinfo=timezone.utc)
        payload = {
            "tables": {
                "jobs": [
                    {"job_id": "20261220111111", "brand_slug": "demo-brand", "status": "published", "updated_at": "2026-12-20 12:00:00", "video_meta_json": "{}"},
                    {"job_id": "20261228222222", "brand_slug": "demo-brand", "status": "published", "updated_at": "2026-12-28 12:00:00", "video_meta_json": "{}"},
                    {"job_id": "20261219333333", "brand_slug": "demo-brand", "status": "published", "updated_at": "2026-12-19 12:00:00", "video_meta_json": "{}"},
                    {"job_id": "20261218444444", "brand_slug": "demo-brand", "status": "scheduled", "updated_at": "2026-12-18 12:00:00", "video_meta_json": "{}"},
                    {"job_id": "20261218555555", "brand_slug": "demo-brand", "status": "vaulted", "updated_at": "2026-12-18 12:00:00", "video_meta_json": "{}"},
                ],
                "calendar_slots": [
                    {"job_id": "20261220111111", "status": "published", "scheduled_utc": "2026-12-20T18:00:00Z"},
                    {"job_id": "20261228222222", "status": "published", "scheduled_utc": "2026-12-28T18:00:00Z"},
                    {"job_id": "20261219333333", "status": "ready", "scheduled_utc": "2027-01-02T18:00:00Z"},
                ],
            }
        }
        sel = dc.select_cleanup_eligible_jobs(payload, cooldown_days=7, now_utc=now)
        self.assertEqual([j["job_id"] for j in sel["eligible_jobs"]], ["20261220111111"])
        self.assertEqual(sel["skipped_open_slots"], ["20261219333333"])
        self.assertEqual([x["job_id"] for x in sel["skipped_cooldown"]], ["20261228222222"])
        self.assertEqual(sel["protected_active_count"], 2)

        subfolders_map = {
            "root": [{"id": "sys", "name": "_SYSTEM"}, {"id": "projs", "name": "PROJECTS"}],
            "sys": [{"id": "arch", "name": "archive"}],
            "projs": [{"id": "b1", "name": "demo-brand"}],
            "b1": [
                {"id": "masters", "name": "02-MASTERS"},
                {"id": "sources", "name": "03-SOURCES"},
                {"id": "flow", "name": "05-FLOW-INBOX"},
            ],
            "sources": [{"id": "src_m", "name": "2026-12"}],
            "src_m": [
                {"id": "s_elig", "name": "2026-12-20 \u2014 Done [111111]"},
                {"id": "s_cool", "name": "2026-12-28 \u2014 Fresh [222222]"},
                {"id": "s_open", "name": "2026-12-19 \u2014 Open [333333]"},
                {"id": "s_sched", "name": "2026-12-18 \u2014 Sched [444444]"},
            ],
            "flow": [
                {"id": "f_elig", "name": "20261220111111"},
                {"id": "f_vault", "name": "20261218555555"},
            ],
        }
        files_map = {
            "src_m": [],
            "arch": [
                {"id": "z4", "name": "applied_v4.zip", "createdTime": "2026-12-24T10:00:00Z"},
                {"id": "z3", "name": "applied_v3.zip", "createdTime": "2026-12-23T10:00:00Z"},
                {"id": "z2", "name": "applied_v2.zip", "createdTime": "2026-12-22T10:00:00Z"},
                {"id": "z1", "name": "applied_v1.zip", "createdTime": "2026-12-21T10:00:00Z"},
            ],
        }
        trashed_ids = []
        with mock.patch.object(dc, "ensure_folder", return_value="root"), \
             mock.patch.object(dc, "list_subfolders_in_folder", side_effect=lambda tok, pid: subfolders_map.get(pid, [])), \
             mock.patch.object(dc, "list_files_in_folder", side_effect=lambda tok, pid: files_map.get(pid, [])), \
             mock.patch.object(dc, "trash_drive_item", side_effect=lambda tok, fid: trashed_ids.append(fid) or True):
            rep_dry = dc.run_drive_cleanup("tok", payload, cooldown_days=7, keep_archive_zips=3, dry_run=True, now_utc=now)
            self.assertEqual(rep_dry["trashed_count"], 0)
            self.assertEqual(trashed_ids, [])
            self.assertEqual([x["id"] for x in rep_dry["sources_candidates"]], ["s_elig"])
            self.assertEqual([x["id"] for x in rep_dry["flow_candidates"]], ["f_elig"])
            self.assertEqual([x["id"] for x in rep_dry["archive_zip_candidates"]], ["z1"])

            rep_apply = dc.run_drive_cleanup("tok", payload, cooldown_days=7, keep_archive_zips=3, dry_run=False, now_utc=now)
            self.assertEqual(rep_apply["trashed_count"], 3)
            self.assertEqual(trashed_ids, ["s_elig", "f_elig", "z1"])

    def test_v655_audio_director_dual_links_and_cleanup(self):
        from core.brain import _build_sfx_prompt_block
        from core.render import _resolve_cue_ms
        from core.gdrive import ensure_project_tree
        from unittest import mock

        # 1. Full SFX catalog (>30 files) is grouped and never truncated at 30
        catalog = [f"ambient_{i:02d}.mp3" for i in range(35)] + ["whoosh_cinematic_01.mp3", "riser_suspense_01.mp3", "impact_deep_boom.mp3"]
        sec, _ = _build_sfx_prompt_block(catalog)
        self.assertIn("whoosh_cinematic_01.mp3", sec)
        self.assertIn("riser_suspense_01.mp3", sec)
        self.assertIn("impact_deep_boom.mp3", sec)

        # 2. Exact scene_durations cue resolution
        durs = [2.0, 2.5, 4.0, 5.5, 6.0]
        self.assertEqual(_resolve_cue_ms("scene_2", 20.0, 5, scene_durations=durs), 2000)
        self.assertEqual(_resolve_cue_ms("scene_3", 20.0, 5, scene_durations=durs), 4500)
        self.assertEqual(_resolve_cue_ms("ending", 20.0, 5, scene_durations=durs), 14000)

        # 3. ensure_project_tree does NOT create 04-MUSIC/t5
        created_folders = []
        with mock.patch("core.gdrive.ensure_folder", side_effect=lambda tok, name, parent_id=None: created_folders.append(name) or f"id_{name}"):
            tree = ensure_project_tree("tok", "demo-brand")
        self.assertNotIn("t5", created_folders)
        self.assertNotIn("music_t5", tree)

        # 4. send_tiktok_publish_kit renders both Master and NoMusic video links
        import core.telegram_handoff as th
        sent_msgs = []
        with mock.patch.object(th, "send_alert", side_effect=lambda tok, cid, msg, **kw: sent_msgs.append(msg)):
            th.send_tiktok_publish_kit("t", "c", {"title": "T"}, "j1", drive_url="https://d/master", nomusic_url="https://d/nomusic")
        self.assertEqual(len(sent_msgs), 1)
        self.assertIn("https://d/master", sent_msgs[0])
        self.assertIn("https://d/nomusic", sent_msgs[0])


    def test_v656_cast_parser_ignores_section6_bullets_and_mojibake_hygiene(self):
        from core.gdrive import parse_brand_passport
        from core.analytics import build_self_learning_markdown

        passport = """# **6. Platforms, Formats, Weekly Conveyor & Distribution Matrix**
- T4 \u2014 Two-Voice Dialogue Mini-Film with 2 recurring cast characters (01-BRAND/cast/).
- T5 \u2014 Flagship Cinema Mini-Film (9:16, 50\u201390s).
- Planned Horizontal YouTube (16:9): F1 (~2 min).
- Platform Hashtag Rules (No #fyp, No Duplicates): TikTok & YouTube Shorts.

# **8. Recurring Cinema Cast (01-BRAND/cast/ \u2014 Machine-Parsed for T4 & T5)**
- Actor A (actor_a) \u2014 28yo woman. Refs: actor_a_face.jpg + actor_a_body.jpg. Voice: Despina.
- Actor B (actor_b) \u2014 34yo man. Refs: actor_b_face.jpg + actor_b_body.jpg. Voice: Enceladus.
- Actor C (actor_c) \u2014 43yo man. Refs: actor_c_face.jpg + actor_c_body.jpg. Voice: Algieba.
- Actor D (actor_d) \u2014 28yo woman. Refs: actor_d_face.jpg + actor_d_body.jpg. Voice: Kore.
"""
        cfg = parse_brand_passport(passport, fallback_slug="demo-brand")
        self.assertEqual([c["id"] for c in cfg["cast"]], ["actor_a", "actor_b", "actor_c", "actor_d"])
        self.assertEqual([c["voice"] for c in cfg["cast"]], ["Despina", "Enceladus", "Algieba", "Kore"])

        md = build_self_learning_markdown(
            "demo-brand",
            "2026-12-25",
            {"channel_title": "DEMO.BRAND", "subscribers": 22},
            [{"platform": "tiktok", "title": "Test", "views": 100, "likes": 10}],
            tt_profile={"display_name": "DEMO.BRAND", "follower_count": 284, "video_count": 71},
        )
        self.assertIn("DEMO.BRAND", md)
        self.assertIn("Saves: N/A (API unavailable)", md)

    def test_v657_t1_council_alignment_and_yt_shorts_hooks(self):
        from pathlib import Path
        from types import SimpleNamespace
        from core.brain import _sanitize_youtube_title, build_script_prompt

        # 1. Deterministic YT title sanitizer removes pipe subtitles and #Shorts
        self.assertEqual(
            _sanitize_youtube_title("How not to absorb anger | Psychology of emotional boundaries #shorts"),
            "How not to absorb anger",
        )
        self.assertNotIn("|", _sanitize_youtube_title("5 manipulator phrases | Breakdown #Shorts"))
        self.assertLessEqual(len(_sanitize_youtube_title("A" * 100)), 72)

        # 2. Strategist locks T1.1/T1.2 as static PNG and forbids banning T5 across all rounds
        strat_src = (Path(__file__).resolve().parent / "strategist.py").read_text(encoding="utf-8")
        self.assertIn("STRICT FORMAT MATRIX LOCK", strat_src)
        self.assertIn("HARD CONSENSUS RULES", strat_src)
        self.assertIn("NEVER ban or exclude T5", strat_src)

        # 3. Brain prompt includes YouTube Shorts 1-second hook gate
        bk = SimpleNamespace(slug="test", display_name="Test", language="uk", default_voice="Algenib", config={}, as_prompt_context=lambda: "TEST BRAND")
        prompt = build_script_prompt(bk, "Boundaries", "")
        self.assertIn("YOUTUBE SHORTS 1-SECOND HOOK GATE", prompt)
        self.assertIn("WITHOUT vertical pipe", prompt)

    def test_v658_zero_brand_leaks_and_dynamic_language_rules(self):
        import re as _re
        from core.uk_purity import parse_language_rules, ukrainian_purity_prompt_block, audit_ukrainian_text

        repo_root = Path(__file__).resolve().parent.parent
        for rel in ("core/uk_purity.py", "worker/src/uk_purity.js", "core/cards.py"):
            src = (repo_root / rel).read_text(encoding="utf-8")
            self.assertIsNone(_re.search(r"[\u0400-\u04FF]", src), f"Unexpected Cyrillic in {rel}")

        dc_src = (repo_root / "core" / "drive_cleanup.py").read_text(encoding="utf-8")
        self.assertNotIn("channel-01", dc_src)

        doc = "# Rules\n- utilize -> use\n- cover_cta: SWIPE NEXT\n- swipe_hooks: ONE ; TWO\n"
        rules, labels = parse_language_rules(doc)
        self.assertEqual(len(rules), 1)
        self.assertEqual(rules[0]["wrong"], "utilize")
        self.assertEqual(labels["cover_cta"], "SWIPE NEXT")
        self.assertEqual(labels["swipe_hooks"], ["ONE", "TWO"])
        blk = ukrainian_purity_prompt_block("en", rules=rules)
        self.assertIn("utilize -> use", blk)
        self.assertEqual(len(audit_ukrainian_text("Please utilize this tool.", rules=rules)), 1)

    def test_v659_core_python_zero_cyrillic_and_i18n(self):
        import re as _re
        from core.i18n import get_all_locale_list, get_all_locale_map, lang_label, t

        repo_root = Path(__file__).resolve().parent.parent
        for py_file in sorted((repo_root / "core").glob("*.py")):
            if py_file.name.startswith("_build_"):
                continue
            src = py_file.read_text(encoding="utf-8")
            m = _re.search(r"[\u0400-\u04FF]+", src)
            self.assertIsNone(m, f"Found Cyrillic in {py_file.name}: {m.group(0) if m else ''}")

        for tf in sorted((repo_root / "brands" / "_template").glob("*")):
            if tf.is_file():
                src = tf.read_text(encoding="utf-8")
                m = _re.search(r"[\u0400-\u04FF]+", src)
                self.assertIsNone(m, f"Found Cyrillic in brands/_template/{tf.name}")

        self.assertEqual(lang_label("en"), "English")
        self.assertEqual(lang_label("uk"), "Ukrainian")
        self.assertEqual(lang_label("ru"), "Russian")
        self.assertIn("Publish", t("th_btn_approve", lang="en"))
        self.assertNotEqual(t("th_btn_approve", lang="en"), t("th_btn_approve", lang="uk"))
        self.assertNotEqual(t("th_btn_approve", lang="en"), t("th_btn_approve", lang="ru"))
        self.assertGreaterEqual(len(get_all_locale_map("voice_aliases")), 6)
        self.assertGreaterEqual(len(get_all_locale_list("csv_cols", "views")), 4)


    def test_v670_oauth_fallback_and_l1_separation(self) -> None:
        from core.analytics import build_self_learning_markdown, _is_long_form_l1
        from core.strategist import _run_retention_diagnostics

        l1_v = {
            "platform": "youtube",
            "video_id": "abc123L1",
            "title": "Deep Psychology Film 16:9",
            "url": "https://www.youtube.com/watch?v=abc123L1",
            "duration_sec": 197,
            "views": 420,
            "likes": 35,
            "comments": 6,
            "avg_watch_sec": 98.5,
            "average_view_pct": 50.0,
            "tier": "l1",
        }
        sh_v = {
            "platform": "youtube",
            "video_id": "sh999",
            "title": "Short Hook Test",
            "url": "https://www.youtube.com/shorts/sh999",
            "duration_sec": 18,
            "views": 1800,
            "likes": 40,
            "comments": 2,
            "avg_watch_sec": 19.0,
        }
        self.assertTrue(_is_long_form_l1(l1_v))
        self.assertFalse(_is_long_form_l1(sh_v))

        md = build_self_learning_markdown("demo", "2026-12-27", {"title": "TEST", "subscribers": 26}, [l1_v, sh_v])
        self.assertIn("## Long-Form YouTube (L1 \u2014 16:9)", md)
        self.assertIn("[youtube/L1]", md)

        diag = _run_retention_diagnostics([l1_v, sh_v])
        self.assertEqual(diag["sample_size"], 1)
        self.assertNotIn("65s+", diag["avg_views_by_duration_bucket"])
        self.assertEqual(len(diag.get("long_form_l1") or []), 1)

        self.assertIn("telemetry_notes", diag)
        self.assertEqual(diag["youtube_shorts_with_watch_time"], 1)
        st_src = (Path(__file__).resolve().parent / "strategist.py").read_text(encoding="utf-8")
        self.assertIn("SINGLE static PNG cards", st_src)
        pub_src = (Path(__file__).resolve().parent / "publish.py").read_text(encoding="utf-8")
        self.assertIn("pub_btn_mark_done", pub_src)
        self.assertIn("pub_ig_stories_too_long", pub_src)
        self.assertIn("is_ai_generated=ig_is_ai", pub_src)
        self.assertIn("thumb_offset=ig_thumb_ms", pub_src)
        gd_src = (Path(__file__).resolve().parent / "gdrive.py").read_text(encoding="utf-8")
        self.assertIn('refresh_env_key != "GOOGLE_REFRESH_TOKEN"', gd_src)

class CalendarDeliveryTests(unittest.TestCase):
    def run_publish(self, platform="youtube", *, fail_notice=False, fail_receipt=False,
                    duplicate=None, upload_error=False, tt_status="SEND_TO_USER_INBOX", no_file=False,
                    no_id=False, replay=False, photos=False, claimed=True):
        import json
        import os
        import tempfile
        from unittest.mock import patch
        import core.publish as pub

        events = []
        def worker(method, path, payload=None):
            if path == "/api/jobs/j":
                return {"job_id": "j", "brand_slug": "test", "status": "scheduled",
                        "script_json": json.dumps({"title": "A sufficiently long sample title", "caption": "Caption"}),
                        "video_meta_json": json.dumps(photos if isinstance(photos,dict) else {"tier":"t2_1","carousel_file_ids_9x16":["a","b"]} if photos else {"tier":"t3","drive_file_id":"file"})}
            if path.startswith("/api/settings/"):
                name = path.split("/")[-1]
                return {name: "inbox" if name == "tiktok_mode" else "auto"}
            if method == "POST":
                events.append((path, payload))
                if path == "/api/calendar/slots/claim-run":
                    return {"ok": claimed}
                if path == "/api/instagram/publish":
                    return {"ok":True, "media_id":"ig1"}
                if path == "/api/threads/publish":
                    return {"ok":True, "post_id":"th1"}
                if replay and "finalize-by-job" in path:
                    return {"ok": True, "status": "published", "external_id": "vid1", "ignored": True}
                if fail_receipt and "finalize-by-job" in path:
                    raise TimeoutError("lost acknowledgment")
            return {"ok": True}

        def notify(*args, **kwargs):
            events.append(("notice", kwargs.get("reply_markup") or {}))
            if fail_notice:
                raise TimeoutError("notice unavailable")
            return {"ok": True}

        def upload(**kwargs):
            events.append(("upload", {}))
            if upload_error:
                raise TimeoutError("upload timed out")
            if no_id:
                return {}
            return {"video_id": "vid1", "url": "https://example.test/v"}

        def download(*args):
            if no_file:
                raise OSError("media unavailable")
            return Path("video.mp4")

        with tempfile.TemporaryDirectory() as root, \
             patch.dict(os.environ, {"YOUTUBE_PRIVACY_STATUS": "unlisted", "TELEGRAM_BOT_TOKEN":"test",
                                     "TELEGRAM_CHAT_ID":"1", "DEFAULT_UI_LANG":"en"}, clear=True), \
             patch.object(pub, "_worker_request", side_effect=worker), \
             patch.object(pub, "get_google_access_token", return_value="stub"), \
             patch.object(pub, "download_file", side_effect=download), \
             patch.object(pub, "_already_live_on_platform", return_value=duplicate), \
             patch.object(pub, "upload_youtube_short", side_effect=upload), \
             patch.object(pub, "upload_video_to_tiktok_inbox", return_value={
                 "ok": True, "status": tt_status, "publish_id":"inbox123", "size_mb":1}), \
             patch.object(pub, "send_alert", side_effect=notify), \
             patch("core.tiktok_photos.deliver", return_value=tt_status if isinstance(tt_status,tuple) else (tt_status,"")), \
             patch.object(pub, "send_tiktok_publish_kit", side_effect=lambda **kw: events.append(("kit",{}))), \
             patch.object(sys, "argv", ["core.publish", "--job-id", "j", "--only", platform, "--slot-id", "slot1"]), \
             patch("urllib.request.urlopen", side_effect=AssertionError("external network disabled")):
            from contextlib import chdir
            with chdir(root):
                rc = pub.main()
        return rc, events

    def receipt(self, events):
        rows = [v for k,v in events if k.endswith("/finalize-by-job")]
        self.assertEqual(len(rows),1)
        self.assertEqual(rows[0]["slot_id"], "slot1")
        return rows[0]

    def test_duplicate_runner_exits_before_upload_or_finalization(self):
        rc, events = self.run_publish(claimed=False)
        self.assertEqual(rc, 0)
        self.assertEqual([name for name, _ in events], ["/api/calendar/slots/claim-run"])

    def test_single_image_inbox(self):
        rc, events = self.run_publish("tiktok", photos={"tier":"t1","file_id_9x16":"master"})
        self.assertEqual(rc,0)
        self.assertEqual(self.receipt(events)["receipt"]["mode"],"inbox")
        self.assertNotIn("kit",dict(events))

    def test_instagram_staging_and_share(self):
        from unittest.mock import patch
        urls = ["https://example.org/%d.jpg" % n for n in range(7)]
        meta = {"tier":"t2", "carousel_file_ids":list("abcdefg")}
        with patch("core.publish.time.sleep"):
            for mirror in (True,False):
                rc, events = self.run_publish("instagram", photos=meta, tt_status=("STAGED",(urls,"Original",mirror)))
                self.assertEqual(rc,0)
                self.assertEqual(self.receipt(events)["external_id"],"ig1")
                self.assertEqual([v["format"] for k,v in events if k=="/api/instagram/publish"],["carousel","stories"])
                self.assertEqual([v["image_urls"] for k,v in events if k=="/api/threads/publish"],[urls] if mirror else [])
            _, events = self.run_publish("instagram", photos=meta, tt_status="FAILED")
            self.assertNotIn("/api/instagram/publish",dict(events))
            self.assertEqual(self.receipt(events)["status"],"failed")

    def test_publish_receipt_before_notification(self):
        rc, events = self.run_publish(fail_notice=True)
        self.assertEqual(rc, 0)
        self.assertEqual(self.receipt(events)["external_id"], "vid1")
        keys = [k for k,_ in events]
        self.assertLess(keys.index("/api/calendar/slots/finalize-by-job"), keys.index("notice"))
        self.assertEqual(keys.count("upload"), 1)
        self.assertIn("/api/interruptions", keys)

    def test_lost_receipt_keeps_external_id_and_raises_incident(self):
        rc, events = self.run_publish(fail_receipt=True)
        self.assertNotEqual(rc, 0)
        self.assertEqual(sum(k == "upload" for k,_ in events),1)
        self.assertEqual(dict(events)["/api/jobs/j/status"]["external_ids"]["youtube_video_id"], "vid1")
        self.assertIn("/api/interruptions",dict(events))
        self.assertNotIn("retry_",str(events))
        self.assertNotEqual(dict(events)["/api/jobs/j/status"]["status"],"published")

    def test_similar_title_is_not_a_receipt(self):
        for platform in ["youtube","tiktok"]:
            with self.subTest(platform=platform):
                rc, events = self.run_publish(platform,duplicate="A sufficiently long sample title part 2")
                self.assertEqual(rc,0)
                self.assertNotIn("upload",dict(events))
                self.assertEqual(self.receipt(events)["status"], "manual_required")
                self.assertNotIn("retry_",str(events))

    def test_network_timeout_does_not_offer_blind_retry(self):
        rc, events = self.run_publish(upload_error=True)
        self.assertNotEqual(rc,0)
        self.assertEqual(self.receipt(events)["status"], "manual_required")
        self.assertNotIn("retry_yt:",str(events))

    def test_missing_id_cannot_confirm_publication(self):
        rc, events = self.run_publish(no_id=True)
        self.assertNotEqual(rc, 0)
        self.assertEqual(self.receipt(events)["status"], "manual_required")
        self.assertNotIn("cal_pub_now", str(events))

    def test_replayed_receipt_with_same_id_is_successful(self):
        rc, events = self.run_publish(replay=True)
        self.assertEqual(rc, 0)
        self.assertEqual(self.receipt(events)["status"], "published")
        self.assertNotIn("/api/interruptions", dict(events))

    def test_worker_publication_timeout_does_not_replay(self):
        import os
        import core.publish as pub
        from unittest.mock import patch
        for path in ["/api/instagram/publish", "/api/instagram/finish", "/api/threads/publish"]:
            with self.subTest(path=path), patch.dict(os.environ, {
                "WORKER_URL": "https://example.test", "WORKER_API_SECRET": "test",
            }), patch("urllib.request.urlopen", side_effect=TimeoutError()) as attempt, patch("time.sleep"):
                with self.assertRaises(TimeoutError):
                    pub._worker_request("POST", path, {})
                self.assertEqual(attempt.call_count, 1)

    def test_download_failure_is_retryable_without_upload(self):
        rc, events = self.run_publish(no_file=True)
        self.assertNotEqual(rc,0)
        self.assertNotIn("upload",dict(events))
        self.assertEqual(self.receipt(events)["status"], "failed")
        self.assertIn("cal_pub_now:slot1", str(events))

    def test_carousel_inbox_does_not_publish_or_duplicate(self):
        for status, mode in [("SEND_TO_USER_INBOX","inbox"), ("PROCESSING_DOWNLOAD","processing"),
                             ("FAILED","manual"), ("UNKNOWN","unconfirmed")]:
            with self.subTest(status=status):
                rc, events = self.run_publish("tiktok", photos=True, tt_status=status)
                self.assertEqual(rc,0)
                row = self.receipt(events)
                self.assertEqual(row["status"],"manual_required")
                self.assertEqual(row["receipt"]["mode"],mode)
                self.assertEqual("kit" in dict(events),mode == "manual")
                self.assertEqual("cal_done:slot1" in str(events),mode in ("manual","inbox"))

    def test_tiktok_inbox_and_processing_survive_notification_failure(self):
        for status, mode in [("SEND_TO_USER_INBOX","inbox"),("PROCESSING_UPLOAD","processing")]:
            with self.subTest(status=status):
                rc, events = self.run_publish("tiktok",fail_notice=True,tt_status=status)
                self.assertEqual(rc,0)
                row = self.receipt(events)
                self.assertEqual(row["receipt"]["mode"],mode)
                self.assertEqual(row["status"],"manual_required")
                self.assertEqual(row["external_id"],"inbox123")
                self.assertEqual(dict(events)["/api/jobs/j/status"]["status"], "scheduled")
                self.assertNotIn("retry_tt:",str(events))
                if mode == "processing":
                    self.assertNotIn("cal_done:",str(events))
                else:
                    self.assertIn("cal_done:slot1",str(events))

    def test_private_telegram_notification_uses_one_retry_budget(self):
        from unittest.mock import patch
        from urllib.error import URLError
        import core.telegram_handoff as tg
        with patch("urllib.request.urlopen", side_effect=URLError("offline")) as attempt, patch("time.sleep"):
            with self.assertRaises(RuntimeError):
                tg._post_with_retry("https://example.test/sendMessage", b"data", "text/plain", 5, "sendMessage")
            self.assertEqual(attempt.call_count, 4)

    def test_channel_send_never_replays_on_ambiguous_timeout(self):
        from unittest.mock import patch
        import core.telegram_handoff as tg
        with patch("urllib.request.urlopen",side_effect=TimeoutError("timeout")) as attempt, patch("time.sleep"):
            with self.assertRaises((TimeoutError,RuntimeError)):
                tg._post_with_retry("https://example.test/sendVideo", b"data", "text/plain", 5, "channel sendVideo")
            self.assertEqual(attempt.call_count,1)


class BackupRecoveryTests(unittest.TestCase):
    def snapshot(self, n=1):
        from core import d1_backup as backup
        def page(name, offset, size):
            count = n if name == "settings" else 0
            rows = [{"key": str(i), "value": "v", "updated_at": "2026-01-01"}
                    for i in range(offset, min(count, offset + size))]
            return {"ok": True, "version": "test", "tables": {name: rows},
                    "table_counts": {name: count}, "total_rows": len(rows)}
        return backup.collect(page)

    def test_restore_multiple_pages_and_detect_duplicate_keys(self):
        import sqlite3
        from core import d1_backup as backup
        payload = self.snapshot(2103)
        self.assertEqual(backup.verify(payload)["rows"], 2103)
        payload["tables"]["settings"][-1]["key"] = "1"
        with self.assertRaises(sqlite3.IntegrityError):
            backup.verify(payload)

    def test_bad_pages_and_partial_snapshots_are_rejected(self):
        from core import d1_backup as backup
        for batch in [[], {"error": "missing"}]:
            with self.assertRaises(ValueError):
                backup.collect(lambda name, *args: {"ok": True, "version": "test", "total_rows": 0,
                               "tables": {name: batch}, "table_counts": {name: 1}})
        for key in ["jobs", "calendar_slots"]:
            payload = self.snapshot()
            del payload["tables"][key]
            with self.assertRaises(ValueError):
                backup.verify(payload)

    def test_readback_failure_blocks_cleanup_and_success_message(self):
        from unittest.mock import patch
        import tempfile
        from core import pipeline
        with tempfile.TemporaryDirectory() as root, \
             patch.object(pipeline.d1_backup, "collect", return_value=self.snapshot()), \
             patch.object(pipeline, "get_google_access_token", return_value="test"), \
             patch.object(pipeline, "upload_d1_backup", return_value={"id": "copy"}), \
             patch.object(pipeline, "download_file", return_value=Path(__file__)), \
             patch.object(pipeline, "run_drive_cleanup") as cleanup, \
             patch.object(pipeline, "send_alert") as alert:
            with self.assertRaisesRegex(RuntimeError, "read-back"):
                pipeline._run_d1_backup(Path(root), cleanup_mode="apply")
            cleanup.assert_not_called()
            alert.assert_not_called()


    def test_backup_dry_run_does_not_contact_live_services(self):
        import tempfile
        from unittest.mock import patch
        from core import pipeline
        with tempfile.TemporaryDirectory() as root, patch.object(pipeline, "_run_d1_backup") as run:
            args = ["pipeline", "--mode", "d1_backup", "--topic", "weekly_d1_backup", "--output-dir", root, "--dry-run"]
            with patch.object(sys, "argv", args):
                self.assertEqual(pipeline.main(),0)
            run.assert_not_called()

class PhotoDraftTests(unittest.TestCase):
    def test_photo_encoder_composites_alpha_and_checks_size(self):
        from PIL import Image
        from core import tiktok_photos as photos
        import tempfile, io
        with tempfile.TemporaryDirectory() as folder:
            path=photos.Path(folder)/"sample.png"
            Image.new("RGBA",(1080,1920),(0,0,0,0)).save(path)
            with Image.open(io.BytesIO(photos.base64.b64decode(photos.jpeg(path)))) as result:
                self.assertEqual(result.format,"JPEG")
                self.assertEqual(result.size,(1080,1920))
                self.assertEqual(result.getpixel((0,0)),(255,255,255))
            with self.assertRaises(ValueError):
                photos.jpeg(path,instagram=True)
            Image.new("RGB",(1080,1350)).save(path)
            with Image.open(io.BytesIO(photos.base64.b64decode(photos.jpeg(path,instagram=True)))) as result:
                self.assertEqual(result.size,(1080,1350))
            with self.assertRaises(ValueError):
                photos.jpeg(path)
            Image.new("RGB",(1080,1080)).save(path)
            with self.assertRaises(ValueError):
                photos.jpeg(path)

    def test_photo_request_is_inbox_only(self):
        import json
        from unittest.mock import patch, MagicMock
        from core import tiktok_photos as photos
        urls=["https://example.org/b.jpg","https://example.org/a.jpg"]
        opener=MagicMock()
        opener.open.return_value.__enter__.return_value.read.return_value=b'{"data":{"publish_id":"pid"}}'
        with patch.object(photos.urllib.request,"build_opener",return_value=opener), \
             patch.object(photos.time,"sleep"), patch.object(photos,"_tiktok_json_post",
                 return_value={"data":{"status":"SEND_TO_USER_INBOX"}}):
            self.assertEqual(photos.submit("mock",urls,"title","caption #test"),("SEND_TO_USER_INBOX","pid"))
        req=opener.open.call_args.args[0]
        payload=json.loads(req.data)
        self.assertEqual(payload["post_mode"],"MEDIA_UPLOAD")
        self.assertEqual(payload["media_type"],"PHOTO")
        self.assertEqual(payload["source_info"]["photo_images"],urls)
        self.assertEqual(payload["source_info"]["photo_cover_index"],0)
        self.assertEqual(payload["post_info"]["description"],"caption #test")

    def test_lost_response_never_retries_or_invites_duplicate(self):
        from unittest.mock import patch, MagicMock
        from core import tiktok_photos as photos
        opener=MagicMock()
        opener.open.return_value.__enter__.return_value.status=200
        opener.open.return_value.__enter__.return_value.headers.get_content_type.return_value="image/jpeg"
        opener.open.return_value.__enter__.return_value.read.side_effect=[b'z', b'a', b'z', b'a']
        staged=[]
        def stage(method,path,body):
            if body["op"]=="claim":
                return {"lease":"ok","origin":"https://example.org","caption":"test"}
            if body["op"]=="seal":
                return {"sealed": True}
            staged.append(body["jpeg"])
            return {"url":"https://example.org/tt-slides/"+body["jpeg"]}
        with patch.object(photos,"_worker_get_tiktok_token",return_value=("token","")), \
             patch.object(photos,"jpeg",side_effect=lambda path:photos.base64.b64encode(path.encode()).decode()), \
             patch.object(photos.urllib.request,"build_opener",return_value=opener), \
             patch.object(photos,"submit",side_effect=TimeoutError) as submit:
            args=(stage,lambda token,fid,dest:fid,"token","demo","j","slot",["z","a"],{})
            self.assertEqual(photos.deliver(*args),("UNKNOWN",""))
            self.assertEqual(staged,["eg==","YQ=="])
            opener.open.side_effect=TimeoutError
            self.assertEqual(photos.deliver(*args),("FAILED",""))
            submit.assert_called_once()
            missing = photos.urllib.error.HTTPError("https://example.org",404, "", {}, None)
            ok = opener.open.return_value
            opener.open.side_effect = [missing,ok,ok]
            submit.reset_mock()
            submit.side_effect = None
            submit.return_value = ("SEND_TO_USER_INBOX", "test")
            with patch.object(photos.time,"sleep") as wait:
                self.assertEqual(photos.deliver(*args),("SEND_TO_USER_INBOX","test"))
                wait.assert_called_once_with(65)
                submit.assert_called_once()
            opener.open.side_effect = [ok]
            ok.__enter__.return_value.read.side_effect = [b"wrong slide"]
            self.assertEqual(photos.deliver(*args), ("FAILED",""))
            submit.assert_called_once()
            opener.open.side_effect = [missing,missing]
            with patch.object(photos.time,"sleep") as wait:
                self.assertEqual(photos.deliver(*args),("FAILED",""))
                wait.assert_called_once_with(65)
                submit.assert_called_once()

class TemporaryDriveAccessTests(unittest.TestCase):
    def test_missing_grant_blocks_handoff(self):
        from unittest.mock import patch
        from core import gdrive
        with patch.object(gdrive, "_drive_json", side_effect=[{"size":"42","mimeType":"video/mp4"},{}]):
            with self.assertRaises(RuntimeError):
                gdrive.make_file_public_video("test", "fid")

    def test_drive_checks_before_permission_grant(self):
        from unittest.mock import patch
        from core import gdrive
        video = {"size":"42", "mimeType":"video/mp4"}
        for change in [{"trashed":True}, {"size":"0"}, {"mimeType":"image/png"}, {"capabilities":{"canDownload":False}}]:
            with patch.object(gdrive, "_drive_json", return_value={**video, **change}) as request:
                with self.assertRaises(RuntimeError):
                    gdrive.make_file_public_video("test", "fid")
                self.assertEqual(request.call_count, 1)
        with patch.object(gdrive, "_drive_json", side_effect=[video, {"id":"permission"}]):
            self.assertEqual(gdrive.make_file_public_video("test", "fid")[1], "permission")

    def test_count_only_confirmed_revocations(self):
        from unittest.mock import patch
        from core import gdrive
        perms = [{"type": "anyone", "id": str(i)} for i in range(2)]
        with patch.object(gdrive, "_drive_json", return_value={"permissions": perms}), \
             patch.object(gdrive, "_urlopen_read_with_retry", side_effect=[TimeoutError(), TimeoutError(), b""]):
            with self.assertRaises(TimeoutError):
                gdrive.revoke_file_permission("test", "fid", "0")
            self.assertEqual(gdrive.revoke_anyone_permissions("test", "fid"), 1)


class ProductionIntegrity(unittest.TestCase):
    def setUp(self):
        import os
        import tempfile
        from unittest.mock import patch
        from core import pipeline
        self.p = pipeline
        self.root = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {k:"test" for k in (
            "TELEGRAM_BOT_TOKEN","TELEGRAM_CHAT_ID","WORKER_URL","WORKER_API_SECRET","GEMINI_API_KEY")}, clear=True))
        self.enterContext(patch("urllib.request.urlopen", side_effect=AssertionError("network disabled")))
        for name in ("_worker_request","get_google_access_token","load_brand","_ensure_brand_fonts",
                     "send_alert","download_flow_inbox_media","_ensure_full_script","synthesize_voiceover",
                     "synthesize_dialogue_voiceover","send_video_for_approval","send_photo_for_approval"):
            self.enterContext(patch.object(pipeline,name))
        pipeline.load_brand.return_value.slug = "default"
        pipeline._worker_request.return_value = {"brand_slug":"default","status":"queued"}
        pipeline.get_google_access_token.return_value = "test"

    def invoke(self, mode, tier="t3"):
        from unittest.mock import patch
        with patch.object(sys,"argv",["pipeline","--mode",mode,"--tier",tier,"--job-id","sample","--output-dir",self.root]):
            return self.p.main()

    def test_empty_flow_stops_before_generation(self):
        self.p.download_flow_inbox_media.return_value = []
        for mode in ("t4_assemble","t5_assemble"):
            self.assertEqual(self.invoke(mode),1)
        self.p._ensure_full_script.assert_not_called()
        self.p.synthesize_voiceover.assert_not_called()
        self.p.synthesize_dialogue_voiceover.assert_not_called()

    def test_missing_token_blocks_all_tiers(self):
        self.p.get_google_access_token.return_value = None
        for tier in ("t1","t1_1","t2","t2_1","t3","t4","t5"):
            with self.assertRaisesRegex(RuntimeError,"Drive token"):
                self.invoke("render",tier)
        self.p._ensure_full_script.assert_not_called()

    def test_missing_or_stale_job_cannot_regenerate(self):
        for row in (None, {"brand_slug":"other"}, {"brand_slug":"default","status":"published"},
                    {"brand_slug":"default","status":"pending_approval"}):
            self.p._worker_request.return_value = row
            with self.assertRaises(RuntimeError):
                self.invoke("render")
        self.p._ensure_full_script.assert_not_called()

    def test_registration_lost_ack_requires_exact_readback(self):
        for mid in (12,13):
            self.p._worker_request.side_effect = [None,{"status":"pending_approval","brand_slug":"default","telegram_message_id":mid}]
            args = ("sample","default","x","voice",{},{},12)
            if mid == 12:
                self.p._register_job_in_worker(*args)
            else:
                with self.assertRaisesRegex(RuntimeError,"confirm registration"):
                    self.p._register_job_in_worker(*args)

    def test_carousel_rejects_partial_or_empty_sets_before_upload(self):
        from core import gdrive
        from unittest.mock import patch
        with patch.object(gdrive,"ensure_project_tree") as tree:
            for other in ([Path("a")],[Path("a"),Path("a")]):
                with self.assertRaisesRegex(RuntimeError,"Carousel"):
                    gdrive.upload_carousel_folder("test","default","t","id",[Path("a"),Path("b")],slides_9x16=other)
            tree.assert_not_called()

    def test_clean_master_error_stops_bundle_and_scene_is_upserted(self):
        from core import gdrive
        from unittest.mock import patch
        path=Path(__file__)
        with patch.object(gdrive,"ensure_project_tree",return_value={"masters_month":"m","sources_month":"s"}), \
             patch.object(gdrive,"ensure_folder",return_value="folder"), \
             patch.object(gdrive,"upsert_file_in_folder",side_effect=[{"id":"master"},{"id":"scene"},RuntimeError("clean failed")]) as up:
            with self.assertRaisesRegex(RuntimeError,"clean failed"):
                gdrive.upload_job_bundle("test","default","t","id",path,path,scene_files=[path])
            self.assertEqual(up.call_args_list[1].args[3],"scene_01.py")

    def test_repair_uses_latest_numbered_scene_once(self):
        from core import gdrive
        from unittest.mock import patch
        rows = [{"id":"new","name":"scene_01.jpg","modifiedTime":"2026-12-30"},
                {"id":"old","name":"scene_01.jpg","modifiedTime":"2026-12-21"},
                {"id":"older","name":"scene_01.png","createdTime":"2026-12-20"},
                {"id":"next","name":"scene_02.jpg","createdTime":"2026-12-21"}]
        for order in (rows,rows[::-1]):
            with patch.object(gdrive,"list_files_in_folder",return_value=order), patch.object(gdrive,"download_file") as dl:
                paths = gdrive.download_folder_media("test","scenes",Path(self.root))
                self.assertEqual([c.args[1] for c in dl.call_args_list],["new","next"])
                self.assertEqual([p.name for p in paths],["scene_01.jpg","scene_02.jpg"])

    def test_failed_card_upload_never_sends_approval(self):
        from unittest.mock import patch
        self.p._ensure_full_script.return_value = ({"title":"Example"},"Example",None,0)
        with patch("core.cards.render_t1_dual",return_value={"9x16":Path("a"),"4x5":Path("b")}), \
             patch.object(self.p,"upload_t1_static_bundle",side_effect=RuntimeError("Drive unavailable")):
            with self.assertRaisesRegex(RuntimeError,"Drive unavailable"):
                self.invoke("render","t1")
        self.p.send_photo_for_approval.assert_not_called()

    def test_pitch_with_job_id_uses_proposal_registration(self):
        from unittest.mock import patch
        self.p._ensure_full_script.return_value = ({"title": "Example"}, "Example", None, 0)
        with patch.object(self.p, "send_pitch_for_approval", return_value={"result": {"message_id": 11}}), \
             patch.object(self.p, "_register_job_in_worker") as register:
            self.assertEqual(self.invoke("pitch"), 0)
            self.assertEqual(register.call_args.args[-1], "pending_pitch")
        self.p._worker_request.assert_not_called()
        self.p.get_google_access_token.assert_not_called()

    def test_corrupt_metadata_stops_before_drive_and_generation(self):
        for mode in ("full", "render", "t4_kit", "t5_kit", "t4_assemble", "t5_assemble"):
            for raw in ("{", "null", "[]", '"bad"', '{"_stage1":[]}'):
                with self.subTest(mode=mode, raw=raw):
                    self.p._worker_request.return_value = dict(
                        brand_slug="default", status="queued", production_protocol=1, video_meta_json=raw)
                    with self.assertRaisesRegex(RuntimeError, "Invalid production metadata"):
                        self.invoke(mode)
        self.p._ensure_full_script.assert_not_called()
        self.p.get_google_access_token.assert_not_called()

    def test_drive_failure_marks_owned_job_before_generation(self):
        job = dict(brand_slug="default", status="queued", production_protocol=1)
        self.p._worker_request.side_effect = [job, {"ok": True}, {"ok": True}]
        self.p.get_google_access_token.return_value = None
        with self.assertRaisesRegex(RuntimeError, "Drive token"):
            self.invoke("render")
        self.assertEqual([call.args[2]["step"] for call in self.p._worker_request.call_args_list[1:]], ["start", "failed"])
        self.p._ensure_full_script.assert_not_called()

    def resume(self, **fields):
        from unittest.mock import patch
        import json
        job = dict(brand_slug="default", status="queued", production_protocol=1, topic="actual",
                   script_json=json.dumps({"title":"Saved"}),
                   video_meta_json=json.dumps({"_stage1":dict(script=True, ticket="key", **fields)}))
        self.p._worker_request.side_effect = lambda method,*args: job if method=="GET" else {"ok":True}
        with patch.object(sys,"argv",["pipeline","--mode","render","--tier","t3","--job-id","sample",
                                      "--topic","resume:key","--voice","Algenib","--output-dir",self.root]):
            return self.p.main()

    def test_resume_preview_without_generation(self):
        from unittest.mock import patch
        self.p.send_video_for_approval.return_value={"result":{"message_id":91}}
        with patch.object(self.p,"download_file") as download:
            self.assertEqual(self.resume(media={"drive_file_id":"movie"}),0)
            self.assertEqual(download.call_args.args[1],"movie")
        self.p._ensure_full_script.assert_not_called()
        self.p.synthesize_voiceover.assert_not_called()
        steps=[c.args[2]["step"] for c in self.p._worker_request.call_args_list[1:]]
        self.assertEqual(steps,["start","preview","finish"])

    def test_resume_voice_without_tts_and_save_failure(self):
        from unittest.mock import patch
        with patch.object(self.p,"download_file") as download, patch.object(self.p,"pick_and_download_drive_music"), patch.object(self.p,"generate_scene_images",side_effect=RuntimeError):
            with self.assertRaisesRegex(RuntimeError,"Visual generation"):
                self.resume(audio=dict(id="wav",duration=12,turns=None,label="test",voice="Algenib"))
            self.assertEqual(download.call_args.args[1],"wav")
        self.p.synthesize_voiceover.assert_not_called()
        self.assertEqual(self.p._worker_request.call_args.args[2]["step"],"failed")


from core.test_production import CheckpointTests, PlatformCopyTests
from core.test_media_probe import MediaProbeTests

if __name__ == "__main__":
    unittest.main()
