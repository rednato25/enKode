"""The setups install nothing that was not checked: a pinned SHA-256 (downloads.sha256), else the digest of GitHub."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PINS = ROOT / "downloads.sha256"
WINDOWS, LINUX = ROOT / "windows" / "setup.ps1", ROOT / "linux" / "install.sh"


def find_bash():
    """A bash with the usual tools. On Windows the one of Git: bash.exe in PATH can be the starter of WSL."""
    if os.name != "nt":
        return shutil.which("bash")
    git = shutil.which("git")
    for parent in Path(git).resolve().parents if git else ():
        if (parent / "bin" / "bash.exe").is_file():
            return str(parent / "bin" / "bash.exe")
    return None


BASH = find_bash()
POWERSHELL = shutil.which("powershell") if os.name == "nt" else None


class Manifest(unittest.TestCase):
    def test_every_line_is_a_checksum_and_a_file_name(self) -> None:
        lines = [x for x in PINS.read_text(encoding="utf-8").splitlines() if x and not x.startswith("#")]
        self.assertTrue(lines)
        for line in lines:
            self.assertRegex(line, r"^[0-9a-f]{64}  \S+$")
        names = [x.split()[1] for x in lines]
        self.assertEqual(len(set(names)), len(names))
        self.assertEqual(len([x for x in names if re.fullmatch(r"mkvtoolnix-64-bit-[\d.]+\.7z", x)]), 1)

    def test_both_packages_bring_it(self) -> None:
        for script in ("windows/package.ps1", "linux/package.sh"):
            self.assertIn("downloads.sha256", (ROOT / script).read_text(encoding="utf-8"))

    def test_nothing_is_downloaded_beside_the_checked_way(self) -> None:
        """deew -gt would fetch tools on its own, also without a checksum."""
        for script, download in ((WINDOWS, r"\$curl\b.* -o "), (LINUX, r"\bcurl -")):
            text = script.read_text(encoding="utf-8")
            self.assertNotIn(" -gt\n", text)
            self.assertNotIn("-np -gt", text)
            self.assertEqual(len(re.findall(download, text)), 1 if script == WINDOWS else 2, script.name)


class Checks:
    """The same cases for both scripts. install() runs the download function against a fake GitHub -> (exit code, output)."""
    ASSET = "tool-1.0-x64.zip"

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="enkode-setup-test-")
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        self.served = self.d / "served"
        self.served.mkdir()
        (self.served / self.ASSET).write_bytes(b"the tool")
        self.good = hashlib.sha256(b"the tool").hexdigest()

    def prepare(self, digest, pins=()) -> None:
        (self.served / "latest").write_text(json.dumps({"assets": [
            {"name": "other.zip", "digest": "sha256:" + "0" * 64, "browser_download_url": "https://github.com/x/other.zip"},
            {"name": self.ASSET, "digest": digest, "browser_download_url": "https://github.com/x/" + self.ASSET},
        ]}, indent=2), encoding="utf-8")
        (self.d / "downloads.sha256").write_text(
            "# comment\n" + "".join("%s  %s\n" % pin for pin in pins), encoding="utf-8", newline="\n")

    def test_the_digest_of_github_is_enough(self) -> None:
        self.prepare("sha256:" + self.good)
        code, out = self.install()
        self.assertEqual(code, 0, out)
        self.assertEqual((self.d / "got").read_bytes(), b"the tool")

    def test_a_pinned_file_needs_no_digest(self) -> None:
        self.prepare(None, [(self.good, self.ASSET)])
        code, out = self.install()
        self.assertEqual(code, 0, out)

    def test_another_content_is_refused(self) -> None:
        for digest, pins in (("sha256:" + "1" * 64, ()), (None, [("1" * 64, self.ASSET)]),
                             ("sha256:" + self.good, [("1" * 64, self.ASSET)])):      # the pin decides
            with self.subTest(digest=digest, pins=pins):
                self.prepare(digest, pins)
                code, out = self.install()
                self.assertNotEqual(code, 0)
                self.assertIn(self.ASSET, out)
                self.assertIn("damaged", out)
                self.assertFalse((self.d / "got").exists())

    def test_a_file_without_any_checksum_is_refused(self) -> None:
        self.prepare(None, [(self.good, "tool-0.9-x64.zip")])
        code, out = self.install()
        self.assertNotEqual(code, 0)
        self.assertIn("no checksum for " + self.ASSET, out)
        self.assertFalse((self.d / "got").exists())


@unittest.skipUnless(POWERSHELL, "needs Windows PowerShell")
class WindowsSetup(Checks, unittest.TestCase):
    def install(self):
        script = self.d / "run.ps1"
        script.write_text("""
$ErrorActionPreference = 'Stop'
$here = '%(d)s'; $temp = '%(d)s'
$tree = [Management.Automation.Language.Parser]::ParseFile('%(setup)s', [ref]$null, [ref]$null)
foreach ($f in $tree.FindAll({ param($x) $x -is [Management.Automation.Language.FunctionDefinitionAst] }, $true)) {
    if ($f.Name -in 'Get-Pin', 'Confirm-File', 'Get-Asset') { . ([scriptblock]::Create($f.Extent.Text)) }
}
function Get-File([string]$url, [string]$path) { Copy-Item -LiteralPath (Join-Path '%(d)s\\served' ($url -split '/')[-1]) $path }
try { Get-Asset 'x/tool' '^tool-.*\\.zip$' '%(d)s\\got' } catch { Write-Output "ERROR: $($_.Exception.Message)"; exit 1 }
""" % {"d": self.d, "setup": WINDOWS}, encoding="utf-8-sig")
        r = subprocess.run([POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
                           capture_output=True, text=True, errors="replace")
        return r.returncode, r.stdout + r.stderr


@unittest.skipUnless(BASH, "needs bash")
class LinuxSetup(Checks, unittest.TestCase):
    def install(self):
        fake = self.d / "bin"
        fake.mkdir(exist_ok=True)
        curl = fake / "curl"
        curl.write_text('#!/usr/bin/env bash\nout=""\nwhile [ $# -gt 0 ]; do case $1 in -o) out=$2; shift ;; http*) url=$1 ;; esac; shift; done\n'
                        'if [ -n "$out" ]; then cp "$SERVED/${url##*/}" "$out"; else cat "$SERVED/${url##*/}"; fi\n',
                        encoding="utf-8", newline="\n")
        curl.chmod(0o755)
        text = LINUX.read_text(encoding="utf-8")
        functions = re.search(r"^# -+ downloads\n(.*?)^temp=", text, re.S | re.M).group(1)
        say = re.search(r"^fail\(\).*$", text, re.M).group(0)
        script = self.d / "run.sh"
        script.write_text('set -euo pipefail\nhere=$PWD\nexport SERVED=$PWD/served PATH="$PWD/bin:$PATH"\n%s\n%s\n'
                          "fetch x/tool 'tool-.*[.]zip$' \"$PWD/got\"\n" % (say, functions), encoding="utf-8", newline="\n")
        r = subprocess.run([BASH, "run.sh"], cwd=self.d, capture_output=True, text=True, errors="replace")
        return r.returncode, r.stdout + r.stderr


if __name__ == "__main__":
    unittest.main()
