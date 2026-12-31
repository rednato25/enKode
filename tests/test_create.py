"""Creating films: name suggestions, batch plans, queued tests, copied settings and probe isolation."""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import cli, config, create, jobs_queue, paths, probe, settings, state


def source_info(**kw):
    audio = [{"index": 1, "codec_name": "flac", "channels": 2, "channel_layout": "stereo", "bits_per_raw_sample": "16",
              "tags": {"language": "rus"}, "disposition": {"default": 1}}]
    info = {"raw": {}, "width": 1920, "height": 1080, "fps": "24/1", "fps_f": 24.0, "frames": 2400, "vcodec": "h264",
            "vprofile": "High", "hdr10": False, "dv_profile": None, "cll": None, "md": None, "audio": audio,
            "subs": [], "chapters": [], "duration": 100.0}
    info.update(kw)
    return info


class CreateCase(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="enkode-create-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.work = self.root / "_work"
        self.work.mkdir()
        self.show = self.root / "Road to Harbin"
        self.show.mkdir()
        self.sources = []
        for i in (1, 2):
            p = self.show / ("ep%d.mkv" % i)
            p.write_bytes(b"not a video")
            self.sources.append(str(p))
        self.info = {}
        self.children = []
        for target, name, value in (
            (paths, "WORKROOT", self.work),
            (paths, "TEMPROOT", self.root / "_tests"),
            (jobs_queue, "QUEUE_TXT", self.work / "queue.txt"),
            (jobs_queue, "QUEUE_PAUSE", self.work / "queue.pause"),
            (create, "probe_source", self.probe),
            (create, "extract_chapters_xml", lambda *a: None),
            (create, "cmd_subs_source", lambda ns: None),
            (create, "fill_delays", lambda cfg, d: False),
            (create, "find_dual_mono", lambda cfg, d: None),
            (create, "region_languages", lambda src: {}),
            (create, "lower_priority", lambda: self.children.append("lowered")),
            (create.subprocess, "run", lambda cmd, **k: self.children.append(cmd) or SimpleNamespace(returncode=0)),
        ):
            patcher = mock.patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def probe(self, src):
        value = self.info.get(Path(src).name, source_info())
        if isinstance(value, BaseException):
            print("ERROR: can't find video track")
            raise value
        return value

    def film_cli(self, *args, code=None):
        out = io.StringIO()
        with (mock.patch.object(sys, "argv", ["film.py", *args]), mock.patch.dict("os.environ", {"FILM_ASK": "0"}),
              mock.patch.object(create.sys, "stdin", io.StringIO()), contextlib.redirect_stdout(out)):
            if code is None:
                cli.main()
            else:
                with self.assertRaises(SystemExit) as caught:
                    cli.main()
                self.assertEqual(caught.exception.code, code, out.getvalue())
        return out.getvalue()

    NEW = ("--no-ask", "--no-autocrop", "--no-edges")

    def queue_lines(self):
        return jobs_queue.QueueFile.read().items()


class SuggestNames(CreateCase):
    def test_parts_join_to_the_name_film_new_uses(self) -> None:
        self.info["ep2.mkv"] = SystemExit(1)
        rows = json.loads(self.film_cli("suggest-names", "--json", *self.sources, str(self.show / "gone.mkv")))
        first = rows[0]
        self.assertEqual(first.pop("duration"), 100.0)
        self.assertEqual(first.pop("audio_tags"), {"ru": "FLAC2.0"})
        self.assertEqual(first, {
            "src": self.sources[0], "title": "Road.to.Harbin", "year": "", "season": "S01", "episode": "E01",
            "edition": "", "resolution": "1080p", "source": "BluRay", "hdr": "", "audio": "FLAC2.0", "codec": "x264",
            "group": "Clear", "name": "Road.to.Harbin.S01E01.1080p.BluRay.FLAC2.0.x264-Clear",
            "dir": str(self.work / "Road.to.Harbin.S01E01.1080p.BluRay.FLAC2.0.x264-Clear"),
            "exists": False, "error": None})
        self.assertEqual(probe.join_release_name(first), first["name"])
        self.assertIn("video track", rows[1]["error"])
        self.assertEqual((rows[1]["title"], rows[1]["name"]), ("Road.to.Harbin", None))
        self.assertIn("find", rows[2]["error"])

        self.film_cli("new", self.sources[0], *self.NEW)
        rows = json.loads(self.film_cli("suggest-names", "--json", self.sources[0]))
        self.assertTrue(rows[0]["exists"])
        self.assertTrue((Path(rows[0]["dir"]) / "film.json").is_file())

    def test_ids_of_a_plan_are_saved_with_the_film(self) -> None:
        plan = [{"src": self.sources[0], "name": "A.2001-Clear", "imdb": "tt1234567", "tmdb": "movie/42", "tvdb": "movies/7"},
                {"src": self.sources[1], "name": "B.2001-Clear"}]
        self.film_cli("newbatch", "--plan", json.dumps(plan), *self.NEW)
        saved = [json.loads(config.strip_jsonc((self.work / name / "film.json").read_text(encoding="utf-8"))).get("tags")
                 for name in ("A.2001-Clear", "B.2001-Clear")]
        self.assertEqual(saved, [{"imdb": "tt1234567", "tmdb": "movie/42", "tvdb": "movies/7"}, None])

    def test_the_original_language_is_the_main_track_not_the_default_dub(self) -> None:
        def sound(lang, codec, channels, default):
            return {"index": 1, "codec_name": codec, "channels": channels, "bits_per_raw_sample": "16", "tags": {"language": lang},
                    "disposition": {"default": default}}
        self.info["ep1.mkv"] = source_info(audio=[sound("eng", "truehd", 6, 1), sound("fre", "flac", 1, 0)])
        row = json.loads(self.film_cli("suggest-names", "--json", self.sources[0]))[0]
        self.assertEqual((row["audio"], row["audio_tags"]), ("DDP5.1", {"en": "DDP5.1", "fr": "FLAC1.0"}))
        plan = [{"src": self.sources[0], "name": "A.2001.1080p.BluRay.FLAC1.0.x264-Clear", "language": "fr"}]
        self.film_cli("newbatch", "--plan", json.dumps(plan), *self.NEW)
        audio = config.read_film(self.work / plan[0]["name"])["audio"]
        self.assertEqual([(e["lang"], e["default"], e["track"], e["mkv_name"]) for e in audio],
                         [("fre", True, 1, "Original Mix"), ("eng", False, 0, "5.1 Mix")])

    def test_codec_and_tier_change_the_name(self) -> None:
        self.info["ep1.mkv"] = source_info(width=3840, height=2160, hdr10=True, dv_profile=8)
        with mock.patch.object(create, "has_hdr10plus", return_value=True):
            row = json.loads(self.film_cli("suggest-names", "--json", "--tier", "compact", self.sources[0]))[0]
        self.assertEqual((row["codec"], row["group"], row["resolution"], row["source"], row["hdr"]),
                         ("x265", "Small", "1080p", "UHD.BluRay", "DV.HDR10+"))


class HdrSources(CreateCase):
    def test_dolby_vision_profile_5_is_refused_before_creating_anything(self) -> None:
        self.info["ep1.mkv"] = source_info(hdr10=True, dv_profile=5)
        self.assertIn("profile 5", self.film_cli("new", self.sources[0], *self.NEW, code=1))
        self.assertEqual(list(self.work.iterdir()), [])
        self.assertIn("profile 5", json.loads(self.film_cli("suggest-names", "--json", self.sources[0]))[0]["error"])

    def test_metadata_from_the_stream_replaces_the_built_in_display(self) -> None:
        self.info["ep1.mkv"] = source_info(width=3840, height=2160, hdr10=True)
        found = {"master_display": "G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,50)",
                 "max_cll": "900,120"}
        with (mock.patch.object(create, "has_hdr10plus", return_value=False),
              mock.patch.object(create, "static_hdr", return_value=found)):
            self.film_cli("new", self.sources[0], *self.NEW)
        video = config.read_film(next(self.work.iterdir()))["video"]
        self.assertEqual((video["master_display"], video["max_cll"], video["max_cll_from"]),
                         (found["master_display"], "900,120", "source"))

    def test_probe_reads_the_fractions_ffprobe_prints(self) -> None:
        side = {"red_x": "34000/50000", "red_y": "16000/50000", "green_x": "13250/50000", "green_y": "34500/50000",
                "blue_x": "7500/50000", "blue_y": "3000/50000", "white_point_x": "15635/50000",
                "white_point_y": "16450/50000", "min_luminance": "50/10000", "max_luminance": "10000000/10000"}
        raw = {"streams": [{"codec_type": "video", "width": 3840, "height": 2160, "side_data_list": [side]}]}
        with mock.patch.object(probe, "ffprobe_json", return_value=raw):
            self.assertEqual(probe.probe_source(Path("x.mkv"))["md"],
                             "G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,50)")


class BatchPlan(CreateCase):
    def test_plan_uses_the_given_names_and_queues_only_tests(self) -> None:
        plan = [{"src": self.sources[0], "name": "Bitva.1985.S01E01.1080p.BluRay.FLAC2.0.x264-Clear", "extra": 1},
                {"src": self.sources[1]}]
        plan_file = self.root / "plan.json"
        plan_file.write_text(json.dumps(plan), encoding="utf-8-sig")
        self.film_cli("newbatch", "--plan", "@%s" % plan_file, *self.NEW, "--queue-tests", "auto")
        one = self.work / "Bitva.1985.S01E01.1080p.BluRay.FLAC2.0.x264-Clear"
        two = self.work / "Road.to.Harbin.S01E02.1080p.BluRay.FLAC2.0.x264-Clear"
        self.assertEqual(config.read_film(one)["name"], one.name)
        self.assertEqual(self.queue_lines(),
                         ['%s\ttest {"mode":"crf","value":"auto","variants":[]}' % d for d in (one, two)])
        self.assertIsNone(state.build_film_state(config.read_film(one), one)["rate_set"])
        self.assertIn("lowered", self.children)

    def test_bad_plans_and_mixed_queue_flags_are_refused_before_any_work(self) -> None:
        bad_value = ("--queue-tests", "18,abc")
        for args in (("--plan", "[]"), ("--plan", "{oops"), ("--plan", '[{"name":"x"}]'), ("--plan", "@missing.json"),
                     (*self.sources, *bad_value), (*self.sources, "--queue", "--queue-tests", "18,19"), ()):
            with self.subTest(args=args):
                self.film_cli("newbatch", *args, *self.NEW, code=1)
                self.assertEqual(list(self.work.iterdir()), [])

    def test_bad_names_fail_only_their_own_film(self) -> None:
        good = "Good.2020.1080p.BluRay.FLAC2.0.x264-Clear"
        third = self.show / "ep3.mkv"
        third.write_bytes(b"x")
        plan = [{"src": self.sources[0], "name": "../evil"}, {"src": self.sources[1], "name": good},
                {"src": str(third), "name": good}]
        text = self.film_cli("newbatch", "--plan", json.dumps(plan), *self.NEW, "--force", code=2)
        self.assertEqual([p.name for p in self.work.iterdir()], [good])
        self.assertEqual(config.read_film(self.work / good)["source"], self.sources[1])
        self.assertIn("1 created", text)

    def test_queue_flag_still_queues_encodes(self) -> None:
        self.film_cli("newbatch", *self.sources, *self.NEW, "--queue")
        self.assertEqual([Path(x).name.split(".1080p")[0] for x in self.queue_lines()],
                         ["Road.to.Harbin.S01E01", "Road.to.Harbin.S01E02"])

    def test_copy_from_keeps_the_rate_for_the_user_to_choose(self) -> None:
        self.film_cli("new", self.sources[0], *self.NEW)
        first = next(p.parent for p in self.work.glob("*/film.json"))
        self.film_cli("set", "--dir", str(first), "crop=0,0,20,20", "tune.aq-strength=0.65", "crf=15.5")
        self.film_cli("newbatch", self.sources[1], *self.NEW, "--copy-from", str(first))
        second = config.read_film(self.work / "Road.to.Harbin.S01E02.1080p.BluRay.FLAC2.0.x264-Clear")
        video = second["video"]
        self.assertEqual((video["crop"], video["height"], video["tune"]["aq-strength"]), ([0, 0, 20, 20], 1040, 0.65))
        self.assertEqual(video["crf"], 19.9)
        self.assertNotIn("rate_set", video)


class CopySettings(CreateCase):
    def make(self, name, **changes):
        d = self.work / name
        d.mkdir()
        cfg = {"name": name + ".1080p.BluRay.FLAC2.0.x264-Clear", "codec": "x264", "tier": "transparent",
               "source": self.sources[0],
               "video": {"crop": [0, 0, 0, 0], "crop_from": "auto", "width": 1920, "height": 1080, "rc": "crf",
                         "crf": 19.0, "bitrate": None, "preset": "veryslow", "tune": {"aq-strength": 0.8},
                         "x265_extra": "", "filters": {"imports": [], "plugins": [], "pre": [], "post": [],
                                                       "dirty_top": 0, "dirty_bottom": 0, "deinterlace": None}},
               "info": {"width": 1920, "height": 1080, "fps": "24/1", "frames": 2400},
               "audio": [{"track": 0, "src": "FLAC", "label": "2.0", "channels": 2, "lang": "rus", "bits": 16,
                          "commentary": False, "engine": "flac", "fmt": "flac", "bitrate": 0, "extra": [],
                          "downmix": "", "suffix": "FLAC2.0", "action": "FLAC", "desc": "d", "mkv_name": "Mix",
                          "default": True, "done": True, "file": "audio/01.flac"}]}
        for key, value in changes.items():
            cfg[key] = dict(cfg[key], **value) if isinstance(value, dict) and key in cfg else value
        config.save_film(cfg, d)
        return d

    def copy(self, source, *targets, fields=None, code=None):
        args = ["copy-settings", "--json", "--from", str(source), "--to", *map(str, targets)]
        return json.loads(self.film_cli(*args, *(["--fields", fields] if fields else []), code=code))

    def test_every_field_is_applied_when_the_films_match(self) -> None:
        dee = {"engine": "deew", "fmt": "ddp", "bitrate": 384, "suffix": "DDP2.0"}
        a = self.make("A", video={"crop": [2, 2, 140, 140], "width": 1916, "height": 800, "crf": 16.0,
                                  "tune": {"aq-strength": 0.7}, "x265_extra": "--deblock -2:-2",
                                  "filters": {"pre": ["clip = x(clip)"], "edges": ["clip = a_only(clip)"], "dirty_top": 1}},
                      subs_policy={"pgs": True}, subs_auto=False)
        cfg = config.read_film(a)
        cfg["audio"][0].update(dee)
        config.save_film(cfg, a)
        b = self.make("B", video={"filters": {"edges": ["clip = b_only(clip)"]}})
        row = self.copy(a, b)[0]
        self.assertEqual(row["dir"], str(b))
        self.assertEqual(row["applied"], ["tune", "rate", "filters", "crop", "audio", "subs_policy"])
        self.assertEqual(row["skipped"], [])
        got = config.read_film(b)
        video = got["video"]
        self.assertEqual((video["crop"], video["width"], video["height"], video["crop_from"]),
                         ([2, 2, 140, 140], 1916, 800, "copy"))
        self.assertEqual((video["crf"], video["tune"]["aq-strength"], video["x265_extra"]), (16.0, 0.7, "--deblock -2:-2"))
        self.assertRegex(video["rate_set"], r"^\d{4}-")
        self.assertEqual((video["filters"]["pre"], video["filters"]["dirty_top"]), (["clip = x(clip)"], 1))
        self.assertEqual(video["filters"]["edges"], ["clip = b_only(clip)"])   # measured per film
        self.assertEqual((got["subs_policy"], got["subs_auto"]), ({"pgs": True}, False))
        track = got["audio"][0]
        self.assertEqual({k: track[k] for k in dee}, dee)
        self.assertEqual((track["done"], track["file"]), (False, ""))
        self.assertIn("core.std.Crop(clip, 2, 2, 140, 140)", (b / "video.vpy").read_text(encoding="utf-8"))

    def test_fields_that_do_not_fit_are_skipped_with_a_reason(self) -> None:
        a = self.make("A", video={"crop": [0, 0, 20, 20], "x265_extra": "--zones 0,10,b=0.7",
                                  "filters": {"dirty_top": 2, "pre": ["p"]}})
        b = self.make("B", codec="x265", tier="compact", info={"width": 1920, "height": 1040},
                      audio=[{"track": 0, "src": "FLAC", "label": "1.0", "lang": "rus", "engine": "flac"}])
        before = config.read_film(b)
        row = self.copy(a, b)[0]
        self.assertEqual(row["applied"], ["filters", "subs_policy"])
        self.assertEqual([x["field"] for x in row["skipped"]], ["tune", "rate", "filters.dirty_lines", "crop", "audio"])
        self.assertTrue(all(x["reason"] for x in row["skipped"]))
        after = config.read_film(b)
        self.assertEqual(after["audio"], before["audio"])
        self.assertEqual(after["video"]["crop"], [0, 0, 0, 0])
        self.assertEqual(after["video"]["filters"]["dirty_top"], 0)

        c = self.make("C")
        row = self.copy(a, c, fields="tune")[0]
        self.assertEqual((row["applied"], [x["field"] for x in row["skipped"]]), (["tune"], ["tune.zones"]))
        self.assertEqual(config.read_film(c)["video"]["x265_extra"], "")

    def test_copying_the_same_settings_keeps_finished_work(self) -> None:
        a, b = self.make("A", video={"crf": 19, "filters": {"pre": []}}), self.make("B")
        key = config.video_build_key(config.read_film(b))
        self.copy(a, b)
        self.assertEqual(config.video_build_key(config.read_film(b)), key)
        self.assertEqual(config.read_film(b)["audio"][0]["file"], "audio/01.flac")

    def test_a_broken_target_does_not_stop_the_others(self) -> None:
        a, b, c = self.make("A"), self.make("B"), self.make("C")
        (b / "film.json").write_text("{", encoding="utf-8")
        rows = self.copy(a, b, a, c, fields="tune", code=2)
        self.assertTrue(rows[0]["error"])
        self.assertTrue(rows[1]["error"])   # onto itself
        self.assertEqual((rows[2]["applied"], rows[2]["error"]), (["tune"], None))
        self.film_cli("copy-settings", "--from", str(a), "--to", str(c), "--fields", "nope", code=1)


class Isolation(CreateCase):
    def test_dv_probe_never_reads_another_films_leftover(self) -> None:
        stale = self.root / "_tests" / "_probe"
        stale.mkdir(parents=True)
        (stale / "probe.rpu").write_bytes(b"x" * 4096)
        with mock.patch.object(probe, "run", return_value=SimpleNamespace(stdout="Profile: 8", stderr="", returncode=1)):
            self.assertIsNone(probe.dv_info(Path(self.sources[0]), self.root / "_tests"))
        self.assertEqual([p.name for p in (self.root / "_tests").iterdir()], ["_probe"])

    def test_features(self) -> None:
        self.assertLessEqual({"suggest_names", "newbatch_plan", "queue_tests_on_create", "copy_settings"},
                             set(state._engine_info()["features"]))


if __name__ == "__main__":
    unittest.main()
