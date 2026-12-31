"""film audio: every track is written to a temporary folder, checked, then put in place and saved at once."""

from __future__ import annotations

import contextlib
import io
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

from engine import audio, config  # noqa: E402


def track(index, engine="deew", **kw):
    e = {"track": index, "lang": "eng", "title": "", "src": "DTS-HD MA", "label": "5.1", "channels": 6, "bits": 24,
         "engine": engine, "fmt": "ddp", "bitrate": 1024, "extra": [], "downmix": "", "action": "", "mkv_name": "",
         "commentary": False, "default": index == 0}
    e.update(kw)
    return e


class AudioRun(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        (self.d / "audio").mkdir()
        self.outputs = {"deew": [("%s.ec3", b"new")]}
        self.rc = 0
        self.probed = {"codec_name": "eac3", "channels": 6}
        self.duration = 3600.0
        self.on_run = None
        self.commands = []
        for name, new in (("run_prog", self.tool), ("_probe_media", self.probe), ("_source_track", self.source)):
            p = mock.patch.object(audio, name, new)
            p.start()
            self.addCleanup(p.stop)

    def save(self, *tracks):
        config.save_film({"name": "F-Clear", "codec": "x264", "source": str(self.d / "src.mkv"), "video": {},
                          "info": {}, "audio": list(tracks)}, self.d)

    def tool(self, label, cmd, check=True):
        cmd = [str(x) for x in cmd]
        self.commands.append(cmd)
        if self.on_run:
            self.on_run(cmd)
        if self.rc:
            return self.rc
        if "-on" in cmd:
            folder, name = Path(cmd[cmd.index("-o") + 1]), cmd[cmd.index("-on") + 1]
            for pattern, data in self.outputs["deew"]:
                (folder / (pattern % name if "%" in pattern else pattern)).write_bytes(data)
        elif "-o" in cmd:
            Path(cmd[cmd.index("-o") + 1]).write_bytes(b"flac")
        else:
            Path(cmd[-1]).write_bytes(b"out")
        return 0

    def probe(self, path, stream_sel=None):
        return dict(self.probed), self.duration

    def source(self, src, index):
        return {"codec_name": "dts", "channels": self.tracks()[index]["channels"]}, 3600.0

    def run_audio(self, dry=False):
        out, code = io.StringIO(), 0
        with contextlib.redirect_stdout(out):
            try:
                audio.cmd_audio(types.SimpleNamespace(dir=str(self.d), dry=dry, no_ask=True))
            except SystemExit as exc:
                code = exc.code
        self.out = out.getvalue()
        return code

    def tracks(self):
        return config.read_film(self.d)["audio"]

    def test_a_bitrate_change_replaces_the_existing_file(self):
        # 01.ec3 from the first run used to hide the new file: "wrote nothing", not done, exit 0
        (self.d / "audio" / "01.ec3").write_bytes(b"old 640")
        self.save(track(0))
        self.assertEqual(self.run_audio(), 0)
        self.assertEqual((self.d / "audio" / "01.ec3").read_bytes(), b"new")
        self.assertEqual((self.tracks()[0]["file"], self.tracks()[0]["done"]), ("audio/01.ec3", True))
        self.assertEqual([p.name for p in (self.d / "audio").iterdir()], ["01.ec3"])

    def test_a_failed_tool_fails_the_command_and_keeps_the_old_file(self):
        (self.d / "audio" / "01.ec3").write_bytes(b"old")
        self.save(track(0))
        self.rc = 1
        self.assertEqual(self.run_audio(), 1)
        self.assertEqual((self.d / "audio" / "01.ec3").read_bytes(), b"old")
        self.assertFalse(self.tracks()[0].get("done"))
        self.assertIn("[1]", self.out.splitlines()[-1])

    def test_no_output_or_several_outputs_are_failures(self):
        for files in ([], [("%s.ec3", b"a"), ("%s.eb3", b"b")]):
            with self.subTest(files=len(files)):
                self.outputs["deew"] = files
                self.save(track(0))
                self.assertEqual(self.run_audio(), 1)
                self.assertFalse(self.tracks()[0].get("done"))

    def test_the_result_is_probed(self):
        for label, probed, duration in (("codec", {"codec_name": "ac3", "channels": 6}, 3600.0),
                                        ("channels", {"codec_name": "eac3", "channels": 2}, 3600.0),
                                        ("duration", {"codec_name": "eac3", "channels": 6}, 1800.0),
                                        ("unreadable", {}, 0.0)):
            with self.subTest(label):
                self.probed, self.duration = probed, duration
                self.save(track(0))
                self.assertEqual(self.run_audio(), 1)
                self.assertFalse((self.d / "audio" / "01.ec3").exists())

    def test_downmix_and_atmos_expectations(self):
        for e, channels in ((track(0, channels=8, downmix="6"), 6), (track(0, channels=8, fmt="ddp-atmos"), 8),
                            (track(0, channels=1, fmt="ddp"), 1)):
            with self.subTest(e=e["fmt"], channels=channels):
                self.probed = {"codec_name": "eac3", "channels": channels, "profile": "Dolby Digital Plus + Dolby Atmos"}
                self.save(e)
                self.assertEqual(self.run_audio(), 0, self.out)

    def command(self, **kw):
        """The deew command of a track; what ran before it is in self.commands."""
        self.commands.clear()
        self.save(track(0, **kw))
        self.run_audio()
        return self.commands[-1]

    def test_the_mode_of_deew_follows_the_track_not_the_first_plan(self):
        # changed by hand from DD+ to DD+ Atmos: without the mode deew makes 5.1 of 7.1
        for kw, want in ((dict(channels=8, fmt="ddp-atmos"), ["--ddp-atmos-mode", "bluray"]), (dict(channels=8), ["--ddp-mode", "bluray"]),
                         (dict(channels=8, fmt="ddp-atmos", extra=["--ddp-mode", "bluray"]), ["--ddp-atmos-mode", "bluray"]),
                         (dict(channels=6, fmt="ddp-atmos"), ["--ddp-atmos-mode", "streaming"]),
                         (dict(channels=6, extra=["--ddp-mode", "bluray"]), []), (dict(channels=8, downmix="6"), [])):
            with self.subTest(kw):
                cmd = self.command(**kw)
                at = cmd.index("-b") + 2
                self.assertEqual([x for x in cmd[at:at + 2] if x.startswith("--") or x in ("bluray", "streaming")], want)
                self.assertEqual(sum(x.startswith("--ddp") for x in cmd), len(want) // 2)

    def test_6_1_is_folded_before_deew_and_a_hole_is_filled(self):
        with mock.patch.object(audio, "_surround_ex", return_value=",pan=X"):
            cmd = self.command(channels=7, downmix="6")
        self.assertIn(audio.KEEP_TIME + ",pan=X", self.commands[0])
        self.assertTrue(cmd[cmd.index("-i") + 1].endswith(".rf64.wav"))
        self.assertNotIn("-dm", cmd)
        with mock.patch.object(audio, "holes", return_value=0.4):
            cmd = self.command()
        self.assertEqual((len(self.commands), cmd[cmd.index("-ti") + 1]), (2, "0"))
        self.assertEqual(len([self.command(), *self.commands]), 2)         # nothing before deew otherwise

    def test_one_bad_track_does_not_lose_the_good_ones(self):
        self.save(track(0), track(1), track(2))

        def fail_second(cmd):
            self.rc = 1 if cmd[cmd.index("-on") + 1] == "02" else 0
        self.on_run = fail_second
        self.assertEqual(self.run_audio(), 1)
        self.assertEqual([bool(e.get("done")) for e in self.tracks()], [True, False, True])
        self.assertIn("[2]", self.out.splitlines()[-1])
        self.assertNotIn("[1]", self.out.splitlines()[-1])

    def test_each_track_is_saved_as_soon_as_it_is_done(self):
        self.save(track(0), track(1))
        seen = []
        self.on_run = lambda cmd: seen.append([bool(e.get("done")) for e in self.tracks()])
        self.run_audio()
        self.assertEqual(seen, [[False, False], [True, False]])

    def test_edits_made_during_the_conversion_survive(self):
        self.save(track(0))
        self.on_run = lambda cmd: config.update_film(self.d, lambda c: (
            c.update(title="New title"), c["audio"][0].update(mkv_name="Renamed")))
        self.assertEqual(self.run_audio(), 0)
        cfg = config.read_film(self.d)
        self.assertEqual((cfg["title"], cfg["audio"][0]["mkv_name"], cfg["audio"][0]["done"]), ("New title", "Renamed", True))

    def test_a_setting_changed_during_the_conversion_is_not_marked_done(self):
        self.save(track(0))
        self.on_run = lambda cmd: config.update_film(self.d, lambda c: c["audio"][0].update(bitrate=640))
        self.run_audio()
        self.assertFalse(self.tracks()[0].get("done"))

    def test_another_track_in_the_same_slot_is_not_marked_done(self):
        # Removed and added again during the conversion: the slot number is the same, the track is not.
        old, new = self.d / "old.mkv", self.d / "new.mkv"
        old.write_bytes(b"x")
        new.write_bytes(b"x")

        def origin(path, index):
            return {"file": str(path), "track": index, "name": path.stem, "delay_ms": 0}
        for label, other in (("file", origin(new, 0)), ("stream", origin(old, 1))):
            with self.subTest(label):
                self.save(track(3, added_from=origin(old, 0)))
                self.on_run = lambda cmd: config.update_film(self.d, lambda c: c["audio"][0].update(added_from=other))
                self.assertEqual(self.run_audio(), 1)
                self.assertFalse(self.tracks()[0].get("done"))
                self.assertFalse(self.tracks()[0].get("file"))

    def test_another_source_of_the_film_is_not_marked_done(self):
        self.save(track(0))
        self.on_run = lambda cmd: config.update_film(self.d, lambda c: c.update(source=str(self.d / "other.mkv")))
        self.assertEqual(self.run_audio(), 1)
        self.assertFalse(self.tracks()[0].get("done"))

    def test_done_skip_and_manual_tracks_run_nothing(self):
        (self.d / "audio" / "01.ec3").write_bytes(b"done")
        self.save(track(0, file="audio/01.ec3", done=True), track(1, "skip"), track(2, "manual"))
        self.assertEqual(self.run_audio(), 0)
        self.assertEqual(self.commands, [])

    def test_flac_and_copy(self):
        self.probed = {"codec_name": "flac", "channels": 6}
        self.save(track(0, "flac", fmt="flac", bitrate=0))
        self.assertEqual(self.run_audio(), 0, self.out)
        self.assertEqual([p.name for p in (self.d / "audio").iterdir()], ["01.flac"])
        filters = self.commands[0][self.commands[0].index("-af") + 1]
        self.assertEqual(filters, audio.KEEP_TIME + ":osf=s16:dither_method=triangular")
        self.save(track(0, "flac", fmt="flac", bitrate=0, bits=16))
        self.run_audio()
        self.assertNotIn("dither", " ".join(self.commands[-2]))
        self.probed = {"codec_name": "dts", "channels": 6}
        self.save(track(0, "copy", fmt="", bitrate=0))
        self.assertEqual(self.run_audio(), 0, self.out)
        self.assertEqual(self.tracks()[0]["file"], "audio/01.mka")

    def test_a_wav_over_4_gib_gets_a_64_bit_header(self):
        self.probed = {"codec_name": "flac", "channels": 6}
        self.save(track(0, "flac", fmt="flac", bitrate=0))
        self.assertEqual(self.run_audio(), 0, self.out)
        wav = self.commands[0]
        self.assertEqual(wav[wav.index("-rf64") + 1], "auto")

    def test_an_added_track_reads_its_own_file_and_stream_but_keeps_its_slot(self):
        other = self.d / "Shanghai.Blues.CHN.mkv"
        other.write_bytes(b"not really a video")
        self.save(track(3, added_from={"file": str(other), "track": 1, "name": "Shanghai.Blues.CHN"}))
        seen = []

        def source(src, index):
            seen.append((str(src), index))
            return {"codec_name": "dts", "channels": 6}, 3600.0

        with mock.patch.object(audio, "_source_track", side_effect=source):
            self.assertEqual(self.run_audio(), 0, self.out)
        cmd = self.commands[0]
        self.assertEqual(Path(cmd[cmd.index("-i") + 1]), other.resolve())
        self.assertEqual(cmd[cmd.index("-ti") + 1], "1")
        self.assertEqual(cmd[cmd.index("-on") + 1], "04")
        self.assertEqual(seen, [(str(other.resolve()), 1)])
        saved = self.tracks()[0]
        self.assertEqual((saved["file"], saved["done"]), ("audio/04.ec3", True))
        self.assertEqual(saved["added_from"]["name"], "Shanghai.Blues.CHN")

    def test_an_added_track_whose_file_is_gone_fails_without_converting(self):
        missing = self.d / "moved-away" / "Other.Version.mkv"
        self.save(track(2, added_from={"file": str(missing), "track": 0, "name": "Other.Version"}))
        self.assertEqual(self.run_audio(), 1)
        self.assertEqual(self.commands, [])
        self.assertFalse(self.tracks()[0].get("done"))
        self.assertIn("the file it was added from is missing", self.out)

    def test_a_dry_run_changes_nothing(self):
        self.save(track(0), track(1, "flac", fmt="flac"))
        self.assertEqual(self.run_audio(dry=True), 0)
        self.assertEqual(self.commands, [])
        self.assertEqual(list((self.d / "audio").iterdir()), [])


class SourceTrack(unittest.TestCase):
    def test_a_late_track_is_measured_from_its_own_start(self):
        payload = {"streams": [{"codec_name": "dts", "channels": 6, "start_time": "12.000000",
                                "tags": {"DURATION": "01:00:12.000000000"}}], "format": {"duration": "3700.0"}}
        with mock.patch.object(audio, "run", return_value=types.SimpleNamespace(stdout=json.dumps(payload))):
            st, seconds = audio._source_track("src.mkv", 1)
        self.assertEqual((st["codec_name"], seconds), ("dts", 3600.0))

    def test_an_m2ts_starting_at_600_s_keeps_its_full_length(self):
        # The stream duration is the length already; the start time is only where the timestamps begin.
        payload = {"streams": [{"codec_name": "dts", "channels": 2, "start_time": "600.000000",
                                "duration": "9437.514667"}], "format": {"duration": "9437.514667"}}
        with mock.patch.object(audio, "run", return_value=types.SimpleNamespace(stdout=json.dumps(payload))):
            st, seconds = audio._source_track("src.m2ts", 1)
        self.assertEqual((st["codec_name"], seconds), ("dts", 9437.514667))


class Holes(unittest.TestCase):
    def missing(self, codec="ac3", frames=1000, seconds=32.0, rate="48000", app="mkvmerge v104.0"):
        tags = {"DURATION-eng": "00:00:%012.9f" % seconds, "NUMBER_OF_FRAMES-eng": str(frames), "_STATISTICS_WRITING_APP-eng": app}
        payload = {"streams": [{"codec_name": codec, "sample_rate": rate, "tags": tags}]}
        with mock.patch.object(audio, "run", return_value=types.SimpleNamespace(stdout=json.dumps(payload))):
            return round(audio.holes("src.mkv", 0), 3)

    def test_length_against_frames(self):
        self.assertEqual(self.missing(), 0)
        self.assertEqual(self.missing(seconds=32.4), 0.4)
        self.assertEqual(self.missing("truehd", 1200 * 10, 10.2), 0.2)
        self.assertEqual(self.missing("dts", 3000, 32.03), 0)        # less than a frame or two is rounding
        for kw in (dict(codec="flac"), dict(rate="44100"), dict(app="Lavf")):
            self.assertEqual(self.missing(seconds=40, **kw), 0)


class ProbeMedia(unittest.TestCase):
    def test_raw_aac_is_measured_by_its_packets(self):
        # ffprobe estimates a raw ADTS duration from the bitrate: 5327.7 s for a file whose packets last 5482.8 s.
        payload = {"streams": [{"codec_name": "aac", "channels": 2}], "format": {"format_name": "aac", "duration": "5327.669015"}}

        def fake(cmd):
            if any("packet=pts_time,duration_time" in str(part) for part in cmd):
                return types.SimpleNamespace(stdout="0.000000,0.021333\n5482.816000,0.021333\n")
            return types.SimpleNamespace(stdout=json.dumps(payload))

        with mock.patch.object(audio, "run", side_effect=fake):
            st, seconds = audio._probe_media("02.aac")
        self.assertEqual(st["codec_name"], "aac")
        self.assertAlmostEqual(seconds, 5482.837333, places=5)

    def test_a_container_duration_is_kept(self):
        payload = {"streams": [{"codec_name": "flac", "channels": 2}], "format": {"format_name": "flac", "duration": "5482.81"}}
        with mock.patch.object(audio, "run", return_value=types.SimpleNamespace(stdout=json.dumps(payload))) as asked:
            st, seconds = audio._probe_media("01.flac")
        self.assertEqual((st["codec_name"], seconds), ("flac", 5482.81))
        self.assertEqual(asked.call_count, 1)


if __name__ == "__main__":
    unittest.main()
