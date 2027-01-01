"""HDR metadata: static values from the source, RPU handling, enhancement layer extraction."""

from __future__ import annotations

import contextlib
import hashlib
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

from engine import config, hdr, vpy  # noqa: E402
from engine.config import MASTER_DISPLAY  # noqa: E402

FRAME = {"color_primaries": "bt2020", "color_transfer": "smpte2084", "color_space": "bt2020nc",
         "chroma_location": "left", "side_data_list": [
             {"side_data_type": "Mastering display metadata", "red_x": "34000/50000", "red_y": "16000/50000",
              "green_x": "13250/50000", "green_y": "34500/50000", "blue_x": "7500/50000", "blue_y": "3000/50000",
              "white_point_x": "15635/50000", "white_point_y": "16450/50000", "min_luminance": "50/10000",
              "max_luminance": "40000000/10000"},
             {"side_data_type": "Content light level metadata", "max_content": 191, "max_average": 95}]}


def result(stdout="", code=0, stderr=""):
    return types.SimpleNamespace(stdout=stdout, stderr=stderr, returncode=code)


def quiet(fn, *args, **kw):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        value = fn(*args, **kw)
    return value, out.getvalue()


class TempFilm(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        (self.d / "src.mkv").write_bytes(b"source")
        self.cfg = {"name": "Film-Clear", "codec": "x265", "source": str(self.d / "src.mkv"),
                    "video": {"crop": [0, 0, 0, 0], "width": 1920, "height": 1080, "hdr": True, "dv": True, "bake": True,
                              "master_display": MASTER_DISPLAY, "max_cll": "", "max_cll_from": "missing"},
                    "info": {"width": 3840, "height": 2160, "fps": "24/1", "frames": 100}}
        config.save_film(self.cfg, self.d)

    def saved(self):
        return config.read_film(self.d)


class StaticMetadata(TempFilm):
    def probe(self, frame=FRAME):
        return mock.patch.object(hdr, "run", return_value=result(json.dumps({"frames": [frame]})))

    def test_mastering_display_is_read_from_the_first_frame(self):
        with self.probe():
            s = hdr.static_hdr(self.d / "src.mkv")
        self.assertEqual(s["master_display"], "G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(40000000,50)")
        self.assertEqual(s["max_cll"], "191,95")
        self.assertEqual((s["transfer"], s["primaries"], s["matrix"]), ("smpte2084", "bt2020", "bt2020nc"))

    def test_the_built_in_default_is_replaced_by_the_source_value(self):
        with self.probe():
            quiet(hdr.refresh_static_hdr, self.cfg, self.d)
        for cfg in (self.cfg, self.saved()):
            self.assertIn("G(13250,34500)", cfg["video"]["master_display"])
            self.assertEqual((cfg["video"]["max_cll"], cfg["video"]["max_cll_from"]), ("191,95", "source"))

    def test_values_that_are_already_known_stay(self):
        self.cfg["video"].update(master_display="G(1,1)B(1,1)R(1,1)WP(1,1)L(1,1)", max_cll="500,100", max_cll_from="measured")
        config.save_film(self.cfg, self.d)
        with self.probe():
            quiet(hdr.refresh_static_hdr, self.cfg, self.d)
        self.assertEqual(self.saved()["video"]["master_display"], "G(1,1)B(1,1)R(1,1)WP(1,1)L(1,1)")
        self.assertEqual(self.saved()["video"]["max_cll"], "500,100")

    def test_a_source_without_metadata_changes_nothing(self):
        with self.probe({"color_transfer": "smpte2084"}):
            quiet(hdr.refresh_static_hdr, self.cfg, self.d)
        self.assertEqual(self.saved()["video"]["master_display"], MASTER_DISPLAY)


class Rpu(TempFilm):
    def test_a_level6_failure_is_an_exception_not_an_exit(self):
        # die() raises SystemExit, which killed a finished bake
        rpu = self.d / "p81.rpu"
        rpu.write_bytes(b"r" * 5000)
        with mock.patch.object(hdr, "run", return_value=result(code=1, stderr="bad edit")):
            with self.assertRaises(RuntimeError):
                hdr.set_rpu_level6(rpu, "500,100", MASTER_DISPLAY)
            _, out = quiet(hdr.apply_level6, self.cfg["video"] | {"max_cll": "500,100"}, rpu)
        self.assertRegex(out, "(?i)warning.*level 6")
        self.assertEqual(rpu.read_bytes(), b"r" * 5000)

    def test_p81_extraction_is_all_or_nothing(self):
        def half(src, args, outs, *a, **k):
            outs[0].write_bytes(b"r" * 5000)
            raise RuntimeError("ffmpeg stopped (exit code 1)")
        with mock.patch.object(hdr, "pipe_source", side_effect=half):
            with contextlib.redirect_stdout(io.StringIO()), self.assertRaises(SystemExit):
                hdr.ensure_rpu_p81(self.cfg, self.d)
        self.assertFalse((self.d / "p81.rpu").exists())

    def test_the_level1_refresh_keeps_edits_made_meanwhile(self):
        self.cfg["video"]["max_cll_from"] = "rpu_10s"
        config.save_film(self.cfg, self.d)
        config.update_film(self.d, lambda c: c.update(title="typed during the encode"))
        (self.d / "full.rpu").write_bytes(b"r")
        with mock.patch.object(hdr, "parse_dv_info", return_value={"l1_cll": 612.4, "l1_fall": 80.2}):
            quiet(hdr.refresh_max_cll, self.cfg, self.d, self.d / "full.rpu")
        self.assertEqual(self.saved()["title"], "typed during the encode")
        self.assertEqual(self.saved()["video"]["max_cll"], "612,80")
        self.assertEqual(self.cfg["video"]["max_cll"], "612,80")


class CllMeasurement(TempFilm):
    def test_the_script_key_line_does_not_force_a_new_measurement(self):
        script = self.d / "video.vpy"
        script.write_text("clip = x\nclip.set_output()\n", encoding="utf-8")
        log = "MaxCLL: 559.2 nits\nMaxFALL: 366.8 nits\n"

        def measure(label, cmd, logpath, **_):
            Path(logpath).write_text(log, encoding="utf-8")
            return 0
        with mock.patch.object(hdr, "_run_wait", side_effect=measure) as ran:
            quiet(hdr.measure_cll, self.cfg, self.d, script, "clip")
            script.write_text(vpy.stamp_script("clip = x\nclip.set_output()\n"), encoding="utf-8")
            quiet(hdr.measure_cll, self.cfg, self.d, script, "clip")
        self.assertEqual(ran.call_count, 1)
        self.assertEqual(self.saved()["video"]["max_cll"], "559,367")


class EnhancementLayer(TempFilm):
    """el.hevc: only complete files count, BL.hevc never appears, truncated leftovers are found."""

    def extract(self, method="map", frames=100, pipe=None):
        calls = []

        def fake_pipe(src, args, outs, *a, **k):
            calls.append([str(x) for x in args])
            for q in outs:
                q.write_bytes(b"e" * 5000)
        with mock.patch.object(hdr, "bake_method", return_value=method), \
                mock.patch.object(hdr, "pipe_source", side_effect=pipe or fake_pipe), \
                mock.patch.object(hdr, "layer_frames", side_effect=lambda p, work: frames.pop(0) if isinstance(frames, list) else frames):
            _, out = quiet(hdr.extract_layers, self.cfg, self.d, 100)
        return calls, out

    def test_map_mode_never_writes_the_base_layer(self):
        calls, _ = self.extract()
        self.assertEqual(len(calls), 1)
        self.assertIn("--el-only", calls[0])
        self.assertTrue((self.d / "el.hevc").is_file())
        self.assertFalse(list(self.d.glob("*.part")))

    def test_felbaker_gets_both_layers(self):
        calls, _ = self.extract("fel")
        self.assertNotIn("--el-only", calls[0])
        self.assertTrue((self.d / "bl.hevc").is_file() and (self.d / "el.hevc").is_file())

    def test_a_complete_layer_is_reused(self):
        (self.d / "el.hevc").write_bytes(b"done")
        calls, _ = self.extract()
        self.assertEqual(calls, [])

    def test_a_truncated_layer_is_extracted_again(self):
        (self.d / "el.hevc").write_bytes(b"half")
        calls, out = self.extract(frames=[61, 100])
        self.assertEqual(len(calls), 1)
        self.assertIn("61", out)

    def test_the_layer_gets_times_once(self):
        made = []

        def mux(cmd, **k):
            made.append([str(x) for x in cmd])
            Path(cmd[cmd.index("-o") + 1]).write_bytes(b"mks")
            return types.SimpleNamespace(returncode=0, stdout="", stderr="")
        cfg = dict(self.cfg, info=dict(self.cfg.get("info") or {}, fps="24000/1001"))
        (self.d / "el.hevc").write_bytes(b"layer")
        with mock.patch.object(hdr, "bake_method", return_value="map"), mock.patch.object(hdr, "run", side_effect=mux), \
                mock.patch.object(hdr.paths, "FFMS2", self.d / "el.hevc"), mock.patch.object(hdr.paths, "FFMSINDEX", self.d / "el.hevc"), \
                mock.patch.object(hdr.indexing, "prepare", return_value=True), contextlib.redirect_stdout(io.StringIO()):
            self.assertTrue(hdr.seekable_layer(cfg, self.d) and hdr.seekable_layer(cfg, self.d))
        self.assertEqual(len(made), 1)
        self.assertIn("0:24000/1001p", made[0])
        # not an .mkv: that could be taken for the final
        self.assertEqual(sorted(p.name for p in self.d.glob("el.*")), ["el.hevc", "el.mks"])

    def test_two_jobs_never_write_the_same_layer(self):
        """A live update of the comparison and Compare in VSView read ten minutes each into one file, and lost both."""
        import threading
        import time
        inside, most, calls = [], [], []

        def slow(src, args, outs, *a, **k):
            inside.append(1)
            most.append(len(inside))
            calls.append(1)
            time.sleep(1.2)
            for q in outs:
                q.write_bytes(b"e" * 5000)
            inside.pop()
        problems = []

        def work():
            try:
                hdr.extract_layers(self.cfg, self.d, 100, need_rpu=False)
            except BaseException as exc:
                problems.append(exc)
        with mock.patch.object(hdr, "bake_method", return_value="map"), mock.patch.object(hdr, "pipe_source", side_effect=slow), \
                mock.patch.object(hdr, "layer_frames", return_value=100), contextlib.redirect_stdout(io.StringIO()) as said:
            both = [threading.Thread(target=work) for _ in range(2)]
            for t in both:
                t.start()
            for t in both:
                t.join(30)
        self.assertEqual((problems, len(calls), max(most)), ([], 1, 1))
        self.assertIn("waiting for it", said.getvalue())
        self.assertIn("already extracted", said.getvalue())

    def test_a_short_extraction_is_an_error_and_leaves_no_layer(self):
        with self.assertRaises(SystemExit):
            self.extract(frames=[61])
        self.assertFalse((self.d / "el.hevc").exists())


class DoviSummary(TempFilm):
    """dovi_tool info -s of the RPU in the final, cached until the final changes."""
    def final(self, body=b"final"):
        path = self.d / (self.cfg["name"] + ".mkv")
        path.write_bytes(body)
        return path

    def fake_run(self, calls, *, failure=None):
        def run(cmd, *args, **kwargs):
            words = [str(x) for x in cmd]
            calls.append(words)
            if failure is not None or "extract-rpu" in words:
                if failure is not None:
                    return result(code=failure, stderr="dovi_tool failed")
                Path(words[words.index("-o") + 1]).write_bytes(b"RPU-bytes" * 20)
                return result()
            if "info" in words:
                return result(stdout="Parsing RPU file...\n\nSummary:\n  Frames: 100\n  Profile: 8\n\n")
            raise AssertionError(words)
        return run

    def test_summary_comes_from_the_final_and_is_cached(self):
        self.final()
        calls = []
        with mock.patch.object(hdr, "run", side_effect=self.fake_run(calls)):
            first = hdr.dovi_summary(self.cfg, self.d)
            again = hdr.dovi_summary(self.cfg, self.d)
        self.assertEqual(first["lines"], ["Summary:", "  Frames: 100", "  Profile: 8"])
        self.assertEqual(first["rpu_md5"], hashlib.md5(b"RPU-bytes" * 20).hexdigest())
        self.assertEqual(again, first)
        self.assertEqual(len(calls), 2)
        self.assertTrue((self.d / hdr.DOVI_SUMMARY_FILE).is_file())
        self.assertIn("extract-rpu", calls[0])
        self.assertIn("info", calls[1])

    def test_a_new_final_replaces_the_cached_summary(self):
        self.final()
        calls = []
        with mock.patch.object(hdr, "run", side_effect=self.fake_run(calls)):
            hdr.dovi_summary(self.cfg, self.d)
            final = self.final(b"a longer final")
            updated = hdr.dovi_summary(self.cfg, self.d)
        self.assertEqual(updated["size"], final.stat().st_size)
        self.assertEqual(len(calls), 4)

    def test_a_failed_read_leaves_no_cache_and_does_not_raise(self):
        self.final()
        calls = []
        with mock.patch.object(hdr, "run", side_effect=self.fake_run(calls, failure=1)):
            self.assertIsNone(hdr.dovi_summary(self.cfg, self.d))
        self.assertEqual(len(calls), 1)
        self.assertFalse((self.d / hdr.DOVI_SUMMARY_FILE).exists())

    def test_only_x265_dolby_vision_films_get_a_summary(self):
        self.final()
        calls = []
        with mock.patch.object(hdr, "run", side_effect=self.fake_run(calls)):
            self.assertIsNone(hdr.dovi_summary({**self.cfg, "codec": "x264"}, self.d))
            self.assertIsNone(hdr.dovi_summary(
                {**self.cfg, "video": {**self.cfg["video"], "dv": False}}, self.d))
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
