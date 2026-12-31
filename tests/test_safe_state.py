"""Safe state files: atomic writes, locks, concurrent film.json edits and an isolated state list."""

from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import config, core, paths, settings, state, subs


def film_config(name="Demo.2020.1080p.BluRay.FLAC2.0.x264-Clear", **video):
    data = {"crop": [0, 0, 0, 0], "width": 1920, "height": 1080, "rc": "crf", "crf": 18.0,
            "bitrate": None, "preset": "veryslow"}
    data.update(video)
    return {"name": name, "codec": "x264", "tier": "transparent", "source": "missing.mkv", "video": data,
            "info": {"width": 1920, "height": 1080, "fps": "24/1", "frames": 2400}, "audio": [], "subs": []}


class TempDir(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="enkode-state-")
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name).resolve()

    def film(self, folder: str, cfg=None) -> Path:
        d = self.d / folder
        d.mkdir()
        (d / "film.json").write_text(json.dumps(cfg or film_config()), encoding="utf-8")
        return d

    def leftovers(self, d: Path) -> list[str]:
        return [p.name for p in d.iterdir() if p.name.endswith((".tmp", ".lock"))]


class AtomicWrite(TempDir):
    def test_writes_like_write_text_and_leaves_no_temp_file(self) -> None:
        a, b = self.d / "a.json", self.d / "b.json"
        a.write_text("linie \u0103\nend\n", encoding="utf-8")
        core.atomic_write_text(b, "old", )
        core.atomic_write_text(b, "linie \u0103\nend\n")
        self.assertEqual(a.read_bytes(), b.read_bytes())
        self.assertEqual(self.leftovers(self.d), [])

    def test_a_failed_write_keeps_the_old_file(self) -> None:
        p = self.d / "film.json"
        p.write_text("old", encoding="utf-8")
        with mock.patch.object(core.os, "fsync", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                core.atomic_write_text(p, "new")
        self.assertEqual(p.read_text(encoding="utf-8"), "old")
        self.assertEqual(self.leftovers(self.d), [])

    def test_retries_a_short_sharing_violation(self) -> None:
        p = self.d / "film.json"
        real, calls = os.replace, []

        def busy(src, dst):
            calls.append(src)
            if len(calls) < 3:
                raise PermissionError(13, "in use")
            real(src, dst)

        with mock.patch.object(core.os, "replace", side_effect=busy), mock.patch.object(core.time, "sleep"):
            core.atomic_write_text(p, "new")
        self.assertEqual(p.read_text(encoding="utf-8"), "new")
        self.assertEqual(len(calls), 3)

    def test_save_film_is_atomic(self) -> None:
        d = self.film("A")
        before = (d / "film.json").read_bytes()
        with mock.patch.object(core.os, "fsync", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                config.save_film(film_config(crf=15.0), d)
        self.assertEqual((d / "film.json").read_bytes(), before)


class Locks(TempDir):
    def test_other_process_blocks_and_a_dead_owner_does_not(self) -> None:
        target = self.d / "queue.txt.lock"
        code = ("import sys, os, time\n"
                "sys.path.insert(0, sys.argv[1])\n"
                "from engine import core\n"
                "with core.file_lock(sys.argv[2]):\n"
                "    print('held', flush=True)\n"
                "    sys.stdin.readline()\n"
                "    os._exit(1)\n")   # dies without releasing
        child = subprocess.Popen([sys.executable, "-B", "-c", code, str(ROOT), str(target)],
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(child.stdout.readline().strip(), "held")
            self.assertTrue(core.lock_is_held(target))
            with self.assertRaises(core.LockTimeout):
                with core.file_lock(target, timeout=0.3):
                    pass
        finally:
            child.stdin.write("\n")
            child.stdin.close()
            child.wait(timeout=20)
            child.stdout.close()
        self.assertFalse(core.lock_is_held(target))
        with core.file_lock(target, timeout=5):
            pass
        self.assertFalse(target.exists())

    def test_lock_is_reentrant_in_one_thread_only(self) -> None:
        target = self.d / "x.lock"
        seen = []

        def other():
            try:
                with core.file_lock(target, timeout=0.2):
                    seen.append("entered")
            except core.LockTimeout:
                seen.append("blocked")

        with core.file_lock(target):
            with core.file_lock(target, timeout=0.2):
                pass
            t = threading.Thread(target=other)
            t.start()
            t.join()
        self.assertEqual(seen, ["blocked"])

    def test_concurrent_update_film_loses_nothing(self) -> None:
        d = self.film("A")
        code = ("import sys\n"
                "sys.path.insert(0, sys.argv[1])\n"
                "from pathlib import Path\n"
                "from engine import config\n"
                "def bump(cfg):\n"
                "    cfg['n'] = cfg.get('n', 0) + 1\n"
                "for _ in range(15):\n"
                "    config.update_film(Path(sys.argv[2]), bump)\n")
        children = [subprocess.Popen([sys.executable, "-B", "-c", code, str(ROOT), str(d)],
                                     stderr=subprocess.PIPE, text=True) for _ in range(4)]
        for child in children:
            _, err = child.communicate(timeout=90)
            self.assertEqual(child.returncode, 0, err)
        self.assertEqual(config.read_film(d)["n"], 60)
        self.assertEqual(self.leftovers(d), [])

    def test_update_film_can_decline_to_save(self) -> None:
        d = self.film("A")
        before = (d / "film.json").stat().st_mtime_ns
        cfg = config.update_film(d, lambda c: False)
        self.assertEqual(cfg["codec"], "x264")
        self.assertEqual((d / "film.json").stat().st_mtime_ns, before)

    def test_short_edit_commands_hold_the_film_lock(self) -> None:
        d = self.film("A", dict(film_config(), subs=[{"file": "subs/a.srt", "lang": "eng", "name": "English"}]))
        held = []
        real = config.atomic_write_text

        def spy(path, text, **kw):
            held.append(core.lock_is_held(config.film_lock_path(d)))
            return real(path, text, **kw)

        commands = [
            (settings.cmd_set, SimpleNamespace(dir=str(d), set=["crf=17"], vpy=False)),
            (settings.cmd_tune, SimpleNamespace(dir=str(d), set=["aq-strength=0.7"], reset=False)),
            (subs.cmd_subs_set, SimpleNamespace(dir=str(d), index=0, set=["default=true"])),
        ]
        for func, ns in commands:
            held.clear()
            loads = []
            real_load = config.load_film

            def load(dirarg):
                loads.append(core.lock_is_held(config.film_lock_path(d)))
                return real_load(dirarg)

            with (mock.patch.object(config, "atomic_write_text", side_effect=spy),
                  mock.patch.object(sys.modules[func.__module__], "load_film", side_effect=load),
                  contextlib.redirect_stdout(io.StringIO())):
                func(ns)
            with self.subTest(command=func.__name__):
                self.assertEqual((loads, sorted(set(held))), ([True], [True]))


class StateList(TempDir):
    def run_state(self, **kw):
        ns = SimpleNamespace(dir=kw.get("dir"), json=True, no_jobs=True)
        out = io.StringIO()
        with mock.patch.object(paths, "WORKROOT", self.d), contextlib.redirect_stdout(out):
            state.cmd_state(ns)
        return json.loads(out.getvalue())

    def test_a_broken_film_does_not_hide_the_others(self) -> None:
        self.film("Good")
        bad = self.d / "Bad"
        bad.mkdir()
        (bad / "film.json").write_text('{"name": "Bad", ', encoding="utf-8")
        partial = self.d / "Partial"
        partial.mkdir()
        (partial / "film.json").write_text("{}", encoding="utf-8")
        data = self.run_state()
        self.assertEqual(data["schema"], 1)
        self.assertEqual([f["folder"] for f in data["films"]], ["Good"])
        self.assertEqual({b["folder"] for b in data["broken"]}, {"Bad", "Partial"})
        for item in data["broken"]:
            self.assertEqual(set(item), {"dir", "folder", "error"})
            self.assertTrue(item["error"])
        self.assertIn("state_broken", data["engine"]["features"])

    def test_one_broken_film_asked_by_dir_is_still_json(self) -> None:
        bad = self.d / "Bad"
        bad.mkdir()
        (bad / "film.json").write_text("nope", encoding="utf-8")
        data = self.run_state(dir=str(bad))
        self.assertEqual(data["films"], [])
        self.assertEqual(data["broken"][0]["folder"], "Bad")

    def test_a_broken_encode_json_is_not_a_broken_film(self) -> None:
        d = self.film("Good")
        (d / "encode.json").write_text('{"started": ', encoding="utf-8")
        data = self.run_state()
        self.assertEqual(len(data["films"]), 1)
        self.assertFalse(data["films"][0]["encode"]["running"])

    def test_rate_set_and_test_time(self) -> None:
        d = self.film("Good")
        film = self.run_state()["films"][0]
        self.assertIsNone(film["rate_set"])
        self.assertIsNone(film["tests"]["at"])

        tests = d / "tests"
        tests.mkdir()
        for name, stamp in (("crf_18.log", 1_800_000_000), ("crf_19.log", 1_800_000_600)):
            (tests / name).write_text("x", encoding="utf-8")
            os.utime(tests / name, (stamp, stamp))
        # `film teste` rewrites crf_points.json without running a test: it must not look like a newer test.
        (tests / "crf_points.json").write_text("{}", encoding="utf-8")
        film = self.run_state()["films"][0]
        self.assertEqual(film["tests"]["at"], time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(1_800_000_600)))

        with contextlib.redirect_stdout(io.StringIO()):
            settings.cmd_set(SimpleNamespace(dir=str(d), set=["preset=slow"], vpy=False))
        self.assertIsNone(self.run_state()["films"][0]["rate_set"])
        with contextlib.redirect_stdout(io.StringIO()):
            settings.cmd_set(SimpleNamespace(dir=str(d), set=["crf=17.5"], vpy=False))
        film = self.run_state()["films"][0]
        self.assertRegex(film["rate_set"], r"^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$")
        self.assertIn("rate_set", self.run_state()["engine"]["features"])

    def test_choosing_the_same_rate_again_does_not_make_the_encode_stale(self) -> None:
        cfg = film_config()
        key = config.video_build_key(cfg)
        cfg["video"]["rate_set"] = "2026-12-23 01:00:00"
        self.assertEqual(config.video_build_key(cfg), key)


if __name__ == "__main__":
    unittest.main()
