"""film test: calibration against finished films, adaptive CRF probes, smoke isolation and VMAF completeness.

fixtures/calibration_films.json was extracted read-only from 13 real encodes: the settings and statistics lines of
their logs, film.json / encode.json fields and test points."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import config, encoder, paths, quality  # noqa: E402

try:
    # load it now: a first import inside another test's patched sys.modules cannot be repeated later
    import numpy  # noqa: E402,F401
except ImportError:
    numpy = None

FILMS = {f["folder"]: f for f in json.loads(
    (ROOT / "tests" / "fixtures" / "calibration_films.json").read_text(encoding="utf-8"))}


def real(prefix):
    return next(f for name, f in FILMS.items() if name.startswith(prefix))


def write_film(root, f, **changes):
    """Rebuild a film folder from the fixture."""
    f = {**json.loads(json.dumps(f)), **changes}
    d = root / f["folder"]
    (d / "tests").mkdir(parents=True)
    config.save_film({"name": f["folder"], "source": f["source"], "codec": f["codec"], "tier": f["tier"],
                      "video": f["video"], "info": {"frames": f["frames"], "fps": "24000/1001"}, "audio": []}, d)
    (d / "encode.json").write_text(json.dumps({"codec": f["codec"], **f["encode"]}), encoding="utf-8")
    (d / (f["codec"] + ".log")).write_text("\n".join(f["log"]) + "\n", encoding="utf-8")
    for stem, lines in f["tests"].items():
        (d / "tests" / (stem + ".log")).write_text("\n".join(lines) + "\n", encoding="utf-8")
    for name, key in (("variants.json", "variants"), ("crf_points.json", "points")):
        if f[key]:
            (d / "tests" / name).write_text(json.dumps(f[key]), encoding="utf-8")
    return d


class WorkFolder(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        p = mock.patch.object(paths, "WORKROOT", self.work)
        p.start()
        self.addCleanup(p.stop)


class Backtest(WorkFolder):
    """What the calibration would have learned from each real film: real kb/s / predicted kb/s."""

    # film: (kcorr, films it is based on); None = its tests used other settings, so nothing can be learned
    EXPECTED = {
        "ep1": 0.996, "ep2": 0.990, "ep3": 0.988, "ep4": 1.010, "Frost": 1.065, "Amalia": 1.023, "Morning": None,
        "Clara": None, "Vozvrashchenie.Dolgaya": 0.992, "Vozvrashchenie.Rassvet": 1.008,
        "The.Glass": 0.977, "Grannarna": 0.974, "Neighbours": 1.016,
    }

    def test_every_real_film(self):
        self.assertEqual(len(self.EXPECTED), len(FILMS))
        for prefix, want in self.EXPECTED.items():
            with self.subTest(prefix):
                f = real(prefix)
                sample = quality._calibration_sample(write_film(self.work, f), f["codec"])
                if want is None:
                    self.assertIsNone(sample)
                else:
                    self.assertAlmostEqual(sample[1], want, delta=0.006)

    def test_matching_settings_predict_better_than_the_base_curve(self):
        # these three were encoded with a variant; against the base points they were 9-13% off
        for prefix, base_error in (("Frost", 0.131), ("Amalia", 0.091), ("The.Glass", 0.090)):
            with self.subTest(prefix):
                f = real(prefix)
                d = write_film(self.work, f)
                kbps = encoder.x265_stats(d / "x264.log")["kbps"]
                base = kbps / quality.crf_kbps_at(f["points"]["points"], "x264", f["encode"]["crf"])
                self.assertAlmostEqual(base - 1, base_error, delta=0.006)
                self.assertLess(abs(quality._calibration_sample(d, "x264")[1] - 1), base_error / 1.9)

    def test_typical_error_over_all_films(self):
        for f in FILMS.values():
            write_film(self.work, f)
        cal = quality.crf_calibration("x264")
        self.assertEqual(len(cal.films), 11)
        self.assertAlmostEqual(cal.kcorr, 0.996, delta=0.005)
        self.assertAlmostEqual(cal.low, 0.974, delta=0.005)
        self.assertAlmostEqual(cal.high, 1.065, delta=0.005)
        self.assertEqual(cal.scope, "codec")


class Calibration(WorkFolder):
    def test_the_encoded_crf_counts_not_the_one_in_film_json(self):
        f = json.loads(json.dumps(real("ep1")))
        f["video"]["crf"] = 18.5                  # edited after the encode
        self.assertAlmostEqual(quality._calibration_sample(write_film(self.work, f), "x264")[1], 0.996, delta=0.006)

    def test_films_of_the_same_series_come_first(self):
        for prefix in ("ep1", "ep2", "Frost", "Amalia", "Grannarna"):
            write_film(self.work, real(prefix))
        ep3 = {"name": "ep3", "source": real("ep3")["source"], "codec": "x264", "video": {}}
        cal = quality.crf_calibration("x264", ep3)
        self.assertEqual((cal.scope, len(cal.films)), ("series", 2))
        self.assertAlmostEqual(cal.kcorr, 0.993, delta=0.004)
        other = {"name": "x", "source": "F:/Downloads/Wren.1969.mkv", "codec": "x264", "video": {}}
        self.assertEqual(quality.crf_calibration("x264", other).scope, "codec")

    def test_a_film_does_not_calibrate_itself(self):
        d = write_film(self.work, real("ep1"))
        self.assertEqual(quality.crf_calibration("x264", config.read_film(d), d), quality.NO_CALIBRATION)

    def test_unusable_encodes_are_skipped(self):
        for change in ({"finished": None}, {"rc": "2pass"}, {"limit": 240}, {"error": "990 of 1000"}):
            with self.subTest(change), tempfile.TemporaryDirectory() as td:
                f = json.loads(json.dumps(real("ep1")))
                f["encode"].update(change)
                self.assertIsNone(quality._calibration_sample(write_film(Path(td), f), "x264"))

    def test_smoke_results_never_count(self):
        f = json.loads(json.dumps(real("ep1")))
        smoke = [x.replace("encoded 7852 frames", "encoded 24 frames") for x in f["tests"]["crf_18"]]
        self.assertNotEqual(smoke, f["tests"]["crf_18"])
        f["tests"] = {"crf_16.5": smoke, "smoke_crf_16": f["tests"]["crf_18"]}
        self.assertIsNone(quality._calibration_sample(write_film(self.work, f), "x264"))

    def test_x265_variants_are_told_apart_by_the_saved_settings(self):
        # the x265 log does not print ipratio/pbratio
        f = json.loads(json.dumps(real("Morning")))
        log = [x for x in f["log"]]
        f["encode"]["tune"] = {"ipratio": 1.3}
        f["tests"] = {"crf_18_a": log, "crf_18_b": log}
        d = write_film(self.work, f)
        for tag, ratio in (("crf_18_a", 1.3), ("crf_18_b", 1.4)):
            quality._settings_note(d / "tests", tag, {"codec": "x265", "tier": "transparent",
                                                      "video": {"tune": {"ipratio": ratio}}}, "veryslow")
        saved = json.loads((d / "tests" / "settings.json").read_text())
        st = json.loads((d / "encode.json").read_text())
        st.update(tune=saved["crf_18_a"]["tune"], extra="", preset="veryslow")
        (d / "encode.json").write_text(json.dumps(st))
        self.assertEqual(len(quality.encoded_test_points(d, "x265")), 1)


class SeriesKey(unittest.TestCase):
    def key(self, source, name=""):
        return quality.series_key({"source": source, "name": name})

    def test_same_series(self):
        for a, b in (
            (("S:/Road to Harbin/ep1.mkv",), ("S:/Road to Harbin/ep4.mkv",)),
            (("F:/T/Homecoming.Part.I.The.Long.Road.1970.mkv",), ("F:/T/Homecoming.Part.V.The.Last.Train.1971.mkv",)),
            (("F:/T/Show.S01E01.Pilot.1080p.mkv",), ("F:/other/Show.S02E03.End.1080p.mkv",)),
            (("S:/x/ep1.mkv", "Show.2020.S01E01.1080p-Clear"), ("S:/x/ep2.mkv", "Show.2020.S01E02.1080p-Clear")),
        ):
            with self.subTest(a):
                self.assertEqual(self.key(*a), self.key(*b))

    def test_the_real_library_has_two_series(self):
        keys = {}
        for f in FILMS.values():
            keys.setdefault(self.key(f["source"], f["folder"]), []).append(f["folder"][:5])
        self.assertEqual(sorted(len(v) for v in keys.values() if len(v) > 1), [2, 4])


class AutoProbes(WorkFolder):
    def test_start_from_the_same_series_then_the_recent_median_then_film_json(self):
        cfg = {"name": "ep3", "source": real("ep3")["source"], "codec": "x264", "tier": "transparent", "video": {"crf": 19.9}}
        d = self.work / "new"
        self.assertEqual(quality.expected_crf(cfg, d)[0], 19.9)
        for prefix, rec in (("Frost", 21.5), ("Amalia", 19.2), ("Neighbours", 19.8)):
            f = json.loads(json.dumps(real(prefix)))
            f["points"]["recommended"] = rec
            write_film(self.work, f)
        self.assertEqual(quality.expected_crf(cfg, d)[0], 19.8)
        f = json.loads(json.dumps(real("ep1")))
        f["points"]["recommended"] = 15.9
        write_film(self.work, f)
        self.assertEqual(quality.expected_crf(cfg, d)[0], 15.9)

    def test_older_points_without_a_saved_recommendation(self):
        d = write_film(self.work, real("ep1"))
        self.assertAlmostEqual(quality.saved_recommendation(d), 15.9, delta=0.11)

    def test_which_crf_comes_next(self):
        nxt = quality.next_auto_crf
        self.assertEqual(nxt([20.0], 18.6), 18.6)
        self.assertEqual(nxt([16.0], 15.9), 15.5)               # too close: step away to measure the slope
        self.assertEqual(nxt([16.0], 16.2), 16.5)
        self.assertIsNone(nxt([15.5, 16.0], 15.8))              # within 0.3 of a measured one
        self.assertEqual(nxt([20.0, 21.6], 22.9), 22.9)
        self.assertIsNone(nxt([20.0, 21.6, 22.9], 24.0))        # never more than three
        self.assertIsNone(nxt([20.0], None))
        self.assertEqual(nxt([12.0], 3.0), 10.0)


class LogHeader(unittest.TestCase):
    def test_the_frame_server_rate_is_read_for_both_encoders(self) -> None:
        self.assertAlmostEqual(quality._log_fps("vpy  [INFO]: 1920x1080 1:1 @ 30000/1001 fps (cfr)"), 30000 / 1001)
        self.assertAlmostEqual(quality._log_fps("vpy  [INFO]: 1920x1080 fps 24/1 i420p10 frames 0 - 7249"), 24.0)
        self.assertIsNone(quality._log_fps("x264 [INFO]: no frame header here"))


class TestCommand(WorkFolder):
    """cmd_test with an encoder that follows a known curve: ratio 1.0 near CRF 17.3."""

    def setUp(self):
        super().setUp()
        self.d = self.work / "Film.2020.1080p.BluRay.x264-Clear"
        (self.d / "tests").mkdir(parents=True)
        self.cfg = {"name": self.d.name, "codec": "x264", "tier": "transparent", "source": "S:/a/Film.mkv",
                    "video": {"crf": 19.9, "rc": "crf", "preset": "veryslow", "width": 1920, "height": 1080,
                              "crop": [0, 0, 0, 0], "hdr": False, "filters": {}},
                    "info": {"width": 1920, "height": 1080, "fps": "24/1", "frames": 100000}, "audio": []}
        config.save_film(self.cfg, self.d)
        with open(self.d / "tests" / "sample_src.mkv", "wb") as f:
            f.truncate(13_700_000)      # 75 frames at 35 Mb/s, so the 75%-of-source limit stays out of the way
        self.made, self.failing = [], ()
        for name, new in (("make_sample", lambda cfg, tdir, **kw: [tdir / ("sample_smoke.mkv" if kw.get("smoke") else "sample_src.mkv")]),
                          ("source_video_kbps", lambda src: 35000.0),
                          ("clip_info", lambda p: {"frames": 75, "chromaloc": 0}), ("encode_rc", self.encode),
                          ("metric_score", lambda *a: {"error": "off"}), ("refresh_compare_script", lambda t: False),
                          ("run", lambda cmd, **kw: types.SimpleNamespace(returncode=0, stdout="", stderr=""))):
            p = mock.patch.object(quality, name, new)
            p.start()
            self.addCleanup(p.stop)

    def encode(self, cfg, vpy, out, log, crf, preset, rcs, **kw):
        crf = float(crf)
        self.made.append(log.stem)
        if crf in self.failing:
            return False
        kbps, bqp = 16000 * 0.85 ** (crf - 17), 16.0 + 1.0 * (crf - 17)
        log.write_text("vpy [INFO]: 1920x1080 1:1 @ 24/1 fps (cfr)\n"
                       "x264 [INFO]: cabac=1 ref=4 crf=%s\nx264 [INFO]: frame B:5000 Avg QP:%.2f size: 1\n"
                       "encoded %d frames, 24.00 fps, %.2f kb/s, duration 0:05:00.00\n" % (
                           crf, bqp, 24 if preset == "ultrafast" else 75, kbps), encoding="utf-8")
        out.write_bytes(b"x")
        return True

    def test_(self, crfs="auto", **kw):
        a = dict(dir=str(self.d), crf=None, crfs=crfs, chunks=None, len=None, skip_start=1000, preset=None, tag=None,
                 variant=None, tune=None, extra=None, abr=None, resample=False, smoke=False, no_probe=True, no_metric=True)
        a.update(kw)
        out, code = io.StringIO(), 0
        with contextlib.redirect_stdout(out):
            try:
                quality.cmd_test(types.SimpleNamespace(**a))
            except SystemExit as exc:
                code = exc.code
        self.out = out.getvalue()
        return code

    test_.__test__ = False

    def points(self):
        return json.loads((self.d / "tests" / "crf_points.json").read_text(encoding="utf-8"))

    def test_auto_finds_the_answer_in_two_or_three_probes(self):
        self.assertEqual(self.test_(), 0)
        self.assertEqual(self.made[0], "crf_20")
        self.assertIn(len(self.made), (2, 3))
        self.assertAlmostEqual(self.points()["recommended"], 17.0, delta=0.15)
        self.assertIn("Recommendation: CRF 17", self.out)
        self.assertTrue((self.d / "tests" / "rezultate.txt").is_file())

    def test_auto_only_recommends(self):
        before = (self.d / "film.json").read_bytes()
        self.test_()
        self.assertEqual((self.d / "film.json").read_bytes(), before)
        self.assertFalse((self.d / "encode.json").exists())

    def test_a_manual_list_still_works(self):
        self.assertEqual(self.test_("16,17,18"), 0)
        self.assertEqual(self.made, ["crf_16", "crf_17", "crf_18"])
        self.assertAlmostEqual(self.points()["recommended"], 17.0, delta=0.15)

    def test_tests_made_before_a_frame_rate_change_are_ignored(self):
        self.assertEqual(self.test_("16,17,18"), 0)
        self.assertIsNotNone(self.points()["recommended"])
        for log in (self.d / "tests").glob("crf_*.log"):
            log.write_text(log.read_text(encoding="utf-8").replace("@ 24/1 fps", "@ 48/1 fps"), encoding="utf-8")
        self.cfg["video"]["filters"]["deinterlace"] = {"method": "qtgmc", "tff": True}
        with contextlib.redirect_stdout(io.StringIO()):
            table = "\n".join(quality.test_summary(self.cfg, self.d))
        self.assertIn("different frame rate than the current video pipeline", table)
        self.assertNotIn("recommended by tests", table)
        self.assertIsNone(self.points()["recommended"])
        self.assertEqual(self.points()["points"], [])

    def test_smoke_leaves_no_trace_in_the_real_results(self):
        self.test_("16,17,18")
        before = self.points()
        self.assertEqual(self.test_("17", smoke=True), 0)
        self.assertEqual(self.made[-1], "smoke_crf_17")
        self.assertEqual(self.points(), before)
        self.assertNotIn("smoke", json.dumps(json.loads((self.d / "tests" / "variants.json").read_text())))
        with contextlib.redirect_stdout(io.StringIO()):
            table = "\n".join(quality.test_summary(self.cfg, self.d))
        self.assertNotIn("smoke", table)

    def test_a_failed_test_encode_is_the_exit_code(self):
        self.failing = (17.0,)
        self.assertEqual(self.test_("16,17,18"), 1)
        self.assertIn("crf_17", self.out.splitlines()[-1])


class SampleProbe(unittest.TestCase):
    @unittest.skipUnless(numpy, "needs numpy")
    def test_results_keep_the_order_of_the_film(self):
        def ffmpeg(cmd, **kw):
            t = float(cmd[cmd.index("-ss") + 1])
            return types.SimpleNamespace(stdout=bytes([int(t) % 250]) * (480 * 270) if int(t) % 7 else b"")
        with mock.patch.object(quality.subprocess, "run", ffmpeg):
            stats = quality.sample_probe("x.mkv", 1000.0, 50)
        self.assertEqual([s["t"] for s in stats], sorted(s["t"] for s in stats))
        self.assertEqual(len(stats), sum(1 for i in range(50) if int(round(1000 * (0.03 + 0.94 * (i + 0.5) / 50), 3)) % 7))
        self.assertTrue(all(abs(s["mean"] - int(round(s["t"], 3)) % 250) < 0.5 for s in stats))


@unittest.skipUnless(importlib.util.find_spec("vapoursynth") and paths.FFMPEG.is_file(), "needs VapourSynth and ffmpeg")
class VmafCompleteness(unittest.TestCase):
    """The real ffmpeg + frame server on a tiny synthetic clip."""

    SCRIPT = ("import vapoursynth as vs\ncore = vs.core\n"
              "clip = core.std.BlankClip(width=192, height=192, format=vs.YUV420P8, length=%d, fpsnum=24, color=[90, 120, 130])\n"
              "%sclip.set_output()\n")

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.d = Path(cls.tmp.name)
        for name, frames in (("full.mkv", 48), ("short.mkv", 30)):
            cls.subprocess_run([str(paths.FFMPEG), "-v", "error", "-y", "-f", "lavfi", "-i",
                                "color=c=gray:s=192x192:r=24", "-frames:v", str(frames), "-c:v", "ffv1", str(cls.d / name)])

    @staticmethod
    def subprocess_run(cmd):
        import subprocess
        subprocess.run(cmd, check=True)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def score(self, dist, frames=48, extra=""):
        ref = self.d / "ref.vpy"
        ref.write_text(self.SCRIPT % (frames, extra), encoding="utf-8")
        return quality.metric_score(ref, self.d / dist, self.d / "out.vmaf.json")

    def test_a_complete_comparison_gives_a_score(self):
        sc = self.score("full.mkv")
        if "no libvmaf" in sc.get("error", ""):
            self.skipTest(sc["error"])
        self.assertEqual(sc.get("frames"), 48, sc)
        self.assertTrue((self.d / "out.vmaf.json").is_file())

    def test_a_short_encode_is_an_error(self):
        self.assertIn("of 48 frames", self.score("short.mkv")["error"])
        self.assertFalse((self.d / "out.vmaf.json").exists())

    def test_a_frame_server_that_dies_is_an_error(self):
        boom = ("def _boom(n):\n    if n > 20:\n        raise RuntimeError('lost')\n    return clip0\n"
                "clip0 = clip\nclip = core.std.FrameEval(clip0, _boom)\n")
        self.assertIn("error", self.score("full.mkv", extra=boom))
        self.assertFalse((self.d / "out.vmaf.json").exists())

    def test_a_broken_script_is_an_error(self):
        self.assertIn("does not run", self.score("full.mkv", extra="1/0\n")["error"])


if __name__ == "__main__":
    unittest.main()
