"""The film queue: kept lines, failures, retry/dismiss, runner lock, unknown process list, disk space, JSON."""

from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import config, core, jobs_queue, paths, state, workflow

USER_NOTE = "# my own note: check the crop first"
SKIPPED = r"# E:\films\Skipped.for.now"


def done(code=0):
    return SimpleNamespace(returncode=code, stdout="", stderr="")


class QueueCase(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="enkode-queue-")
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name).resolve()
        self.txt = self.work / "queue.txt"
        self.side = self.work / "queue.failed.json"
        self.a, self.b, self.c = (self.film(n) for n in ("Demo.A.2020", "Demo.B.2020", "Demo.C.2020"))
        self.runner = None
        self.others: list = []
        for target, name, value in (
            (paths, "WORKROOT", self.work),
            (jobs_queue, "QUEUE_TXT", self.txt),
            (jobs_queue, "QUEUE_PAUSE", self.work / "queue.pause"),
            (jobs_queue, "running_jobs", lambda: list(self.others)),
        ):
            patcher = mock.patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def film(self, name: str) -> Path:
        d = self.work / name
        d.mkdir()
        (d / "film.json").write_text(json.dumps({
            "name": name, "codec": "x264", "tier": "transparent", "source": str(self.work / "missing.mkv"),
            "video": {"crop": [0, 0, 0, 0], "rc": "crf", "crf": 18, "width": 1920, "height": 1080},
            "info": {"width": 1920, "height": 1080, "fps": "24/1", "frames": 2400}, "audio": [],
        }), encoding="utf-8")
        return d

    def write(self, *lines) -> None:
        self.txt.write_text("".join(str(x) + "\n" for x in lines), encoding="utf-8")

    def lines(self) -> list[str]:
        header = set(jobs_queue.QUEUE_HEADER)
        return [x for x in self.txt.read_text(encoding="utf-8").splitlines() if x and x not in header]

    def queue(self, *args, code=None, run=None, sleep=None, **kw):
        ns = SimpleNamespace(dirs=[str(x) for x in args], steps="encode", crf=None, preset=None, limit=None,
                             stop=False, hold=False, no_start=True, test_mode=None, test_value=None, variant=None,
                             expect=None, all=False, json=False, auto=False)
        vars(ns).update(kw)
        out = io.StringIO()
        self.commands = []

        def fake_run(cmd, *a, **k):
            self.commands.append([str(x) for x in cmd])
            return run(cmd, *a, **k) if run else done()

        with (
            mock.patch.object(jobs_queue.subprocess, "run", side_effect=fake_run),
            mock.patch.object(jobs_queue.time, "sleep", side_effect=sleep or (lambda s: None)),
            contextlib.redirect_stdout(out),
        ):
            if code is None:
                jobs_queue.cmd_queue(ns)
            else:
                with self.assertRaises(SystemExit) as caught:
                    jobs_queue.cmd_queue(ns)
                self.assertEqual(caught.exception.code, code, out.getvalue())
        return out.getvalue()


