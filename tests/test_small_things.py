"""Small promises: what a name, a flag, a log or a backup says is true."""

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

from engine import audio, config, core, description, paths, probe, quality, state, subs, subsync, workflow  # noqa: E402

FILM = {"name": "Film.2020.1080p.BluRay.FLAC2.0.x264-Clear", "codec": "x264", "tier": "transparent", "source": "gone.mkv", "audio": [], "subs": [],
        "video": {"crop": [0, 0, 0, 0], "width": 1920, "height": 1080, "rc": "crf", "crf": 18.0, "preset": "veryslow"},
        "info": {"width": 1920, "height": 1080, "fps": "24/1", "frames": 1000}}


class Folder(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)


class Titles(unittest.TestCase):
    def test_a_title_about_the_source_file_is_not_kept_on_what_is_made_of_it(self):
        for title, want in (("DTS-HD MA 5.1 Surround", ""), ("Dolby TrueHD Atmos 7.1 Surround", ""), ("Original Mono Mix", "Original Mono Mix"),
                            ("2024 Stereo Remix (FLAC 2.0)", "2024 Stereo Remix"), ("Original Theatrical Mix, DTS-HD MA 2.0", "Original Theatrical Mix"),
                            ("Restored Stereo Mix / FLAC / 24-bit", "Restored Stereo Mix"), ("Maria's Original Mix", "Maria's Original Mix")):
            with self.subTest(title):
                self.assertEqual(audio.mix_title_name({"tags": {"title": title}}), want)


class Editions(unittest.TestCase):
    def test_every_edition_of_a_name_is_kept_in_order(self):
        for name, want in (("Film.1980.Remastered.Extended.Cut.1080p.BluRay.REMUX-X.mkv", "Remastered.Extended.Cut"),
                           ("Film.1980.Criterion.Collection.1080p.BluRay.REMUX-X.mkv", "Criterion.Collection"),
                           ("Film.1980.4K.Remastered.1080p.BluRay.REMUX-X.mkv", "4K.Remastered"), ("Film.1980.IMAX.2160p.UHD.BluRay-X.mkv", "IMAX"),
                           ("Film.1980.25th.Anniversary.Edition.1080p.BluRay-X.mkv", "25th.Anniversary.Edition"), ("Film.1980.1080p.BluRay-X.mkv", "")):
            with self.subTest(name):
                self.assertEqual(probe.release_parts(name, "x")["edition"], want)


class Regions(unittest.TestCase):
    def test_a_region_only_mkvmerge_knows(self):
        tracks = [{"type": "video", "properties": {"language_ietf": "en"}}, {"type": "audio", "properties": {"language": "por", "language_ietf": "pt-BR"}},
                  {"type": "audio", "properties": {"language_ietf": "fr"}}]
        with mock.patch.object(audio, "run", return_value=types.SimpleNamespace(stdout=json.dumps({"tracks": tracks}))):
            self.assertEqual(audio.region_languages("x"), {0: "pt-BR"})


class CodePages(unittest.TestCase):
    def test_both_old_central_european_code_pages(self):
        for lang, text in (("pol", "Cze\u015b\u0107, m\u0105\u017c \u015bpi. \u0179r\u00f3d\u0142o"), ("cze", "\u0160koda, \u017ee mu\u017e \u0161el"), ("hrv", "\u0160to \u017eeli\u0161?")):
            for page in ("cp1250", "iso8859-2"):
                with self.subTest(lang=lang, page=page):
                    self.assertEqual(subsync.decode(text.encode(page), lang)[0], text)
        self.assertEqual(subsync.decode("\u015fi \u0163ar\u0103".encode("iso8859-2"), "rum")[0], "\u015fi \u0163ar\u0103")


class SourceSubtitles(unittest.TestCase):
    def test_pictures_are_left_out_and_every_kind_has_its_name(self):
        meta = [{"id": i, "codec": c, "pgs": "PGS" in c, "lang": "eng", "name": str(i)} for i, c in enumerate(("HDMV PGS", "VobSub", "SubStationAlpha", "SubRip/SRT"))]
        rows = subs.merge_src_subs(meta, True, [])
        self.assertEqual([(r["codec"], r["enabled"]) for r in rows], [("PGS", False), ("VobSub", False), ("ASS", True), ("subrip", True)])


