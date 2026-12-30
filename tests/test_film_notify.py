"""film_notify: progress and stall alerts come from the logs the encoder really writes, the result from the film's files."""

from __future__ import annotations

import contextlib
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

import film_notify
from engine.config import dump_film

X264 = ("x264 [10.6%] 11215/106026 frames @ 22.67 fps | 14824 kb/s | 0:08:14 [-1:09:42] | 865.9 MB [8186 MB]\r"
        "x264 [{pct}%] {frame}/106026 frames @ 22.69 fps | 14829 kb/s | 0:08:23 [-1:09:31] | 881.2 MB [8189 MB]\r")
X265 = "[10.0%] {frame}/106026 Frames @ 5.50 FPS | 9000.10 kb/s | 0:08:14 [-1:09:42] | 100.0 MB [900 MB]\r"


class Progress(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="enkode-notify-")
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)

    def log(self, name: str, text: str, age: float = 0) -> None:
        p = self.d / name
        p.write_text(text, encoding="utf-8")
        if age:
            stamp = p.stat().st_mtime - age
            os.utime(p, (stamp, stamp))

    def test_reads_x264_and_x265_logs(self) -> None:
        self.log("x264.log", X264.format(pct=10.8, frame=11409))
        self.assertEqual(film_notify.progress(self.d, 0), (11409, 22.69, 14829.0, "x264", 106026))
        self.log("x265.log", X265.format(frame=500), age=-5)
        self.assertEqual(film_notify.progress(self.d, 0), (500, 5.5, 9000.1, "x265", 106026))

    def test_newest_log_wins_and_old_logs_are_ignored(self) -> None:
        self.log("x264.log", X264.format(pct=99, frame=105000), age=5000)
        self.log("x264.pass1.log", X264.format(pct=20, frame=21000))
        now = (self.d / "x264.pass1.log").stat().st_mtime
        self.assertEqual(film_notify.progress(self.d, now - 60)[0:4:3], (21000, "x264 pass 1"))
        self.assertIsNone(film_notify.progress(self.d, now + 60))

    def test_y4m_fallback_log_still_works(self) -> None:
        self.log("x264.vspipe.log", "Frame: 300/1000 (25.5 fps)\r")
        self.assertEqual(film_notify.progress(self.d, 0), (300, 25.5, None, "x264", 1000))

    def run_main(self, frames, finish=None, line=X264, **film):
        """main() with a fake clock: one frame number (or None = no change) per check, then film.py exits.
        finish(write) makes the files film.py leaves behind. The bodies of the pushes are in self.bodies."""
        (self.d / "film.json").write_text(dump_film(dict({"info": {"frames": 106026}}, **film)), encoding="utf-8")
        clock = [1_900_000_000.0]
        steps = iter(frames)
        state = {"alive": True}
        pushes = []
        self.bodies = []

        def write(name, text):
            clock[0] += 1
            (self.d / name).write_text(text if isinstance(text, str) else json.dumps(text), encoding="utf-8")
            os.utime(self.d / name, (clock[0], clock[0]))

        def push(title, body, **_kw):
            pushes.append(title)
            self.bodies.append(body)

        def sleep(seconds):
            clock[0] += seconds
            value = next(steps, "end")
            if value == "end":
                if state["alive"] and finish:
                    finish(write)
                state["alive"] = False
            elif value is not None:
                write("x264.log", line.format(pct=1, frame=value))

        with (
            mock.patch.object(sys, "argv", ["film_notify.py", "--dir", str(self.d), "--pid", "7", "--every", "60",
                                            "--stall", "3"]),
            mock.patch.object(film_notify, "push", side_effect=push),
            mock.patch.object(film_notify, "alive", side_effect=lambda pid: state["alive"]),
            mock.patch.object(film_notify, "low_priority"),
            mock.patch.object(film_notify, "log"),
            mock.patch.object(film_notify.time, "time", side_effect=lambda: clock[0]),
            mock.patch.object(film_notify.time, "sleep", side_effect=sleep),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            film_notify.main()
        return pushes

    def test_x264_encode_sends_percent_and_stall_pushes(self) -> None:
        pushes = self.run_main([1000, 30000, 55000, None, None, None, None, None])
        self.assertTrue(any(": 25%" in x for x in pushes), pushes)
        self.assertTrue(any(": 50%" in x for x in pushes), pushes)
        self.assertEqual(sum("STALLED" in x for x in pushes), 1, pushes)

    def test_a_moving_encode_is_not_stalled(self) -> None:
        self.assertFalse(any("STALLED" in x for x in self.run_main(range(1000, 9000, 1000))))

    # -------------------------------------------------------- the end
    NAME = "Other.Film.2020.1080p.BluRay.x264-Clear"      # not the name of the folder
    ENDED = "encoded 106026 frames, 20.00 fps, 15000.50 kb/s\n"

    def end(self, finish, **film):
        pushes = self.run_main([1000], finish, **dict({"name": self.NAME}, **film))
        return pushes[-1], self.bodies[-1]

    def test_the_final_has_the_name_of_film_json(self) -> None:
        def finish(write):
            write("encode.json", {"finished": "x"})
            write(self.NAME + ".mkv", "final")
            write("final_verify.json", {"final": self.NAME + ".mkv", "ok": True, "errors": 0, "warnings": 2})

        title, body = self.end(finish)
        self.assertEqual(title, "DONE: Other Film 2020")
        self.assertIn(self.NAME + ".mkv", body)
        self.assertIn("2 warnings", body)

    def test_a_final_with_errors_is_a_failure(self) -> None:
        def finish(write):
            write(self.NAME + ".mkv", "final")
            write("final_verify.json", {"final": self.NAME + ".mkv", "ok": False, "errors": 1, "output": "  ERROR no chapters\n"})
            write("last_error.json", {"reason": "the final was written, but the verification found errors"})

        title, body = self.end(finish)
        self.assertEqual(title, "FAILED: Other Film 2020")
        self.assertIn("no chapters", body)

    def test_a_failed_step_after_the_encode_says_why(self) -> None:
        def finish(write):
            write("video.264", "stream")
            write("encode.json", {"finished": "x"})
            write("last_error.json", {"command": "audio", "reason": "deew stopped"})

        title, body = self.end(finish)
        self.assertEqual(title, "FAILED: Other Film 2020")
        self.assertIn("film audio: deew stopped", body)

    def test_an_encode_that_was_killed_is_a_failure(self) -> None:
        title, body = self.end(lambda write: write("encode.json", {"started": "x", "finished": None}))
        self.assertEqual(title, "FAILED: Other Film 2020")
        self.assertIn("before the video was finished", body)

    def test_an_encode_without_mux_is_not_a_failure(self) -> None:
        def finish(write):
            write("encode.json", {"finished": "x"})

        self.assertIn("no mux", self.end(finish)[0])

    def test_an_old_final_and_an_old_error_do_not_count(self) -> None:
        old = 1_800_000_000
        for name, text in ((self.NAME + ".mkv", "old"), ("last_error.json", '{"reason": "old"}'),
                           ("final_verify.json", json.dumps({"final": self.NAME + ".mkv", "ok": True}))):
            (self.d / name).write_text(text, encoding="utf-8")
            os.utime(self.d / name, (old, old))
        title, body = self.end(lambda write: None)
        self.assertTrue(title.startswith("FAILED"), title)
        self.assertNotIn("old", body)

    def test_percent_counts_the_frames_of_the_encode(self) -> None:
        """TIVTC drops one frame in five: 84820 of 106026 source frames are encoded."""
        video = {"filters": {"deinterlace": {"method": "tivtc"}}}
        without_total = "[10.0%] {frame} Frames @ 5.50 FPS | 9000.10 kb/s |\r"
        for line in (X264.replace("106026", "84820"), without_total):
            with self.subTest(line=line):
                (self.d / "x264.log").unlink(missing_ok=True)
                pushes = self.run_main([1000, 43000], line=line, video=video)
                self.assertTrue(any(": 50%" in x for x in pushes), pushes)

    def test_a_deinterlaced_encode_has_no_frame_warning(self) -> None:
        video = {"filters": {"deinterlace": {"method": "tivtc"}}}
        self.run_main([1000], lambda write: write("x264.log", self.ENDED.replace("106026", "84820")), video=video,
                      line=X264.replace("106026", "84820"))
        self.assertFalse(any("WARNING" in x for x in self.bodies), self.bodies)


if __name__ == "__main__":
    unittest.main()