class KeptLines(QueueCase):
    def test_edits_keep_failed_lines_and_user_comments(self) -> None:
        failed, legacy = "# FAILED %s" % self.c, "# ESUAT E:\\old\\film"
        cases = {
            "add": ((self.b,), [USER_NOTE, str(self.a), failed, legacy, SKIPPED, str(self.b)]),
            "remove": (("1",), [USER_NOTE, failed, legacy, SKIPPED]),
            "clear": ((), [USER_NOTE, failed, legacy, SKIPPED]),
        }
        for action, (args, want) in cases.items():
            with self.subTest(action=action):
                self.write(USER_NOTE, self.a, failed, legacy, SKIPPED)
                self.queue(action, *args)
                self.assertEqual(self.lines(), want)
        with self.subTest(action="addtest"):
            self.write(USER_NOTE, self.a, failed)
            self.queue("addtest", self.b, test_mode="crf", test_value="18,19")
            self.assertEqual(self.lines()[:3], [USER_NOTE, str(self.a), failed])
        with self.subTest(action="move"):
            self.write(USER_NOTE, self.a, failed, self.b, SKIPPED)
            self.queue("move", "2", "1")
            self.assertEqual(self.lines(), [USER_NOTE, str(self.b), str(self.a), failed, SKIPPED])
            self.queue("move", "1", "2")
            self.assertEqual(self.lines(), [USER_NOTE, str(self.a), str(self.b), failed, SKIPPED])

    def test_the_header_is_written_once(self) -> None:
        self.queue("add", self.a)
        self.queue("add", self.b)
        text = self.txt.read_text(encoding="utf-8")
        for line in jobs_queue.QUEUE_HEADER:
            self.assertEqual(text.count(line), 1)
        self.assertEqual(self.lines(), [str(self.a), str(self.b)])

    def test_adding_twice_or_by_name_keeps_one_entry(self) -> None:
        self.write(self.a.name)
        self.queue("add", self.a)
        self.assertEqual(self.lines(), [self.a.name])

    def test_one_bad_folder_does_not_stop_a_multi_add(self) -> None:
        (self.b / "film.json").write_text("{broken", encoding="utf-8")
        self.queue("add", self.a, self.b, self.c, code=2)
        self.assertEqual(self.lines(), [str(self.a), str(self.c)])

    def test_add_with_crf_records_when_the_rate_was_chosen(self) -> None:
        self.queue("add", self.a, crf=16.5)
        video = config.read_film(self.a)["video"]
        self.assertEqual(video["crf"], 16.5)
        self.assertRegex(video["rate_set"], r"^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$")

    def test_a_queued_folder_that_is_gone_can_be_removed_by_name(self) -> None:
        self.write(self.work / "Gone.2020", self.a)
        self.queue("remove", "Gone.2020")
        self.assertEqual(self.lines(), [str(self.a)])


class Expect(QueueCase):
    def test_remove_and_move_refuse_when_the_position_changed(self) -> None:
        self.write(self.a, self.b)
        for args in (("remove", "1"), ("move", "1", "2")):
            with self.subTest(args=args):
                text = self.queue(*args, expect=str(self.b), code=3)
                self.assertIn(self.a.name, text)
                self.assertEqual(self.lines(), [str(self.a), str(self.b)])
        self.queue("remove", "9", expect=str(self.a), code=3)
        self.queue("move", "1", "2", expect=self.a.name)
        self.assertEqual(self.lines(), [str(self.b), str(self.a)])
        self.queue("remove", "2", expect=str(self.a))
        self.assertEqual(self.lines(), [str(self.b)])


class RetryDismiss(QueueCase):
    def fill(self) -> str:
        self.test = str(self.b) + '\ttest {"mode":"crf","value":"18,19","variants":[]}'
        self.write(USER_NOTE, "# FAILED %s" % self.a, "# FAILED %s" % self.test, self.c)
        self.side.write_text(json.dumps([
            {"raw": str(self.a), "reason": "why", "at": "2026-12-23 01:00:00", "log": "x"}]), encoding="utf-8")
        return self.test

    def test_retry_puts_the_same_payload_at_the_end(self) -> None:
        test = self.fill()
        self.queue("retry", self.b.name)
        self.assertEqual(self.lines(), [USER_NOTE, "# FAILED %s" % self.a, str(self.c), test])
        self.queue("retry", all=True)
        self.assertEqual(self.lines(), [USER_NOTE, str(self.c), test, str(self.a)])
        self.assertEqual(json.loads(self.side.read_text(encoding="utf-8")), [])

    def test_dismiss_deletes_only_the_marker(self) -> None:
        test = self.fill()
        self.queue("dismiss", self.a)
        self.assertEqual(self.lines(), [USER_NOTE, "# FAILED %s" % test, str(self.c)])
        self.queue("dismiss", all=True)
        self.assertEqual(self.lines(), [USER_NOTE, str(self.c)])

    def test_legacy_marker_and_unknown_folder(self) -> None:
        self.write("# ESUAT %s" % self.a)
        self.queue("retry", self.b, code=1)
        self.queue("retry", self.a)
        self.assertEqual(self.lines(), [str(self.a)])


