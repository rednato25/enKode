"""What the comparison scripts really show: small synthetic clips rendered with VapourSynth."""

from __future__ import annotations

import contextlib
import importlib
import importlib.util
import io
import os
import runpy
import shutil
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
for folder in (ROOT, ROOT / "vs"):
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))

import compare_tool as ct  # noqa: E402
import comparelib as cl  # noqa: E402

HAS_VS = all(importlib.util.find_spec(name) for name in ("vapoursynth", "numpy"))
# ENKODE_TEST_PLACEBO: the plugin, for a checkout that has no tools folder next to it.
PLACEBO = Path(os.environ.get("ENKODE_TEST_PLACEBO") or cl.PLACEBO)


def setUpModule() -> None:
    # mock.patch.dict(sys.modules) drops what is first imported inside it, and numpy cannot be loaded twice.
    for name in ("numpy", "PIL.ImageFont", "awsmfunc") if HAS_VS else ():
        with contextlib.suppress(ImportError):
            importlib.import_module(name)


def pq(nits: float) -> float:
    """SMPTE ST 2084, 0..1."""
    y = (nits / 10000) ** 0.1593017578125
    return ((0.8359375 + 18.8515625 * y) / (1 + 18.6875 * y)) ** 78.84375


def hdr_clip(boxes, *, transfer: int = 16, size=(320, 180), length: int = 3, **props):
    """A BT.2020 clip of grey boxes: (signal 0..1, left edge)."""
    import vapoursynth as vs

    core = vs.core
    width, height = size
    parts = []
    for (signal, left), (_next, right) in zip(boxes, [*boxes[1:], (0, width)]):
        parts.append(core.std.BlankClip(format=vs.YUV420P10, width=right - left, height=height, length=length,
                                        color=[round((16 + 219 * signal) * 4), 512, 512]))
    clip = core.std.StackHorizontal(parts) if len(parts) > 1 else parts[0]
    return core.std.SetFrameProps(clip, _Matrix=9, _Transfer=transfer, _Primaries=9, **props)


def rgb_at(clip, x: int, y: int = 90, n: int = 0) -> tuple[int, ...]:
    import numpy as np

    frame = clip.get_frame(n)
    return tuple(int(np.asarray(frame[plane])[y, x]) for plane in range(3))


