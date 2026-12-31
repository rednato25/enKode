"""film tool-check: a tool that starts but no longer does its job must fail."""

from __future__ import annotations

import contextlib
import io
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import cli, core, paths, toolcheck  # noqa: E402


class Check(unittest.TestCase):
    def run_with(self, *tests):
        with mock.patch.dict(toolcheck.CHECKS, {"x": tests}):
            return toolcheck.check_tool("x")

    def test_all_good(self):
        seen = []
        result = self.run_with(("one", seen.append), ("two", seen.append))
        self.assertTrue(result["ok"])
        self.assertEqual(len(set(seen)), 2)
        self.assertFalse(any(p.exists() for p in seen))         # the temp folders are gone

    def test_the_first_failure_is_reported(self):
        def fails(tmp):
            raise RuntimeError("no such option")
        result = self.run_with(("one", lambda t: None), ("two", fails), ("three", lambda t: None))
        self.assertFalse(result["ok"])
        self.assertEqual(result["tests"][-1], {"name": "two", "ok": False, "error": "no such option"})

    def test_die_is_a_failure_not_an_exit(self):
        def dies(tmp):
            sys.exit(1)
        self.assertFalse(self.run_with(("one", dies))["ok"])

    def test_a_tool_without_a_check(self):
        self.assertEqual(toolcheck.check_tool("vs_nlq"), {"id": "vs_nlq", "ok": True, "tests": []})


class DuringAnUpdate(unittest.TestCase):
    def test_a_job_waits_until_the_tools_are_there_again(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(paths, "ENGINE_DIR", Path(tmp)):
            cli.wait_for_tool_update()          # nothing is updated
            out, checks = io.StringIO(), iter([True, True, False])
            with mock.patch.object(cli, "lock_is_held", lambda p: next(checks)), contextlib.redirect_stdout(out):
                cli.wait_for_tool_update(pause=0)
            self.assertEqual(out.getvalue().count("updating the tools"), 1)
            with core.file_lock(Path(tmp) / cli.UPDATE_LOCK), contextlib.redirect_stdout(out), self.assertRaises(SystemExit):
                cli.wait_for_tool_update(timeout=0, pause=0)

    def test_the_file_is_the_one_the_app_locks(self):
        rust = (ROOT / "app" / "src-tauri" / "src" / "deps.rs").read_text(encoding="utf-8")
        self.assertIn('UPDATE_LOCK: &str = "%s"' % cli.UPDATE_LOCK, rust)


if __name__ == "__main__":
    unittest.main()
