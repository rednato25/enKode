"""Persist and recover the Final compare source list.

Regression for extras supplied by the app via `film compare --no-ask --update`:
the generated compare.vpy kept them, but film.json did not, and reopening Final
showed an empty editor.
"""

from __future__ import annotations

import copy
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import film
from engine import compare


class ComparePersistence(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="enkode-compare-")
        self.d = Path(self.tmp.name)
        self.name = "Test.Film.1990.1080p.BluRay.REMUX-GRPA"
        self.source = self.d / "source.mkv"
        self.source.write_bytes(b"source")
        (self.d / ("Test.Film.1990.1080p.BluRay.x264-Clear.mkv")).write_bytes(b"final")
        self.cfg = {
            "name": "Test.Film.1990.1080p.BluRay.x264-Clear",
            "source": str(self.source),
            "info": {},
            "video": {"crop": [0, 0, 0, 0]},
        }

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def args(self, extras: list[str]) -> SimpleNamespace:
        return SimpleNamespace(
            dir=str(self.d),
            extra=extras,
            baked=False,
            update=True,
            names=None,
            crop=None,
            no_tonemap=False,
            no_labels=False,
            no_ask=True,
        )

    def run_compare(self, cfg: dict, extras: list[str]) -> tuple[list[dict], list[list[str]]]:
        saved: list[dict] = []
        commands: list[list[str]] = []

        def fake_save(current: dict, _d: Path) -> None:
            saved.append(copy.deepcopy(current))

        def fake_run(command: list[str], capture: bool = False, check: bool = False) -> None:
            commands.append(command)

        with (
            mock.patch.object(compare, "load_film", return_value=(cfg, self.d)),
            mock.patch.object(compare, "save_film", side_effect=fake_save),
            mock.patch.object(compare, "run", side_effect=fake_run),
        ):
            film.cmd_compare(self.args(extras))
        return saved, commands

    def test_explicit_app_extras_are_saved_even_for_update_only(self) -> None:
        extra_path = self.d / "Alternative.mkv"
        extra_path.write_bytes(b"alt")
        saved, commands = self.run_compare(
            copy.deepcopy(self.cfg),
            [f"{extra_path}|Alt group|-8"],
        )
        self.assertEqual(len(saved), 1, "explicit app extras were not persisted")
        self.assertEqual(
            saved[0]["compare"],
            {
                "baked": False,
                "extra": [f"{extra_path.resolve()}|Alt group|-8"],
                "labels": True,
            },
        )
        self.assertIn(f"{extra_path.resolve()}|Alt group|-8", commands[0])

    def test_the_tool_gets_the_source_the_encode_and_the_crop(self) -> None:
        cfg = copy.deepcopy(self.cfg)
        cfg["video"]["crop"] = [240, 238, 4, 6]     # left, right, top, bottom
        _saved, (command,) = self.run_compare(cfg, [])
        self.assertEqual(Path(command[1]).name, "compare_tool.py")
        final = self.d / (self.cfg["name"] + ".mkv")
        inputs = [command[at + 1] for at, word in enumerate(command) if word == "--input"]
        self.assertEqual(inputs, [f"{self.source}|Source", f"{final}|Clear"])
        self.assertEqual(command[command.index("--crop") + 1], "4,6,240,238")
        self.assertEqual(command[command.index("--out-dir") + 1], str(self.d))
        self.assertTrue({"--crop-first", "--no-open"} <= set(command))

    def test_a_number_as_a_name_stays_a_name(self) -> None:
        names = [item["label"] for item in compare.compare_items({"extra": [
            r"F:\a.mkv|1080", r"F:\a.mkv|1080|+0", r"F:\a.mkv|Film|24", r"F:\Film.2020-GRP.mkv|+24"]})]
        self.assertEqual(names, ["1080", "1080", "Film", "GRP"])
        script = "\n".join([r'c0 = core.ffms2.Source(r"F:\Alt.mkv", threads=4)',
                            '_out(clips[0], 0, "1080" + _sfx[0])'])
        (self.d / "compare.vpy").write_text(script, encoding="utf-8")
        self.assertEqual(film.compare_config_from_vpy(self.cfg, self.d)["extra"], [r"F:\Alt.mkv|1080|+0"])

    def test_an_explicit_empty_list_clears_the_saved_extras(self) -> None:
        cfg = copy.deepcopy(self.cfg)
        cfg["compare"] = {"baked": False, "extra": ["old|Old|+3"], "labels": True}
        saved, _commands = self.run_compare(cfg, [])
        self.assertEqual(len(saved), 1, "clearing extras in the app was not persisted")
        self.assertEqual(saved[-1]["compare"]["extra"], [])
        self.assertFalse(saved[-1]["compare"]["baked"])

    def test_legacy_compare_vpy_recovers_labels_offsets_and_order(self) -> None:
        jus = r"F:\Downloads\The.Glass.Harbour.Girl.1992.WEB-DL.mkv"
        enc = r"F:\Downloads\The.Glass.Harbour.Girl.1990.BluRay-GRPA.mkv"
        lk = r"F:\Downloads\火柴厂女工\The.Glass.Harbour.Girl.LK@GRPB.mkv"
        final = self.d / (self.cfg["name"] + ".mkv")
        script = "\n".join(
            [
                f'c0 = core.ffms2.Source(r"{self.source}", threads=4, cachefile=r"{self.source}.ffindex")',
                f'c1 = core.ffms2.Source(r"{final}", threads=4, cachefile=r"{final}.ffindex")',
                f'c2 = core.ffms2.Source(r"{jus}", threads=4, cachefile=r"{jus}.ffindex")',
                f'c3 = core.ffms2.Source(r"{enc}", threads=4, cachefile=r"{enc}.ffindex")',
                "c3 = core.std.BlankClip(c3, length=8) + c3",
                f'c4 = core.bs.VideoSource(r"{lk}")',
                'clips[0] = _label(clips[0], r"Source" + _sfx[0], _h)',
                'clips[1] = _label(clips[1], r"Clear" + _sfx[1], _h)',
                'clips[2] = _label(clips[2], r"jus (WEB-DL) |" + _sfx[2], _h)',
                'clips[3] = _label(clips[3], r"GRPA" + _sfx[3], _h)',
                'clips[4] = _label(clips[4], r"LK@GRPB" + _sfx[4], _h)',
            ]
        )
        (self.d / "compare.vpy").write_text(script, encoding="utf-8")
        recovered = film.compare_config_from_vpy(self.cfg, self.d)
        self.assertEqual(
            recovered,
            {
                "baked": False,
                "extra": [
                    jus + "|jus (WEB-DL) |",
                    enc + "|GRPA|-8",
                    lk + "|LK@GRPB",
                ],
                "labels": True,
            },
        )

    def test_legacy_recovery_ignores_baked_base_and_output_uses_names_without_labels(self) -> None:
        extra = r"F:\Downloads\Alt.mkv"
        final = self.d / "Test.Film.1990.1080p.BluRay.x264-Clear.mkv"
        bake = self.d / "bake.vpy"
        script = "\n".join(
            [
                f'c0 = core.ffms2.Source(r"{self.source}", threads=4)',
                "import runpy as _rp",
                f'_g1 = _rp.run_path(r"{bake}")',
                'c1 = _g1["c"] if "c" in _g1 else vs.get_output(0)',
                f'c2 = core.ffms2.Source(r"{final}", threads=4)',
                f'c3 = core.ffms2.Source(r"{extra}", threads=4)',
                "c3 = c3[13:]",
                '_out(clips[2], 2, "Clear" + _sfx[2])',
                '_out(clips[3], 3, "AltGroup" + _sfx[3])',
            ]
        )
        (self.d / "compare.vpy").write_text(script, encoding="utf-8")
        recovered = film.compare_config_from_vpy(self.cfg, self.d)
        self.assertTrue(recovered["baked"])
        self.assertFalse(recovered["labels"])
        self.assertEqual(recovered["extra"], [extra + "|AltGroup|+13"])


if __name__ == "__main__":
    unittest.main()
