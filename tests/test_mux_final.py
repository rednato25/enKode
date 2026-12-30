"""film mux: planned audio, safe replacement of the final file, mkvmerge and verifier results."""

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

from engine import config, mux, paths  # noqa: E402

KEY_0_9_18 = "cf88dfefb7f997e9600d0d98a459bda91d6968e8"
KEY_0_9_26 = "604495bdfb6eba1ce1c1391c259c46794c3570b5"
NAME = "Film.2020.1080p.BluRay.DDP5.1.x264-Clear"


class Mux(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name) / NAME
        (self.d / "audio").mkdir(parents=True)
        self.final = self.d / (NAME + ".mkv")
        (self.d / "video.264").write_bytes(b"video")
        (self.d / "audio" / "01.ec3").write_bytes(b"audio")
        self.rc, self.log, self.verify_rc, self.frames = 0, "", 0, None
        self.args = None
        for name, new in (("run_mux_progress", self.mkvmerge), ("run_final_verify", self.verify),
                          ("source_mkv_meta", lambda p: ("", [])), ("hdr_plots", lambda c, d: []),
                          ("bitrate_plots", lambda c, d: []),
                          ("refresh_description", lambda d: None), ("hdr10plus_inject", lambda c, d, v: False),
                          ("muxed_frames", lambda p: self.frames), ("probe_chapters_count", lambda p: 0)):
            p = mock.patch.object(mux, name, new)
            p.start()
            self.addCleanup(p.stop)

    def save(self, *audio, **kw):
        cfg = {"name": NAME, "codec": "x264", "tier": "transparent", "source": str(self.d / "src.mkv"),
               "video": {"hdr": False}, "info": {"fps": "24000/1001", "frames": 1000}, "subs": [],
               "audio": list(audio) or [self.track(0)]}
        cfg.update(kw)
        config.save_film(cfg, self.d)
        return cfg

    @staticmethod
    def track(i, **kw):
        e = {"track": i, "engine": "deew", "src": "DTS-HD MA", "label": "5.1", "lang": "eng", "action": "DD+ 5.1 1024",
             "file": "audio/%02d.ec3" % (i + 1), "done": True, "default": i == 0}
        e.update(kw)
        return e

    def mkvmerge(self, args):
        self.args = [str(x) for x in args]
        out = Path(self.args[self.args.index("-o") + 1])
        self.target = out.name
        if self.rc < 2:
            out.write_bytes(b"new final")
        else:
            out.write_bytes(b"half")
        return self.rc, self.log

    def verify(self, cfg, d, out):
        self.assertEqual(out, self.final)
        return self.verify_rc, "", {"errors": self.verify_rc}

    def mux(self, **kw):
        a = dict(dir=str(self.d), title=None, clean=False, no_ask=True, pgs=None, no_verify=False, force_name=False,
                 allow_missing_audio=False)
        a.update(kw)
        out, code = io.StringIO(), 0
        with contextlib.redirect_stdout(out), mock.patch.dict("os.environ", {"FILM_NO_VERIFY": ""}):
            try:
                mux.cmd_mux(types.SimpleNamespace(**a))
            except SystemExit as exc:
                code = exc.code or 0
        self.out = out.getvalue()
        return code

    def test_success(self):
        self.save()
        self.assertEqual(self.mux(), 0, self.out)
        self.assertEqual(self.final.read_bytes(), b"new final")
        self.assertEqual(self.target, NAME + ".muxing.mkv")
        self.assertFalse(list(self.d.glob("*.muxing.mkv")))

    def test_an_added_track_gets_its_sync_offset_from_the_source_timestamps(self):
        self.save(self.track(0, added_from={"file": str(self.d / "other.mkv"), "track": 0, "name": "other", "delay_ms": 12314}))
        self.assertEqual(self.mux(), 0, self.out)
        sync = self.args.index("--sync")
        self.assertEqual(self.args[sync:sync + 2], ["--sync", "0:12314"])
        audio_file = self.args.index(str(self.d / "audio" / "01.ec3"))
        self.assertLess(sync, audio_file)

    def test_a_track_from_the_source_can_be_nudged_with_the_same_sync_option(self):
        self.save(self.track(0, delay_ms=200))
        self.assertEqual(self.mux(), 0, self.out)
        sync = self.args.index("--sync")
        self.assertEqual(self.args[sync:sync + 2], ["--sync", "0:200"])

    def test_a_track_added_before_delays_were_stored_gets_its_offset_at_mux(self):
        self.save(self.track(0, added_from={"file": str(self.d / "other.mkv"), "track": 0, "name": "other"}))
        (self.d / "other.mkv").write_bytes(b"other")
        with mock.patch("engine.audio.file_audio_delays", return_value=[12314]) as measure:
            self.assertEqual(self.mux(), 0, self.out)
        measure.assert_called_once()
        cfg = config.read_film(self.d)
        self.assertEqual(cfg["audio"][0]["added_from"]["delay_ms"], 12314)
        sync = self.args.index("--sync")
        self.assertEqual(self.args[sync:sync + 2], ["--sync", "0:12314"])

    def test_the_mux_key_changes_when_an_added_track_delay_changes(self):
        cfg = self.save(self.track(0, added_from={"file": str(self.d / "other.mkv"), "track": 0, "name": "other", "delay_ms": 0}))
        before = mux.mux_build_key(cfg, self.d)
        cfg["audio"][0]["added_from"]["delay_ms"] = 12314
        self.assertNotEqual(before, mux.mux_build_key(cfg, self.d))

    def stale(self, **manifest):
        """mux_stale of the film as it is now, after changes to mux.json."""
        if manifest:
            data = json.loads((self.d / "mux.json").read_text("utf-8"))
            data.update(manifest)
            (self.d / "mux.json").write_text(json.dumps({k: v for k, v in data.items() if v is not None}), encoding="utf-8")
        return mux.final_freshness(config.read_film(self.d), self.d)["mux_stale"]

    def edit(self, **fields):
        config.update_film(self.d, lambda c: c["audio"][0].update(fields))

    def test_other_conversion_settings_need_a_new_mux(self):
        # the converted file keeps its name, 01.ec3, whatever its bitrate
        added = {"file": str(self.d / "other.mkv"), "track": 0, "name": "other", "delay_ms": 0}
        for field, before, after in (("bitrate", 1024, 640), ("fmt", "ddp", "ddp-atmos"), ("downmix", "", "2"), ("layout", "", "4.0-quad"),
                                     ("extra", [], ["--ddp-mode", "bluray"]), ("added_from", added, dict(added, track=1))):
            with self.subTest(field):
                self.save(self.track(0, **{field: before}))
                self.assertEqual(self.mux(), 0, self.out)
                self.assertIs(self.stale(), False)
                self.edit(**{field: after})
                self.assertIs(self.stale(), True)

    def test_empty_and_missing_settings_are_the_same(self):
        self.save(self.track(0))
        self.assertEqual(self.mux(), 0, self.out)
        self.edit(downmix="", layout="", extra=[], delay_ms=0)
        self.assertIs(self.stale(), False)

    def test_an_old_manifest_is_compared_with_its_own_formula(self):
        # Keys of the film below, computed with enKode 0.9.18 (no delay_ms) and 0.9.26.
        cfg = self.save(self.track(0, bitrate=1024), source="S:/src.mkv", title="Film", chapters=False)
        old = {"0.9.18": KEY_0_9_18, "0.9.26": KEY_0_9_26}
        mux.write_mux_manifest(cfg, self.d)
        for version, key in old.items():
            with self.subTest(version):
                self.assertIs(self.stale(key=key, key_version=None), False)
                self.edit(mkv_name="Another name")
                self.assertIs(self.stale(), True)
                self.edit(mkv_name=None)
                self.edit(delay_ms=200)                 # that final has no delay
                self.assertIs(self.stale(), True)
                self.edit(delay_ms=None)
                self.assertIs(self.stale(), False)

    def test_audio_converted_after_an_old_mux_makes_it_stale(self):
        cfg = self.save(self.track(0, bitrate=1024), source="S:/src.mkv", title="Film", chapters=False)
        mux.write_mux_manifest(cfg, self.d)
        self.assertIs(self.stale(key=KEY_0_9_26, key_version=None, at="2020-01-01 00:00:00"), True)

    def test_bitrate_plots_run_after_a_successful_mux(self):
        self.save()
        calls = []
        with mock.patch.object(mux, "bitrate_plots", side_effect=lambda c, d: calls.append("bitrate") or [d / "plot_bitrate.png"]), \
             mock.patch.object(mux, "hdr_plots", side_effect=lambda c, d: calls.append("hdr") or []):
            self.assertEqual(self.mux(), 0, self.out)
        self.assertEqual(calls, ["bitrate", "hdr"])
        self.assertIn("plot: %s" % (self.d / "plot_bitrate.png"), self.out)

    def test_a_broken_plot_does_not_fail_the_final(self):
        self.save()
        with mock.patch.object(mux, "bitrate_plots", side_effect=OSError("ffprobe gone")):
            self.assertEqual(self.mux(), 0, self.out)
        self.assertEqual(self.final.read_bytes(), b"new final")
        self.assertIn("warning: bitrate plots not generated: ffprobe gone", self.out)

    def test_planned_audio_without_a_file_stops_the_mux(self):
        cases = {
            "never converted": self.track(1, file="", done=False),
            "file deleted": self.track(1),
            "settings changed": self.track(1, file="audio/01.ec3", done=False),
        }
        for label, second in cases.items():
            with self.subTest(label):
                self.args = None
                self.save(self.track(0), second)
                self.assertEqual(self.mux(), 1)
                self.assertIsNone(self.args)
                self.assertIn("[2] DTS-HD MA 5.1 eng", self.out)
                self.assertIn("film audio", self.out)
                self.assertFalse(self.final.exists())

    def test_a_manual_track_needs_a_file_or_a_decision(self):
        self.save(self.track(0), self.track(1, engine="manual", file="", done=False))
        self.assertEqual(self.mux(), 1)
        self.assertRegex(self.out, r"manual.*audio-set 1 .*engine=skip")
        self.save(self.track(0), self.track(1, engine="manual", file="audio/01.ec3", done=False))
        self.assertEqual(self.mux(), 0, self.out)

    def test_missing_audio_can_be_allowed(self):
        self.save(self.track(0), self.track(1, file="", done=False))
        self.assertEqual(self.mux(allow_missing_audio=True), 0, self.out)
        self.assertEqual(sum(1 for x in self.args if x.endswith(".ec3")), 1)
        self.assertIn("WARNING", self.out)

    def test_skipped_tracks_are_not_missing(self):
        self.save(self.track(0), self.track(1, engine="skip", file="", done=False))
        self.assertEqual(self.mux(), 0, self.out)

    def test_mkvmerge_warnings_do_not_stop(self):
        self.save()
        self.rc, self.log = 1, "#GUI#progress 50%\n#GUI#warning The timestamps jump.\nMultiplexing took 1 second."
        self.assertEqual(self.mux(), 0, self.out)
        self.assertIn("The timestamps jump.", self.out)
        self.assertNotIn("#GUI#", self.out)
        self.assertTrue(self.final.is_file())

    def test_a_failed_mux_keeps_the_old_final(self):
        self.save()
        self.final.write_bytes(b"old final")
        self.rc, self.log = 2, "#GUI#error The disk is full."
        self.assertEqual(self.mux(), 1)
        self.assertEqual(self.final.read_bytes(), b"old final")
        self.assertIn("The disk is full.", self.out)
        self.assertFalse(list(self.d.glob("*.muxing.mkv")))

    def test_a_locked_final_keeps_the_new_file(self):
        self.save()
        self.final.write_bytes(b"old final")
        with mock.patch.object(mux, "_retry_busy", side_effect=PermissionError("in use")):
            self.assertEqual(self.mux(), 1)
        self.assertEqual(self.final.read_bytes(), b"old final")
        self.assertTrue((self.d / (NAME + ".muxing.mkv")).is_file())
        self.assertIn(".muxing.mkv", self.out)

    def test_verifier_errors_are_the_exit_code_and_the_final_stays(self):
        self.save()
        self.verify_rc = 1
        self.assertEqual(self.mux(clean=True), 3)
        self.assertTrue(self.final.is_file())
        self.assertTrue((self.d / "video.264").is_file())       # nothing is cleaned after a bad verification

    def test_clean_only_after_a_clean_verification(self):
        self.save()
        self.assertEqual(self.mux(clean=True, no_verify=True), 0)
        self.assertTrue((self.d / "video.264").is_file())
        self.assertEqual(self.mux(clean=True), 0)
        self.assertFalse((self.d / "video.264").exists())
        self.assertFalse((self.d / "audio" / "01.ec3").exists())

    def test_clean_deletes_nothing_outside_the_film_folder(self):
        outside = self.d.parent / "master.flac"
        inside = self.d / "audio" / "02.ec3"
        for name in ("../master.flac", str(outside)):
            with self.subTest(name):
                outside.write_bytes(b"the only copy")
                inside.write_bytes(b"audio")
                (self.d / "video.264").write_bytes(b"video")
                self.save(self.track(0, engine="manual", file=name), self.track(1))
                self.assertEqual(self.mux(clean=True), 0, self.out)
                self.assertTrue(outside.is_file())
                self.assertFalse(inside.exists())
                self.assertIn("master.flac", self.out)

    def test_clean_keeps_a_source_that_lies_in_the_film_folder(self):
        source = self.d / "audio" / "src.mka"
        source.write_bytes(b"source")
        self.save(self.track(0, engine="manual", file="audio/src.mka"), source=str(source))
        self.assertEqual(self.mux(clean=True), 0, self.out)
        self.assertTrue(source.is_file())

    def test_the_video_has_the_language_of_the_main_audio(self):
        spoken, comment = dict(lang="jpn"), dict(lang="eng", commentary=True)
        for tracks, want in (((self.track(0, **spoken), self.track(1, file="audio/01.ec3", lang="eng")), "jpn"),
                             ((self.track(0, default=True, **comment), self.track(1, file="audio/01.ec3", default=False, **spoken)), "jpn"),
                             ((self.track(0, lang="eng", default=False), self.track(1, file="audio/01.ec3", default=True, **spoken)), "jpn"),
                             ((self.track(0, lang="und"),), "und"), ((self.track(0, lang=""),), "und"), ((self.track(0, **comment),), "und")):
            with self.subTest(tracks=tracks):
                self.save(*tracks)
                self.assertEqual(self.mux(), 0, self.out)
                self.assertEqual(self.args[self.args.index("--language") + 1], "0:" + want)
                self.assertLess(self.args.index("--language"), self.args.index(str(self.d / "video.264")))

    def test_a_stream_with_the_wrong_length_does_not_become_the_final(self):
        self.save()
        (self.d / "encode.json").write_text(json.dumps({"finished": "x", "output": "video.264", "stats": {
            "frames": 1000, "kbps": 15000.0}}), encoding="utf-8")
        self.frames = 640
        self.assertEqual(self.mux(), 1)
        self.assertFalse(self.final.exists())
        self.assertIn("640", self.out)

    def test_a_tag_problem_is_a_warning(self):
        self.save(tags={"imdb": "tt0064665", "tmdb": "movie/3116"})
        with mock.patch.object(mux, "run", return_value=types.SimpleNamespace(returncode=2, stdout="{}", stderr="boom")):
            self.assertEqual(self.mux(), 0, self.out)
        self.assertRegex(self.out, "(?i)warning.*tags")

    def test_a_new_encode_makes_the_mux_stale(self):
        cfg = self.save()
        self.mux()
        cfg = config.read_film(self.d)
        (self.d / "encode.json").write_text('{"build_key": "new"}', encoding="utf-8")
        mux.write_mux_manifest(cfg, self.d)
        self.assertFalse(mux.final_freshness(cfg, self.d)["mux_stale"])
        (self.d / "encode.json").write_text('{"build_key": "newer"}', encoding="utf-8")
        self.assertTrue(mux.final_freshness(cfg, self.d)["mux_stale"])


