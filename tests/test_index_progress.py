"""The index of the source: a bar, a file for the app, and the reason when it is made again."""

from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import core, hdr, indexing, paths, vpy  # noqa: E402


class Index(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="enkode-index-")
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)

    def test_progress_is_shown_and_the_file_goes_away(self) -> None:
        out = io.StringIO()
        with contextlib.redirect_stdout(out), vpy.IndexProgress(self.d, None) as index:
            index.update(0)
            index.update(41)
            self.assertEqual(json.loads((self.d / "prepare.json").read_text())["percent"], 41)
        self.assertIn("Indexing source [", out.getvalue())
        self.assertIn("41.0%", out.getvalue())
        self.assertFalse((self.d / "prepare.json").exists())

    def test_every_step_before_the_encoder_has_its_own_line(self) -> None:
        now = [1000.0]
        with mock.patch.object(core.time, "time", lambda: now[0]):
            with core.PrepareStep(self.d, "layers", "Splitting the Dolby Vision layers") as step:
                now[0] += 10
                step.update(250, 1000)
                self.assertEqual(json.loads((self.d / "prepare.json").read_text()), {"kind": "layers", "percent": 25.0, "seconds_left": 30})
                step.update(900, 1000)          # within the same second: not written
                self.assertEqual(json.loads((self.d / "prepare.json").read_text())["percent"], 25.0)
            self.assertFalse((self.d / "prepare.json").exists())
            with contextlib.suppress(SystemExit), core.PrepareStep(self.d, "cll", "Measuring the light levels") as step:
                now[0] += 10
                step.update(1, 2, 15.5)
                raise SystemExit(1)
        self.assertFalse((self.d / "prepare.json").exists())
        layers, cll = (self.d / "prepare.log").read_text("utf-8").splitlines()
        self.assertRegex(layers, r"^Splitting the Dolby Vision layers \[#+\] .*100")
        self.assertRegex(cll, r"^Measuring the light levels \[#+-+\] .*50")

    def test_the_frames_ffmpeg_has_read(self) -> None:
        log = self.d / "p.txt"
        self.assertEqual(hdr._frames_read(log), 0)
        log.write_text("frame=12\nfps=1\nframe=  340\nprogress=continue\n")
        self.assertEqual(hdr._frames_read(log), 340)

    def test_the_reason_for_a_new_index_is_said(self) -> None:
        old, new = (b"a" * 20, 5), (b"b" * 20, 5)
        for states, said in (((old, new), "another version"), ((old, (b"a" * 20, 6)), "another size"),
                             ((old, old), "could not be read")):
            out = io.StringIO()
            with mock.patch.object(vpy, "_index_state", side_effect=states), contextlib.redirect_stdout(out):
                with vpy.IndexProgress(self.d, "x.mkv") as index:
                    index.update(0)
            self.assertIn(said, out.getvalue())

    def test_clip_info_passes_the_percentage_on(self) -> None:
        child = self.d / "child.py"
        child.write_text("print('#index 0'); print('#index 57'); print('{\"frames\": 7}')", encoding="utf-8")
        seen = []
        with mock.patch.object(paths, "VSPY", sys.executable), mock.patch.object(paths, "ENTRY", child):
            self.assertEqual(vpy.clip_info("x.vpy", on_index=seen.append), {"frames": 7})
        self.assertEqual(seen, [0, 57])


