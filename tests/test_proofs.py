"""slow.pics proof uploads for the generated bitrate and dynamic-HDR plots."""
from __future__ import annotations

import hashlib
import contextlib
import io
import json
import os
import sys
import tempfile
import threading
import unittest
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest import mock
from urllib import parse

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import proofs
from engine.config import dump_film, read_film, update_film


class ProofStore(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="enkode-proofs-")
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        (self.d / "film.json").write_text(dump_film({"name": "Film.1990.1080p.BluRay.x264-GRP", "links": {}}),
                                          encoding="utf-8")
        (self.d / "plot_bitrate_source.png").write_bytes(b"source-bitrate-graph")
        (self.d / "plot_bitrate.png").write_bytes(b"encode-bitrate-graph")
        self.groups = proofs.proof_groups(self.d)

    def release(self, d=None):
        d = self.d if d is None else d
        return SimpleNamespace(films=[SimpleNamespace(d=d, cfg=read_film(d), episode=None)], series=False)

    def test_only_complete_pairs_are_proof_groups(self):
        self.assertEqual(list(self.groups), ["bitrate"])
        self.assertEqual([(t, a.name, b.name) for t, a, b in self.groups["bitrate"]],
                         [("Bitrate", "plot_bitrate_source.png", "plot_bitrate.png")])
        (self.d / "plot_dv_source.png").write_bytes(b"source-dv-graph")
        self.assertEqual(list(proofs.proof_groups(self.d)), ["bitrate"])
        (self.d / "plot_dv.png").write_bytes(b"encode-dv-graph")
        self.assertEqual(list(proofs.proof_groups(self.d)), ["plots", "bitrate"])
        self.assertEqual(proofs.proof_groups(self.d)["plots"][0][0], "Dolby Vision")
        both = proofs.proof_groups(self.d)
        for filename in ("plot_hdr10plus_source.png", "plot_hdr10plus.png"):
            (self.d / filename).write_bytes(b"hdr10plus")
        self.assertEqual([x[0] for x in proofs.proof_groups(self.d)["plots"]], ["Dolby Vision", "HDR10+"])
        self.assertNotEqual(proofs.fingerprint(both["bitrate"]), proofs.fingerprint(both["plots"]))

    def test_fingerprint_changes_when_any_plot_byte_changes(self):
        before = proofs.fingerprint(self.groups["bitrate"])
        (self.d / "plot_bitrate.png").write_bytes(b"encode-bitrate-graph-b")
        self.assertNotEqual(before, proofs.fingerprint(proofs.proof_groups(self.d)["bitrate"]))

    def store(self, kind, url):
        update_film(self.d, lambda cfg: cfg["links"].setdefault("proofs", {}).update(
            {kind: {"url": url, "fingerprint": proofs.fingerprint(proofs.proof_groups(self.d)[kind])}}))

    def linked(self):
        return proofs.proof_links_for(read_film(self.d), self.d)

    def test_a_stored_link_is_shown_only_for_its_own_files(self):
        self.store("bitrate", "https://slow.pics/c/bitrate1")
        self.assertEqual(proofs.proof_lines(self.release()), [
            "[url=https://slow.pics/c/bitrate1]Bitrate comparison[/url]"])
        (self.d / "plot_bitrate_source.png").unlink()
        self.assertEqual(proofs.proof_lines(self.release()), [])

    # ---------------------------------------------------- the plots of an encode that was replaced
    def state(self, encoded, muxed, at):
        (self.d / "encode.json").write_text(json.dumps({"started": "x", "finished": encoded}), encoding="utf-8")
        (self.d / "mux.json").write_text(json.dumps({
            "encode_finished": muxed, "at": datetime.fromtimestamp(at).strftime("%Y-%m-%d %H:%M:%S")}), encoding="utf-8")

    def test_a_plot_belongs_to_the_encode_in_the_final(self):
        made = (self.d / "plot_bitrate.png").stat().st_mtime
        self.store("bitrate", "https://slow.pics/c/bitrate1")
        cases = (("made after the mux of this encode", "B", "B", made - 60, True),
                 ("the film was encoded again, not muxed yet", "C", "B", made - 60, False),
                 ("it is being encoded again", None, "B", made - 60, False),
                 ("muxed again, the plot is still the one from before", "C", "C", made + 60, False))
        for what, encoded, muxed, at, shown in cases:
            with self.subTest(what):
                self.state(encoded, muxed, at)
                self.assertEqual(bool(self.linked()), shown)
                self.assertEqual(bool(proofs.proof_groups(self.d)), shown)

    def test_without_a_mux_record_the_encoder_log_decides(self):
        self.store("bitrate", "https://slow.pics/c/bitrate1")
        made = (self.d / "plot_bitrate.png").stat().st_mtime
        log = self.d / "x264.log"
        log.write_text("log", encoding="utf-8")
        for stamp, shown in ((made - 60, True), (made + 60, False)):
            os.utime(log, (stamp, stamp))
            self.assertEqual(bool(self.linked()), shown)