class Runner(QueueCase):
    def test_every_kind_of_failure_is_marked_and_the_queue_goes_on(self) -> None:
        broken, locked = self.film("Broken"), self.film("Locked")
        (broken / "film.json").write_text("{nope", encoding="utf-8")
        (locked / "Locked.mkv").write_bytes(b"final")
        gone = self.work / "Gone"
        self.write(broken, locked, gone, self.a, self.b)
        real_rename = Path.rename

        def rename(path, target):
            if path.name == "Locked.mkv":
                raise PermissionError(13, "The process cannot access the file", str(path))
            return real_rename(path, target)

        def run(cmd, *a, **k):
            if str(self.a) in cmd:
                Path(k["env"]["FILM_ERROR_FILE"]).write_text("x264 stopped", encoding="utf-8")
                return done(1)
            return done()

        with mock.patch.object(Path, "rename", rename):
            self.queue(run=run, code=1)
        self.assertEqual(self.lines(), ["# FAILED %s" % x for x in (broken, locked, gone, self.a)])
        failed = {x["raw"]: x for x in json.loads(self.side.read_text(encoding="utf-8"))}
        self.assertEqual(set(failed), {str(x) for x in (broken, locked, gone, self.a)})
        self.assertIn("film.json", failed[str(broken)]["reason"])
        self.assertIn("cannot access", failed[str(locked)]["reason"])
        self.assertIn("missing", failed[str(gone)]["reason"])
        self.assertIn("x264 stopped", failed[str(self.a)]["reason"])
        for item in failed.values():
            self.assertRegex(item["at"], r"^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$")
            self.assertTrue(item["log"])
        # Nothing was left half-archived for the locked film.
        self.assertEqual(sorted(p.name for p in locked.iterdir()), ["Locked.mkv", "film.json"])
        self.assertEqual([c[-1] for c in self.commands if c[2] == "encode"], [str(self.a), str(self.b)])

    def test_a_film_added_again_after_it_finished_runs_again(self) -> None:
        self.write(self.a, self.b)

        def run(cmd, *a, **k):
            if str(self.b) in cmd and len(self.commands) == 2:
                with jobs_queue.queue_edit() as q:
                    q.append(str(self.a))
            return done()

        self.queue(run=run)
        self.assertEqual([c[-1] for c in self.commands], [str(self.a), str(self.b), str(self.a)])
        self.assertEqual(self.lines(), [])

    def test_user_lines_survive_a_run(self) -> None:
        self.write(USER_NOTE, self.a, SKIPPED, "# FAILED %s" % self.c)
        self.queue()
        self.assertEqual(self.lines(), [USER_NOTE, SKIPPED, "# FAILED %s" % self.c])

    def test_a_reusable_encode_is_not_archived(self) -> None:
        (self.a / (self.a.name + ".mkv")).write_bytes(b"final")
        for resume, archived in (({"stage": "done"}, False), (None, True)):
            with self.subTest(resume=resume), mock.patch.object(jobs_queue, "encode_can_resume", return_value=resume):
                self.queue("add", self.a)
                self.assertEqual(list(self.a.glob("old_*")), [])
                self.queue()
                self.assertEqual(any(self.a.glob("old_*")), archived)

    def test_a_final_with_verify_errors_is_reported_as_such(self) -> None:
        self.write(self.a)
        self.queue(run=lambda *a, **k: done(3), code=1)
        self.assertIn("final check", json.loads(self.side.read_text(encoding="utf-8"))[0]["reason"])

    def test_the_failed_queue_entry_names_the_actual_verification_error(self) -> None:
        self.write(self.a)
        (self.a / "final_verify.json").write_text(json.dumps({
            "ok": False, "errors": 1, "warnings": 1,
            "output": "[audio]\n  ERROR name does not state audio (flac from stream); expected something like FLAC2.0\n",
        }), encoding="utf-8")
        out = self.queue(run=lambda *a, **k: done(3), code=1)
        reason = json.loads(self.side.read_text(encoding="utf-8"))[0]["reason"]
        self.assertEqual(reason, "final check failed: name does not state audio (flac from stream); expected something like FLAC2.0")
        self.assertIn(reason, out)
        self.assertNotIn("the final .mkv is written, but", reason)

    def test_queued_auto_test_is_passed_through(self) -> None:
        self.queue("addtest", self.a, test_mode="crf", test_value="Auto")
        self.queue()
        self.assertEqual(self.commands[0][2:], ["test", "--dir", str(self.a), "auto"])
        self.queue("addtest", self.a, test_mode="bitrate", test_value="auto", code=1)

    def test_tests_never_lead_to_an_encode(self) -> None:
        self.queue("addtest", self.a, test_mode="crf", test_value="18")
        self.queue()
        self.assertEqual([c[2] for c in self.commands], ["test"])
        self.assertEqual(self.lines(), [])

    def test_stops_instead_of_encoding_twice_when_queue_txt_cannot_be_updated(self) -> None:
        self.write(self.a)
        with mock.patch.object(jobs_queue, "atomic_write_text", side_effect=PermissionError(13, "in use")):
            text = self.queue(code=1)
        self.assertEqual(len(self.commands), 1)
        self.assertIn("queue.txt", text)

    def test_a_queue_txt_that_cannot_be_read_for_a_moment_does_not_end_the_runner(self) -> None:
        for error in (core.LockTimeout(".queue.txt.lock is in use"), PermissionError(13, "in use")):
            with self.subTest(error=error):
                self.write(self.a, self.b)
                real, state_ = jobs_queue._queue_read, {"fail": 2}

                def read():
                    if self.commands and state_["fail"]:      # after the first film
                        state_["fail"] -= 1
                        raise error
                    return real()

                slept = []
                with mock.patch.object(jobs_queue, "_queue_read", side_effect=read):
                    text = self.queue(sleep=slept.append)
                self.assertEqual([c[-1] for c in self.commands], [str(self.a), str(self.b)])
                self.assertEqual(len(slept), 2)
                self.assertEqual(text.count("can't read queue.txt"), 1)
                self.assertEqual(self.lines(), [])

    def test_a_runner_that_crashes_says_so_in_the_queue_log(self) -> None:
        self.write(self.a)
        with mock.patch.object(jobs_queue, "_queue_label", side_effect=RuntimeError("boom")):
            with self.assertRaises(RuntimeError):
                self.queue()
        self.assertIn("RuntimeError: boom", (self.work / "queue.log").read_text(encoding="utf-8"))


