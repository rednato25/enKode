"""film cleanup: what may be deleted, exact matching, and muxing again from the final afterwards. Temp folders only."""

from __future__ import annotations

import contextlib
import io
import json
import os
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

from engine import cleanup, config, encoder, jobs_queue, mux, paths, state  # noqa: E402
from engine.core import _file_sig  # noqa: E402

NAME = "Film.2020.1080p.BluRay.FLAC1.0.x264-Clear"
KEEP = ("encode.json", "mux.json", "final_verify.json", "x264.log", "video.vpy", "chapters.xml", "p81.rpu",
        "rpu_source.bin", "plot_dv.png", "descriere.txt", "qpfile.txt", "notes.hevc.txt", "tests/crf_19.log",
        "tests/crf_19.vmaf.json", "tests/rezultate.txt", "tests/crf_points.json", "audio/01.flac", "audio/02.mka",
        "subs/a.srt", "old_crf20/x264.log", "old_crf20/encode.json", "old_crf20/descriere.txt", "extras/other.mkv")
MEDIA = {"video.264": "video", "out.hevc": "video", "el.hevc": "video", "el.hevc.part": "video", "full.hevc": "video",
         "video_dv.hevc": "video", "tests/sample_src.mkv": "test", "tests/crf_19.mkv": "test", "tests/x.264": "test",
         "tests/x.y4m": "test", "old_crf20/Film.mkv": "old"}


class FilmFolder(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name).resolve() / "work"
        self.work.mkdir()
        self.jobs, self.job_error = [], None
        for target, name, new in ((paths, "WORKROOT", self.work), (jobs_queue, "QUEUE_TXT", self.work / "queue.txt"),
                                  (cleanup, "running_jobs_info", self.scan),
                                  (cleanup, "video_track", lambda p: {"id": 0, "frames": 1000})):
            p = mock.patch.object(target, name, new)
            p.start()
            self.addCleanup(p.stop)
        self.d = self.film()

    def scan(self, strict=False):
        self.assertTrue(strict)
        if self.job_error:
            raise state.JobScanError(self.job_error)
        return self.jobs

    def film(self, folder=NAME):
        d = self.work / folder
        for name in list(KEEP) + list(MEDIA):
            p = d / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(name.encode() * 10)
        self.cfg = {"name": NAME, "codec": "x264", "tier": "transparent", "source": str(self.work / "src.mkv"),
                    "video": {"crf": 19.0, "rc": "crf", "preset": "veryslow", "crop": [0, 0, 0, 0], "width": 1920, "height": 1080},
                    "info": {"width": 1920, "height": 1080, "fps": "24/1", "frames": 1000},
                    "audio": [{"track": 0, "engine": "flac", "file": "audio/01.flac", "done": True}], "subs": []}
        config.save_film(self.cfg, d)
        (d / (NAME + ".mkv")).write_bytes(b"final" * 10_000)
        encoder.write_encode_state(d, rc="crf", crf=19.0, bitrate=None, preset="veryslow", limit=None, started="2026-12-22 10:00",
                                   finished="2026-12-22 12:00", error=None, output="video.264", encoded="video.264",
                                   build_key=config.video_build_key(self.cfg), frames=1000,
                                   stats={"frames": 1000, "kbps": 8.0, "fps": 20.0})
        mux.write_mux_manifest(self.cfg, d, na=1, stream="video.264")
        self.verified(d)
        return d

    def verified(self, d, **kw):
        final = d / (NAME + ".mkv")
        data = {"ok": True, "errors": 0, "final": final.name, "final_sig": _file_sig(final)}
        data.update(kw)
        (d / "final_verify.json").write_text(json.dumps(data), encoding="utf-8")

    def command(self, **kw):
        a = dict(dir=None, apply=None, recycle=False, json=True)
        a.update(kw)
        out, code = io.StringIO(), 0
        with contextlib.redirect_stdout(out):
            try:
                cleanup.cmd_cleanup(types.SimpleNamespace(**a))
            except SystemExit as exc:
                code = exc.code
        self.out = out.getvalue()
        return code

    def plan(self, d=None):
        self.assertEqual(self.command(dir=[str(d or self.d)]), 0, self.out)
        return json.loads(self.out)["films"][0]

    def apply(self, films, **kw):
        self.assertEqual(self.command(apply=json.dumps({"films": films}), **kw), 0, self.out)
        return json.loads(self.out)["films"]

    def files(self, d=None):
        d = d or self.d
        return {p.relative_to(d).as_posix() for p in d.rglob("*") if p.is_file()}


