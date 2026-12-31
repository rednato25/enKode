"""The trial mux: the real mkvmerge on two seconds, with the subtitles, languages, chapters and tags of the film."""

from __future__ import annotations

import json
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import mux, paths, subs  # noqa: E402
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

    def test_a_missing_subtitle_stops_as_in_the_mux(self) -> None:
        (self.d / "subs" / "film.en.srt").unlink()
        self.assertIn("subtitle file is missing", mux.trial_mux(self.cfg, self.d)[0])
        self.cfg["subs"][0]["enabled"] = False
        self.assertEqual(mux.trial_mux(self.cfg, self.d), (None, []))

    def test_flags_and_letters_reach_the_file(self) -> None:
        """An old Romanian code page and a source track that is wrongly marked forced, through the real mkvmerge."""
        old = self.d / "subs" / "film.ro.srt"
        old.write_bytes(SRT.replace("Hello", "\u015fi \u0163ar\u0103").encode("cp1250"))
        self.cfg["subs"].append({"file": "subs/film.ro.srt", "lang": "rum", "name": "Romanian", "default": False, "forced": False})
        source = Path(self.cfg["source"])
        marked = source.with_name("marked.mkv")
        run([paths.MKVMERGE, "-q", "-o", marked, "--forced-display-flag", "0:1", source, "--forced-display-flag", "0:1", self.d / "subs" / "film.en.srt"])
        meta = subs.source_mkv_meta(marked)[1]
        self.assertTrue(meta[0]["forced"])
        self.cfg.update(source=str(marked))
        self.cfg["subs"].append({"src_id": meta[0]["id"], "lang": "fre", "name": "French", "default": False, "forced": False})
        sound = self.d / "sound.flac"
        run([paths.FFMPEG, "-v", "error", "-f", "lavfi", "-i", "anullsrc=d=1", sound])
        ready = [dict(self.cfg["audio"][0], file="sound.flac", default=False)]
        out = self.d / "out.mkv"
        args = mux._mux_args(self.cfg, self.d, types.SimpleNamespace(no_ask=True, pgs=None, title="T"), source, None, ready, meta, out)[0]
        self.assertLess(mux.run_mux_progress(args)[0], 2)
        tracks = json.loads(run([paths.MKVMERGE, "-J", out]).stdout)["tracks"]
        self.assertEqual([t["properties"]["default_track"] for t in tracks], [True, True, True, False, False])     # one of the audio always
        self.assertFalse(any(t["properties"]["forced_track"] for t in tracks))
        text = run([paths.FFMPEG, "-v", "error", "-i", out, "-map", "0:s:1", "-f", "srt", "-"]).stdout
        self.assertIn("\u0163ar\u0103", text)

    def test_source_subtitles_are_not_read_from_the_whole_source(self) -> None:
        source = Path(self.d).parent / "source-with-subs.mkv"
        subtitle = Path(self.d).parent / "source.en.srt"
        subtitle.write_text(SRT, encoding="utf-8")
        run([paths.FFMPEG, "-v", "error", "-f", "lavfi", "-i", "color=s=320x180:r=24:d=1", "-i", str(subtitle),
             "-map", "0:v:0", "-map", "1:0", "-c:v", "libx264", "-c:s", "srt", str(source)])
        meta = subs.source_mkv_meta(source)[1]
        self.assertEqual(len(meta), 1)
        self.cfg["source"] = str(source)
        self.cfg["subs"] = [{"src_id": meta[0]["id"], "lang": "eng", "name": "From source", "default": True,
                             "forced": False}]
        seen = []
        with mock.patch.object(mux, "run_mux_progress",
                               side_effect=lambda args: seen.extend(map(str, args)) or (2, "")):
            mux.trial_mux(self.cfg, self.d)
        self.assertNotIn(str(source), seen)
        self.assertNotIn("--subtitle-tracks", seen)
        self.assertIn("0:From source", seen)
        self.assertIn("0:eng", seen)
        self.assertEqual(mux.trial_mux(self.cfg, self.d), (None, []))


if __name__ == "__main__":
    unittest.main()
