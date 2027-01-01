import json
import unittest
from unittest.mock import Mock

from core.production import make_checkpoint


class CheckpointTests(unittest.TestCase):
    def test_lost_start_and_finish_ack(self):
        def request(method, path, payload=None):
            if method == "POST":
                events.append(payload)
                return None
            return dict(brand_slug="default", status="queued", video_meta_json=json.dumps({
                "_stage1": dict(run=events[0]["run"], media={"id": "file"})
            }))

        events = []
        checkpoint = make_checkpoint(request, True, "sample", "default", "render")
        checkpoint("start")
        with self.assertRaisesRegex(RuntimeError, "finish"):
            checkpoint("finish", mid=10)
        self.assertEqual([event["step"] for event in events], ["start", "finish", "finish"])

    def test_finish_does_not_repeat_after_confirmation_or_takeover(self):
        for status in ("pending_approval", "queued"):
            request = Mock(side_effect=[None, dict(brand_slug="default", status=status, telegram_message_id=10)])
            checkpoint = make_checkpoint(request, True, "sample", "default", "render")
            if status == "queued":
                with self.assertRaisesRegex(RuntimeError, "finish"):
                    checkpoint("finish", mid=10)
            else:
                checkpoint("finish", mid=10)
            self.assertEqual(request.call_count, 2)


class PlatformCopyTests(unittest.TestCase):
    def test_old_caption_and_slot_override(self):
        from core.publish import _slot_copy, _build_ig_caption
        from core.captions import caption, youtube_keywords
        script = dict(instagram_caption="New", instagram_hashtags=["#focus", "#Focus", "#shorts"],
                      tiktok_hashtags=["#different", "#fyp"], youtube_keywords=["one idea","One Idea","#shorts"])
        self.assertEqual(_build_ig_caption(script), "New\n\n#focus")
        changed = _slot_copy(script, "instagram", dict(body="Edited #Reels #Shorts #pause"))
        self.assertEqual(_build_ig_caption(changed),"Edited #pause")
        self.assertEqual(script["instagram_caption"],"New")
        self.assertEqual(caption("tiktok","Why? #Shorts",script),"Why?\n\n#different")
        self.assertEqual(youtube_keywords(script,""),["one idea"])
        self.assertEqual(caption("threads","Example #1 https://x.org/#test #fyp #topic"),"Example #1 https://x.org/#test")


    def test_platform_specific_legacy_tags(self):
        from core.captions import caption, youtube_keywords
        script = dict(hashtags=["#niche"], tiktok_hashtags=["#niche"])
        for platform in ("youtube", "instagram", "telegram", "threads", "x"):
            self.assertEqual(caption(platform, "Text #viralreels", script), "Text")
        self.assertEqual(caption("tiktok", "Text", script), "Text\n\n#niche")
        self.assertEqual(youtube_keywords({}, "#shorts #123 #\u043c\u0435\u0436\u0456 #\u041c\u0435\u0436\u0456 #fyp"), ["\u043c\u0435\u0436\u0456"])
    def test_embedded_legacy_tag_cannot_displace_native_tags(self):
        from core.publish import _build_ig_caption
        script = dict(tiktok_seo_caption="A pause #old", instagram_hashtags=["#focus"])
        self.assertEqual(_build_ig_caption(script), "A pause\n\n#focus")
