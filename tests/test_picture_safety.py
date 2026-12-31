"""The picture is never cut or described wrong without a word: crop, Dolby Vision active area, odd sources, stopped encodes."""

from __future__ import annotations

import contextlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import config, create, edges, encoder, hdr, paths, probe, state, workflow  # noqa: E402

UHD = (3840, 2160)
SCOPE, FULL = (0, 0, 276, 276), (0, 0, 0, 0)


class Crop(unittest.TestCase):
    def test_an_imax_scene_keeps_its_picture(self):
        crop, notes, varies = edges.choose_crop([SCOPE] * 200 + [FULL] * 12, UHD)
        self.assertEqual((crop, varies), ([0, 0, 0, 0], True))
        self.assertIn("IMAX", notes[0])

    def test_a_constant_film_is_cropped_without_notes(self):
        self.assertEqual(edges.choose_crop([SCOPE] * 200, UHD, [SCOPE] * 12), ([0, 0, 276, 276], [], False))

    def test_a_studio_logo_does_not_bring_the_bars_back(self):
        crop, notes, _ = edges.choose_crop([SCOPE] * 200, UHD, [FULL] * 2 + [SCOPE] * 10)
        self.assertEqual(crop, [0, 0, 276, 276])
        self.assertIn("logo", notes[0])

    def test_an_imax_prologue_does(self):
        crop, notes, _ = edges.choose_crop([SCOPE] * 200, UHD, [FULL] * 6 + [SCOPE] * 6)
        self.assertEqual(crop, [0, 0, 0, 0])
        self.assertIn("opening", notes[0])

    def test_a_small_difference_is_said(self):
        crop, notes, varies = edges.choose_crop([(0, 0, 140, 140)] * 50 + [(0, 0, 136, 140)], (1920, 1080))
        self.assertEqual((crop, varies), ([0, 0, 136, 140], False))
        self.assertIn("thin black line", notes[0])

    def test_the_metadata_of_the_disc_is_only_a_claim(self):
        measured = {"crop": [0, 0, 0, 0], "frames": 200, "varies": True, "notes": ["top varies"]}
        scan = edges.crop_scan(measured, {"left": 0, "right": 0, "top": 276, "bottom": 276})
        self.assertEqual((scan["crop"], scan["varies"], len(scan["notes"])), ([0, 0, 0, 0], True, 2))
        self.assertIn("[0, 0, 276, 276]", scan["notes"][1])
        self.assertEqual(len(edges.crop_scan(measured, {"top": 1})["notes"]), 1)

    def test_check_says_when_the_crop_cuts_a_scene(self):
        cfg = {"video": {"crop": [0, 0, 276, 276]}, "crop_scan": {"crop": [0, 0, 0, 0], "notes": ["top varies"]}}
        self.assertIn("cuts picture", workflow.crop_warnings(cfg)[0])
        cfg["video"]["crop"] = [0, 0, 0, 0]
        self.assertEqual(workflow.crop_warnings(cfg), ["crop: top varies"])
        self.assertEqual(workflow.crop_warnings({"video": {}}), [])


class CropOfANewFilm(unittest.TestCase):
    """film new on a Dolby Vision source: ten seconds of metadata do not decide the crop of the film."""

    def new(self, measured, *args):
        info = {"raw": {}, "width": 3840, "height": 2160, "fps": "24/1", "fps_f": 24.0, "frames": 2400, "vcodec": "hevc", "vprofile": "Main 10",
                "hdr10": True, "dv_profile": 8, "cll": None, "md": None, "audio": [], "subs": [], "chapters": [], "duration": 100.0}
        dv = {"profile": 8, "el": "", "l5": {"left": 0, "right": 0, "top": 276, "bottom": 276}}
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "Film.2020.mkv"
            src.write_bytes(b"x")
            out = io.StringIO()
            with contextlib.redirect_stdout(out), mock.patch.multiple(
                    create, probe_source=lambda s: dict(info), dv_info=lambda *a, **k: dv, autocrop_probe=lambda *a, **k: measured,
                    static_hdr=lambda s: {}, has_hdr10plus=lambda s: False, fill_delays=lambda *a: False,
                    extract_chapters_xml=lambda *a: None, lower_priority=lambda: None), \
                    mock.patch.object(create.indexing, "suits", lambda inf: False):
                a = types.SimpleNamespace(remux=str(src), dir=str(Path(tmp) / "film"), codec=None, crop=None, no_bake=False, crf=None, group=None,
                                          width=None, name="Film.2020.1080p.UHD.BluRay.DV.HDR10.x265-Clear", preset=None, force=False,
                                          no_ask=True, no_edges=True, no_autocrop="--no-autocrop" in args)
                create.cmd_new(a)
            return config.read_film(Path(tmp) / "film"), out.getvalue()

    def test_the_picture_decides(self):
        cfg, out = self.new({"ok": True, "crop": [0, 0, 0, 0], "frames": 200, "active": [3840, 2160], "varies": True, "notes": ["top varies"]})
        self.assertEqual((cfg["video"]["crop"], cfg["video"]["crop_from"], cfg["video"]["height"]), ([0, 0, 0, 0], "auto", 1080))
        self.assertTrue(cfg["crop_scan"]["varies"])
        self.assertIn("the picture was used", out)

    def test_metadata_is_the_fallback_and_says_so(self):
        for measured, args in (({"ok": False, "msg": "too dark"}, ()), ({"ok": True}, ("--no-autocrop",))):
            cfg, _ = self.new(measured, *args)
            self.assertEqual((cfg["video"]["crop"], cfg["video"]["crop_from"]), ([0, 0, 276, 276], "L5"))
            self.assertIn("ten seconds", cfg["crop_scan"]["notes"][0])