class RunnerLock(QueueCase):
    def test_second_runner_exits_cleanly(self) -> None:
        self.write(self.a)
        code = ("import sys\nsys.path.insert(0, sys.argv[1])\nfrom engine import core\n"
                "with core.file_lock(sys.argv[2]) as h:\n"
                "    h.write(b'{\"pid\": 4242}'); h.flush()\n"
                "    print('held', flush=True)\n    sys.stdin.readline()\n")
        child = subprocess.Popen(
            [sys.executable, "-B", "-c", code, str(ROOT), str(jobs_queue.runner_lock_path())],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(child.stdout.readline().strip(), "held")
            with mock.patch.object(core.time, "monotonic", side_effect=range(0, 10_000, 2)):
                text = self.queue("run", auto=True, code=0)
                self.assertIn("already running", text)
                self.assertEqual(self.commands, [])
            data = json.loads(self.queue("list", json=True))
            self.assertEqual((data["running"], data["pid"]), (True, 4242))
        finally:
            child.communicate("\n", timeout=20)
        self.assertEqual(self.lines(), [str(self.a)])
        self.queue("run")
        self.assertEqual(len(self.commands), 1)

    def test_old_runners_are_still_found(self) -> None:
        def pid(cmd):
            self.others = ["77 python.exe python.exe " + cmd]
            return jobs_queue._queue_runner_pid()

        for cmd in (r"E:\_tools\film.py queue", r"E:\_tools\film.py queue run --steps encode",
                    r'"E:\_tools\film.py" queue --steps encode', r"E:\_tools\film.py queue Wren.1969",
                    r'E:\_tools\film.py queue "E:\work\A film" --stop', r"E:\_tools\film.py queue --crf 18 Kes"):
            with self.subTest(cmd=cmd):
                self.assertEqual(pid(cmd), 77)
                self.assertEqual(len(jobs_queue._queue_others()), 1)
        for action in jobs_queue.QUEUE_ACTIONS:
            if action != "run":
                with self.subTest(action=action):
                    self.assertIsNone(pid(r"E:\_tools\film.py queue --no-start %s X" % action))
                    self.assertEqual(jobs_queue._queue_others(), [])

    def test_unknown_process_list_means_wait_not_free(self) -> None:
        self.write(self.a)
        answers = [state.JobScanError("can't read the process list"), [], state.JobScanError("can't read the process list"), []]
        slept = []

        def jobs():
            value = answers.pop(0) if answers else []
            if isinstance(value, Exception):
                raise value
            return value

        with mock.patch.object(jobs_queue, "running_jobs", side_effect=jobs):
            text = self.queue(sleep=slept.append)
        self.assertEqual(len(self.commands), 1)
        self.assertEqual(len(slept), 2)
        self.assertIn("process list", text)

    def test_the_process_query_reports_its_failure(self) -> None:
        for result in (SimpleNamespace(returncode=1, stdout="", stderr="Access denied"),
                       SimpleNamespace(returncode=0, stdout="", stderr="")):
            with (mock.patch.object(paths, "IS_WINDOWS", True),
                  mock.patch.object(state.sys, "executable", "C:/Python/python.exe"),
                  mock.patch.object(state.subprocess, "run", return_value=result)):
                with self.assertRaises(state.JobScanError):
                    state.running_jobs()
                self.assertEqual(state.running_jobs_info(), [])


class Mux(QueueCase):
    """film queue addmux: only audio and mux, while other films are encoded."""

    def test_a_film_without_a_finished_video_is_refused(self) -> None:
        self.queue("addmux", self.a, code=1)
        self.assertFalse(self.txt.exists() and self.lines())

    def test_a_finished_video_goes_on_without_encoding_and_a_final_is_muxed_again(self) -> None:
        with mock.patch.object(jobs_queue, "encode_can_resume", return_value={"stage": "done"}):
            self.queue("addmux", self.a)
            self.assertEqual(self.lines(), ["%s\tmux" % self.a])
            self.queue("run")
        self.assertEqual([c[2:] for c in self.commands], [["encode", "--dir", str(self.a), "--reuse-only"]])
        (self.a / "Demo.A.2020.mkv").write_bytes(b"x")
        self.queue("addmux", self.a)
        self.assertEqual(json.loads(self.queue("list", json=True))["items"][0]["kind"], "mux")
        self.queue("run")
        self.assertEqual([c[2:] for c in self.commands], [["mux", "--dir", str(self.a), "--no-ask"]])
        self.assertTrue((self.a / "Demo.A.2020.mkv").is_file())      # not moved away as before an encode


class EncodeAgain(QueueCase):
    """A finished film in the queue again: its final leaves the folder only for an encode that really starts."""
    FILES = {"Demo.A.2020.mkv": "final", "encode.json": '{"rc": "crf", "crf": 18}', "descriere.txt": "text", "x264.log": "log"}

    def setUp(self) -> None:
        super().setUp()
        for name, text in self.FILES.items():
            (self.a / name).write_text(text, encoding="utf-8")
        old = time.time() - 3600
        os.utime(self.a / "x264.log", (old, old))

    def kept(self, folder=None) -> dict:
        folder = folder or self.a
        return {p.name: p.read_text(encoding="utf-8") for p in folder.iterdir() if not p.name.startswith("film.json") and p.is_file()}

    def reason(self) -> str:
        return json.loads(self.side.read_text(encoding="utf-8"))[0]["reason"]

    def test_adding_it_with_another_crf_leaves_everything_in_place(self) -> None:
        self.queue("add", self.a, crf=16)
        self.assertEqual(self.lines(), [str(self.a)])
        self.assertEqual(self.kept(), self.FILES)

    def test_the_checks_come_before_the_old_final_is_moved(self) -> None:
        self.write(self.a)

        def run(cmd, *a, **k):
            self.assertEqual(cmd[2:], ["check", "--dir", str(self.a)])
            self.assertEqual(self.kept(), self.FILES)
            return SimpleNamespace(returncode=1, stdout="WARNING: no tags\nERROR: not enough space on E:: 1.0 GB free\n")

        out = self.queue(run=run, code=1)
        self.assertEqual(len(self.commands), 1)
        self.assertEqual(self.kept(), self.FILES)
        self.assertEqual(self.reason(), "film check: not enough space on E:: 1.0 GB free")
        self.assertIn("WARNING: no tags", out)

    def test_a_passed_check_moves_the_old_encode_away(self) -> None:
        self.write(self.a)
        seen = {}

        def run(cmd, *a, **k):
            if cmd[2] == "encode":
                seen.update(self.kept(self.a / "old_crf18"))
                self.assertEqual(self.kept(), {})
            return done()

        self.queue(run=run)
        self.assertEqual([c[2] for c in self.commands], ["check", "encode"])
        self.assertEqual(seen, self.FILES)

    def test_an_encode_that_stops_before_the_encoder_starts_gives_the_old_final_back(self) -> None:
        self.write(self.a)

        def run(cmd, *a, **k):
            if cmd[2] == "encode":      # the script does not run, or the Dolby Vision metadata has other frames
                (self.a / "encode.json").write_text('{"started": "now"}', encoding="utf-8")
                return done(1)
            return done()

        out = self.queue(run=run, code=1)
        self.assertEqual(self.kept(), self.FILES)
        self.assertEqual(list(self.a.glob("old_*")), [])
        self.assertIn("put back", out)

    def test_an_encoder_that_started_keeps_the_old_encode_apart(self) -> None:
        self.write(self.a)

        def run(cmd, *a, **k):
            if cmd[2] == "encode":
                (self.a / "encode.json").write_text('{"started": "now"}', encoding="utf-8")
                (self.a / "x264.log").write_text("x264 [error]", encoding="utf-8")
                return done(1)
            return done()

        self.queue(run=run, code=1)
        self.assertEqual(self.kept(self.a / "old_crf18"), self.FILES)
        self.assertEqual((self.a / "x264.log").read_text(encoding="utf-8"), "x264 [error]")

    def test_a_film_without_a_final_is_checked_by_its_own_encode(self) -> None:
        self.write(self.b)
        self.queue()
        self.assertEqual([c[2] for c in self.commands], ["encode"])


class Json(QueueCase):
    def test_list_json(self) -> None:
        test = str(self.b) + '\ttest {"mode":"crf","value":"auto","variants":["aq:aq-strength=0.7"]}'
        self.write(self.a.name, test, "# FAILED %s" % self.c, "# ESUAT %s" % (self.work / "Old"))
        self.side.write_text(json.dumps([
            {"raw": str(self.c), "reason": "disk full", "at": "2026-12-23 01:00:00", "log": "x264.log"},
            {"raw": "stale", "reason": "", "at": "", "log": ""}]), encoding="utf-8")
        (self.work / "queue.pause").write_text("x", encoding="utf-8")
        data = json.loads(self.queue("list", json=True))
        self.assertEqual((data["running"], data["pid"], data["paused"]), (False, None, True))
        self.assertEqual(data["items"], [
            {"raw": self.a.name, "dir": str(self.a), "kind": "encode", "spec": None, "error": None},
            {"raw": test, "dir": str(self.b), "kind": "test", "error": None,
             "spec": {"mode": "crf", "value": "auto", "variants": ["aq:aq-strength=0.7"]}}])
        self.assertEqual(data["failed"][0], {
            "raw": str(self.c), "dir": str(self.c), "kind": "encode", "spec": None,
            "reason": "disk full", "at": "2026-12-23 01:00:00", "log": "x264.log"})
        self.assertEqual((data["failed"][1]["dir"], data["failed"][1]["reason"]), (str(self.work / "Old"), None))

    def test_unknown_runner_state_is_null(self) -> None:
        with mock.patch.object(jobs_queue, "running_jobs", side_effect=state.JobScanError("no")):
            data = json.loads(self.queue("list", json=True))
        self.assertIsNone(data["running"])

    def test_features_are_advertised(self) -> None:
        self.assertLessEqual({"queue_retry", "queue_expect", "queue_json"}, set(state._engine_info()["features"]))


class RetryOrder(QueueCase):
    def test_audio_and_mux_go_next_an_encode_goes_last(self) -> None:
        for video, running, want in ((True, False, ["b", "a", "c"]), (True, True, ["a", "b", "c"]), (False, False, ["a", "c", "b"])):
            with self.subTest(video=video, running=running):
                self.write(self.a, self.c, "# FAILED %s" % self.b)
                with (mock.patch.object(jobs_queue, "encode_can_resume", lambda cfg, d: {"stage": "done"} if video else None),
                      mock.patch.object(jobs_queue, "_queue_runner", lambda: (1 if running else None, None, None))):
                    self.queue("retry", self.b.name, no_start=True)
                names = {str(self.a): "a", str(self.b): "b", str(self.c): "c"}
                self.assertEqual([names[x] for x in jobs_queue._queue_read()], want)


class Restore(QueueCase):
    def test_a_removed_entry_comes_back_at_its_place(self) -> None:
        test = str(self.b) + '\ttest {"mode": "crf", "value": "auto", "variants": []}'
        self.write(self.a, test, self.c)
        with mock.patch.object(jobs_queue, "_queue_runner", lambda: (False, None, None)):
            self.queue("remove", "2")
            self.queue("restore", "2", test)
            self.assertEqual(self.lines(), [str(self.a), test, str(self.c)])
            self.queue("restore", "1", test, code=1)                     # it is there already
            self.queue("restore", "1", self.work / "gone", code=1)
        self.assertEqual(self.lines(), [str(self.a), test, str(self.c)])

    def test_never_before_the_running_one(self) -> None:
        self.write(self.a)
        with mock.patch.object(jobs_queue, "_queue_runner", lambda: (True, 1, None)):
            self.queue("restore", "1", self.b)
        self.assertEqual(self.lines(), [str(self.a), str(self.b)])


class WholeQueueSpace(QueueCase):
    GB = 2 ** 30

    def rows(self, free):
        plans = {self.a.name: (30 * self.GB, 25 * self.GB), self.b.name: (30 * self.GB, 25 * self.GB), self.c.name: (30 * self.GB, 25 * self.GB)}
        with (mock.patch.object(workflow, "space_plan", lambda cfg, d, **k: plans[Path(d).name]),
              mock.patch.object(workflow.shutil, "disk_usage", return_value=SimpleNamespace(free=free * self.GB))):
            return workflow.queue_space()

    def test_what_films_leave_behind_adds_up(self) -> None:
        self.write(self.a, self.b, self.c)
        row = self.rows(200)[0]
        self.assertEqual((row["needed"], row["short"]), (80 * self.GB, None))       # 25 + 25 stay, the last one needs 30
        self.assertEqual(self.rows(60)[0]["short"], str(self.c))
        self.assertEqual(self.rows(10)[0]["short"], str(self.a))

    def test_an_entry_nobody_can_read_and_an_empty_queue(self) -> None:
        self.write(self.work / "gone", self.a)
        self.assertEqual(self.rows(200)[0]["needed"], 30 * self.GB)
        self.write()
        self.assertEqual(self.rows(200), [])


if __name__ == "__main__":
    unittest.main()
