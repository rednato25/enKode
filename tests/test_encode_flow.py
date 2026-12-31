"""film check and film encode: refusals, resume, frame counts, disk space and the audio/mux chain."""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import config, encoder, hdr, paths, workflow  # noqa: E402

GB = 2 ** 30
NO_COLOURS = {"primaries": "", "transfer": "", "matrix": "", "chroma": "", "master_display": "", "max_cll": ""}


class Flow(unittest.TestCase):
    """A film folder where the encoder, dovi_tool and the child commands are replaced by recorders."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name) / "film"
        self.d.mkdir()
        self.src = Path(tmp.name) / "src.mkv"
        self.src.write_bytes(b"s" * 1000)
        self.clip = {"frames": 1000, "width": 1920, "height": 1038, "format": "YUV420P10", "chromaloc": 2}
        self.rpu_count, self.encoded, self.colours = 1000, 1000, dict(NO_COLOURS)
        self.encodes, self.children, self.child_rc = [], [], {}
        self.free = 900 * GB
        self.trial = (None, [])
        for target, name, new in [
            (workflow, "clip_info", lambda script, on_index=None: dict(self.clip)),
            (workflow, "encode_rc", self.fake_encode),
            (workflow, "trial_mux", lambda cfg, d: self.trial),
            (workflow, "start_notify", lambda d: None),
            (workflow, "aq_problems", lambda cfg: []),
            (workflow, "static_hdr", lambda src: self.colours),
            (hdr, "static_hdr", lambda src: self.colours),
            (workflow, "rpu_frames", lambda rpu: self.rpu_count),
            (workflow, "extract_layers", self.fake_layers),
            (hdr, "pipe_source", lambda src, args, outs, *a, **k: [q.write_bytes(b"r" * 5000) for q in outs]),
            (hdr, "run", self.fake_dovi),
            (workflow, "measure_cll", lambda *a, **k: None),
            (workflow, "refresh_max_cll", lambda *a, **k: None),
            (workflow.shutil, "disk_usage", lambda p: types.SimpleNamespace(free=self.free)),
            (workflow.subprocess, "run", self.fake_child),
        ]:
            p = mock.patch.object(target, name, new)
            p.start()
            self.addCleanup(p.stop)

    def film(self, codec="x265", info=None, **video):
        v = {"crop": [0, 0, 42, 42], "width": 1920, "height": 1038, "crf": 19.0, "rc": "crf", "preset": "veryslow",
             "hdr": codec == "x265", "dv": False, "bake": False, "max_cll": "559,367", "max_cll_from": "measured",
             "master_display": "G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1)",
             "cll_mode": "off", "x265_extra": "", "filters": {}}
        v.update(video)
        i = {"width": 3840, "height": 2160, "fps": "24000/1001", "frames": 1000, "dv_profile": None, "dv_el": None}
        i.update(info or {})
        cfg = {"name": "Film.2020.1080p.UHD.BluRay.HDR10.FLAC1.0.%s-Clear" % codec, "codec": codec,
               "tier": "transparent", "source": str(self.src), "video": v, "info": i, "audio": [], "subs": []}
        config.save_film(cfg, self.d)
        return cfg

    def fake_encode(self, cfg, vpy, out, log, crf, preset, rcs, **kw):
        self.encodes.append(types.SimpleNamespace(script=Path(vpy).read_text(encoding="utf-8"), out=out.name, crf=crf, kw=kw))
        out.write_bytes(b"v" * 41_800)
        log.write_text("encoded %d frames in 10.0s (99.00 fps), 8.00 kb/s, Avg QP:20.00\n" % self.encoded)
        return True

    def fake_layers(self, cfg, d, frames):
        (d / "el.hevc").write_bytes(b"e" * 5000)
        (d / "full.rpu").write_bytes(b"r" * 5000)

    def fake_dovi(self, cmd, **kw):
        cmd = [str(x) for x in cmd]
        if "export" in cmd:       # Level 5 of the RPU
            Path(cmd[-1].partition("=")[2]).write_text('{"active_area": {"presets": [], "edits": {}}}')
            return types.SimpleNamespace(returncode=0, stdout="", stderr="")
        out = Path(cmd[cmd.index("-o") + 1])
        out.write_bytes(b"d" * 60_000)
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")

    def fake_child(self, cmd, **kw):
        step = cmd[2]
        self.children.append(step)
        return types.SimpleNamespace(returncode=self.child_rc.get(step, 0))

    def encode(self, **kw):
        args = dict(dir=str(self.d), crf=None, bitrate=None, preset=None, limit=None, no_bake=False, keep=False,
                    no_mux=False, measure_cll=False, force=False)
        args.update(kw)
        out, code = io.StringIO(), 0
        with contextlib.redirect_stdout(out):
            try:
                workflow.cmd_encode(types.SimpleNamespace(**args))
            except SystemExit as exc:
                code = exc.code
        self.out = out.getvalue()
        return code

    def state(self):
        return json.loads((self.d / "encode.json").read_text(encoding="utf-8"))

    def check(self, cfg):
        with contextlib.redirect_stdout(io.StringIO()):
            return workflow.film_check(cfg, self.d)


class Encode(Flow):
    def test_a_mux_that_would_fail_stops_the_encode_before_it_starts(self):
        self.film()
        self.trial = ("'fr-acc' is not a valid language tag", [])
        self.assertEqual(self.encode(), 1)
        self.assertIn("the mux would fail after the encode: 'fr-acc'", self.out)
        self.assertEqual((self.encodes, self.children), ([], []))
        self.trial = (None, ["mkvmerge: something odd"])
        self.assertEqual(self.encode(), 0)
        self.assertIn("WARNING: mkvmerge: something odd", self.out)

    def test_a_short_or_video_only_encode_needs_no_trial(self):
        self.film()
        self.trial = ("no", [])
        self.assertEqual(self.encode(no_mux=True), 0)

    def test_a_normal_encode_then_audio_then_mux(self):
        self.film()
        self.assertEqual(self.encode(), 0, )
        self.assertEqual(len(self.encodes), 1)
        self.assertEqual(self.children, ["audio", "mux"])
        self.assertEqual(self.state()["output"], "video.hevc")

    def test_a_retry_after_an_audio_failure_does_not_encode_again(self):
        self.film()
        self.child_rc["audio"] = 1
        self.assertEqual(self.encode(), 1)
        self.assertEqual(self.children, ["audio"])          # muxing without the audio would only add a second error
        self.assertIn("continues from here", self.out)
        self.child_rc.clear()
        self.assertEqual(self.encode(), 0)
        self.assertEqual(len(self.encodes), 1)
        self.assertEqual(self.children, ["audio", "audio", "mux"])
        self.assertIn("already encoded", self.out)

    def test_force_and_changed_settings_encode_again(self):
        cfg = self.film()
        self.encode()
        self.encode(force=True)
        self.assertEqual(len(self.encodes), 2)
        cfg["video"]["tune"] = {"aq-strength": 0.7}
        config.save_film(cfg, self.d)
        self.encode()
        self.assertEqual(len(self.encodes), 3)

    def test_the_mux_exit_code_is_passed_on(self):
        self.film()
        self.child_rc["mux"] = 3
        self.assertEqual(self.encode(), 3)

    def test_a_film_json_edit_reaches_the_encoder(self):
        from engine import vpy
        cfg = self.film()
        vpy.write_vpy(cfg, self.d)
        cfg["video"].update(crop=[0, 0, 280, 280], height=800)
        config.save_film(cfg, self.d)
        self.encode()
        self.assertIn("0, 0, 280, 280", self.encodes[0].script)

    def test_a_script_that_does_not_run_stops_before_the_encoder(self):
        self.film()
        self.clip = {"error": "NameError: name 'awf' is not defined"}
        self.assertEqual(self.encode(), 1)
        self.assertEqual(self.encodes, [])
        self.assertIn("awf", self.out)

    def test_the_measured_frame_count_replaces_the_container_estimate(self):
        self.film(info={"frames": 162737})
        self.assertEqual(self.encode(), 0)
        self.assertEqual(config.read_film(self.d)["info"]["frames"], 1000)
        self.assertEqual(self.encodes[0].kw["total"], 1000)

    def test_the_chroma_location_of_the_clip_reaches_x265(self):
        self.clip["chromaloc"] = 0
        self.film()
        self.encode()
        self.assertEqual(self.encodes[0].kw["chromaloc"], 0)

    def test_a_limited_run_is_not_resumed(self):
        self.film()
        self.encoded = 240
        self.assertEqual(self.encode(limit=240), 0)
        self.encoded = 1000
        self.encode()
        self.assertEqual(len(self.encodes), 2)


class DolbyVision(Flow):
    def test_simple_path_checks_the_rpu_before_encoding(self):
        self.film(dv=True, info={"dv_profile": 8})
        self.rpu_count = 998
        self.assertEqual(self.encode(), 1)
        self.assertEqual(self.encodes, [])
        self.assertIn("998", self.out)

    def test_simple_path_gives_the_rpu_to_x265(self):
        self.film(dv=True, info={"dv_profile": 7, "dv_el": "MEL"})
        self.assertEqual(self.encode(), 0, )
        self.assertEqual(self.encodes[0].kw["dv_rpu"].name, "p81.rpu")

    def test_bake(self):
        self.film(dv=True, bake=True, info={"dv_profile": 7, "dv_el": "FEL"})
        with mock.patch.object(workflow, "bake_method", return_value="map"):
            self.assertEqual(self.encode(), 0)
        self.assertEqual(self.encodes[0].out, "out.hevc")
        self.assertIsNone(self.encodes[0].kw["dv_rpu"])
        self.assertEqual(self.state()["output"], "video_dv.hevc")
        self.assertTrue((self.d / "video_dv.hevc").is_file())
        # the layer stays: the comparison with the baked source would read the whole source for it again
        self.assertEqual(sorted(q.name for q in self.d.glob("*.hevc")), ["el.hevc", "video_dv.hevc"])
        self.assertTrue((self.d / "rpu_source.bin").is_file())

    def test_a_bake_with_a_frame_mismatch_is_kept(self):
        self.film(dv=True, bake=True, info={"dv_profile": 7, "dv_el": "FEL"})
        self.encoded = 990
        self.assertEqual(self.encode(), 1)
        self.assertTrue((self.d / "out.hevc").is_file())        # hours of work used to be deleted here
        self.assertTrue((self.d / "el.hevc").is_file())
        self.assertFalse((self.d / "video_dv.hevc").exists())
        self.assertEqual(self.children, [])

    def test_a_level6_problem_does_not_stop_a_finished_bake(self):
        self.film(dv=True, bake=True, info={"dv_profile": 7, "dv_el": "FEL"})
        good = self.fake_dovi

        def no_editor(cmd, **kw):
            if "level6" in " ".join(str(x) for x in cmd):
                return types.SimpleNamespace(returncode=1, stdout="", stderr="bad json")
            return good(cmd, **kw)
        with mock.patch.object(hdr, "run", no_editor):
            self.assertEqual(self.encode(), 0)
        self.assertRegex(self.out, "(?i)warning: couldn't set Level 6")
        self.assertTrue((self.d / "video_dv.hevc").is_file())

    def test_a_failed_injection_resumes_without_encoding(self):
        self.film(dv=True, bake=True, info={"dv_profile": 7, "dv_el": "FEL"})
        good = self.fake_dovi

        def disk_full(cmd, **kw):
            if "inject-rpu" in [str(x) for x in cmd]:
                return types.SimpleNamespace(returncode=1, stdout="", stderr="disk full")
            return good(cmd, **kw)
        with mock.patch.object(hdr, "run", disk_full):
            self.assertEqual(self.encode(), 1)
        self.assertTrue((self.d / "out.hevc").is_file())
        self.assertEqual(self.encode(), 0)
        self.assertEqual(len(self.encodes), 1)
        self.assertEqual(self.state()["output"], "video_dv.hevc")


class Check(Flow):
    def errors(self, cfg):
        return "\n".join(self.check(cfg)[0])

    def warnings(self, cfg):
        return "\n".join(self.check(cfg)[1])

    def test_profile_5_is_refused_with_the_reason(self):
        cfg = self.film(dv=True, info={"dv_profile": 5})
        self.assertRegex(self.errors(cfg), r"profile 5 .*green/purple")
        self.assertEqual(self.encode(), 1)
        self.assertEqual(self.encodes, [])

    def test_hlg_and_bt2020_sdr_are_refused(self):
        self.colours["transfer"] = "arib-std-b67"
        self.assertIn("HLG", self.errors(self.film(hdr=False)))
        self.colours.update(transfer="bt2020-10", primaries="bt2020")
        self.assertIn("BT.2020", self.errors(self.film(hdr=False)))
        self.colours.update(transfer="bt709", primaries="bt709")
        self.assertIn("transfer is bt709", self.errors(self.film()))

    def test_supported_sources_pass(self):
        cases = {
            "HDR10": (self.film(), "smpte2084"),
            "HDR10+": (self.film(info={"hdr10plus": True}), "smpte2084"),
            "P8.1": (self.film(dv=True, info={"dv_profile": 8}), "smpte2084"),
            "P7 MEL": (self.film(dv=True, info={"dv_profile": 7, "dv_el": "MEL"}), "smpte2084"),
            "P7 FEL": (self.film(dv=True, bake=True, info={"dv_profile": 7, "dv_el": "FEL"}), "smpte2084"),
            "1080p SDR x265": (self.film(hdr=False, width=1920, height=1080, crop=[0, 0, 0, 0],
                                         info={"width": 1920, "height": 1080}), "bt709"),
        }
        for label, (cfg, transfer) in cases.items():
            with self.subTest(label):
                self.colours["transfer"] = transfer
                errs, warns = self.check(cfg)
                self.assertEqual(errs, [])
                self.assertFalse([w for w in warns if "width/height" in w], warns)

    def test_halved_1080p_film_is_reported(self):
        cfg = self.film(hdr=False, width=960, height=540, crop=[0, 0, 0, 0], info={"width": 1920, "height": 1080})
        self.assertIn("would give 1920x1080", self.warnings(cfg))

    def test_x264_level_41(self):
        cfg = self.film("x264", hdr=False, width=3840, height=2160, crop=[0, 0, 0, 0])
        self.assertIn("level 4.1", self.errors(cfg))
        cfg = self.film("x264", hdr=False, width=1920, height=1080, crop=[0, 0, 0, 0], info={"width": 1920, "height": 1080})
        self.assertNotIn("level 4.1", self.errors(cfg))

    def test_a_crop_that_is_not_the_dolby_vision_active_area(self):
        l5 = {"left": 0, "right": 0, "top": 280, "bottom": 280}
        self.assertIn("active area", self.warnings(self.film(dv=True, info={"dv_profile": 8, "l5": l5})))
        ok = {"left": 0, "right": 0, "top": 42, "bottom": 42}
        self.assertNotIn("active area", self.warnings(self.film(dv=True, info={"dv_profile": 8, "l5": ok})))


    def test_what_the_trackers_refuse(self):
        self.assertIn("only x264", self.errors(self.film(width=1280, height=690, crop=[0, 0, 44, 44])))
        self.assertIn("not square", self.errors(self.film(info={"sar": "4:3"})))
        self.assertIn("drift", self.errors(self.film(info={"frames": 172000, "frames_counted": True, "video_seconds": 7000.0})))
        self.assertIn("SDR film with x265", self.warnings(self.film(hdr=False)))
        cfg = self.film()
        cfg.update(audio=[{"track": 0, "lang": "fre", "engine": "copy", "src": "DD", "channels": 2, "default": True}],
                   subs=[{"file": "a", "lang": "dan", "name": "Danish", "default": True}, {"file": "b", "lang": "eng", "name": "English", "default": False}])
        self.assertIn("English subtitle is not Default", self.warnings(cfg))
        cfg["subs"][1].update(default=True, forced=True)
        text = self.warnings(cfg)
        self.assertIn("2 subtitles are Default (Danish, English)", text)
        self.assertIn("Forced and Default", text)


    def test_an_encoder_updated_after_the_tests_is_said(self):
        cfg = self.film()
        (self.d / "tests").mkdir()
        (self.d / "tests" / "crf_18.log").write_text("x265 [INFO]: HEVC encoder version 4.2+10-abc\n")
        now = types.SimpleNamespace(stdout="", stderr="x265 [info]: HEVC encoder version 4.3+22+73-1e85ca6eb", returncode=0)
        with mock.patch.object(workflow.subprocess, "run", return_value=now):
            self.assertIn("4.2+10, now 4.3+22+73", workflow.encoder_changed(cfg, self.d)[0])
            (self.d / "tests" / "crf_18.log").write_text("x265 [INFO]: HEVC encoder version 4.3+22+73-1e85ca6eb\n")
            self.assertEqual(workflow.encoder_changed(cfg, self.d), [])

    def test_a_rate_from_the_command_line_is_kept_for_the_retry(self):
        self.film(crf=19.0)
        self.assertEqual(self.encode(crf="17.4"), 0)
        saved = config.read_film(self.d)
        self.assertEqual((saved["video"]["crf"], saved["video"]["rc"]), (17.4, "crf"))
        self.assertIsNotNone(encoder.encode_can_resume(saved, self.d))

    def test_quoted_zones_are_checked_as_the_encoder_gets_them(self):
        self.assertIn("start is after end", self.errors(self.film(x265_extra='--zones "9,2,b=0.7"')))
        self.assertNotIn("zone", self.errors(self.film(x265_extra='--zones="0,2,b=0.7/3,5,b=0.8"')))


class DiskSpace(Flow):
    HOUR = 3600 * 24000 // 1001

    def test_every_encode_is_checked_not_only_bakes(self):
        # 2 h at 20 Mb/s = 18 GB of video, twice (stream + mkv)
        cfg = self.film("x264", hdr=False, rc="2pass", bitrate=20000, info={"width": 1920, "height": 1080, "frames": 2 * self.HOUR})
        self.free = 20 * GB
        self.assertIn("not enough space", "\n".join(self.check(cfg)[0]))
        self.free = 60 * GB
        self.assertEqual(self.check(cfg)[0], [])

    def test_finished_work_is_not_counted_again(self):
        cfg = self.film("x264", hdr=False, rc="2pass", bitrate=20000, info={"width": 1920, "height": 1080, "frames": 2 * self.HOUR})
        cfg["audio"] = [{"track": 0, "engine": "deew", "bitrate": 1024, "file": "audio/01.ec3", "done": True}]
        whole = workflow.space_needed(cfg, self.d)
        done = self.d / "video.264"
        done.write_bytes(b"v" * 1_000_000)
        rest = workflow.space_needed(cfg, self.d, resume={"stage": "done", "file": done, "frames": 1})
        self.assertGreater(whole, 30 * GB)
        self.assertLess(rest, 2 * GB)

    def test_an_extracted_layer_is_not_counted_again(self):
        cfg = self.film(dv=True, bake=True, rc="2pass", bitrate=1, info={"dv_profile": 7, "dv_el": "FEL"})
        with mock.patch.object(workflow, "bake_method", return_value="map"), \
                mock.patch.object(workflow, "layer_files", return_value=[self.d / "el.hevc"]):
            self.src.write_bytes(b"s" * 4_000_000)
            before = workflow.space_needed(cfg, self.d)
            (self.d / "el.hevc").write_bytes(b"e" * 900_000)
            self.assertEqual(before - workflow.space_needed(cfg, self.d), 900_000)


if __name__ == "__main__":
    unittest.main()
