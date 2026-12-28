"""Which deinterlacing a source needs: the kind of a scene, the answer for a film, and what film new does with it."""

from __future__ import annotations

import importlib.util
import json
import sys
import unittest
from fractions import Fraction
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import config, create, interlace, probe  # noqa: E402
from tests.test_create import CreateCase, source_info  # noqa: E402

HAS_NUMPY = importlib.util.find_spec("numpy") is not None


@unittest.skipUnless(HAS_NUMPY, "needs numpy")
class Scenes(unittest.TestCase):
    def scene(self, moments, tff=True, telecine=True):
        """classify() of fields that show these moments, in the order they are shown."""
        import numpy as np
        rng = np.random.default_rng(1)
        picture = rng.uniform(0, 255, (1, interlace.WIDE + 600))
        picture = np.repeat(np.repeat(picture[:, ::8], 8, axis=1), interlace.HIGH, axis=0)[:, :interlace.WIDE + 600]
        fields = np.stack([picture[:, 2 * m:2 * m + interlace.WIDE] for m in moments]).astype(np.float32)
        fields += rng.normal(0, 1, fields.shape).astype(np.float32)
        first, second = fields[0::2], fields[1::2]
        return interlace.classify(*((first, second) if tff else (second, first)), 1080, telecine)

    def test_kinds_and_field_order(self):
        film = range(100)
        for tff in (True, False):
            with self.subTest(tff=tff):
                self.assertEqual(self.scene(list(range(200)), tff), ("video", tff))
                self.assertEqual(self.scene([m for m in film for _ in "ab"], tff), ("progressive", None))
                self.assertEqual(self.scene([m for m in film for _ in "ab"][1:-1], tff), ("shifted", tff))
                pulldown = [m for m in range(80) for _ in range(3 if m % 2 else 2)]
                self.assertEqual(self.scene(pulldown, tff), ("telecine", tff))

    def test_film_with_every_fourth_frame_doubled_is_telecine_too(self):
        doubled = [m for m in range(80) for _ in range(4 if m % 4 == 3 else 2)]
        self.assertEqual(self.scene(doubled)[0], "telecine")

    def test_a_still_scene_has_no_answer(self):
        self.assertEqual(self.scene([0] * 200), (None, None))


class Decision(unittest.TestCase):
    def decide(self, tff=True, **kinds):
        order = {"progressive": None}
        found = interlace.decide([(k, order.get(k, True)) for k, n in kinds.items() for _ in range(n)] + [(None, None)] * 3, tff)
        return found["deinterlace"], found["sure"]

    def test_films_measured_for_the_limits(self):
        qtgmc, tivtc = {"method": "qtgmc", "tff": True}, {"method": "tivtc", "tff": True}
        for kinds, want in [(dict(telecine=36, progressive=1), (tivtc, True)),       # Unknown Pleasures
                            (dict(telecine=31, progressive=4), (tivtc, True)),       # When Father Was Away on Business
                            (dict(video=10, progressive=26), (qtgmc, False)),        # Nostalgia for the Light
                            (dict(telecine=13, video=23, progressive=1), (qtgmc, False)),    # South of the Border
                            (dict(shifted=1, video=25, progressive=4), (qtgmc, True)),       # Carlos, extras
                            (dict(video=1, progressive=39), (None, True)),           # Together
                            (dict(video=4, progressive=30), (None, False)),
                            (dict(shifted=30, progressive=3), ({"method": "tivtc", "decimate": False, "tff": True}, True)),
                            (dict(progressive=3), (None, False)), ({}, (None, False))]:
            with self.subTest(**kinds):
                self.assertEqual(self.decide(**kinds), want)

    def test_the_file_says_the_field_order_when_the_picture_does_not(self):
        scenes = [("telecine", None)] * 9
        self.assertFalse(interlace.decide(scenes, False)["deinterlace"]["tff"])
        self.assertTrue(interlace.decide([("telecine", True)] * 9, False)["deinterlace"]["tff"])


