"""The recipe of a release: complete, written only for real films, and enough to make a film again after its folder is gone."""

from __future__ import annotations

import contextlib
import io
import json
import shutil
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import config, history, mux, paths, settings  # noqa: E402

NAME = "Le.Film.2020.1080p.BluRay.FLAC1.0.x264-Clear"
TUNE = {"aq-mode": 3, "aq-strength": 0.65, "psy-rd": "1.1:0.0", "ipratio": 1.25, "pbratio": 1.15, "bframes": 10, "ref": 4}


def film(name, source, **video):
    v = {"crop": [0, 0, 20, 20], "width": 1920, "height": 1040, "rc": "crf", "crf": 17.5, "preset": "veryslow", "tune": dict(TUNE)}
    v.update(video)
    return {"name": name, "source": str(source), "codec": "x264", "tier": "transparent", "video": v, "audio": [], "subs": [],
            "info": {"width": 1920, "height": 1080, "fps": "24/1", "frames": 100}}


class History(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name) / "_work"
        self.d = self.work / NAME
        self.d.mkdir(parents=True)
        self.src = Path(tmp.name) / "\u0218tefan [remux].mkv"
        self.src.write_bytes(b"x" * 1234)
        self.cfg = film(NAME, self.src)
        config.save_film(self.cfg, self.d)
        (self.d / (NAME + ".mkv")).write_bytes(b"final")
        (self.d / "video.vpy").write_text("clip = 1")
        (self.d / "descriere.txt").write_text("[b]Le Film[/b]")
        (self.d / "x264.log").write_text("x264 [INFO]: AVC Encoder x264 core 165 r3223+44-518da5b\n")
        (self.d / "encode.json").write_text(json.dumps({"crf": 17.5, "stats": {"kbps": 18000.0}}))
        for target, name, value in ((paths, "WORKROOT", self.work), (history, "_tracks", lambda f: [{"type": "video"}]), (history, "_version", lambda p: "v1")):
            patcher = mock.patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_the_recipe_says_what_was_used(self):
        path = history.save_recipe(self.cfg, self.d)
        self.assertEqual(path, self.work / "_history" / (NAME + ".json"))
        r = history.read_recipe(NAME)
        self.assertEqual(r["source"]["name"], self.src.name)
        self.assertEqual((r["source"]["size"], r["tools"]["x264"], r["files"]), (1234, "3223+44", {"video.vpy": "clip = 1"}))
        self.assertEqual((r["film"]["video"]["tune"], r["description"]), (TUNE, "[b]Le Film[/b]"))
        row = history.recipes()[0]
        self.assertEqual((row["name"], row["crf"], row["kbps"], row["folder"]), (NAME, 17.5, 18000.0, True))

    def test_what_is_known_stays_when_the_source_is_offline(self):
        first = json.loads(history.save_recipe(self.cfg, self.d).read_text(encoding="utf-8"))
        self.src.unlink()
        again = json.loads(history.save_recipe(self.cfg, self.d).read_text(encoding="utf-8"))
        self.assertEqual((again["source"]["size"], again["created_at"]), (1234, first["created_at"]))

    def test_only_films_of_the_work_folder(self):
        for d in (self.work.parent / "elsewhere" / NAME, self.work / "_selftest" / NAME):
            d.mkdir(parents=True)
            (d / (NAME + ".mkv")).write_bytes(b"x")
            self.assertIsNone(history.save_recipe(self.cfg, d))
        self.assertEqual(history.recipes(), [])

    def test_settings_come_back_after_the_folder_is_deleted(self):
        history.save_recipe(self.cfg, self.d)
        shutil.rmtree(self.d)
        new = self.work / "New.2021.1080p.BluRay.FLAC1.0.x264-Clear"
        new.mkdir()
        config.save_film(film(new.name, self.src, crf=19.0, tune={}, crop=[0, 0, 0, 0], height=1080), new)
        with contextlib.redirect_stdout(io.StringIO()):
            settings.cmd_copy_settings(types.SimpleNamespace(source=NAME, to=[str(new)], fields="tune", json=True))
        self.assertEqual(config.film_tune(config.read_film(new)), TUNE)
        self.assertFalse(history.recipes()[0]["folder"])
        with self.assertRaises(ValueError):
            settings.find_settings("Nobody.2000")

    def test_a_failed_recipe_never_fails_the_mux(self):
        out = io.StringIO()
        with mock.patch.object(mux, "save_recipe", side_effect=OSError("disk full")), contextlib.redirect_stdout(out):
            mux.keep_recipe(self.cfg, self.d)
        self.assertIn("disk full", out.getvalue())


if __name__ == "__main__":
    unittest.main()
