"""Tracks that start later than the picture keep their place from the source to the final, with the real tools."""

from __future__ import annotations

import contextlib
import io
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import audio, config, mux, paths  # noqa: E402
from engine.core import run  # noqa: E402

NAME = "Film.2020.1080p.BluRay.DD2.0.x264-Clear"


def ffmpeg(*args):
    r = run([paths.FFMPEG, "-v", "error", "-y", *args])
    assert r.returncode == 0, r.stderr


def mkvmerge(*args):
    r = run([paths.MKVMERGE, "-q", *args])
    assert r.returncode == 0, r.stdout


def first_packet(path, selector):
    return round(audio._first_packet_pts(path, selector) * 1000)


@unittest.skipUnless(paths.FFMPEG.is_file() and paths.MKVMERGE.is_file(), "needs ffmpeg and mkvmerge")
class LateTracks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory(prefix="enkode-sync-test-")
        cls.addClassCleanup(tmp.cleanup)
        cls.t = t = Path(tmp.name)
        ffmpeg("-f", "lavfi", "-i", "color=s=320x180:r=24:d=24", "-c:v", "libx264", "-bf", "2", t / "v.264")
        ffmpeg("-f", "lavfi", "-i", "sine=440:r=48000:d=10", "-ac", "2", "-c:a", "ac3", "-b:a", "192k", t / "a.ac3")
        ffmpeg("-f", "lavfi", "-i", "sine=440:r=48000:d=10", "-ac", "2", "-c:a", "aac", t / "a.m4a")
        # 7.3 s is more than ffprobe reads before it reports start_time; 0.021 s is only codec delay
        mkvmerge("-o", t / "src.mkv", "--default-duration", "0:24p", t / "v.264", "--sync", "0:7300", t / "a.ac3",
                 "--sync", "0:21", t / "a.ac3", t / "a.ac3")
        ffmpeg("-i", t / "src.mkv", "-map", "0", "-c", "copy", t / "remuxed.mkv")

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="enkode-sync-film-")
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        (self.d / "video.264").write_bytes((self.t / "v.264").read_bytes())
        for name in ("bitrate_plots", "hdr_plots"):
            p = mock.patch.object(mux, name, lambda c, d: [])
            p.start()
            self.addCleanup(p.stop)
        p = mock.patch.object(mux, "refresh_description", lambda d: None)
        p.start()
        self.addCleanup(p.stop)

    def film(self, *tracks, source="src.mkv"):
        config.save_film({"name": NAME, "codec": "x264", "tier": "transparent", "source": str(self.t / source), "chapters": False,
                          "video": {"hdr": False}, "info": {"fps": "24", "frames": 576}, "subs": [], "subs_auto": False,
                          "audio": [dict({"track": i, "engine": "copy", "src": "DD", "label": "2.0", "channels": 2, "lang": "eng",
                                          "default": i == 0}, **t) for i, t in enumerate(tracks)]}, self.d)

    def command(self, fn, **kw):
        a = dict(dir=str(self.d), dry=False, no_ask=True, title=None, clean=False, pgs=None, no_verify=True, force_name=True,
                 allow_missing_audio=False)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            try:
                fn(types.SimpleNamespace(**dict(a, **kw)))
            except SystemExit as exc:
                self.fail("%s: %s" % (exc.code, out.getvalue()))
        return out.getvalue()

    def starts(self):
        final = self.d / (NAME + ".mkv")
        return [first_packet(final, "a:%d" % i) for i in range(len(config.read_film(self.d)["audio"]))]

    def test_a_late_track_of_the_source_starts_as_late_in_the_final(self):
        for source in ("src.mkv", "remuxed.mkv"):
            with self.subTest(source):
                self.film({}, {}, {}, source=source)
                self.command(audio.cmd_audio)
                rows = config.read_film(self.d)["audio"]
                self.assertEqual([r["delay_ms"] for r in rows], [7300, 0, 0])
                self.assertEqual([first_packet(self.d / r["file"], "a:0") for r in rows], [0, 0, 0])
                self.command(mux.cmd_mux)
                self.assertEqual(self.starts(), [7300, 0, 0])

    def test_a_track_that_starts_before_the_picture_is_cut_there(self):
        early = self.d / "early.mkv"
        mkvmerge("-o", early, "--default-duration", "0:24p", "--sync", "0:1000", self.t / "v.264", self.t / "a.ac3")
        self.film({}, source=early)
        self.command(audio.cmd_audio)
        self.assertEqual(config.read_film(self.d)["audio"][0]["delay_ms"], -1000)
        self.command(mux.cmd_mux)
        self.assertLess(self.starts()[0], 32)                       # one AC-3 frame
        self.assertAlmostEqual(audio._source_track(self.d / (NAME + ".mkv"), 0)[1], 9.0, delta=0.05)

    def test_an_added_late_track_is_not_moved_twice(self):
        self.film({"added_from": {"file": str(self.t / "src.mkv"), "track": 0, "name": "other"}}, source="remuxed.mkv")
        self.command(audio.cmd_audio)
        self.command(mux.cmd_mux)
        self.assertEqual(self.starts(), [7300])

    def test_a_copy_made_by_an_older_version_keeps_its_place(self):
        # it still carries the late start itself
        (self.d / "audio").mkdir()
        ffmpeg("-i", self.t / "src.mkv", "-map", "0:a:0", "-c", "copy", self.d / "audio" / "01.mka")
        self.assertEqual(first_packet(self.d / "audio" / "01.mka", "a:0"), 7300)
        done = {"file": "audio/01.mka", "done": True}
        for label, extra in (("source", {}), ("added", {"added_from": {"file": str(self.t / "src.mkv"), "track": 0, "name": "x", "delay_ms": 7300}})):
            with self.subTest(label):
                self.film(dict(done, **extra))
                self.command(mux.cmd_mux)
                self.assertEqual(self.starts(), [7300])

    def test_a_delay_set_by_hand_wins(self):
        self.film({"delay_ms": 200})
        self.command(audio.cmd_audio)
        self.assertEqual(config.read_film(self.d)["audio"][0]["delay_ms"], 200)
        self.command(mux.cmd_mux)
        self.assertLess(abs(self.starts()[0] - 200), 2)

    def test_the_length_of_a_late_track_does_not_include_its_delay(self):
        for source in ("src.mkv", "remuxed.mkv"):
            with self.subTest(source):
                self.assertAlmostEqual(audio._source_track(self.t / source, 0)[1], 10.0, delta=0.1)
                self.assertAlmostEqual(audio._source_track(self.t / source, 2)[1], 10.0, delta=0.1)

    def test_an_equal_start_of_all_tracks_is_no_delay(self):
        ts = self.d / "disc.m2ts"
        ffmpeg("-i", self.t / "src.mkv", "-map", "0:v", "-map", "0:a:2", "-c", "copy", "-output_ts_offset", "600", ts)
        self.assertGreater(first_packet(ts, "v:0"), 600000)
        self.assertEqual(audio.file_audio_delays(ts, 1), [0])


if __name__ == "__main__":
    unittest.main()
