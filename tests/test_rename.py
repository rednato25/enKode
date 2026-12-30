"""film rename and the final .mkv that was renamed outside enKode."""

from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import config, core, mux, paths, rename, state  # noqa: E402

OLD = "ep1.mkv.1080p.BluRay.FLAC2.0.x264-Clear"
NEW = "Road.to.Harbin.S01E01.1080p.BluRay.FLAC2.0.x264-Clear"


class Rename(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.d = self.work / OLD
        self.d.mkdir()
        self.cfg = {"name": OLD, "codec": "x264", "tier": "transparent", "source": "", "video": {"crf": 19},
                    "info": {"fps": "24", "frames": 1000}, "subs": [], "audio": [], "chapters": False}
        config.save_film(self.cfg, self.d)
        self.final = self.d / (OLD + ".mkv")
        self.final.write_bytes(b"final")
        (self.d / (OLD + ".mkv.ffindex")).write_bytes(b"index")
        (self.d / "compare.vpy").write_text('clip = r"%s"' % self.final, encoding="utf-8")
        mux.write_mux_manifest(self.cfg, self.d)
        self.verify(self.final)
        self.jobs, self.queued = [], ""
        for target, name, new in ((paths, "WORKROOT", self.work), (rename, "_jobs_now", lambda: self.jobs),
                                  (rename, "_in_queue", lambda d: self.queued),
                                  (rename, "refresh_description", lambda d: True)):
            p = mock.patch.object(target, name, new)
            p.start()
            self.addCleanup(p.stop)

    def verify(self, final):
        core.atomic_write_text(self.d / "final_verify.json", json.dumps(
            {"ok": True, "final": final.name, "final_sig": core._file_sig(final)}))

    def rename(self, name=None):
        out, code = io.StringIO(), 0
        with contextlib.redirect_stdout(out):
            try:
                rename.cmd_rename(types.SimpleNamespace(dir=str(self.d), name=name))
            except SystemExit as exc:
                code = exc.code
        self.out = out.getvalue()
        return code

    def state(self):
        return state.build_film_state(config.read_film(self.d), self.d)

    def test_renames_the_final_and_needs_no_mux(self):
        self.assertEqual(self.rename(NEW + ".mkv"), 0, self.out)
        self.assertEqual(sorted(p.name for p in self.d.glob("*.mkv*")), [NEW + ".mkv", NEW + ".mkv.ffindex"])
        self.assertEqual(config.read_film(self.d)["name"], NEW)
        st = self.state()
        self.assertTrue(st["encode"]["final"])
        self.assertIs(st["final_freshness"]["mux_stale"], False)
        self.assertIs(st["final_freshness"]["verify_stale"], True)     # the verifier checks the name too
        self.assertIn(NEW + ".mkv", (self.d / "compare.vpy").read_text(encoding="utf-8"))

    def test_a_mux_of_an_older_version_stays_current_and_gets_the_new_key(self):
        for formula in (1, 2):
            with self.subTest(formula=formula):
                config.save_film(self.cfg, self.d)
                manifest = json.loads((self.d / "mux.json").read_text("utf-8"))
                manifest["key"] = mux.mux_build_key(self.cfg, self.d, formula)
                manifest.pop("key_version", None)
                (self.d / "mux.json").write_text(json.dumps(manifest), encoding="utf-8")
                self.assertEqual(self.rename(NEW), 0, self.out)
                self.assertIs(self.state()["final_freshness"]["mux_stale"], False)
                self.assertEqual(self.rename(OLD), 0, self.out)

    def test_an_outdated_mux_stays_outdated(self):
        config.update_film(self.d, lambda cfg: cfg.update(title="Changed"))
        self.assertEqual(self.rename(NEW), 0, self.out)
        self.assertIs(self.state()["final_freshness"]["mux_stale"], True)

    def test_a_final_renamed_by_hand_is_found_and_adopted(self):
        self.final.rename(self.d / (NEW + ".mkv"))
        st = self.state()
        self.assertEqual(st["moved_final"], NEW + ".mkv")
        self.assertFalse(st["encode"]["final"])
        self.assertEqual(self.rename(), 0, self.out)
        self.assertEqual(config.read_film(self.d)["name"], NEW)
        self.assertIsNone(self.state()["moved_final"])

    def test_the_old_name_can_be_put_back(self):
        self.final.rename(self.d / "wrong.mkv")
        self.assertEqual(self.rename(OLD), 0, self.out)
        self.assertTrue(self.final.is_file())
        self.assertIs(self.state()["final_freshness"]["verify_stale"], False)

    def test_other_files_are_not_taken_for_the_final(self):
        self.assertIsNone(self.state()["moved_final"])                 # the final is in place
        self.final.unlink()
        (self.d / "a.mkv").write_bytes(b"one")
        (self.d / "b.mkv").write_bytes(b"two")
        self.assertIsNone(self.state()["moved_final"])                 # two candidates, neither verified
        (self.d / "b.mkv").unlink()
        (self.d / "mux.json").unlink()
        self.assertIsNone(self.state()["moved_final"])                 # never muxed here

    def test_refusals_change_nothing(self):
        before = sorted(p.name for p in self.d.iterdir() if not p.name.endswith(".lock"))
        (self.d / (NEW + ".mkv")).write_bytes(b"someone else")
        self.assertNotEqual(self.rename(NEW), 0)
        (self.d / (NEW + ".mkv")).unlink()
        for bad in ("a/b", "a:b", "", "name."):
            self.assertNotEqual(self.rename(bad), 0, bad)
        self.jobs = [{"dir": str(self.d), "action": "mux", "pid": 5}]
        self.assertNotEqual(self.rename(NEW), 0)
        self.jobs = "no answer"
        self.assertNotEqual(self.rename(NEW), 0)
        self.jobs, self.queued = [], "the film is in the queue"
        self.assertNotEqual(self.rename(NEW), 0)
        self.assertEqual(sorted(p.name for p in self.d.iterdir() if not p.name.endswith(".lock")), before)
        self.assertEqual(config.read_film(self.d)["name"], OLD)

    def test_a_locked_file_puts_everything_back(self):
        real = os.rename

        def locked(src, dst):
            if str(src).endswith(".ffindex"):
                raise OSError("in use")
            real(src, dst)
        with mock.patch.object(rename.os, "rename", locked):
            self.assertNotEqual(self.rename(NEW), 0)
        self.assertTrue(self.final.is_file())
        self.assertEqual(config.read_film(self.d)["name"], OLD)

    def test_the_release_lists_follow(self):
        csv, tracker = self.work / "_releases.csv", self.work / "_tracker.json"
        csv.write_bytes(("film,tier\r\nOther,x\r\n%s,transparent\r\n" % OLD).encode())
        tracker.write_text(json.dumps({"schema": 1, "entries": [{"id": OLD, "name": OLD, "uploadedAt": "x"}]}), encoding="utf-8")
        self.assertEqual(self.rename(NEW), 0, self.out)
        self.assertEqual(csv.read_bytes().decode(), "film,tier\r\nOther,x\r\n%s,transparent\r\n" % NEW)
        self.assertEqual(json.loads(tracker.read_text("utf-8"))["entries"], [{"id": NEW, "name": NEW, "uploadedAt": "x"}])


if __name__ == "__main__":
    unittest.main()
