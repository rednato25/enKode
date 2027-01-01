"""Release descriptions: model, build, save, import, series and mux behaviour.

The films are invented; the shapes (spaces instead of dots, groups with @, broken lines, emptied comparison
lists, sources on an unplugged drive) are the ones found in real descriptions.
"""

from __future__ import annotations

import contextlib
import io
import json
import re
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import charts, cli, describe, description, paths, proofs
from engine.config import dump_film, read_film

STOCK_TEMPLATE = (ROOT / "description_template.txt").read_text(encoding="utf-8")
# The template shipped before the block placeholders; users may have their own copy of it.
OLD_TEMPLATE = """[center][b][color=#6aaccf]{{ title }}{% if year %} ({{ year }}){% endif %}{% set tail = [resolution, source, audio, (video_encode ~ tag) if video_encode else ''] | select | join(' ') %}{% if tail %} — {{ tail.split() | join(' ') }}{% endif %}[/color][/b][/center]

[quote][b][color=#6aaccf]FILE NAME:[/color][/b] {{ basename_no_ext }} // [b][color=#6aaccf]BITRATE:[/color][/b] {{ video_bitrate | default('—') }} kbps[/quote]


[quote][size=12][*][b]Source 1:[/b] [color=#B4C0CC]XXXXX[/color] (Video, audio, subtitles and chapters) - thanks XXX!
[*][b]Source 2:[/b] [color=#B4C0CC]XXXXX[/color] (Subtitles, comparisons) - thanks XXX!
[*][b]Source 3:[/b] [color=#B4C0CC]XXXXX[/color] (Subtitles) - thanks helper, friend!
[/size][/quote]

[b][color=#e74c3c]COMPS[/color][/b]
[color=#e74c3c]▼[/color] [url=SLOWPICSLINK]Source vs Encode[/url] [color=#e74c3c]▼[/color]
[color=#e74c3c]▼[/color] [url=SLOWPICSLINK]Source vs Encode vs XXXXX[/url] [color=#e74c3c]▼[/color]


[b][color=#e74c3c]NOTES[/color][/b]
[list]
[*]Chapters included from source.
[*]Set IDR frames on chapters with QP file.
[*]Audio lines: generated automatically from film.json.
[/list]


[b][color=#e74c3c]x264 LOGS[/color][/b]
[spoiler][code]

[/code][/spoiler]

[center][color=#e74c3c]▼[/color] Thank you all for the sources. Enjoy! [color=#e74c3c]▼[/color][/center]
"""
FOOTER = "[center][color=#e74c3c]▼[/color] Thank you all for the sources. Enjoy! [color=#e74c3c]▼[/color][/center]"

FULL_TEXT = """[center][size=14][b][color=#e74c3c]Quiet River (1971) — 1080p BluRay FLAC1.0 x264-Clear[/color][/b][/size][/center]

[size=12][b][color=#FFD700]FILE NAME:[/color][/b] Quiet.River.1971.1080p.BluRay.FLAC1.0.x264-Clear // [b][color=#FFD700]BITRATE:[/color][/b] 15001 kbps[/size]

[size=14][b][color=#e74c3c]▼ SOURCES ▼[/color][/b][/size]
[size=12][b]Source 1:[/b] [color=#8c8c8c]Quiet.River.1971.1080p.BluRay.REMUX.AVC.FLAC.1.0-REMUXER[/color] (Video, audio, subtitles and chapters) - thanks REMUXER!
[b]Source 2:[/b] [color=#8c8c8c]Quiet.River.1971.1080p.BluRay.x264-OTHER[/color] (Comparisons) - thanks OTHER![/size]

[size=14][b][color=#e74c3c]▼ RELEASE NOTES ▼[/color][/b][/size]
[size=12][b][color=#FFD700]AUDIO[/color][/b][/size]
[size=12][list]
[*]AUDIO 1 was dithered to 16-bit from 24-bit FLAC 1.0.
[/list][/size]
[size=12][b][color=#FFD700]OTHER NOTES[/color][/b][/size]
[size=12][list]
[*]Chapters included from source.
[*]Set IDR frames on chapters with QP file.
[/list][/size]

[size=14][b][color=#e74c3c]▼ COMPARISONS ▼[/color][/b][/size]
[size=12][url=https://slow.pics/c/aaaa]Source vs Encode[/url]
[url=https://slow.pics/c/bbbb]Source vs Encode vs OTHER[/url][/size]

[size=14][b][color=#e74c3c]▼ x264 LOGS ▼[/color][/b][/size]
[spoiler][code]
x264 [INFO]: frame I:500   Avg QP:15.00  size:160000
x264 [INFO]: frame P:20000 Avg QP:16.00  size:110000
x264 [INFO]: frame B:90000 Avg QP:17.00  size: 80000
encoded 110500 frames, 20.00 fps, 15000.50 kb/s, duration 1:32:05.00
[/code][/spoiler]

[center][size=14][color=#e74c3c]▼[/color] Thank you all for the sources, enjoy! [color=#e74c3c]▼[/color][/size][/center]
"""

TEXT_OF_0_11_0 = """[center][size=14][b][color=#e74c3c]Quiet River (1971) — 1080p BluRay FLAC1.0 x264-Clear[/color][/b][/size][/center]

[size=12][b][color=#e74c3c]FILE NAME:[/color][/b] Quiet.River.1971.1080p.BluRay.FLAC1.0.x264-Clear // [b][color=#e74c3c]BITRATE:[/color][/b] 15001 kbps[/size]

[size=14][b][color=#e74c3c]▼ SOURCES[/color][/b][/size]
[size=12][b]Source 1:[/b] [color=#8c8c8c]Quiet.River.1971.1080p.BluRay.REMUX.AVC.FLAC.1.0-REMUXER[/color] (Video, audio, subtitles and chapters) - thanks REMUXER!
[b]Source 2:[/b] [color=#8c8c8c]Quiet.River.1971.1080p.BluRay.x264-OTHER[/color] (Comparisons) - thanks OTHER![/size]

[size=14][b][color=#e74c3c]▼ AUDIO[/color][/b][/size]
[size=12][list]
[*]AUDIO 1 was dithered to 16-bit from 24-bit FLAC 1.0.
[/list][/size]
[size=14][b][color=#e74c3c]▼ OTHER NOTES[/color][/b][/size]
[size=12][list]
[*]Chapters included from source.
[*]Set IDR frames on chapters with QP file.
[/list][/size]
[size=14][b][color=#e74c3c]▼ COMPARISONS[/color][/b][/size]
[size=12][url=https://slow.pics/c/aaaa]Source vs Encode[/url]
[url=https://slow.pics/c/bbbb]Source vs Encode vs OTHER[/url][/size]

[size=14][b][color=#e74c3c]▼ x264 LOGS[/color][/b][/size]
[spoiler][code]
x264 [INFO]: frame I:500   Avg QP:15.00  size:160000
x264 [INFO]: frame P:20000 Avg QP:16.00  size:110000
x264 [INFO]: frame B:90000 Avg QP:17.00  size: 80000
encoded 110500 frames, 20.00 fps, 15000.50 kb/s, duration 1:32:05.00
[/code][/spoiler]

[center][size=12][color=#e74c3c]▼[/color] Thank you all for the sources. Enjoy! [color=#e74c3c]▼[/color][/size][/center]
"""

TEXT_OF_0_10_1 = """[center][size=14][b][color=#6aaccf]Quiet River (1971) — 1080p BluRay FLAC1.0 x264-Clear[/color][/b][/size][/center]

[size=12][b][color=#6aaccf]FILE NAME:[/color][/b] Quiet.River.1971.1080p.BluRay.FLAC1.0.x264-Clear // [b][color=#6aaccf]BITRATE:[/color][/b] 15001 kbps[/size]

[size=14][b][color=#e74c3c]▼ SOURCES[/color][/b][/size]
[size=12][b]Source 1:[/b] [color=#8c8c8c]Quiet.River.1971.1080p.BluRay.REMUX.AVC.FLAC.1.0-REMUXER[/color] (Video, audio, subtitles and chapters) - thanks REMUXER!
[b]Source 2:[/b] [color=#8c8c8c]Quiet.River.1971.1080p.BluRay.x264-OTHER[/color] (Comparisons) - thanks OTHER![/size]

[size=14][b][color=#e74c3c]▼ AUDIO[/color][/b][/size]
[size=12]AUDIO 1 was dithered to 16-bit from 24-bit FLAC 1.0.[/size]

[size=14][b][color=#e74c3c]▼ OTHER NOTES[/color][/b][/size]
[size=12]Chapters included from source.
Set IDR frames on chapters with QP file.[/size]

[size=14][b][color=#e74c3c]▼ COMPARISONS[/color][/b][/size]
[size=12][url=https://slow.pics/c/aaaa]Source vs Encode[/url]
[url=https://slow.pics/c/bbbb]Source vs Encode vs OTHER[/url][/size]

[size=14][b][color=#e74c3c]▼ x264 LOGS[/color][/b][/size]
[spoiler][code]
x264 [INFO]: frame I:500   Avg QP:15.00  size:160000
x264 [INFO]: frame P:20000 Avg QP:16.00  size:110000
x264 [INFO]: frame B:90000 Avg QP:17.00  size: 80000
encoded 110500 frames, 20.00 fps, 15000.50 kb/s, duration 1:32:05.00
[/code][/spoiler]

[center][size=12][color=#e74c3c]▼[/color] Thank you all for the sources. Enjoy! [color=#e74c3c]▼[/color][/size][/center]
"""

TEXT_OF_0_10_0 = """[center][size=22][b][color=#6aaccf]Quiet River (1971)[/color][/b][/size]
[color=#B4C0CC]1080p • BluRay • FLAC1.0 • x264-Clear[/color]
[color=#6aaccf]────────────────────────[/color][/center]

[quote][b][color=#6aaccf]FILE NAME:[/color][/b] Quiet.River.1971.1080p.BluRay.FLAC1.0.x264-Clear // [b][color=#6aaccf]BITRATE:[/color][/b] 15001 kbps[/quote]

[size=18][b][color=#6aaccf]█ SOURCES USED[/color][/b][/size]
[b]Source 1:[/b] [color=#B4C0CC]Quiet.River.1971.1080p.BluRay.REMUX.AVC.FLAC.1.0-REMUXER[/color] • Video, audio, subtitles and chapters • thanks REMUXER!
[b]Source 2:[/b] [color=#B4C0CC]Quiet.River.1971.1080p.BluRay.x264-OTHER[/color] • Comparisons • thanks OTHER!

[size=18][b][color=#6aaccf]█ RELEASE NOTES[/color][/b][/size]
[b][color=#1abc9c]// AUDIO //[/color][/b]
[list]
[*]AUDIO 1 was dithered to 16-bit from 24-bit FLAC 1.0.
[/list]
[b][color=#9b59b6]// CHAPTERS //[/color][/b]
[list]
[*]Chapters included from source.
[*]Set IDR frames on chapters with QP file.
[/list]

[size=18][b][color=#6aaccf]█ COMPARISONS[/color][/b][/size]
[color=#e74c3c]▼[/color] [url=https://slow.pics/c/aaaa]Source vs Encode[/url] [color=#e74c3c]▼[/color]
[color=#e74c3c]▼[/color] [url=https://slow.pics/c/bbbb]Source vs Encode vs OTHER[/url] [color=#e74c3c]▼[/color]

[size=18][b][color=#6aaccf]█ TECHNICAL LOGS[/color][/b][/size]
[b][color=#e74c3c]x264 LOGS[/color][/b]
[spoiler][code]
x264 [INFO]: frame I:500   Avg QP:15.00  size:160000
x264 [INFO]: frame P:20000 Avg QP:16.00  size:110000
x264 [INFO]: frame B:90000 Avg QP:17.00  size: 80000
encoded 110500 frames, 20.00 fps, 15000.50 kb/s, duration 1:32:05.00
[/code][/spoiler]

""" + FOOTER + "\n"

