"""Encoder parameter blocks per source type, and which finished encode can be resumed or muxed."""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import config, encoder  # noqa: E402
from engine.config import MASTER_DISPLAY, video_build_key  # noqa: E402

P3_1000 = "G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1)"


def film(codec="x265", tier="transparent", **video):
    v = {"crop": [0, 0, 42, 42], "width": 1920, "height": 1038, "crf": 19.0, "rc": "crf", "preset": "veryslow",
         "hdr": True, "dv": False, "bake": False, "max_cll": "559,367", "master_display": P3_1000, "x265_extra": ""}
    v.update(video)
    return {"name": "Film.2020.1080p.UHD.BluRay.HDR10.FLAC1.0.x265-Clear", "codec": codec, "tier": tier,
            "source": "S:/src.mkv", "video": v,
            "info": {"width": 3840, "height": 2160, "fps": "24000/1001", "frames": 1000}}


def value(args, flag):
    return args[args.index(flag) + 1]


class ExtraFlags(unittest.TestCase):
    def test_quotes_around_a_value_do_not_reach_the_encoder(self):
        for text in ('--zones "0,100,b=0.7/200,300,q=12"', "--zones '0,100,b=0.7/200,300,q=12'", "--zones 0,100,b=0.7/200,300,q=12"):
            self.assertEqual(encoder.extra_args(text), ["--zones", "0,100,b=0.7/200,300,q=12"])
        self.assertEqual(encoder.extra_args('--zones="0,9,b=2" --no-sao'), ["--zones=0,9,b=2", "--no-sao"])
        self.assertEqual(encoder.extra_args(None), [])
        cfg = film(codec="x264", hdr=False, x265_extra='--zones "0,100,b=0.7"')
        self.assertEqual(value(encoder.x264_block(cfg, 18, "slow"), "--zones"), "0,100,b=0.7")

    def test_a_sample_gets_no_zones(self):
        self.assertEqual(encoder.without_zones('--no-sao --zones "0,100,b=0.7" --subme 11'), "--no-sao --subme 11")
        self.assertEqual(encoder.without_zones("--zones=0,100,b=0.7"), "")


class Version(unittest.TestCase):
    def test_a_log_and_the_program_say_the_same(self):
        for log, said, want in (
                ("x264 [INFO]: AVC Encoder x264 core 165 r3223+44-518da5b [Mod by Patman]", "x264 0.165.3223+44-518da5b [Mod by Patman]", "3223+44"),
                ("x265 [INFO]: HEVC encoder version 4.3+22+73-1e85ca6eb [Mod by Patman]", "x265 [info]: HEVC encoder version 4.3+22+73-1e85ca6eb", "4.3+22+73")):
            self.assertEqual((encoder.encoder_version(log), encoder.encoder_version(said)), (want, want))
        self.assertEqual(encoder.encoder_version("nothing"), "")


class BuildKey(unittest.TestCase):
    def test_what_does_not_change_the_picture_does_not_ask_for_a_new_encode(self):
        cfg = film(bitrate=11950, crop_from="auto", indexer="ffms2", max_cll_from="source")
        key = video_build_key(cfg)
        for change in (dict(crop_from="manual"), dict(bitrate=9000), dict(indexer=None), dict(max_cll_from="measured")):
            with self.subTest(change):
                self.assertTrue(config.same_build(key, dict(cfg, video=dict(cfg["video"], **change))))
        self.assertTrue(config.same_build(key, dict(cfg, source="T:\\other\\src.mkv")))
        for change in (dict(crop=[0, 0, 44, 44]), dict(crf=18.0), dict(max_cll="1,1"), dict(x265_extra="--subme 7")):
            with self.subTest(change):
                self.assertFalse(config.same_build(key, dict(cfg, video=dict(cfg["video"], **change))))
        two = dict(cfg, video=dict(cfg["video"], rc="2pass"))
        self.assertTrue(config.same_build(video_build_key(two), dict(two, video=dict(two["video"], crf=12.0))))
        self.assertFalse(config.same_build(video_build_key(two), dict(two, video=dict(two["video"], bitrate=1))))

    def test_an_encode_of_an_older_version_is_still_the_encode(self):
        cfg = film(crop_from="auto")
        self.assertTrue(config.same_build(video_build_key(cfg, version=1), cfg))
        self.assertFalse(config.same_build(None, cfg))


