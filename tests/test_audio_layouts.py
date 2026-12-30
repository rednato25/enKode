"""Channel layouts of the audio conversion, and the tools Atmos needs."""

from __future__ import annotations

import sys
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import audio  # noqa: E402


def source(layout, channels):
    return mock.patch.object(audio, "run", lambda *a, **k: types.SimpleNamespace(
        stdout='{"streams": [{"channels": %d%s}]}' % (channels, ', "channel_layout": "%s"' % layout if layout else "")))


def shim(raw, channels, **kw):
    e = dict({"track": 0, "engine": "shim", "fmt": "ddp", "bitrate": 1024, "channels": channels}, **kw)
    with source(raw, channels):
        _what, commands, _out = audio._track_commands(e, "in.mkv", Path("tmp"))
    return [str(x) for x in commands[1][1]]


class Layouts(unittest.TestCase):
    def test_known_layouts(self):
        for layout, channels, want in (("3.0", 3, "3.0"), ("3.0(back)", 3, "3.0-back"), ("4.0", 4, "4.0"), ("quad(side)", 4, "4.0-quad")):
            cmd = shim(layout, channels)
            self.assertEqual(cmd[cmd.index("--layout") + 1], want)
            self.assertIn("--unpadded", cmd)
            self.assertIn("ddp:drc_profile=none", cmd)

    def test_6_1_keeps_its_channels_in_both_orders(self):
        cmd = shim("6.1", 7, bitrate=1536)
        self.assertIn("--microsoft-order", cmd)
        self.assertIn("bluray:drc_profile=none", cmd)
        self.assertIn("--unpadded", shim("6.1(back)", 7, bitrate=1536))

    def test_an_unknown_arrangement_stops_until_the_user_chooses(self):
        with self.assertRaisesRegex(audio.TrackError, "4.0-quad"):
            shim("", 4)
        cmd = shim("", 4, layout="4.0-quad")
        self.assertEqual(cmd[cmd.index("--layout") + 1], "4.0-quad")
        with self.assertRaises(audio.TrackError):
            shim("", 3, layout="4.0")

    def test_the_question_comes_before_the_encode(self):
        track = {"track": 1, "engine": "shim", "fmt": "ddp", "channels": 4}
        with source("", 4):
            self.assertIn("audio track 2", audio.layout_problems({"source": __file__, "audio": [track]})[0])
            self.assertEqual(audio.layout_problems({"source": __file__, "audio": [dict(track, layout="4.0")]}), [])
            self.assertEqual(audio.layout_problems({"source": __file__, "audio": [dict(track, done=True)]}), [])
            self.assertEqual(audio.layout_problems({"source": "gone.mkv", "audio": [track]}), [])

    def test_plans(self):
        def plan(channels, layout):
            a = {"codec_name": "dts", "profile": "DTS-HD MA", "channels": channels, "channel_layout": layout, "tags": {}}
            return audio.audio_plan(a, [a], "transparent", audio.AUDIO_DEFAULTS_BUILTIN)
        self.assertEqual([plan(7, "6.1")[k] for k in ("engine", "bitrate", "suffix")], ["shim", 1536, "DDP6.1"])
        self.assertEqual([plan(7, "7.0")[k] for k in ("engine", "bitrate", "suffix")], ["deew", 1536, "DDP7.0"])


def stream(codec="flac", channels=2, title="", profile="", lang="eng", **disposition):
    return {"codec_name": codec, "channels": channels, "profile": profile, "tags": {"language": lang, "title": title},
            "disposition": disposition}


class Commentary(unittest.TestCase):
    def entries(self, *streams):
        return audio.build_audio_entries(list(streams), "transparent", audio.AUDIO_DEFAULTS_BUILTIN)[0]

    def test_a_lossy_commentary_is_copied_and_a_lossless_one_converted(self):
        main = stream("dts", 6, profile="DTS-HD MA", default=1)
        for codec, profile, want in (("ac3", "", "copy"), ("eac3", "", "copy"), ("aac", "LC", "copy"), ("opus", "", "copy"),
                                     ("dts", "DTS", "copy"), ("flac", "", "deew"), ("dts", "DTS-HD MA", "deew"), ("pcm_s24le", "", "deew")):
            for channels in (1, 2, 6):
                with self.subTest(codec=codec, profile=profile, channels=channels):
                    e = self.entries(main, stream(codec, channels, "Commentary by the director / x", profile))[1]
                    self.assertEqual((e["engine"], e["commentary"], e["mkv_name"]), (want, True, "Commentary by the director"))

    def test_the_flag_of_the_source_marks_a_commentary(self):
        e = self.entries(stream(default=1), stream(title="With John Doe", comment=1))[1]
        self.assertEqual((e["commentary"], e["mkv_name"], e["fmt"]), (True, "With John Doe", "aac"))

    def test_an_isolated_score_is_no_commentary(self):
        for title in ("Isolated Score", "Isolated Music & Effects / FLAC Audio"):
            with self.subTest(title):
                e = self.entries(stream(default=1), stream(title=title))[1]
                self.assertEqual((e["commentary"], e["engine"], e["mkv_name"]), (False, "flac", title.split(" / ")[0]))
        self.assertTrue(self.entries(stream(default=1), stream(title="Isolated Score with commentary by the composer"))[1]["commentary"])
        self.assertTrue(self.entries(stream(default=1), stream(title="Isolated Score", comment=1))[1]["commentary"])

    def test_an_isolated_score_is_never_the_main_track_or_a_dub_or_a_compatibility_track(self):
        rows = self.entries(stream("ac3", 2, "Isolated Score"), stream("truehd", 6, lang="eng"), stream("ac3", 6, lang="eng"))
        self.assertEqual([(e["engine"], e["default"]) for e in rows], [("copy", False), ("deew", True), ("skip", False)])
        rows = self.entries(stream(lang="jpn", default=1), stream(lang="eng"), stream(title="Isolated Score", lang="eng"))
        self.assertEqual(audio.extra_dubs(rows), [])


class Atmos(unittest.TestCase):
    CFG = {"audio": [{"engine": "deew", "fmt": "ddp-atmos", "src": "TrueHD Atmos"}]}

    def problems(self, said, cfg=None):
        with mock.patch.object(audio, "run", lambda *a, **k: types.SimpleNamespace(stdout=said)):
            return audio.tool_problems(cfg or self.CFG)

    def test_an_old_truehdd_is_named_before_the_encode(self):
        self.assertIn("0.6.3", self.problems("truehdd 0.6.3 (truehd library 0.7.3)")[0])
        self.assertEqual(self.problems("truehdd 0.8.0 (truehd library 0.9.0)"), [])
        self.assertEqual(self.problems("truehdd 0.10.1"), [])
        self.assertEqual(len(self.problems("")), 1)
        self.assertEqual(self.problems("", {"audio": [{"engine": "flac", "fmt": "flac"}]}), [])

    def test_a_result_without_atmos_is_refused(self):
        with mock.patch.object(audio, "_probe_media", lambda p: ({"codec_name": "eac3", "channels": 8, "profile": ""}, 10)), \
                mock.patch.object(audio, "_source_track", lambda s, i: ({"channels": 8}, 10)):
            with self.assertRaisesRegex(audio.TrackError, "no Atmos"):
                audio._check_track({"track": 0, "fmt": "ddp-atmos", "engine": "deew"}, "s", "o")


if __name__ == "__main__":
    unittest.main()