class Plan(FilmFolder):
    def test_lists_exactly_the_large_media(self):
        before = self.files()
        plan = self.plan()
        self.assertTrue(plan["eligible"], plan["reason"])
        self.assertEqual({x["path"]: x["kind"] for x in plan["items"]}, MEDIA)
        self.assertEqual(plan["total"], sum(len(n) * 10 for n in MEDIA))
        self.assertEqual(plan["final"], {"path": NAME + ".mkv", "size": 50_000})
        self.assertEqual(self.files(), before)          # a plan changes nothing

    def test_mtime_survives_json_numbers_of_the_app(self):
        for x in self.plan()["items"]:
            self.assertIsInstance(x["mtime"], int)
            self.assertLess(x["mtime"], 2 ** 53)

    def test_several_films(self):
        other = self.film("Other.Film")
        self.assertEqual(self.command(dir=[str(self.d), str(other), str(self.work / "missing")]), 0)
        films = json.loads(self.out)["films"]
        self.assertEqual([f["folder"] for f in films], [NAME, "Other.Film", "missing"])
        self.assertEqual([f["eligible"] for f in films], [True, True, False])

    def test_the_source_and_files_used_by_the_film_are_never_listed(self):
        self.cfg["source"] = str(self.d / "tests" / "sample_src.mkv")
        self.cfg["audio"][0]["file"] = "tests/crf_19.mkv"
        config.save_film(self.cfg, self.d)
        encoder.write_encode_state(self.d, build_key=config.video_build_key(self.cfg))
        mux.write_mux_manifest(self.cfg, self.d)
        plan = self.plan()
        self.assertTrue(plan["eligible"], plan["reason"])
        listed = {x["path"] for x in plan["items"]}
        self.assertFalse(listed & {"tests/sample_src.mkv", "tests/crf_19.mkv"})
        self.assertIn("tests/x.264", listed)

    def test_reasons_that_block_a_film(self):
        final = self.d / (NAME + ".mkv")

        def queue(text):
            jobs_queue.QUEUE_TXT.write_text(text, encoding="utf-8")

        def edited():
            self.cfg["title"] = "Another"
            config.save_film(self.cfg, self.d)

        def no_mux_info():
            (self.d / "mux.json").unlink()

        def job(**kw):
            self.jobs = [dict({"pid": 5, "name": "python.exe", "kind": "film", "action": "mux", "dir": ""}, **kw)]

        cases = {
            "no final": (final.unlink, "final"),
            "never verified": ((self.d / "final_verify.json").unlink, "verif"),
            "verification failed": (lambda: self.verified(self.d, ok=False, errors=2), "verif"),
            "final changed after the verification": (lambda: final.write_bytes(b"other" * 10_001), "verif"),
            "mux is stale": (edited, "mux"),
            "no mux information": (no_mux_info, "mux"),
            "encoded again after the mux": (lambda: encoder.write_encode_state(self.d, build_key="new"), "mux"),
            "same settings encoded again": (lambda: encoder.write_encode_state(self.d, finished="2099-01-01 10:00"), "mux"),
            "encode running": (lambda: encoder.write_encode_state(self.d, finished=None), "encode"),
            "job for this film": (lambda: job(dir=str(self.d)), "running"),
            "job of an unknown film": (lambda: job(kind="encoder", action=""), "running"),
            "process list unknown": (lambda: setattr(self, "job_error", "no powershell"), "running"),
            "in the queue": (lambda: queue(str(self.d) + "\n"), "queue"),
            "in the queue by name, as a test": (lambda: queue(NAME + '\ttest {"mode":"crf","value":"auto"}\n'), "queue"),
            "failed queue entry": (lambda: queue("# FAILED " + str(self.d) + "\n"), "queue"),
            "broken film.json": (lambda: (self.d / "film.json").write_text("{", encoding="utf-8"), "film.json"),
        }
        for label, (change, word) in cases.items():
            with self.subTest(label):
                plan = self.plan()
                self.assertTrue(plan["eligible"], plan["reason"])
                change()
                plan = self.plan()
                self.assertFalse(plan["eligible"])
                self.assertIn(word, plan["reason"].lower())
                self.assertEqual((plan["items"], plan["total"]), ([], 0))
            self.jobs, self.job_error = [], None
            jobs_queue.QUEUE_TXT.unlink(missing_ok=True)
            self.film()

    def test_a_film_from_an_older_version_is_not_told_to_mux_again(self):
        # without a build key in encode.json a new mux cannot make the film eligible
        encoder.write_encode_state(self.d, build_key=None)
        for present in (True, False):
            with self.subTest(mux_json=present):
                if not present:
                    (self.d / "mux.json").unlink()
                plan = self.plan()
                self.assertFalse(plan["eligible"])
                self.assertIn("older version", plan["reason"])
                self.assertNotIn("film mux", plan["reason"])

    def test_a_job_of_another_film_does_not_block(self):
        self.jobs = [{"pid": 5, "name": "x264.exe", "kind": "encoder", "action": "", "dir": str(self.work / "Other")},
                     {"pid": 6, "name": "python.exe", "kind": "film", "action": "queue", "dir": ""}]
        self.assertTrue(self.plan()["eligible"])

    def test_a_final_with_another_number_of_frames_is_not_a_backup(self):
        with mock.patch.object(cleanup, "video_track", lambda p: {"id": 0, "frames": 640}):
            plan = self.plan()
        self.assertFalse(plan["eligible"])
        self.assertIn("640", plan["reason"])

    def test_links_to_other_places_are_not_listed(self):
        outside = self.work / "outside"
        outside.mkdir()
        (outside / "precious.mkv").write_bytes(b"x")
        link = self.d / "old_link"
        if os.name == "nt":
            subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(outside)], check=True, capture_output=True)
        else:
            link.symlink_to(outside, target_is_directory=True)
        try:
            self.assertEqual({x["path"] for x in self.plan()["items"]}, set(MEDIA))
            got = self.apply([{"dir": str(self.d), "items": [
                {"path": "old_link/precious.mkv", "size": 1, "mtime": 0}]}])[0]["results"][0]
            self.assertEqual(got["status"], "skipped")
            self.assertTrue((outside / "precious.mkv").is_file())
        finally:
            os.rmdir(link) if os.name == "nt" else link.unlink()


