"""compare_tool.py --align: the frame and the position of another release, from the pictures alone."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import compare_tool as ct  # noqa: E402
from engine import compare  # noqa: E402

HAS_VS = all(importlib.util.find_spec(name) for name in ("vapoursynth", "numpy"))

# A film of scenes with their own pattern that slowly moves: enough to tell every frame and every pixel.
FILM = '''
import numpy as np
import vapoursynth as vs
core = vs.core

def film(frames=2400, width=960, height=540):
    kept = {}
    def scene(n):
        if n not in kept:
            kept.clear()
            rng = np.random.default_rng(n + 1)
            big = sum(np.kron(rng.random((-(-(height + 64) // s), -(-(width + 64) // s))), np.ones((s, s)))[:height + 64, :width + 64] * s ** 0.5
                      for s in (3, 7, 16, 48))
            kept[n] = 30 + 190 * (big - big.min()) / np.ptp(big)
        return kept[n]
    def draw(n, f):
        out = f.copy()
        at = n % 90 // 2
        np.asarray(out[0])[:] = scene(n // 90)[at:at + height, at:at + width].astype(np.uint8)
        return out
    blank = core.std.BlankClip(format=vs.YUV420P8, width=width, height=height, length=frames, color=[16, 128, 128])
    return core.std.SetFrameProps(core.std.ModifyFrame(blank, blank, draw), _Matrix=1, _Transfer=1, _Primaries=1)

'''


class Lines(unittest.TestCase):
    def test_a_place_is_read_and_written(self) -> None:
        for text, place, label in (("a.mkv|GRP ^2,-1", (2, -1, 0, 0), "GRP"), ("a.mkv|GRP @100=120 ^0.5,0,4,-2|+3", (0.5, 0, 4, -2), "GRP"),
                                   ("a.mkv|^3,0", (3, 0, 0, 0), ""), ("a.mkv|GRP @100==120|+3", (0, 0, 0, 0), "GRP"), ("a.mkv|C^2", (0, 0, 0, 0), "C^2"), ("a.mkv|1080|+0", (0, 0, 0, 0), "1080")):
            with self.subTest(text):
                spec = ct.parse_input_arg(text)
                self.assertEqual((spec.place, spec.label), (place, label))
                self.assertEqual(ct.input_line(spec), text)
        self.assertEqual(compare.compare_items({"extra": [r"F:\\a.mkv|GRP @1=2 @3==4 ^2,-1|+3"]})[0]["label"], "GRP")

    def test_a_moved_file_is_cut_and_the_others_with_it(self) -> None:
        def info(size, **more):
            return ct.MediaInfo(Path("x"), "", 0, *size, "24/1", 100.0, False, **more)
        files = [info((1920, 1080)), info((1920, 800)), info((1920, 800), place=(2.0, -1.0, 0.0, 0.0))]
        plan = ct.plan_geometry(files, ct.Crop(top=140, bottom=140), crop_first=True)
        self.assertEqual((plan.target_w, plan.target_h), (1918, 798))
        self.assertEqual({item.kind for item in plan.files}, {"crop"})          # still pixel for pixel
        self.assertEqual(plan.files[2].cuts, (0, 2, 1, 1))
        self.assertEqual(plan.files[1].cuts, (2, 0, 0, 2))


@unittest.skipUnless(HAS_VS, "needs VapourSynth")
class Measured(unittest.TestCase):
    def align(self, other: str, given: str = "", film: str = "film()") -> dict:
        with tempfile.TemporaryDirectory(prefix="enkode-align-") as tmp:
            folder = Path(tmp)
            for name, text in (("a", film), ("b", film), ("c", other)):
                (folder / (name + ".vpy")).write_text(FILM + "c = " + text + "\nc.set_output()\n", encoding="utf-8")
            said = io.StringIO()
            with contextlib.redirect_stdout(said), contextlib.redirect_stderr(said):
                code = ct.main(["--out-dir", tmp, "--crop", "0", "--crop-first", "--no-open", "--align", "--vspy", sys.executable,
                                "--input", str(folder / "a.vpy"), "--input", str(folder / "b.vpy"), "--input", str(folder / "c.vpy") + "|GRP" + given])
            self.assertEqual(code, 0, said.getvalue())
            self.assertFalse((folder / ".compare_align.vpy").exists())
            item = next(json.loads(x[8:]) for x in said.getvalue().splitlines() if x.startswith("ALIGNED "))
            self.assertEqual(item["problem"], "", said.getvalue())
            return {**vars(ct.parse_input_arg(item["line"])), "remark": item["remark"]}

    def test_the_same_film_needs_nothing(self) -> None:
        got = self.align("film()")
        self.assertEqual((got["offset"], got["moves"], got["place"]), (0, (), (0, 0, 0, 0)))

    def test_a_logo_and_a_crop_that_is_not_in_the_middle(self) -> None:
        # 10 columns gone on the left and 2 on the right: in the middle it would lie 4 pixels too far left
        got = self.align("core.std.BlankClip(film(), length=37) + film().std.Crop(left=10, right=2, top=2, bottom=6)".replace(
            "core.std.BlankClip(film(), length=37)", "core.std.BlankClip(film(), length=37).std.Crop(left=10, right=2, top=2, bottom=6)"))
        self.assertEqual((got["offset"], got["place"]), (37, (4, -2, 0, 0)))

    def test_a_picture_that_was_stretched(self) -> None:
        # 948 of the 960 columns, blown up to the whole width
        got = self.align("core.resize.Spline36(film(), 960, 540, src_left=6, src_width=948)")
        self.assertAlmostEqual(got["place"][2], -12, delta=0.75)
        self.assertAlmostEqual(got["place"][0], 0, delta=0.3)
        self.assertEqual(got["place"][3], 0)

    def test_a_cut_later_in_the_film_becomes_a_sync_point(self) -> None:
        got = self.align("film()[:1000] + film()[1024:]")
        self.assertEqual((got["offset"], len(got["moves"])), (0, 1))
        frame, seen, exact = got["moves"][0]
        self.assertTrue(exact)
        self.assertEqual(seen - frame, -24)
        self.assertAlmostEqual(frame, 1024, delta=2)       # the 24 frames before it are not in the other file

    def test_two_cuts_between_two_places_are_two_sync_points(self) -> None:
        got = self.align("film()[:1000] + film()[1010:1300] + film()[1330:]")
        self.assertEqual([seen - frame for frame, seen, _exact in got["moves"]], [-10, -40])
        for (frame, _seen, _exact), cut in zip(got["moves"], (1000, 1300)):
            self.assertTrue(cut - 2 <= frame <= cut + 34, frame)

    def test_another_scan_is_said_and_not_moved(self) -> None:
        # every scene lies somewhere else
        got = self.align("core.std.Splice([core.resize.Point(film()[i * 90:(i + 1) * 90], src_left=(i * 37) % 44 - 22, src_top=22 - (i * 37) % 44) for i in range(26)])")
        self.assertEqual((got["offset"], got["place"]), (0, (0, 0, 0, 0)))
        self.assertIn("another scan", got["remark"])

    def test_a_scan_that_moves_a_little_is_not_resampled(self) -> None:
        got = self.align("core.std.Splice([core.resize.Spline36(film()[i * 90:(i + 1) * 90], src_left=2 + (i * 7) % 20 - 10, src_width=956) for i in range(26)])")
        self.assertIn("another scan", got["remark"])
        self.assertEqual(got["place"][2:], (0, 0))
        self.assertEqual([x % 1 for x in got["place"][:2]], [0, 0])

    def test_slow_shots_and_the_end_make_no_false_sync_points(self) -> None:
        # one picture in 4 frames, and the other file ends early
        slow = "core.std.Interleave([film()[:600]] * 4)"
        got = self.align("core.std.BlankClip(film(), length=33) + %s[:2380]" % slow, film=slow)
        self.assertEqual((got["offset"], got["moves"], got["place"]), (33, (), (0, 0, 0, 0)))

    def test_another_film_says_so(self) -> None:
        with self.assertRaisesRegex(AssertionError, "no matching pictures"):
            self.align("film()[::-1].std.FlipVertical().std.FlipHorizontal()")


if __name__ == "__main__":
    unittest.main()
