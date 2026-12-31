"""Regression matrix for the auto-generated AUDIO section lines.

Run from the engine checkout:
    python -m unittest discover -s tests -p "test_*.py" -v
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import film


def audio(
    *,
    engine: str = "flac",
    src: str = "FLAC",
    label: str = "2.0",
    bits: int | None = 16,
    action: str = "",
    commentary: bool = False,
    bitrate: int = 0,
    fmt: str | None = None,
    downmix: str = "",
    channels: int = 0,
) -> dict:
    entry = {
        "engine": engine,
        "fmt": fmt if fmt is not None else ("flac" if engine == "flac" else ""),
        "src": src,
        "label": label,
        "bits": bits,
        "action": action,
        "commentary": commentary,
        "bitrate": bitrate,
        "downmix": downmix,
        "channels": channels,
    }
    return entry


def notes(*entries: dict) -> list[str]:
    return film.audio_note_lines({"audio": list(entries)})


class AudioDescriptionRules(unittest.TestCase):
    def test_source_bit_depth_alone_controls_flac16_dither_wording(self):
        """Action text must not be searched for the substring "dither"."""
        actions = [
            "FLAC 16-bit, no dither (source is 16-bit)",
            "FLAC 16 biti, fara dither (sursa e 16 biti)",
            "FLAC 16-bit with dither (source is 24-bit)",
            "FLAC 16 biti cu dither (sursa e 24 biti)",
            "FLAC 16-bit, no dither (source is 24-bit)",  # stale/contradictory plan text
            "",
        ]
        cases = {
            8: "AUDIO 1 was converted to FLAC 2.0 16-bit from 8-bit FLAC 2.0 without dither.",
            16: "AUDIO 1 is unmodified from the Audio source.",
            20: "AUDIO 1 was dithered to 16-bit from 20-bit FLAC 2.0.",
            24: "AUDIO 1 was dithered to 16-bit from 24-bit FLAC 2.0.",
            32: "AUDIO 1 was dithered to 16-bit from 32-bit FLAC 2.0.",
        }
        for bits, expected in cases.items():
            for action in actions:
                with self.subTest(bits=bits, action=action):
                    self.assertEqual(notes(audio(bits=bits, action=action)), [expected])

    def test_unknown_bit_depth_never_claims_dither(self):
        for bits in (None, 0):
            for action in ("", "FLAC 16-bit with dither (source is 24-bit)", "no dither"):
                with self.subTest(bits=bits, action=action):
                    self.assertEqual(
                        notes(audio(bits=bits, action=action)),
                        ["AUDIO 1 was converted to FLAC 2.0 16-bit from FLAC 2.0."],
                    )

    def test_flac_source_examples_from_real_films(self):
        cases = [
            (
                "Ice 16-bit must not be described as dithered",
                audio(
                    label="2.0",
                    bits=16,
                    action="FLAC 16-bit, no dither (source is 16-bit)",
                ),
                "AUDIO 1 is unmodified from the Audio source.",
            ),
            (
                "Kes 24-bit is dithered",
                audio(
                    label="1.0",
                    bits=24,
                    action="FLAC 16-bit with dither (source is 24-bit)",
                ),
                "AUDIO 1 was dithered to 16-bit from 24-bit FLAC 1.0.",
            ),
            (
                "old Romanian 16-bit action must not be described as dithered",
                audio(
                    label="2.0",
                    bits=16,
                    action="FLAC 16 biti, fara dither (sursa e 16 biti)",
                ),
                "AUDIO 1 is unmodified from the Audio source.",
            ),
            (
                "old Romanian 24-bit action is dithered",
                audio(
                    label="1.0",
                    bits=24,
                    action="FLAC 16 biti cu dither (sursa e 24 biti)",
                ),
                "AUDIO 1 was dithered to 16-bit from 24-bit FLAC 1.0.",
            ),
        ]
        for name, entry, expected in cases:
            with self.subTest(name):
                self.assertEqual(notes(entry), [expected])

    def test_non_flac_sources_say_when_conversion_also_dithered(self):
        cases = [
            (
                audio(src="DTS-HD MA", label="1.0", bits=24, action="FLAC 16-bit with dither (source is 24-bit)"),
                "AUDIO 1 was converted and dithered to FLAC 1.0 16-bit from DTS-HD MA 1.0.",
            ),
            (
                audio(src="DTS-HD MA", label="5.1", bits=24, action="FLAC 16-bit with dither (source is 24-bit)"),
                "AUDIO 1 was converted and dithered to FLAC 5.1 16-bit from DTS-HD MA 5.1.",
            ),
            (
                audio(src="TrueHD", label="2.0", bits=24, action="FLAC 16-bit with dither (source is 24-bit)"),
                "AUDIO 1 was converted and dithered to FLAC 2.0 16-bit from TrueHD 2.0.",
            ),
            (
                audio(src="LPCM", label="2.0", bits=16, action="FLAC 16-bit, no dither (source is 16-bit)"),
                "AUDIO 1 was converted to FLAC 2.0 16-bit from LPCM 2.0.",
            ),
            (
                audio(src="DTS-HD HR", label="2.0", bits=16, action="FLAC 16-bit, no dither (source is 16-bit)"),
                "AUDIO 1 was converted to FLAC 2.0 16-bit from DTS-HD HR 2.0.",
            ),
            (
                audio(src="DTS-HD MA", label="1.0", bits=None, action="FLAC 16-bit with dither (source is 24-bit)"),
                "AUDIO 1 was converted to FLAC 1.0 16-bit from DTS-HD MA 1.0.",
            ),
        ]
        for entry, expected in cases:
            with self.subTest(expected):
                self.assertEqual(notes(entry), [expected])

    def test_copy_distinguishes_lossy_source_from_lossless_copy(self):
        cases = [
            (
                audio(
                    engine="copy", src="DD", label="5.1", bits=16,
                    action="Lossy: copy",
                ),
                "AUDIO 1 stayed untouched (lossy source).",
            ),
            (
                audio(
                    engine="copy", src="DD", label="1.0", bits=16,
                    action="Comentariu deja lossy: copy", commentary=True,
                ),
                "AUDIO 1 (COMMENTARY) stayed untouched (lossy source).",
            ),
            (
                audio(engine="copy", src="FLAC", label="2.0", bits=16, action="Main: copy (FLAC)"),
                "AUDIO 1 stayed untouched (16-bit FLAC 2.0).",
            ),
            (
                audio(engine="copy", src="FLAC", label="2.0", bits=24, action="Main: copy (FLAC)"),
                "AUDIO 1 stayed untouched (24-bit FLAC 2.0).",
            ),
            (
                audio(
                    engine="copy", src="DTS-HD MA", label="7.1", bits=24,
                    action="Main: copy (DTS-HD MA)",
                ),
                "AUDIO 1 stayed untouched (24-bit DTS-HD MA 7.1).",
            ),
            (
                audio(engine="copy", src="FLAC", label="2.0", bits=None, action="Main: copy (FLAC)"),
                "AUDIO 1 stayed untouched (FLAC 2.0).",
            ),
        ]
        for entry, expected in cases:
            with self.subTest(expected):
                self.assertEqual(notes(entry), [expected])

    def test_added_tracks_name_the_other_version_and_are_not_grouped(self):
        name = "Shanghai.Blues.1984.2160p.CHN.UHD.Blu-ray-DStudio"
        converted = audio(
            src="DTS-HD MA", label="5.1", bits=24,
            action="FLAC 16-bit with dither (source is 24-bit)",
        )
        converted["added_from"] = {"file": "F:\\other\\CHN.mkv", "track": 0, "name": name}
        copied = audio(engine="copy", src="FLAC", label="2.0", bits=16, action="Main: copy (FLAC)")
        copied["added_from"] = {"file": "F:\\other\\FRA.mkv", "track": 0, "name": "Shanghai.Blues.1984.FRA"}
        manual = audio(engine="manual", src="FLAC", label="2.0", bits=16)
        manual["added_from"] = {"file": "F:\\other\\Manual.mkv", "track": 0, "name": "Manual.Version"}
        self.assertEqual(
            notes(
                audio(engine="skip", src="DD", label="2.0"),
                converted,
                dict(converted),
                copied,
                manual,
            ),
            [
                f"AUDIO 1 was added from another version ({name}) and converted and dithered to FLAC 5.1 16-bit from DTS-HD MA 5.1.",
                f"AUDIO 2 was added from another version ({name}) and converted and dithered to FLAC 5.1 16-bit from DTS-HD MA 5.1.",
                "AUDIO 3 was added from another version (Shanghai.Blues.1984.FRA) and stayed untouched (16-bit FLAC 2.0).",
                "AUDIO 4 was added from another version (Manual.Version).",
            ],
        )

    def test_lossy_conversion_variants(self):
        cases = [
            (
                audio(
                    engine="deew", fmt="ddp", src="DTS-HD MA", label="5.1", bits=16,
                    bitrate=768, action="DD+ 5.1 768",
                ),
                "AUDIO 1 was converted to DD+ 5.1 at 768 kb/s from DTS-HD MA 5.1.",
            ),
            (
                audio(
                    engine="deew", fmt="ddp-atmos", src="TrueHD Atmos", label="7.1", bits=24,
                    bitrate=1536, action="DD+ 7.1 Atmos 1536",
                ),
                "AUDIO 1 was converted to DD+ 7.1 Atmos at 1536 kb/s from TrueHD Atmos 7.1.",
            ),
            (
                audio(
                    engine="deew", fmt="ddp", src="DTS-HD MA", label="7.1", bits=24, channels=8,
                    bitrate=1024, action="DD+ 7.1 Atmos 1536", downmix="6",
                ),
                "AUDIO 1 was downmixed and converted to DD+ 5.1 at 1024 kb/s from DTS-HD MA 7.1.",
            ),
            (
                audio(
                    engine="deew", fmt="aac", src="FLAC", label="2.0", bits=16,
                    bitrate=128, action="Commentary stereo: AAC 2.0 128", commentary=True,
                ),
                "AUDIO 1 (COMMENTARY) was converted to AAC 2.0 at 128 kb/s from FLAC 2.0.",
            ),
            (
                audio(
                    engine="shim", fmt="dd", src="FLAC", label="3.0", bits=24,
                    bitrate=768, action="Commentary 3/4 channels: DD 224",
                    commentary=True,
                ),
                "AUDIO 1 (COMMENTARY) was converted to DD 3.0 at 768 kb/s from FLAC 3.0.",
            ),
        ]
        for entry, expected in cases:
            with self.subTest(expected):
                self.assertEqual(notes(entry), [expected])

    def test_grouping_numbers_only_muxed_tracks_and_separates_commentary(self):
        result = notes(
            audio(engine="skip", src="AC3", label="2.0"),
            audio(engine="manual", src="Opus", label="2.0"),
            audio(
                engine="flac", src="FLAC", label="1.0", bits=16,
                action="FLAC 16-bit, no dither (source is 16-bit)",
            ),
            audio(
                engine="flac", src="FLAC", label="1.0", bits=16,
                action="FLAC 16 biti, fara dither (sursa e 16 biti)",
            ),
            audio(
                engine="flac", src="FLAC", label="1.0", bits=16,
                action="FLAC 16-bit, no dither (source is 16-bit)", commentary=True,
            ),
            audio(engine="copy", src="DD", label="2.0", bits=16, action="Lossy: copy"),
        )
        self.assertEqual(
            result,
            [
                "AUDIO 2,3 are unmodified from the Audio source.",
                "AUDIO 4 (COMMENTARY) is unmodified from the Audio source.",
                "AUDIO 5 stayed untouched (lossy source).",
            ],
        )

    def test_skipped_manual_and_empty_engines_do_not_get_wrong_notes(self):
        self.assertEqual(
            notes(
                audio(engine="skip"),
                audio(engine="manual", src="DTS", action="Unknown codec, check manually"),
                audio(engine="", fmt="", action="legacy"),
            ),
            [],
        )
        self.assertEqual(
            notes(
                audio(engine="skip", src="DD", label="2.0"),
                audio(engine="flac", bits=16, action="FLAC 16-bit, no dither (source is 16-bit)"),
            ),
            ["AUDIO 1 is unmodified from the Audio source."],
        )

    def test_every_real_film_with_flac_notes_has_consistent_bit_depth_wording(self):
        """Guard the exact combination that produced the Ice/Norma/La Voisine errors."""
        cases = [
            (16, "FLAC 16-bit, no dither (source is 16-bit)", "is unmodified from the Audio source."),
            (16, "FLAC 16 biti, fara dither (sursa e 16 biti)", "is unmodified from the Audio source."),
            (24, "FLAC 16-bit with dither (source is 24-bit)", "was dithered to 16-bit from 24-bit FLAC 2.0."),
            (24, "FLAC 16 biti cu dither (sursa e 24 biti)", "was dithered to 16-bit from 24-bit FLAC 2.0."),
        ]
        for bits, action, clause in cases:
            with self.subTest(action):
                line = notes(audio(bits=bits, action=action))[0]
                self.assertEqual(line, f"AUDIO 1 {clause}")
                self.assertEqual("dithered" in line, bits > 16)


if __name__ == "__main__":
    unittest.main()
