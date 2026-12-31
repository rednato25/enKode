"""Stdlib unittest coverage for compare_tool.py (no real VS/VapourSynth needed)."""

from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import types
import unittest
import warnings
from dataclasses import replace
from pathlib import Path
from unittest import mock

with contextlib.suppress(ImportError):
    import numpy  # noqa: F401  (first imported inside mock.patch.dict(sys.modules), it could not be loaded again)

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import compare_tool as ct  # noqa: E402


def make_info(
    name: str,
    width: int = 1920,
    height: int = 1080,
    *,
    fps: str = "24000/1001",
    duration: float = 100.0,
    offset: int = 0,
    label: str = "",
    is_vpy: bool = False,
) -> ct.MediaInfo:
    return ct.MediaInfo(
        path=Path(name),
        label=label,
        offset=offset,
        width=width,
        height=height,
        fps_text=fps,
        duration=duration,
        is_vpy=is_vpy,
    )


def touch(path: Path, text: str = "x") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def fake_tools(root: Path) -> ct.ToolPaths:
    return ct.ToolPaths(
        engine_root=root,
        config={},
        tools_root=root,
        plugins_dir=root / "vsplugins",
        vspy=touch(root / "bin" / "vspy"),
        ffprobe=touch(root / "bin" / "ffprobe"),
        vsview=touch(root / "bin" / "vsview"),
        bestsource=touch(root / "vsplugins" / "libbestsource.so"),
        placebo=touch(root / "vsplugins" / "libvs_placebo.so"),
        ffms2=touch(root / "vsplugins" / "libffms2.so"),
        ffmsindex=touch(root / "vsplugins" / "ffmsindex"),
    )


# ------------------------------------------------------------- fake VapourSynth


class FakeFrame:
    def __init__(self, props: dict[str, object]):
        self.props = props


class FakeClip:
    def __init__(
        self,
        width: int,
        height: int,
        num_frames: int,
        fps_num: int = 24000,
        fps_den: int = 1001,
        *,
        props: dict[str, object] | None = None,
        ops: tuple[object, ...] = (),
    ):
        self.width = width
        self.height = height
        self.num_frames = num_frames
        self.fps_num = fps_num
        self.fps_den = fps_den
        self._props = dict(props or {"_Transfer": 1, "_Matrix": 1, "_Primaries": 1})
        self.ops = tuple(ops)

    def _clone(self, **changes: object) -> "FakeClip":
        values: dict[str, object] = {
            "width": self.width,
            "height": self.height,
            "num_frames": self.num_frames,
            "fps_num": self.fps_num,
            "fps_den": self.fps_den,
            "props": dict(self._props),
            "ops": self.ops,
        }
        values.update(changes)
        return FakeClip(**values)  # type: ignore[arg-type]

    def get_frame(self, _n: int) -> FakeFrame:
        return FakeFrame(dict(self._props))

    def __getitem__(self, item: object) -> "FakeClip":
        if isinstance(item, int):
            return self._clone(num_frames=1, ops=(("frame", item),))
        start = 0 if item.start is None else int(item.start)
        stop = self.num_frames if item.stop is None else min(int(item.stop), self.num_frames)
        return self._clone(
            num_frames=max(0, stop - start), ops=self.ops + (("slice", start, stop),)
        )

    def __add__(self, other: "FakeClip") -> "FakeClip":
        return self._clone(
            num_frames=self.num_frames + other.num_frames,
            ops=self.ops + (("concat", other.num_frames),),
        )


class FakeStd:
    def __init__(self, core: "FakeCore"):
        self.core = core

    def LoadPlugin(self, path: str, altsearchpath: bool = False) -> None:
        self.core.loaded_plugins.append(str(path))

    def RemoveFrameProps(self, clip: FakeClip, props: list[str]) -> FakeClip:
        return clip

    def Loop(self, clip: FakeClip, times: int) -> FakeClip:
        return clip._clone(num_frames=clip.num_frames * times)

    def Crop(self, clip: FakeClip, left: int = 0, right: int = 0, top: int = 0, bottom: int = 0) -> FakeClip:
        return clip._clone(width=clip.width - left - right, height=clip.height - top - bottom,
                           ops=clip.ops + (("crop", left, right, top, bottom),))

    def SetFrameProps(self, clip: FakeClip, **kwargs: int) -> FakeClip:
        props = dict(clip._props)
        props.update(kwargs)
        return clip._clone(props=props)

    def AssumeFPS(self, clip: FakeClip, fpsnum: int, fpsden: int) -> FakeClip:
        return clip._clone(
            fps_num=fpsnum, fps_den=fpsden, ops=clip.ops + (("assume_fps", fpsnum, fpsden),)
        )

    def BlankClip(self, clip: FakeClip, length: int) -> FakeClip:
        # A real BlankClip has no _Transfer/_Matrix/_Primaries properties of its own.
        return clip._clone(
            num_frames=int(length),
            props={"__blank": True},
            ops=clip.ops + (("blank", int(length)),),
        )

    def FrameEval(self, clip: FakeClip, eval: object) -> FakeClip:
        return clip._clone(ops=(("frame_eval", eval),))

    def Interleave(self, clips: list[FakeClip]) -> FakeClip:
        self.core.interleaved = list(clips)
        first = clips[0]
        return first._clone(
            num_frames=sum(clip.num_frames for clip in clips),
            ops=(("interleave", tuple(clip.num_frames for clip in clips)),),
        )


class FakeResize:
    def Spline36(
        self,
        clip: FakeClip,
        width: int | None = None,
        height: int | None = None,
        format: int | None = None,
        **kwargs: object,
    ) -> FakeClip:
        new_width = clip.width if width is None else int(width)
        new_height = clip.height if height is None else int(height)
        return clip._clone(
            width=new_width,
            height=new_height,
            ops=clip.ops + (("resize", new_width, new_height, tuple(sorted(kwargs.items()))),),
        )


class FakeSource:
    def __init__(self, core: "FakeCore", kind: str):
        self.core = core
        self.kind = kind

    def Source(self, path: str, threads: int = 4, cachefile: str | None = None) -> FakeClip:
        clip = self.core.registry[path]
        return clip._clone(ops=clip.ops + ((self.kind, path, cachefile),))

    def VideoSource(self, path: str, threads: int = 4, showprogress: bool = False) -> FakeClip:
        clip = self.core.registry[path]
        return clip._clone(ops=clip.ops + ((self.kind, path),))


class FakeCore:
    def __init__(self, registry: dict[str, FakeClip]):
        self.registry = registry
        self.std = FakeStd(self)
        self.resize = FakeResize()
        self.ffms2 = FakeSource(self, "ffms2")
        self.bs = FakeSource(self, "bestsource")
        self.loaded_plugins: list[str] = []
        self.interleaved: list[FakeClip] = []
        self.placebo = object()


