"""Subtitles the user removed stay removed: mux, the trial mux and the state do not discover them again."""

from __future__ import annotations

import contextlib
import io
import json
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import config, mux, paths, subs  # noqa: E402

NAME = "Film.2020.1080p.BluRay.DDP5.1.x264-Clear"
META = [{"id": 3, "codec": "SubRip/SRT", "lang": "fre", "lang_ietf": "", "name": "", "forced": False, "default": False, "pgs": False},
        {"id": 4, "codec": "HDMV PGS", "lang": "eng", "lang_ietf": "", "name": "", "forced": False, "default": False, "pgs": True}]


class Removed(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        (self.d / "subs").mkdir()
        (self.d / "subs" / "film.eng.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\nHi\n", encoding="utf-8")
        self.source = self.d / "src.mkv"
        self.source.write_bytes(b"x")
        self.out = self.d / (NAME + ".mkv")
        config.save_film({"name": NAME, "codec": "x264", "tier": "transparent", "source": str(self.source), "chapters": False,
                          "video": {"hdr": False}, "info": {"fps": "24", "frames": 10}, "audio": [], "subs": []}, self.d)
        p = mock.patch.object(subs, "source_mkv_meta", lambda p: ("", META))
        p.start()
        self.addCleanup(p.stop)

    def call(self, fn, **kw):
        a = dict(dir=str(self.d), pgs=False, all=False, index=[])
        with contextlib.redirect_stdout(io.StringIO()):
            fn(types.SimpleNamespace(**dict(a, **kw)))

    def muxed(self, pgs=None):
        """Subtitle tracks the mux of the film as it is now would write; saves film.json like the mux."""
        cfg = config.read_film(self.d)
        a = types.SimpleNamespace(no_ask=True, pgs=pgs, title="")
        with contextlib.redirect_stdout(io.StringIO()):
            _args, _na, ns, changed = mux._mux_args(cfg, self.d, a, self.d / "v.264", None, [], META, self.out)
        if changed:
            config.save_film(cfg, self.d)
        return ns

    def test_a_new_film_still_discovers(self):
        self.assertEqual(self.muxed(), 1)

    def test_an_explicit_removal_sticks(self):
        for label, kw in (("all", {"all": True}), ("one by one", {"index": [0]})):
            with self.subTest(label):
                self.call(subs.cmd_subs_discover)
                self.assertEqual(len(config.read_film(self.d)["subs"]), 1)
                self.call(subs.cmd_subs_remove, **kw)
                self.assertEqual((self.muxed(), self.muxed()), (0, 0))
                cfg = config.read_film(self.d)
                self.assertEqual((cfg["subs"], cfg["subs_removed"]), ([], True))

    @unittest.skipUnless(paths.FFMPEG.is_file() and paths.MKVMERGE.is_file(), "needs ffmpeg and mkvmerge")
    def test_the_trial_mux_and_the_state_agree_with_the_mux(self):
        self.call(subs.cmd_subs_discover)
        self.call(subs.cmd_subs_remove, all=True)
        cfg = config.read_film(self.d)
        seen = []
        with mock.patch.object(mux, "run_mux_progress", side_effect=lambda args: seen.extend(map(str, args)) or (2, "")):
            mux.trial_mux(cfg, self.d)
        self.assertTrue(seen)
        self.assertFalse([x for x in seen if x.endswith(".srt") or x == "--subtitle-tracks"])
        self.muxed()
        mux.write_mux_manifest(cfg, self.d)
        self.assertIs(mux.final_freshness(config.read_film(self.d), self.d)["mux_stale"], False)

    def test_importing_or_discovering_again_ends_it(self):
        for fn in (subs.cmd_subs_discover, subs.cmd_subs_source):
            with self.subTest(fn.__name__):
                self.call(subs.cmd_subs_discover)
                self.call(subs.cmd_subs_remove, all=True)
                self.call(fn)
                self.assertNotIn("subs_removed", config.read_film(self.d))
                self.assertGreaterEqual(self.muxed(), 1)

    def test_mux_pgs_asks_for_the_tracks_of_the_source(self):
        self.call(subs.cmd_subs_discover)
        self.call(subs.cmd_subs_remove, all=True)
        (self.d / "subs" / "film.eng.srt").unlink()
        self.assertEqual(self.muxed(pgs=True), 2)
        self.assertNotIn("subs_removed", config.read_film(self.d))

    def test_an_origin_outlives_reading_the_folder_and_needs_no_new_mux(self):
        self.call(subs.cmd_subs_discover)
        before = mux.mux_build_key(config.read_film(self.d), self.d)
        self.call(subs.cmd_subs_set, index=0, set=["origin=subs.ro"])
        self.assertEqual(mux.mux_build_key(config.read_film(self.d), self.d), before)
        self.call(subs.cmd_subs_discover)
        self.assertEqual(config.read_film(self.d)["subs"][0]["origin"], "subs.ro")
        self.call(subs.cmd_subs_set, index=0, set=["origin="])
        self.assertNotIn("origin", config.read_film(self.d)["subs"][0])


@unittest.skipUnless(paths.MKVMERGE.is_file(), "needs mkvmerge")
class HearingImpaired(unittest.TestCase):
    def test_an_sdh_track_gets_the_flag_from_a_file_and_from_the_source(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            srt = d / "a.srt"
            srt.write_text("1\n00:00:01,000 --> 00:00:02,000\nHi\n", encoding="utf-8")
            source, out = d / "src.mkv", d / "out.mkv"
            subprocess.run([str(paths.MKVMERGE), "-q", "-o", str(source)] + [str(srt)] * 3, check=True)      # 0 stands in for the picture
            rows = [{"file": "a.srt", "lang": "eng", "name": "English"}, {"file": "a.srt", "lang": "eng", "name": "English SDH"},
                    {"src_id": 1, "lang": "fre", "name": "French (SDH)"}, {"src_id": 2, "lang": "fre", "name": "French"}]
            cfg = {"name": NAME, "codec": "x264", "source": str(source), "chapters": False, "video": {}, "info": {"fps": "24"}, "subs": rows}
            args = mux._mux_args(cfg, d, types.SimpleNamespace(no_ask=True, pgs=None, title=""), srt, None, [], [], out)[0]
            # the text file stands in for the picture: leave out what only a picture has
            start = args.index("--default-duration")
            args = args[:start] + args[args.index(str(srt), start) + 1:]
            cut = args.index("--track-order")
            r = subprocess.run([str(paths.MKVMERGE), "-q"] + args[:cut] + args[cut + 2:], capture_output=True, text=True)
            self.assertLess(r.returncode, 2, r.stdout)
            tracks = json.loads(subprocess.run([str(paths.MKVMERGE), "-J", str(out)], capture_output=True, text=True, encoding="utf-8").stdout)["tracks"]
            self.assertEqual({t["properties"]["track_name"]: bool(t["properties"].get("flag_hearing_impaired")) for t in tracks},
                             {"English": False, "English SDH": True, "French (SDH)": True, "French": False})


if __name__ == "__main__":
    unittest.main()
