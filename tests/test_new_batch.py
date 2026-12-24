"""Series-aware release naming and multi-source Create film orchestration."""

from __future__ import annotations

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
from engine import create


class SeriesReleaseNames(unittest.TestCase):
    def test_show_year_does_not_drop_the_episode_identity(self) -> None:
        parts = film.release_parts("The.Show.2020.S01E01.1080p.BluRay.x264-Group.mkv")
        self.assertEqual(parts["title"], "The.Show")
        self.assertEqual(parts["year"], "2020")
        self.assertEqual(parts["episode"], "S01E01")
        self.assertEqual(parts["base"], "The.Show.2020.S01E01")

    def test_show_without_year_keeps_episode_and_drops_episode_title(self) -> None:
        parts = film.release_parts("Severance.S02E07.1080p.ATVP.WEB-DL.DDP5.1.H.264-NTb.mkv")
        self.assertEqual(parts["base"], "Severance.S02E07")
        titled = film.release_parts("Show - S01E01 - Episode Title [1080p].mkv")
        self.assertEqual(titled["title"], "Show")
        self.assertEqual(titled["episode"], "S01E01")
        self.assertEqual(titled["base"], "Show.S01E01")

    def test_multi_episode_tag_and_ordinary_movies_still_work(self) -> None:
        self.assertEqual(
            film.release_parts("Show.S01E01-E02.1080p.WEB-DL.mkv")["episode"], "S01E01-E02"
        )
        movie = film.release_parts("A.Movie.2020.1080p.BluRay.x264-Group.mkv")
        self.assertEqual(movie["episode"], "")
        self.assertEqual(movie["base"], "A.Movie.2020")
        self.assertEqual(movie["title"], "A.Movie")
        self.assertEqual(movie["year"], "2020")


class PlanTags(unittest.TestCase):
    def test_plan_rows_can_carry_their_own_ids(self) -> None:
        rows = create._read_plan(
            '[{"src": "a.mkv", "name": "A", "imdb": "tt1", "tmdb": "movie/2", "tvdb": ""}, {"src": "b.mkv", "title": "x"}]'
        )
        self.assertEqual(rows, [("a.mkv", "A", {"imdb": "tt1", "tmdb": "movie/2"}), ("b.mkv", None, {})])

    def test_ids_must_be_text(self) -> None:
        with self.assertRaises(SystemExit):
            create._read_plan('[{"src": "a.mkv", "tmdb": 2}]')

    def test_ids_reach_only_their_own_film(self) -> None:
        with tempfile.TemporaryDirectory(prefix="enkode-plantags-") as tmp:
            seen = []

            def fake_new(ns: SimpleNamespace) -> None:
                seen.append((getattr(ns, "imdb", None), getattr(ns, "tmdb", None), getattr(ns, "tvdb", None)))
                out = Path(tmp) / Path(ns.remux).stem
                out.mkdir()
                (out / "film.json").write_text("{}", encoding="utf-8")
                ns._created_dir = str(out)

            plan = '[{"src": "a.mkv", "imdb": "tt1111111", "tmdb": "tv/2", "tvdb": "3"}, {"src": "b.mkv"}]'
            with mock.patch.object(create, "cmd_new", side_effect=fake_new), mock.patch.object(create, "cmd_subs_source"):
                film.cmd_new_batch(SimpleNamespace(remuxes=None, plan=plan, queue=False, imdb=None, tmdb=None, tvdb=None))
        self.assertEqual(seen, [("tt1111111", "tv/2", "3"), (None, None, None)])


class NewBatchOrchestration(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="enkode-newbatch-")
        self.d = Path(self.tmp.name)
        self.sources = []
        for name in (
            "The.Show.2020.S01E01.1080p.WEB-DL.mkv",
            "The.Show.2020.S01E02.1080p.WEB-DL.mkv",
            "Bad.Source.2020.S01E03.mkv",
        ):
            p = self.d / name
            p.write_bytes(b"not-a-real-video")
            self.sources.append(str(p))

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def args(self, sources: list[str], queue: bool = False) -> SimpleNamespace:
        return SimpleNamespace(remuxes=sources, queue=queue)

    def test_each_success_gets_its_own_folder_and_failures_do_not_stop_the_batch(self) -> None:
        seen = []

        def fake_new(ns: SimpleNamespace) -> None:
            seen.append((Path(ns.remux).name, ns.name, ns.dir, ns.queue))
            if "Bad.Source" in ns.remux:
                raise SystemExit(1)
            out = self.d / ("created-" + Path(ns.remux).stem)
            out.mkdir()
            (out / "film.json").write_text("{}", encoding="utf-8")
            ns._created_dir = str(out)

        with (
            mock.patch.object(create, "cmd_new", side_effect=fake_new),
            mock.patch.object(create, "cmd_subs_source") as import_subs,
        ):
            with self.assertRaises(SystemExit) as caught:
                film.cmd_new_batch(self.args(self.sources))

        self.assertEqual(caught.exception.code, 2)
        self.assertEqual(
            [entry[0] for entry in seen],
            [
                "The.Show.2020.S01E01.1080p.WEB-DL.mkv",
                "The.Show.2020.S01E02.1080p.WEB-DL.mkv",
                "Bad.Source.2020.S01E03.mkv",
            ],
        )
        self.assertTrue(all(entry[1] is None and entry[2] is None for entry in seen))
        self.assertTrue(all(entry[3] is False for entry in seen))
        self.assertEqual(import_subs.call_count, 2)
        self.assertEqual([call.args[0].dir for call in import_subs.call_args_list][0], str(self.d / "created-The.Show.2020.S01E01.1080p.WEB-DL"))

    def test_queue_flag_is_forwarded_and_parent_does_not_import_twice(self) -> None:
        seen = []

        def fake_new(ns: SimpleNamespace) -> None:
            seen.append(ns.queue)
            out = self.d / ("queued-" + Path(ns.remux).stem)
            out.mkdir()
            (out / "film.json").write_text("{}", encoding="utf-8")
            ns._created_dir = str(out)

        with (
            mock.patch.object(create, "cmd_new", side_effect=fake_new),
            mock.patch.object(create, "cmd_subs_source") as import_subs,
        ):
            film.cmd_new_batch(self.args(self.sources[:2], queue=True))
        self.assertTrue(all(seen))
        import_subs.assert_not_called()

    def test_queue_created_film_imports_first_then_appends_once(self) -> None:
        events = []

        def import_subs(ns: SimpleNamespace) -> None:
            events.append(("import", ns.dir, ns.pgs))

        def add(entry) -> bool:
            events.append(("add", str(entry)))
            return True

        d = self.d / "The.Show.2020.S01E01.1080p.BluRay.x264-Clear"
        with (
            mock.patch.object(create, "cmd_subs_source", side_effect=import_subs),
            mock.patch.object(create, "queue_add", side_effect=add),
        ):
            film._queue_created_film(d)
        self.assertEqual(events, [("import", str(d), True), ("add", str(d))])

    def test_all_failed_exits_one(self) -> None:
        with mock.patch.object(create, "cmd_new", side_effect=SystemExit(1)):
            with self.assertRaises(SystemExit) as caught:
                film.cmd_new_batch(self.args(self.sources[:1]))
        self.assertEqual(caught.exception.code, 1)


if __name__ == "__main__":
    unittest.main()
