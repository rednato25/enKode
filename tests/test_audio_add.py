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

from engine import audio, config, probe, settings  # noqa: E402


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

    def run_add(self, *files, streams=None, delays=None):
        out = io.StringIO()
        args = types.SimpleNamespace(dir=str(self.d), file=list(files))
        with mock.patch.object(audio, "ffprobe_json", return_value={"streams": streams if streams is not None else self.streams}), \
             mock.patch.object(audio, "file_audio_delays", side_effect=lambda path, count: list(delays) if delays is not None else [0] * count):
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
            self.assertEqual(e["added_from"], {"file": str(self.other.resolve()), "track": i, "name": self.other.stem, "delay_ms": 0})
            self.assertEqual(e["default"], i == 0)       # the source of this film has no audio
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
        self.assertFalse(any(e["default"] for e in entries[2:]))
        self.assertIn("[3] DTS-HD MA 5.1 chi", self.out)

    def test_a_film_without_audio_gets_the_first_added_track_that_is_no_commentary_as_default(self):
        self.assertEqual(self.run_add(str(self.other), streams=[self.streams[2], self.streams[0], self.streams[1]]), 0, self.out)
        self.assertEqual([e["default"] for e in self.entries()], [False, True, False])

    def test_edits_made_while_the_file_is_read_are_kept(self):
        def edit(path, count):
            config.update_film(self.d, lambda c: (c.update(title="New title"), c["audio"].append(
                {"track": 0, "engine": "copy", "src": "FLAC", "label": "1.0", "channels": 1, "default": True})))
            return [0] * count
        with mock.patch.object(audio, "ffprobe_json", return_value={"streams": self.streams}), \
                mock.patch.object(audio, "file_audio_delays", side_effect=edit), contextlib.redirect_stdout(io.StringIO()):
            audio.cmd_audio_add(types.SimpleNamespace(dir=str(self.d), file=[str(self.other)]))
        cfg = config.read_film(self.d)
        self.assertEqual(cfg["title"], "New title")
        self.assertEqual([e["track"] for e in cfg["audio"]], [0, 1, 2, 3])
        self.assertEqual([e["default"] for e in cfg["audio"]], [True, False, False, False])

    def test_the_same_file_and_stream_are_not_added_twice(self):
        self.assertEqual(self.run_add(str(self.other)), 0, self.out)
        self.assertEqual(self.run_add(str(self.other)), 0, self.out)
        self.assertEqual(len(self.entries()), 3)
        self.assertIn("already added", self.out)
        self.assertIn("no audio tracks added", self.out)

    def test_the_timestamp_offset_already_in_the_added_file_is_kept_per_track(self):
        self.assertEqual(self.run_add(str(self.other), delays=[12314, 12374, 0]), 0, self.out)
        self.assertEqual([e["added_from"]["delay_ms"] for e in self.entries()], [12314, 12374, 0])
        self.assertIn("delay +12.314 s", self.out)
        self.assertIn("delay +12.374 s", self.out)
        self.assertNotIn("delay +0.000", self.out)

    def test_old_added_tracks_get_their_delay_from_the_first_packet(self):
        cfg = config.read_film(self.d)
        cfg["audio"] = [
            {"track": 4, "engine": "skip", "added_from": {"file": str(self.other.resolve()), "track": 0, "name": "other"}},
            {"track": 5, "engine": "skip", "added_from": {"file": str(self.other.resolve()), "track": 2, "name": "other"}},
        ]
        config.save_film(cfg, self.d)
        with mock.patch.object(audio, "file_audio_delays", return_value=[12314, 12374, 12314]) as measure:
            self.assertTrue(audio.fill_delays(cfg, self.d))
        measure.assert_called_once_with(self.other.resolve(), 3)
        self.assertEqual([e["added_from"]["delay_ms"] for e in cfg["audio"]], [12314, 12314])
        self.assertFalse(audio.fill_delays(cfg, self.d))

    def test_first_packet_offsets_are_measured_against_the_video(self):
        outputs = {"v:0": "0.000000\n", "a:0": "12.314000\n", "a:1": "12.374000\n", "a:2": "12.314000\n"}

        def fake_run(cmd):
            return types.SimpleNamespace(stdout=outputs[cmd[cmd.index("-select_streams") + 1]])

        with mock.patch.object(probe, "run", side_effect=fake_run):
            self.assertEqual(audio.file_audio_delays(self.other, 3), [12314, 12374, 12314])

    def test_an_audio_only_file_is_measured_against_its_first_audio_track(self):
        outputs = {"v:0": "", "a:0": "10.000000\n", "a:1": "10.500000\n"}

        def fake_run(cmd):
            return types.SimpleNamespace(stdout=outputs[cmd[cmd.index("-select_streams") + 1]])

        with mock.patch.object(probe, "run", side_effect=fake_run):
            self.assertEqual(audio.file_audio_delays(self.other, 2), [0, 500])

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


