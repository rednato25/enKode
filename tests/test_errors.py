"""A command that fails says why: to the queue runner, and in the film folder."""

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

from engine import cli, core, paths


class Failures(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="enkode-errors-")
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name).resolve()
        self.d = self.work / "Demo.2020"
        self.d.mkdir()
        (self.d / "film.json").write_text(json.dumps({"name": "Demo.2020"}), encoding="utf-8")
        self.report = self.work / "report.txt"
        for patcher in (mock.patch.object(paths, "WORKROOT", self.work),
                        mock.patch.dict(os.environ, {"FILM_ERROR_FILE": str(self.report)})):
            patcher.start()
            self.addCleanup(patcher.stop)

    def run_film(self, *argv, code=None, **commands) -> str:
        out = io.StringIO()
        with contextlib.ExitStack() as stack:
            for name, func in commands.items():
                stack.enter_context(mock.patch.object(cli, name, func))
            stack.enter_context(mock.patch.object(sys, "argv", ["film.py", *map(str, argv)]))
            stack.enter_context(contextlib.redirect_stdout(out))
            if code is None:
                cli.main()
            else:
                with self.assertRaises(SystemExit) as caught:
                    cli.main()
                self.assertEqual(caught.exception.code, code)
        return out.getvalue()

    def test_a_crash_gives_one_line_to_the_queue_and_the_traceback_to_the_film_folder(self) -> None:
        def crash(a):
            raise ValueError("bad\nnumber")

        out = self.run_film("audio", "--dir", self.d, code=1, cmd_audio=crash)
        said = self.report.read_text(encoding="utf-8")
        self.assertEqual(len(said.splitlines()), 1)
        self.assertIn("ValueError: bad number", said)
        self.assertIn("film_error.log", said)
        self.assertIn("ERROR: ValueError: bad number", out)
        log = (self.d / "film_error.log").read_text(encoding="utf-8")
        self.assertIn("Traceback (most recent call last)", log)
        self.assertIn("in crash", log)
        self.assertIn("audio", log)

    def test_a_crash_of_the_queue_runner_is_logged_in_the_work_folder(self) -> None:
        def crash(a):
            raise OSError("gone")

        self.run_film("queue", "run", code=1, cmd_queue=crash)
        self.assertIn("OSError: gone", (self.work / "film_error.log").read_text(encoding="utf-8"))

    def test_the_reason_of_a_failed_job_stays_in_the_folder_until_the_next_run(self) -> None:
        def refuse(a):
            core.die("film check: no space")

        self.run_film("encode", "--dir", self.d, code=1, cmd_encode=refuse)
        saved = json.loads((self.d / "last_error.json").read_text(encoding="utf-8"))
        self.assertEqual((saved["command"], saved["code"], saved["reason"]), ("encode", 1, "film check: no space"))
        self.assertFalse((self.d / "film_error.log").exists())      # an ordinary refusal has no traceback
        self.run_film("encode", "--dir", self.d, cmd_encode=lambda a: None)
        self.assertFalse((self.d / "last_error.json").exists())

    def test_the_reason_of_a_step_is_not_replaced_by_the_command_that_ran_it(self) -> None:
        """film encode runs film audio and ends with its exit code, without a reason of its own."""
        def encode(a):
            (self.d / "last_error.json").write_text('{"command": "audio", "reason": "deew stopped"}', encoding="utf-8")
            sys.exit(1)

        self.run_film("encode", "--dir", self.d, code=1, cmd_encode=encode)
        self.assertEqual(json.loads((self.d / "last_error.json").read_text(encoding="utf-8"))["reason"], "deew stopped")

    def test_a_question_that_fails_leaves_no_job_error(self) -> None:
        def refuse(a):
            core.die("no such film")

        self.run_film("describe", "--dir", self.d, code=1, cmd_describe=refuse)
        self.assertFalse((self.d / "last_error.json").exists())


class ReuseOnly(unittest.TestCase):
    def test_encode_takes_reuse_only(self) -> None:
        for argv, want in (([], False), (["--reuse-only"], True)):
            seen = []
            with mock.patch.object(cli, "cmd_encode", seen.append), \
                    mock.patch.object(sys, "argv", ["film.py", "encode", *argv]):
                cli.main()
            self.assertIs(seen[0].reuse_only, want)


if __name__ == "__main__":
    unittest.main()
