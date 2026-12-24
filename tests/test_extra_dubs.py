"""Dubs beyond the original language, one English dub and commentaries."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine.audio import extra_dubs  # noqa: E402


def track(lang, **kw):
    return dict({"lang": lang, "engine": "flac"}, **kw)


class ExtraDubs(unittest.TestCase):
    def langs(self, *tracks):
        return [e["lang"] for e in extra_dubs(list(tracks))]

    def test_usual_sets_are_quiet(self):
        self.assertEqual(self.langs(), [])
        self.assertEqual(self.langs(track("rus", default=True)), [])
        self.assertEqual(self.langs(track("fre", default=True), track("fre"), track("eng"), track("eng", commentary=True)), [])
        self.assertEqual(self.langs(track("eng", default=True), track("eng"), track("ger", commentary=True)), [])

    def test_other_dubs_are_named(self):
        self.assertEqual(self.langs(track("rus", default=True), track("chi")), ["chi"])
        self.assertEqual(self.langs(track("eng", default=True), track("ger"), track("ita")), ["ger", "ita"])
        self.assertEqual(len(extra_dubs([track("rus", default=True), track("eng"), track("en-US")])), 1)

    def test_left_out_and_unknown_tracks_do_not_count(self):
        self.assertEqual(self.langs(track("rus", default=True), track("chi", engine="skip")), [])
        self.assertEqual(self.langs(track("rus", default=True), track("und"), track("zxx")), [])
        self.assertEqual(self.langs(track("und", default=True), track("ger")), [])

    def test_two_codes_of_one_language_are_the_same(self):
        self.assertEqual(self.langs(track("fre", default=True), track("fr-CA")), [])


if __name__ == "__main__":
    unittest.main()
