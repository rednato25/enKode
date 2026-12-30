"""film test --quick (settings at the same bitrate) and the encoder defaults for new films."""

from __future__ import annotations

import contextlib
import copy
import io
import json
import math
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
for folder in (ROOT, ROOT / "tests"):
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))

import test_sample
from engine import encoder_defaults, jobs_queue, paths, quality, quick


class Quick(test_sample.SampleCase):
    """The encoder is a formula: bits by CRF, more with psy, so the search for the same bitrate can be checked."""

    def setUp(self) -> None:
        super().setUp()
        self.d, self.tdir = self.tdir, self.tdir / "tests"
        self.tdir.mkdir()
        self.encoded = []
        for name, value in (("encode_rc", self.encode), ("x265_stats", lambda log: json.loads(log.read_text())),
                            ("clip_info", lambda p: {"frames": 1500}), ("run", self.mux), ("fine_detail", lambda *a: 90.0),
                            ("metric_score", lambda *a: {"mean": 95.0, "p5": 90.0})):
            patcher = mock.patch.object(quick, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def encode(self, vc, script, stream, log, crf, preset, rc, **_):
        self.encoded.append((stream.stem, crf))
        psy = float(str(quick.film_tune(vc)["psy-rd"]).split(":")[0])
        stream.write_bytes(b"x")
        log.write_text(json.dumps({"kbps": 20000 * math.exp(-0.17 * (crf - 18)) * (1 + (psy - 1))}))
        return True

    def mux(self, cmd, **_):
        Path(cmd[cmd.index("-o") + 1]).write_bytes(b"x")

    def compare(self, *variants, cfg=None, crf=None):
        cfg = cfg or test_sample.CFG
        runs = []
        for name, key, value in variants:
            vc = copy.deepcopy(cfg)
            vc["video"].setdefault("tune", {})[key] = value
            runs.append((name, vc, ["%s=%s" % (key, value)]))
        with contextlib.redirect_stdout(io.StringIO()):
            quick.run_quick(SimpleNamespace(crf=crf, crfs=None, preset=None), cfg, self.d, runs)
        return json.loads((self.tdir / quick.QUICK_JSON).read_text("utf-8"))

    def test_a_bigger_variant_is_encoded_again_at_the_same_bitrate(self) -> None:
        saved = self.compare(("psy", "psy-rd", "1.3:0.0"), ("aq", "aq-strength", 0.7), crf="18")
        psy, aq = saved["rows"]
        self.assertLess(abs(psy["kbps"] / saved["base"]["kbps"] - 1), quick.SAME_KBPS)
        self.assertGreater(psy["crf"], 18)
        self.assertEqual((psy["against"]["bits"], aq["against"]["bits"], aq["crf"]), (30.0, 0.0, 18.0))
        self.assertEqual([tag for tag, _ in self.encoded].count("v_aq"), 1)

    def test_only_new_settings_are_encoded(self) -> None:
        self.compare(("aq", "aq-strength", 0.7), crf="18")
        self.encoded.clear()
        saved = self.compare(("aq", "aq-strength", 0.7), ("ref", "ref", 5))
        self.assertEqual(self.encoded, [("v_ref", 18.0)])
        self.assertEqual([r["name"] for r in saved["rows"]], ["aq", "ref"])

    def test_other_film_settings_start_over_and_the_state_says_so(self) -> None:
        self.compare(("aq", "aq-strength", 0.7), crf="18")
        self.assertTrue(quick.quick_state(test_sample.CFG, self.tdir)["current"])
        other = copy.deepcopy(test_sample.CFG)
        other["video"]["tune"] = {"aq-strength": 0.7}
        self.assertFalse(quick.quick_state(other, self.tdir)["current"])
        saved = self.compare(("ref", "ref", 5), cfg=other, crf="18")
        self.assertEqual([r["name"] for r in saved["rows"]], ["ref"])
        only_crf = copy.deepcopy(other)
        only_crf["video"].update(crf=14, rate_set="now")
        self.assertTrue(quick.quick_state(only_crf, self.tdir)["current"])

    def test_the_crf_tests_are_not_touched(self) -> None:
        self.make_in_tests()
        before = {p.name: p.read_bytes() for p in self.tdir.iterdir()}
        self.compare(("aq", "aq-strength", 0.7), crf="18")
        after = {p.name: p.read_bytes() for p in self.tdir.iterdir() if p.is_file()}
        self.assertEqual(set(after) - set(before), {quick.QUICK_JSON})
        self.assertEqual({k: after[k] for k in before}, before)

    def make_in_tests(self):
        with contextlib.redirect_stdout(io.StringIO()):
            quality.make_sample(test_sample.CFG, self.tdir)
        (self.tdir / "crf_points.json").write_text('{"points": [[17, 22000, 18], [19, 15000, 20]]}', "utf-8")

    def test_the_hardest_scenes_are_taken(self) -> None:
        items = [{"kind": "equal", "frame": i} for i in range(8)]
        items[1]["kind"], items[2]["kind"], items[3]["kind"] = "dark", "detail/grain", "flat (easy, banding risk)"
        self.assertEqual(len(quick.hard_scenes(self.tdir, items, 10)), 6)
        scores = [99.0] * 80
        for scene in (3, 5, 6):
            scores[scene * 10:(scene + 1) * 10] = [90.0] * 10
        (self.tdir / "crf_18.vmaf.json").write_text(json.dumps({"scores": scores}), "utf-8")
        self.assertEqual(quick.hard_scenes(self.tdir, items, 10, 4), [1, 2, 5, 6])

    def test_scores_are_compared_at_the_same_bitrate(self) -> None:
        base = {"kbps": 10000, "vmaf": 95.0, "detail": 90.0}
        row = {"kbps": 10300, "first_kbps": 11000, "vmaf": 95.06, "detail": None}
        self.assertEqual(quick.against(base, row), {"bits": 10.0, "vmaf": 0.0, "detail": None})

    def test_the_queue_keeps_the_kind_of_test(self) -> None:
        line = jobs_queue.queue_test_line("F", "crf", "auto", ["a:ref=5"] * 6, quick=True)
        self.assertEqual(jobs_queue._queue_parse(line)[1]["quick"], True)
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            jobs_queue.queue_test_line("F", "crf", "auto", ["a:ref=5"] * 6)


class Defaults(test_sample.SampleCase):
    def setUp(self) -> None:
        super().setUp()
        patcher = mock.patch.object(paths, "TOOLS", self.tdir)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_only_transparent_films_of_that_codec_start_with_them(self) -> None:
        encoder_defaults.save_defaults({"x264": {"aq-strength": "0.7", "psy-rd": "1.1", "bframes": 8}})
        self.assertEqual(json.loads(encoder_defaults.defaults_path().read_text("utf-8")), {"x264": {"aq-strength": 0.7, "psy-rd": "1.1:0.0"}})
        tune = encoder_defaults.new_film_tune("x264", "transparent")
        self.assertEqual((tune["aq-strength"], tune["psy-rd"], tune["ref"]), (0.7, "1.1:0.0", 4))
        self.assertEqual(encoder_defaults.new_film_tune("x264", "compact"), quality.default_tune("x264", "compact"))
        self.assertEqual(encoder_defaults.new_film_tune("x265", "transparent"), quality.default_tune("x265"))
        encoder_defaults.save_defaults({"x264": None})
        self.assertEqual(encoder_defaults.new_film_tune("x264", "transparent"), quality.default_tune("x264"))

    def test_wrong_values_change_nothing(self) -> None:
        for data in ({"x264": {"aq-mode": 5}}, {"x265": {"ref": 2.5}}, {"x265": {"psy": 1}}, {"x264": {"psy-rd": "a"}}, {"av1": {}}, []):
            with self.subTest(data), self.assertRaises(ValueError):
                encoder_defaults.save_defaults(data)
        self.assertFalse(encoder_defaults.defaults_path().exists())


if __name__ == "__main__":
    unittest.main()
