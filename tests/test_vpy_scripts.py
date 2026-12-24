"""Generated VapourSynth scripts: target size, freshness against film.json, bake filters, frame server."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import paths, vpy  # noqa: E402

HAS_VS = importlib.util.find_spec("vapoursynth") is not None


def film(codec="x265", width=3840, height=2160, crop=(0, 0, 42, 42), out=(1920, 1038), **video):
    v = {"crop": list(crop), "width": out[0], "height": out[1], "resize": "Spline36", "crf": 19.0,
         "hdr": True, "dv": False, "bake": False, "filters": {}}
    v.update(video)
    return {"name": "Film.2020.1080p.UHD.BluRay.HDR10.FLAC1.0.x265-Clear", "codec": codec, "source": "S:/src.mkv",
            "video": v, "info": {"width": width, "height": height, "fps": "24000/1001", "frames": 100}}


def quiet(fn, *args, **kw):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        value = fn(*args, **kw)
    return value, out.getvalue()


class TargetSize(unittest.TestCase):
    def test_only_uhd_sources_are_halved(self):
        cases = [
            ("x265", (3840, 2160), (0, 0, 42, 42), (1920, 1038)),
            ("x265", (1920, 1080), (0, 0, 0, 0), (1920, 1080)),     # was 960x540 under a 1080p name
            ("x265", (1920, 1080), (0, 0, 132, 132), (1920, 816)),
            ("x265", (1280, 720), (0, 0, 0, 0), (1280, 720)),
            ("x264", (1920, 1080), (2, 2, 0, 0), (1916, 1080)),
            ("x264", (3840, 2160), (0, 0, 0, 0), (1920, 1080)),     # level 4.1 cannot carry 2160p
            ("x265", (1440, 1920), (0, 0, 0, 0), (720, 960)),
        ]
        for codec, (w, h), crop, want in cases:
            with self.subTest(codec=codec, source=(w, h), crop=crop):
                self.assertEqual(vpy.target_size(codec, {"width": w, "height": h}, list(crop)), want)

    def test_an_explicit_width_wins(self):
        self.assertEqual(vpy.target_size("x265", {"width": 3840, "height": 2160}, [0, 0, 0, 0], 3840), (3840, 2160))


class ScriptFreshness(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        self.cfg = film()

    def text(self):
        return (self.d / "video.vpy").read_text(encoding="utf-8")

    def test_a_script_generated_before_a_film_json_edit_is_regenerated(self):
        vpy.write_vpy(self.cfg, self.d)
        self.cfg["video"]["crop"] = [0, 0, 280, 280]
        self.cfg["video"]["height"] = 800
        _, out = quiet(vpy.ensure_vpy, self.cfg, self.d)
        self.assertIn("280, 280)", self.text())
        self.assertIn("video.vpy", out)

    def test_an_up_to_date_script_is_left_alone(self):
        vpy.write_vpy(self.cfg, self.d)
        before = (self.d / "video.vpy").stat().st_mtime_ns
        _, out = quiet(vpy.ensure_vpy, self.cfg, self.d)
        self.assertEqual((self.d / "video.vpy").stat().st_mtime_ns, before)
        self.assertEqual(out, "")

    def test_a_script_edited_by_hand_is_kept_with_a_warning(self):
        vpy.write_vpy(self.cfg, self.d)
        edited = self.text().replace("clip.set_output()", "clip = clip.std.Median()\nclip.set_output()")
        (self.d / "video.vpy").write_text(edited, encoding="utf-8")
        self.cfg["video"]["crop"] = [0, 0, 280, 280]
        _, out = quiet(vpy.ensure_vpy, self.cfg, self.d)
        self.assertEqual(self.text(), edited)
        self.assertRegex(out, r"(?i)warning.*video\.vpy.*edited")
        self.assertIn("film vpy", out)

    def test_a_script_from_an_older_engine_is_kept_with_a_warning_when_it_differs(self):
        (self.d / "video.vpy").write_text("old script\nclip.set_output()\n", encoding="utf-8")
        _, out = quiet(vpy.ensure_vpy, self.cfg, self.d)
        self.assertEqual(self.text(), "old script\nclip.set_output()\n")
        self.assertRegex(out, "(?i)warning")

    def test_an_older_script_with_the_same_content_is_silent(self):
        (self.d / "video.vpy").write_text(vpy.build_vpy(self.cfg), encoding="utf-8")
        _, out = quiet(vpy.ensure_vpy, self.cfg, self.d)
        self.assertEqual(out, "")

    def test_scripts_from_before_the_linux_port_are_not_reported(self):
        # they write paths as r"C:\x" where the generator now writes "C:\\x"; true for all 19 films in the work folder
        import re
        old = re.sub(r'"(\w:[^"\n]*)"', lambda m: 'r"%s"' % json.loads('"%s"' % m.group(1)), vpy.build_vpy(self.cfg))
        self.assertIn('r"', old)
        (self.d / "video.vpy").write_text(old, encoding="utf-8")
        _, out = quiet(vpy.ensure_vpy, self.cfg, self.d)
        self.assertEqual(out, "")
        self.assertEqual(self.text(), old)

    def test_missing_scripts_are_written(self):
        self.cfg["video"]["bake"] = True
        quiet(vpy.ensure_vpy, self.cfg, self.d)
        self.assertTrue((self.d / "video.vpy").is_file())
        self.assertTrue((self.d / "bake.vpy").is_file())

    def test_the_key_line_does_not_change_the_image_hash(self):
        plain = vpy.build_vpy(self.cfg)
        self.assertNotEqual(vpy.stamp_script(plain), plain)
        self.assertEqual(vpy.unstamp_script(vpy.stamp_script(plain)), plain)


class ScriptContent(unittest.TestCase):
    def test_x265_without_resize_still_gets_ten_bits(self):
        text = vpy.build_vpy(film(width=1920, height=1080, crop=(0, 0, 0, 0), out=(1920, 1080), hdr=False))
        self.assertIn("clip.format.id != vs.YUV420P10", text)

    def test_x264_script_without_resize_is_unchanged(self):
        text = vpy.build_vpy(film("x264", 1920, 1080, (0, 0, 0, 0), (1920, 1080), hdr=False))
        self.assertNotIn("format.id", text)
        self.assertNotIn("core.resize", text)

    def test_bake_script_applies_the_same_filters_as_video_vpy(self):
        edge = "clip = awf.bbmod(clip, top=0, bottom=0, left=0, right=2, thresh=100, blur=200)"
        cfg = film(bake=True, filters={"edges": [edge], "pre": ["clip = pre(clip)"], "post": ["clip = post(clip)"],
                                       "imports": ["import mything"]})
        text = vpy.build_bake_vpy(cfg, Path("X:/f"))
        order = [text.index(x) for x in ("MapDolbyVision(" if "MapDolbyVision(" in text else "fel.Bake(", "import mything",
                                         "clip = pre(clip)", "std.Crop(", edge, ".Spline36(", "clip = post(clip)",
                                         "c.set_output()")]
        self.assertEqual(order, sorted(order))
        self.assertIn("from rekt import rektlvls", text)

    def test_bake_script_without_filters_keeps_its_text(self):
        # the CLL measurement of finished films is keyed by this text
        text = vpy.build_bake_vpy(film(bake=True), Path("X:/f"))
        self.assertIn("c = core.std.Crop(c, 0, 0, 42, 42)\n"
                      "c = core.resize.Spline36(c, 1920, 1038, format=vs.YUV420P10, dither_type=\"error_diffusion\")\n"
                      "c = core.std.SetFrameProp(c, prop=\"_Range\", intval=0)\nc.set_output()\n", text)
        self.assertNotIn("clip", text)

    def test_map_bake_reads_the_base_layer_from_the_source(self):
        with tempfile.TemporaryDirectory() as td:
            (Path(td) / "full.hevc").write_bytes(b"x")
            with contextlib.ExitStack() as st:
                from unittest import mock
                st.enter_context(mock.patch.object(vpy, "bake_method", return_value="map"))
                text = vpy.build_bake_vpy(film(bake=True), Path(td))
        self.assertIn("src.mkv", text)
        self.assertNotIn("full.hevc", text)


@unittest.skipUnless(HAS_VS, "needs VapourSynth")
class FrameServer(unittest.TestCase):
    SCRIPT = ("import vapoursynth as vs\ncore = vs.core\n"
              "clip = core.std.BlankClip(width=34, height=18, format=vs.%s, length=%d, fpsnum=24000, fpsden=1001)\n"
              "clip = core.std.FrameEval(clip, lambda n: core.std.BlankClip(clip, color=[n * %d, 90, 160]))\n"
              "clip.set_output()\n")

    def dump(self, script, *args):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "a.vpy"
            p.write_text(script, encoding="utf-8")
            return subprocess.run([sys.executable, "-B", str(paths.ENTRY), "_vdump", str(p), *args], capture_output=True)

    def test_y4m_has_every_frame_in_order(self):
        for fmt, bytes_, tag, scale in (("YUV420P8", 1, b"C420 ", 3), ("YUV420P10", 2, b"C420p10 ", 5)):
            with self.subTest(fmt=fmt):
                r = self.dump(self.SCRIPT % (fmt, 40, scale))
                self.assertEqual(r.returncode, 0, r.stderr)
                head, _, body = r.stdout.partition(b"\n")
                self.assertTrue(head.startswith(b"YUV4MPEG2 " + tag + b"W34 H18 F24000:1001"), head)
                size = 6 + (34 * 18 + 2 * 17 * 9) * bytes_
                self.assertEqual(len(body), 40 * size)
                for n in (0, 1, 17, 39):
                    frame = body[n * size:(n + 1) * size]
                    self.assertEqual(frame[:6], b"FRAME\n")
                    self.assertEqual(int.from_bytes(frame[6:6 + bytes_], "little"), n * scale)

    def test_frame_limit(self):
        r = self.dump(self.SCRIPT % ("YUV420P8", 40, 3), "--frames", "7")
        self.assertEqual(r.stdout.count(b"FRAME\n"), 7)

    def test_info_reports_the_measured_clip(self):
        r = self.dump(self.SCRIPT % ("YUV420P10", 40, 3), "--info")
        info = json.loads(r.stdout.decode().strip().splitlines()[-1])
        self.assertEqual((info["frames"], info["width"], info["height"], info["format"]), (40, 34, 18, "YUV420P10"))

    def test_a_broken_script_exits_with_an_error(self):
        self.assertNotEqual(self.dump("raise RuntimeError('boom')\n").returncode, 0)


if __name__ == "__main__":
    unittest.main()