@unittest.skipUnless(HAS_VS, "needs VapourSynth")
class ComparelibColours(unittest.TestCase):
    def setUp(self) -> None:
        patcher = mock.patch.object(cl, "PLACEBO", PLACEBO)
        patcher.start()
        self.addCleanup(patcher.stop)

    def show(self, *args, **kwargs):
        with contextlib.redirect_stderr(io.StringIO()):
            return cl.to_rgb(*args, **kwargs)

    def yuv(self, rgb, matrix, width, height, tag=True):
        """A flat RGB colour as an 8-bit YUV clip of that matrix."""
        import vapoursynth as vs

        core = vs.core
        clip = core.std.BlankClip(format=vs.RGB24, width=width, height=height, length=1, color=list(rgb))
        clip = core.resize.Bicubic(clip, format=vs.YUV420P8, matrix=matrix)
        if tag:
            return core.std.SetFrameProps(clip, _Matrix=matrix, _Transfer=matrix, _Primaries=matrix)
        return core.std.RemoveFrameProps(clip, ["_Matrix", "_Transfer", "_Primaries"])

    def test_bt601_is_converted_and_untagged_sd_counts_as_bt601(self) -> None:
        colour = (200, 60, 40)
        for matrix, size, tag in ((5, (720, 576), True), (6, (720, 480), True), (6, (720, 480), False),
                                  (5, (1024, 576), False), (6, (1920, 1080), True), (1, (1920, 1080), False),
                                  (1, (1280, 536), False), (1, (720, 480), True)):
            with self.subTest(matrix=matrix, size=size, tag=tag):
                shown = rgb_at(self.show(self.yuv(colour, matrix, *size, tag=tag)), 100)
                for got, want in zip(shown, colour):
                    self.assertAlmostEqual(got, want, delta=2)

    def test_ten_bits_are_dithered_to_eight(self) -> None:
        import numpy as np
        import vapoursynth as vs

        clip = vs.core.std.BlankClip(format=vs.YUV420P10, width=320, height=180, length=1, color=[501, 512, 512])
        clip = vs.core.std.SetFrameProps(clip, _Matrix=1, _Transfer=1, _Primaries=1)
        plane = np.asarray(self.show(clip).get_frame(0)[1])
        self.assertAlmostEqual(float(plane.mean()), (501 / 4 - 16) * 255 / 219, delta=0.05)
        self.assertGreater(len(np.unique(plane)), 1)

    @unittest.skipUnless(PLACEBO.is_file(), "needs vs-placebo")
    def test_hdr_files_share_the_tonemapping_of_the_reference(self) -> None:
        # Mid grey is the same in both; the encode lost most of a 4000 nit highlight and has other metadata.
        source = hdr_clip([(pq(100), 0), (pq(4000), 280)], MasteringDisplayMinLuminance=0.0001,
                          MasteringDisplayMaxLuminance=4000.0, ContentLightLevelMax=4000, ContentLightLevelAverage=400)
        encode = hdr_clip([(pq(100), 0), (pq(600), 280)], MasteringDisplayMinLuminance=0.05,
                          MasteringDisplayMaxLuminance=1000.0)
        wanted = rgb_at(self.show(source, source), 100)
        self.assertTrue(40 < wanted[0] < 220, wanted)
        self.assertEqual(rgb_at(self.show(encode, source), 100), wanted)
        # alone it is its own reference, so its grey is another one
        self.assertGreater(abs(rgb_at(self.show(encode), 100)[0] - wanted[0]), 3)
        self.assertEqual(rgb_at(self.show(source), 100), wanted)

    @unittest.skipUnless(PLACEBO.is_file(), "needs vs-placebo")
    def test_the_reference_may_have_another_length(self) -> None:
        source = hdr_clip([(pq(100), 0), (pq(4000), 280)], length=5)
        encode = hdr_clip([(pq(100), 0), (pq(600), 280)], length=8)
        wanted = rgb_at(self.show(source, source), 100)
        shown = self.show(encode, source)
        self.assertEqual(shown.num_frames, 8)
        self.assertEqual([rgb_at(shown, 100, n=n) for n in (0, 4, 7)], [wanted] * 3)
        self.assertEqual(rgb_at(self.show(source[:2], source), 100, n=1), wanted)

    @unittest.skipUnless(PLACEBO.is_file(), "needs vs-placebo")
    def test_without_awsmfunc_the_tonemapping_is_still_the_same_for_all(self) -> None:
        source = hdr_clip([(pq(100), 0), (pq(4000), 280)], ContentLightLevelMax=4000)
        encode = hdr_clip([(pq(100), 0), (pq(600), 280)])
        with mock.patch.dict(sys.modules, {"awsmfunc": None}):
            wanted = rgb_at(self.show(source, source), 100)
            self.assertEqual(rgb_at(self.show(encode, source), 100), wanted)
        self.assertTrue(40 < wanted[0] < 220, wanted)

    @unittest.skipUnless(PLACEBO.is_file(), "needs vs-placebo")
    def test_hlg_is_tonemapped_as_hlg(self) -> None:
        # HLG reference white (75 %) is about 203 nits: a bright grey, whatever else is in the frame.
        shown = rgb_at(self.show(hdr_clip([(0.75, 0), (1.0, 280)], transfer=18)), 100)
        self.assertEqual(shown, rgb_at(self.show(hdr_clip([(0.75, 0)], transfer=18)), 100))
        self.assertLessEqual(max(shown) - min(shown), 1)
        as_pq = rgb_at(self.show(hdr_clip([(0.75, 0)], transfer=16)), 100)      # 75 % PQ is about 1000 nits
        self.assertTrue(150 < shown[0] < as_pq[0] - 5, (shown, as_pq))


