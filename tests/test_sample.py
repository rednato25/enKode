"""The sample of film test: its scenes, its size, the source bitrate and the progress of a run."""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import jobs_queue, paths, quality, state, vpy

CFG = {"name": "A.2001.1080p.BluRay.x264-Clear", "codec": "x264", "source": "F:\\a.mkv", "audio": [],
       "info": {"width": 1920, "height": 1080, "fps": "24/1", "frames": 100_000},
       "video": {"crop": [0, 0, 0, 0], "width": 1920, "height": 1080, "crf": 18}}


class SampleCase(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="enkode-sample-")
        self.addCleanup(tmp.cleanup)
        self.tdir = Path(tmp.name)
        self.cuts = []
        stats = [{"t": t, "mean": mean, "hf": hf} for t, mean, hf in
                 [(100 + 40 * i, 90.0, 5.0) for i in range(20)] + [(1500, 15.0, 4.0), (2000, 230.0, 4.0), (2500, 80.0, 30.0), (3000, 80.0, 0.1)]]
        for name, value in (("run", self.cut), ("sample_probe", lambda *a, **k: stats)):
            patcher = mock.patch.object(quality, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def cut(self, cmd, **_):
        self.cuts.append(cmd)
        Path(cmd[-1]).write_bytes(b"x" * 1000)
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    def make(self, **kw):
        with contextlib.redirect_stdout(io.StringIO()):
            return quality.make_sample(CFG, self.tdir, **kw)


class Scenes(SampleCase):
    def test_scenes_stay_separate_files_and_the_special_ones_are_named(self) -> None:
        files = self.make()
        info = quality.sample_info(self.tdir)
        self.assertEqual((len(files), info["scenes"], info["frames"], info["joined"]), (30, 30, 7500, False))
        self.assertEqual(sorted(info["kinds"]), ["bright", "dark", "detail/grain", "flat (easy, banding risk)"])
        self.assertEqual(files, quality.sample_files(self.tdir))
        self.assertFalse(any("concat" in cmd for cmd in self.cuts))
        self.assertEqual(list(self.tdir.glob("_*")), [])

    def test_the_script_joins_exactly_the_wanted_frames_after_decoding(self) -> None:
        self.make()
        script = quality.sample_vpy(CFG, self.tdir)
        self.assertIn("[:250] for p in SRC]", script)
        self.assertIn("fpsnum=24, fpsden=1", script)
        self.assertEqual(script.count("sample_"), 30)
        self.assertNotIn("Splice", vpy.build_vpy(CFG))

    def test_the_credits_stay_out(self) -> None:
        self.make()
        frames = [x["frame"] for x in json.loads((self.tdir / quality.SAMPLE_JSON).read_text(encoding="utf-8"))["items"]]
        self.assertEqual((min(frames), max(frames) + 250), (1000, 93_000))

    def test_the_source_tab_is_deinterlaced_like_the_tests(self) -> None:
        self.assertNotIn("tivtc", vpy.build_sample_source(CFG, ["a.mkv"], 250, None))
        for method, call in (("tivtc", "TDecimate"), ("qtgmc", "QTGMC")):
            cfg = dict(CFG, video=dict(CFG["video"], filters={"deinterlace": {"method": method, "tff": True}}))
            script = vpy.build_sample_source(cfg, ["a.mkv"], 250, None)
            compile(script, "sample_source.vpy", "exec")
            self.assertIn(call, script)

    def test_an_existing_sample_is_kept_unless_another_size_is_asked_for(self) -> None:
        self.make()
        key, cuts = quality.sample_info(self.tdir)["key"], len(self.cuts)
        self.make()
        self.make(chunks=30)
        self.assertEqual(len(self.cuts), cuts)
        files = self.make(chunks=50)
        self.assertGreater(len(files), 45)
        self.assertEqual(len(list(self.tdir.glob("sample_*.mkv"))), len(files))
        cuts = len(self.cuts)
        self.make(chunks=50)
        self.assertEqual(len(self.cuts), cuts)
        self.assertNotEqual(quality.sample_info(self.tdir)["key"], key)
        self.make()     # no size given: the one the film has
        self.assertEqual(quality.sample_info(self.tdir)["asked"], 50)

    def test_a_joined_sample_from_before_is_still_used_and_replaced_on_request(self) -> None:
        old = self.tdir / "sample_src.mkv"
        old.write_bytes(b"old")
        (self.tdir / "esantion.txt").write_text(" 1. equal    frame    1000  (0:41)\n 2. dark    frame    2000  (1:23)\n", encoding="utf-8")
        self.assertEqual(self.make(), [old])
        self.assertEqual(self.make(chunks=30), [old])
        info = quality.sample_info(self.tdir)
        self.assertEqual((info["joined"], info["key"], info["kinds"]), (True, None, ["dark"]))
        self.assertNotIn("Splice", quality.sample_vpy(CFG, self.tdir))
        self.make(force=True)
        self.assertFalse(old.exists())
        self.assertFalse(quality.sample_info(self.tdir)["joined"])

    def test_the_old_sample_survives_a_cut_that_fails(self) -> None:
        before = self.make()
        with mock.patch.object(quality, "run", side_effect=SystemExit(1)), self.assertRaises(SystemExit):
            self.make(chunks=50)
        self.assertEqual(quality.sample_files(self.tdir), before)


class SourceBitrate(SampleCase):
    def test_the_track_counts_not_the_size_of_the_sample(self) -> None:
        with mock.patch.object(quality, "source_video_kbps", return_value=29986.5):
            self.assertEqual(quality.source_kbps(CFG, self.make()), (29986.5, "track"))

    def test_without_statistics_every_packet_of_the_scenes_counts(self) -> None:
        files = self.make(chunks=5)
        with mock.patch.object(quality, "source_video_kbps", return_value=None), \
                mock.patch.object(quality, "run", return_value=SimpleNamespace(stdout="240\n")):
            kbps, origin = quality.source_kbps(CFG, files)
        self.assertEqual((round(kbps, 3), origin), (0.8, "sample"))     # 1000 bytes in 10 s

    def test_state_reads_a_source_once_and_remembers_it_offline(self) -> None:
        src = self.tdir / "a.mkv"
        src.write_bytes(b"x")
        cfg = dict(CFG, source=str(src))
        with mock.patch.object(paths, "WORKROOT", self.tdir), mock.patch.object(state, "_TRACK_KBPS", None), \
                mock.patch.object(state, "source_video_kbps", return_value=30000.4) as read:
            self.assertEqual([state.track_kbps(cfg), state.track_kbps(cfg)], [30000, 30000])
            src.unlink()
            state._TRACK_KBPS = None
            self.assertEqual(state.track_kbps(cfg), 30000)
            self.assertEqual(read.call_count, 1)


class Progress(SampleCase):
    def read(self):
        return json.loads((self.tdir / "progress.json").read_text(encoding="utf-8"))

    def test_the_time_left_comes_from_this_run(self) -> None:
        now = [1000.0]
        with mock.patch.object(quality.time, "time", lambda: now[0]):
            run = quality.TestProgress(self.tdir, 3)
            self.assertEqual((self.read()["kind"], self.read()["seconds_left"]), ("sample", None))
            now[0] += 40
            run.begin("encode", "crf_17")
            now[0] += 100
            run.frames(1500, 7500, 15.0)
            first = self.read()
            # 400 s left here, VMAF about a quarter of 500 s, and two more of both
            self.assertEqual((first["index"], first["count"], first["fps"], first["seconds_left"]), (1, 3, 15.0, 1775))
            now[0] += 400
            run.begin("vmaf", "crf_17")
            now[0] += 100
            run.begin("encode", "crf_18")
            now[0] += 250
            run.frames(3750, 7500, 15.0)
            second = self.read()
            self.assertEqual(second["seconds_left"], 250 + 100 + 600)
            self.assertGreater(second["percent"], first["percent"])
            now[0] += 250
            run.begin("vmaf", "crf_18")
            now[0] += 100
            run.begin("encode", "crf_19")
            now[0] += 500
            run.begin("vmaf", "crf_19")
            now[0] += 100
            run.begin("encode", "crf_18.5")     # auto needed one more
            self.assertEqual(self.read()["count"], 4)
            self.assertLess(self.read()["percent"], 90)
            run.close()
        self.assertFalse((self.tdir / "progress.json").exists())


class QueuedSample(unittest.TestCase):
    def test_the_size_travels_with_the_queued_tests(self) -> None:
        line = jobs_queue.queue_test_line("E:\\work\\A", "crf", "18,19", (), 60, True)
        _path, spec, error = jobs_queue._queue_parse(line)
        self.assertIsNone(error)
        self.assertEqual((spec["chunks"], spec["resample"]), (60, True))
        self.assertNotIn("chunks", jobs_queue.queue_test_line("E:\\work\\A", "crf", "18"))
        with self.assertRaises(SystemExit), contextlib.redirect_stdout(io.StringIO()):
            jobs_queue.queue_test_line("E:\\work\\A", "crf", "18", (), 2)


if __name__ == "__main__":
    unittest.main()
