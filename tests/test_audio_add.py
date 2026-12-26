"""audio-add: tracks of another version or cut join film.json and remember where they come from."""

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

from engine import audio, config  # noqa: E402


class AudioAdd(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        self.source = self.d / "source.mkv"
        self.source.write_bytes(b"source")
        self.other = self.d / "Shanghai.Blues.1984.2160p.CHN.UHD.Blu-ray-DStudio.mkv"
        self.other.write_bytes(b"other")
        config.save_film(
            {"name": "Film.1984.1080p.BluRay.FLAC2.0.x264-Test", "codec": "x264", "tier": "transparent",
             "source": str(self.source), "video": {}, "info": {}, "audio": []},
            self.d,
        )
        self.streams = [
            {"index": 1, "codec_type": "audio", "codec_name": "dts", "profile": "DTS-HD MA",
             "channels": 6, "channel_layout": "5.1(side)", "bits_per_raw_sample": "24", "tags": {"language": "chi"}},
            {"index": 2, "codec_type": "audio", "codec_name": "pcm_s24le",
             "channels": 1, "bits_per_raw_sample": "24", "tags": {"language": "chi"}},
            {"index": 3, "codec_type": "audio", "codec_name": "flac", "channels": 2, "bits_per_raw_sample": "16",
             "tags": {"language": "eng", "title": "Director's Commentary / FLAC"}},
        ]

    def run_add(self, *files, streams=None):
        out = io.StringIO()
        args = types.SimpleNamespace(dir=str(self.d), file=list(files))
        with mock.patch.object(audio, "ffprobe_json", return_value={"streams": streams if streams is not None else self.streams}):
            with contextlib.redirect_stdout(out):
                try:
                    audio.cmd_audio_add(args)
                    code = 0
                except SystemExit as exc:
                    code = exc.code
        self.out = out.getvalue()
        return code

    def entries(self):
        return config.read_film(self.d)["audio"]

    def test_adds_every_audio_track_with_its_own_source_and_slot(self):
        self.assertEqual(self.run_add(str(self.other)), 0, self.out)
        entries = self.entries()
        self.assertEqual(len(entries), 3)
        for i, e in enumerate(entries):
            self.assertEqual(e["track"], i)
            self.assertEqual(e["stream"], i + 1)
            self.assertEqual(e["added_from"], {"file": str(self.other.resolve()), "track": i, "name": self.other.stem})
            self.assertFalse(e["default"])
            self.assertNotIn("file", e)
            self.assertNotIn("done", e)
            self.assertNotEqual(e["engine"], "skip")
        self.assertEqual(entries[0]["engine"], "deew")
        self.assertEqual(entries[0]["mkv_name"], "5.1 Mix")
        self.assertEqual(entries[0]["lang"], "chi")
        self.assertTrue(entries[2]["commentary"])
        self.assertEqual(entries[2]["mkv_name"], "Director's Commentary")

    def test_added_tracks_continue_after_the_source_tracks(self):
        config.update_film(self.d, lambda c: c["audio"].extend([
            {"track": 0, "engine": "copy", "fmt": "", "src": "FLAC", "label": "1.0", "channels": 1},
            {"track": 1, "engine": "skip", "fmt": "", "src": "AC3", "label": "2.0", "channels": 2},
        ]))
        self.assertEqual(self.run_add(str(self.other)), 0, self.out)
        entries = self.entries()
        self.assertEqual([e["track"] for e in entries], [0, 1, 2, 3, 4])
        self.assertNotIn("added_from", entries[0])
        self.assertEqual([e["added_from"]["track"] for e in entries[2:]], [0, 1, 2])
        self.assertIn("[3] DTS-HD MA 5.1 chi", self.out)

    def test_the_same_file_and_stream_are_not_added_twice(self):
        self.assertEqual(self.run_add(str(self.other)), 0, self.out)
        self.assertEqual(self.run_add(str(self.other)), 0, self.out)
        self.assertEqual(len(self.entries()), 3)
        self.assertIn("already added", self.out)
        self.assertIn("no audio tracks added", self.out)

    def test_the_film_source_is_not_added_to_itself(self):
        self.assertEqual(self.run_add(str(self.source)), 0, self.out)
        self.assertEqual(self.entries(), [])
        self.assertIn("already the film source", self.out)

    def test_a_file_without_audio_or_missing_changes_nothing(self):
        streams = [{"index": 0, "codec_type": "video", "codec_name": "hevc"}]
        self.assertEqual(self.run_add(str(self.other), streams=streams), 1)
        self.assertIn("no audio tracks", self.out)
        self.assertEqual(self.entries(), [])
        self.assertEqual(self.run_add(str(self.d / "gone.mkv")), 1)
        self.assertIn("can't find the audio source file", self.out)
        self.assertEqual(self.entries(), [])

    def test_one_bad_file_leaves_the_other_files_unadded(self):
        second = self.d / "second.mkv"
        second.write_bytes(b"second")
        streams = [{"index": 1, "codec_type": "video", "codec_name": "hevc"}]
        with mock.patch.object(audio, "ffprobe_json", side_effect=[{"streams": self.streams}, {"streams": streams}]):
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                with self.assertRaises(SystemExit):
                    audio.cmd_audio_add(types.SimpleNamespace(dir=str(self.d), file=[str(self.other), str(second)]))
        self.assertIn("no audio tracks", out.getvalue())
        self.assertEqual(self.entries(), [])


if __name__ == "__main__":
    unittest.main()
