"""Cross-platform tests for the engine platform layer (stdlib only)."""

from __future__ import annotations

import json
import os
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ENGINE_DIR = Path(__file__).resolve().parents[1]
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

import film  # noqa: E402
from engine import paths  # noqa: E402


def make_executable(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    if os.name != "nt":
        path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def copy_engine(tools: Path) -> None:
    shutil.copyfile(ENGINE_DIR / "film.py", tools / "film.py")
    shutil.copytree(ENGINE_DIR / "engine", tools / "engine", ignore=shutil.ignore_patterns("__pycache__"))


class PlatformHelpersTest(unittest.TestCase):
    def test_spawn_kwargs_are_platform_safe(self) -> None:
        flags = 0x00000010
        kw = film._spawn_kwargs(flags, new_session=True)
        if os.name == "nt":
            self.assertEqual(kw, {"creationflags": flags})
        else:
            self.assertEqual(kw, {"start_new_session": True})
            self.assertEqual(film._spawn_kwargs(flags), {})

    def test_single_tool_override_wins(self) -> None:
        with tempfile.TemporaryDirectory(prefix="enkode platform ") as td:
            override = Path(td) / film._exe_name("x265")
            make_executable(override)
            with mock.patch.dict(film._TOOL_PATHS, {"x265": str(override)}, clear=True):
                self.assertEqual(
                    film._resolve_tool("x265", Path(td) / "bin" / film._exe_name("x265"), "x265"),
                    override,
                )

    def test_directory_override_and_path_fallback(self) -> None:
        with tempfile.TemporaryDirectory(prefix="enkode tool dir ") as td:
            root = Path(td)
            bin_dir = root / "ffmpeg-bin"
            ffmpeg = bin_dir / film._exe_name("ffmpeg")
            make_executable(ffmpeg)
            with mock.patch.dict(film._TOOL_PATHS, {"ffmpeg_bin": str(bin_dir)}, clear=True):
                self.assertEqual(film._find_in_dir("ffmpeg_bin", root / "ignored", "ffmpeg"), ffmpeg)
            if os.name != "nt":
                path_bin = root / "path-bin"
                ffprobe = path_bin / "ffprobe"
                make_executable(ffprobe)
                with mock.patch.dict(film._TOOL_PATHS, {}, clear=True), \
                        mock.patch.dict(os.environ, {"PATH": str(path_bin)}):
                    self.assertEqual(film._find_in_dir("ffmpeg_bin", root / "missing", "ffprobe"), ffprobe)

    def test_job_dir_parser_handles_quoted_posix_and_windows_paths(self) -> None:
        self.assertEqual(
            film._job_dir_from_cmd("python3 /opt/film.py encode --dir '/home/me/My Film'"),
            "/home/me/My Film",
        )
        self.assertEqual(
            film._job_dir_from_cmd('python film.py mux --dir="C:\\work\\Film Name"'),
            "C:\\work\\Film Name",
        )
        self.assertEqual(
            film._job_dir_from_cmd("python film.py audio --dir=/tmp/film"),
            "/tmp/film",
        )
        if os.name != "nt":
            apostrophe = "/home/me/My Film/Schindler's List"
            cmd = shlex.join(["python3", "/opt/film.py", "encode", "--dir", apostrophe])
            self.assertEqual(film._job_dir_from_cmd(cmd), apostrophe)

    def test_fallback_encoder_arguments_use_y4m_input(self) -> None:
        cfg = {"video": {"width": 1920, "height": 1080}, "info": {"fps": "24/1"}}
        x264_args = film.x264_input(cfg)
        x265_args = film.x265_input(cfg)
        self.assertIn("y4m", x264_args)
        self.assertIn("--y4m", x265_args)
        for args in (x264_args, x265_args):
            self.assertNotIn("--input-res", args)
            self.assertNotIn("--input-depth", args)
            self.assertNotIn("--input-csp", args)
            self.assertNotIn("raw", args)

    def test_job_scan_detects_a_running_film_action(self) -> None:
        with tempfile.TemporaryDirectory(prefix="enkode job ") as td:
            film_dir = Path(td) / "Film With Space"
            film_dir.mkdir()
            code = "import time; time.sleep(60)"
            proc = subprocess.Popen(
                [sys.executable, "-c", code, "film.py", "encode", "--dir", str(film_dir)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            try:
                deadline = time.time() + 8
                found = None
                while time.time() < deadline:
                    found = next((j for j in film.running_jobs_info() if j["pid"] == proc.pid), None)
                    if found:
                        break
                    time.sleep(0.15)
                self.assertIsNotNone(found, "running_jobs_info did not see the fake film.py process")
                assert found is not None
                self.assertEqual(found["kind"], "film")
                self.assertEqual(found["action"], "encode")
                self.assertEqual(Path(found["dir"]).resolve(), film_dir.resolve())
            finally:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)

    def test_dev_checkout_uses_the_tools_of_the_live_folder(self) -> None:
        with tempfile.TemporaryDirectory(prefix="enkode-dev-") as td:
            dev, live = Path(td) / "_tools_dev", Path(td) / "_tools"
            encoder = Path("bin") / paths._exe_name("x264")
            (live / "bin").mkdir(parents=True)
            (dev / "bin").mkdir(parents=True)
            self.assertEqual(paths._default_tools_dir(dev), dev)
            (live / encoder).write_bytes(b"x")
            self.assertEqual(paths._default_tools_dir(dev), live)
            self.assertEqual(paths._default_tools_dir(live), live)
            (dev / encoder).write_bytes(b"x")
            self.assertEqual(paths._default_tools_dir(dev), dev)

    def test_tool_path_overrides_define_work_and_temp_roots(self) -> None:
        with tempfile.TemporaryDirectory(prefix="enkode overrides ") as td:
            root = Path(td)
            tools = root / "tools"
            work = root / "custom work"
            temp = root / "custom tests"
            tools.mkdir()
            copy_engine(tools)
            (tools / "tool_paths.json").write_text(
                json.dumps({
                    "tools_dir": str(tools),
                    "work_dir": str(work),
                    "temp_dir": str(temp),
                }),
                encoding="utf-8",
            )
            result = subprocess.run(
                [
                    sys.executable,
                    "-c",
                    "import json, sys; sys.path.insert(0, sys.argv[1]); import film; "
                    "print(json.dumps([str(film.TOOLS), str(film.WORKROOT), str(film.TEMPROOT)]))",
                    str(tools),
                ],
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertEqual(json.loads(result.stdout.strip()), [str(tools), str(work), str(temp)])

    @unittest.skipUnless(os.name == "nt", "legacy root is Windows-only")
    def test_custom_windows_tools_dir_keeps_legacy_work_and_temp_roots(self) -> None:
        with tempfile.TemporaryDirectory(prefix="enkode tools dir ") as td:
            tools = Path(td) / "tools"
            tools.mkdir()
            copy_engine(tools)
            (tools / "tool_paths.json").write_text(
                json.dumps({"tools_dir": str(tools)}), encoding="utf-8"
            )
            result = subprocess.run(
                [
                    sys.executable,
                    "-c",
                    "import json, sys; sys.path.insert(0, sys.argv[1]); import film; "
                    "print(json.dumps([str(film.WORKROOT), str(film.TEMPROOT)]))",
                    str(tools),
                ],
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertEqual(json.loads(result.stdout.strip()), [str(tools.parent / "_work"), str(tools.parent / "_tests")])


if __name__ == "__main__":
    unittest.main()
