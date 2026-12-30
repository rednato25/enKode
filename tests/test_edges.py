"""Dirty edge lines: found in the part of the film that has them, repaired only there. And the bitrate chart."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import charts, edges, edgescan, settings, vpy  # noqa: E402

HAS_NUMPY = importlib.util.find_spec("numpy") is not None
HAS_VS = importlib.util.find_spec("vapoursynth") is not None
HAS_PIL = importlib.util.find_spec("PIL") is not None
RANGE = {"from": 1000, "to": 2500, "lines": ["clip = fix(clip)"]}


class Script(unittest.TestCase):
    def test_a_short_part_without_a_measured_frame_is_not_repaired(self) -> None:
        # South of the Border at crop 0,4,0,0: an edge part shorter than the sampling step had no bright frame.
        self.assertEqual(edges._repair(None, None, None, None, None, [], {"top": {0: 50.0}}), [])

    def test_a_bright_outer_line_is_left_to_bbmod_not_a_fixed_subtraction(self) -> None:
        # Its brightness follows the picture, so rektlvls would over-darken the weaker scenes.
        self.assertEqual(
            edges._repair(None, None, None, None, None, [1], {"right": {0: 110.0}}),
            ["clip = awf.bbmod(clip, top=0, bottom=0, left=0, right=3, thresh=100, blur=200)"],
        )

    def test_a_wide_band_asks_bbmod_to_even_all_of_its_lines(self) -> None:
        self.assertEqual(
            edges._repair(None, None, None, None, None, [1], {"left": {0: 96.0, 1: 103.0, 4: 104.0, 5: 97.0}}),
            ["clip = awf.bbmod(clip, top=0, bottom=0, left=6, right=0, thresh=100, blur=200)"],
        )

    def test_a_range_replaces_the_repair_of_the_whole_film(self) -> None:
        text = "\n".join(vpy.edge_script({"edges": ["clip = all(clip)"], "edge_ranges": [RANGE]}))
        self.assertLess(text.index("_dirty = clip"), text.index("clip = all(clip)"))
        self.assertIn("clip = _on_frames(clip, _edges_1(_dirty), 1000, 2500)", text)
        self.assertEqual(vpy.edge_script({"edges": ["clip = all(clip)"]}), ["clip = all(clip)"])

    def test_the_frames_are_moved_to_their_place_in_a_sample(self) -> None:
        def calls(*starts):
            return [x for x in vpy.edge_script({"edge_ranges": [RANGE]}, (starts, 250)) if x.startswith("clip = _on")]
        self.assertEqual(calls(0, 900, 2000, 9000), [
            "clip = _on_frames(clip, _edges_1(_dirty), 350, 499)", "clip = _on_frames(clip, _edges_1(_dirty), 500, 749)"])
        self.assertEqual(calls(0, 9000), [])


class Saved(unittest.TestCase):
    def test_ranges_are_checked(self) -> None:
        good = settings.edge_ranges_from(json.dumps([dict(RANGE, auto=True), {"from": 0, "to": 9, "lines": ["a", " "]}]), 3000)
        self.assertEqual([(r["from"], r["lines"], r.get("auto")) for r in good],
                         [(0, ["a"], None), (1000, ["clip = fix(clip)"], True)])
        self.assertEqual(settings.edge_ranges_from("none"), [])
        for bad in ("x", "[1]", json.dumps([dict(RANGE, to=5)]), json.dumps([dict(RANGE, to=3000)]),
                    json.dumps([RANGE, dict(RANGE, **{"from": 2500, "to": 2600})])):
            with self.subTest(bad), self.assertRaises(SystemExit), contextlib.redirect_stdout(io.StringIO()):
                settings.edge_ranges_from(bad, 3000)


@unittest.skipUnless(HAS_NUMPY, "needs numpy")
class Finding(unittest.TestCase):
    def setUp(self) -> None:
        import numpy
        self.np = numpy
        self.random = numpy.random.default_rng(4)

    def levels(self, count, *parts):
        """Measured frames with some noise; parts = (from, to, side, levels of the lines, share along the line)."""
        out = self.np.full((count, 4, edgescan.ROW_WIDTH), 100.0)
        out[:, :, edgescan.SHARE:] = 0
        out[:, :, :edgescan.SHARE] += self.random.normal(0, 1.5, (count, 4, edgescan.SHARE))
        for a, b, side, lines, share in parts:
            out[a:b, side, :len(lines)] += self.np.array(lines) - 100
            out[a:b, side, edgescan.SHARE:] = share
        return out

    def found(self, levels):
        frames = self.np.arange(len(levels)) * 144
        return [[(a // 144, b // 144, sorted(bad)) for a, b, bad, _ in side if bad]
                for side in edgescan.side_parts(self.np, frames, levels)]

    def test_a_few_minutes_in_a_clean_film(self) -> None:
        got = self.found(self.levels(1300, (5, 84, 2, [30, 72], 1.0), (450, 456, 1, [48], 1.0)))
        self.assertEqual(got, [[], [(450, 455, [0])], [(5, 83, [0, 1])], []])

    def test_a_dark_corner_of_the_picture_is_no_dirt(self) -> None:
        self.assertEqual(self.found(self.levels(600, (100, 130, 3, [80, 86, 93], 0.2))), [[], [], [], []])
        self.assertEqual(self.found(self.levels(600, (100, 106, 3, [92, 95], 0.9))), [[], [], [], []])     # weak and short
        self.assertEqual(self.found(self.levels(600)), [[], [], [], []])

    def test_a_persistent_bright_outer_line_with_varying_strength_is_dirt(self) -> None:
        # The Brute: the rightmost column is brighter in most scenes, but by different amounts
        # and in different parts of the line, so neither its spread nor its share along one frame is stable.
        levels = self.levels(120)
        levels[:, 3, 0] = 100 + self.np.tile([1, 4, 8, 12, 16, 18], 20)
        levels[:, 3, edgescan.DEPTH] = self.np.tile([0.25, 0.42, 0.58, 0.33], 30)
        self.assertEqual(self.found(levels)[3], [(0, 119, [0])])

    def test_a_brief_bright_glow_is_not_enough_for_that_case(self) -> None:
        levels = self.levels(7)
        levels[:, 3, 0] = 100 + self.np.array([4, 8, 12, 16, 18, 2, 10])
        self.assertEqual(self.found(levels)[3], [])

    def test_a_wide_ringing_band_is_not_cut_at_three_pixels(self) -> None:
        levels = self.levels(120, (0, 120, 2, [83, 112, 96], 1.0))
        levels[:, 2, edgescan.DEEP:edgescan.DEEP + edgescan.MAX_LINES] = [
            83.4, 112.5, 95.7, 98.8, 104.1, 97.5, 100.9, 100.4,
            99.9, 100.2, 100.1, 100.1, 100.2, 100.1, 99.9, 99.9]
        self.assertEqual(self.found(levels)[2], [(0, 119, [0, 1, 2, 4, 5])])

    def test_a_changing_brightness_of_the_picture_near_the_edge_is_not_a_wide_band(self) -> None:
        # The Brute: once the bright outer line is repaired, the deeper lines vary with the scene.
        levels = self.levels(120, (0, 120, 2, [83, 112, 96], 1.0))
        levels[:, 2, edgescan.DEEP + 4] = 100 + self.np.tile([-12, -10, -8, 14, 18], 24)
        self.assertEqual(self.found(levels)[2], [(0, 119, [0, 1, 2])])

    def test_a_black_bar_for_a_few_scenes_is_reported_and_not_repaired(self) -> None:
        got = self.found(self.levels(600, (100, 130, 3, [0, 0, 0, 20, 90], 1.0)))
        self.assertEqual(got[3], [(100, 129, [-1])])

    def test_the_level_of_a_line_is_that_of_most_of_it(self) -> None:
        plane = self.np.full((200, 300), 100, self.np.uint8)
        plane[:, 0] = 16 + (100 - 16) // 2
        plane[40:50, 0] = 230           # a lamp at the edge
        got = edgescan.line_levels(self.np, plane, 16)
        self.assertEqual([round(float(x)) for x in got[2][:3]], [50, 100, 100])
        self.assertGreater(got[2][edgescan.SHARE], 0.8)
        self.assertEqual(round(float(got[3][0])), 100)
        self.assertTrue(self.np.isnan(edgescan.line_levels(self.np, self.np.full((200, 300), 18, self.np.uint8), 16)).all())

    @unittest.skipUnless(HAS_VS, "needs VapourSynth")
    def test_the_exact_frame_is_found_and_only_the_dirty_part_changes(self) -> None:
        import vapoursynth as vs
        core, np = vs.core, self.np
        clean = core.std.BlankClip(width=320, height=180, format=vs.YUV420P8, length=6000, fpsnum=24, fpsden=1, color=[110, 128, 128])
        column = core.std.BlankClip(clean, width=2, color=[40, 128, 128])
        dirty = core.std.StackHorizontal([column, core.std.Crop(clean, left=2)])
        film = clean[:1003] + dirty[1003:2750] + clean[2750:]
        frames, levels = edgescan.scan(np, film)
        parts = edgescan.film_parts(np, film, frames, levels)
        self.assertEqual([(a, b, sorted(x)) for a, b, x in parts], [(0, 1002, []), (1003, 2749, ["left"]), (2750, 5999, [])])
        names = {"clip": film, "vs": vs, "core": core}
        exec("\n".join(vpy.edge_script({"edge_ranges": [
            {"from": 1003, "to": 2749, "lines": ["clip = copy_edges(clip, left=2)"]}]})), names)
        fixed = names["clip"]
        self.assertEqual((fixed.num_frames, fixed.width, fixed.height), (6000, 320, 180))
        self.assertEqual([int(np.asarray(fixed.get_frame(n)[0])[90, 0]) for n in (1002, 1003, 2749, 2750)], [110] * 4)


class Bitrate(unittest.TestCase):
    def test_the_scale_is_round(self) -> None:
        self.assertEqual([charts.scale_step(x) for x in (7, 900, 28000, 42000, 150000)], [1, 200, 5000, 10000, 20000])

    @unittest.skipUnless(HAS_PIL, "needs Pillow")
    def test_the_picture(self) -> None:
        from PIL import Image
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "a.png"
            mean, peak = charts.draw_bitrate([1000.0] * 50 + [9000.0] + [0.0] * 49, "Film", out)
            self.assertEqual((round(mean), peak), (590, 9000.0))
            with Image.open(out) as image:
                self.assertEqual(image.size, (charts.WIDTH, charts.HEIGHT))

    def test_a_chart_is_kept_until_its_film_is_newer(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "F.mkv").write_bytes(b"x")
            cfg = {"name": "F", "info": {"frames": 240, "fps": "24/1"}}
            runs = []

            def draw(_values, _title, out):
                runs.append(out.name)
                out.write_bytes(b"png")
                return 1.0, 2.0

            with mock.patch.object(charts, "bitrate_series", return_value=[1.0]), \
                    mock.patch.object(charts, "draw_bitrate", side_effect=draw), contextlib.redirect_stdout(io.StringIO()):
                first = charts.bitrate_plots(cfg, d)
                import os
                os.utime(d / "plot_bitrate.png", (2e9, 2e9))
                self.assertEqual(charts.bitrate_plots(cfg, d), first)
            self.assertEqual(runs, ["plot_bitrate.png"])

    def test_the_source_is_read_once_for_its_chart_and_its_bitrate(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            source = d / "source.mkv"
            source.write_bytes(b"source")
            cfg = {"name": "F", "source": str(source), "info": {"frames": 240, "fps": "24/1"}}
            read = []

            def series(path, _seconds, _report=None):
                read.append(path.name)
                return [20000.0, 30000.0]

            def draw(_values, _title, out):
                out.write_bytes(b"png %d" % len(read))
                os.utime(out, (2e9, 2e9))
                return 1.0, 2.0

            with mock.patch.object(charts, "bitrate_series", side_effect=series), \
                    mock.patch.object(charts, "source_video_kbps", return_value=None) as tag, \
                    mock.patch.object(charts, "draw_bitrate", side_effect=draw), contextlib.redirect_stdout(io.StringIO()):
                self.assertIsNone(charts.source_packet_kbps(cfg, d))
                charts.bitrate_plots(cfg, d)
                charts.bitrate_plots(cfg, d)
                self.assertEqual(charts.source_packet_kbps(cfg, d), 25000.0)
                self.assertEqual(read, ["source.mkv"])
                # a chart from before the number was kept: measured once more, the chart stays as it was uploaded
                (d / charts.SOURCE_BITRATE).unlink()
                charts.bitrate_plots(cfg, d)
                self.assertEqual(charts.source_packet_kbps(cfg, d), 25000.0)
                self.assertEqual((read, (d / "plot_bitrate_source.png").read_bytes()), (["source.mkv"] * 2, b"png 1"))
                # not needed when the track says its bitrate
                (d / charts.SOURCE_BITRATE).unlink()
                tag.return_value = 25000.0
                charts.bitrate_plots(cfg, d)
                self.assertEqual(len(read), 2)
                # another source: a new chart, although the old one is younger than the file
                tag.return_value = None
                charts.bitrate_plots(cfg, d)
                source.write_bytes(b"another cut")
                charts.bitrate_plots(cfg, d)
                self.assertEqual((len(read), (d / "plot_bitrate_source.png").read_bytes()), (4, b"png 4"))


if __name__ == "__main__":
    unittest.main()
