"""Sources that are not what they say: mono in a stereo track, a picture that starts late, forced lines in a full PGS track."""

from __future__ import annotations

import contextlib
import io
import json
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import audio, config, mux, paths, probe, subs, subsync, workflow  # noqa: E402

TOOLS = paths.FFMPEG.is_file() and paths.MKVMERGE.is_file() and paths.FLAC.is_file()
SRT = "".join("%d\n00:00:%02d,000 --> 00:00:%02d,500\nLine %d\n\n" % (i, i, i, i) for i in range(2, 9))
XML = ("<?xml version=\"1.0\"?><Chapters><EditionEntry>%s</EditionEntry></Chapters>" % "".join(
    "<ChapterAtom><ChapterTimeStart>00:00:%02d.000000000</ChapterTimeStart><ChapterDisplay><ChapterString>C%d</ChapterString>"
    "<ChapterLanguage>eng</ChapterLanguage></ChapterDisplay></ChapterAtom>" % (t, t) for t in (0, 4, 8)))


def ff(*args):
    subprocess.run([str(paths.FFMPEG), "-v", "error", "-y", *map(str, args)], check=True)


@unittest.skipUnless(TOOLS, "needs ffmpeg, flac and mkvmerge")
class DualMono(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)

    def sound(self, name, pan, seconds=100):
        f = self.d / (name + ".mka")
        ff("-f", "lavfi", "-i", "anoisesrc=d=%d:r=48000:a=0.2:seed=1" % seconds, "-f", "lavfi", "-i", "anoisesrc=d=%d:r=48000:a=0.2:seed=2" % seconds,
           "-filter_complex", "[0:a][1:a]amerge=inputs=2,pan=stereo|" + pan, "-c:a", "flac", f)
        return f

    def test_equal_channels_and_nothing_else(self):
        self.assertIs(audio.is_dual_mono(self.sound("mono", "c0=c0|c1=c0"), 0, 100), True)
        self.assertIs(audio.is_dual_mono(self.sound("stereo", "c0=c0|c1=c1"), 0, 100), False)
        self.assertIs(audio.is_dual_mono(self.sound("narrow", "c0=c0+0.02*c1|c1=c0-0.02*c1"), 0, 100), False)
        self.assertIsNone(audio.is_dual_mono(self.sound("silent", "c0=0*c0|c1=0*c0"), 0, 100))

    def test_the_mono_track_has_the_same_samples(self):
        f = self.sound("mono", "c0=c0|c1=c0", 3)
        e = {"track": 0, "engine": "flac", "fmt": "flac", "channels": 2, "bits": 16, "label": "2.0", "downmix": "1"}
        (self.d / "out").mkdir()
        with contextlib.redirect_stdout(io.StringIO()):
            out = audio._convert_track(e, f, self.d / "out")

        def samples(path, *how):
            return subprocess.run([str(paths.FFMPEG), "-v", "error", "-i", str(path), *how, "-f", "s16le", "-"], capture_output=True).stdout
        self.assertEqual(samples(out), samples(f, "-af", "pan=mono|c0=c0"))
        self.assertEqual(audio.name_audio_problem("Film.2020.1080p.BluRay.FLAC1.0.x264-Clear", e), None)

    def test_a_note_in_film_json_becomes_a_warning_until_it_is_mono(self):
        cfg = {"name": "x", "source": str(self.sound("mono", "c0=c0|c1=c0")), "info": {"video_seconds": 100.0},
               "audio": [{"track": 0, "engine": "flac", "fmt": "flac", "src": "FLAC", "channels": 2, "bits": 16, "default": True}]}
        config.save_film(cfg, self.d)
        with contextlib.redirect_stdout(io.StringIO()):
            audio.find_dual_mono(cfg, self.d)
        saved = config.read_film(self.d)
        self.assertIn("FLAC 1.0", audio.tracker_problems(saved)[1][0])
        saved["audio"][0]["downmix"] = "1"
        self.assertEqual(audio.tracker_problems(saved), ([], []))