class Ffms2(unittest.TestCase):
    """New films open their source with FFMS2; films made before keep BestSource."""

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="enkode-ffms2-")
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        for name in ("ffms2.dll", "ffmsindex.exe", "src.mkv"):
            (self.d / name).write_bytes(b"x")
        for target, name, value in ((paths, "FFMS2", self.d / "ffms2.dll"), (paths, "FFMSINDEX", self.d / "ffmsindex.exe")):
            patcher = mock.patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        env = mock.patch.dict(os.environ, {"LOCALAPPDATA": str(self.d)})
        env.start()
        self.addCleanup(env.stop)

    def inf(self, codec="h264", order="progressive", dv=None):
        return {"vcodec": codec, "dv_profile": dv, "raw": {"streams": [{"codec_type": "video", "field_order": order}]}}

    def test_only_progressive_h264_and_hevc(self) -> None:
        self.assertTrue(indexing.suits(self.inf()) and indexing.suits(self.inf("hevc", dv=8)))
        for inf in (self.inf("vc1"), self.inf("mpeg2video"), self.inf(order="tt"), self.inf("hevc", dv=7)):
            self.assertFalse(indexing.suits(inf))

    def test_a_film_keeps_the_filter_it_was_made_with(self) -> None:
        v = {"crop": [0, 0, 0, 0], "width": 1920, "height": 1080, "crf": 19, "filters": {}}
        film = {"source": str(self.d / "src.mkv"), "codec": "x264", "video": v, "info": {"width": 1920, "height": 1080}}
        self.assertIn("core.bs.VideoSource(SRC)", vpy.build_vpy(film))
        v["indexer"] = "ffms2"
        text = vpy.build_vpy(film)
        self.assertIn("core.ffms2.Source(SRC, cachefile=", text)
        self.assertNotIn("bs.VideoSource", text)
        self.assertIn("bs.VideoSource(p)", vpy.build_vpy(film, src=["a.mkv", "b.mkv"], scene_frames=250))
        v["filters"] = {"deinterlace": "bwdif"}
        self.assertFalse(indexing.uses_ffms2(film))

    def test_an_index_next_to_the_file_is_taken_over(self) -> None:
        """Until 0.12 comparisons left it there; making it again would read the whole disc."""
        src, old = self.d / "src.mkv", self.d / "src.mkv.ffindex"
        src.write_bytes(b"film")
        old.write_bytes(b"index")
        now = src.stat().st_mtime
        os.utime(old, (now + 5, now + 5))
        with mock.patch.dict(os.environ, {"LOCALAPPDATA": str(self.d / "appdata")}), \
                mock.patch.object(indexing.subprocess, "Popen", side_effect=AssertionError("read the film again")):
            self.assertTrue(indexing.prepare(src))
            self.assertEqual(indexing.index_path(src).read_bytes(), b"index")
            indexing.index_path(src).unlink()
            os.utime(old, (now - 5, now - 5))       # of an earlier version of the file
            self.assertFalse(indexing.adopt(src))

    def test_the_index_is_made_while_the_layer_is_read(self) -> None:
        src, order = self.d / "src.mkv", []
        src.write_bytes(b"film")
        with mock.patch.dict(os.environ, {"LOCALAPPDATA": str(self.d / "appdata")}), mock.patch.object(indexing.paths, "FFMS2", src), \
                mock.patch.object(indexing.paths, "FFMSINDEX", src), \
                mock.patch.object(indexing, "prepare", side_effect=lambda s: (time.sleep(0.2), order.append("index"))):
            with indexing.meanwhile(src):
                order.append("layer")
        self.assertEqual(order, ["layer", "index"])

    def test_an_index_is_made_once(self) -> None:
        child = self.d / "child.py"
        child.write_text("import sys; print('Indexing, please wait... 40%', end='\\r'); open(sys.argv[3], 'wb').write(b'index')",
                         encoding="utf-8")
        real, runs, seen = indexing.subprocess.Popen, [], []

        def fake(cmd, **kw):
            runs.append(cmd)
            return real([sys.executable, str(child), *cmd[1:]], **kw)

        with mock.patch.object(indexing.subprocess, "Popen", side_effect=fake):
            self.assertTrue(indexing.prepare(self.d / "src.mkv", seen.append))
            self.assertTrue(indexing.prepare(self.d / "src.mkv", seen.append))
        self.assertEqual((len(runs), seen), (1, [40]))
        self.assertEqual([p.suffix for p in (self.d / "enkode-index").iterdir()], [".ffindex"])


if __name__ == "__main__":
    unittest.main()
