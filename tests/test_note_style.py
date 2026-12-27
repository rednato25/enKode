"""Automatic note formatting and the writing warnings left for the user."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine.description import format_note, note_style_warnings  # noqa: E402


class FormatNote(unittest.TestCase):
    def test_spacing_capital_and_final_stop(self):
        self.assertEqual(format_note("  english subtitles OCR-ed from Source 1.. "),
                         "English subtitles OCR-ed from Source 1.")
        self.assertEqual(format_note("AUDIO 1 was dithered to 16-bit from 24-bit FLAC 1.0"),
                         "AUDIO 1 was dithered to 16-bit from 24-bit FLAC 1.0.")
        self.assertEqual(format_note("Source 3 - thanks.  all good"), "Source 3 - thanks. All good.")
        self.assertEqual(format_note("See https://example.org/a.html for details"),
                         "See https://example.org/a.html for details.")

    def test_codec_names_numbers_and_existing_punctuation_stay_intact(self):
        text = ("Resized from 3840x2160 to 1920x1080 with Spline36 and error diffusion dither. "
                "AQ mode 5 / strength 0.9, CRF 16.8, x265 10-bit.")
        self.assertEqual(format_note(text), text)
        self.assertEqual(format_note("Text with a proper ellipsis… stays."), "Text with a proper ellipsis… stays.")

    def test_an_ellipsis_is_not_a_double_full_stop(self):
        self.assertEqual(format_note("Thai subtitles from Source 3..."), "Thai subtitles from Source 3...")

    def test_bbcode_tags_are_never_formatted(self):
        self.assertEqual(format_note("[b]audio[/b] from [url=https://example.org/x]source[/url]"),
                         "[b]Audio[/b] from [url=https://example.org/x]source[/url].")

    def test_formatting_is_idempotent(self):
        for text in ("  english subtitles.. ", "Chapters included from source.",
                     "Source 3 - thanks.  all good", "Text (thanks) - all retimed to the encode."):
            with self.subTest(text=text):
                once = format_note(text)
                self.assertEqual(format_note(once), once)

    def test_empty_and_missing_text_stay_empty(self):
        self.assertEqual(format_note(""), "")
        self.assertEqual(format_note("   \t "), "")


class WritingWarnings(unittest.TestCase):
    SOURCES = [{"provides": "Video, audio, subtitles and chapters"}, {"provides": "Subtitles"}]

    def codes(self, text, sources=None):
        return [code for code, _message in note_style_warnings(text, sources or self.SOURCES)]

    def test_a_long_sentence_asks_for_the_missing_full_stop(self):
        sentence = ("Thai subtitles added from Source 3, retimed and added to the encode Chinese Cantonese and "
                    "Chinese Mandarin added from Source 2; all other subtitles are from Source 1.")
        found = dict(note_style_warnings(sentence, self.SOURCES))
        self.assertIn("note_long_sentence", found)
        self.assertIn("28 words", found["note_long_sentence"])
        self.assertEqual(self.codes("Short sentence from Source 2."), [])

    def test_audio_from_a_subtitle_only_source_is_flagged(self):
        found = dict(note_style_warnings(
            "AUDIO 1 was added from Source 2, converted and dithered to FLAC 16-bit.", self.SOURCES))
        self.assertEqual(found.get("note_source_category"), "Source 2 does not list audio (only: Subtitles)")

    def test_a_listed_category_is_not_flagged(self):
        self.assertEqual(self.codes("Thai subtitles from Source 2; other subtitles from Source 1."), [])
        self.assertEqual(self.codes("AUDIO 1 was added from Source 1, converted to FLAC."), [])
        self.assertEqual(self.codes("Chapters included from Source 2."), ["note_source_category"])

    def test_mixed_categories_and_sources_are_not_guessed(self):
        self.assertEqual(self.codes("Subtitles from Source 2 and AUDIO 1 from Source 1."), [])

    def test_a_source_without_a_provides_line_is_not_guessed(self):
        self.assertEqual(self.codes("AUDIO 1 from Source 2.", [{"provides": ""}]), [])


if __name__ == "__main__":
    unittest.main()