class X265Parameters(unittest.TestCase):
    def block(self, cfg, **kw):
        return encoder.x265_block(cfg, 19, "veryslow", **kw)

    def assert_common(self, a):
        self.assertEqual(value(a, "--output-depth"), "10")
        self.assertEqual(value(a, "--profile"), "main10")
        self.assertEqual((value(a, "--level-idc"), "--high-tier" in a), ("5.1", True))
        # High tier level 5.1 allows 160000 kb/s; the VBV must not promise more
        self.assertEqual((value(a, "--vbv-maxrate"), value(a, "--vbv-bufsize")), ("160000", "160000"))
        self.assertEqual(value(a, "--range"), "limited")
        for flag in ("--repeat-headers", "--hrd", "--aud", "--no-open-gop"):
            self.assertIn(flag, a)

    def assert_pq(self, a):
        self.assertEqual([value(a, x) for x in ("--colorprim", "--transfer", "--colormatrix")],
                         ["bt2020", "smpte2084", "bt2020nc"])
        self.assertIn("--hdr10", a)
        self.assertIn("--hdr10-opt", a)

    def test_uhd_hdr10(self):
        a = self.block(film())
        self.assert_common(a)
        self.assert_pq(a)
        self.assertEqual(value(a, "--master-display"), P3_1000)
        self.assertEqual(value(a, "--max-cll"), "559,367")
        self.assertNotIn("--dolby-vision-rpu", a)

    def test_hdr10plus_is_injected_later_not_by_x265(self):
        cfg = film()
        cfg["info"]["hdr10plus"] = True
        a = self.block(cfg)
        self.assert_pq(a)
        self.assertFalse([x for x in a if "dhdr10" in x])       # this x265 build has no HDR10+ support

    def test_dolby_vision_p8_and_p7_mel_carry_the_rpu(self):
        a = self.block(film(dv=True), dv_rpu=Path("X:/f/p81.rpu"))
        self.assert_common(a)
        self.assert_pq(a)
        self.assertEqual(value(a, "--dolby-vision-profile"), "8.1")
        self.assertEqual(value(a, "--dolby-vision-rpu"), str(Path("X:/f/p81.rpu")))

    def test_p7_fel_bake_encodes_plain_hdr10_and_gets_the_rpu_after(self):
        a = self.block(film(dv=True, bake=True))
        self.assert_pq(a)
        self.assertNotIn("--dolby-vision-rpu", a)
        self.assertNotIn("--dolby-vision-profile", a)

    def test_1080p_sdr(self):
        a = self.block(film(hdr=False, width=1920, height=1080, crop=[0, 0, 0, 0]))
        self.assert_common(a)
        self.assertEqual([value(a, x) for x in ("--colorprim", "--transfer", "--colormatrix", "--chromaloc")],
                         ["bt709", "bt709", "bt709", "0"])
        for flag in ("--master-display", "--max-cll", "--hdr10", "--hdr10-opt"):
            self.assertNotIn(flag, a)

    def test_chroma_location_is_the_one_of_the_clip(self):
        # a UHD source with left-sited chroma was flagged top-left (2)
        self.assertEqual(value(self.block(film(), chromaloc=0), "--chromaloc"), "0")
        self.assertEqual(value(self.block(film(), chromaloc=2), "--chromaloc"), "2")
        self.assertEqual(value(self.block(film()), "--chromaloc"), "2")

    def test_a_missing_master_display_is_made_up_only_for_dolby_vision(self):
        self.assertNotIn("--master-display", self.block(film(master_display="")))
        self.assertEqual(value(self.block(film(master_display="", dv=True)), "--master-display"), MASTER_DISPLAY)


