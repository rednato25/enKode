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
        self.assertEqual([plan(7, "6.1")[k] for k in ("engine", "bitrate", "suffix")], ["deew", 1024, "DDP5.1"])
        self.assertEqual(plan(7, "6.1")["downmix"], "6")
        self.assertEqual([plan(c, x)["bitrate"] for c, x in ((3, "3.0"), (4, "4.0"), (6, "5.1(side)"), (8, "7.1"))], [320, 448, 1024, 1536])
        self.assertEqual([plan(7, "7.0")[k] for k in ("engine", "bitrate", "suffix")], ["deew", 1536, "DDP7.0"])


def stream(codec="flac", channels=2, title="", profile="", lang="eng", **disposition):
    return {"codec_name": codec, "channels": channels, "profile": profile, "tags": {"language": lang, "title": title},
            "disposition": disposition}


class Commentary(unittest.TestCase):
    def entries(self, *streams):
        return audio.build_audio_entries(list(streams), "transparent", audio.AUDIO_DEFAULTS_BUILTIN)[0]

    def second(self, *args, **kw):
        e = self.entries(stream("dts", 6, profile="DTS-HD MA", default=1), stream(*args, **kw))[1]
        self.assertTrue(e["commentary"])
        return e["engine"], e["fmt"], e["bitrate"]

    def test_a_lossy_commentary_stays_and_a_lossless_one_becomes_small(self):
        # PTP and BLU; DTS and Opus are nothing a commentary may stay in, but above stereo the rules of main audio count
        title, small = "Commentary by the director / x", {1: ("deew", "ddp", 192), 2: ("deew", "aac", 160)}
        for codec, profile, kept in (("ac3", "", True), ("eac3", "", True), ("aac", "LC", True), ("dts", "DTS", False), ("opus", "", False),
                                     ("flac", "", False), ("dts", "DTS-HD MA", False)):
            for channels in (1, 2):
                with self.subTest(codec=codec, profile=profile, channels=channels):
                    self.assertEqual(self.second(codec, channels, title, profile), ("copy", "", 0) if kept else small[channels])
        self.assertEqual(self.second("ac3", 6, title), ("copy", "", 0))
        self.assertEqual(self.second("flac", 6, title), ("deew", "ddp", 1024))

    def test_an_isolated_score_is_no_aac_and_audio_description_is_left_out(self):
        for title in ("Isolated Score", "Isolated Music & Effects", "Music and Effects", "M&E"):
            self.assertEqual(self.second("flac", 2, title), ("deew", "ddp", 256))
        for kw in (dict(title="English Audio Description"), dict(title="Descriptive Audio"), dict(visual_impaired=1)):
            self.assertEqual(self.second("ac3", 2, **kw)[0], "skip")

    def test_the_flag_of_the_source_marks_a_commentary(self):
        e = self.entries(stream(default=1), stream(title="With John Doe", comment=1))[1]
        self.assertEqual((e["commentary"], e["mkv_name"], e["fmt"]), (True, "With John Doe", "aac"))


class Compatibility(unittest.TestCase):
    """The AC-3 beside a TrueHD is left out; another AC-3 in the same language is not."""

    def engines(self, *streams, **defaults):
        return [e["engine"] for e in audio.build_audio_entries(list(streams), "transparent", dict(audio.AUDIO_DEFAULTS_BUILTIN, **defaults))[0]]

    def test_only_the_core_is_left_out(self):
        truehd = stream("truehd", 8, default=1)
        core, other = stream("ac3", 6), stream("ac3", 2)
        self.assertEqual(self.engines(truehd, core, other), ["deew", "skip", "copy"])
        self.assertEqual(self.engines(truehd, stream("ac3", 6, "Original Theatrical Mix")), ["deew", "copy"])
        self.assertEqual(self.engines(truehd, stream("dts", 6, profile="DTS"), stream("ac3", 6, "Compatibility Track / Dolby Digital")),
                         ["deew", "copy", "skip"])
        self.assertEqual(self.engines(truehd, stream("ac3", 6, lang="fre")), ["deew", "copy"])

    def test_a_truehd_that_stays_keeps_its_core(self):
        self.assertEqual(self.engines(stream("truehd", 8), stream("ac3", 6), main_surround_engine="copy"), ["copy", "copy"])


class Rules(unittest.TestCase):
    def said(self, **kw):
        e = dict({"track": 0, "engine": "copy", "fmt": "", "src": "DD", "channels": 2, "bits": 16, "default": True}, **kw)
        errs, warns = audio.tracker_problems({"audio": [e]})
        return " | ".join(errs), " | ".join(warns)

    def test_a_planned_track_the_trackers_refuse(self):
        self.assertEqual(self.said(), ("", ""))
        self.assertIn("LPCM", self.said(src="LPCM")[0])
        self.assertIn("mono", self.said(engine="deew", fmt="aac", channels=1)[0])
        for kw, word in ((dict(src="TrueHD", channels=8), "lossless with 8"), (dict(engine="flac", src="FLAC", channels=6), "lossless with 6"),
                         (dict(engine="flac", src="FLAC", commentary=True), "secondary"), (dict(src="DTS-HD MA"), "should be FLAC"),
                         (dict(src="FLAC", bits=24), "16-bit"), (dict(src="OPUS"), "BLU"), (dict(src="DTS-HD HR", channels=6), "DTS-HD HR"),
                         (dict(engine="deew", fmt="ddp", src="TrueHD Atmos", channels=8, bitrate=1536), "loses its Atmos"),
                         (dict(engine="deew", fmt="ddp", src="TrueHD", channels=8, bitrate=1664), "PTP")):
            with self.subTest(word):
                self.assertIn(word, self.said(**kw)[1])
        self.assertEqual(self.said(engine="deew", fmt="ddp-atmos", src="DTS:X", channels=8, bitrate=1536), ("", ""))

    def test_dts_hd_hr_never_becomes_flac(self):
        for channels, rate in ((1, 224), (2, 256), (6, 1024)):
            e = audio.build_audio_entries([stream("dts", channels, profile="DTS-HD HRA")], "transparent", audio.AUDIO_DEFAULTS_BUILTIN)[0][0]
            self.assertEqual((e["fmt"], e["bitrate"]), ("ddp", rate))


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