def run_generated_script(script: str, registry: dict[str, FakeClip]) -> list[dict[str, object]]:
    """Execute compare.vpy against a tiny in-process fake VapourSynth + VSView."""

    fake_vs = types.ModuleType("vapoursynth")
    core = FakeCore(registry)
    fake_vs.core = core
    fake_vs.YUV420P10 = 0
    fake_vs.RGB24 = 1
    fake_vs.RGB48 = 2
    fake_vs.YUV444P16 = 3
    fake_vs.YUV444P10 = 4
    fake_vs.MATRIX_RGB = 0
    fake_vs.TRANSFER_BT709 = 1
    fake_vs.PRIMARIES_BT709 = 1
    fake_vs.get_output = lambda _index=0: (_ for _ in ()).throw(AssertionError("not used"))
    fake_vs.VideoNode = type("VideoNode", (), {})

    outputs: list[dict[str, object]] = []
    fake_vsview = types.ModuleType("vsview")
    fake_vsview.set_output = lambda clip, index, name: outputs.append(
        {"clip": clip, "index": index, "name": name}
    )
    fake_awsmfunc = types.ModuleType("awsmfunc")
    fake_awsmfunc.__path__ = []
    fake_awsmfunc.DynamicTonemap = lambda clip, reference, src_fmt, placebo_opts: clip._clone(
        props={"_Transfer": 1, "_Matrix": 1, "_Primaries": 1}
    )
    fake_awsmfunc_types = types.ModuleType("awsmfunc.types")
    fake_awsmfunc_types.__path__ = []
    fake_awsmfunc_placebo = types.ModuleType("awsmfunc.types.placebo")
    fake_awsmfunc_placebo.PlaceboTonemapOpts = lambda peak_detect: None
    fake_awsmfunc.types = fake_awsmfunc_types
    fake_awsmfunc_types.placebo = fake_awsmfunc_placebo
    with mock.patch.dict(
        sys.modules,
        {
            "vapoursynth": fake_vs,
            "vsview": fake_vsview,
            "awsmfunc": fake_awsmfunc,
            "awsmfunc.types": fake_awsmfunc_types,
            "awsmfunc.types.placebo": fake_awsmfunc_placebo,
        },
    ):
        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", message="The NumPy module was reloaded.*")
            exec(compile(script, "compare.vpy", "exec"), {"__name__": "__main__"})
    return outputs


# ---------------------------------------------------------------------- tests