class FinishedEncode(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)

    def finish(self, cfg, name="video.hevc", kbps=8.0, **state):
        """A finished encode of 1000 frames; at 8 kb/s it is about 41.7 kB."""
        stats = {"frames": 1000, "fps": 20.0, "kbps": kbps, "b_qp": 20.0, "rc": "crf"}
        st = {"codec": cfg["codec"], "rc": "crf", "crf": 19.0, "bitrate": None, "preset": "veryslow", "limit": None,
              "started": "2026-12-22 10:00", "finished": "2026-12-22 12:00", "stats": stats,
              "build_key": video_build_key(cfg), "output": name, "frames": 1000, "error": None}
        st.update(state)
        (self.d / "encode.json").write_text(json.dumps(st), encoding="utf-8")
        size = int(kbps * 1000 / 8 * 1000 * 1001 / 24000)
        (self.d / name).write_bytes(b"\0" * size)
        return size

    def resume(self, cfg, **kw):
        return encoder.encode_can_resume(cfg, self.d, **kw)

    def test_a_finished_encode_with_the_same_settings_is_reused(self):
        cfg = film()
        self.finish(cfg)
        r = self.resume(cfg)
        self.assertTrue(r)
        self.assertEqual((r["stage"], r["file"].name, r["frames"]), ("done", "video.hevc", 1000))

    def test_state_files_from_before_the_output_field(self):
        cfg = film()
        self.finish(cfg)
        st = json.loads((self.d / "encode.json").read_text())
        for key in ("output", "frames", "error"):
            del st[key]
        (self.d / "encode.json").write_text(json.dumps(st))
        self.assertTrue(self.resume(cfg))

    def test_reasons_to_encode_again(self):
        def changed(cfg):
            cfg["video"]["tune"] = {"aq-strength": 0.7}

        def drop(name):
            return lambda cfg: (self.d / name).unlink()

        def truncate(cfg):
            p = self.d / "video.hevc"
            p.write_bytes(p.read_bytes()[:-9000])

        for label, state, change, kw in [
            ("settings changed", {}, changed, {}),
            ("another CRF on the command line", {}, None, {"crf": 20}),
            ("another preset on the command line", {}, None, {"preset": "slow"}),
            ("2-pass on the command line", {}, None, {"bitrate": 9000}),
            ("encoded with --crf other than film.json", {"crf": 17.0}, None, {}),
            ("not finished", {"finished": None}, None, {}),
            ("a --limit run", {"limit": 240}, None, {}),
            ("frame mismatch", {"error": "processed 900 of 1000"}, None, {}),
            ("fewer frames than measured", {"frames": 1200}, None, {}),
            ("no build key", {"build_key": None}, None, {}),
            ("stream missing", {}, drop("video.hevc"), {}),
            ("stream truncated", {}, truncate, {}),
        ]:
            with self.subTest(label):
                cfg = film()
                self.finish(cfg, **state)
                if change:
                    change(cfg)
                self.assertFalse(self.resume(cfg, **kw))

    def test_no_encode_at_all(self):
        self.assertFalse(self.resume(film()))

    def test_a_bake_whose_rpu_injection_failed_resumes_there(self):
        cfg = film(dv=True, bake=True)
        self.finish(cfg, "out.hevc", output=None, encoded="out.hevc")
        r = self.resume(cfg)
        self.assertEqual((r["stage"], r["file"].name), ("inject", "out.hevc"))

    def test_turning_the_bake_off_needs_a_new_encode(self):
        cfg = film(dv=True, bake=True)
        self.finish(cfg, "video_dv.hevc")
        self.assertTrue(self.resume(cfg))
        self.assertFalse(self.resume(cfg, no_bake=True))

    def test_mux_takes_the_stream_of_the_last_encode(self):
        cfg = film()
        (self.d / "video_dv.hevc").write_bytes(b"old bake")
        self.finish(cfg, "video.hevc")
        self.assertEqual(encoder.encoded_stream(cfg, self.d).name, "video.hevc")     # was the stale video_dv.hevc

    def test_without_a_recorded_name_the_newest_stream_wins(self):
        import os
        cfg = film()
        for name, age in (("video_dv.hevc", 5000), ("video.hevc", 10)):
            p = self.d / name
            p.write_bytes(b"x")
            os.utime(p, (p.stat().st_mtime - age,) * 2)
        self.assertEqual(encoder.encoded_stream(cfg, self.d).name, "video.hevc")
        os.utime(self.d / "video.hevc", (1, 1))
        self.assertEqual(encoder.encoded_stream(cfg, self.d).name, "video_dv.hevc")

    def test_mux_refuses_an_encode_that_did_not_finish(self):
        for state, text in (({"finished": None}, "did not finish"), ({"error": "900 of 1000 frames"}, "900 of 1000"),
                            ({"output": None, "encoded": "out.hevc"}, "film encode")):
            with self.subTest(text):
                self.finish(film(), **state)
                out = io.StringIO()
                with contextlib.redirect_stdout(out), self.assertRaises(SystemExit):
                    encoder.encoded_stream(film(), self.d)
                self.assertIn(text, out.getvalue())

    def test_a_frame_mismatch_keeps_the_stream_and_fails(self):
        cfg = film()
        out = self.d / "video.hevc"
        out.write_bytes(b"fifteen hours of work")
        (self.d / "x265.log").write_text("encoded 990 frames in 10.0s (99.00 fps), 8.00 kb/s, Avg QP:20.00\n")
        text = io.StringIO()
        with contextlib.redirect_stdout(text), self.assertRaises(SystemExit):
            encoder.finish_encode(cfg, self.d, out, self.d / "x265.log", expected=1000)
        self.assertTrue(out.is_file())
        self.assertIn("990", text.getvalue())
        self.assertIn("--force", text.getvalue())
        st = json.loads((self.d / "encode.json").read_text())
        self.assertIn("990", st["error"])
        self.assertFalse(self.resume(cfg))

    def test_a_good_encode_is_recorded(self):
        cfg = film()
        out = self.d / "video.hevc"
        out.write_bytes(b"\0" * 41_800)
        (self.d / "x265.log").write_text("encoded 1000 frames in 10.0s (99.00 fps), 8.00 kb/s, Avg QP:20.00\n")
        encoder.write_encode_state(self.d, rc="crf", crf=19.0, preset="veryslow", limit=None, error="old")
        encoder.finish_encode(cfg, self.d, out, self.d / "x265.log", expected=1000)
        st = json.loads((self.d / "encode.json").read_text())
        self.assertEqual((st["output"], st["frames"], st["error"], st["build_key"]),
                         ("video.hevc", 1000, None, video_build_key(cfg)))
        self.assertTrue(self.resume(cfg))


if __name__ == "__main__":
    unittest.main()