@unittest.skipUnless(TOOLS, "needs ffmpeg and mkvmerge")
class LatePicture(unittest.TestCase):
    def test_subtitles_and_chapters_move_with_the_picture(self):
        """A source whose picture starts at 2 s: the encode starts at 0, and so has everything else to move."""
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "en.srt").write_text(SRT)
            (d / "ch.xml").write_text(XML)
            ff("-f", "lavfi", "-i", "color=c=gray:s=64x64:r=24:d=10", "-c:v", "libx264", "-bf", "0", "-f", "h264", d / "v.264")
            subprocess.run([str(paths.MKVMERGE), "-q", "-o", str(d / "src.mkv"), "--sync", "0:2000", "--default-duration", "0:24p", str(d / "v.264"),
                            str(d / "en.srt"), "--chapters", str(d / "ch.xml")], check=True)
            self.assertEqual(probe.picture_start_ms(d / "src.mkv"), 2000)
            film = d / "film"
            film.mkdir()
            with contextlib.redirect_stdout(io.StringIO()):
                probe.extract_chapters_xml(d / "src.mkv", film)
            self.assertEqual(probe.chapter_times(film / "chapters.xml"), [0.0, 2.0, 6.0])
            meta = subs.source_mkv_meta(d / "src.mkv")[1]
            cfg = {"name": "x", "source": str(d / "src.mkv"), "codec": "x264", "video": {}, "info": {"fps": "24/1"},
                   "subs": [{"src_id": meta[0]["id"], "lang": "eng", "name": "English", "enabled": True}]}
            args = mux._mux_args(cfg, film, types.SimpleNamespace(no_ask=True, pgs=None, title=""), d / "v.264", None, [], meta, d / "out.mkv")[0]
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertLess(mux.run_mux_progress(args)[0], 2)
            text = subprocess.run([str(paths.FFMPEG), "-v", "error", "-i", str(d / "out.mkv"), "-map", "0:s:0", "-f", "srt", "-"],
                                  capture_output=True, text=True).stdout
            self.assertIn("00:00:00,000 --> 00:00:00,500\nLine 2", text.replace("\r", ""))

    def test_a_normal_source_is_left_alone(self):
        for pts, want in ((0.0, 0), (0.042, 0), (None, 0), (1.0, 1000)):
            with mock.patch.object(probe, "first_packet_pts", return_value=pts):
                self.assertEqual(probe.picture_start_ms("x"), want)


def segment(kind, body, t=0):
    return b"PG" + (t * 90000).to_bytes(4, "big") + bytes(4) + bytes([kind]) + len(body).to_bytes(2, "big") + body


def picture(t, *flags):
    """A PGS composition with one object for each flag byte (0x40 forced, 0x80 cropped)."""
    objects = b"".join(b"\0\0\0" + bytes([f]) + bytes(12 if f & 0x80 else 4) for f in flags)
    return segment(0x16, bytes(7) + b"\x80\0\0" + bytes([len(flags)]) + objects, t)


class ForcedLines(unittest.TestCase):
    def test_lines_are_counted_and_cropped_objects_skipped_right(self):
        raw = picture(1, 0) + picture(2, 0x40) + picture(3, 0x80, 0x40) + picture(4, 0x80, 0) + segment(0x16, bytes(11), 5)
        self.assertEqual(subsync.forced_lines(raw), (2, 4))
        self.assertEqual(subsync.forced_lines(b""), (0, 0))

    def test_only_a_mixed_track_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "subs" / subsync.DISC
            folder.mkdir(parents=True)
            for i, raw in ((2, picture(1, 0) + picture(2, 0x40)), (3, picture(1, 0x40)), (4, picture(1, 0))):
                (folder / ("%02d.sup" % i)).write_bytes(raw)
            meta = [{"id": i, "pgs": True, "lang": "eng"} for i in (2, 3, 4, 5)]
            with mock.patch.object(subs, "source_mkv_meta", return_value=("", meta)):
                self.assertEqual(subsync._forced_in_full_tracks({"source": "x"}, Path(tmp)), [{"track": 2, "lang": "eng", "lines": 1, "of": 2}])

    def test_a_forced_track_that_is_left_out_is_named(self):
        meta = [{"id": 3, "lang": "eng", "name": "", "forced": True, "pgs": True, "codec": "HDMV PGS"},
                {"id": 4, "lang": "ger", "name": "Forced", "forced": False, "pgs": True, "codec": "HDMV PGS"}]
        cfg = {"source": __file__, "audio": [{"lang": "fre", "default": True, "engine": "copy"}], "subs": [{"lang": "eng", "name": "English"}]}
        with mock.patch.object(workflow, "source_mkv_meta", return_value=("", meta)):
            self.assertEqual(len(workflow.forced_left_out(cfg)), 1)
            self.assertIn("forced English", workflow.forced_left_out(cfg)[0])
            cfg["subs"].append({"lang": "en-US", "name": "Signs", "forced": True})
            self.assertEqual(workflow.forced_left_out(cfg), [])


if __name__ == "__main__":
    unittest.main()
