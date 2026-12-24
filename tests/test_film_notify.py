"""film_notify: progress and stall alerts come from the logs the encoder really writes."""

from __future__ import annotations

import contextlib
import io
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
        self.assertEqual(film_notify.progress(self.d, 0), (11409, 22.69, 14829.0, "x264"))
        self.log("x265.log", X265.format(frame=500), age=-5)
        self.assertEqual(film_notify.progress(self.d, 0), (500, 5.5, 9000.1, "x265"))

    def test_newest_log_wins_and_old_logs_are_ignored(self) -> None:
        self.log("x264.log", X264.format(pct=99, frame=105000), age=5000)
        self.log("x264.pass1.log", X264.format(pct=20, frame=21000))
        now = (self.d / "x264.pass1.log").stat().st_mtime
        self.assertEqual(film_notify.progress(self.d, now - 60)[0::3], (21000, "x264 pass 1"))
        self.assertIsNone(film_notify.progress(self.d, now + 60))

    def test_y4m_fallback_log_still_works(self) -> None:
        self.log("x264.vspipe.log", "Frame: 300/1000 (25.5 fps)\r")
        self.assertEqual(film_notify.progress(self.d, 0), (300, 25.5, None, "x264"))

    def run_main(self, frames):
        """main() with a fake clock: one frame number (or None = no change) per check, then film.py exits."""
        (self.d / "film.json").write_text('{"info": {"frames": 106026}}', encoding="utf-8")
        clock = [1_900_000_000.0]
        steps = iter(frames)
        state = {"alive": True}
        pushes = []

        def sleep(seconds):
            clock[0] += seconds
            value = next(steps, "end")
            if value == "end":
                state["alive"] = False
            elif value is not None:
                self.log("x264.log", X264.format(pct=1, frame=value))
                os.utime(self.d / "x264.log", (clock[0], clock[0]))

        with (
            mock.patch.object(sys, "argv", ["film_notify.py", "--dir", str(self.d), "--pid", "7", "--every", "60",
                                            "--stall", "3"]),
            mock.patch.object(film_notify, "push", side_effect=lambda title, *a, **k: pushes.append(title)),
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


if __name__ == "__main__":
    unittest.main()