class Harletty(unittest.TestCase):
    def test_dts_x_needs_its_decoder_before_the_encode(self):
        cfg = {"audio": [{"fmt": "ddp-atmos", "engine": "deew", "src": "DTS:X"}]}
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(paths, "DEEW", Path(tmp) / "deew.exe"):
            self.assertIn("harletty", audio.tool_problems(cfg)[0])
            (Path(tmp) / ("harletty.exe" if paths.IS_WINDOWS else "harletty")).write_bytes(b"x")
            self.assertEqual(audio.tool_problems(cfg), [])


class Backup(Folder):
    def test_the_version_before_stays_and_a_broken_one_never_replaces_it(self):
        config.save_film(FILM, self.d)
        config.update_film(self.d, lambda c: c["video"].update(crf=17.0))
        old = json.loads(config.strip_jsonc((self.d / config.BACKUP).read_text(encoding="utf-8")))
        self.assertEqual((old["video"]["crf"], config.read_film(self.d)["video"]["crf"]), (18.0, 17.0))
        (self.d / "film.json").write_text("{ broken", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "film.json.bak"):
            config.read_film(self.d)
        config.save_film(FILM, self.d)
        self.assertEqual(json.loads(config.strip_jsonc((self.d / config.BACKUP).read_text(encoding="utf-8")))["video"]["crf"], 18.0)


class State(Folder):
    def test_a_test_without_a_result_is_not_done(self):
        config.save_film(FILM, self.d)
        (self.d / "tests").mkdir()
        log = self.d / "tests" / "crf_18.log"
        log.write_text("x264 [error]: could not open\n")
        with mock.patch.object(paths, "WORKROOT", self.d):
            self.assertFalse(state.build_film_state(FILM, self.d)["checklist"]["test"])
            log.write_text("x264 [INFO]: frame B:5000 Avg QP:20.00 size: 1\nencoded 7250 frames, 10.19 fps, 18000.00 kb/s\n")
            st = state.build_film_state(FILM, self.d)
        self.assertTrue(st["checklist"]["test"])
        self.assertEqual(st["default_tune"], config.default_tune("x264"))


class Notes(Folder):
    def test_chapters_are_claimed_only_when_there_are_some(self):
        said = lambda: [text for _key, text in description.video_notes(FILM, self.d) if text.startswith("Chapters")]
        self.assertEqual(said(), [])
        (self.d / "chapters.xml").write_text("<Chapters/>")
        self.assertEqual(len(said()), 1)


class WorstFrames(unittest.TestCase):
    def test_one_frame_for_each_weak_place(self):
        scores = [95.0] * 1000
        scores[100:110] = [50.0] * 10
        scores[600] = 60.0
        self.assertEqual(quality.spread_worst(scores, count=3, gap=48)[:2], [[100, 50.0], [600, 60.0]])
        self.assertEqual(quality.spread_worst([]), [])


class OneEncode(Folder):
    def test_a_second_encode_of_the_film_is_refused(self):
        config.save_film(FILM, self.d)
        a, out = types.SimpleNamespace(dir=str(self.d), limit=None), io.StringIO()
        handle = core._open_locked(self.d / ".encode.lock")
        self.addCleanup(handle.close)
        with mock.patch.object(workflow, "_encode_film") as encode, contextlib.redirect_stdout(out), self.assertRaises(SystemExit):
            workflow.cmd_encode(a)
        encode.assert_not_called()
        self.assertIn("being encoded already", out.getvalue())
        a.limit = 100
        with mock.patch.object(workflow, "_encode_film") as encode:
            workflow.cmd_encode(a)
        encode.assert_called_once()


class Logs(Folder):
    def test_a_log_that_only_grows_is_cut_at_a_line(self):
        p = self.d / "queue.log"
        p.write_bytes(b"a line of the log\r\n" * 1000)
        core.trim_log(p)
        self.assertEqual(p.stat().st_size, 19000)
        core.trim_log(p, limit=5000, keep=1000)
        self.assertLessEqual(p.stat().st_size, 1000)
        self.assertEqual(set(p.read_bytes().splitlines()), {b"a line of the log"})


if __name__ == "__main__":
    unittest.main()
