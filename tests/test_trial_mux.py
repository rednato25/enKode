"""The trial mux: the real mkvmerge on two seconds, with the subtitles, languages, chapters and tags of the film."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import mux, paths  # noqa: E402
from engine.core import run  # noqa: E402

SRT = "1\n00:00:00,500 --> 00:00:01,500\nHello\n"


@unittest.skipUnless(paths.FFMPEG.is_file() and paths.MKVMERGE.is_file(), "needs ffmpeg and mkvmerge")
class Trial(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="enkode-trial-test-")
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name) / "film"
        (self.d / "subs").mkdir(parents=True)
        source = Path(tmp.name) / "src.mkv"
        run([paths.FFMPEG, "-v", "error", "-f", "lavfi", "-i", "color=s=320x180:r=24:d=1", "-c:v", "libx264", source])
        (self.d / "subs" / "film.en.srt").write_text(SRT, encoding="utf-8")
        self.cfg = {
            "name": "Film.2020.1080p.BluRay.FLAC2.0.x264-Clear", "codec": "x264", "tier": "transparent", "source": str(source),
            "video": {"hdr": False}, "info": {"fps": "24000/1001", "frames": 1000}, "tags": {"imdb": "tt0123456", "tmdb": "movie/12"},
            "audio": [{"track": 0, "engine": "flac", "lang": "eng", "file": "audio/01.flac", "default": True, "mkv_name": "Main"}],
            "subs": [{"file": "subs/film.en.srt", "lang": "eng", "name": "Mine", "default": True}]}

    def test_a_good_film_passes_and_nothing_changes(self) -> None:
        before = json.dumps(self.cfg, sort_keys=True)
        files = sorted(str(p) for p in self.d.rglob("*"))
        self.assertEqual(mux.trial_mux(self.cfg, self.d), (None, []))
        self.assertEqual(json.dumps(self.cfg, sort_keys=True), before)
        self.assertEqual(sorted(str(p) for p in self.d.rglob("*")), files)

    def test_a_language_that_mkvmerge_refuses(self) -> None:
        self.cfg["subs"][0]["lang"] = "fr-acc"
        problem, _warnings = mux.trial_mux(self.cfg, self.d)
        self.assertIn("fr-acc", problem)

    def test_a_file_that_is_no_subtitle(self) -> None:
        (self.d / "subs" / "film.en.srt").write_bytes(bytes(range(256)) * 8)
        problem, _warnings = mux.trial_mux(self.cfg, self.d)
        self.assertTrue(problem)

    def test_broken_chapters(self) -> None:
        (self.d / "chapters.xml").write_text("<Chapters><broken", encoding="utf-8")
        problem, _warnings = mux.trial_mux(self.cfg, self.d)
        self.assertIn("chapters", problem.lower())

    def test_a_missing_subtitle_is_a_warning_as_in_the_mux(self) -> None:
        (self.d / "subs" / "film.en.srt").unlink()
        problem, warnings = mux.trial_mux(self.cfg, self.d)
        self.assertIsNone(problem)
        self.assertIn("subtitle file is missing", warnings[0])


if __name__ == "__main__":
    unittest.main()