class Apply(FilmFolder):
    def test_deletes_exactly_the_listed_files(self):
        plan = self.plan()
        chosen = [x for x in plan["items"] if x["path"] in ("video.264", "tests/crf_19.mkv")]
        before = self.files()
        got = self.apply([{"dir": plan["dir"], "items": chosen}])[0]
        self.assertEqual(before - self.files(), {"video.264", "tests/crf_19.mkv"})
        self.assertEqual({r["path"]: r["status"] for r in got["results"]},
                         {"video.264": "deleted", "tests/crf_19.mkv": "deleted"})
        self.assertEqual(got["freed"], sum(x["size"] for x in chosen))

    def test_the_plan_itself_is_a_valid_request_also_from_a_file(self):
        self.command(dir=[str(self.d)])
        request = self.work / "request.json"
        request.write_text(self.out, encoding="utf-8")
        self.assertEqual(self.command(apply="@" + str(request)), 0, self.out)
        self.assertFalse(self.files() & set(MEDIA))
        self.assertTrue(set(KEEP) | {"film.json", NAME + ".mkv"} <= self.files())

    def test_changed_files_are_skipped(self):
        items = {x["path"]: x for x in self.plan()["items"]}
        (self.d / "video.264").write_bytes(b"a new encode")
        os.utime(self.d / "out.hevc", (1, 1))
        (self.d / "el.hevc").unlink()
        got = self.apply([{"dir": str(self.d), "items": [items[n] for n in ("video.264", "out.hevc", "el.hevc")]}])[0]
        self.assertEqual([r["status"] for r in got["results"]], ["skipped"] * 3)
        self.assertTrue(all(r["reason"] for r in got["results"]))
        self.assertTrue((self.d / "video.264").is_file() and (self.d / "out.hevc").is_file())

    def test_nothing_outside_the_plan_can_be_deleted(self):
        (self.work / "victim.mkv").write_bytes(b"x")
        before = self.files()
        bad = ["../victim.mkv", str(self.work / "victim.mkv"), "film.json", NAME + ".mkv", "x264.log", "tests/*.mkv", "*",
               "", ".", "tests", "audio/01.flac", "tests/../film.json", "extras/other.mkv", None, 5]
        items = []
        for path in bad:
            p = self.d / path if isinstance(path, str) and "*" not in path else None
            st = p.stat() if p is not None and p.exists() else None
            items.append({"path": path, "size": st.st_size if st else 1, "mtime": st.st_mtime_ns // 10 ** 6 if st else 1})
        got = self.apply([{"dir": str(self.d), "items": items}])[0]
        self.assertEqual([r["status"] for r in got["results"]], ["skipped"] * len(bad))
        self.assertEqual(self.files() - {"cleanup.json"}, before)
        self.assertTrue((self.work / "victim.mkv").is_file())

    def test_a_film_that_is_no_longer_eligible_is_left_alone(self):
        items = self.plan()["items"]
        jobs_queue.QUEUE_TXT.write_text(str(self.d) + "\n", encoding="utf-8")
        before = self.files()
        got = self.apply([{"dir": str(self.d), "items": items}])[0]
        self.assertEqual({r["status"] for r in got["results"]}, {"skipped"})
        self.assertIn("queue", got["results"][0]["reason"])
        self.assertEqual(self.files() - {"cleanup.json"}, before)

    def test_a_file_in_use_is_reported_and_the_rest_continues(self):
        items = self.plan()["items"]
        real = os.unlink

        def busy(p, **kw):
            if Path(p).name == "video.264":
                raise PermissionError(13, "in use")
            return real(p, **kw)
        with mock.patch.object(cleanup.os, "unlink", busy):
            got = self.apply([{"dir": str(self.d), "items": items}])[0]
        status = {r["path"]: r["status"] for r in got["results"]}
        self.assertEqual(status.pop("video.264"), "failed")
        self.assertEqual(set(status.values()), {"deleted"})

    def test_history(self):
        items = {x["path"]: x for x in self.plan()["items"]}
        self.apply([{"dir": str(self.d), "items": [items["video.264"]]}])
        self.apply([{"dir": str(self.d), "items": [items["tests/x.264"], items["video.264"]]}])
        runs = json.loads((self.d / "cleanup.json").read_text(encoding="utf-8"))["runs"]
        self.assertEqual([[x["path"] for x in r["items"]] for r in runs], [["video.264"], ["tests/x.264"]])
        self.assertEqual(runs[0]["freed"], items["video.264"]["size"])
        self.assertNotIn("cleanup.json", {x["path"] for x in self.plan()["items"]})

    def test_a_request_that_deletes_nothing_leaves_no_history(self):
        self.apply([{"dir": str(self.d), "items": [{"path": "film.json", "size": 1, "mtime": 1}]}])
        self.assertFalse((self.d / "cleanup.json").exists())

    def test_broken_requests_are_refused(self):
        for text in ("{", "5", '{"films": 3}', '{"films": [{"items": []}]}', '{"films": [{"dir": "x"}]}', "@" + str(self.work / "no.json")):
            with self.subTest(text):
                self.assertEqual(self.command(apply=text), 1)
        self.assertTrue(set(MEDIA) <= self.files())

    def test_recycle_goes_through_the_shell_or_not_at_all(self):
        items = {x["path"]: x for x in self.plan()["items"]}
        seen = []

        def bin_(path):
            seen.append(Path(path).name)
            if Path(path).name == "out.hevc":
                raise cleanup.RecycleError("larger than the Recycle Bin")
            os.unlink(path)
        with mock.patch.object(cleanup, "send_to_recycle_bin", bin_):
            got = self.apply([{"dir": str(self.d), "items": [items["video.264"], items["out.hevc"]]}], recycle=True)[0]
        self.assertEqual([r["status"] for r in got["results"]], ["recycled", "failed"])
        self.assertTrue((self.d / "out.hevc").is_file())        # never deleted for good as a fallback
        self.assertEqual(seen, ["video.264", "out.hevc"])


class RecycleLimits(unittest.TestCase):
    def test_a_file_that_does_not_fit_is_refused_before_the_shell_sees_it(self):
        # without a prompt the shell would delete it for good
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "big.264"
            p.write_bytes(b"x" * 5000)
            shell = mock.Mock()
            for limit in (4000, 0, None):
                with self.subTest(limit=limit), mock.patch.object(cleanup, "_bin_capacity", lambda path: limit), \
                        mock.patch.object(cleanup, "_shell_recycle", shell), mock.patch.object(paths, "IS_WINDOWS", True):
                    with self.assertRaises(cleanup.RecycleError):
                        cleanup.send_to_recycle_bin(p)
            shell.assert_not_called()
            self.assertTrue(p.is_file())


class AfterCleaning(FilmFolder):
    """Without the elementary stream the film is still encoded, muxed and up to date."""

    def setUp(self):
        super().setUp()
        self.before = state.build_film_state(self.cfg, self.d)
        self.apply([{"dir": str(self.d), "items": self.plan()["items"]}])

    def test_state(self):
        st = state.build_film_state(config.read_film(self.d), self.d)
        self.assertEqual(st["checklist"], self.before["checklist"])
        self.assertEqual((st["next"], st["next_key"]), (self.before["next"], self.before["next_key"]))
        self.assertEqual(st["final_freshness"], self.before["final_freshness"])
        self.assertTrue(st["encode"]["video_ready"])
        self.assertTrue(st["encode"]["video_in_final"])

    def test_mux_and_encode_find_the_video_in_the_final(self):
        cfg = config.read_film(self.d)
        self.assertEqual(encoder.encoded_stream(cfg, self.d), self.d / (NAME + ".mkv"))
        r = encoder.encode_can_resume(cfg, self.d)
        self.assertEqual((r["stage"], r["file"].name), ("done", NAME + ".mkv"))

    def test_a_renamed_film_still_finds_its_old_final(self):
        cfg = config.read_film(self.d)
        cfg["name"] = NAME.replace("Film", "Movie")
        config.save_film(cfg, self.d)
        self.assertEqual(encoder.encoded_stream(cfg, self.d).name, NAME + ".mkv")
        st = state.build_film_state(cfg, self.d)
        self.assertTrue(st["checklist"]["encode"])
        self.assertEqual(st["next_key"], "mux")

    def test_a_final_of_another_encode_is_not_used(self):
        cfg = config.read_film(self.d)
        for change in ({"build_key": "other"}, {"finished": "2099-01-01 10:00"}, {"limit": 240}, {"finished": None}):
            with self.subTest(change):
                saved = (self.d / "encode.json").read_bytes()
                encoder.write_encode_state(self.d, **change)
                self.assertIsNone(encoder.stream_in_final(cfg, self.d))
                with contextlib.redirect_stdout(io.StringIO()), self.assertRaises(SystemExit):
                    encoder.encoded_stream(cfg, self.d)
                (self.d / "encode.json").write_bytes(saved)

    def test_an_older_stream_next_to_the_final_does_not_win(self):
        cfg = config.read_film(self.d)
        cfg["codec"] = "x265"
        encoder.write_encode_state(self.d, output="video_dv.hevc")
        mux.write_mux_manifest(cfg, self.d)
        (self.d / "video.hevc").write_bytes(b"stale")
        self.assertEqual(encoder.encoded_stream(cfg, self.d).name, NAME + ".mkv")

    def test_mux_information_cannot_point_outside_the_folder(self):
        cfg = config.read_film(self.d)
        data = json.loads((self.d / "mux.json").read_text(encoding="utf-8"))
        for name in ("../x.mkv", str(self.work / "x.mkv"), "", None, "film.json"):
            data["final"] = name
            (self.d / "mux.json").write_text(json.dumps(data), encoding="utf-8")
            (self.work / "x.mkv").write_bytes(b"f" * 60_000)
            self.assertIsNone(encoder.stream_in_final(cfg, self.d))


HAVE_TOOLS = paths.FFMPEG.is_file() and paths.MKVMERGE.is_file()


@unittest.skipUnless(HAVE_TOOLS, "needs ffmpeg and mkvtoolnix")
class RealClip(unittest.TestCase):
    """A real one-second x264 stream through mux, cleanup and mux again."""

    def packets(self, path):
        """Hash of every video packet and its timestamp: equal lists = the same video, bit for bit."""
        r = subprocess.run([str(paths.FFMPEG), "-v", "error", "-i", str(path), "-map", "0:v:0", "-c", "copy", "-f", "framemd5", "-"],
                           capture_output=True, text=True, check=True)
        return [x for x in r.stdout.splitlines() if x and not x.startswith("#")]

    def pictures(self, path):
        """Hash of every decoded frame."""
        r = subprocess.run([str(paths.FFMPEG), "-v", "error", "-i", str(path), "-map", "0:v:0", "-f", "framehash", "-hash", "md5", "-"],
                           capture_output=True, text=True, check=True)
        return [x.split(",")[-1].strip() for x in r.stdout.splitlines() if x and not x.startswith("#")]

    def mux(self, d, **kw):
        a = dict(dir=str(d), title=None, clean=False, no_ask=True, pgs=None, no_verify=True, force_name=False,
                 allow_missing_audio=False)
        a.update(kw)
        out = io.StringIO()
        with contextlib.redirect_stdout(out), mock.patch.object(mux, "refresh_description", lambda d: None):
            mux.cmd_mux(types.SimpleNamespace(**a))
        return out.getvalue()

    def test_mux_again_after_cleaning(self):
        with tempfile.TemporaryDirectory() as td:
            work = Path(td).resolve()
            d = work / NAME
            (d / "audio").mkdir(parents=True)
            ff = [str(paths.FFMPEG), "-v", "error", "-y"]
            subprocess.run(ff + ["-f", "lavfi", "-i", "testsrc2=s=320x240:r=24000/1001:d=2", "-c:v", "libx264", "-preset",
                                 "ultrafast", "-pix_fmt", "yuv420p", "-f", "h264", str(d / "video.264")], check=True)
            for n, tone in (("01", 440), ("02", 880)):
                subprocess.run(ff + ["-f", "lavfi", "-i", "sine=f=%d:d=2" % tone, str(d / "audio" / (n + ".flac"))], check=True)
            frames = 48
            cfg = {"name": NAME, "codec": "x264", "tier": "transparent", "source": str(work / "gone.mkv"),
                   "video": {"crf": 19.0, "rc": "crf", "preset": "veryslow", "hdr": False}, "subs": [], "title": "Film (2020)",
                   "info": {"fps": "24000/1001", "frames": frames}, "chapters": False,
                   "audio": [{"track": 0, "engine": "flac", "file": "audio/01.flac", "done": True, "lang": "eng", "default": True}]}
            config.save_film(cfg, d)
            size = (d / "video.264").stat().st_size
            encoder.write_encode_state(d, rc="crf", crf=19.0, preset="veryslow", limit=None, started="2026-12-22 10:00",
                                       finished="2026-12-22 12:00", error=None, output="video.264",
                                       build_key=config.video_build_key(cfg), frames=frames,
                                       stats={"frames": frames, "kbps": size * 8 / 1000 / (frames * 1001 / 24000), "fps": 1.0})
            self.mux(d)
            final = d / (NAME + ".mkv")
            first, pictures = self.packets(final), self.pictures(d / "video.264")
            self.assertEqual((len(first), len(pictures)), (frames, frames))
            (d / "final_verify.json").write_text(json.dumps({"ok": True, "errors": 0, "final": final.name,
                                                             "final_sig": _file_sig(final)}), encoding="utf-8")
            with mock.patch.object(paths, "WORKROOT", work), mock.patch.object(jobs_queue, "QUEUE_TXT", work / "queue.txt"), \
                    mock.patch.object(cleanup, "running_jobs_info", lambda strict=False: []):
                plan = cleanup.plan_film(d)
                self.assertTrue(plan["eligible"], plan["reason"])
                self.assertEqual([x["path"] for x in plan["items"]], ["video.264"])
                got = cleanup.apply_film(d, plan["items"])
            self.assertEqual(got["results"][0]["status"], "deleted")
            self.assertFalse((d / "video.264").exists())

            cfg["audio"].append({"track": 1, "engine": "flac", "file": "audio/02.flac", "done": True, "lang": "fre"})
            config.save_film(cfg, d)
            for clean in (False, True, False):          # --clean must never delete the final it reads from
                text = self.mux(d, clean=clean)
                self.assertIn("from the final", text)
                self.assertTrue(final.is_file())
                self.assertEqual(self.packets(final), first)
            j = json.loads(subprocess.run([str(paths.MKVMERGE), "-J", str(final)], capture_output=True, text=True).stdout)
            self.assertEqual([t["type"] for t in j["tracks"]], ["video", "audio", "audio"])
            video = j["tracks"][0]["properties"]
            self.assertEqual(int(video["tag_number_of_frames"]), frames)
            self.assertEqual(video["default_duration"], 41708333)
            self.assertEqual((video["color_primaries"], video["color_transfer_characteristics"], video["color_matrix_coefficients"]),
                             (1, 1, 1))
            self.assertEqual(self.pictures(final), pictures)        # what the encoder wrote, after three muxes
            self.assertIs(mux.final_freshness(config.read_film(d), d)["mux_stale"], False)


class Cli(unittest.TestCase):
    def test_command_and_feature(self):
        with tempfile.TemporaryDirectory() as td:
            r = subprocess.run([sys.executable, "-B", str(paths.ENTRY), "cleanup", "--json", "--dir", td, "--dir", td],
                               capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            films = json.loads(r.stdout)["films"]
            self.assertEqual([f["eligible"] for f in films], [False, False])
        self.assertIn("cleanup", state._engine_info()["features"])


if __name__ == "__main__":
    unittest.main()
