"""film tool-check: a tool that starts but no longer does its job must fail."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import toolcheck  # noqa: E402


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
        self.assertEqual(toolcheck.check_tool("mkvtoolnix"), {"id": "mkvtoolnix", "ok": True, "tests": []})


if __name__ == "__main__":
    unittest.main()
