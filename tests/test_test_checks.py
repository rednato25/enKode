"""Tests tab data: B-frame histograms and tests made with settings the film no longer has."""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import types
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import config, quality, settings  # noqa: E402


def log_text(crf: float, histogram: str, b_qp: float = 20.0, kbps: float = 18603.16) -> str:
    return "\n".join([
        "x264 [INFO]: cabac=1 ref=4 crf=%s" % crf,
        "x264 [INFO]: frame B:5000 Avg QP:%.2f size: 1" % b_qp,
        "x264 [INFO]: consecutive B-frames: %s" % histogram,
        "encoded 7250 frames, 10.19 fps, %.2f kb/s, duration 0:11:51.41" % kbps,
    ]) + "\n"


HIST8 = "1.1% 3.0% 7.7% 17.4% 13.3% 33.4% 7.2% 7.5% 9.3%"


class TestChecks(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.d = self.work / "Film.1971.1080p.BluRay.x264-Clear"
        self.tdir = self.d / "tests"
        self.tdir.mkdir(parents=True)
        self.cfg = {
            "name": self.d.name, "codec": "x264", "tier": "transparent",
            "source": str(self.work / "source.mkv"),
            "video": {"crf": 18.4, "preset": "veryslow", "width": 1920, "height": 1080,
                      "tune": {"aq-mode": 3, "aq-strength": 0.7, "psy-rd": "1.1:0.0", "ipratio": 1.2,
                               "pbratio": 1.1, "bframes": 12, "ref": 4}},
            "info": {"width": 1920, "height": 1080, "fps": "24/1", "frames": 100000},
            "audio": [],
        }
        self.now_tune = config.film_tune(self.cfg)

    def write_test(self, tag: str, histogram: str = HIST8, tune: dict | None = None, *, variant: bool = False):
        (self.tdir / (tag + ".log")).write_text(log_text(17 if "17" in tag else 18, histogram), encoding="utf-8")
        settings = json.loads((self.tdir / "settings.json").read_text()) if (self.tdir / "settings.json").is_file() else {}
        settings[tag] = {"tune": tune if tune is not None else self.now_tune, "extra": "", "preset": "veryslow"}
        (self.tdir / "settings.json").write_text(json.dumps(settings), encoding="utf-8")
        variants = json.loads((self.tdir / "variants.json").read_text()) if (self.tdir / "variants.json").is_file() else {}
        variants[tag] = ["aq-strength=0.9"] if variant else []
        (self.tdir / "variants.json").write_text(json.dumps(variants), encoding="utf-8")

    def checks(self) -> dict:
        return json.loads((self.tdir / "checks.json").read_text(encoding="utf-8"))["tests"]

    def test_old_tune_marks_base_tests_not_comparable_and_removes_the_old_recommendation(self):
        old = dict(self.now_tune)
        old["bframes"] = 8
        self.write_test("crf_17", tune=old)
        self.write_test("crf_18", tune=old)
        # Old files from a previous run: they must not survive as a recommendation for the new tune.
        (self.tdir / "crf_points.json").write_text(json.dumps(
            {"src_kbps": 30000, "recommended": 18.4, "points": [[17, 18603.16, 20.0], [18, 17000, 21.0]]}), encoding="utf-8")
        table = "\n".join(quality.test_summary(self.cfg, self.d, show=False))
        self.assertIn("crf_17 x", table)
        self.assertIn("made with other settings than film.json now", table)
        self.assertIn("bframes 8 -> 12", table)
        self.assertIn("rerun film test to measure the current tune", table)
        self.assertIn("no current recommendation", table)
        self.assertNotIn("recommended by tests", table)
        checks = self.checks()
        self.assertEqual(checks["crf_17"]["bframes"], {
            "limit": 8, "hit": 9.3,
            "buckets": [1.1, 3.0, 7.7, 17.4, 13.3, 33.4, 7.2, 7.5, 9.3],
        })
        self.assertEqual(checks["crf_17"]["settings_changed"], ["bframes 8 -> 12"])
        self.assertEqual(checks["crf_18"]["settings_changed"], ["bframes 8 -> 12"])
        points = json.loads((self.tdir / "crf_points.json").read_text())
        self.assertEqual(points["points"], [])
        self.assertIsNone(points["recommended"])

    def test_matching_tune_still_counts_and_variants_are_not_called_old(self):
        self.write_test("crf_17")
        self.write_test("crf_18")
        variant_tune = dict(self.now_tune)
        variant_tune["aq-strength"] = 0.9
        self.write_test("crf_17_aq", tune=variant_tune, variant=True)
        table = "\n".join(quality.test_summary(self.cfg, self.d, show=False))
        self.assertNotIn("crf_17 x", table)
        self.assertNotIn("made with other settings", table)
        self.assertIn("crf_17_aq *", table)
        checks = self.checks()
        self.assertNotIn("settings_changed", checks["crf_17"])
        self.assertNotIn("settings_changed", checks["crf_17_aq"])
        self.assertEqual(checks["crf_18"]["bframes"]["limit"], 8)
        points = json.loads((self.tdir / "crf_points.json").read_text())
        self.assertEqual(len(points["points"]), 2)

    def test_settings_changes_show_tune_preset_and_extra(self):
        old = dict(self.now_tune)
        old["bframes"] = 8
        saved = {"tune": old, "preset": "slow", "extra": "--deblock -2:-2"}
        changes = quality.test_settings_changes(saved, self.cfg)
        self.assertEqual(changes, ["bframes 8 -> 12", "extra --deblock -2:-2 -> (none)", "preset slow -> veryslow"])
        self.assertEqual(quality.test_settings_changes({"tune": dict(self.now_tune), "extra": "", "preset": "veryslow"}, self.cfg), [])

    def header(self, tag: str, text: str):
        """The line in which the frame server says what it gave the encoder."""
        p = self.tdir / (tag + ".log")
        p.write_text("vpy  [INFO]: %s\n" % text + p.read_text(encoding="utf-8"), encoding="utf-8")

    def points(self):
        return json.loads((self.tdir / "crf_points.json").read_text(encoding="utf-8"))

    def test_a_test_at_another_size_is_not_a_point_of_the_curve(self):
        for tag, size in (("crf_17", "1920x800"), ("crf_18", "1920x1080")):
            self.write_test(tag)
            self.header(tag, size + " 1:1 @ 24/1 fps (cfr)")
        table = "\n".join(quality.test_summary(self.cfg, self.d, show=False))
        self.assertIn("different resolution", table)
        self.assertEqual([p[0] for p in self.points()["points"]], [18.0])
        self.header("crf_17", "1920x1078 1:1 @ 24/1 fps (cfr)")         # a crop corrected by two lines
        quality.test_summary(self.cfg, self.d, show=False)
        self.assertEqual([p[0] for p in self.points()["points"]], [17.0, 18.0])

    def test_another_crop_or_filter_makes_every_test_old(self):
        self.write_test("crf_17")
        self.write_test("crf_17_aq", tune=dict(self.now_tune, **{"aq-strength": 0.9}), variant=True)
        saved = json.loads((self.tdir / "settings.json").read_text())
        for row in saved.values():
            row["picture"] = quality.picture_of(self.cfg)
        (self.tdir / "settings.json").write_text(json.dumps(saved), encoding="utf-8")
        quality.test_summary(self.cfg, self.d, show=False)
        self.assertEqual(len(self.points()["points"]), 1)
        self.cfg["video"]["filters"] = {"pre": ["clip = deband(clip)"], "edges": ["not a reason"], "dirty_top": 0}
        table = "\n".join(quality.test_summary(self.cfg, self.d, show=False))
        self.assertIn("pre (none) -> clip = deband(clip)", table)
        self.assertEqual((self.points()["points"], self.points()["recommended"]), ([], None))
        self.assertIn("settings_changed", self.checks()["crf_17_aq"])

    def test_a_variant_the_film_uses_now_is_a_test_of_the_film(self):
        self.write_test("crf_17", tune=dict(self.now_tune, **{"aq-strength": 0.8}))
        self.write_test("crf_18_aq", variant=True)
        quality.test_summary(self.cfg, self.d, show=False)
        self.assertEqual([p[0] for p in self.points()["points"]], [18.0])

    def test_a_new_tune_takes_the_old_recommendation_away_at_once(self):
        config.save_film(self.cfg, self.d)
        self.write_test("crf_17")
        self.write_test("crf_18")
        (self.tdir / "crf_18.log").write_text(log_text(18, HIST8, b_qp=21.0, kbps=16000), encoding="utf-8")
        quality.test_summary(self.cfg, self.d, show=False)
        self.assertIsNotNone(self.points()["recommended"])
        with contextlib.redirect_stdout(io.StringIO()):
            settings.cmd_set(types.SimpleNamespace(dir=str(self.d), set=["title=Film"], vpy=False))
            self.assertIsNotNone(self.points()["recommended"])
            settings.cmd_set(types.SimpleNamespace(dir=str(self.d), set=["tune.aq-strength=0.95"], vpy=False))
        self.assertIsNone(self.points()["recommended"])

    def test_zones_do_not_count_as_another_setting(self):
        self.cfg["video"]["x265_extra"] = "--zones 0,3000,b=0.7 --subme 11"
        self.write_test("crf_17")
        saved = json.loads((self.tdir / "settings.json").read_text())
        saved["crf_17"]["extra"] = "--subme 11"         # what the test was given
        self.assertEqual(quality.test_settings_changes(saved["crf_17"], self.cfg), [])
        saved["crf_17"]["extra"] = "--subme 10"
        self.assertEqual(quality.test_settings_changes(saved["crf_17"], self.cfg), ["extra --subme 10 -> --subme 11"])

    def test_the_calibration_leaves_out_tests_at_another_frame_rate(self):
        settings_line = "x264 [INFO]: cabac=1 ref=4 bframes=8"
        for name, rate in (("tests/crf_17.log", "60000/1001"), ("tests/crf_18.log", "30000/1001"), ("x264.log", "30000/1001")):
            (self.d / name).write_text("vpy  [INFO]: 1920x1080 1:1 @ %s fps (cfr)\n%s\n%s" % (
                rate, settings_line, "\n".join(log_text(17, HIST8).splitlines()[1:])), encoding="utf-8")
        self.assertEqual([p[0] for p in quality.encoded_test_points(self.d, "x264")], [18.0])

    def test_bframes_histogram_parser(self):
        self.assertEqual(quality.bframes_distribution("x264 [INFO]: " + "consecutive B-frames: " + HIST8),
                         {"limit": 8, "hit": 9.3, "buckets": [1.1, 3.0, 7.7, 17.4, 13.3, 33.4, 7.2, 7.5, 9.3]})
        self.assertIsNone(quality.bframes_distribution("x264 [INFO]: consecutive B-frames: 1.0% junk"))
        self.assertIsNone(quality.bframes_distribution("x264 [INFO]: consecutive B-frames: 9.3%"))
        self.assertIsNone(quality.bframes_distribution("no histogram"))


if __name__ == "__main__":
    unittest.main()
