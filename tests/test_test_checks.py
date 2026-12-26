"""Tests tab data: B-frame histograms and tests made with settings the film no longer has."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import config, quality  # noqa: E402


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

    def test_bframes_histogram_parser(self):
        self.assertEqual(quality.bframes_distribution("x264 [INFO]: " + "consecutive B-frames: " + HIST8),
                         {"limit": 8, "hit": 9.3, "buckets": [1.1, 3.0, 7.7, 17.4, 13.3, 33.4, 7.2, 7.5, 9.3]})
        self.assertIsNone(quality.bframes_distribution("x264 [INFO]: consecutive B-frames: 1.0% junk"))
        self.assertIsNone(quality.bframes_distribution("x264 [INFO]: consecutive B-frames: 9.3%"))
        self.assertIsNone(quality.bframes_distribution("no histogram"))


if __name__ == "__main__":
    unittest.main()
