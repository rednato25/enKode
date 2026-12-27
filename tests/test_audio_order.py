"""Changing the audio track order in film.json changes the order in the final MKV."""
from __future__ import annotations

import contextlib
import io
import sys
import tempfile
import types
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import config, mux, settings  # noqa: E402


class AudioOrder(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="enkode-audio-order-")
        self.addCleanup(tmp.cleanup)
        self.d = Path(tmp.name)
        (self.d / "audio").mkdir()
        for name in ("01.mka", "03.flac", "05.flac"):
            (self.d / "audio" / name).write_bytes(b"audio " + name.encode())
        self.source = self.d / "source.mkv"
        self.source.write_bytes(b"source")
        config.save_film(
            {"name": "Film.1984.1080p.BluRay.FLAC2.0.x265-Test", "codec": "x265", "tier": "transparent",
             "source": str(self.source), "video": {"width": 1920, "height": 1080}, "info": {}, "chapters": False,
             "audio": [
                 {"track": 0, "engine": "copy", "fmt": "", "src": "FLAC", "label": "2.0", "lang": "chi",
                  "channels": 2, "bits": 16, "mkv_name": "Original Mix", "done": True, "file": "audio/01.mka"},
                 {"track": 4, "engine": "flac", "fmt": "flac", "src": "DTS-HD MA", "label": "2.0", "lang": "chi",
                  "channels": 2, "bits": 24, "mkv_name": "Alt Mix", "done": True, "file": "audio/05.flac",
                  "added_from": {"file": "F:\\\\audio\\\\other.mkv", "track": 1, "name": "other", "delay_ms": 0}},
                 {"track": 2, "engine": "flac", "fmt": "flac", "src": "DTS-HD MA", "label": "2.0", "lang": "chi",
                  "channels": 2, "bits": 16, "mkv_name": "Cantonese Mix", "done": True, "file": "audio/03.flac",
                  "added_from": {"file": "F:\\\\audio\\\\other.mkv", "track": 0, "name": "other", "delay_ms": 0}},
             ]},
            self.d,
        )

    def change(self, *pairs):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            try:
                settings.cmd_set(types.SimpleNamespace(dir=str(self.d), set=list(pairs), vpy=False))
                code = 0
            except SystemExit as exc:
                code = exc.code or 1
        self.out = out.getvalue()
        return code

    def entries(self):
        return config.read_film(self.d)["audio"]

    def test_audio_order_is_a_permutation_of_the_saved_rows(self):
        self.assertEqual(self.change("audio.order=2,0,1"), 0, self.out)
        entries = self.entries()
        self.assertEqual([e["track"] for e in entries], [2, 0, 4])
        self.assertEqual([e["file"] for e in entries], ["audio/03.flac", "audio/01.mka", "audio/05.flac"])
        self.assertEqual([e["mkv_name"] for e in entries], ["Cantonese Mix", "Original Mix", "Alt Mix"])
        self.assertIn("audio.order=2,0,1", self.out)
        self.assertTrue(all((self.d / e["file"]).is_file() for e in entries))

        cfg = config.read_film(self.d)
        ready, missing = mux.audio_to_mux(cfg, self.d)
        self.assertEqual(missing, [])
        self.assertEqual([e["track"] for e in ready], [2, 0, 4])
        args, _na, _ns, _changed = mux._mux_args(
            cfg, self.d, types.SimpleNamespace(no_ask=True, pgs=None, title=None),
            self.d / "video.264", None, ready, [], self.d / "out.mkv",
        )
        inputs = [arg for arg in args if isinstance(arg, str) and arg.startswith(str(self.d / "audio"))]
        self.assertEqual(inputs, [str(self.d / "audio" / "03.flac"), str(self.d / "audio" / "01.mka"),
                                  str(self.d / "audio" / "05.flac")])

    def test_order_and_field_edits_in_one_call_use_the_old_indexes(self):
        self.assertEqual(self.change("audio.order=2,0,1", "audio.1.mkv_name=Alternate Mix"), 0, self.out)
        entries = self.entries()
        self.assertEqual([e["track"] for e in entries], [2, 0, 4])
        self.assertEqual(entries[2]["mkv_name"], "Alternate Mix")
        self.assertEqual(entries[0]["mkv_name"], "Cantonese Mix")
        self.assertEqual(entries[1]["mkv_name"], "Original Mix")

    def test_invalid_orders_leave_the_file_unchanged(self):
        before = (self.d / "film.json").read_bytes()
        for value, message in (("2,0", "permutation"), ("2,0,0", "permutation"), ("2,0,3", "permutation"),
                               ("2,0,x", "comma-separated")):
            with self.subTest(value=value):
                self.assertEqual(self.change("audio.order=" + value), 1)
                self.assertIn(message, self.out)
                self.assertEqual((self.d / "film.json").read_bytes(), before)

    def test_order_cannot_be_mixed_with_audio_removal(self):
        before = (self.d / "film.json").read_bytes()
        self.assertEqual(self.change("audio.order=2,0,1", "audio.1.remove=true"), 1)
        self.assertIn("same film set call", self.out)
        self.assertEqual((self.d / "film.json").read_bytes(), before)

    def test_after_reordering_an_edit_addresses_the_new_position(self):
        self.assertEqual(self.change("audio.order=2,0,1"), 0, self.out)
        self.assertEqual(self.change("audio.0.mkv_name=First Now"), 0, self.out)
        entries = self.entries()
        self.assertEqual([e["track"] for e in entries], [2, 0, 4])
        self.assertEqual(entries[0]["mkv_name"], "First Now")
        self.assertEqual(entries[1]["mkv_name"], "Original Mix")


if __name__ == "__main__":
    unittest.main()
