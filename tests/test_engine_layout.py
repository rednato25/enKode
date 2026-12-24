"""The engine package: layout, import order, entry point and CLI wiring (stdlib only)."""

from __future__ import annotations

import argparse
import ast
import importlib
import json
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import engine
import film
from engine import cli, jobs_queue, paths

PACKAGE = ROOT / "engine"


def parse_module(module: str) -> ast.Module:
    return ast.parse((PACKAGE / (module + ".py")).read_text(encoding="utf-8"))


def engine_imports(module: str) -> set[str]:
    """Engine modules imported anywhere in a module, including inside functions."""
    found = set()
    for node in ast.walk(parse_module(module)):
        if isinstance(node, ast.ImportFrom):
            source = node.module or ""
            if node.level == 0:
                if source.split(".")[0] != "engine":
                    continue
                source = source.partition(".")[2]
            found.update([source.split(".")[0]] if source else [alias.name for alias in node.names])
        elif isinstance(node, ast.Import):
            for alias in node.names:
                top, _, rest = alias.name.partition(".")
                if top == "engine":
                    found.add(rest.split(".")[0] if rest else "engine")
    return found


class EngineLayout(unittest.TestCase):
    def test_modules_lists_every_file_and_all_import(self) -> None:
        files = {path.stem for path in PACKAGE.glob("*.py")} - {"__init__"}
        self.assertEqual(set(engine.MODULES), files)
        self.assertEqual(len(engine.MODULES), len(files))
        for name in engine.MODULES:
            with self.subTest(module=name):
                importlib.import_module("engine." + name)

    def test_modules_import_only_earlier_modules(self) -> None:
        # Dependency order in MODULES = no import cycles.
        for index, name in enumerate(engine.MODULES):
            with self.subTest(module=name):
                self.assertEqual(engine_imports(name) - set(engine.MODULES[:index]), set())

    def test_each_module_can_be_imported_first(self) -> None:
        code = (
            "import importlib, sys\n"
            "sys.path.insert(0, sys.argv[1])\n"
            "for name in sys.argv[2:]:\n"
            "    for key in [k for k in sys.modules if k.split('.')[0] == 'engine']:\n"
            "        del sys.modules[key]\n"
            "    importlib.import_module('engine.' + name)\n"
        )
        result = subprocess.run(
            [sys.executable, "-B", "-c", code, str(ROOT), *engine.MODULES],
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_environment_names_are_read_through_paths(self) -> None:
        # `from .paths import X` would freeze a value that tests and overrides redirect.
        for name in engine.MODULES:
            for node in ast.walk(parse_module(name)):
                if isinstance(node, ast.ImportFrom):
                    self.assertNotIn(node.module, ("paths", "engine.paths"), name)
                if isinstance(node, ast.Name) and name != "paths":
                    self.assertNotEqual(node.id, "__file__", "%s uses __file__; use paths.ENTRY" % name)


class EntryPoint(unittest.TestCase):
    def test_entry_is_film_py_next_to_the_package(self) -> None:
        self.assertEqual(paths.ENTRY, ROOT / "film.py")
        self.assertTrue(paths.ENTRY.is_file())
        self.assertEqual(paths.ENGINE_DIR, ROOT)
        for shipped in ("film_notify.py", "description_template.txt", "compare-tool.ps1", "compare_tool.py",
                        "_engines/08-verify.ps1", "_engines/verify_final.py", "vs/compare_files.vpy"):
            self.assertTrue((paths.ENGINE_DIR / shipped).is_file(), shipped)

    def test_film_reads_engine_names_and_rejects_unknown_ones(self) -> None:
        self.assertIs(film.cmd_queue, jobs_queue.cmd_queue)
        with mock.patch.object(paths, "WORKROOT", Path("redirected")):
            self.assertEqual(film.WORKROOT, Path("redirected"))
        with self.assertRaises(AttributeError):
            film.no_such_engine_name

    def test_entry_point_runs_as_a_script(self) -> None:
        result = subprocess.run(
            [sys.executable, "-B", str(paths.ENTRY), "audio-defaults", "--json"],
            capture_output=True, text=True, encoding="utf-8",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIsInstance(json.loads(result.stdout), dict)
        vdump = subprocess.run([sys.executable, "-B", str(paths.ENTRY), "_vdump"], capture_output=True, text=True)
        self.assertEqual(vdump.returncode, 1)
        self.assertIn("_vdump", vdump.stdout)


class CommandLine(unittest.TestCase):
    def test_every_subcommand_resolves_to_a_callable(self) -> None:
        seen = {}

        def capture(parser, argv=None, namespace=None):
            for action in parser._actions:
                if isinstance(action, argparse._SubParsersAction):
                    seen.update(action.choices)
            raise SystemExit(0)

        with (
            mock.patch.object(sys, "argv", ["film.py", "next"]),
            mock.patch.object(argparse.ArgumentParser, "parse_args", capture),
            self.assertRaises(SystemExit),
        ):
            cli.main()
        self.assertGreaterEqual(len(seen), 38)
        for name, parser in seen.items():
            with self.subTest(command=name):
                func = parser.get_default("func")
                self.assertTrue(callable(func))
                self.assertTrue(func.__module__.startswith("engine."))


if __name__ == "__main__":
    unittest.main()
