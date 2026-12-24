"""Queue drain: a pause must not outlive the queue it was meant to hold."""

from __future__ import annotations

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

import film
from engine import jobs_queue, paths


class QueueDrainPause(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="enkode-queue-")
        self.work = Path(self.tmp.name)
        self.queue_txt = self.work / "queue.txt"
        self.pause = self.work / "queue.pause"
        self.films = []
        for name in ("Demo.A.2020.x264", "Demo.B.2020.x264"):
            film_dir = self.work / name
            film_dir.mkdir()
            (film_dir / "film.json").write_text(
                json.dumps({"name": name}), encoding="utf-8"
            )
            self.films.append(film_dir)
        self.queue_txt.write_text(
            "".join(str(path) + "\n" for path in self.films), encoding="utf-8"
        )
        self.args = SimpleNamespace(
            dirs=[],
            steps="encode",
            crf=None,
            preset=None,
            limit=None,
            stop=False,
            hold=False,
            no_start=False,
        )

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def run_queue(self, fake_run, sleep=None):
        with (
            mock.patch.object(paths, "WORKROOT", self.work),
            mock.patch.object(jobs_queue, "QUEUE_TXT", self.queue_txt),
            mock.patch.object(jobs_queue, "QUEUE_PAUSE", self.pause),
            mock.patch.object(jobs_queue, "_queue_others", return_value=[]),
            mock.patch.object(jobs_queue, "_queue_runner_pid", return_value=None),
            mock.patch.object(jobs_queue, "running_jobs", return_value=[]),
            mock.patch.object(jobs_queue, "_queue_label", side_effect=lambda raw: raw),
            mock.patch.object(jobs_queue, "_queue_archive_old", return_value=None),
            mock.patch.object(jobs_queue.subprocess, "run", side_effect=fake_run) as run,
            mock.patch.object(jobs_queue.time, "sleep", side_effect=sleep or (lambda _s: None)) as paused,
        ):
            film.cmd_queue(self.args)
        return run, paused

    def test_pause_set_during_the_last_job_is_cleared_when_the_queue_drains(self) -> None:
        self.queue_txt.write_text(str(self.films[0]) + "\n", encoding="utf-8")

        def fake_run(cmd, *args, **kwargs):
            # "Pause after current job" apasat cat ruleaza ultimul film.
            self.pause.write_text("now", encoding="utf-8")
            return SimpleNamespace(returncode=0)

        run, sleep = self.run_queue(fake_run)

        self.assertEqual(run.call_count, 1)
        sleep.assert_not_called()
        self.assertFalse(self.pause.exists())
        self.assertNotIn(str(self.films[0]), self.queue_txt.read_text(encoding="utf-8"))

    def test_pause_still_holds_the_next_job_until_resume(self) -> None:
        calls = {"sleep": 0}

        def fake_run(cmd, *args, **kwargs):
            if "Demo.A" in " ".join(cmd):
                self.pause.write_text("now", encoding="utf-8")
            return SimpleNamespace(returncode=0)

        def fake_sleep(seconds):
            calls["sleep"] += 1
            self.pause.unlink(missing_ok=True)

        run, sleep = self.run_queue(fake_run, fake_sleep)

        self.assertEqual(run.call_count, 2)
        self.assertEqual(calls["sleep"], 1)
        self.assertFalse(self.pause.exists())

    def test_engine_started_console_runner_does_not_hold_after_the_queue_drains(self) -> None:
        with mock.patch.object(jobs_queue.subprocess, "Popen") as popen:
            film._queue_start_runner("encode")

        cmd = popen.call_args.args[0]
        self.assertIn("queue", cmd)
        self.assertIn("run", cmd)
        self.assertNotIn("--hold", cmd)


if __name__ == "__main__":
    unittest.main()