def picture(crop, width, height):
    return {"video": {"crop": crop, "width": width, "height": height}, "info": {"width": 3840, "height": 2160}}


class ActiveArea(unittest.TestCase):
    L5 = {"left": 0, "right": 0, "top": 276, "bottom": 276}

    def test_what_is_left_of_the_bars_in_pixels_of_the_encode(self):
        for crop, height, top in (([0, 0, 276, 276], 804, 0), ([0, 0, 278, 278], 802, 0), ([0, 0, 0, 0], 1080, 138), ([0, 0, 138, 138], 942, 69)):
            with self.subTest(crop):
                got = hdr.fitted_area(picture(crop, 1920, height), self.L5)
                self.assertEqual(got, {"left": 0, "right": 0, "top": top, "bottom": top})

    def test_a_summary_with_changing_offsets_gives_no_crop(self):
        said = "Profile: 8\nL5 offsets: top=0..276, bottom=0..276, left=0, right=0"
        with mock.patch.object(probe, "run", return_value=types.SimpleNamespace(stdout=said, stderr="")):
            found = probe.parse_dv_info(Path("x.rpu"))
        self.assertNotIn("l5", found)
        self.assertTrue(found["l5_varies"])
        self.assertEqual(create.dv_line(found), "P8, L1 0/0 nits, L5 changes between scenes")
        self.assertEqual(create.dv_line({"profile": 7, "el": "FEL", "l5": self.L5}), "P7 FEL, L1 0/0 nits, L5 top 276 bottom 276 left 0 right 0")

    @unittest.skipUnless(paths.DOVI.is_file(), "needs dovi_tool")
    def test_with_the_real_tool(self):
        with tempfile.TemporaryDirectory() as tmp:
            t = Path(tmp)
            (t / "gen.json").write_text(json.dumps({"cm_version": "V29", "length": 100, "level6": {
                "max_display_mastering_luminance": 1000, "min_display_mastering_luminance": 1, "max_content_light_level": 500,
                "max_frame_average_light_level": 60}}))
            bars = [dict(self.L5, id=0), {"id": 1, "left": 0, "right": 0, "top": 0, "bottom": 0}]
            (t / "var.json").write_text(json.dumps({"active_area": {"presets": bars, "edits": {"0-39": 0, "40-59": 1, "60-99": 0}}}))
            for args in (["generate", "-j", t / "gen.json", "-o", t / "a.rpu"], ["editor", "-i", t / "a.rpu", "-j", t / "var.json", "-o", t / "b.rpu"]):
                subprocess.run([str(paths.DOVI), *map(str, args)], check=True, capture_output=True)
            for crop, height, want in (([0, 0, 0, 0], 1080, [138, 0]), ([0, 0, 276, 276], 804, [0, 0])):
                rpu = t / "p81.rpu"
                shutil.copyfile(t / "b.rpu", rpu)
                hdr.fit_active_area(picture(crop, 1920, height), rpu)
                subprocess.run([str(paths.DOVI), "export", "-i", str(rpu), "-d", "level5=%s" % (t / "l5.json")], check=True, capture_output=True)
                area = json.loads((t / "l5.json").read_text())["active_area"]
                by_id = {p["id"]: p["top"] for p in area["presets"]}
                at = {int(k.split("-")[0]): by_id[v] for k, v in area["edits"].items()}
                self.assertEqual([at[0], at.get(40, at[0])], want)
                self.assertEqual(sorted(p.name for p in t.glob("p81*")), ["p81.rpu"])

    def test_the_rpu_is_made_again_for_another_crop(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "src.mkv").write_bytes(b"s")
            cfg, made = dict(picture([0, 0, 0, 0], 1920, 1080), source=str(d / "src.mkv")), []

            def pipe(src, args, outs, *a, **k):
                made.append(args)
                outs[0].write_bytes(b"r" * 5000)
            with mock.patch.object(hdr, "pipe_source", pipe), mock.patch.object(hdr, "fit_active_area", return_value=[]), \
                    contextlib.redirect_stdout(io.StringIO()):
                (d / "p81.rpu").write_bytes(b"old" * 5000)       # an older version: the active area is unknown
                hdr.ensure_rpu_p81(cfg, d)
                hdr.ensure_rpu_p81(cfg, d)
                self.assertEqual(len(made), 1)
                cfg["video"].update(crop=[0, 0, 276, 276], height=804)
                hdr.ensure_rpu_p81(cfg, d)
            self.assertEqual(len(made), 2)
            self.assertNotIn("-c", made[0])