class SlowPicsUpload(unittest.TestCase):
    """Uploads against a small copy of the slow.pics upload API on this computer."""
    KEYS = ("AbCdEfGh", "SeCoNd22", "ThIrD333")

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="enkode-proof-http-")
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        (self.d / "film.json").write_text(dump_film({"name": "Film.1990.1080p.BluRay.x264-GRP", "links": {}}), encoding="utf-8")
        self.source = self.d / "plot_bitrate_source.png"
        self.encode = self.d / "plot_bitrate.png"
        self.source.write_bytes(b"\x89PNG source graph")
        self.encode.write_bytes(b"\x89PNG encode graph")
        self.seen = []
        self.collections = []
        self.images = []
        self.answers = []           # status codes for the next images; 200 when empty
        self.limits = []            # answers of the next new collections instead of one: (body, headers)
        self.token = "xsrf-test-token"
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, code, body=b"", headers=None):
                self.send_response(code)
                for key, value in (headers or {}).items():
                    self.send_header(key, value)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                owner.seen.append(("GET", self.path, self.headers.get("Cookie", ""), b""))
                if self.path == "/comparison":
                    self.reply(200, b"<html>ok</html>", {"Set-Cookie": "XSRF-TOKEN=xsrf-test-token; Path=/"})
                else:
                    self.reply(404)

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                owner.seen.append(("POST", self.path, self.headers.get("Cookie", ""), raw))
                if self.headers.get("X-XSRF-TOKEN") != owner.token:
                    self.reply(419, b"no csrf")
                elif self.path == "/upload/comparison" and owner.limits:
                    self.reply(429, *owner.limits.pop(0))
                elif self.path == "/upload/comparison":
                    owner.collections.append(parse.parse_qs(raw.decode("utf-8")))
                    n = len(owner.collections)
                    self.reply(200, json.dumps({
                        "collectionUuid": "collection-%d" % n, "key": owner.KEYS[n - 1],
                        "images": [["source-%d" % n, "encode-%d" % n]], "completeImageUuids": []}).encode())
                elif self.path.startswith("/upload/image/"):
                    code = owner.answers.pop(0) if owner.answers else 200
                    if code == "complete":
                        self.reply(400, b"", {"X-Error-Message": "IMAGE_IS_COMPLETE"})
                        return
                    if code == 200:
                        owner.images.append((self.path.rsplit("/", 1)[-1], raw))
                    self.reply(code, b"OK" if code == 200 else b"busy")
                else:
                    self.reply(404)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.thread.join, 2)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.base = "http://127.0.0.1:%d" % self.server.server_address[1]
        for patcher in (mock.patch.object(proofs, "BASE_URL", self.base), mock.patch.object(proofs.time, "sleep")):
            patcher.start()
            self.addCleanup(patcher.stop)

    def upload(self):
        cfg, errors = proofs.upload_film_proofs(read_film(self.d), self.d)
        self.assertEqual(cfg, read_film(self.d))
        return errors

    def links(self):
        return read_film(self.d)["links"]

    def test_the_comparison_and_both_images_are_sent_and_the_link_is_kept(self):
        self.assertEqual(self.upload(), [])
        self.assertEqual([x[:2] for x in self.seen], [("GET", "/comparison"), ("POST", "/upload/comparison"),
                                                      ("POST", "/upload/image/source-1"), ("POST", "/upload/image/encode-1")])
        links = self.links()
        browser = links["proofs_browser_id"]
        self.assertIn("BROWSER-ID=" + browser, self.seen[1][2])
        self.assertIn("XSRF-TOKEN=xsrf-test-token", self.seen[1][2])
        sent = self.collections[0]
        for key, value in (("collectionName", "Film.1990.1080p.BluRay.x264-GRP - Bitrate"),
                           ("comparisons[0].name", "Bitrate Source vs Encode"),
                           ("comparisons[0].images[0].name", "Source"), ("comparisons[0].images[1].name", "Encode"),
                           ("comparisons[0].images[0].hashSum", hashlib.sha256(self.source.read_bytes()).hexdigest()),
                           ("comparisons[0].images[1].hashSum", hashlib.sha256(self.encode.read_bytes()).hexdigest()),
                           ("public", "false"), ("visibility", "LINK_ONLY"), ("browserId", browser)):
            self.assertEqual(sent[key], [value])
        for (_name, raw), graph in zip(self.images, (b"\x89PNG source graph", b"\x89PNG encode graph")):
            self.assertIn(b'name="browserId"\r\n\r\n' + browser.encode(), raw)
            self.assertIn(b'name="collectionUuid"\r\n\r\ncollection-1', raw)
            self.assertIn(graph, raw)
        entry = links["proofs"]["bitrate"]
        self.assertEqual((entry["url"], entry["key"]), (self.base + "/c/AbCdEfGh", "AbCdEfGh"))
        self.assertTrue(entry["at"].endswith("Z"))
        self.assertNotIn("proofs_uploading", links)
        self.assertEqual(proofs.plots_to_upload(read_film(self.d), self.d), [])

    def test_the_same_files_are_never_uploaded_twice(self):
        self.upload()
        self.assertEqual(self.upload(), [])
        self.assertEqual(len(self.collections), 1)
        self.encode.write_bytes(b"\x89PNG of another encode")
        self.assertEqual([x["kind"] for x in proofs.plots_to_upload(read_film(self.d), self.d)], ["bitrate"])
        self.assertEqual(self.upload(), [])
        self.assertEqual(len(self.collections), 2)
        self.assertEqual(self.links()["proofs"]["bitrate"]["key"], "SeCoNd22")
        self.assertEqual(self.collections[0]["browserId"], self.collections[1]["browserId"])

    def test_the_limit_of_one_collection_a_minute_is_waited_for(self):
        """Plots and Bitrate are two collections, so the second was always refused."""
        self.limits = [(b'{"message":"Please wait for 1 minute before the next upload."}', {"Retry-After": "45"}), (b"<html></html>", {})]
        self.assertEqual(self.upload(), [])
        self.assertEqual([c.args[0] for c in proofs.time.sleep.call_args_list], [46, 61])
        self.assertEqual(len(self.collections), 1)
        self.assertEqual(self.links()["proofs"]["bitrate"]["key"], "AbCdEfGh")

    def test_a_limit_that_stays_is_said_without_the_page(self):
        page = b"<!DOCTYPE html><html><head><title>Your request cannot be processed</title><style>html {}</style></head></html>"
        self.limits = [(page, {})] * 3
        errors = self.upload()
        self.assertEqual(errors, ["Film.1990.1080p.BluRay.x264-GRP Bitrate: slow.pics HTTP 429: Your request cannot be processed"])
        self.assertNotIn("proofs", self.links())

    def test_a_failed_image_is_sent_again(self):
        self.answers = [503, 200, 200]
        self.assertEqual(self.upload(), [])
        self.assertEqual([name for name, _raw in self.images], ["source-1", "encode-1"])
        self.assertEqual(len(self.collections), 1)

    def test_a_stopped_upload_goes_on_in_the_same_collection(self):
        self.answers = [200, 503, 503, 503]
        errors = self.upload()
        self.assertEqual(len(errors), 1)
        self.assertIn("Bitrate", errors[0])
        self.assertIn("503", errors[0])
        links = self.links()
        self.assertNotIn("proofs", links)                        # no link to a page with a missing picture
        self.assertEqual(proofs.proof_links_for(read_film(self.d), self.d), [])
        self.assertEqual((links["proofs_uploading"]["bitrate"]["key"], links["proofs_uploading"]["bitrate"]["done"]),
                         ("AbCdEfGh", ["source-1"]))
        self.assertEqual([(x["kind"], x["started"]) for x in proofs.plots_to_upload(read_film(self.d), self.d)], [("bitrate", True)])

        self.answers = ["complete"]                              # it had arrived, only the answer was lost
        self.assertEqual(self.upload(), [])
        self.assertEqual(len(self.collections), 1)
        self.assertEqual([name for name, _raw in self.images], ["source-1"])
        self.assertEqual(self.links()["proofs"]["bitrate"]["key"], "AbCdEfGh")
        self.assertNotIn("proofs_uploading", self.links())

    def test_the_collection_is_known_before_the_first_image_is_sent(self):
        class Stopped(BaseException):
            pass

        with mock.patch.object(proofs.SlowPics, "send", side_effect=Stopped):
            with self.assertRaises(Stopped):
                self.upload()
        self.assertEqual(self.upload(), [])
        self.assertEqual((len(self.collections), len(self.images)), (1, 2))

    def test_plots_that_changed_after_a_stopped_upload_get_their_own_collection(self):
        self.answers = [503] * 3
        self.upload()
        self.encode.write_bytes(b"\x89PNG of another encode")
        self.assertEqual(self.upload(), [])
        self.assertEqual(self.links()["proofs"]["bitrate"]["key"], "SeCoNd22")

    def test_a_refused_upload_keeps_the_old_state(self):
        self.token = "another-token"
        errors = self.upload()
        self.assertIn("419", errors[0])
        self.assertEqual({k for k in self.links()} - {"proofs_browser_id"}, set())
        self.assertEqual(len([x for x in self.seen if x[0] == "POST"]), 1)

    def test_a_second_upload_beside_a_running_one_is_refused(self):
        done = []
        real = proofs.SlowPics.send

        def send(client, *args):
            if not done:
                done.append(None)
                with mock.patch.object(proofs, "UPLOAD_WAIT", 0):
                    thread = threading.Thread(target=lambda: done.append(proofs.upload_film_proofs(read_film(self.d), self.d)[1]))
                    thread.start()
                    thread.join()
            return real(client, *args)

        with mock.patch.object(proofs.SlowPics, "send", send):
            self.assertEqual(self.upload(), [])
        self.assertIn("in use", done[1][0])
        self.assertEqual(len(self.collections), 1)

    def test_plots_come_before_the_bitrate(self):
        (self.d / "plot_dv_source.png").write_bytes(b"dv source")
        (self.d / "plot_dv.png").write_bytes(b"dv encode")
        self.assertEqual(self.upload(), [])
        self.assertEqual([url.rsplit("/", 1)[-1] for _kind, url in proofs.proof_links_for(read_film(self.d), self.d)],
                         ["AbCdEfGh", "SeCoNd22"])
        self.assertEqual(self.collections[0]["comparisons[0].name"], ["Plots Source vs Encode - Dolby Vision"])