# What versions before 0.10 wrote. OLD_TEMPLATE still gives this layout, with today's source rows.
OLD_TEXT = """[center][b][color=#6aaccf]Quiet River (1971) — 1080p BluRay FLAC1.0 x264-Clear[/color][/b][/center]

[quote][b][color=#6aaccf]FILE NAME:[/color][/b] Quiet.River.1971.1080p.BluRay.FLAC1.0.x264-Clear // [b][color=#6aaccf]BITRATE:[/color][/b] 15001 kbps[/quote]

[quote][size=12][*][b]Source 1:[/b] [color=#B4C0CC]Quiet.River.1971.1080p.BluRay.REMUX.AVC.FLAC.1.0-REMUXER[/color] (Video, audio, subtitles and chapters) - thanks REMUXER!
[*][b]Source 2:[/b] [color=#B4C0CC]Quiet.River.1971.1080p.BluRay.x264-OTHER[/color] (Comparisons) - thanks OTHER!
[/size][/quote]

[b][color=#e74c3c]COMPS[/color][/b]
[color=#e74c3c]▼[/color] [url=https://slow.pics/c/aaaa]Source vs Encode[/url] [color=#e74c3c]▼[/color]
[color=#e74c3c]▼[/color] [url=https://slow.pics/c/bbbb]Source vs Encode vs OTHER[/url] [color=#e74c3c]▼[/color]

[b][color=#e74c3c]NOTES[/color][/b]
[list]
[*]AUDIO 1 was dithered to 16-bit from 24-bit FLAC 1.0.
[*]Chapters included from source.
[*]Set IDR frames on chapters with QP file.

[/list]

[b][color=#e74c3c]x264 LOGS[/color][/b]
[spoiler][code]
x264 [INFO]: frame I:500   Avg QP:15.00  size:160000
x264 [INFO]: frame P:20000 Avg QP:16.00  size:110000
x264 [INFO]: frame B:90000 Avg QP:17.00  size: 80000
encoded 110500 frames, 20.00 fps, 15000.50 kb/s, duration 1:32:05.00
[/code][/spoiler]

""" + FOOTER + "\n"


def rows_of_today(text: str) -> str:
    text = text.replace("[*][b]Source", "[b]Source").replace("#B4C0CC", "#8c8c8c")
    return text.replace("[color=#e74c3c]▼[/color] [url", "[url").replace("[/url] [color=#e74c3c]▼[/color]", "[/url]")


def log_text(kbps: float) -> str:
    return "\n".join([
        "x264 [INFO]: frame I:500   Avg QP:15.00  size:160000",
        "x264 [INFO]: frame P:20000 Avg QP:16.00  size:110000",
        "x264 [INFO]: frame B:90000 Avg QP:17.00  size: 80000",
        "encoded 110500 frames, 20.00 fps, %.2f kb/s, duration 1:32:05.00" % kbps,
    ]) + "\n"