class Sources(unittest.TestCase):
    def test_names_and_codec_follow_the_picture_not_only_its_height(self):
        for size, lines in (((1920, 800), 1080), ((1440, 1080), 1080), ((3840, 1600), 2160), ((1280, 536), 720), ((960, 720), 720), ((720, 576), 576),
                            ((720, 480), 480)):
            self.assertEqual(probe.picture_class(*size), lines, size)
        self.assertEqual(create.default_codec({"height": 2160, "hdr10": False, "dv_profile": None}), "x264")
        self.assertEqual(create.default_codec({"height": 1080, "hdr10": True}), "x265")

    def test_odd_pixels(self):
        self.assertEqual([probe.odd_pixels(x) for x in ("4:3", "64:45", "1:1", "0:1", "", None, "1:1.0", "480:479")],
                         [True, True, False, False, False, False, False, False])

    def test_a_varying_frame_rate_shows_in_the_length(self):
        cfg = {"video": {}, "info": {"fps": "24000/1001", "video_seconds": 7200.0}}
        self.assertIsNone(workflow.length_problem(cfg, round(7200 * 24000 / 1001) + 20))
        self.assertIn("drift", workflow.length_problem(cfg, round(7200 * 24000 / 1001) + 400))
        self.assertIsNone(workflow.length_problem({"video": {}, "info": {"fps": "24/1"}}, 100))
        # a clip cut out of a film can carry the frame count of the whole film: that says nothing about its rate
        self.assertIsNone(workflow.length_problem({"video": {}, "info": {"fps": "24000/1001", "video_seconds": 75.8}}, 144198))


class StoppedEncoder(unittest.TestCase):
    def test_an_error_of_the_engine_stops_the_encoder(self):
        real, started = subprocess.Popen, []

        def popen(*a, **k):
            started.append(real(*a, **k))
            return started[-1]

        def broken(*a):
            raise OSError(28, "No space left on device")
        code = "import time\nwhile True:\n    print('10/100 Frames @ 5.00 FPS | 100.00 kb/s | 1.0 MB', flush=True)\n    time.sleep(0.05)"
        with tempfile.TemporaryDirectory() as tmp:
            script = Path(tmp) / "encoder.py"
            script.write_text(code)
            with mock.patch.object(paths, "VSS", script), mock.patch.object(encoder.subprocess, "Popen", popen), \
                    contextlib.redirect_stdout(io.StringIO()), self.assertRaises(OSError):
                encoder.pipe_encode(sys.executable, "x.vpy", [str(script)], Path(tmp) / "o.hevc", Path(tmp) / "x265.log", total=100,
                                    on_progress=broken)
            self.assertIsNotNone(started[0].poll())
            started[0].stdout.close()


class FilmState(unittest.TestCase):
    def ready(self, **encode):
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            cfg = {"name": "Film.2020.1080p.BluRay.FLAC2.0.x265-Clear", "codec": "x265", "tier": "transparent", "source": "gone.mkv",
                   "video": {"crop": [0, 0, 0, 0], "width": 1920, "height": 1080, "rc": "crf", "crf": 18.0, "preset": "veryslow"},
                   "info": {"width": 1920, "height": 1080, "fps": "24/1", "frames": 100}, "audio": [], "subs": []}
            config.save_film(cfg, d)
            (d / "video.hevc").write_bytes(b"part of a film")
            (d / "encode.json").write_text(json.dumps(encode))
            with mock.patch.object(paths, "WORKROOT", d):
                st = state.build_film_state(cfg, d)
            return st["encode"]["video_ready"], st["checklist"]["encode"], st["encode"]["error"]

    def test_only_a_finished_stream_counts(self):
        self.assertEqual(self.ready(started="2026-12-31 10:00", finished=None), (False, False, None))
        self.assertEqual(self.ready(started="a", finished="b", error="wrote 90 of 100"), (False, False, "wrote 90 of 100"))
        self.assertEqual(self.ready(started="a", finished="b"), (True, True, None))
        self.assertEqual(self.ready(), (True, True, None))      # films from before encode.json


if __name__ == "__main__":
    unittest.main()