class ReupscaledProof(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="enkode-reupscaled-")
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        self.source = self.d / "source.mkv"
        self.source.write_bytes(b"source")
        self.final = self.d / "Film.2024.1080p.UHD.BluRay.FLAC2.0.x265-GRP.mkv"
        self.final.write_bytes(b"final")
        self.write_config()

    def write_config(self, *, info=(3840, 2160), video=(1920, 1080), crop=(0, 0, 0, 0)):
        cfg = {
            "name": "Film.2024.1080p.UHD.BluRay.FLAC2.0.x265-GRP", "source": str(self.source),
            "info": {"width": info[0], "height": info[1]},
            "video": {"width": video[0], "height": video[1], "crop": list(crop)},
            "links": {"slowpics": ["https://slow.pics/c/old"],
                      "slowpics_meta": {"https://slow.pics/c/old": {"labels": [], "baked": False}},
                      "proofs": {"plots": {"url": "https://slow.pics/c/plots"}}},
        }
        (self.d / "film.json").write_text(dump_film(cfg), encoding="utf-8")

    def args(self, *, no_tonemap=False, no_labels=False):
        return SimpleNamespace(dir=str(self.d), no_tonemap=no_tonemap, no_labels=no_labels)

    def test_generates_a_source_against_upscaled_encode_comparison(self):
        with mock.patch.object(proofs, "run") as run:
            proofs.cmd_reupscaled(self.args())
        self.assertEqual(run.call_count, 1)
        cmd = run.call_args.args[0]
        joined = " ".join(cmd)
        self.assertEqual(Path(cmd[1]).name, "compare_tool.py")
        self.assertIn("--width 3840", joined)
        self.assertIn("--out-dir %s" % (self.d / "reupscaled"), joined)
        self.assertIn("--input %s|Source --input %s|Encode (reupscaled)" % (self.source, self.final), joined)
        self.assertIn("--crop 0,0,0,0", joined)
        self.assertIn("--crop-first", cmd)
        self.assertNotIn("--no-open", cmd)
        self.assertTrue((self.d / "reupscaled").is_dir())

    def test_crop_is_applied_before_the_reupscale(self):
        self.write_config(crop=(2, 2, 4, 4))     # left, right, top, bottom
        with mock.patch.object(proofs, "run") as run:
            proofs.cmd_reupscaled(self.args(no_tonemap=True, no_labels=True))
        cmd = run.call_args.args[0]
        joined = " ".join(cmd)
        self.assertIn("--width 3836", joined)
        self.assertIn("--crop 4,4,2,2", joined)
        self.assertIn("--no-tonemap", cmd)
        self.assertIn("--no-labels", cmd)

    def test_refuses_a_release_the_same_size_as_its_source(self):
        self.write_config(info=(1920, 1080), video=(1920, 1080))
        err = io.StringIO()
        with mock.patch.object(proofs, "run") as run, contextlib.redirect_stdout(err):
            with self.assertRaises(SystemExit) as caught:
                proofs.cmd_reupscaled(self.args())
        self.assertEqual(caught.exception.code, 1)
        self.assertIn("nothing to reupscale", err.getvalue())
        run.assert_not_called()

    def test_a_saved_reupscaled_link_becomes_a_proof_line(self):
        with contextlib.redirect_stdout(io.StringIO()):
            proofs.cmd_proof_add(SimpleNamespace(dir=str(self.d), kind="reupscaled",
                                                 url="https://slow.pics/c/reup123"))
        links = read_film(self.d)["links"]
        self.assertEqual(links["proofs"]["reupscaled"]["url"], "https://slow.pics/c/reup123")
        self.assertEqual(links["proofs"]["reupscaled"]["key"], "reup123")
        self.assertEqual(links["slowpics"], ["https://slow.pics/c/old"])
        release = SimpleNamespace(
            films=[SimpleNamespace(d=self.d, cfg=read_film(self.d), episode=None)], series=False)
        self.assertEqual(proofs.proof_lines(release), [
            "[url=https://slow.pics/c/reup123]Reupscaled Downscale[/url]",
        ])
        self.assertTrue(proofs.is_proof_title("Reupscaled Downscale"))

    def test_proof_add_rejects_a_non_slowpics_url(self):
        err = io.StringIO()
        with contextlib.redirect_stdout(err):
            with self.assertRaises(SystemExit) as caught:
                proofs.cmd_proof_add(SimpleNamespace(dir=str(self.d), kind="reupscaled",
                                                     url="https://example.org/not-slowpics"))
        self.assertEqual(caught.exception.code, 1)
        self.assertIn("invalid", err.getvalue())

    def test_a_deinterlace_link_is_saved_as_its_own_proof_line(self):
        update_film(self.d, lambda c: c["video"].setdefault("filters", {}).update(
            deinterlace={"method": "qtgmc", "tff": True}))
        with contextlib.redirect_stdout(io.StringIO()):
            proofs.cmd_proof_add(SimpleNamespace(dir=str(self.d), kind="deinterlace",
                                                 url="https://slow.pics/c/deint123"))
        links = read_film(self.d)["links"]
        self.assertEqual(links["proofs"]["deinterlace"]["method"], "qtgmc")
        release = SimpleNamespace(
            films=[SimpleNamespace(d=self.d, cfg=read_film(self.d), episode=None)], series=False)
        self.assertEqual(proofs.proof_lines(release), [
            "[url=https://slow.pics/c/deint123]Deinterlace QTGMC vs raw[/url]",
        ])
        self.assertTrue(proofs.is_proof_title("Deinterlace QTGMC vs raw"))


if __name__ == "__main__":
    unittest.main()
