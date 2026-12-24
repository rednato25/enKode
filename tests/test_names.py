"""Release names from file and folder names: extensions, episodes, series folders, and unchanged film names."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine.probe import release_parts

# Every source used so far in _work (Dec 2026) with the base name the engine gave it.
REAL_FILMS = {
    "Frost.1970.1080p.BluRay.REMUX.AVC.FLAC.2.0-GRPA.mkv": "Frost.1970",
    "Wren.1969.1080p.BluRay.REMUX.AVC.FLAC.1.0-GRPA.mkv": "Wren.1969",
    "La.Voisine.1967.1080p.BluRay.Remux.FLAC1.0-WELP.mkv": "La.Voisine.1967",
    "Amalia.1968.1080p.Blu-ray.Remux.AVC.FLAC-GRPB.mkv": "Amalia.1968",
    "Morning.Sailor.1969.2160p.UHD.Blu-ray.REMUX.DV.HDR.HEVC.FLAC.1.0-GRPA.mkv": "Morning.Sailor.1969",
    "Clara.May.1979.BluRay.1080p.FLAC.2.0.AVC.HYBRID.REMUX-GRPA.mkv": "Clara.May.1979",
    "Homecoming.Part.IV.The.Old.Bridge.1971.AKA.Vozvrashchenie.Staryy.most.1080p.BluRay.Remux.AVC.DD.2.0-GRPA.mkv":
        "Vozvrashchenie.Staryy.most.1971",
    "Homecoming.Part.III.Winter.on.the.Bank.1971.AKA.Vozvrashchenie.Zimniy.bereg.reki.1080p.BluRay.Remux.AVC.DD.2.0-GRPA.mkv":
        "Vozvrashchenie.Zimniy.bereg.reki.1971",
    "Homecoming.Part.I.The.Long.Road.1970.AKA.Vozvrashchenie.Dolgaya.doroga.1080p.BluRay.Remux.AVC.DD.2.0-GRPA.mkv":
        "Vozvrashchenie.Dolgaya.doroga.1970",
    "Homecoming.Part.V.The.Last.Train.1971.AKA.Vozvrashchenie.Posledniy.poezd.1080p.BluRay.Remux.AVC.DD.2.0-GRPA.mkv":
        "Vozvrashchenie.Posledniy.poezd.1971",
    "Homecoming.Part.II.Daybreak.1970.AKA.Vozvrashchenie.Rassvet.1080p.BluRay.Remux.AVC.DD.2.0-GRPA.mkv":
        "Vozvrashchenie.Rassvet.1970",
    "The.Art.of.Waiting.2012.DEU.DC.BluRay.Remux.1080i.AVC.DTS-HD.MA.5.1-ZQ.mkv": "The.Art.of.Waiting.2012",
    "The.Glass.Harbour.Girl.1990.BluRay.REMUX.1080p.AVC.DTS-HD.MA.1.0-LHD.mkv": "The.Glass.Harbour.Girl.1990",
    "Neighbours 99 AKA Grannarna 99 2023 1080p BluRay REMUX AVC DTS-HD MA 5.1.mkv": "Grannarna.99.2023",
    "Neighbours.2000.USA.BluRay.Remux.1080p.AVC.DTS-HD.MA.5.1-ZQ.mkv": "Neighbours.2000",
}

OTHER_FILMS = {
    "Kill Bill Part 1 2003 1080p BluRay.mkv": "Kill.Bill.Part.1.2003",
    "Dune.Part.2.2024.2160p.UHD.BluRay.mkv": "Dune.Part.2.2024",
    "Star.Wars.Episode.1.The.Phantom.Menace.1999.1080p.BluRay.mkv": "Star.Wars.Episode.1.The.Phantom.Menace.1999",
    "Star.Wars.Episode.IV.A.New.Hope.1977.1080p.BluRay.mkv": "Star.Wars.Episode.IV.A.New.Hope.1977",
    "10x10.2018.1080p.BluRay.mkv": "10x10.2018",
    "BPM.Beats.Per.Minute.2017.1080p.BluRay.REMUX.AVC.DTS-HD.MA.5.1-GRPA.mkv": "BPM.Beats.Per.Minute.2017",
    "Spider-Man.2002.1080p.BluRay.mkv": "Spider-Man.2002",
    # Without a technical tag the extension used to stay in the name.
    "Lucia.mkv": "Lucia",
    "Spider-Man.mkv": "Spider-Man",
    "Man with a Movie Camera (1929).mkv": "Man.with.a.Movie.Camera.1929",
    "Movie.2020-GROUP.mp4": "Movie.2020",
    "The Third Year 1972.mkv": "The.Third.Year.1972",
}

EPISODES = [
    # path (folder/file), title, year, season, episode
    ("Road to Harbin/ep1.mkv", "Road.to.Harbin", "", "S01", "E01"),
    ("Road to Harbin/ep4.mkv", "Road.to.Harbin", "", "S01", "E04"),
    ("Road.of.Harbin.1985.S01/ep1.mkv", "Road.of.Harbin", "1985", "S01", "E01"),
    ("Eight.Hours.Dont.Make.a.Day.S02.1080p.BluRay.REMUX.AVC.FLAC.2.0-Clear/ep5.mkv",
     "Eight.Hours.Dont.Make.a.Day", "", "S02", "E05"),
    ("Stalin.S01.2026.WEB-DL.1080p.ExKinoRay/Ep 03.mkv", "Stalin", "2026", "S01", "E03"),
    ("The Show (1999)/Season 2/Episode 7.mkv", "The.Show", "1999", "S02", "E07"),
    ("The Show (1999)/Season 2/07.mkv", "The.Show", "1999", "S02", "E07"),
    ("The.Show.S01/Part 2.mkv", "The.Show", "", "S01", "E02"),
    ("Torrents/The.Show.2020.S01E01-E02.1080p.WEB-DL.mkv", "The.Show", "2020", "S01", "E01-E02"),
    ("Torrents/The.Show.S01E01-02.1080p.WEB-DL.mkv", "The.Show", "", "S01", "E01-E02"),
    ("Torrents/The Show 1x01 1080p.mkv", "The.Show", "", "S01", "E01"),
    ("Torrents/The.Show.2x11.Some.Title.mkv", "The.Show", "", "S02", "E11"),
    ("Torrents/The.Show.E01.1080p.BluRay.mkv", "The.Show", "", "S01", "E01"),
    ("Torrents/The Show - Ep 01 - Title.mkv", "The.Show", "", "S01", "E01"),
    ("Torrents/The Show (1985) ep12.mkv", "The.Show", "1985", "S01", "E12"),
    ("Torrents/The.Show.Episode.3.1080p.BluRay.mkv", "The.Show", "", "S01", "E03"),
    ("Torrents/The Show Season 3 Episode 4 1080p.mkv", "The.Show", "", "S03", "E04"),
    ("Torrents/The.Show.S02.E05.1080p.mkv", "The.Show", "", "S02", "E05"),
    # The folder knows the year of the same series.
    ("The.Show.2020.S01.1080p.BluRay/The.Show.S01E01.1080p.BluRay.mkv", "The.Show", "2020", "S01", "E01"),
    ("Other.Pack.2020.S01/The.Show.S01E01.1080p.BluRay.mkv", "The.Show", "", "S01", "E01"),
]


class Films(unittest.TestCase):
    def test_film_names_do_not_change(self) -> None:
        for name, base in {**REAL_FILMS, **OTHER_FILMS}.items():
            for folder in (r"F:\Downloads", None):
                with self.subTest(name=name, folder=folder):
                    parts = release_parts(name, folder)
                    self.assertEqual(parts["base"], base)
                    self.assertEqual((parts["season"], parts["number"], parts["episode"]), ("", "", ""))

    def test_a_file_called_only_part_n_takes_the_folder_title(self) -> None:
        parts = release_parts("Part 1.mkv", Path("E:/_sources/mine/Battle of Andora 1975-1978"))
        self.assertEqual(parts["base"], "Battle.of.Andora.Part.1.1975")
        self.assertEqual(parts["episode"], "")

    def test_series_hint_turns_part_into_an_episode(self) -> None:
        parts = release_parts("The.Battle.of.Andora.Part.2.1080p.mkv", None, series=True)
        self.assertEqual(parts["base"], "The.Battle.of.Andora.S01E02")


class Episodes(unittest.TestCase):
    def test_episode_table(self) -> None:
        for path, title, year, season, number in EPISODES:
            with self.subTest(path=path):
                p = Path("F:/x") / path
                parts = release_parts(p.name, p.parent)
                self.assertEqual((parts["title"], parts["year"], parts["season"], parts["number"]),
                                 (title, year, season, number))
                self.assertEqual(parts["episode"], season + number)
                self.assertEqual(parts["base"], ".".join(x for x in (title, year, season + number) if x))

    def test_a_download_folder_is_not_a_series_title(self) -> None:
        self.assertEqual(release_parts("ep1.mkv", Path("F:/Downloads"))["base"], "S01E01")


if __name__ == "__main__":
    unittest.main()