class CliAndInputTests(unittest.TestCase):
    def test_parser_contract_and_crop_order(self) -> None:
        parser = ct.build_parser()
        args = parser.parse_args(
            [
                "--out-dir",
                "out",
                "--crop",
                "42, 44, 2, 4",
                "--input",
                "/vids/a.mkv|Source|+24",
                "--input",
                "/vids/b.mkv|Encode|-12",
                "--width",
                "1920",
                "--no-labels",
                "--no-tonemap",
                "--interleave",
                "--no-open",
                "--vspy",
                "/venv/bin/python",
                "--ffprobe",
                "/usr/bin/ffprobe",
                "--vsview",
                "/usr/local/bin/vsview",
            ]
        )
        self.assertEqual(args.out_dir, "out")
        self.assertEqual(args.inputs, ["/vids/a.mkv|Source|+24", "/vids/b.mkv|Encode|-12"])
        self.assertEqual((args.width, args.no_labels, args.no_tonemap, args.interleave, args.no_open), (1920, True, True, True, True))
        self.assertEqual((args.vspy, args.ffprobe, args.vsview), ("/venv/bin/python", "/usr/bin/ffprobe", "/usr/local/bin/vsview"))
        self.assertEqual(ct.parse_crop(args.crop), ct.Crop(top=42, bottom=44, left=2, right=4))

    def test_crop_validation_and_aliases(self) -> None:
        self.assertEqual(ct.parse_crop(""), ct.Crop())
        self.assertEqual(ct.parse_crop("0"), ct.Crop())
        self.assertEqual(ct.parse_crop(" 21,21,0,0 "), ct.Crop(top=21, bottom=21))
        for bad in ("1,2,3", "-1,0,0,0", "a,b,c,d", "1,2,3,4,5"):
            with self.assertRaises(ValueError):
                ct.parse_crop(bad)

    def test_input_specs_support_label_offsets_and_empty_label(self) -> None:
        self.assertEqual(
            ct.parse_input_arg("/vids/a.mkv|Source|+24"),
            ct.InputSpec("/vids/a.mkv", "Source", 24),
        )
        self.assertEqual(
            ct.parse_input_arg("/vids/b.mkv|Clear|-12"),
            ct.InputSpec("/vids/b.mkv", "Clear", -12),
        )
        self.assertEqual(
            ct.parse_input_arg("/vids/b.mkv||-12"),
            ct.InputSpec("/vids/b.mkv", "", -12),
        )
        self.assertEqual(
            ct.parse_input_arg("/vids/b.mkv|+7"), ct.InputSpec("/vids/b.mkv", "", 7)
        )
        self.assertEqual(ct.parse_input_arg("/vids/b.mkv"), ct.InputSpec("/vids/b.mkv", "", 0))
        self.assertEqual(
            ct.parse_input_arg("/vids/b.mkv|A|B"), ct.InputSpec("/vids/b.mkv", "A|B", 0)
        )

    def test_moves_are_read_from_the_label(self) -> None:
        spec = ct.parse_input_arg("/vids/b.mkv|aBD @46000=46120 @90000=90310|-722")
        self.assertEqual((spec.label, spec.offset), ("aBD", -722))
        self.assertEqual(spec.moves, ((46000, 46120), (90000, 90310)))
        self.assertEqual(ct.parse_input_arg("/vids/b.mkv|LK@GRPB").label, "LK@GRPB")

    def test_follow_shows_the_picture_seen_in_the_tab(self) -> None:
        core = FakeCore({})
        scope: dict[str, object] = {"core": core}
        exec(ct._FOLLOW_HELPER, scope)
        clip = FakeClip(1920, 872, 5000)

        def shown(moves: list[tuple[int, int]], n: int, speed: float = 1) -> object:
            out = scope["_follow"](clip, FakeClip(1920, 872, 4000), -100, moves, speed)
            self.assertEqual(out.num_frames, 4000)
            return out.ops[0][1](n).ops[-1]

        self.assertEqual(shown([], 50), ("blank", 1))
        self.assertEqual(shown([], 150), ("frame", 50))
        self.assertEqual(shown([(1000, 1020)], 999), ("frame", 899))
        self.assertEqual(shown([(1000, 1020)], 1000), ("frame", 920))
        # without pictures to look at, every move is read on the tab without moves
        self.assertEqual(shown([(1000, 1020), (2000, 2005)], 2010), ("frame", 1915))
        self.assertEqual(shown([(2000, 2005), (1000, 1020)], 2010), ("frame", 1915))
        # the pictures decide between that and the tab with the moves before it applied
        scope["_closest"] = lambda _c, _ref, _frame, guesses: guesses[1]
        self.assertEqual(shown([(1000, 1020), (2000, 2005)], 2010), ("frame", 1935))
        self.assertEqual(shown([(1000, 1020)], 1024, 25 / 24), ("frame", shown([(1000, 1020)], 1000, 25 / 24)[1] + 25))

    def test_frame_speed_only_for_doubled_frames(self) -> None:
        from dataclasses import replace
        first = replace(make_info("a.mkv", 1920, 1080, fps="24/1"), duration=8113.0)
        doubled = replace(first, fps_text="25/1", duration=8034.0)
        faster = replace(first, fps_text="25/1", duration=8113.0 * 24 / 25)
        self.assertAlmostEqual(ct.frame_speed(doubled, first), 25 / 24)
        self.assertEqual(ct.frame_speed(faster, first), 1.0)
        self.assertEqual(ct.frame_speed(replace(first, fps_text="24000/1001"), first), 1.0)

    def test_collect_inputs_expands_folder_dedupes_and_rejects_missing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            first = touch(root / "A.mkv")
            second = touch(root / "B.mp4")
            touch(root / "notes.txt")
            specs = ct.collect_inputs([str(root), f"{first}|First|+3"])
            self.assertEqual([Path(spec.path_text).name for spec in specs], ["A.mkv", "B.mp4"])
            self.assertEqual(specs[0].label, "")
            with self.assertRaises(ct.CompareError), contextlib.redirect_stdout(io.StringIO()):
                ct.collect_inputs([str(first), str(root / "missing.mkv")])
            with self.assertRaises(ct.CompareError):
                ct.collect_inputs([str(first)])

    def test_a_missing_extra_file_is_skipped_while_two_are_left(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source, mine, gone = touch(root / "source.mkv"), touch(root / "mine.mkv"), root / "gone.mkv"
            said = io.StringIO()
            with contextlib.redirect_stdout(said):
                specs = ct.collect_inputs([str(source), str(mine), f"{gone}|Other|+3"], needed=2)
            self.assertEqual([Path(spec.path_text).name for spec in specs], ["source.mkv", "mine.mkv"])
            self.assertIn("WARNING", said.getvalue())
            self.assertIn("gone.mkv", said.getvalue())
            # the source and the encode of a film cannot be left out: the crop and the scale are theirs
            for inputs in ([gone, source, mine], [source, gone, mine]):
                with self.assertRaises(ct.CompareError) as caught, contextlib.redirect_stdout(io.StringIO()):
                    ct.collect_inputs([str(path) for path in inputs], needed=2)
                self.assertIn("gone.mkv", str(caught.exception))

    def test_a_number_alone_is_a_label_and_an_offset_has_a_sign_or_a_label(self) -> None:
        for text, label, offset in (
            ("a.mkv|1080p", "1080p", 0),
            ("a.mkv|1080", "1080", 0),
            ("a.mkv|1080|+0", "1080", 0),
            ("a.mkv|+7|-3", "+7", -3),
            ("a.mkv|+7", "", 7),
            ("a.mkv|DON | 313", "DON", 313),
            ("a.mkv|4K Remux|0", "4K Remux", 0),
        ):
            with self.subTest(text=text):
                spec = ct.parse_input_arg(text)
                self.assertEqual((spec.label, spec.offset), (label, offset))

    def test_short_names_match_ps1_rules(self) -> None:
        cases = {
            "crf_19,5.mkv": "CRF 19.5",
            "abr-12000.mkv": "ABR 12000",
            "Film.2024.REMUX.mkv": "REMUX",
            "Film.2024-x264-Clear.mkv": "Clear",
            "Film.2024-x264-Small.mkv": "Small",
            "Film.2024-x264-NoGroup.mkv": "NoGroup",
            "Film.2024-x264-GROUP.mkv": "GROUP",
            "A.very.long.film.name.that.exceeds.26.chars.mkv": "A.very.long.film.name.that",
        }
        for name, expected in cases.items():
            with self.subTest(name=name):
                self.assertEqual(ct.short_name(name), expected)


class GeometryTests(unittest.TestCase):
    """Which pixels of each file are shown. ``cuts`` are left, right, top, bottom in the file's own pixels."""

    def plan(self, sizes, crop=(0, 0, 0, 0), *, crop_first=True, width=0):
        left, right, top, bottom = crop
        infos = [make_info("%d.mkv" % i, w, h) for i, (w, h) in enumerate(sizes)]
        return ct.plan_geometry(infos, ct.Crop(top=top, bottom=bottom, left=left, right=right), width, crop_first)

    def check(self, plan, size, *cuts):
        """Every file is shown pixel for pixel, with these cuts."""
        self.assertEqual((plan.target_w, plan.target_h), size)
        self.assertEqual([item.kind for item in plan.files], ["crop"] * len(cuts))
        self.assertEqual([item.cuts for item in plan.files], list(cuts))

    def test_another_crop_in_width_is_cut_to_the_common_area_and_never_resized(self) -> None:
        # The Big City: source 1920x1080, mine 1440x1080, the other release 1436x1080.
        plan = self.plan([(1920, 1080), (1440, 1080), (1436, 1080)], (240, 240, 0, 0))
        self.check(plan, (1436, 1080), (242, 242, 0, 0), (2, 2, 0, 0), (0, 0, 0, 0))
        self.assertFalse(plan.chroma444)

    def test_another_crop_in_width_and_height(self) -> None:
        # Fresa y chocolate: 34+34 rows; the other release lost 4 columns and 2 more rows.
        plan = self.plan([(1920, 1080), (1920, 1012), (1916, 1010)], (0, 0, 34, 34))
        self.check(plan, (1916, 1010), (2, 2, 35, 35), (2, 2, 1, 1), (0, 0, 0, 0))
        self.assertTrue(plan.chroma444)     # one row is half a chroma row in 4:2:0

    def test_two_other_releases_are_centred_on_the_picture(self) -> None:
        plan = self.plan([(1920, 1080), (1440, 1080), (1436, 1080), (1440, 1072)], (240, 240, 0, 0))
        self.check(plan, (1436, 1072), (242, 242, 4, 4), (2, 2, 4, 4), (0, 0, 4, 4), (2, 2, 0, 0))

    def test_an_encode_alone_with_its_source_keeps_its_size(self) -> None:
        # Small crops too: such a file was cut a second time.
        for crop, size in (
            ((3, 3, 0, 0), (1914, 1080)),
            ((2, 4, 0, 0), (1914, 1080)),       # South of the Border
            ((4, 4, 0, 0), (1912, 1080)),
            ((0, 0, 2, 2), (1920, 1076)),
            ((0, 0, 0, 2), (1920, 1078)),
            ((240, 240, 0, 0), (1440, 1080)),
            ((0, 0, 140, 140), (1920, 800)),
        ):
            for crop_first in (True, False):
                with self.subTest(crop=crop, crop_first=crop_first):
                    plan = self.plan([(1920, 1080), size], crop, crop_first=crop_first)
                    self.check(plan, size, crop, (0, 0, 0, 0))
                    self.assertEqual(plan.chroma444, crop[0] == 3)
        self.check(self.plan([(3840, 2160), (3840, 2152)], (0, 0, 4, 4)), (3840, 2152), (0, 0, 4, 4), (0, 0, 0, 0))

    def test_files_that_still_have_the_bars_are_cut_like_the_source(self) -> None:
        plan = self.plan([(1920, 1080), (1920, 1080)], (0, 0, 20, 24))
        self.check(plan, (1920, 1036), (0, 0, 20, 24), (0, 0, 20, 24))
        # the other disc is not cropped, mine is
        plan = self.plan([(1920, 1080), (1920, 1036), (1920, 1080)], (0, 0, 20, 24))
        self.check(plan, (1920, 1036), (0, 0, 20, 24), (0, 0, 0, 0), (0, 0, 20, 24))

    def test_without_a_crop_the_cropped_file_decides(self) -> None:
        plan = self.plan([(1920, 1080), (1920, 800)], crop_first=False)
        self.check(plan, (1920, 800), (0, 0, 140, 140), (0, 0, 0, 0))

    def test_a_uhd_source_is_brought_to_the_scale_of_the_encode(self) -> None:
        for crop, size in (((0, 0, 42, 42), (1920, 1038)), ((0, 0, 277, 277), (1920, 802)), ((0, 0, 0, 0), (1920, 1080))):
            with self.subTest(crop=crop):
                plan = self.plan([(3840, 2160), size], crop)
                source, mine = plan.files
                self.assertEqual((plan.target_w, plan.target_h), size)
                self.assertEqual((mine.kind, mine.cuts), ("crop", (0, 0, 0, 0)))
                # the same picture the encoder got: cropped, then resized as a whole
                self.assertEqual((source.kind, source.cuts, source.window), ("resize", crop, None))

    def test_uhd_source_and_two_encodes_with_other_crops(self) -> None:
        plan = self.plan([(3840, 2160), (1920, 1038), (1916, 1036)], (0, 0, 42, 42))
        self.assertEqual((plan.target_w, plan.target_h), (1916, 1036))
        source, mine, other = plan.files
        self.assertEqual((mine.kind, mine.cuts), ("crop", (2, 2, 1, 1)))
        self.assertEqual((other.kind, other.cuts), ("crop", (0, 0, 0, 0)))
        self.assertEqual((source.kind, source.cuts), ("resize", (0, 0, 42, 42)))
        self.assertEqual(source.window, (4.0, 2.0, 3832.0, 2072.0))

    def test_other_scales_are_resized_to_mine(self) -> None:
        plan = self.plan([(1920, 1080), (1920, 872), (3840, 1744), (3840, 2160), (1280, 582), (1280, 720)], (0, 0, 104, 104))
        self.assertEqual((plan.target_w, plan.target_h), (1920, 872))
        self.assertEqual([item.kind for item in plan.files], ["crop", "crop", "resize", "resize", "resize", "resize"])
        self.assertEqual([item.cuts for item in plan.files[:4]],
                         [(0, 0, 104, 104), (0, 0, 0, 0), (0, 0, 0, 0), (0, 0, 208, 208)])
        self.assertEqual([item.window for item in plan.files[2:5]], [None, None, None])
        left, top, width, height = plan.files[5].window     # 104 rows of 1080 are 69.33 of 720
        self.assertEqual((left, width), (0, 1280))
        self.assertAlmostEqual(plan.files[5].cuts[2] + top, 104 / 1.5)
        self.assertAlmostEqual(height, 872 / 1.5)

    def test_a_2160p_release_with_its_own_crop_is_only_halved(self) -> None:
        plan = self.plan([(1920, 1080), (1920, 872), (3832, 1740)], (0, 0, 104, 104))
        self.assertEqual((plan.target_w, plan.target_h), (1916, 870))
        self.assertEqual((plan.files[2].kind, plan.files[2].window), ("resize", None))
        self.assertEqual(plan.files[1].cuts, (2, 2, 1, 1))

    def test_a_dvd_is_stretched_to_the_whole_picture(self) -> None:
        for size in ((720, 576), (720, 480)):
            plan = self.plan([(1920, 1080), (1440, 1080), size], (240, 240, 0, 0))
            self.assertEqual((plan.target_w, plan.target_h), (1440, 1080))
            self.assertEqual((plan.files[2].kind, plan.files[2].cuts, plan.files[2].window), ("resize", (0, 0, 0, 0), None))
            plan = self.plan([(1920, 1080), size], crop_first=False)
            self.assertEqual((plan.target_w, plan.target_h), (1920, 1080))
        plan = self.plan([(720, 576), (720, 480)], crop_first=False)
        self.assertEqual(sorted(item.kind for item in plan.files), ["crop", "resize"])

    def test_a_720p_file_is_not_mistaken_for_a_crop_of_the_same_width(self) -> None:
        plan = self.plan([(1920, 1080), (1280, 1080), (1280, 720)], (320, 320, 0, 0))
        self.assertEqual((plan.target_w, plan.target_h), (1280, 1080))
        self.assertEqual(plan.files[2].kind, "resize")
        self.assertAlmostEqual(plan.files[2].window[2], 1280 / 1.5)

    def test_the_smallest_scale_wins_without_a_film(self) -> None:
        plan = self.plan([(3840, 2160), (1920, 1080), (1920, 1038)], (0, 0, 42, 42), crop_first=False)
        self.assertEqual((plan.target_w, plan.target_h), (1920, 1038))
        self.assertEqual([item.cuts for item in plan.files], [(0, 0, 42, 42), (0, 0, 21, 21), (0, 0, 0, 0)])
        self.assertEqual([item.kind for item in plan.files], ["resize", "crop", "crop"])

    def test_reupscaled_width_shows_the_source_pixel_for_pixel(self) -> None:
        for crop, size in (((0, 0, 0, 0), (1920, 1080)), ((2, 2, 4, 4), (1918, 1076)), ((0, 0, 277, 277), (1920, 802))):
            with self.subTest(crop=crop):
                picture = (3840 - crop[0] - crop[1], 2160 - crop[2] - crop[3])
                plan = self.plan([(3840, 2160), size], crop, width=picture[0])
                self.assertEqual((plan.target_w, plan.target_h), picture)
                self.assertEqual((plan.files[0].kind, plan.files[0].cuts), ("crop", crop))
                self.assertEqual((plan.files[1].kind, plan.files[1].window), ("resize", None))

    def test_any_other_width_keeps_the_ratio(self) -> None:
        plan = self.plan([(3840, 2160), (1920, 1080)], (0, 0, 42, 42), crop_first=False, width=1280)
        self.assertEqual((plan.target_w, plan.target_h), (1280, 692))
        self.assertEqual([item.kind for item in plan.files], ["resize", "resize"])

    def test_a_crop_that_leaves_nothing_is_refused(self) -> None:
        with self.assertRaises(ValueError):
            self.plan([(1920, 1080), (1440, 1080)], (960, 960, 0, 0))

    def test_frame_rate_comes_from_the_first_file(self) -> None:
        infos = [make_info("a.mkv", fps="30000/1001"), make_info("b.mkv", fps="25/1")]
        plan = ct.plan_geometry(infos)
        self.assertEqual((plan.fps_num, plan.fps_den), (30000, 1001))
        fallback = ct.plan_geometry([make_info("a.mkv", fps="variable"), make_info("b.mkv")])
        self.assertEqual((fallback.fps_num, fallback.fps_den), (24000, 1001))


class ScriptGenerationTests(unittest.TestCase):
    def _script_and_tools(
        self,
        tmp: Path,
        *,
        infos: list[ct.MediaInfo] | None = None,
        crop: ct.Crop = ct.Crop(),
        use_bestsource: list[bool] | None = None,
        interleave: bool = True,
        **flags: bool,
    ) -> tuple[str, ct.GeometryPlan, ct.ToolPaths]:
        infos = infos or [
            make_info(str(tmp / "source.mkv"), 1920, 1038, offset=3),
            make_info(str(tmp / "encode.mkv"), 1920, 1036, offset=-2),
        ]
        tools = fake_tools(tmp)
        geometry = ct.plan_geometry(infos, crop)
        use_bestsource = use_bestsource or [False, True]
        fonts = ct.find_fonts(roots=[])
        script = ct.build_compare_script(
            infos,
            geometry,
            ["Source", "Encode"],
            use_bestsource,
            tools,
            fonts,
            no_labels=flags.get("no_labels", True),
            no_tonemap=flags.get("no_tonemap", False),
            interleave=interleave,
        )
        return script, geometry, tools

    def test_generated_script_compiles_and_has_expected_structure(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            script, geometry, _tools = self._script_and_tools(root, interleave=True)
            compile(script, "compare.vpy", "exec")
            self.assertIn("from vsview import set_output as _so", script)
            self.assertIn("_so(c, idx, name)", script)
            self.assertIn('_out(core.std.Interleave(clips), 0, "COMPARE")', script)
            self.assertIn("_out(clips[0], 1, 'Source' + _sfx[0])", script)
            self.assertIn("_out(clips[1], 2, 'Encode' + _sfx[1])", script)
            self.assertIn("core.ffms2.Source", script)
            self.assertIn("core.bs.VideoSource", script)
            self.assertIn("BlankClip(c1, length=2)", script)
            self.assertIn("c0 = c0[3:]", script)
            self.assertIn("c0 = core.std.Crop(c0, left=0, right=0, top=1, bottom=1)", script)
            self.assertNotIn("c1 = core.std.Crop", script)
            self.assertIn("core.std.AssumeFPS", script)
            self.assertIn("format=vs.YUV444P10", script)       # one row is cut, half a chroma row
            self.assertIn("peak_detect=False", script)
            self.assertIn('and (True or "sdr" in _kinds)', script)
            self.assertNotIn("_label(clips[0]", script)  # no_labels=True
            self.assertEqual(geometry.target_w, 1920)
            self.assertEqual(geometry.target_h, 1036)

    def test_tab_indices_without_interleave_and_no_tonemap_flag(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            script, _geometry, _tools = self._script_and_tools(
                Path(tmp), interleave=False, no_labels=False, no_tonemap=True
            )
            compile(script, "compare.vpy", "exec")
            self.assertNotIn("Interleave(clips)", script)
            self.assertIn("_out(clips[0], 0, 'Source' + _sfx[0])", script)
            self.assertIn("_out(clips[1], 1, 'Encode' + _sfx[1])", script)
            self.assertIn('and (False or "sdr" in _kinds)', script)
            self.assertIn("_label(clips[0], 'Source' + _sfx[0], _raw[0])", script)
            self.assertIn("_label(clips[1], 'Encode' + _sfx[1], _raw[1])", script)

    def test_vpy_source_and_posix_plugin_paths_are_generated_safely(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            vpy_source = str(root / "bake.vpy")
            infos = [
                make_info(vpy_source, 3840, 2160, is_vpy=True),
                make_info(str(root / "encode.mkv"), 1920, 1080),
            ]
            script, _geometry, _tools = self._script_and_tools(
                root, infos=infos, use_bestsource=[False, False], interleave=False
            )
            compile(script, "compare.vpy", "exec")
            self.assertIn(f"run_path(str(Path({vpy_source!r})))", script)
            self.assertIn('_g0["c"] if "c" in _g0 else vs.get_output(0)', script)
            self.assertIn("isinstance(c0, tuple)", script)
            self.assertNotIn("c0 = core.bs.VideoSource", script)
            self.assertNotIn("c0 = core.ffms2.Source", script)
            self.assertNotIn("C:\\Windows", script)
            self.assertNotIn("C:\\\\Windows", script)
            self.assertNotIn(".dll", script.lower())
            self.assertIn(".so", script)
            self.assertIn("str(Path(", script)

    def test_fonts_follow_cross_platform_lookup(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bold = touch(root / "DejaVuSans-Bold.ttf")
            regular = touch(root / "DejaVuSans.ttf")
            self.assertEqual(ct.find_fonts([root]), (str(bold), str(regular)))
            self.assertEqual(ct.find_fonts([root / "missing"]), ("", ""))
        # Default lookup must not produce a C:\Windows path on non-Windows hosts.
        bold_default, regular_default = ct.find_fonts()
        if os.name != "nt":
            self.assertNotIn("C:/Windows", bold_default)
            self.assertNotIn("C:\\Windows", bold_default)
            self.assertNotIn("C:/Windows", regular_default)
            self.assertNotIn("C:\\Windows", regular_default)

    def test_executed_script_verifies_offsets_uniform_fps_and_tab_indices(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            first_path = str(root / "first.mkv")
            second_path = str(root / "second.mkv")
            infos = [
                make_info(first_path, 1920, 1038, fps="30000/1001", offset=3),
                make_info(second_path, 1920, 1036, fps="25/1", offset=-2, duration=119.9),
            ]
            script, _geometry, _tools = self._script_and_tools(
                root, infos=infos, use_bestsource=[False, True], interleave=True
            )
            registry = {
                first_path: FakeClip(1920, 1038, 100, fps_num=25, fps_den=1),
                second_path: FakeClip(1920, 1036, 90, fps_num=25, fps_den=1),
            }
            outputs = run_generated_script(script, registry)
            self.assertEqual([item["index"] for item in outputs], [0, 1, 2])
            self.assertEqual([item["name"] for item in outputs], ["COMPARE", "Source", "Encode"])
            compare_clip, source_clip, encode_clip = (item["clip"] for item in outputs)
            # first: 100 - 3 = 97 frames; second: 90 + 2 = 92 frames -> min = 92,
            # then the final script trims every clip to 92; interleave = 184.
            self.assertEqual(compare_clip.num_frames, 184)
            self.assertEqual(source_clip.num_frames, 92)
            self.assertEqual(encode_clip.num_frames, 92)
            for clip in (source_clip, encode_clip):
                self.assertEqual((clip.width, clip.height), (1920, 1036))
                self.assertEqual((clip.fps_num, clip.fps_den), (30000, 1001))
            self.assertIn(("slice", 3, 100), source_clip.ops)
            self.assertIn(("blank", 2), encode_clip.ops)
            self.assertTrue(any(op[0] == "concat" for op in encode_clip.ops))
            self.assertIn(("slice", 0, 92), source_clip.ops)
            self.assertIn(("slice", 0, 92), encode_clip.ops)

    def test_executed_script_without_interleave_uses_zero_based_tabs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            paths = [str(root / "one.mkv"), str(root / "two.mkv")]
            infos = [make_info(paths[0]), make_info(paths[1])]
            script, _geometry, _tools = self._script_and_tools(
                root, infos=infos, use_bestsource=[False, False], interleave=False
            )
            outputs = run_generated_script(
                script,
                {
                    paths[0]: FakeClip(1920, 1080, 30),
                    paths[1]: FakeClip(1920, 1080, 30),
                },
            )
            self.assertEqual([item["index"] for item in outputs], [0, 1])
            self.assertEqual([item["name"] for item in outputs], ["Source", "Encode"])
            self.assertEqual([item["clip"].num_frames for item in outputs], [30, 30])

    def test_hdr_is_detected_before_the_blank_pad_of_a_negative_offset(self) -> None:
        # Shanghai Blues: the 2nd and 3rd sources start with a black pad (-296, -33 frames).
        # The pad has no _Transfer; HDR must be read before it, on the source clip.
        hdr = {"_Transfer": 16, "_Matrix": 9, "_Primaries": 9}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            paths = [str(root / "first.mkv"), str(root / "second.mkv")]
            infos = [
                make_info(paths[0], 1920, 1038, offset=0),
                make_info(paths[1], 1920, 1036, offset=-2),
            ]
            registry = {
                paths[0]: FakeClip(1920, 1038, 30, props=hdr),
                paths[1]: FakeClip(1920, 1036, 30, props=hdr),
            }
            for no_tonemap, names in (
                (False, ["Source (tonemapped)", "Encode (tonemapped)"]),
                (True, ["Source", "Encode"]),
            ):
                with self.subTest(no_tonemap=no_tonemap):
                    script, _geometry, _tools = self._script_and_tools(
                        root,
                        infos=infos,
                        use_bestsource=[False, False],
                        interleave=False,
                        no_labels=True,
                        no_tonemap=no_tonemap,
                    )
                    outputs = run_generated_script(script, registry)
                    self.assertEqual([item["name"] for item in outputs], names)


class ToolDiscoveryTests(unittest.TestCase):
    def test_tool_paths_json_relative_paths_and_explicit_overrides(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            files = {
                "vspy": "bin/vspy",
                "ffprobe": "bin/ffprobe",
                "vsview": "bin/vsview",
                "vsplugins_dir": "plugins",
                "bestsource": "plugins/libbestsource.so",
                "placebo": "plugins/libvs_placebo.so",
                "ffms2": "plugins/ffms2/libffms2.so",
                "ffmsindex": "plugins/ffmsindex",
            }
            config = {key: value for key, value in files.items() if key != "vsplugins_dir"}
            config["vsplugins_dir"] = "plugins"
            for relative in files.values():
                if relative == "plugins":
                    continue
                touch(root / relative)
            (root / "tool_paths.json").write_text(json.dumps(config), encoding="utf-8")
            tools = ct.discover_tools(root, {}, which=lambda _name: None, python_has_vs=False)
            self.assertEqual(tools.vspy, root / "bin" / "vspy")
            self.assertEqual(tools.ffprobe, root / "bin" / "ffprobe")
            self.assertEqual(tools.vsview, root / "bin" / "vsview")
            self.assertEqual(tools.plugins_dir, root / "plugins")
            self.assertEqual(tools.bestsource, root / "plugins" / "libbestsource.so")
            self.assertEqual(tools.placebo, root / "plugins" / "libvs_placebo.so")
            self.assertEqual(tools.ffms2, root / "plugins" / "ffms2" / "libffms2.so")
            self.assertEqual(tools.ffmsindex, root / "plugins" / "ffmsindex")

            explicit = ct.discover_tools(
                root,
                {"vspy": str(root / "custom" / "vspy"), "vsview": str(root / "custom" / "vsview")},
                which=lambda _name: None,
                python_has_vs=False,
            )
            self.assertEqual(explicit.vspy, root / "custom" / "vspy")
            self.assertEqual(explicit.vsview, root / "custom" / "vsview")
            self.assertEqual(explicit.bestsource, root / "plugins" / "libbestsource.so")

    def test_plugin_discovery_uses_platform_suffix_and_no_windows_assets_on_linux(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            suffix = ct.plugin_suffix()
            plugins = root / "vsplugins"
            for name in ("bestsource.dll", "libbestsource.so", "libbestsource.dll", "bestsource.so"):
                touch(plugins / name)
            for name in ("libvs_placebo.dll", "libvs_placebo.so"):
                touch(plugins / name)
            for name in ("ffms2.dll", "libffms2.so"):
                touch(plugins / "ffms2" / name)
            touch(plugins / "ffms2" / ("ffmsindex.exe" if os.name == "nt" else "ffmsindex"))
            tools = ct.discover_tools(root, {}, which=lambda _name: None, python_has_vs=False)
            self.assertEqual(tools.bestsource.suffix.lower(), suffix)
            self.assertEqual(tools.placebo.suffix.lower(), suffix)
            self.assertEqual(tools.ffms2.suffix.lower(), suffix)
            if os.name == "nt":
                self.assertEqual(tools.bestsource.name, "bestsource.dll")
                self.assertEqual(tools.ffms2.name, "ffms2.dll")
                self.assertEqual(tools.ffmsindex.name, "ffmsindex.exe")
            else:
                self.assertEqual(tools.bestsource.name, "libbestsource.so")
                self.assertEqual(tools.ffms2.name, "libffms2.so")
                self.assertEqual(tools.ffmsindex.name, "ffmsindex")
                self.assertNotIn(".dll", str(tools.bestsource))

    def test_tool_paths_json_with_a_bom_and_other_letters(self) -> None:
        for encoding in ("utf-8", "utf-8-sig"):
            with tempfile.TemporaryDirectory(prefix="enkode-Unelte-ăîșț-") as tmp:
                root = Path(tmp).resolve()
                vsview = touch(root / "火柴" / "vsview.exe")
                (root / "tool_paths.json").write_text(
                    json.dumps({"vsview": str(vsview)}, ensure_ascii=False), encoding=encoding)
                self.assertEqual(ct.discover_tools(root, {}, which=lambda _name: None).vsview, vsview)

    def test_a_dev_checkout_uses_the_plugins_and_ffprobe_of_the_live_folder(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            dev, live = root / "_tools_dev", root / "_tools"
            touch(dev / "film.py")
            plugin = touch(live / "vsplugins" / ct.plugin_names("placebo")[0])
            ffprobe = touch(live / "audio" / ("ffprobe.exe" if os.name == "nt" else "ffprobe"))
            tools = ct.discover_tools(dev, {}, which=lambda _name: None)
            self.assertEqual((tools.placebo, tools.ffprobe), (plugin, ffprobe))
            own = touch(dev / "vsplugins" / ct.plugin_names("placebo")[0])
            self.assertEqual(ct.discover_tools(dev, {}, which=lambda _name: None).placebo, own)

    def test_missing_tool_paths_json_is_ignored(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "tool_paths.json").write_text("{not json", encoding="utf-8")
            self.assertEqual(ct.load_tool_paths(root), {})

    def test_bare_config_tool_names_resolve_through_which(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ffprobe = touch(root / "path-bin" / "my-ffprobe")
            vsview = touch(root / "path-bin" / "my-vsview")
            (root / "tool_paths.json").write_text(
                json.dumps({"ffprobe": "ffprobe-cmd", "vsview": "vsview-cmd"}), encoding="utf-8"
            )
            names = {"ffprobe-cmd": str(ffprobe), "vsview-cmd": str(vsview)}
            tools = ct.discover_tools(
                root, {}, which=lambda name: names.get(name), python_has_vs=False
            )
            self.assertEqual(tools.ffprobe, ffprobe)
            self.assertEqual(tools.vsview, vsview)

    def test_configured_python_is_used_as_vspy_when_vspy_key_is_absent(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            configured_python = touch(root / "custom-env" / "bin" / "python")
            (root / "tool_paths.json").write_text(
                json.dumps({"python": str(configured_python)}), encoding="utf-8"
            )
            tools = ct.discover_tools(root, {}, which=lambda _name: None, python_has_vs=False)
            self.assertEqual(tools.vspy, configured_python)


class ProbeTests(unittest.TestCase):
    def test_ffprobe_payload_uses_first_video_stream_and_duration(self) -> None:
        payload = {
            "streams": [
                {"width": 1920, "height": 1038, "r_frame_rate": "24000/1001"},
                {"width": 1920, "height": 1038, "r_frame_rate": "25/1"},
            ],
            "format": {"duration": "3600.5"},
        }
        self.assertEqual(ct.parse_ffprobe_payload(payload), (1920, 1038, "24000/1001", 3600.5))
        with self.assertRaises(ct.CompareError):
            ct.parse_ffprobe_payload({"streams": [], "format": {"duration": "1"}})
        with self.assertRaises(ct.CompareError):
            ct.parse_ffprobe_payload({"streams": [{"width": 0, "height": 1080}]})

    def test_a_rate_that_counts_fields_becomes_the_frame_rate(self) -> None:
        def probed(rate: str, order: str | None) -> str:
            stream = {"width": 1920, "height": 1080, "r_frame_rate": rate, "field_order": order}
            return ct.parse_ffprobe_payload({"streams": [stream], "format": {"duration": "60"}})[2]

        for rate, order, expected in (
            ("19001/317", "tt", "30000/1001"),
            ("60000/1001", "bb", "30000/1001"),
            ("50/1", "tb", "25/1"),
            ("60/1", "bt", "30/1"),
            ("30000/1001", "tt", "30000/1001"),
            ("25/1", "tt", "25/1"),
            ("50/1", "progressive", "50/1"),
            ("60000/1001", None, "60000/1001"),
            ("60000/1001", "unknown", "60000/1001"),
        ):
            with self.subTest(rate=rate, order=order):
                self.assertEqual(probed(rate, order), expected)

    def test_ffprobe_is_asked_for_the_field_order(self) -> None:
        answer = json.dumps({"streams": [{"width": 1920, "height": 1080, "r_frame_rate": "19001/317", "field_order": "tt"}],
                             "format": {"duration": "4661.4"}})
        done = subprocess.CompletedProcess(args=[], returncode=0, stdout=answer, stderr="")
        with mock.patch.object(ct, "_run_process", return_value=done) as run:
            _w, _h, fps, duration = ct.probe_media(Path("south.m2ts"), Path("ffprobe"))
        self.assertIn("field_order", " ".join(run.call_args.args[0]))
        # South of the Border: the encode has the same frames, one for one ...
        source = make_info("south.m2ts", fps=fps, duration=duration)
        self.assertEqual(ct.frame_speed(make_info("mine.mkv", fps="30000/1001", duration=duration), source), 1.0)
        # ... a TIVTC encode has 4 of 5, and the index has frames, not fields
        self.assertAlmostEqual(ct.frame_speed(make_info("film.mkv", fps="24000/1001", duration=duration), source), 0.8)
        self.assertAlmostEqual(ct.ffms2_expected_frames(fps, duration), duration * 30000 / 1001, delta=1)

    def test_vpy_probe_uses_vspy_and_reports_missing_vapoursynth_clearly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            vspy = touch(root / "python-vs")
            script = touch(root / "source.vpy", "c = None\n")
            error = subprocess.CompletedProcess(
                args=[],
                returncode=0,
                stdout="ERROR\tVapourSynth is not importable in this interpreter: No module named 'vapoursynth'\n",
                stderr="",
            )
            with mock.patch.object(ct, "_run_process", return_value=error) as run:
                with self.assertRaises(ct.CompareError) as caught:
                    ct.probe_vpy(script, vspy)
            message = str(caught.exception)
            self.assertIn("VapourSynth could not probe", message)
            self.assertIn("--vspy", message)
            command = run.call_args.args[0]
            self.assertEqual(command[:3], [str(vspy), "-c", ct._VPY_PROBE_CODE])
            self.assertEqual(command[3], str(script))
            self.assertNotIn("vspipe", " ".join(command).lower())

    def test_vpy_probe_parses_result_json_without_importing_vapoursynth_locally(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            vspy = touch(root / "python-vs")
            script = touch(root / "source.vpy", "c = None\n")
            ok = subprocess.CompletedProcess(
                args=[],
                returncode=0,
                stdout='RESULT\t{"width": 3840, "height": 2160, "frames": 1440}\n',
                stderr="",
            )
            with mock.patch.object(ct, "_run_process", return_value=ok):
                self.assertEqual(ct.probe_vpy(script, vspy), (3840, 2160, 1440))

    def test_ffms_markers_and_expected_frames(self) -> None:
        self.assertEqual(ct._parse_frames_output("noise\nFRAMES\t120\n", "", 0), (120, ""))
        got, detail = ct._parse_frames_output("ERROR\tsource failed\n", "", 0)
        self.assertIsNone(got)
        self.assertEqual(detail, "source failed")
        self.assertEqual(ct.ffms2_expected_frames("24000/1001", 100.0), 2397)
        self.assertEqual(ct.ffms2_expected_frames("variable", 100.0), 0)


class OutputTests(unittest.TestCase):
    """What the app reads while the tool runs, and how VSView is started."""

    def test_the_progress_of_ffmsindex_reaches_the_log(self) -> None:
        code = ("import sys; sys.path.insert(0, sys.argv[1]); import compare_tool as ct; from pathlib import Path\n"
                "ct._run_ffmsindex(Path(sys.argv[2]), Path('a.mkv'), Path('a.ffindex'))")
        with tempfile.TemporaryDirectory() as tmp:
            if os.name == "nt":
                tool = touch(Path(tmp) / "ffmsindex.cmd", "@echo Indexing, please wait... 40%%\r\n")
            else:
                tool = touch(Path(tmp) / "ffmsindex", "#!/bin/sh\necho 'Indexing, please wait... 40%'\n")
                tool.chmod(0o755)
            done = subprocess.run([sys.executable, "-B", "-c", code, str(ROOT), str(tool)], capture_output=True, text=True)
        self.assertIn("Indexing, please wait... 40%", done.stdout, done.stderr)

    def test_every_line_is_written_at_once(self) -> None:
        # The app follows the log; Python keeps up to 8 KB back when it does not write to a console.
        code = ("import os, sys; sys.path.insert(0, sys.argv[1]); import compare_tool as ct\n"
                "ct.prepare_output(); print('  preparing BestSource index (may take a while): a.mkv'); os._exit(0)")
        done = subprocess.run([sys.executable, "-B", "-c", code, str(ROOT)], capture_output=True, text=True)
        self.assertIn("preparing BestSource index", done.stdout)

    @unittest.skipUnless(os.name == "nt", "Windows console")
    def test_vsview_starts_without_a_black_window(self) -> None:
        with mock.patch.object(ct.subprocess, "Popen") as popen, contextlib.redirect_stdout(io.StringIO()):
            self.assertTrue(ct.launch_vsview(Path("vsview.exe"), Path("compare.vpy")))
        self.assertEqual(popen.call_args.kwargs["creationflags"],
                         subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP)


class SourcePreparationTests(unittest.TestCase):
    def test_ffms2_valid_file_stays_on_ffms2_and_mismatch_falls_back_to_bestsource(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            good = touch(root / "good.mkv")
            bad = touch(root / "bad.mkv")
            infos = [
                make_info(str(good), duration=10.02, fps="24000/1001"),
                make_info(str(bad), duration=10.0, fps="24000/1001"),
            ]
            tools = fake_tools(root)
            messages: list[str] = []

            def fake_probe(_vspy: Path, _ffms2: Path, path: Path, _index: Path) -> tuple[int, str]:
                return (238, "") if path.name == "good.mkv" else (236, "")

            with (
                mock.patch.object(ct, "ffms_probe_frames", side_effect=fake_probe),
                mock.patch.object(ct, "_run_ffmsindex") as run_index,
                mock.patch.object(ct, "counted_frames", return_value=0),
                mock.patch.object(ct.indexing, "index_path", side_effect=lambda p: root / (Path(p).name + ".ffindex")),
                mock.patch.object(ct, "bestsource_preindex_frames", return_value=(239, "")),
            ):
                use_bestsource = ct.prepare_sources(infos, tools, echo=messages.append)

            self.assertEqual(use_bestsource, [False, True])
            # good: index once; bad: two failed attempts, each rebuilding the index.
            self.assertEqual(run_index.call_count, 3)
            self.assertTrue(any("using BestSource fallback: bad.mkv" in line for line in messages))
            self.assertTrue(any("FFMS2 index mismatch (236 frames vs 239 expected)" in line for line in messages))

    def test_the_count_of_the_file_comes_before_its_length(self) -> None:
        """The same rule as the encode: a hundred lost frames of a film would shift every later screenshot."""
        def said(tags, by_length):
            done = subprocess.CompletedProcess([], 0, json.dumps({"streams": [{"tags": tags}]}), "")
            with mock.patch.object(ct, "_run_process", return_value=done):
                return ct.counted_frames(Path("a.mkv"), Path("ffprobe"), by_length)
        self.assertEqual(said({"NUMBER_OF_FRAMES-eng": "170000"}, 171000), 170000)
        self.assertEqual(said({"NUMBER_OF_FRAMES": "340000"}, 170000), 170000)
        self.assertEqual(said({}, 170000), 0)
        self.assertTrue(ct.indexing.sees_whole_film(170001, 170000, True))
        self.assertFalse(ct.indexing.sees_whole_film(169900, 170000, True))

    def test_missing_bestsource_fallback_is_a_clear_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            info = make_info(str(touch(root / "film.mkv")))
            tools = replace(fake_tools(root), ffms2=None, ffmsindex=None, bestsource=None)
            with self.assertRaises(ct.CompareError) as caught:
                ct.prepare_sources([info], tools, echo=lambda _line: None)
            self.assertIn("BestSource fallback is required", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