class Hdr10Plus(Mux):
    def test_a_name_that_promises_hdr10plus_needs_it(self):
        name = "Film.2020.1080p.UHD.BluRay.HDR10+.DDP5.1.x265-Clear"
        self.final = self.d / (name + ".mkv")
        (self.d / "video.hevc").write_bytes(b"v")
        self.save(name=name, codec="x265", video={"hdr": True}, info={"fps": "24/1", "frames": 10, "hdr10plus": True})
        self.assertEqual(self.mux(), 1)
        self.assertIn("HDR10+", self.out)
        with mock.patch.object(mux, "hdr10plus_inject", lambda c, d, v: True):
            self.assertEqual(self.mux(), 0, self.out)
        self.assertEqual(self.args[self.args.index("--color-transfer-characteristics") + 1], "0:16")


class VerifyCommand(unittest.TestCase):
    def test_the_verifier_always_gets_the_configured_work_root(self):
        with tempfile.TemporaryDirectory() as td:
            seen = []

            def run(cmd, **kw):
                seen.append([str(x) for x in cmd])
                return types.SimpleNamespace(returncode=0, stdout="", stderr="")
            for windows in (True, False):
                with mock.patch.object(mux, "run", run), mock.patch.object(paths, "WORKROOT", Path(td)), \
                        mock.patch.object(paths, "IS_WINDOWS", windows), contextlib.redirect_stdout(io.StringIO()):
                    mux.run_final_verify({}, Path(td), Path(td) / "x.mkv")
                self.assertEqual(seen[-1], [sys.executable, str(ROOT / "_engines" / "verify_final.py"), "--file", str(Path(td) / "x.mkv"),
                                            "--no-prompt", "--work-root", str(Path(td))])

    def test_the_verifier_text_is_saved_as_log_for_show_log(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            text = "[audio]\n  ERROR name does not state audio (flac from stream)"
            with mock.patch.object(mux, "run", return_value=types.SimpleNamespace(returncode=1, stdout=text, stderr="")), \
                    mock.patch.object(paths, "WORKROOT", Path(td)), mock.patch.object(paths, "IS_WINDOWS", False), \
                    contextlib.redirect_stdout(io.StringIO()):
                code, output, data = mux.run_final_verify({}, Path(td), Path(td) / "x.mkv")
            self.assertEqual((code, data["errors"], output), (1, 1, text))
            self.assertEqual((Path(td) / "final_verify.log").read_text(encoding="utf-8"), text + "\n")


if __name__ == "__main__":
    unittest.main()
