"""The audio tag of a release name against the planned track and against the finished file."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import audio  # noqa: E402
from engine.audio import name_audio_problem as problem  # noqa: E402

NAME = "Film.2020.1080p.BluRay.%s.x264-Clear"


def planned(**kw):
    return dict({"track": 0, "src": "DTS-HD MA", "label": "5.1", "channels": 6, "engine": "deew", "fmt": "ddp", "suffix": "DDP5.1"}, **kw)


def probed(codec, channels, layout="", profile=""):
    return {"codec_name": codec, "channels": channels, "channel_layout": layout, "profile": profile}


class AudioNames(unittest.TestCase):
    def test_every_name_the_engine_proposes_is_right(self):
        sources = [("dts", "DTS-HD MA"), ("dts", "DTS:X"), ("dts", "DTS-HD HRA"), ("dts", "DTS"), ("truehd", "Dolby TrueHD + Dolby Atmos"),
                   ("truehd", ""), ("flac", ""), ("pcm_s24le", ""), ("ac3", ""), ("eac3", ""), ("eac3", "Dolby Digital Plus + Dolby Atmos"), ("aac", "LC"), ("opus", ""), ("mp2", "")]
        layouts = {"mono": 1, "stereo": 2, "2.1": 3, "3.0(back)": 3, "3.1": 4, "quad": 4, "5.0(side)": 5, "5.1(side)": 6, "6.1": 7, "7.0": 7, "7.1": 8}
        seen = set()
        for engines in (("flac", "dee", "atmos"), ("copy", "copy", "atmos"), ("dee", "flac", "standard")):
            defaults = dict(audio.AUDIO_DEFAULTS_BUILTIN, **dict(zip(("main_stereo_engine", "main_surround_engine", "object_audio"), engines)))
            for codec, profile in sources:
                for layout, channels in layouts.items():
                    s = {"codec_name": codec, "profile": profile, "channels": channels, "channel_layout": layout, "tags": {}}
                    e = audio.build_audio_entries([s], "transparent", defaults)[0][0]
                    with self.subTest(codec=codec, profile=profile, layout=layout, suffix=e["suffix"]):
                        self.assertIsNone(problem(NAME % e["suffix"], e))
                        self.assertIsNotNone(problem(NAME % "XYZ", e))
                    seen.add(e["suffix"])
                    if e["engine"] == "copy":      # the finished file has the format of the source
                        self.assertIsNone(problem(NAME % e["suffix"], s))
        for tag in ("DTSHDMA5.1", "DTSX7.1", "DDP2.1", "DDP3.1", "DDP5.1", "DDP7.0", "DDP7.1.Atmos", "TrueHD7.1.Atmos", "LPCM2.0", "OPUS5.1"):
            self.assertIn(tag, seen)

    def test_the_finished_file_of_each_layout(self):
        # What ffprobe says about real DEE output.
        for tag, channels, layout in (("DDP2.1", 3, "2.1"), ("DDP3.0", 3, "3.0"), ("DDP3.1", 4, "3.1"), ("DDP4.0", 4, "4.0"), ("DDP5.0", 5, "5.0(side)"),
                                      ("DDP5.1", 6, "5.1(side)"), ("DDP6.1", 7, "6.1"), ("DDP7.0", 7, "7.0"), ("DDP7.1", 8, "7.1")):
            with self.subTest(tag):
                self.assertIsNone(problem(NAME % tag, probed("eac3", channels, layout)))
                self.assertIsNotNone(problem(NAME % tag.replace("DDP", "DD"), probed("eac3", channels, layout)))

    def test_the_words_of_the_verifier(self):
        self.assertEqual(problem(NAME % "DD5.1", probed("flac", 2, "stereo")),
                         "name does not state audio (flac from stream); expected something like FLAC2.0")
        self.assertEqual(problem(NAME % "DD5.1", planned()), "name does not state audio (ddp planned); expected something like DDP5.1")
        self.assertEqual(problem(NAME % "DDP5.1.Atmos", probed("eac3", 6, "5.1(side)", "Dolby Digital Plus")),
                         "name says Atmos, E-AC3 profile does not have Atmos")
        self.assertEqual(problem(NAME % "DDP5.1.Atmos", planned()), "name says Atmos, the planned track does not have Atmos")
        self.assertIsNone(problem(NAME % "DDP5.1.Atmos", planned(fmt="ddp-atmos")))
        self.assertIsNone(problem(NAME % "DDP5.1.Atmos", probed("eac3", 6, "5.1(side)", "Dolby Digital Plus + Dolby Atmos")))
        self.assertIsNone(problem("Atmosphere.2020.1080p.BluRay.DDP5.1.x264-Clear", planned()))

    def test_the_plan_as_it_is_now_counts_not_the_suffix_of_the_first_plan(self):
        flac = planned(engine="flac", fmt="flac")                       # the suffix still says DDP5.1
        self.assertIsNone(problem(NAME % "FLAC5.1", flac))
        self.assertIsNotNone(problem(NAME % "DDP5.1", flac))
        self.assertIsNone(problem(NAME % "DDP2.0", planned(downmix="2")))
        self.assertIsNone(problem(NAME % "DDP5.1", planned(label="7.1", channels=8, downmix=6)))
        self.assertIsNone(problem(NAME % "DDP3.1", planned(engine="shim", label="4.0", channels=4, layout="3.1")))
        self.assertIsNone(problem(NAME % "DD5.1", planned(label="7.1", channels=8, fmt="dd")))

    def test_a_dts_core_name_and_the_usual_spelling_are_right_for_dts_hd(self):
        for tag in ("DTS5.1", "DTS-HD.MA.5.1", "DTS-HD.MA5.1"):
            self.assertIsNone(problem(NAME % tag, probed("dts", 6, "5.1(side)", "DTS-HD MA")), tag)

    def test_atmos_that_is_already_dd_plus(self):
        s = probed("eac3", 6, "5.1(side)", "Dolby Digital Plus + Dolby Atmos")
        e = audio.build_audio_entries([s], "transparent", audio.AUDIO_DEFAULTS_BUILTIN)[0][0]
        self.assertEqual((e["engine"], e["src"], e["suffix"]), ("copy", "DD+ Atmos", "DDP5.1.Atmos"))
        self.assertIsNone(problem(NAME % "DDP5.1.Atmos", e))

    def test_nothing_is_said_about_a_track_nobody_knows(self):
        for track in ({}, planned(engine="manual"), planned(engine="skip"), probed("wmav2", 2), None):
            self.assertIsNone(problem(NAME % "DD5.1", track))


if __name__ == "__main__":
    unittest.main()