class Probe(unittest.TestCase):
    def read(self, rate, frames, order="tt"):
        raw = {"streams": [{"codec_type": "video", "width": 1920, "height": 1080, "field_order": order, "r_frame_rate": rate,
                            "tags": {"NUMBER_OF_FRAMES": str(frames)}}], "format": {"duration": "1001.0"}}
        with mock.patch.object(probe, "ffprobe_json", return_value=raw):
            inf = probe.probe_source(Path("x.mkv"))
        return Fraction(inf["fps"]), inf["frames"], interlace.can_be_interlaced(inf)

    def test_rates_and_counts_of_fields_become_frames(self):
        ntsc = Fraction(30000, 1001)
        self.assertEqual(self.read("19001/317", 60000), (ntsc, 30000, True))
        self.assertEqual(self.read("30000/1001", 60000), (ntsc, 30000, True))
        self.assertEqual(self.read("50/1", 25025), (25, 25025, True))
        self.assertEqual(self.read("60000/1001", 60000, "progressive"), (2 * ntsc, 60000, False))
        self.assertEqual(self.read("24000/1001", 24000, "progressive"), (Fraction(24000, 1001), 24000, False))
        self.assertEqual(self.read("25/1", 25025, "progressive"), (25, 25025, True))


class NewFilm(CreateCase):
    TIVTC = {"method": "tivtc", "tff": True}

    def new(self, found, *args, source=0, **info):
        self.info["ep%d.mkv" % (source + 1)] = source_info(fps="30000/1001", fps_f=30000 / 1001, **info)
        with mock.patch.object(create, "detect_and_print", return_value=found) as measured:
            self.film_cli("new", self.sources[source], "--name", "F%d.2001-Clear" % source, *self.NEW, *args)
        return config.read_film(self.work / ("F%d.2001-Clear" % source)), measured.called

    def test_the_answer_is_saved_and_used_in_the_script(self):
        cfg, _ = self.new({"deinterlace": self.TIVTC, "sure": True, "text": "telecined"})
        self.assertEqual(cfg["video"]["filters"]["deinterlace"], self.TIVTC)
        script = (self.work / cfg["name"] / "video.vpy").read_text(encoding="utf-8")
        self.assertIn("core.tivtc.TDecimate(clip)", script)
        self.assertIn("AssumeFPS(clip, fpsnum=30000, fpsden=1001)", script)
        self.assertIn("telecined", (self.work / cfg["name"] / "plan.txt").read_text(encoding="utf-8"))

    def test_film_at_24_fps_is_not_measured(self):
        self.film_cli("new", self.sources[0], "--name", "A.2001-Clear", *self.NEW)
        with mock.patch.object(create, "detect_and_print", side_effect=AssertionError):
            self.film_cli("new", self.sources[1], "--name", "B.2001-Clear", *self.NEW)

    def test_copied_settings_do_not_replace_a_sure_answer(self):
        self.new({"deinterlace": None, "sure": True, "text": "progressive"})
        first = str(self.work / "F0.2001-Clear")
        cfg, _ = self.new({"deinterlace": self.TIVTC, "sure": True, "text": "t"}, "--copy-from", first, source=1)
        self.assertEqual(cfg["video"]["filters"]["deinterlace"], self.TIVTC)

    def test_the_command_writes_only_what_it_knows(self):
        cfg, _ = self.new({"deinterlace": self.TIVTC, "sure": True, "text": "t"})
        folder = self.work / cfg["name"]
        now = lambda: json.loads(config.strip_jsonc((folder / "film.json").read_text(encoding="utf-8")))["video"]["filters"]["deinterlace"]
        qtgmc = {"method": "qtgmc", "tff": False}
        with (mock.patch.object(interlace, "probe_source", self.probe),
              mock.patch.object(interlace, "detect", return_value={"deinterlace": None, "sure": False, "text": "?"}) as detect):
            self.film_cli("deinterlace", "--dir", str(folder), code=1)
            self.assertEqual(now(), self.TIVTC)
            detect.return_value = {"deinterlace": qtgmc, "sure": True, "text": "v"}
            self.film_cli("deinterlace", "--dir", str(folder), "--dry")
            self.assertEqual(now(), self.TIVTC)
            self.film_cli("deinterlace", "--dir", str(folder))
            self.assertEqual(now(), qtgmc)

    def test_scan_saves_the_recommendation_and_apply_saved_uses_it(self):
        cfg, _ = self.new({"deinterlace": None, "sure": True, "text": "progressive"})
        folder = self.work / cfg["name"]
        config.update_film(folder, lambda c: (c["info"].update(fps="19001/317", frames=60000),
                                               c["interlace_scan"] is None))
        qtgmc = {"method": "qtgmc", "tff": True}
        found = {"deinterlace": qtgmc, "sure": False, "text": "interlaced video, top field first; mixed"}
        with mock.patch.object(interlace, "probe_source", self.probe):
            with mock.patch.object(interlace, "detect", return_value=found) as detect:
                self.film_cli("deinterlace", "--dir", str(folder), "--scan")
                self.assertEqual(detect.call_count, 1)
                scan = config.read_film(folder)["interlace_scan"]
                self.assertEqual(scan["recommended"], qtgmc)
                self.assertFalse(scan["sure"])
                self.assertIn("mixed", scan["text"])
                self.assertIsNone(config.read_film(folder)["video"]["filters"]["deinterlace"])
            self.film_cli("deinterlace", "--dir", str(folder), "--apply-saved")
        after = config.read_film(folder)
        self.assertEqual(after["video"]["filters"]["deinterlace"], qtgmc)
        self.assertEqual((after["info"]["fps"], after["info"]["frames"]), ("30000/1001", 2400))

    def test_apply_saved_needs_a_scan(self):
        cfg, _ = self.new({"deinterlace": None, "sure": True, "text": "progressive"})
        self.film_cli("deinterlace", "--dir", str(self.work / cfg["name"]), "--apply-saved", code=1)

    def test_a_thorough_scan_uses_and_remembers_120_scenes(self):
        cfg, _ = self.new({"deinterlace": None, "sure": True, "text": "progressive"})
        folder = self.work / cfg["name"]
        found = {"deinterlace": {"method": "qtgmc", "tff": True}, "sure": False, "text": "mixed"}
        with mock.patch.object(interlace, "probe_source", self.probe):
            with mock.patch.object(interlace, "detect", return_value=found) as detect:
                self.film_cli("deinterlace", "--dir", str(folder), "--scan", "--scenes", "120")
            self.assertEqual(detect.call_args.args[2], 120)
            self.assertEqual(config.read_film(folder)["interlace_scan"]["scenes"], 120)
            detect.reset_mock()
            self.film_cli("deinterlace", "--dir", str(folder), "--scan", "--scenes", "5", code=1)
            detect.assert_not_called()

    def test_preview_writes_raw_and_deinterlaced_branches_without_encoding(self):
        cfg, _ = self.new({"deinterlace": None, "sure": True, "text": "progressive"})
        folder = self.work / cfg["name"]
        config.update_film(folder, lambda c: c["video"]["filters"].update(
            deinterlace={"method": "qtgmc", "tff": True}))
        cfg = config.read_film(folder)
        with mock.patch.object(interlace, "_vsview_open") as opened:
            script = interlace.open_deinterlace_preview(cfg, folder)
        self.assertEqual(script, folder / "deinterlace" / "compare.vpy")
        wrapper = script.read_text(encoding="utf-8")
        self.assertIn("_label(_raw, 'No QTGMC'", wrapper)
        self.assertIn("_label(_deinterlaced, 'SOURCE QTGMC'", wrapper)
        self.assertIn("_set_output(_raw, 0, 'No QTGMC')", wrapper)
        self.assertIn("_set_output(_deinterlaced, 1, 'SOURCE QTGMC')", wrapper)
        self.assertNotIn("_encode =", wrapper)
        self.assertIn("QTGMC", (folder / "deinterlace" / "deinterlaced.vpy").read_text(encoding="utf-8"))
        self.assertNotIn("QTGMC", (folder / "deinterlace" / "raw.vpy").read_text(encoding="utf-8"))
        opened.assert_called_once_with(script)

    def test_preview_labels_the_encode_with_the_release_names_when_final_exists(self):
        cfg, _ = self.new({"deinterlace": None, "sure": True, "text": "progressive"})
        folder = self.work / cfg["name"]
        config.update_film(folder, lambda c: c["video"]["filters"].update(
            deinterlace={"method": "qtgmc", "tff": True}))
        cfg = config.read_film(folder)
        cfg["name"] = cfg["name"].rsplit("-", 1)[0] + "-ZZiro"
        (folder / (cfg["name"] + ".mkv")).write_bytes(b"")
        with mock.patch.object(interlace, "_vsview_open"):
            script = interlace.open_deinterlace_preview(cfg, folder)
        wrapper = script.read_text(encoding="utf-8")
        owner = interlace._preview_encoder_label(cfg)
        self.assertEqual(owner, "ZZiro")
        self.assertIn("_label(_encode, %r, _hdr(_encode))" % (owner + " QTGMC"), wrapper)
        self.assertIn("_set_output(_encode, 2, %r)" % (owner + " QTGMC"), wrapper)


if __name__ == "__main__":
    unittest.main()
