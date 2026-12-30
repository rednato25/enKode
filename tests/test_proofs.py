"""slow.pics proof uploads for the generated bitrate and dynamic-HDR plots."""
from __future__ import annotations

import hashlib
import contextlib
import io
import json
import sys
import tempfile
import threading
import unittest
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

    def test_missing_proofs_are_uploaded_once_and_stored_in_film_json(self):
        calls = []
        def uploader(kind, groups, name, browser_id, timeout):
            calls.append((kind, name, browser_id, timeout, [p.name for _, a, b in groups for p in (a, b)]))
            return {"url": "https://slow.pics/c/fake%s" % kind, "key": "fake%s" % kind}
        release = self.release()
        self.assertEqual(proofs.ensure_proof_links(release, uploader=uploader, timeout=7), [])
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][0], "bitrate")
        self.assertEqual(calls[0][1], "Film.1990.1080p.BluRay.x264-GRP")
        self.assertEqual(calls[0][3], 7)
        self.assertEqual(calls[0][4], ["plot_bitrate_source.png", "plot_bitrate.png"])
        cfg = read_film(self.d)
        entry = cfg["links"]["proofs"]["bitrate"]
        self.assertEqual(entry["url"], "https://slow.pics/c/fakebitrate")
        self.assertEqual(entry["key"], "fakebitrate")
        self.assertEqual(entry["fingerprint"], proofs.fingerprint(self.groups["bitrate"]))
        self.assertTrue(entry["at"].endswith("Z"))
        self.assertEqual(cfg["links"]["proofs_browser_id"], calls[0][2])
        self.assertEqual(proofs.proof_lines(release), [
            "[color=#1abc9c]▲[/color] [url=https://slow.pics/c/fakebitrate]Bitrate Source vs Encode[/url] [color=#1abc9c]▲[/color]",
        ])

        again = self.release()
        self.assertEqual(proofs.ensure_proof_links(again, uploader=uploader), [])
        self.assertEqual(len(calls), 1)
        self.assertEqual(proofs.proof_links_for(read_film(self.d), self.d), [("bitrate", "https://slow.pics/c/fakebitrate")])

        (self.d / "plot_bitrate.png").write_bytes(b"new encode graph")
        third = self.release()
        self.assertEqual(proofs.ensure_proof_links(third, uploader=uploader), [])
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[1][2], calls[0][2])
        self.assertEqual(read_film(self.d)["links"]["proofs"]["bitrate"]["fingerprint"],
                         proofs.fingerprint(proofs.proof_groups(self.d)["bitrate"]))

    def test_plots_upload_before_bitrate(self):
        (self.d / "plot_dv_source.png").write_bytes(b"dv source")
        (self.d / "plot_dv.png").write_bytes(b"dv encode")
        kinds = []
        def uploader(kind, groups, name, browser_id, timeout):
            kinds.append(kind)
            return {"url": "https://slow.pics/c/%s" % kind, "key": kind}
        release = self.release()
        self.assertEqual(proofs.ensure_proof_links(release, uploader=uploader), [])
        self.assertEqual(kinds, ["plots", "bitrate"])
        self.assertEqual([url for _, url in proofs.proof_links_for(read_film(self.d), self.d)],
                         ["https://slow.pics/c/plots", "https://slow.pics/c/bitrate"])
        self.assertEqual(proofs.proof_lines(release), [
            "[color=#f1c40f]★[/color] [url=https://slow.pics/c/plots]Plots Source vs Encode[/url] [color=#f1c40f]★[/color]",
            "[color=#1abc9c]▲[/color] [url=https://slow.pics/c/bitrate]Bitrate Source vs Encode[/url] [color=#1abc9c]▲[/color]",
        ])

    def test_a_failed_upload_keeps_the_old_state_and_returns_the_problem(self):
        def uploader(kind, groups, name, browser_id, timeout):
            raise proofs.ProofUploadError("offline")
        release = self.release()
        errors = proofs.ensure_proof_links(release, uploader=uploader)
        self.assertEqual(len(errors), 1)
        self.assertIn("Bitrate", errors[0])
        self.assertIn("offline", errors[0])
        self.assertEqual(read_film(self.d)["links"], {})
        self.assertEqual(proofs.proof_lines(release), [])

    def test_stored_link_is_hidden_when_its_files_are_gone(self):
        def uploader(kind, groups, name, browser_id, timeout):
            return {"url": "https://slow.pics/c/bitrate1", "key": "bitrate1"}
        release = self.release()
        proofs.ensure_proof_links(release, uploader=uploader)
        (self.d / "plot_bitrate_source.png").unlink()
        self.assertEqual(proofs.proof_lines(self.release()), [])