class DescribeCase(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="enkode-describe-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.work = self.root / "work"
        self.tools = self.root / "tools"
        self.media = self.root / "media"
        for folder in (self.work, self.tools, self.media):
            folder.mkdir()
        self.network = mock.patch.object(proofs.request, "build_opener", side_effect=AssertionError("nothing may be uploaded")).start()
        self.addCleanup(mock.patch.stopall)
        for name, value in (("WORKROOT", self.work), ("TOOLS", self.tools), ("ENGINE_DIR", ROOT), ("VSPY", Path(sys.executable))):
            patcher = mock.patch.object(paths, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def film(self, name="Quiet.River.1971.1080p.BluRay.FLAC1.0.x264-Clear", *, kbps=15000.5, percent=60,
             source="Quiet.River.1971.1080p.BluRay.REMUX.AVC.FLAC.1.0-REMUXER.mkv", title="Quiet River (1971)",
             extra=("Quiet.River.1971.1080p.BluRay.x264-OTHER.mkv|OTHER|+12",), links=("aaaa", "bbbb"), **fields) -> Path:
        d = self.work / name
        d.mkdir()
        source_path = self.media / source
        source_path.parent.mkdir(parents=True, exist_ok=True)
        source_path.write_bytes(b"s" * 1000)
        cfg = {"name": name, "source": str(source_path), "codec": "x264", "video": {"height": 1080},
               "audio": [{"engine": "flac", "fmt": "flac", "src": "FLAC", "label": "1.0", "bits": 24}]}
        if title:
            cfg["title"] = title
        if extra is not None:
            cfg["compare"] = {"baked": False, "extra": [str(self.media / x) for x in extra], "labels": True}
        if links:
            cfg["links"] = {"slowpics": ["https://slow.pics/c/" + x for x in links]}
        cfg.update(fields)
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
        (d / "qpfile.txt").write_text("0 I\n", encoding="utf-8")
        (d / "chapters.xml").write_text("<Chapters/>", encoding="utf-8")
        self.encode(d, kbps, percent)
        return d

    def encode(self, d: Path, kbps: float, percent: int) -> None:
        (d / "x264.log").write_text(log_text(kbps), encoding="utf-8")
        (d / (d.name + ".mkv")).write_bytes(b"f" * percent * 10)

    def run_cli(self, *argv: str) -> str:
        out = io.StringIO()
        with mock.patch.object(sys, "argv", ["film.py", *map(str, argv)]), contextlib.redirect_stdout(out):
            cli.main()
        return out.getvalue()

    def fails(self, *argv: str, code: int = 1) -> str:
        out = io.StringIO()
        with mock.patch.object(sys, "argv", ["film.py", *map(str, argv)]), contextlib.redirect_stdout(out), \
                self.assertRaises(SystemExit) as caught:
            cli.main()
        self.assertEqual(caught.exception.code, code)
        return out.getvalue()

    def show(self, d: Path, *argv: str) -> dict:
        return json.loads(self.run_cli("describe", "--json", "--dir", d, *argv))

    def save(self, d: Path, payload: dict, *argv: str) -> dict:
        path = self.root / "payload.json"
        path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        return json.loads(self.run_cli("describe", "--save", "@%s" % path, "--json", "--dir", d, *argv))

    def text(self, d: Path) -> str:
        return (d / "descriere.txt").read_text(encoding="utf-8")

    def codes(self, shown: dict) -> list[str]:
        return [w["code"] for w in shown["warnings"]]


class ReleaseNames(unittest.TestCase):
    def test_group_is_the_suffix_after_the_last_dash(self) -> None:
        cases = {
            "Film.1990.BluRay.1080p.x264.DTS-HD.MA.1.0-LK@GRPB": "LK@GRPB",
            "The Film.1985.JPN.Disc1.BluRay.1080p.AVC.LPCM2.0-FFansDIY@至尊宝": "FFansDIY@至尊宝",
            "Film 2 la suite 1970 1080p VoStFr X264 AAC-mHDgz.mkv": "mHDgz",
            "Film.1990.1080p.BluRay.x264-GROUP[site]": "GROUP",
            "Film 99 2023 1080p BluRay REMUX AVC DTS-HD MA 5.1": "",
            "Film.1970.576p.DVDRip.AC3.x264": "",
            "Film.1990.1080p.WEB-DL": "",
            "Film.1990.1080p.Blu-ray": "",
            "iTunes, MUBI": "",
        }
        for name, group in cases.items():
            with self.subTest(name):
                self.assertEqual(describe.release_group(name), group)

    def test_name_is_the_stem_or_the_release_folder(self) -> None:
        cases = {
            r"F:\Downloads\Film.1990.BluRay.REMUX-LHD.mkv": "Film.1990.BluRay.REMUX-LHD",
            # scene file in a properly cased folder; a folder with the title in another script in front
            r"F:\T\Film.1990.1080p.BluRay.H264-GRPA\film.1990.1080p.bluray.h264-grpa.mkv":
                "Film.1990.1080p.BluRay.H264-GRPA",
            r"F:\T\火柴.Film.1990.BluRay.1080p-LK@GRPB\Film.1990.BluRay.1080p-LK@GRPB.mkv": "火柴.Film.1990.BluRay.1080p-LK@GRPB",
            r"F:\T\Film.1990.COMPLETE.BluRay-DISC\BDMV\STREAM\00001.m2ts": "Film.1990.COMPLETE.BluRay-DISC",
            r"E:\sources\Fight for City\ep1.mkv": "ep1",
            "/data/_for_comparisons/Film.1990.1080p.BluRay-A.mkv": "Film.1990.1080p.BluRay-A",
        }
        for path, name in cases.items():
            with self.subTest(path):
                self.assertEqual(describe.release_name(path), name)


class Build(DescribeCase):
    def test_everything_is_filled_in_from_the_film(self) -> None:
        shown = self.show(self.film())
        self.assertEqual(shown["text"], FULL_TEXT)
        self.assertEqual(shown["warnings"], [])
        self.assertFalse(shown["has_model"])
        self.assertIsNone(shown["current"])

    def test_old_literal_template_gives_the_same_text(self) -> None:
        (self.tools / "description_template.txt").write_text(OLD_TEMPLATE, encoding="utf-8")
        d = self.film()
        shown = self.show(d)
        self.assertEqual(shown["text"], rows_of_today(OLD_TEXT))
        self.assertEqual([c["value"] for c in shown["memory"]["credits"]], ["helper", "friend"])

    def test_empty_sections_and_unknown_numbers_leave_no_placeholder(self) -> None:
        for template in (STOCK_TEMPLATE, OLD_TEMPLATE):
            (self.tools / "description_template.txt").write_text(template, encoding="utf-8")
            d = self.film("Bare.1990.%d.1080p.BluRay.x264-Clear" % len(template), links=(), extra=None, title="Bare",
                          chapters=False, audio=[])
            for name in ("x264.log", "qpfile.txt", d.name + ".mkv"):
                (d / name).unlink()
            text = self.show(d)["text"]
            for word in ("COMP", "NOTES", "LOGS", "REPACK", "BITRATE", "XXX", "SLOWPICSLINK", "{{", "{%", "[list]", "[code]"):
                self.assertNotIn(word, text)
            self.assertIn("Source 1:", text)
            self.assertIn("enjoy!", text.lower())

    def test_text_typed_by_the_user_is_never_read_as_a_template(self) -> None:
        d = self.film()
        shown = self.save(d, {"notes": [{"text": r"Path C:\new\1 and {{ title }} {% if x %}"}]})
        self.assertIn(r"Path C:\new\1 and {{ title }} {% if x %}", shown["text"])

    def test_baked_comparison_and_x265(self) -> None:
        d = self.film(codec="x265", compare={"baked": True, "extra": [str(self.media / "A.1990.1080p-GRP.mkv") + "|GRP"], "labels": True})
        (d / "x265.log").write_text("encoded 100 frames in 10.00s (2.00 fps), 9000.10 kb/s, Avg QP:20.00\n", encoding="utf-8")
        text = self.show(d)["text"]
        self.assertIn("]Source vs Source Baked vs Encode vs GRP[/url]", text)
        self.assertIn("x265 LOGS", text)

    def test_missing_link_is_a_row_and_a_warning_but_not_text(self) -> None:
        shown = self.show(self.film(links=("aaaa",)))
        self.assertEqual([(r["id"], r["url"]) for r in shown["model"]["comps"]],
                         [("comp-1", "https://slow.pics/c/aaaa"), ("comp-2", "")])
        self.assertNotIn("Source vs Encode vs", shown["text"])
        self.assertIn("link_missing", self.codes(shown))

    def test_plain_comparison_made_last_keeps_the_releases_from_the_history(self) -> None:
        extra = str(self.media / "Quiet.River.1971.1080p.BluRay.x264-OTHER.mkv") + "|OTHER|1"
        d = self.film(compare={"baked": False, "extra": [], "labels": True},
                      compare_history=[{"baked": False, "extra": [extra], "labels": True, "at": "2026-01-01T00:00:00"}])
        rows = self.show(d)["model"]["comps"]
        self.assertEqual([(r["id"], r["title"], r["url"][-4:]) for r in rows],
                         [("comp-2", "Source vs Encode", "bbbb"), ("comp-1", "Source vs Encode vs OTHER", "aaaa")])

    def test_no_size_note_is_generated_without_a_measurable_source_video(self) -> None:
        d = self.film()
        self.run_cli("descriere", "--dir", d)
        Path(read_film(d)["source"]).unlink()
        shown = self.show(d)
        self.assertNotIn("Encode size", shown["text"])
        self.assertNotIn("size", [row["key"] for row in shown["model"]["notes"]])
        self.encode(d, 9000, 30)
        self.assertNotIn("Encode size", self.show(d)["text"])

    def test_an_offline_source_no_longer_reports_a_missing_size_note(self) -> None:
        d = self.film(source="Offline-GRP.mkv")
        (self.media / "Offline-GRP.mkv").unlink()
        shown = self.show(d)
        self.assertNotIn("size_missing", self.codes(shown))
        self.assertNotIn("that of source", shown["text"])
        self.encode(d, 9000, 30)
        self.assertNotIn("that of source", self.show(d)["text"])

    def test_video_bitrate_is_rounded_and_compared_with_the_source_video(self) -> None:
        d = self.film(kbps=15153.93)
        with mock.patch.object(description, "source_video_kbps", return_value=19878):
            shown = self.show(d)
        self.assertIn("BITRATE:[/color][/b] 15154 kbps", shown["text"])
        note = "Encoded video bitrate is 76% of the source video bitrate."
        self.assertIn(note, shown["text"])
        # Only the encoder's video bitrate is wanted; the whole-file size share is not a second note.
        self.assertNotIn("Encode size", shown["text"])
        self.assertNotIn("that of source", shown["text"])
        self.assertNotIn("size", [row["key"] for row in shown["model"]["notes"]])
        self.assertEqual(next(row for row in shown["model"]["notes"] if row["key"] == "video-share")["auto"], note)
        self.assertEqual(shown["warnings"], [])

    def test_an_old_size_note_is_replaced_by_the_video_bitrate_note(self) -> None:
        d = self.film(kbps=15153.93)
        (d / "descriere.txt").write_text(FULL_TEXT, encoding="utf-8")
        with mock.patch.object(description, "source_video_kbps", return_value=19878):
            shown = self.show(d)
        self.assertIn("Encoded video bitrate is 76% of the source video bitrate.", shown["text"])
        self.assertNotIn("Encode size", shown["text"])
        self.assertNotIn("size", [row["key"] for row in shown["model"]["notes"]])

    def write_points(self, d: Path, kbps: float, where: str) -> None:
        (d / "tests").mkdir(exist_ok=True)
        (d / "tests" / "crf_points.json").write_text(json.dumps({"src_kbps": kbps, "src_from": where}), encoding="utf-8")

    def packets_measured(self, d: Path, kbps: float) -> None:
        """What film plot and the mux leave behind after reading the whole source."""
        source = Path(read_film(d)["source"])
        charts.save_source_bitrate(d, source, [kbps - 5000, kbps + 5000])

    def test_the_bitrate_of_the_test_sample_is_not_the_bitrate_of_the_source(self) -> None:
        # The Big City: the remux has no BPS tag; 25452 kb/s is the rate of 30 test scenes, not of the film.
        d = self.film(kbps=19606.31)
        self.write_points(d, 25452, "sample")
        with mock.patch.object(description, "source_video_kbps", return_value=None):
            shown = self.show(d)
            self.assertNotIn("of the source video bitrate", shown["text"])
            self.assertIn("source_bitrate_unknown", self.codes(shown))     # says how to get the note
            self.packets_measured(d, 25800)
            self.assertIn("Encoded video bitrate is 76% of the source video bitrate.", self.show(d)["text"])

    def test_a_track_bitrate_kept_by_the_tests_is_used(self) -> None:
        d = self.film(kbps=19606.31)
        self.write_points(d, 25800, "track")
        with mock.patch.object(description, "source_video_kbps", return_value=None):
            self.assertIn("Encoded video bitrate is 76% of the source video bitrate.", self.show(d)["text"])

    def test_the_measured_source_bitrate_works_offline_and_only_for_its_file(self) -> None:
        d = self.film(kbps=19606.31)
        source = Path(read_film(d)["source"])
        with mock.patch.object(description, "source_video_kbps", return_value=None):
            self.packets_measured(d, 25800)
            source.rename(source.with_suffix(".away"))
            self.assertIn("is 76% of the source", self.show(d)["text"])
            source.write_bytes(b"another cut of the film")
            self.assertNotIn("of the source video bitrate", self.show(d)["text"])

    def test_a_sample_bitrate_saved_by_an_older_version_is_replaced(self) -> None:
        d = self.film(kbps=19606.31)
        self.write_points(d, 25452, "sample")
        cfg = read_film(d)
        cfg["description"] = {"facts": {"source": cfg["source"], "source_bytes": 1000, "source_video_kbps": 25452.0}}
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
        (d / "descriere.txt").write_text(FULL_TEXT.replace("AUDIO 1 was", "Encoded video bitrate is 77% of the source video bitrate.\n[*]AUDIO 1 was"),
                                         encoding="utf-8")
        source = Path(cfg["source"])
        with mock.patch.object(description, "source_video_kbps", return_value=None):
            for online in (True, False):
                with self.subTest(online=online):
                    if not online:
                        source.unlink()
                    shown = self.show(d)
                    self.assertNotIn("77%", shown["text"])
                    self.assertIn("source_bitrate_unknown", self.codes(shown))
                    self.assertEqual(shown["changes"][0]["what"], "bitrate")      # nothing to put in place of the 77%
                    self.assertNotIn("video bitrate", [c["what"] for c in shown["changes"]])
            source.write_bytes(b"s" * 1000)
            self.packets_measured(d, 25800)
            shown = self.show(d)
            self.assertEqual([(c["old"], c["new"]) for c in shown["changes"] if c["what"] == "video bitrate"], [("77%", "76%")])
            self.assertNotIn("source_bitrate_unknown", self.codes(shown))
            self.run_cli("descriere", "--force", "--dir", d)
        facts = read_film(d)["description"]["facts"]
        self.assertEqual((facts["source_video_kbps"], facts["source_video_from"]), (25800.0, "packets"))

    def test_a_track_bitrate_saved_by_an_older_version_is_kept_offline(self) -> None:
        d = self.film(kbps=19606.31)
        cfg = read_film(d)
        cfg["description"] = {"facts": {"source": cfg["source"], "source_bytes": 1000, "source_video_kbps": 25800.123}}
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
        Path(cfg["source"]).unlink()
        self.assertIn("is 76% of the source", self.show(d)["text"])

    def test_a_manually_added_copy_of_the_video_share_becomes_the_generated_note_once(self) -> None:
        d = self.film(kbps=19606.31)
        self.write_points(d, 25800, "track")
        note = "Encoded video bitrate is 76% of the source video bitrate."
        cfg = read_film(d)
        cfg["description"] = {"notes": {"custom": [note.replace("76", "77"), "A note of my own."]}}
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
        with mock.patch.object(description, "source_video_kbps", return_value=None):
            shown = self.show(d)
            self.assertEqual(shown["text"].count("of the source video bitrate"), 1)
            self.assertEqual([row["key"] for row in shown["model"]["notes"] if row["origin"] == "custom"], ["custom-1"])
            self.assertIn("A note of my own.", shown["text"])
            self.run_cli("descriere", "--dir", d)
        saved = read_film(d)["description"]["notes"]
        self.assertEqual(saved.get("custom"), ["A note of my own."])
        self.assertEqual((d / "descriere.txt").read_text(encoding="utf-8").count(note), 1)

    def test_notes_are_grouped_in_the_reading_order_with_the_right_sections(self) -> None:
        d = self.film(video={"height": 1080, "width": 1444, "crop": [238, 238, 0, 0]},
                      info={"width": 1920, "height": 1080})
        model = self.show(d)["model"]
        model["notes"].append({"text": "English subtitles OCR-ed from Source 1.", "section": "subtitles"})
        model["notes"].append({"text": "A custom picture note.", "section": "video"})
        shown = self.save(d, model)
        text = shown["text"]

        headings = ["]VIDEO[", "]AUDIO[", "]SUBTITLES[", "]OTHER NOTES["]
        self.assertEqual([text.index(heading) for heading in headings], sorted(text.index(heading) for heading in headings))
        video = text[text.index(headings[0]):text.index(headings[1])]
        audio = text[text.index(headings[1]):text.index(headings[2])]
        subtitles = text[text.index(headings[2]):text.index(headings[3])]
        other = text[text.index(headings[3]):text.index("x264 LOGS")]
        self.assertIn("AUDIO 1 was dithered to 16-bit", audio)
        self.assertNotIn("AUDIO 1", video + subtitles + other)
        self.assertIn("Cropped 238 px", video)
        self.assertIn("A custom picture note.", video)
        self.assertIn("English subtitles OCR-ed", subtitles)
        self.assertNotIn("English subtitles", video + audio + other)
        self.assertIn("Chapters included", other)
        self.assertIn("Set IDR frames", other)

        sections = {row["key"]: row["section"] for row in shown["model"]["notes"]}
        self.assertEqual(sections["crop"], "video")
        self.assertEqual(sections["audio-1"], "audio")
        self.assertEqual(sections["chapters"], "other")
        self.assertEqual(sections["qpfile"], "other")
        custom = {row["text"]: row["section"] for row in shown["model"]["notes"] if row["origin"] == "custom"}
        self.assertEqual(custom, {
            "English subtitles OCR-ed from Source 1.": "subtitles",
            "A custom picture note.": "video",
        })
        notes = read_film(d)["description"]["notes"]
        self.assertEqual(notes["custom_sections"], ["subtitles", "video"])
        self.assertEqual([row["text"] for row in self.show(d)["model"]["notes"]],
                         [row["text"] for row in shown["model"]["notes"]])
        again = self.save(d, self.show(d)["model"])
        self.assertEqual(again["text"], text)

    def test_legacy_own_notes_get_a_topic_section_without_guessing_ambiguous_ones(self) -> None:
        d = self.film()
        custom = [
            "English subtitles OCR-ed from Source 1.",
            "Audio track was downmixed from the 5.1 mix.",
            "Cropped and resized to the active picture.",
            "REPACK: Re-encoded with more B-Frames.",
            "Audio and subtitles were both checked.",
        ]
        cfg = read_film(d)
        cfg["description"] = {"notes": {"custom": custom}}
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
        shown = self.show(d)
        sections = {row["text"]: row["section"] for row in shown["model"]["notes"] if row["origin"] == "custom"}
        self.assertEqual(sections, {
            "English subtitles OCR-ed from Source 1.": "subtitles",
            "Audio track was downmixed from the 5.1 mix.": "audio",
            "Cropped and resized to the active picture.": "video",
            "REPACK: Re-encoded with more B-Frames.": "repack",
            "Audio and subtitles were both checked.": "other",
        })
        order = ["FILE NAME", "▼ REPACK REASON ▼[/color][/b][/size]\n[size=12]Re-encoded with more B-Frames.[/size]", "▼ SOURCES ▼", "▼ RELEASE NOTES ▼", "]VIDEO[",
                 "]AUDIO[", "]SUBTITLES[", "]OTHER NOTES[", "▼ COMPARISONS ▼", "▼ x264 LOGS ▼"]
        self.assertEqual([x for x in order if x not in shown["text"]], [])
        self.assertEqual(sorted(order, key=shown["text"].index), order)

        self.run_cli("descriere", "--dir", d)
        saved = read_film(d)["description"]["notes"]
        self.assertEqual(saved["custom_sections"], ["repack", "video", "audio", "subtitles", "other"])
        again = self.show(d)["model"]
        self.assertEqual({row["text"]: row["section"] for row in again["notes"] if row["origin"] == "custom"}, sections)


class CapturedLinks(DescribeCase):
    """link-add remembers what was being compared, so the titles do not depend on the order of the links."""

    def compare(self, d: Path, *extra: str, baked: bool = False) -> None:
        cfg = read_film(d)
        cfg["compare"] = {"baked": baked, "extra": [str(self.media / x) for x in extra], "labels": True}
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")

    def rows(self, d: Path) -> list[tuple]:
        return [(r["id"], r["title"], r["url"].rpartition("/")[2]) for r in self.show(d)["model"]["comps"]]

    def add(self, d: Path, code: str) -> None:
        self.run_cli("link-add", "https://slow.pics/c/" + code, "--dir", d)

    def test_link_add_stores_the_comparison(self) -> None:
        d = self.film(links=(), extra=("A.1990.1080p.BluRay.x264-AAA.mkv|AAA (WEB) | -3", "B.1990.1080p.BluRay.x264-BBB.mkv|+7"))
        self.add(d, "one")
        self.compare(d, baked=True)
        self.add(d, "two")
        links = read_film(d)["links"]
        self.assertEqual(links["slowpics"], ["https://slow.pics/c/one", "https://slow.pics/c/two"])
        meta = links["slowpics_meta"]
        self.assertEqual({k: (v["labels"], v["baked"]) for k, v in meta.items()},
                         {"https://slow.pics/c/one": (["AAA (WEB)", "BBB"], False), "https://slow.pics/c/two": ([], True)})
        self.assertRegex(meta["https://slow.pics/c/one"]["at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$")
        before = (d / "film.json").read_bytes()
        self.add(d, "one")
        self.assertEqual((d / "film.json").read_bytes(), before)

    def test_unknown_comparison_is_not_stored_as_a_plain_one(self) -> None:
        d = self.film(links=(), extra=None)
        self.add(d, "one")
        self.assertEqual(read_film(d)["links"], {"slowpics": ["https://slow.pics/c/one"]})

    def test_titles_follow_what_was_compared(self) -> None:
        d = self.film(links=())
        self.add(d, "other")
        self.assertEqual(self.rows(d), [("comp-2", "Source vs Encode", ""), ("comp-1", "Source vs Encode vs OTHER", "other")])
        self.compare(d)
        self.add(d, "plain")
        expected = [("comp-2", "Source vs Encode", "plain"), ("comp-1", "Source vs Encode vs OTHER", "other")]
        self.assertEqual(self.rows(d), expected)
        # a list changed after the upload does not rename the upload
        self.compare(d, "C.1990.1080p.BluRay.x264-CCC.mkv|CCC")
        self.assertEqual(self.rows(d), expected)
        self.assertNotIn("comp_label_unknown", self.codes(self.show(d)))

    def test_older_links_take_the_title_that_is_left(self) -> None:
        d = self.film(links=("old",))
        self.compare(d)
        cfg = read_film(d)
        cfg["compare_history"] = [{"baked": False, "extra": [str(self.media / "Q.1971.1080p-OTHER.mkv") + "|OTHER"], "labels": True}]
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
        self.add(d, "plain")
        self.assertEqual(self.rows(d), [("comp-2", "Source vs Encode", "plain"), ("comp-1", "Source vs Encode vs OTHER", "old")])

    def test_a_comparison_that_was_never_uploaded_adds_no_source(self) -> None:
        d = self.film(links=())
        self.compare(d)
        cfg = read_film(d)
        cfg["compare_history"] = [{"baked": False, "extra": [str(self.media / "Q.1971.1080p-OTHER.mkv") + "|OTHER"], "labels": True}]
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
        self.add(d, "one")
        self.add(d, "two")
        self.assertEqual(len(self.show(d)["model"]["sources"]), 1)
        self.assertEqual([title for _id, title, _url in self.rows(d)], ["Source vs Encode"] * 2)


class OwnReleases(DescribeCase):
    """The user's earlier encodes may be compared, but they are not sources and nobody thanks them."""

    def test_own_files_are_only_a_label(self) -> None:
        names = ("Quiet.River.1971.1080p.x264-Clear.mkv", "Quiet.River.1971.720p.x264-Smallv2.mkv", "Quiet.River.1971.576p.x264-Clear2.mkv")
        own = [str(self.media / x) + "|old%d|+1" % n for n, x in enumerate(names, 1)]
        in_work = str(self.work / "Other.Film" / "test.x264-WHO.mkv") + "|test"
        other = str(self.media / "Quiet.River.1971.1080p.BluRay.x264-OTHER.mkv") + "|OTHER"
        d = self.film(compare={"baked": False, "extra": [*own, in_work, other], "labels": True})
        shown = self.show(d)
        self.assertEqual([r["name"] for r in shown["model"]["sources"]],
                         ["Quiet.River.1971.1080p.BluRay.REMUX.AVC.FLAC.1.0-REMUXER", "Quiet.River.1971.1080p.BluRay.x264-OTHER"])
        self.assertIn("]Source vs Encode vs old1 vs old2 vs old3 vs test vs OTHER[/url]", shown["text"])
        self.assertNotRegex(shown["text"], "thanks (ZZ|kH|WHO)")
        self.assertEqual(shown["warnings"], [])

    def test_final_of_a_moved_film_folder_is_not_another_release(self) -> None:
        # no saved comparison: the list is recovered from compare.vpy, which has the old path of the final
        d = self.film(extra=None)
        files = (read_film(d)["source"], r"D:\old_work\%s\%s.mkv" % (d.name, d.name), str(self.media / "Q.1971.1080p-OTHER.mkv"))
        (d / "compare.vpy").write_text("".join('c%d = core.bs.VideoSource(r"%s")\n' % x for x in enumerate(files)), encoding="utf-8")
        shown = self.show(d)
        self.assertEqual([r["title"] for r in shown["model"]["comps"]], ["Source vs Encode", "Source vs Encode vs OTHER"])
        self.assertEqual(len(shown["model"]["sources"]), 2)

    def test_rows_from_before_the_rule_go_away(self) -> None:
        extra = str(self.media / "Quiet.River.1971.1080p.x264-Clear.mkv") + "|old"
        d = self.film(compare={"baked": False, "extra": [extra], "labels": True}, description={"sources": [
            {"id": "remux", "origin": "remux"},
            {"id": "compare-12345678", "origin": "compare", "name": "Quiet.River.1971.1080p.x264-Clear", "provides": "Subtitles",
             "credit": "Clear", "edited": ["provides"]}]})
        self.assertEqual(len(self.show(d)["model"]["sources"]), 1)
        text = FULL_TEXT.replace("Quiet.River.1971.1080p.BluRay.x264-OTHER", "Quiet.River.1971.1080p.x264-Clear").replace("thanks OTHER", "thanks Clear")
        (d / "descriere.txt").write_text(text, encoding="utf-8")
        self.assertEqual(len(self.show(d, "--import")["model"]["sources"]), 1)
        memory = self.show(self.film("Next.1080p.BluRay.x264-Clear", extra=None))["memory"]
        self.assertNotIn("Clear", json.dumps([memory["names"], memory["credits"]]))

    def test_an_own_remux_stays_the_source_without_thanks(self) -> None:
        shown = self.show(self.film(source="Quiet.River.1971.1080p.BluRay.REMUX-Clear.mkv"))
        self.assertIn("Quiet.River.1971.1080p.BluRay.REMUX-Clear[/color] (Video, audio, subtitles and chapters)\n", shown["text"])
        self.assertNotIn("source_no_credit", self.codes(shown))


class Layout(unittest.TestCase):
    GOLDEN = ROOT / "app" / "src" / "test" / "descriptionGolden.json"

    def test_the_app_and_the_engine_write_the_same_text(self) -> None:
        """The app fills `frame` itself. After a change here, write the new frame and text into the file."""
        g = json.loads(self.GOLDEN.read_text(encoding="utf-8"))
        notes: dict[str, list[str]] = {}
        for section, text in g["notes"]:
            notes.setdefault(section, []).append(text)
        logs = [("x264", None, g["log"])]
        self.assertEqual(description.description_frame(STOCK_TEMPLATE, g["head"], logs), g["frame"])
        self.assertEqual(description.render_description(STOCK_TEMPLATE, g["head"], g["sources"], g["comps"], notes, logs,
                                                        extra_comps=g["proofs"]), g["text"])

    def test_release_notes_have_a_title_only_when_there_are_any(self) -> None:
        for notes, want in (({"repack": ["REPACK: New source."]}, False), ({"other": ["Mine."]}, True), ({}, False)):
            with self.subTest(notes):
                text = description.render_description(STOCK_TEMPLATE, {"title": "F"}, [], [], notes, [])
                self.assertEqual("RELEASE NOTES" in text, want)

    def test_the_built_in_template_is_the_shipped_one(self) -> None:
        self.assertEqual(description.DEFAULT_TEMPLATE, STOCK_TEMPLATE)

    def test_topics_by_text(self) -> None:
        for text, want in (("Subtitles synced with ffsubsync.", "subtitles"), ("The commentary track is from Source 2.", "audio"),
                           ("REPACK2 - new source.", "repack"), ("Repacked nothing.", "other"), ("Chapters by hand.", "other")):
            with self.subTest(text):
                self.assertEqual(description.infer_note_section(text), want)

    def test_the_title_and_file_name_are_whole(self) -> None:
        facts = {"kbps": None}
        for name, title, year in (
            ("L.Armée.des.ombres.1969.1080p.UHD.BluRay.DV.HDR10.FLAC1.0.x265-ZZiro", "L Armée des ombres", "1969"),
            ("Show.S01E02.1080p.BluRay.x264-Clear", "Show S01E02", ""), ("Bare", "Bare", "")):
            with self.subTest(name):
                head = description.film_head({"name": name}, Path(name), facts)
                self.assertEqual((head["title"], head["year"], head["basename_no_ext"]), (title, year, name))
        head = description.film_head({"name": "L.Armée.1969.1080p.x265-Q", "title": "L'Armée des ombres (1969)"}, Path("x"), facts)
        self.assertEqual((head["title"], head["tail"]), ("L'Armée des ombres", "1080p x265-Q"))

    def test_every_title_and_every_text_has_one_style(self) -> None:
        g = json.loads(self.GOLDEN.read_text(encoding="utf-8"))
        self.assertEqual(set(re.findall(r"\[size=(\d+)\]", g["text"])), {"12", "14"})
        self.assertEqual(set(re.findall(r"\[color=(#\w+)\]", g["text"])), {"#e74c3c", "#FFD700", "#8c8c8c"})
        titles = [line for line in g["text"].splitlines() if "▼" in line and "enjoy" not in line]
        self.assertGreater(len(titles), 4)
        for line in titles:
            self.assertRegex(line, r"^\[size=14\]\[b\]\[color=#e74c3c\]▼ [^\[]+ ▼\[/color\]\[/b\]\[/size\]$")
        self.assertNotIn("[quote]", g["text"])
        for part in re.split(r"(?=\[size=14\])", g["text"])[1:]:       # notes have bullets, sources and links do not
            self.assertEqual("[*]" in part, "▼ RELEASE NOTES ▼" in part, part)

    def test_source_rows_of_both_versions_are_read(self) -> None:
        row = {"name": "A.B-C (x)", "provides": "Subtitles (French), commentary", "credit": "x and y"}
        self.assertEqual(description.parse_source_line(description.source_line(2, row)), dict(row, number=2))
        old = "[b]Source 2:[/b] [color=#B4C0CC]A.B-C (x)[/color] • Subtitles (French), commentary • thanks x and y!"
        self.assertEqual(description.parse_source_line(old), dict(row, number=2))
        bare = {"name": "MUBI", "provides": "", "credit": "z"}
        for line in (description.source_line(1, bare), "[b]Source 1:[/b] [color=#B4C0CC]MUBI[/color] • thanks z!"):
            self.assertEqual(description.parse_source_line(line), dict(bare, number=1))


class Save(DescribeCase):
    def test_edits_survive_a_new_encode_and_a_new_comparison(self) -> None:
        d = self.film()
        model = self.show(d)["model"]
        model["sources"][0]["credit"] = "REMUXER and friends"
        model["sources"].append({"name": "iTunes, MUBI", "provides": "Subtitles", "credit": "helper"})
        next(row for row in model["notes"] if row["key"] == "qpfile")["hidden"] = True
        model["notes"].insert(2, {"text": "Subtitles are from Source 3.", "section": "subtitles"})
        shown = self.save(d, model)
        self.assertEqual(self.text(d), shown["text"])
        saved = read_film(d)["description"]
        self.assertEqual(saved["sources"][0]["edited"], ["credit"])
        self.assertEqual(saved["notes"]["custom"], ["Subtitles are from Source 3."])
        self.assertEqual(saved["notes"]["hidden"], ["qpfile"])

        cfg = read_film(d)
        cfg["compare"]["extra"].append(str(self.media / "Quiet.River.1971.720p.BluRay.x264-NEW.mkv") + "|NEW")
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
        self.encode(d, 12000, 48)
        text = self.show(d)["text"]
        self.assertIn("thanks REMUXER and friends!", text)
        # added at the end, so "Source 3" in the note is still right
        self.assertLess(text.index("Source 3:[/b] [color=#8c8c8c]iTunes, MUBI"), text.index("Source 4:[/b] [color=#8c8c8c]Quiet.River.1971.720p"))
        self.assertIn("vs OTHER vs NEW[/url]", text)
        self.assertNotIn("Encode size", text)
        self.assertIn("BITRATE:[/color][/b] 12000 kbps", text)
        self.assertNotIn("IDR", text)

    def test_a_removed_comparison_goes_away_unless_it_was_edited(self) -> None:
        d = self.film()
        for edited, count in ((False, 1), (True, 2)):
            with self.subTest(edited=edited):
                cfg = read_film(d)
                cfg.pop("description", None)
                cfg["compare"]["extra"] = [str(self.media / "Quiet.River.1971.1080p.BluRay.x264-OTHER.mkv") + "|OTHER"]
                (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
                model = self.show(d)["model"]
                if edited:
                    model["sources"][1]["provides"] = "Subtitles, comparisons"
                self.save(d, {"sources": model["sources"]})
                cfg = read_film(d)
                cfg["compare"]["extra"] = []
                (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
                self.assertEqual(len(self.show(d)["model"]["sources"]), count)

    def test_a_value_generated_after_the_app_read_the_model_is_not_an_edit(self) -> None:
        d = self.film(links=("aaaa",))
        model = self.show(d)["model"]
        cfg = read_film(d)
        cfg["links"]["slowpics"].append("https://slow.pics/c/late")
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
        shown = self.save(d, model)
        self.assertIn("https://slow.pics/c/late", shown["text"])
        self.assertEqual(shown["model"]["comps"][1]["edited"], [])

    def test_saving_what_was_shown_changes_nothing(self) -> None:
        d = self.film()
        first = self.show(d)
        second = self.save(d, first)
        self.assertEqual(second["text"], first["text"])
        third = self.save(d, second["model"])
        self.assertEqual(third["model"], second["model"])
        self.assertFalse(third["edited_by_hand"])
        self.assertFalse((d / "descriere.prev.txt").exists())

    def test_edited_note_and_a_later_change_of_the_film(self) -> None:
        d = self.film()
        shown = self.save(d, {"notes": [{"key": "audio-1", "text": "AUDIO 1 is the restored mono mix."}]})
        self.assertIn("AUDIO 1 is the restored mono mix.", shown["text"])
        self.assertIn("Chapters included from source.", shown["text"])
        self.assertNotIn("note_outdated", self.codes(shown))
        cfg = read_film(d)
        cfg["audio"][0]["bits"] = 16
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
        shown = self.show(d)
        self.assertIn("AUDIO 1 is the restored mono mix.", shown["text"])
        self.assertIn("note_outdated", self.codes(shown))

    def test_placeholders_sent_by_the_app_do_not_reach_the_text(self) -> None:
        d = self.film()
        shown = self.save(d, {
            "sources": [{"id": "remux", "name": "XXXXX", "credit": "XXX"}, {"name": "XXXXX", "provides": "Subtitles", "credit": "XXX"}],
            "comps": [{"id": "comp-1", "url": "SLOWPICSLINK"}],
            "notes": [{"text": "See XXXXX"}]})
        self.assertNotRegex(shown["text"], r"XXX|SLOWPICSLINK")
        self.assertIn("Quiet.River.1971.1080p.BluRay.REMUX.AVC.FLAC.1.0-REMUXER", shown["text"])

    def test_bad_input_is_refused_and_writes_nothing(self) -> None:
        d = self.film()
        before = (d / "film.json").read_bytes()
        for payload in ("[]", "{", '{"sources": {}}', '{"sources": [{"name": 5}]}',
                        '{"comps": [{"title": "x", "url": "ftp://x"}]}', '{"comps": [{"id": "comp-1"}, {"id": "comp-1"}]}',
                        '{"notes": [{"text": "x", "hidden": "yes"}]}',
                        '{"notes": [{"text": "x", "section": "somewhere"}]}'):
            with self.subTest(payload):
                self.assertIn("ERROR", self.fails("describe", "--save", payload, "--dir", d))
        self.assertEqual((d / "film.json").read_bytes(), before)
        self.assertFalse((d / "descriere.txt").exists())

    def test_previous_text_is_kept(self) -> None:
        d = self.film()
        (d / "descriere.txt").write_text("typed by hand\n", encoding="utf-8")
        self.save(d, {})
        self.assertEqual((d / "descriere.prev.txt").read_text(encoding="utf-8"), "typed by hand\n")
        self.assertEqual(self.text(d), FULL_TEXT)
        self.assertEqual([p.name for p in d.iterdir() if p.suffix in (".tmp", ".lock")], [])

    def test_raw_text_is_kept_and_counts_as_edited(self) -> None:
        d = self.film()
        raw = self.root / "raw.txt"
        raw.write_text(FULL_TEXT.replace("enjoy!", "Have fun!"), encoding="utf-8")
        self.run_cli("describe", "--raw", "@%s" % raw, "--dir", d)
        self.assertIn("Have fun!", self.text(d))
        self.assertTrue(self.show(d)["edited_by_hand"])

    def test_read_only_commands_write_nothing(self) -> None:
        d = self.film()
        (d / "descriere.txt").write_text(FULL_TEXT, encoding="utf-8")
        before = {p.name: p.read_bytes() for p in d.iterdir()}
        for argv in (["--json"], [], ["--import", "--json"], ["--import"]):
            self.run_cli("describe", "--dir", d, *argv)
        self.assertEqual({p.name: p.read_bytes() for p in d.iterdir()}, before)


class Warnings(DescribeCase):
    def test_warnings(self) -> None:
        d = self.film()
        shown = self.save(d, {
            "sources": [{"name": r"F:\T\Film 1970 1080p AAC-mHDgz.mkv", "provides": "Subtitles", "credit": ""}],
            "comps": [{"id": "comp-2", "title": "Source vs Encode vs STRANGER", "url": "https://slow.pics/c/aaaa"}],
            "notes": [{"text": "French subtitles from Source 9."}]})
        found = {w["code"]: w for w in shown["warnings"]}
        self.assertLessEqual({"source_no_credit", "source_path", "comp_label_unknown", "link_duplicate", "note_source_number"}, set(found))
        self.assertEqual(found["source_no_credit"]["suggestion"], "mHDgz")
        self.assertEqual(found["source_path"]["suggestion"], "Film 1970 1080p AAC-mHDgz")
        self.assertIn("STRANGER", found["comp_label_unknown"]["message"])

    def test_leftovers_in_the_current_file(self) -> None:
        d = self.film()
        (d / "descriere.txt").write_text(FULL_TEXT.replace("https://slow.pics/c/bbbb", "SLOWPICSLINK"), encoding="utf-8")
        self.assertIn("placeholder", self.codes(self.show(d)))


class AfterMux(DescribeCase):
    def refresh(self, d: Path) -> str:
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            describe.refresh_description(d)
        return out.getvalue()

    def test_untouched_description_follows_the_encode(self) -> None:
        d = self.film()
        self.refresh(d)
        self.assertEqual(self.text(d), FULL_TEXT)
        self.encode(d, 12000, 48)
        self.refresh(d)
        self.assertIn("12000 kbps", self.text(d))
        # Windows line ends are not an edit
        (d / "descriere.txt").write_bytes(self.text(d).replace("\n", "\r\n").encode("utf-8"))
        self.encode(d, 13000, 50)
        self.refresh(d)
        self.assertIn("13000 kbps", self.text(d))

    def test_edited_description_is_left_alone_and_reported_as_stale(self) -> None:
        d = self.film()
        self.refresh(d)
        mine = self.text(d).replace("enjoy!", "Have fun!")
        (d / "descriere.txt").write_text(mine, encoding="utf-8")
        self.encode(d, 12000, 48)
        before = {p.name: p.read_bytes() for p in d.iterdir()}
        out = self.refresh(d)
        self.assertEqual(len(out.splitlines()), 1)
        self.assertIn("edited by hand", out)
        self.assertEqual({p.name: p.read_bytes() for p in d.iterdir()}, before)
        shown = self.show(d)
        self.assertTrue(shown["stale"] and shown["edited_by_hand"])
        self.assertEqual([(c["what"], c["old"], c["new"]) for c in shown["changes"] if c["what"] != "log"],
                         [("bitrate", "15001 kbps", "12000 kbps")])
        self.assertEqual([c["what"] for c in shown["changes"]].count("log"), 1)

    def test_film_from_before_the_hash(self) -> None:
        d = self.film()
        (d / "descriere.txt").write_text(FULL_TEXT, encoding="utf-8")
        self.assertFalse(self.show(d)["edited_by_hand"])
        (d / "descriere.txt").write_text(FULL_TEXT.replace("OTHER!", "OTHER and me!"), encoding="utf-8")
        self.assertTrue(self.show(d)["edited_by_hand"])
        self.assertIn("edited by hand", self.refresh(d))

    def test_mux_uses_it(self) -> None:
        from engine import mux
        self.assertIs(mux.refresh_description, describe.refresh_description)


class PlainBuild(DescribeCase):
    def test_descriere_does_not_replace_hand_edited_text_without_force(self) -> None:
        d = self.film()
        self.run_cli("descriere", "--dir", d)
        self.encode(d, 12000, 48)
        self.run_cli("descriere", "--dir", d)          # untouched: rebuilt
        self.assertIn("12000 kbps", self.text(d))
        mine = self.text(d).replace("enjoy!", "Have fun!")
        (d / "descriere.txt").write_text(mine, encoding="utf-8")
        before = {p.name: p.read_bytes() for p in d.iterdir()}
        out = self.fails("descriere", "--dir", d, code=4)
        self.assertEqual(len(out.splitlines()), 1)
        self.assertIn("--force", out)
        self.assertEqual({p.name: p.read_bytes() for p in d.iterdir()}, before)
        self.run_cli("descriere", "--force", "--dir", d)
        self.assertNotIn("Have fun!", self.text(d))
        self.assertEqual((d / "descriere.prev.txt").read_text(encoding="utf-8"), mine)


class Import(DescribeCase):
    def lines(self, text: str) -> list[str]:
        return [line.strip() for line in text.splitlines() if line.strip()]

    def test_round_trip_of_an_edited_description(self) -> None:
        d = self.film(source="Offline.1971.1080p.BluRay.REMUX-REMUXER.mkv", video={"height": 1080, "filters": {"edges": ["bbmod"]}})
        (self.media / "Offline.1971.1080p.BluRay.REMUX-REMUXER.mkv").unlink()
        text = FULL_TEXT
        audio, other = (description.TOPIC % x for x in ("AUDIO", "OTHER NOTES"))
        for before, title, row in (
            (audio, "VIDEO", "Dirty lines at top fixed with bbmod, see image 2 and 8 for reference."),
            (other, "SUBTITLES", "English subtitles OCR-ed from Source 1."),
            (description.HEADING % "SOURCES", "REPACK REASON", "New source."),
        ):
            text = text.replace(before, ("%s\n[size=12]%s[/size]\n\n%s" if title == "REPACK REASON" else "%s\n[size=12][list]\n[*]%s\n[/list][/size]\n%s")
                                % ((description.HEADING if title == "REPACK REASON" else description.TOPIC) % title, row, before), 1)
        for old, new in (
            ("Quiet.River.1971.1080p.BluRay.REMUX.AVC.FLAC.1.0-REMUXER", "Offline.1971.1080p.BluRay.REMUX-REMUXER"),
            ("thanks OTHER![/size]", "thanks OTHER!\n[b]Source 3:[/b] [color=#8c8c8c]Clip 1970 VoStFr AAC-mHDgz.mkv[/color] (Subtitles (French)) - thanks mHDgz!\n"
                                     "[b]Source 4:[/b] [color=#8c8c8c]iTunes, MUBI[/color] (Subtitles) - thanks helper![/size]"),
        ):
            self.assertIn(old, text)
            text = text.replace(old, new, 1)
        (d / "descriere.txt").write_text(text, encoding="utf-8")
        shown = self.show(d, "--import")
        self.assertEqual(shown["import"]["unparsed"], [])
        self.assertEqual(shown["import"]["differences"], [])
        self.assertEqual(self.lines(shown["text"]), self.lines(text))
        dirty = next(r for r in shown["model"]["notes"] if r["key"] == "dirty")
        self.assertTrue(dirty["edited"])
        self.assertEqual(dirty["auto"], "Dirty lines fixed with bbmod.")
        self.assertEqual(dirty["section"], "video")
        subtitles = next(r for r in shown["model"]["notes"] if r["text"] == "English subtitles OCR-ed from Source 1.")
        self.assertEqual(subtitles["section"], "subtitles")

        # the app sends back what the import showed
        saved = self.save(d, shown["model"])
        self.assertEqual(self.lines(saved["text"]), self.lines(text))
        self.assertFalse(saved["edited_by_hand"])

    def test_a_description_of_an_older_version_becomes_the_new_layout(self) -> None:
        d = self.film()
        for old in (OLD_TEXT, TEXT_OF_0_10_0, TEXT_OF_0_10_1, TEXT_OF_0_11_0):
            (d / "descriere.txt").write_text(old, encoding="utf-8")
            shown = self.show(d, "--import")
            self.assertEqual((shown["text"], shown["import"]["unparsed"]), (FULL_TEXT, []))
        # and the sections that only 0.10.0 had
        cfg = read_film(d)
        cfg["description"] = {"notes": {"custom": ["Mine.", "By a historian."], "custom_sections": ["tools", "commentary"]}}
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
        rows = {r["text"]: r["section"] for r in self.show(d)["model"]["notes"] if r["origin"] == "custom"}
        self.assertEqual(rows, {"Mine.": "other", "By a historian.": "audio"})

    def test_broken_lines(self) -> None:
        d = self.film()
        text = (OLD_TEXT.replace("[*]AUDIO 1", "AUDIO 1").replace("(Comparisons)", "(Comparisons))")
                .replace(FOOTER, "Proofs: [url=https://example.org/x]plot[/url]\n\n" + FOOTER))
        (d / "descriere.txt").write_text(text, encoding="utf-8")
        shown = self.show(d, "--import")
        self.assertEqual(shown["text"], FULL_TEXT)
        self.assertEqual([x["text"] for x in shown["import"]["unparsed"]], ["Proofs: [url=https://example.org/x]plot[/url]"])
        self.assertIn("Proofs", self.fails("describe", "--import", "--save", "--dir", d))
        self.assertEqual(self.text(d), text)

    def test_placeholder_rows_give_way_to_the_generated_values(self) -> None:
        d = self.film()
        text = FULL_TEXT.replace("Quiet.River.1971.1080p.BluRay.REMUX.AVC.FLAC.1.0-REMUXER", "XXXXX").replace("REMUXER!", "XXX!")
        text = text.replace("Quiet.River.1971.1080p.BluRay.x264-OTHER", "XXXXX").replace("OTHER!", "XXX!")
        text = text.replace("https://slow.pics/c/aaaa", "SLOWPICSLINK").replace("Source vs Encode vs OTHER", "Source vs Encode vs XXXXX")
        (d / "descriere.txt").write_text(text, encoding="utf-8")
        shown = self.show(d, "--import")
        self.assertEqual(shown["text"], FULL_TEXT)
        self.assertEqual(len(shown["import"]["placeholders"]), 4)

    def test_what_the_user_removed_stays_out(self) -> None:
        d = self.film()
        text = "".join(line for line in FULL_TEXT.splitlines(True) if "Source 2:" not in line and "IDR" not in line)
        text = text.replace("REMUXER!\n", "REMUXER![/size]\n")
        (d / "descriere.txt").write_text(text, encoding="utf-8")
        self.run_cli("describe", "--import", "--save", "--dir", d)
        self.assertEqual(self.text(d), text)
        saved = read_film(d)["description"]
        self.assertEqual(saved["notes"], {"hidden": ["qpfile"]})

    def test_an_old_single_list_is_read_into_the_sections_by_topic(self) -> None:
        d = self.film()
        text = OLD_TEXT.replace(
            "[*]Chapters included from source.\n",
            "[*]English subtitles OCR-ed from Source 1.\n[*]REPACK: checked again.\n[*]Chapters included from source.\n",
            1,
        )
        (d / "descriere.txt").write_text(text, encoding="utf-8")
        shown = self.show(d, "--import")
        custom = {row["text"]: row["section"] for row in shown["model"]["notes"] if row["origin"] == "custom"}
        self.assertEqual(custom, {
            "English subtitles OCR-ed from Source 1.": "subtitles",
            "REPACK: checked again.": "repack",
        })
        self.assertIn("]SUBTITLES[", shown["text"])
        self.assertIn("▼ REPACK REASON ▼[/color][/b][/size]\n[size=12]checked again.[/size]", shown["text"])
        self.assertEqual(shown["import"]["unparsed"], [])

    def test_numbers_of_an_older_encode_are_refreshed_without_a_size_note(self) -> None:
        d = self.film()
        (d / "descriere.txt").write_text(FULL_TEXT, encoding="utf-8")
        self.encode(d, 12000, 48)
        shown = self.show(d, "--import")
        self.assertIn("BITRATE:[/color][/b] 12000 kbps", shown["text"])
        self.assertNotIn("Encode size", shown["text"])


class Series(DescribeCase):
    def episodes(self, count: int = 3) -> list[Path]:
        return [self.film("ep%d.mkv.1080p.BluRay.FLAC2.0.x264-Clear" % n, source="Fight for City/ep%d.mkv" % n, title="",
                          extra=(), links=("ep%d" % n,), kbps=14000.5 + n, percent=50 + n) for n in range(1, count + 1)]

    def test_one_text_for_all_episodes(self) -> None:
        one, two, three = self.episodes()
        shown = self.save(one, {"notes": [{"text": "Subtitles by hand."}]}, "--series", str(two), three.name)
        for d in (one, two, three):
            self.assertEqual(self.text(d), shown["text"])
            self.assertEqual(read_film(d)["description"]["series"]["dirs"], [one.name, two.name, three.name])
        text = shown["text"]
        self.assertIn("Fight for City S01 — 1080p BluRay FLAC2.0 x264-Clear[", text)
        self.assertIn("] Fight.for.City.S01.1080p.BluRay.FLAC2.0.x264-Clear //", text)
        self.assertIn("] 14001-14003 kbps", text)
        self.assertIn("[url=https://slow.pics/c/ep2]Source vs Encode Episode 2[/url]", text)
        self.assertNotIn("encode size is", text)
        self.assertNotIn("that of source", text)
        self.assertIn("AUDIO 1 for all episodes was dithered to 16-bit from 24-bit FLAC 1.0.", text)
        self.assertEqual(text.count("Chapters included"), 1)
        self.assertEqual(text.count("[code]"), 3)
        self.assertIn("x264 EP 03 LOGS", text)
        # any episode opens the whole series
        self.assertEqual(self.show(three)["text"], text)
        self.assertEqual([f["episode"] for f in self.show(two)["films"]], [1, 2, 3])

    def test_mux_of_one_episode_updates_all_unless_one_was_edited(self) -> None:
        one, two = self.episodes(2)
        self.save(one, {}, "--series", str(two))
        self.encode(two, 9000, 30)
        with contextlib.redirect_stdout(io.StringIO()):
            describe.refresh_description(two)
        self.assertIn("9000.00 kb/s", self.text(one))
        (one / "descriere.txt").write_text(self.text(one) + "PS\n", encoding="utf-8")
        self.encode(two, 9500, 33)
        before = self.text(two)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertFalse(describe.refresh_description(two))
        self.assertEqual(self.text(two), before)
        self.assertEqual([(c["what"], c["episode"]) for c in self.show(one)["changes"]], [("log", 2)])

    def test_notes_that_differ_name_their_episodes(self) -> None:
        one, two, three = self.episodes()
        (three / "qpfile.txt").unlink()
        cfg = read_film(two)
        cfg["audio"][0]["bits"] = 16
        (two / "film.json").write_text(dump_film(cfg), encoding="utf-8")
        text = self.show(one, "--series", str(two), str(three))["text"]
        self.assertIn("Set IDR frames on chapters with QP file (episodes 1, 2).", text)
        self.assertIn("AUDIO 1 for episodes 1, 3 was dithered", text)
        self.assertIn("AUDIO 1 for episode 2 is unmodified", text)
        for note in self.show(one, "--series", str(two), str(three))["model"]["notes"]:
            self.assertEqual(description.note_key(note["text"]), note["key"])

    def test_import_of_a_pasted_series(self) -> None:
        one, two = self.episodes(2)
        built = self.show(one, "--series", str(two))["text"]
        pasted = built.replace("Fight for City S01", "ep2").replace("episodes was", "episodes were")
        for d in (one, two):
            (d / "descriere.txt").write_text(pasted, encoding="utf-8")
        self.assertIn("series_text", self.codes(self.show(one)))
        self.assertFalse(self.show(one)["stale"])
        shown = self.show(one, "--series", str(two), "--import")
        self.assertEqual(shown["import"]["unparsed"], [])
        self.assertEqual(self.lines_without_title(shown["text"]), self.lines_without_title(pasted))

    def lines_without_title(self, text: str) -> list[str]:
        return [line for line in text.splitlines() if line.strip()][1:]

    def test_series_title_can_be_changed_and_a_film_can_leave(self) -> None:
        one, two, three = self.episodes()
        shown = self.save(one, {"series": {"title": "City Fight S02 (1985)", "name": "City.Fight.1985.S02.1080p.BluRay.x264-Clear"}},
                          "--series", str(two), str(three))
        self.assertIn("City Fight S02 (1985) — 1080p BluRay x264-Clear[", shown["text"])
        alone = self.save(two, {}, "--no-series")
        self.assertIsNone(alone["model"]["series"])
        self.assertNotIn("series", read_film(two)["description"])
        self.assertEqual(read_film(one)["description"]["series"]["dirs"], [one.name, three.name])
        self.assertEqual(len(self.show(three)["films"]), 2)

    def test_names_with_season_and_episode(self) -> None:
        films = [self.film("Show.2001.S02E0%d.1080p.BluRay.x264-Clear" % n, title="Show (2001)", extra=(), links=(),
                           source="Show.2001.S02E0%d.1080p.BluRay.REMUX-GRP.mkv" % n) for n in (1, 2)]
        shown = self.show(films[1], "--series", str(films[0]))
        self.assertEqual(shown["model"]["series"]["title"], "Show S02 (2001)")
        self.assertEqual(shown["model"]["series"]["name"], "Show.2001.S02.1080p.BluRay.x264-Clear")
        self.assertEqual([r["name"] for r in shown["model"]["sources"]], ["Show.2001.S02.1080p.BluRay.REMUX-GRP"])
        self.assertEqual([f["episode"] for f in shown["films"]], [1, 2])


class Memory(DescribeCase):
    def test_other_films_are_remembered_most_used_first(self) -> None:
        (self.tools / "description_template.txt").write_text("{# suggest credits: somebody #}\n" + STOCK_TEMPLATE, encoding="utf-8")
        row = "[/size]\n[b]Source 3:[/b] [color=#8c8c8c]%s[/color] (Subtitles) - thanks %s!\n\n[size=14][b][color=#e74c3c]▼ RELEASE"
        for n, (name, credit) in enumerate((("iTunes", "helper"), ("MUBI", "helper, friend"), ("iTunes", "helper"), ("XXXXX", "XXX"))):
            d = self.film("Old.%d.1080p.BluRay.x264-Clear" % n)
            text = FULL_TEXT.replace("[/size]\n\n[size=14][b][color=#e74c3c]▼ RELEASE", row % (name, credit)).replace("15001 kbps", "1500%d kbps" % n)
            (d / "descriere.txt").write_text(text, encoding="utf-8")
        saved = self.film("Saved.1080p.BluRay.x264-Clear")
        self.save(saved, {"notes": [{"text": "Retimed to the encode."}]})
        memory = self.show(self.film())["memory"]
        self.assertEqual([(x["value"], x["count"], x["credit"]) for x in memory["names"]],
                         [("iTunes", 2, "helper"), ("MUBI", 1, "helper, friend")])
        credits = {x["value"]: x["count"] for x in memory["credits"]}
        self.assertEqual((credits["helper"], credits["friend"]), (3, 1))
        self.assertNotIn("XXX", credits)
        self.assertEqual([x["value"] for x in memory["notes"]], ["Retimed to the encode."])
        self.assertEqual(memory["credits"][-1]["count"], 0)      # from the template comment


class DoviSummary(DescribeCase):
    """The dovi_tool report of the final RPU, next to the x265 log in a Dolby Vision film's description."""
    MD5 = "0123456789abcdef0123456789abcdef"
    FIELDS = ["Summary:", "  Frames: 110500", "  Profile: 8",
              "  L6 metadata: Mastering display: 0.0001/1000 nits. MaxCLL: 506 nits, MaxFALL: 66 nits"]

    def dovi_film(self, name="Quiet.River.1971.1080p.BluRay.x265-ZZiro", **fields):
        d = self.film(name, codec="x265", video={"height": 1080, "dv": True}, **fields)
        (d / "x264.log").rename(d / "x265.log")
        final = d / (d.name + ".mkv")
        stat = final.stat()
        (d / "dovi_summary.json").write_text(json.dumps({
            "final": final.name, "size": stat.st_size, "mtime_ns": stat.st_mtime_ns,
            "rpu_md5": self.MD5, "lines": self.FIELDS,
        }), encoding="utf-8")
        return d

    def test_the_final_rpu_summary_follows_the_x265_log(self):
        d = self.dovi_film()
        text = self.show(d)["text"]
        block = ("[size=14][b][color=#e74c3c]▼ DOVI_TOOL SUMMARY ▼[/color][/b][/size]\n[spoiler][code]\n"
                 + "\n".join(self.FIELDS) + "\n\nRPU MD5: " + self.MD5 + "\n[/code][/spoiler]")
        self.assertIn(block, text)
        self.assertIn("▼ x265 LOGS ▼[/color][/b]", text)
        self.assertLess(text.index("encoded 110500 frames"), text.index("DOVI_TOOL SUMMARY"))
        self.assertEqual(text.count("[spoiler]"), 2)

    def test_only_dolby_vision_films_get_the_block(self):
        d = self.film(codec="x265", video={"height": 1080, "dv": False})
        (d / "x264.log").rename(d / "x265.log")
        text = self.show(d)["text"]
        self.assertNotIn("DOVI_TOOL", text)
        self.assertNotIn("RPU MD5", text)

    def test_the_summary_is_read_back_and_does_not_look_like_encoder_lines(self):
        d = self.dovi_film()
        text = self.show(d)["text"]
        parsed = description.parse_description(text)
        self.assertEqual(parsed["dovi"], [{"episode": None, "lines": [x.strip() for x in self.FIELDS]
                                           + ["RPU MD5: " + self.MD5]}])
        self.assertEqual(len(parsed["logs"]), 1)
        self.assertTrue(parsed["logs"][0]["lines"][-1].startswith("encoded "))
        (d / "descriere.txt").write_text(text, encoding="utf-8")
        shown = self.show(d, "--import")
        self.assertEqual(shown["import"]["unparsed"], [])
        self.assertEqual(shown["import"]["differences"], [])
        self.assertIn("DOVI_TOOL SUMMARY", shown["text"])

    def test_each_episode_of_a_dolby_vision_series_has_its_own_summary(self):
        one = self.dovi_film("Show.2001.S01E01.1080p.BluRay.x265-GRP", title="Show (2001)", extra=(), links=())
        two = self.dovi_film("Show.2001.S01E02.1080p.BluRay.x265-GRP", title="Show (2001)", extra=(), links=())
        text = self.show(one, "--series", str(two))["text"]
        self.assertEqual(text.count("▼ DOVI_TOOL SUMMARY EP "), 2)
        self.assertIn("DOVI_TOOL SUMMARY EP 01", text)
        self.assertIn("DOVI_TOOL SUMMARY EP 02", text)
        self.assertEqual(text.count("[code]"), 4)
        self.assertEqual([x["episode"] for x in description.parse_description(text)["dovi"]], [1, 2])


class Proofs(DescribeCase):
    def plot_pair(self, d, kind):
        names = {
            "plots": ("plot_dv_source.png", "plot_dv.png"),
            "bitrate": ("plot_bitrate_source.png", "plot_bitrate.png"),
        }[kind]
        for name in names:
            (d / name).write_bytes(b"png-" + name.encode())

    def store_proof(self, d, kind, url):
        cfg = read_film(d)
        links = cfg.setdefault("links", {})
        links.setdefault("proofs", {})[kind] = {
            "url": url, "key": url.rsplit("/", 1)[-1], "fingerprint": proofs.fingerprint(proofs.proof_groups(d)[kind]),
        }
        links["proofs_browser_id"] = "browser"
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")

    def test_proof_links_are_added_under_comps_after_the_comparisons(self):
        d = self.film()
        self.plot_pair(d, "plots")
        self.plot_pair(d, "bitrate")
        self.store_proof(d, "plots", "https://slow.pics/c/plots1")
        self.store_proof(d, "bitrate", "https://slow.pics/c/bitrate1")
        text = self.show(d)["text"]
        self.assertNotIn("PROOFS", text)
        block = text.split("▼ COMPARISONS ▼[/color][/b][/size]\n")[1].split("\n\n", 1)[0].splitlines()
        self.assertEqual(block, [
            "[size=12][url=https://slow.pics/c/aaaa]Source vs Encode[/url]",
            "[url=https://slow.pics/c/bbbb]Source vs Encode vs OTHER[/url]",
            "[url=https://slow.pics/c/plots1]HDR plots[/url]",
            "[url=https://slow.pics/c/bitrate1]Bitrate comparison[/url][/size]",
        ])
        parsed = description.parse_description(text)
        self.assertEqual([r["title"] for r in parsed["comps"]], ["Source vs Encode", "Source vs Encode vs OTHER"])
        self.assertEqual([(r["url"], r["title"]) for r in parsed["proofs"]],
                         [("https://slow.pics/c/plots1", "HDR plots"),
                          ("https://slow.pics/c/bitrate1", "Bitrate comparison")])

    def test_a_proof_link_is_a_row_that_can_be_renamed_moved_and_hidden(self):
        d = self.film()
        self.plot_pair(d, "plots")
        self.plot_pair(d, "bitrate")
        self.store_proof(d, "plots", "https://slow.pics/c/plots1")
        self.store_proof(d, "bitrate", "https://slow.pics/c/bitrate1")
        shown = self.show(d)
        rows = shown["model"]["comps"]
        self.assertEqual([r["id"] for r in rows][-2:], ["proof-plots", "proof-bitrate"])
        self.assertEqual(shown["proofs"], [])           # the app would add them a second time
        self.assertEqual(len(shown["proof_links"]), 2)
        self.assertFalse([w for w in shown["warnings"] if str(w.get("id")).startswith("proof-")])
        mine = [dict(rows[-2], title="Dolby Vision plots"), *rows[:-2], dict(rows[-1], hidden=True)]
        self.save(d, {"comps": mine})
        text = self.show(d)["text"]
        self.assertLess(text.index("[url=https://slow.pics/c/plots1]Dolby Vision plots[/url]"), text.index("/c/aaaa"))
        self.assertNotIn("bitrate1", text)
        # a new upload changes the link and not the title
        self.store_proof(d, "plots", "https://slow.pics/c/plots2")
        self.assertIn("[url=https://slow.pics/c/plots2]Dolby Vision plots[/url]", self.show(d)["text"])

    def test_reading_the_text_keeps_the_proof_rows(self):
        d = self.film()
        self.plot_pair(d, "bitrate")
        self.store_proof(d, "bitrate", "https://slow.pics/c/bitrate1")
        self.run_cli("descriere", "--dir", d)
        for title in ("Bitrate comparison", "Bitrate of both"):
            (d / "descriere.txt").write_text(self.text(d).replace("Bitrate comparison", title), encoding="utf-8")
            found = self.show(d, "--import")["model"]["comps"]
            self.assertEqual([(r["id"], r["title"], r["hidden"]) for r in found if "bitrate1" in r["url"]], [("proof-bitrate", title, False)])

    def test_a_changed_plot_hides_the_old_link_until_it_is_uploaded_again(self):
        d = self.film()
        self.plot_pair(d, "bitrate")
        self.store_proof(d, "bitrate", "https://slow.pics/c/bitrate1")
        (d / "plot_bitrate.png").write_bytes(b"changed graph")
        release = describe.load_release(str(d))
        text = describe.build_text(release, describe.build_model(release))
        self.assertNotIn("bitrate1", text)
        self.assertNotIn("Bitrate comparison", text)

    def test_the_plot_and_bitrate_links_work_in_a_series(self):
        one = self.film("Show.2001.S01E01.1080p.BluRay.x264-Clear", title="Show (2001)", extra=(), links=("ep1",))
        two = self.film("Show.2001.S01E02.1080p.BluRay.x264-Clear", title="Show (2001)", extra=(), links=("ep2",))
        for d, n in ((one, 1), (two, 2)):
            self.plot_pair(d, "plots")
            self.plot_pair(d, "bitrate")
            self.store_proof(d, "plots", "https://slow.pics/c/plots%d" % n)
            self.store_proof(d, "bitrate", "https://slow.pics/c/bitrate%d" % n)
        text = self.show(one, "--series", str(two))["text"]
        self.assertIn("[url=https://slow.pics/c/plots1]HDR plots Episode 1[/url]", text)
        self.assertIn("[url=https://slow.pics/c/plots2]HDR plots Episode 2[/url]", text)
        self.assertIn("[url=https://slow.pics/c/bitrate1]Bitrate comparison Episode 1[/url]", text)
        self.assertIn("[url=https://slow.pics/c/bitrate2]Bitrate comparison Episode 2[/url]", text)
        self.assertLess(text.index("plots1"), text.index("plots2"))
        self.assertLess(text.index("plots2"), text.index("bitrate1"))
        self.assertLess(text.index("bitrate1"), text.index("bitrate2"))

    def test_only_the_explicit_command_uploads(self):
        d = self.film()
        self.plot_pair(d, "bitrate")
        shown = self.show(d)
        self.assertEqual(shown["plots_to_upload"], [{"dir": str(d), "kind": "bitrate", "label": "Bitrate", "started": False}])
        self.save(d, {"notes": [{"text": "Mine."}]})
        self.run_cli("descriere", "--dir", d)
        with contextlib.redirect_stdout(io.StringIO()):
            describe.refresh_description(d)                             # what the mux does
        with mock.patch.object(describe, "bitrate_plots", return_value=[d / "plot_bitrate.png"]):
            self.assertIn("--upload-plots", self.run_cli("plot", "--dir", d))
        self.network.assert_not_called()
        self.assertNotIn("proofs", read_film(d)["links"])

    def fake_upload(self, *errors):
        def upload(cfg, d, **_kw):
            if not errors:
                self.store_proof(d, "bitrate", "https://slow.pics/c/bitrate1")
            return read_film(d), list(errors)
        return mock.patch.object(proofs, "upload_film_proofs", side_effect=upload)

    def test_the_upload_puts_the_link_in_the_description(self):
        d = self.film()
        self.plot_pair(d, "bitrate")
        (d / "descriere.txt").write_text(FULL_TEXT, encoding="utf-8")      # from before the text had a hash
        with self.fake_upload():
            shown = self.show(d, "--upload-plots")
        self.assertEqual((shown["plots_to_upload"], shown["proof_upload_errors"]), ([], []))
        self.assertIn("https://slow.pics/c/bitrate1", self.text(d))
        self.assertEqual(shown["current"], shown["text"])
        self.assertFalse(shown["edited_by_hand"])

    def test_the_upload_leaves_a_text_edited_by_hand_alone(self):
        d = self.film()
        self.plot_pair(d, "bitrate")
        self.run_cli("descriere", "--dir", d)
        mine = self.text(d).replace("enjoy!", "Have fun!")
        (d / "descriere.txt").write_text(mine, encoding="utf-8")
        with self.fake_upload():
            self.assertIn("https://slow.pics/c/bitrate1", self.show(d, "--upload-plots")["text"])
        self.assertEqual(self.text(d), mine)

    def test_a_failed_upload_is_reported(self):
        d = self.film()
        self.plot_pair(d, "bitrate")
        with self.fake_upload("Film Bitrate: slow.pics HTTP 503"):
            shown = self.show(d, "--upload-plots")
            self.assertEqual(shown["proof_upload_errors"], ["Film Bitrate: slow.pics HTTP 503"])
            self.assertEqual(len(shown["plots_to_upload"]), 1)
            self.assertIn("503", self.fails("describe", "--upload-plots", "--dir", d))
        self.fails("describe", "--upload-plots", "--save", "{}", "--dir", d)

    def test_a_chart_built_later_updates_the_description(self):
        """film plot measures the source, which can bring back the note about its bitrate."""
        d = self.film(kbps=19606.31)
        self.run_cli("descriere", "--dir", d)
        source = Path(read_film(d)["source"])

        def plots(_cfg, folder, _source=True):
            charts.save_source_bitrate(folder, source, [25800.0])
            return []

        with mock.patch.object(describe, "bitrate_plots", side_effect=plots):
            self.run_cli("plot", "--dir", d)
        self.assertIn("is 76% of the source video bitrate", self.text(d))

    def test_plots_of_the_encode_before_are_not_linked(self):
        d = self.film()
        self.plot_pair(d, "bitrate")
        self.store_proof(d, "bitrate", "https://slow.pics/c/bitrate1")
        self.assertIn("bitrate1", self.show(d)["text"])
        later = time.time() + 60
        os.utime(d / "x264.log", (later, later))
        shown = self.show(d)
        self.assertNotIn("bitrate1", shown["text"])
        self.assertEqual(shown["plots_to_upload"], [])

    def test_an_old_saved_my_encode_plain_title_stays_source_vs_encode(self):
        d = self.film()
        plain = next(r for r in self.show(d)["model"]["comps"] if r["title"] == "Source vs Encode")
        cfg = read_film(d)
        cfg["description"] = {"comps": [{"id": plain["id"], "origin": "auto", "title": "Source vs My Encode",
                                          "url": plain["url"], "edited": ["title"]}]}
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
        shown = self.show(d)
        self.assertEqual(next(r["title"] for r in shown["model"]["comps"] if r["id"] == plain["id"]),
                         "Source vs Encode")
        self.assertIn("[url=https://slow.pics/c/aaaa]Source vs Encode[/url]", shown["text"])
        self.assertNotIn("My Encode", shown["text"])


class NotePolish(DescribeCase):
    def test_saved_notes_are_formatted_and_kept_formatted(self):
        d = self.film()
        self.save(d, {"notes": [{"key": "", "text": "  english subtitles OCR-ed from Source 1.. "}]})
        custom = read_film(d)["description"]["notes"]["custom"]
        self.assertEqual(custom, ["English subtitles OCR-ed from Source 1."])
        self.assertIn("English subtitles OCR-ed from Source 1.", self.show(d)["text"])
        self.assertNotIn("Source 1..", self.show(d)["text"])

    def test_an_old_saved_unformatted_note_is_formatted_when_read(self):
        d = self.film()
        cfg = read_film(d)
        cfg["description"] = {"notes": {"custom": ["  english subtitles OCR-ed from Source 1.. "]}}
        (d / "film.json").write_text(dump_film(cfg), encoding="utf-8")
        row = next(r for r in self.show(d)["model"]["notes"] if r["key"] == "custom-1")
        self.assertEqual(row["text"], "English subtitles OCR-ed from Source 1.")

    def test_audio_from_a_source_that_does_not_provide_audio_warns(self):
        d = self.film()
        shown = self.save(d, {"notes": [
            {"key": "", "text": "AUDIO 1 was added from Source 2, converted and dithered to FLAC 16-bit."}]})
        warning = next(w for w in shown["warnings"] if w["code"] == "note_source_category")
        self.assertIn("Source 2 does not list audio (only: Comparisons)", warning["message"])
        self.assertTrue(warning["id"].startswith("custom-"))

    def test_a_long_note_without_sentence_breaks_warns(self):
        d = self.film()
        long_note = ("Thai subtitles added from Source 1, retimed and added to the encode Chinese Cantonese and "
                     "Chinese Mandarin added from Source 1; all other subtitles are from Source 1.")
        shown = self.save(d, {"notes": [{"key": "", "text": long_note}]})
        self.assertIn("note_long_sentence", [w["code"] for w in shown["warnings"]])


class Feature(unittest.TestCase):
    def test_app_can_detect_the_command(self) -> None:
        from engine import state
        self.assertLessEqual({"describe", "describe_meta"}, set(state._engine_info()["features"]))


if __name__ == "__main__":
    unittest.main()
