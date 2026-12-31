"""Subtitle filename language inference regression tests.

Run with the audio-description matrix:
    python -m unittest discover -s tests -p "test_*.py" -v
"""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import film


class SubtitleLanguageDiscovery(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="enkode-sub-lang-")
        self.folder = Path(self.tmp.name)
        self.subs = self.folder / "subs" / "synced"
        self.subs.mkdir(parents=True)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def put(self, name: str) -> None:
        (self.subs / name).write_text("1\n00:00:00,000 --> 00:00:01,000\nTest\n", encoding="utf-8")

    def discovered(self) -> dict[str, dict]:
        return {Path(row["file"]).name: row for row in film.discover_subs(self.folder)}

    def test_underscore_subfolders_are_backups_and_skipped(self) -> None:
        self.put("Film.2020.eng.srt")
        backup = self.folder / "subs" / "_orig_timing"
        backup.mkdir()
        (backup / "Film.2020.fre.srt").write_text("x", encoding="utf-8")
        self.assertEqual(list(self.discovered()), ["Film.2020.eng.srt"])

    def test_a_word_after_the_language_is_no_part_of_the_code(self) -> None:
        for name in ("Film.fr-acc.srt", "Film.de-forced.srt", "Film.es-419.srt", "Film.zh-hans.srt", "Film.sr-Latn-RS.srt"):
            self.put(name)
        rows = self.discovered()
        self.assertEqual({k: v["lang"] for k, v in rows.items()}, {
            "Film.fr-acc.srt": "fre", "Film.de-forced.srt": "ger", "Film.es-419.srt": "es-419",
            "Film.zh-hans.srt": "zh-Hans", "Film.sr-Latn-RS.srt": "sr-Latn-RS"})
        self.assertTrue(rows["Film.de-forced.srt"]["forced"])
        self.assertEqual(rows["Film.fr-acc.srt"]["name"], "French")

    def test_the_check_refuses_a_code_that_mkvmerge_refuses(self) -> None:
        from engine import langs
        for code in ("eng", "fre", "pt-BR", "es-ES", "fr-FR", "zh-Hant", "und"):
            self.assertTrue(langs.known_language_tag(code), code)
        for code in ("fr-acc", "en-forced", "xx-YY", "French subs"):
            self.assertFalse(langs.known_language_tag(code), code)

    def test_fr_fr_and_other_missing_regional_tags_are_named(self) -> None:
        names = [
            "Film.2020.fr-FR.srt",
            "Film.2020.de-DE.srt",
            "Film.2020.it-IT.srt",
            "Film.2020.nl-NL.srt",
            "Film.2020.ja-JP.srt",
            "Film.2020.ko-KR.srt",
        ]
        for name in names:
            self.put(name)
        rows = self.discovered()
        expected = {
            "fr-FR": "French (France)",
            "de-DE": "German (Germany)",
            "it-IT": "Italian (Italy)",
            "nl-NL": "Dutch (Netherlands)",
            "ja-JP": "Japanese (Japan)",
            "ko-KR": "Korean (South Korea)",
        }
        for code, label in expected.items():
            with self.subTest(code=code):
                row = rows[f"Film.2020.{code}.srt"]
                self.assertEqual(row["lang"], code)
                self.assertEqual(row["name"], label)
                self.assertNotEqual(row["name"], "UND")

    def test_existing_variants_still_resolve(self) -> None:
        names = [
            "Film.2020.en-GB.srt",
            "Film.2020.en-US.srt",
            "Film.2020.pt-BR.srt",
            "Film.2020.pt-PT.srt",
            "Film.2020.zh-Hant.srt",
            "Film.2020.zh-Hans.srt",
            "Film.2020.es-419.srt",
            "Film.2020.fr-CA.srt",
        ]
        for name in names:
            self.put(name)
        rows = self.discovered()
        self.assertEqual(rows["Film.2020.en-GB.srt"]["lang"], "en-GB")
        self.assertEqual(rows["Film.2020.en-GB.srt"]["name"], "English (GB)")
        self.assertEqual(rows["Film.2020.pt-BR.srt"]["name"], "Portuguese (Brazil)")
        self.assertEqual(rows["Film.2020.zh-Hant.srt"]["name"], "Chinese (Traditional)")
        self.assertEqual(rows["Film.2020.es-419.srt"]["name"], "Spanish (Latin America)")
        self.assertEqual(rows["Film.2020.fr-CA.srt"]["name"], "French (Canada)")
        self.assertFalse(any(row["name"] == "UND" for row in rows.values()))

    def test_markers_can_follow_or_precede_a_region_and_ocr_keeps_base_language(self) -> None:
        for name in [
            "Film.2020.fr-FR.SDH.srt",
            "Film.2020.de-DE.forced.srt",
            "Film.2020.en.ocr.srt",
            "Film.2020.fr-FR.sdh.forced.srt",
        ]:
            self.put(name)
        rows = self.discovered()
        self.assertEqual(rows["Film.2020.fr-FR.SDH.srt"]["name"], "French (France) SDH")
        self.assertEqual(rows["Film.2020.de-DE.forced.srt"]["name"], "German (Germany) (Forced)")
        self.assertTrue(rows["Film.2020.de-DE.forced.srt"]["forced"])
        self.assertEqual(rows["Film.2020.en.ocr.srt"]["lang"], "eng")
        self.assertEqual(rows["Film.2020.en.ocr.srt"]["name"], "English")
        self.assertEqual(rows["Film.2020.fr-FR.sdh.forced.srt"]["name"], "French (France) SDH (Forced)")

    def test_hi_after_a_language_means_hearing_impaired(self) -> None:
        want = {
            "Film.2020.en.hi.srt": ("eng", "English SDH"),
            "Film.2020.eng.HI.srt": ("eng", "English SDH"),
            "Other.2020.EN.HI.srt": ("eng", "English SDH"),
            "Film.2020.en-US.hi.srt": ("en-US", "English (US) SDH"),
            "Film.2020.en_hi.srt": ("eng", "English SDH"),
            "Film.2020.fr.hi.forced.srt": ("fre", "French SDH (Forced)"),
            "Film.2020.hi.srt": ("hin", "Hindi"),
            "Film.2020.hin.srt": ("hin", "Hindi"),
            "La.Hi.srt": ("hin", "Hindi"),
            "Ve.hi.srt": ("hin", "Hindi"),              # a title, not a language
            "Film.2020.hi.sdh.srt": ("hin", "Hindi SDH"),
            "Film.2020.hi.en.srt": ("eng", "English"),
        }
        for name in want:
            self.put(name)
        rows = self.discovered()
        self.assertEqual({k: (v["lang"], v["name"]) for k, v in rows.items()}, want)

    def test_unknown_tags_and_title_words_are_not_guessed_as_languages(self) -> None:
        for name in [
            "La.Voisine.1967.Remux.FLAC1.0-WELP.srt",
            "Film.2020.zz-ZZ.srt",
            "Film.2020.ocr.srt",
            "Film.2020.en.nonsense.srt",
        ]:
            self.put(name)
        rows = self.discovered()
        for name in rows:
            with self.subTest(name=name):
                self.assertEqual(rows[name]["lang"], "und")
                self.assertEqual(rows[name]["name"], "UND")

    def test_english_remains_default_ahead_of_other_languages(self) -> None:
        for name in ["Film.2020.fr-FR.srt", "Film.2020.en.ocr.srt", "Film.2020.de-DE.srt"]:
            self.put(name)
        rows = film.discover_subs(self.folder)
        self.assertEqual(Path(rows[0]["file"]).name, "Film.2020.en.ocr.srt")

    def default(self, spoken, *subs, **kw):
        audio = [{"lang": x, "engine": "copy"} for x in spoken] + [{"lang": "eng", "engine": "copy", "commentary": True}]
        rows = film.choose_default_sub({"audio": audio}, [dict({"lang": x, "name": x}, **kw) for x in subs])
        return [row["default"] for row in rows]

    def test_english_is_default_only_without_english_sound(self) -> None:
        self.assertEqual(self.default(["fre"], "dan", "en-GB", "eng"), [False, True, False])
        for spoken in (["eng"], ["fre", "eng"], ["mul"], ["und"]):
            self.assertEqual(self.default(spoken, "eng", "fre"), [False, False])
        self.assertEqual(self.default(["fre"], "dan", "ger"), [False, False])       # no track gets the flag for being first
        self.assertEqual(self.default(["fre"], "eng", forced=True), [False])

    def test_two_defaults_become_one_and_a_choice_stays(self) -> None:
        self.assertEqual(self.default(["fre"], "dan", "eng", default=True), [False, True])
        rows = [{"lang": "rum", "name": "Romanian", "default": True}, {"lang": "eng", "name": "English"}]
        self.assertEqual([r["default"] for r in film.choose_default_sub({"audio": [{"lang": "fre"}]}, rows)], [True, False])
        rows = [{"lang": "eng", "name": "English SDH"}, {"lang": "eng", "name": "English"}]
        self.assertEqual([r["default"] for r in film.choose_default_sub({"audio": [{"lang": "fre"}]}, rows)], [False, True])


if __name__ == "__main__":
    unittest.main()