class SlowPicsUpload(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="enkode-proof-http-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root / "plot_bitrate_source.png"
        self.encode = self.root / "plot_bitrate.png"
        self.source.write_bytes(b"\x89PNG source graph")
        self.encode.write_bytes(b"\x89PNG encode graph")
        self.seen = []
        self.state = SimpleNamespace(collection=None, images=[], token="xsrf-test-token")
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
                if self.headers.get("X-XSRF-TOKEN") != owner.state.token:
                    self.reply(419, b"no csrf")
                    return
                if self.path == "/upload/comparison":
                    owner.state.collection = parse.parse_qs(raw.decode("utf-8"))
                    self.reply(200, json.dumps({
                        "collectionUuid": "collection-uuid", "key": "AbCdEfGh",
                        "images": [["image-source-uuid", "image-encode-uuid"]], "completeImageUuids": [],
                    }).encode())
                elif self.path in ("/upload/image/image-source-uuid", "/upload/image/image-encode-uuid"):
                    owner.state.images.append((self.path, self.headers.get("Content-Type", ""), raw))
                    self.reply(200, b"OK")
                else:
                    self.reply(404)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.thread.join, 2)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.base = "http://127.0.0.1:%d" % self.server.server_address[1]

    def test_upload_posts_the_comparison_and_both_images(self):
        groups = proofs.proof_groups(self.root)["bitrate"]
        answer = proofs.upload_proof("bitrate", groups, "Film.1990.1080p.BluRay.x264-GRP", "browser-uuid",
                                     timeout=7, base_url=self.base)
        self.assertEqual(answer, {"url": self.base + "/c/AbCdEfGh", "key": "AbCdEfGh"})
        self.assertEqual([x[0] for x in self.seen], ["GET", "POST", "POST", "POST"])
        self.assertEqual(self.seen[0][1], "/comparison")
        self.assertIn("BROWSER-ID=browser-uuid", self.seen[1][2])
        self.assertIn("XSRF-TOKEN=xsrf-test-token", self.seen[1][2])
        sent = self.state.collection
        self.assertEqual(sent["collectionName"], ["Film.1990.1080p.BluRay.x264-GRP - Bitrate"])
        self.assertEqual(sent["comparisons[0].name"], ["Bitrate Source vs Encode"])
        self.assertEqual(sent["comparisons[0].images[0].name"], ["Source"])
        self.assertEqual(sent["comparisons[0].images[1].name"], ["Encode"])
        self.assertEqual(sent["comparisons[0].images[0].hashSum"], [hashlib.sha256(self.source.read_bytes()).hexdigest()])
        self.assertEqual(sent["comparisons[0].images[1].hashSum"], [hashlib.sha256(self.encode.read_bytes()).hexdigest()])
        self.assertEqual(sent["public"], ["false"])
        self.assertEqual(sent["visibility"], ["LINK_ONLY"])
        self.assertEqual(sent["optimizeImages"], ["true"])
        self.assertEqual(sent["browserId"], ["browser-uuid"])
        for call in self.seen[2:]:
            self.assertIn(b'name="browserId"\r\n\r\nbrowser-uuid', call[3])
            self.assertIn(b'name="collectionUuid"\r\n\r\ncollection-uuid', call[3])
        self.assertEqual([x[0] for x in self.state.images],
                         ["/upload/image/image-source-uuid", "/upload/image/image-encode-uuid"])
        self.assertIn(b"\x89PNG source graph", self.state.images[0][2])
        self.assertIn(b"\x89PNG encode graph", self.state.images[1][2])
        self.assertTrue(self.state.images[0][1].startswith("multipart/form-data; boundary=----enKodeProof"))

    def test_upload_reports_http_errors_as_proof_errors(self):
        self.state.token = "another-token"
        groups = proofs.proof_groups(self.root)["bitrate"]
        with self.assertRaises(proofs.ProofUploadError) as caught:
            proofs.upload_proof("bitrate", groups, "Film", "browser", timeout=7, base_url=self.base)
        self.assertIn("419", str(caught.exception))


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
            "[color=#3498db]◆[/color] [url=https://slow.pics/c/reup123]Reupscaled Downscale[/url] [color=#3498db]◆[/color]",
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
            "[color=#9b59b6]↕[/color] [url=https://slow.pics/c/deint123]Deinterlace QTGMC vs raw[/url] [color=#9b59b6]↕[/color]",
        ])
        self.assertTrue(proofs.is_proof_title("Deinterlace QTGMC vs raw"))


if __name__ == "__main__":
    unittest.main()