@unittest.skipUnless(HAS_VS, "needs VapourSynth")
class TestsFolderScript(unittest.TestCase):
    """vs/compare_files.vpy, with synthetic clips in place of the files."""

    def outputs(self, clips, lines):
        with tempfile.TemporaryDirectory(prefix="enkode-compare-files-") as tmp:
            folder = Path(tmp)
            for name in clips:
                (folder / name).write_bytes(b"")
            (folder / "compare_files.txt").write_text("\n".join(["label: off", *lines]), encoding="utf-8")
            script = folder / "compare_files.vpy"
            shutil.copyfile(ROOT / "vs" / "compare_files.vpy", script)
            shown = []
            vsview = types.ModuleType("vsview")
            vsview.set_output = lambda clip, name: shown.append((clip, name))
            with (mock.patch.dict(sys.modules, {"vsview": vsview}), mock.patch.object(cl, "PLACEBO", PLACEBO),
                  mock.patch.object(cl, "open_source", lambda _core, path: clips[path.name]),
                  contextlib.redirect_stderr(io.StringIO())):
                runpy.run_path(str(script))
        return shown

    @unittest.skipUnless(PLACEBO.is_file(), "needs vs-placebo")
    def test_hdr_tabs_use_the_first_file_also_after_a_black_pad(self) -> None:
        source = hdr_clip([(pq(100), 0), (pq(4000), 280)], length=6)
        encode = hdr_clip([(pq(100), 0), (pq(600), 280)], length=4)
        (first, _), (second, name) = self.outputs({"a.mkv": source, "b.mkv": encode}, ["crop: 0", "a.mkv | A", "b.mkv | B | -2"])
        self.assertIn("[HDR>SDR]", name)
        self.assertEqual(second.num_frames, 6)
        self.assertEqual(rgb_at(second, 100, n=3), rgb_at(first, 100, n=3))

    def test_an_untagged_hd_file_beside_a_dvd_stays_bt709(self) -> None:
        import vapoursynth as vs

        core = vs.core
        rgb = core.std.BlankClip(format=vs.RGB24, width=1920, height=1080, length=1, color=[200, 60, 40])
        names = ["_Matrix", "_Transfer", "_Primaries"]
        hd = core.std.RemoveFrameProps(core.resize.Bicubic(rgb, format=vs.YUV420P8, matrix=1), names)
        dvd = core.std.RemoveFrameProps(core.resize.Bicubic(rgb, 720, 480, format=vs.YUV420P8, matrix=6), names)
        for clip, _name in self.outputs({"a.mkv": hd, "b.mkv": dvd}, ["crop: 0", "a.mkv | A", "b.mkv | B"]):
            for got, want in zip(rgb_at(clip, 100), (200, 60, 40)):
                self.assertAlmostEqual(got, want, delta=2)

    def test_a_crop_two_rows_smaller_is_cut_in_the_middle(self) -> None:
        import vapoursynth as vs

        core = vs.core

        def rows(height, first):
            """Every row has its own grey."""
            parts = [core.std.BlankClip(format=vs.YUV420P8, width=64, height=2, length=1, color=[100 + 2 * (n % 40), 128, 128])
                     for n in range(first, first + height // 2)]
            return core.std.SetFrameProps(core.std.StackVertical(parts), _Matrix=1, _Transfer=1, _Primaries=1)

        big = rows(80, 0)
        small = core.std.Crop(big, top=2, bottom=2)
        smaller = core.std.Crop(core.resize.Point(big, format=vs.YUV444P8), top=1, bottom=1)
        for other in (small, smaller):
            (first, _), (second, _) = self.outputs({"a.mkv": big, "b.mkv": other}, ["crop: 0", "a.mkv | A", "b.mkv | B"])
            self.assertEqual((first.width, first.height), (second.width, second.height))
            self.assertEqual([rgb_at(first, 9, y) for y in range(4, 70)], [rgb_at(second, 9, y) for y in range(4, 70)])


# A detailed picture with noise in every pixel of every plane, so any resampling or shift shows.
PICTURE = '''
import numpy as np
import vapoursynth as vs
core = vs.core

def picture(width, height, bits=8, length=3, seed=7, tags=(1, 1, 1)):
    rng = np.random.default_rng(seed)
    planes = [rng.integers(40 << bits - 8, 200 << bits - 8, size=(height >> s, width >> s)) for s in (0, 1, 1)]
    clip = core.std.BlankClip(format=vs.YUV420P8 if bits == 8 else vs.YUV420P10, width=width, height=height, length=length,
                              fpsnum=24000, fpsden=1001)

    def fill(n, f):
        out = f.copy()
        for p, values in enumerate(planes):
            np.asarray(out[p])[:] = values + n
        return out

    clip = core.std.ModifyFrame(clip, clip, fill)
    return core.std.SetFrameProps(clip, _Matrix=tags[0], _Transfer=tags[1], _Primaries=tags[2], _PictType="B")
'''


def planes(clip, n: int = 0):
    import numpy as np

    frame = clip.get_frame(n)
    return [np.array(frame[plane]) for plane in range(frame.format.num_planes)]


@unittest.skipUnless(HAS_VS, "needs VapourSynth")
class GeneratedScript(unittest.TestCase):
    """compare_tool.py from the command line to the pixels of the tabs. The inputs are .vpy sources."""

    def tabs(self, *scripts: str, options=()):
        import vapoursynth as vs

        with tempfile.TemporaryDirectory(prefix="enkode-compare-render-") as tmp:
            folder = Path(tmp)
            command = ["--out-dir", str(folder), "--no-open", "--vspy", sys.executable, "--placebo", str(PLACEBO), *options]
            for number, text in enumerate(scripts):
                (folder / ("%d.vpy" % number)).write_text(PICTURE + "c = " + text + "\nc.set_output()\n", encoding="utf-8")
                command += ["--input", "%s|Tab %d" % (folder / ("%d.vpy" % number), number)]
            said = io.StringIO()
            with contextlib.redirect_stdout(said), contextlib.redirect_stderr(said):
                self.assertEqual(ct.main(command), 0, said.getvalue())
            vs.clear_outputs()
            with mock.patch.dict(sys.modules, {"vsview": None}):
                runpy.run_path(str(folder / "compare.vpy"))
            outputs = [vs.get_output(index)[0] for index in range(len(scripts))]
            # read while the scripts exist
            return outputs, [planes(clip) for clip in outputs]

    def assertPixels(self, shown, wanted, cuts=(0, 0, 0, 0)):
        """The 10-bit tab has exactly the 8-bit pixels of the file."""
        import numpy as np

        left, right, top, bottom = cuts
        for plane, (got, want) in enumerate(zip(shown, wanted)):
            half = 1 if plane and got.shape != shown[0].shape else 0
            height, width = want.shape
            want = want[top >> half: height - (bottom >> half), left >> half: width - (right >> half)]
            self.assertTrue(np.array_equal(got, want.astype(int) * 4), "plane %d" % plane)

    def file(self, code):
        scope: dict = {}
        exec(PICTURE, scope)
        return planes(eval(code, scope))

    def test_another_crop_shows_the_own_pixels_of_every_file(self) -> None:
        # 1440x1080 and 1436x1080 from 1920x1080, a tenth of the size
        source, mine, other = "picture(192, 108)", "picture(192, 108).std.Crop(24, 24)", "picture(192, 108).std.Crop(26, 26)"
        _tabs, shown = self.tabs(source, mine, other, options=("--crop", "0,0,24,24", "--crop-first", "--no-labels"))
        self.assertPixels(shown[0], self.file(source), (26, 26, 0, 0))
        self.assertPixels(shown[1], self.file(mine), (2, 2, 0, 0))
        self.assertPixels(shown[2], self.file(other))

    def test_an_odd_cut_keeps_the_luma_of_every_file(self) -> None:
        source, mine, other = "picture(192, 108)", "picture(192, 108).std.Crop(0, 0, 4, 4)", "picture(192, 98)"
        tabs, shown = self.tabs(source, mine, other, options=("--crop", "4,4,0,0", "--crop-first", "--no-labels"))
        self.assertPixels(shown[0][:1], self.file(source)[:1], (0, 0, 5, 5))
        self.assertPixels(shown[1][:1], self.file(mine)[:1], (0, 0, 1, 1))
        self.assertPixels(shown[2][:1], self.file(other)[:1])
        self.assertEqual({clip.format.name for clip in tabs}, {"YUV444P10"})
        for one, two in zip(shown[0], shown[1]):        # the same picture, colours too, where no edge is near
            self.assertLessEqual(abs(one[8:-8].astype(int) - two[8:-8]).max(), 1)

    def test_a_small_crop_is_not_cut_twice(self) -> None:
        source, mine = "picture(192, 108)", "picture(192, 108).std.Crop(2, 4)"
        _tabs, shown = self.tabs(source, mine, options=("--crop", "0,0,2,4", "--crop-first", "--no-labels"))
        self.assertPixels(shown[1], self.file(mine))
        self.assertPixels(shown[0], self.file(source), (2, 4, 0, 0))

    def test_a_uhd_source_is_resized_as_the_encoder_does_it(self) -> None:
        import numpy as np

        source = "picture(384, 216, 10)"
        mine = "picture(384, 216, 10).std.Crop(0, 0, 20, 20).resize.Spline36(192, 88)"
        other = mine + ".std.Crop(2, 2)"
        for scripts, cut in (((source, mine), 0), ((source, mine, other), 2)):
            _tabs, shown = self.tabs(*scripts, options=("--crop", "20,20,0,0", "--crop-first", "--no-labels"))
            self.assertEqual(shown[0][0].shape, (88, 192 - 2 * cut))
            for one, two in zip(shown[0], shown[1]):
                self.assertLessEqual(abs(one.astype(int) - two).max(), 1)
            self.assertTrue(np.array_equal(shown[1][0], self.file(mine)[0][:, cut:192 - cut]))

    def test_the_label_changes_only_its_own_corner(self) -> None:
        import numpy as np

        source, mine = "picture(640, 480, 10)", "picture(640, 480, 10, seed=8)"
        tabs, shown = self.tabs(source, mine)
        for got, want in zip(shown[1], self.file(mine)):
            height, width = want.shape
            changed = np.argwhere(got != want)
            self.assertTrue(len(changed))
            self.assertLess(changed[:, 0].max(), height // 5)
            self.assertLess(changed[:, 1].max(), width // 2)
        self.assertGreater(shown[1][0][:96, :320].max(), 930)       # white letters
        self.assertLess(shown[1][0][:96, :320].min(), 70)           # with a black outline
        self.assertTrue(np.array_equal(planes(tabs[1], 0)[0], shown[1][0]))

    def test_a_dvd_and_a_bluray_show_the_same_colour(self) -> None:
        flat = "core.std.BlankClip(format=vs.RGB24, width=%d, height=%d, length=2, color=[200, 60, 40]).resize.Bicubic(format=vs.YUV420P8, matrix=%d)"
        for tail in ("", ".std.RemoveFrameProps(['_Matrix', '_Transfer', '_Primaries'])"):
            _tabs, shown = self.tabs(flat % (1920, 1080, 1) + tail, flat % (720, 576, 5) + tail, options=("--no-labels",))
            for one, two in zip(*shown):
                self.assertEqual(one.shape, two.shape)
                self.assertLessEqual(abs(int(one[40, 40]) - int(two[40, 40])), 4)

    @unittest.skipUnless(PLACEBO.is_file(), "needs vs-placebo")
    def test_hdr_tabs_share_the_reference_with_offsets_and_lengths(self) -> None:
        flat = "core.std.BlankClip(format=vs.YUV420P10, width=%d, height=180, length=%d, color=[%d, 512, 512])"
        hdr = "core.std.StackHorizontal([%s, %s]).std.SetFrameProps(_Matrix=9, _Transfer=%d, _Primaries=9)"
        low, high, lost = (round((16 + 219 * pq(nits)) * 4) for nits in (100, 4000, 600))
        source = hdr % (flat % (280, 9, low), flat % (40, 9, high), 16)
        mine = hdr % (flat % (280, 7, low), flat % (40, 7, lost), 16)
        tabs, shown = self.tabs(source, mine, options=("--no-labels",))
        self.assertEqual([clip.num_frames for clip in tabs], [7, 7])
        self.assertEqual(shown[0][0][90, 100], shown[1][0][90, 100])
        self.assertNotEqual(shown[0][0][90, 100], low)
        self.assertEqual(dict(tabs[1].get_frame(0).props)["_Transfer"], 1)
        # HLG is neither shown as SDR nor taken for PQ
        hlg = hdr % (flat % (280, 9, 720), flat % (40, 9, 720), 18)
        _tabs, alone = self.tabs(hlg, hlg, options=("--no-labels",))
        self.assertNotIn(int(alone[0][0][90, 100]), (720, *range(935, 945)))
        raw, _shown = self.tabs(hlg, hlg, options=("--no-labels", "--no-tonemap"))
        self.assertEqual(dict(raw[0].get_frame(0).props)["_Transfer"], 18)


if __name__ == "__main__":
    unittest.main()
