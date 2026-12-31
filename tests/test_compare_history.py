"""Keep the per-film history of applied comparisons in film.json."""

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


class CompareHistory(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="enkode-compare-history-")
        self.d = Path(self.tmp.name)
        self.source = self.d / "source.mkv"
        self.source.write_bytes(b"source")
        (self.d / "Film.2020.x264-Clear.mkv").write_bytes(b"final")
        self.alternate = self.d / "Alternate.mkv"
        self.alternate.write_bytes(b"alternate")
        self.second = self.d / "Second.mkv"
        self.second.write_bytes(b"second")
        self.cfg = {
            "name": "Film.2020.x264-Clear",
            "source": str(self.source),
            "info": {},
            "video": {"crop": [0, 0, 0, 0]},
        }

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def args(self, extras: list[str], *, update: bool = False, baked: bool = False) -> SimpleNamespace:
        return SimpleNamespace(
            dir=str(self.d),
            extra=extras,
            baked=baked,
            update=update,
            names=None,
            crop=None,
            no_tonemap=False,
            no_labels=False,
            no_ask=True,
        )

    def run_compare(self, cfg: dict, args: SimpleNamespace) -> list[dict]:
        saved: list[dict] = []

        def fake_save(current: dict, _d: Path) -> None:
            saved.append(copy.deepcopy(current))

        with (
            mock.patch.object(compare, "load_film", return_value=(cfg, self.d)),
            mock.patch.object(compare, "save_film", side_effect=fake_save),
            mock.patch.object(compare, "run", return_value=SimpleNamespace(returncode=0)),
            mock.patch.object(compare, "compare_baked_vpy", return_value=self.d / "bake.vpy"),
        ):
            film.cmd_compare(args)
        return saved

    def test_new_compare_is_remembered_for_this_film_without_touching_compare(self) -> None:
        cfg = copy.deepcopy(self.cfg)
        saved = self.run_compare(cfg, self.args([f"{self.alternate}|AltGroup|+12"]))

        self.assertEqual(
            cfg["compare"],
            {"baked": False, "extra": [f"{self.alternate.resolve()}|AltGroup|+12"], "labels": True},
        )
        history = cfg["compare_history"]
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["extra"], [f"{self.alternate.resolve()}|AltGroup|+12"])
        self.assertFalse(history[0]["baked"])
        self.assertTrue(history[0]["labels"])
        self.assertIsInstance(history[0]["at"], str)
        self.assertTrue(saved[-1]["compare_history"])

    def test_live_updates_add_new_takes_once_and_keep_older_ones(self) -> None:
        cfg = copy.deepcopy(self.cfg)
        self.run_compare(cfg, self.args([f"{self.alternate}|AltGroup|+12"], update=True))
        self.run_compare(cfg, self.args([f"{self.alternate}|AltGroup|+12"], update=True))
        self.assertEqual(len(cfg["compare_history"]), 1)

        self.run_compare(cfg, self.args([f"{self.alternate}|AltGroup|+12", f"{self.second}|Second|-3"], update=True))
        self.run_compare(cfg, self.args([f"{self.second}|Second|-3"], update=True))
        self.assertEqual(
            [entry["extra"] for entry in cfg["compare_history"]],
            [
                [f"{self.second.resolve()}|Second|-3"],
                [f"{self.alternate.resolve()}|AltGroup|+12", f"{self.second.resolve()}|Second|-3"],
                [f"{self.alternate.resolve()}|AltGroup|+12"],
            ],
        )

    def test_trying_frames_out_is_one_entry(self) -> None:
        cfg = copy.deepcopy(self.cfg)
        self.run_compare(cfg, self.args([f"{self.alternate}|AltGroup"]))
        for offset in (-277, 277, 155):
            self.run_compare(cfg, self.args([f"{self.alternate}|AltGroup|{offset:+d}"], update=True))
        self.assertEqual([entry["extra"] for entry in cfg["compare_history"]], [[f"{self.alternate.resolve()}|AltGroup|+155"]])

    def test_plain_compare_keeps_the_history_and_empty_inputs_add_nothing(self) -> None:
        cfg = copy.deepcopy(self.cfg)
        self.run_compare(cfg, self.args([f"{self.alternate}|AltGroup|+12"]))
        before = copy.deepcopy(cfg["compare_history"])
        self.run_compare(cfg, self.args([]))
        self.assertEqual(cfg["compare_history"], before)
        self.assertEqual(cfg["compare"]["extra"], [])

    def test_history_is_bounded_and_drops_malformed_entries(self) -> None:
        entries = [
            {"baked": False, "extra": [f"C:\\x{i}.mkv|X{i}"], "labels": True, "at": f"2026-12-22T12:00:{i:02d}"}
            for i in range(film.COMPARE_HISTORY_LIMIT + 5)
        ]
        entries.insert(0, {"extra": "not-a-list"})
        entries.insert(1, "not-a-dict")
        cleaned = film.compare_history_clean(entries)
        self.assertEqual(len(cleaned), film.COMPARE_HISTORY_LIMIT)
        self.assertEqual(cleaned[0]["extra"], ["C:\\x0.mkv|X0"])
        self.assertEqual(cleaned[-1]["extra"], [f"C:\\x{film.COMPARE_HISTORY_LIMIT - 1}.mkv|X{film.COMPARE_HISTORY_LIMIT - 1}"])
        self.assertEqual(film.compare_history_clean(None), [])
        self.assertEqual(film.compare_history_clean("bad"), [])
        self.assertEqual(film.compare_history_clean([{"extra": []}])[0]["labels"], True)

    def test_baked_only_compare_is_kept_too(self) -> None:
        cfg = copy.deepcopy(self.cfg)
        self.run_compare(cfg, self.args([], baked=True))
        self.assertEqual(len(cfg["compare_history"]), 1)
        self.assertTrue(cfg["compare_history"][0]["baked"])
        self.assertEqual(cfg["compare_history"][0]["extra"], [])

    def test_older_film_without_history_shows_its_saved_compare(self) -> None:
        cfg = copy.deepcopy(self.cfg)
        cfg["compare"] = {
            "baked": False,
            "extra": [f"{self.alternate.resolve()}|AltGroup|+12"],
            "labels": True,
        }
        self.assertEqual(film.compare_history_for_state(cfg, self.d), [cfg["compare"]])
        cfg["compare"] = {"baked": False, "extra": [], "labels": True}
        self.assertEqual(film.compare_history_for_state(cfg, self.d), [])
        self.assertEqual(film.compare_history_for_state(copy.deepcopy(self.cfg), self.d), [])


if __name__ == "__main__":
    unittest.main()