class AudioDelayEdit(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        self.other = self.d / "hybrid.mkv"
        self.other.write_bytes(b"other")
        config.save_film(
            {"name": "Film.1984.1080p.BluRay.FLAC1.0.x265-Test", "codec": "x265", "tier": "transparent",
             "source": str(self.d / "source.mkv"), "video": {}, "info": {},
             "audio": [
                 {"track": 5, "engine": "flac", "fmt": "flac", "src": "LPCM", "label": "1.0", "lang": "chi",
                  "channels": 1, "done": True, "file": "audio/06.flac",
                  "added_from": {"file": str(self.other), "track": 1, "name": "hybrid", "delay_ms": 12374}},
                 {"track": 0, "engine": "flac", "fmt": "flac", "src": "FLAC", "label": "2.0", "lang": "chi",
                  "channels": 2, "done": True, "file": "audio/01.flac"},
             ]},
            self.d,
        )

    def change(self, index, *pairs):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            try:
                audio.cmd_audio_set(types.SimpleNamespace(dir=str(self.d), index=index, set=list(pairs)))
                code = 0
            except SystemExit as exc:
                code = exc.code or 1
        self.out = out.getvalue()
        return code

    def track(self, index):
        return config.read_film(self.d)["audio"][index]

    def test_delay_ms_sets_the_absolute_value_without_converting_the_audio_again(self):
        self.assertEqual(self.change(0, "delay_ms=12574"), 0, self.out)
        entry = self.track(0)
        self.assertEqual(entry["delay_ms"], 12574)
        self.assertEqual(entry["added_from"]["delay_ms"], 12374)
        self.assertEqual(audio.added_delay_ms(entry), 12574)
        self.assertTrue(entry["done"])
        self.assertEqual(entry["file"], "audio/06.flac")
        self.assertIn("delay_ms=12574", self.out)
        self.assertIn("run film mux", self.out)

    def test_delay_plus_or_minus_is_a_change_from_the_current_delay(self):
        self.assertEqual(self.change(0, "delay=+200"), 0, self.out)
        self.assertEqual(audio.added_delay_ms(self.track(0)), 12574)
        self.assertEqual(self.change(0, "delay=-300"), 0, self.out)
        self.assertEqual(audio.added_delay_ms(self.track(0)), 12274)
        self.assertIn("(-300 ms)", self.out)

    def test_delay_also_applies_to_a_track_from_the_source(self):
        self.assertEqual(self.change(1, "delay_ms=200"), 0, self.out)
        entry = self.track(1)
        self.assertEqual(entry["delay_ms"], 200)
        self.assertTrue(entry["done"])
        self.assertEqual(entry["file"], "audio/01.flac")
        self.assertEqual(audio.added_delay_ms(entry), 200)

    def test_a_nudge_starts_from_the_measured_start_of_a_source_track(self):
        (self.d / "source.mkv").write_bytes(b"source")
        with mock.patch.object(audio, "file_audio_delays", return_value=[7300]):
            self.assertEqual(self.change(1, "delay=+200"), 0, self.out)
            self.assertEqual(self.track(1)["delay_ms"], 7500)
            config.update_film(self.d, lambda c: c["audio"][1].pop("delay_ms") and None)
            with contextlib.redirect_stdout(io.StringIO()):
                settings.cmd_set(types.SimpleNamespace(dir=str(self.d), set=["audio.1.delay=-300"], vpy=False))
        self.assertEqual(self.track(1)["delay_ms"], 7000)

    def test_delay_rejects_something_that_is_not_whole_milliseconds(self):
        self.assertEqual(self.change(0, "delay=200ms"), 1, self.out)
        self.assertEqual(self.track(0)["added_from"]["delay_ms"], 12374)
        self.assertEqual(audio.added_delay_ms(self.track(0)), 12374)
        self.assertIn("whole milliseconds", self.out)


class AudioRemove(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        (self.d / "audio").mkdir()
        (self.d / "audio" / "01.mka").write_bytes(b"source copy")
        (self.d / "audio" / "02.flac").write_bytes(b"converted second track")
        (self.d / "audio" / "03.ec3").write_bytes(b"converted third track")
        config.save_film(
            {"name": "Film.1984.1080p.BluRay.FLAC2.0.x265-Test", "codec": "x265", "tier": "transparent",
             "source": str(self.d / "source.mkv"), "video": {}, "info": {},
             "audio": [
                 {"track": 0, "engine": "copy", "src": "FLAC", "label": "2.0", "lang": "chi",
                  "done": True, "file": "audio/01.mka"},
                 {"track": 4, "engine": "flac", "fmt": "flac", "src": "LPCM", "label": "1.0", "lang": "chi",
                  "done": True, "file": "audio/02.flac",
                  "added_from": {"file": str(self.d / "other.mkv"), "track": 0, "name": "other", "delay_ms": 12314}},
                 {"track": 5, "engine": "deew", "fmt": "ddp", "bitrate": 1024, "src": "DTS", "label": "5.1",
                  "lang": "chi", "done": True, "file": "audio/03.ec3",
                  "added_from": {"file": str(self.d / "other.mkv"), "track": 1, "name": "other", "delay_ms": 12314}},
             ]},
            self.d,
        )

    def change(self, *pairs):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            try:
                settings.cmd_set(types.SimpleNamespace(dir=str(self.d), set=list(pairs), vpy=False))
                code = 0
            except SystemExit as exc:
                code = exc.code or 1
        self.out = out.getvalue()
        return code

    def entries(self):
        return config.read_film(self.d)["audio"]

    def test_remove_deletes_the_added_row_and_its_converted_file_only(self):
        self.assertEqual(self.change("audio.1.remove=true"), 0, self.out)
        entries = self.entries()
        self.assertEqual([e["track"] for e in entries], [0, 5])
        self.assertFalse((self.d / "audio" / "02.flac").exists())
        self.assertTrue((self.d / "audio" / "03.ec3").is_file())
        self.assertTrue((self.d / "audio" / "01.mka").is_file())
        self.assertIn("audio.1.remove (audio/02.flac)", self.out)

    def test_a_track_from_the_film_source_cannot_be_removed(self):
        self.assertEqual(self.change("audio.0.remove=true"), 1, self.out)
        self.assertEqual([e["track"] for e in self.entries()], [0, 4, 5])
        self.assertIn("comes from the film source", self.out)

    def test_remove_needs_true_and_does_not_mix_with_other_audio_edits(self):
        self.assertEqual(self.change("audio.1.remove=false"), 1, self.out)
        self.assertEqual(self.change("audio.1.remove=true", "audio.2.mkv_name=Renamed"), 1, self.out)
        self.assertEqual([e["track"] for e in self.entries()], [0, 4, 5])
        self.assertIn("own film set call", self.out)


if __name__ == "__main__":
    unittest.main()
