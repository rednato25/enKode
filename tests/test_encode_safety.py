"""What an encode may touch and what it must line up with: --limit, --reuse-only, qpfile.txt, FFMS2, SD and HDR sources."""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from fractions import Fraction
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))

from engine import config, edges, encoder, indexing, mux, paths, probe, quality, vpy, workflow  # noqa: E402
from test_encode_flow import Flow  # noqa: E402


def chapters_xml(*seconds):
    return "<Chapters>" + "".join("<ChapterTimeStart>%02d:%02d:%012.9f</ChapterTimeStart>" % (
        s // 3600, s % 3600 // 60, s % 60) for s in seconds) + "</Chapters>"


class LimitedRun(Flow):
    def test_a_finished_film_is_not_touched(self):
        self.film()
        self.assertEqual(self.encode(), 0)
        kept = {name: (self.d / name).read_bytes() for name in ("video.hevc", "x265.log", "encode.json", "film.json")}
        self.children.clear()
        self.encoded = 240
        self.assertEqual(self.encode(limit=240, force=True), 0)
        self.assertEqual({name: (self.d / name).read_bytes() for name in kept}, kept)
        self.assertEqual(self.children, [])         # no audio, no mux: the final would become 240 frames long
        self.assertEqual(self.encodes[-1].out, "limit_test.hevc")
        self.assertTrue((self.d / "limit_test.log").is_file())
        self.encoded = 1000
        self.assertEqual(self.encode(), 0)
        self.assertEqual(len(self.encodes), 2)      # the finished video is still the one that is reused


class NameCheck(Flow):
    def test_a_wrong_audio_tag_is_found_before_the_encode(self):
        # The Brute: named DD1.0, planned FLAC 2.0; it failed after 74 minutes. Fresa y chocolate had no tag: 111 minutes
        cfg = self.film()
        cfg["audio"] = [{"track": 0, "engine": "skip", "src": "DTS", "label": "5.1"},
                        {"track": 1, "engine": "flac", "fmt": "flac", "src": "DTS-HD MA", "label": "2.0", "channels": 2}]
        for name, wrong in (("Film.2020.1080p.BluRay.DD1.0.x265-Clear", True), ("Film.2020.1080p.BluRay.x265-Clear", True),
                            ("Film.2020.1080p.BluRay.FLAC2.0.x265-Clear", False)):
            with self.subTest(name):
                self.assertEqual("name does not state audio" in "".join(self.check(dict(cfg, name=name))[0]), wrong)


    def test_the_name_speaks_of_the_default_track_and_a_finished_video_is_not_refused(self):
        cfg = self.film()
        cfg["audio"] = [{"track": 0, "engine": "copy", "src": "DD", "label": "2.0", "channels": 2, "default": False},
                        {"track": 1, "engine": "flac", "fmt": "flac", "src": "FLAC", "label": "2.0", "channels": 2, "default": True}]
        cfg["name"] = "Film.2020.1080p.BluRay.FLAC2.0.x265-Clear"      # what film new makes of it
        self.assertNotIn("does not state audio", "".join(self.check(cfg)[0]))
        cfg["name"] = "Film.2020.1080p.BluRay.DTS5.1.x265-Clear"
        self.assertIn("does not state audio", "".join(self.check(cfg)[0]))
        out = self.d / "video.hevc"
        out.write_bytes(b"v" * 1000)
        errs, warns = workflow.film_check(cfg, self.d, resume={"file": out, "stage": "done", "frames": 1000, "finished": "x"})
        self.assertNotIn("does not state audio", "".join(errs))
        self.assertIn("does not state audio", "".join(warns))


class ReuseOnly(Flow):
    def test_a_changed_setting_stops_instead_of_encoding(self):
        cfg = self.film()
        self.encode()
        before = (self.d / "video.hevc").read_bytes()
        cfg["video"]["crf"] = 17.0                  # "Use CRF" on Tests after the encode
        config.save_film(cfg, self.d)
        self.children.clear()
        self.assertEqual(self.encode(reuse_only=True), 1)
        self.assertIn("nothing was encoded", self.out)
        self.assertEqual((len(self.encodes), self.children), (1, []))
        self.assertEqual((self.d / "video.hevc").read_bytes(), before)

    def test_an_unchanged_film_goes_on_with_audio_and_mux(self):
        self.film()
        self.child_rc["audio"] = 1
        self.encode()
        self.child_rc.clear()
        self.children.clear()
        self.assertEqual(self.encode(reuse_only=True), 0)
        self.assertEqual((len(self.encodes), self.children), (1, ["audio", "mux"]))


class Chapters(Flow):
    TIMES = (0, 362.362, 943.943, 4499.495)

    def write(self, frames, times=TIMES):
        (self.d / "chapters.xml").write_text(chapters_xml(*times), encoding="utf-8")
        (self.d / "qpfile.txt").write_text("".join("%d I\n" % n for n in frames), encoding="ascii")

    def frames(self):
        return [int(x.split()[0]) for x in (self.d / "qpfile.txt").read_text().splitlines()]

    def test_a_file_made_for_the_fields_is_written_again(self):
        # South of the Border: made at 59.94, encoded at 29.97; 8 of its 10 chapters had no IDR frame
        self.write([0, 21720, 56580, 269700])
        self.assertIn("59.9", probe.refresh_qpfile(self.d, 30000 / 1001))
        self.assertEqual(self.frames(), [0, 10860, 28290, 134850])
        self.assertIsNone(probe.refresh_qpfile(self.d, 30000 / 1001))

    def test_a_right_file_and_extra_frames_are_kept(self):
        self.write([0, 8688, 22632, 107880, 5000])
        self.assertIsNone(probe.refresh_qpfile(self.d, 24000 / 1001))
        self.assertIn(5000, self.frames())

    def test_a_file_edited_by_hand_is_reported_and_kept(self):
        self.write([0, 100, 22632, 107880])
        self.assertRegex(probe.refresh_qpfile(self.d, 24000 / 1001), "WARNING: 1 of 4 chapters")
        self.assertEqual(self.frames(), [0, 100, 22632, 107880])

    def test_the_encode_uses_the_rate_after_decimation(self):
        self.film("x264", hdr=False, width=1920, height=1080, crop=[0, 0, 0, 0],
                  info={"width": 1920, "height": 1080, "fps": "30000/1001", "frames": 150000},
                  filters={"deinterlace": {"method": "tivtc", "tff": True}})
        self.write([0, 10860, 28290, 134850])
        self.clip["frames"] = 120000
        self.encoded = 120000
        self.assertEqual(self.encode(), 0)
        self.assertEqual(self.frames(), [0, 8688, 22632, 107880])
        self.assertIsNotNone(self.encodes[0].kw["qpfile"])

    def test_a_chapter_at_the_very_end_is_reported(self):
        cfg = self.film(info={"frames": 159322, "fps": "24/1"})
        self.write([0, 159321], (0, 6638.375))
        self.assertIn("the last chapter starts", "\n".join(self.check(cfg)[1]))
        self.write([0, 150000], (0, 6250))
        self.assertNotIn("the last chapter", "\n".join(self.check(cfg)[1]))


class WholeFilm(Flow):
    def ffms2(self, frames, counted=True):
        for name, value in (("FFMS2", self.src), ("FFMSINDEX", self.src)):
            p = mock.patch.object(paths, name, value)
            p.start()
            self.addCleanup(p.stop)
        p = mock.patch.object(workflow, "prepare", lambda *a: True)
        p.start()
        self.addCleanup(p.stop)
        return self.film("x264", hdr=False, width=1920, height=1080, crop=[0, 0, 0, 0], indexer="ffms2",
                         info={"width": 1920, "height": 1080, "frames": frames, "frames_counted": counted})

    def test_missing_frames_switch_to_bestsource(self):
        self.ffms2(1100)
        self.assertEqual(self.encode(), 0)
        self.assertIn("1000 of the 1100", self.out)
        self.assertNotIn("ffms2", self.encodes[0].script)
        self.assertNotIn("indexer", config.read_film(self.d)["video"])

    def test_the_same_count_stays_with_ffms2(self):
        self.ffms2(1000)
        self.assertEqual(self.encode(), 0)
        self.assertIn("ffms2", self.encodes[0].script)

    def test_how_much_may_differ(self):
        self.assertTrue(indexing.sees_whole_film(171900, 172000, False))        # worked out from the length
        self.assertFalse(indexing.sees_whole_film(171900, 172000, True))        # the file says how many


class Colours(Flow):
    def sd(self, matrix, height):
        self.colours["matrix"] = matrix
        cfg = self.film("x264", hdr=False, width=720, height=height, crop=[0, 0, 0, 0], info={"width": 720, "height": height})
        errs, warns = self.check(cfg)
        return "BT.601" in "".join(errs), "BT.601" in "".join(warns)

    def test_bt601(self):
        self.assertEqual(self.sd("smpte170m", 480), (True, False))
        self.assertEqual(self.sd("", 576), (True, False))
        self.assertEqual(self.sd("bt709", 576), (False, False))
        self.assertEqual(self.sd("bt470bg", 1080), (False, True))
        self.assertEqual(self.sd("", 1080), (False, False))

    def test_missing_mastering_display_is_said(self):
        self.colours["transfer"] = "smpte2084"
        self.assertIn("mastering display", "\n".join(self.check(self.film(master_display=""))[1]))
        self.assertNotIn("mastering display", "\n".join(self.check(self.film())[1]))


class NoInventedMetadata(unittest.TestCase):
    CFG = {"codec": "x265", "tier": "transparent", "video": {"hdr": True, "dv": False, "master_display": "", "max_cll": "", "filters": {}}}

    @unittest.skipUnless(paths.X265.is_file(), "needs x265")
    def test_x265_accepts_hdr10_without_them(self):
        args = [str(x) for x in encoder.x265_block(self.CFG, 40, "ultrafast")]
        self.assertFalse({"--master-display", "--max-cll"} & set(args))
        with tempfile.TemporaryDirectory() as td:
            y4m = b"YUV4MPEG2 W192 H192 F24:1 Ip C420p10 XYSCSS=420P10\n" + (b"FRAME\n" + b"\0\2" * (192 * 192 * 3 // 2)) * 3
            r = subprocess.run([str(paths.X265)] + args + ["--y4m", "--output", str(Path(td) / "a.hevc"), "-"],
                               input=y4m, capture_output=True)
            self.assertEqual(r.returncode, 0, r.stderr.decode(errors="replace")[-800:])
            self.assertGreater((Path(td) / "a.hevc").stat().st_size, 100)


class IdsInTheFinal(unittest.TestCase):
    def test_writing_only_the_ids_keeps_the_final_up_to_date(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            cfg = {"name": "F", "source": "S:/a.mkv", "audio": [], "subs": [], "tags": {}}
            mux.write_mux_manifest(cfg, d)
            current = lambda c: mux.mux_is_current(c, d, mux._read_json(d / "mux.json"))
            new = dict(cfg, tags={"imdb": "tt1", "tmdb": "movie/2", "tvdb": ""})
            self.assertFalse(current(new))
            mux.tags_written(new, d)
            self.assertTrue(current(new))
            other = dict(new, title="Another", tags={"imdb": "tt9", "tmdb": "movie/2", "tvdb": ""})
            mux.tags_written(other, d)              # the title is not in the final yet
            self.assertFalse(current(other))


class EdgeFrames(unittest.TestCase):
    PARTS = [{"from": 0, "to": 1002, "lines": ["pass"]}, {"from": 1003, "to": 2749, "lines": ["a"]}, {"from": 2750, "to": 149999, "lines": ["b"]}]

    def test_parts_follow_the_frames_that_are_left_after_decimation(self):
        moved = edges.moved_ranges(self.PARTS, Fraction(4, 5))
        self.assertEqual([(r["from"], r["to"]) for r in moved], [(0, 801), (802, 2199), (2200, 119999)])
        self.assertEqual([r["lines"] for r in moved], [["pass"], ["a"], ["b"]])
        back = edges.moved_ranges(moved, Fraction(5, 4))
        self.assertTrue(all(abs(a["from"] - b["from"]) <= 1 and abs(a["to"] - b["to"]) <= 1 for a, b in zip(self.PARTS, back)))

    def test_nothing_moves_without_a_frame_rate_change(self):
        self.assertEqual(edges.moved_ranges(self.PARTS, Fraction(1)), self.PARTS)
        self.assertEqual([(r["from"], r["to"]) for r in edges.moved_ranges(self.PARTS[:2], Fraction(2))], [(0, 2005), (2006, 5499)])

    def test_the_view_shows_the_deinterlaced_film(self):
        cfg = {"name": "F", "source": "S:/a.mkv", "codec": "x264", "info": {"width": 1920, "height": 1080, "fps": "30000/1001"},
               "video": {"crop": [0, 0, 0, 0], "width": 1920, "height": 1080, "hdr": False,
                         "filters": {"deinterlace": {"method": "tivtc", "tff": True}, "edge_ranges": self.PARTS[1:2]}}}
        view = edges.build_edges_view_vpy(cfg)
        self.assertLess(view.index("TDecimate"), view.index("before = clip"))
        self.assertIn("TDecimate", vpy.build_vpy(cfg))


class SourceLimit(unittest.TestCase):
    """The 75%-of-source limit: Roger and Me, 23942 kb/s."""
    POINTS = [(18.0, 27309, 21.68), (19.0, 25077, 22.73), (20.0, 22833, 23.73), (22.5, 16973, 26.11)]

    def test_both_answers_are_kept(self):
        got = quality.rate_choice(self.POINTS, "x264", 23942, quality.NO_CALIBRATION)
        self.assertEqual(got, {"recommended": 22.1, "ratio_crf": 19.6, "limited": True})
        note = quality.limit_note(got, lambda c: quality.crf_kbps_at(self.POINTS, "x264", c), 23942)
        self.assertRegex(note, r"does not compress well: CRF 22\.1 .* CRF 19\.6, ~23\d\d\d kb/s = 9\d% of the source")

    def test_a_normal_film_is_not_limited(self):
        got = quality.rate_choice(self.POINTS, "x264", 60000, quality.NO_CALIBRATION)
        self.assertEqual(got, {"recommended": 19.6, "ratio_crf": 19.6, "limited": False})
        self.assertIsNone(quality.limit_note(got, None, 60000))


if __name__ == "__main__":
    unittest.main()
