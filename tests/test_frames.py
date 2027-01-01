"""B-frames of a comparison, read from the index of FFMS2 instead of decoding every file."""

from __future__ import annotations

import random
import struct
import sys
import tempfile
import types
import unittest
import zlib
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import compare_tool  # noqa: E402
from engine import frames  # noqa: E402

# shown order of one group: I B b B P, decoded as I P b(middle first) B B
GROUP = ("I", "B", "B", "B", "P")
PLACES = (0, 3, 2, 4, 1)


def index(groups: int, **change) -> bytes:
    places = [g * 5 + p for g in range(groups) for p in PLACES]
    data, before = b"s\x08\x92S" + bytes(0x5D) + struct.pack("<Q", change.get("count", len(places))), 0
    for n, place in enumerate(places):
        data += frames.FRAME.pack(42, int(n % 5 == 0) if "key" not in change else change["key"], place * 1000 - before, change.get("hidden", 0), 0)
        before = place * 1000
    return zlib.compress(data)


class Index(unittest.TestCase):
    def read(self, raw: bytes):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "x.ffindex"
            path.write_bytes(raw)
            return frames.b_frames(path)

    def test_the_order_of_decoding_tells_the_b_frames(self) -> None:
        kinds = self.read(index(40))
        self.assertEqual(["B" if k else "-" for k in kinds], ["B" if t == "B" else "-" for t in GROUP] * 40)

    def test_anything_unexpected_is_no_answer(self) -> None:
        for raw in (b"no index", b"", zlib.compress(b"short"), index(4, count=99999), index(4, key=7), index(4, hidden=1)):
            self.assertIsNone(self.read(raw))
        self.assertIsNone(frames.b_frames("missing.ffindex"))


class Shared(unittest.TestCase):
    def test_every_frame_fits_every_tab_also_behind_a_cut(self) -> None:
        rng = random.Random(4)
        one = bytearray(rng.random() < 0.7 for _ in range(9000))
        two = bytearray(rng.random() < 0.7 for _ in range(9400))
        points = [(4000, 4007), (7000, 6990)]
        found = frames.shared_b_frames([(one, 0, []), (two, 300, points)], 30, rng)
        self.assertEqual((len(found), found), (30, sorted(set(found))))
        for n in found:
            seen = n + 300 + (0 if n < 4000 else 7 if n < 7000 else -10)
            self.assertTrue(one[n] and two[seen])
        self.assertGreaterEqual(found[0], 360)
        self.assertLess(found[-1], 8370)

    def test_no_shared_frame_is_no_endless_search(self) -> None:
        self.assertEqual(frames.shared_b_frames([(bytearray([1, 0] * 500), 0, []), (bytearray([0, 1] * 500), 0, [])], 5), [])


class Tabs(unittest.TestCase):
    def test_what_cannot_be_checked_is_named(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            for name in ("src.mkv", "Film.mkv", "a.mkv", "b.mkv", "pal.mkv"):
                (d / name).write_bytes(b"x")
            extra = [f"{d / 'a.mkv'}|A @10==12|+5", f"{d / 'b.mkv'}|B @10=12", f"{d / 'pal.mkv'}|PAL", f"{d / 'gone.mkv'}|GONE"]
            cfg = {"name": "Film", "source": str(d / "src.mkv"), "video": {}, "info": {}}
            rate = lambda p, _f: (1, 1, "25/1" if p.name == "pal.mkv" else "24000/1001", 1.0)
            with (mock.patch.object(frames, "compare_config_for_state", return_value={"extra": extra}),
                  mock.patch.object(frames.indexing, "adopt", return_value=True), mock.patch.object(frames, "b_frames", return_value=bytearray(9)),
                  mock.patch.object(compare_tool, "probe_media", side_effect=rate)):
                tabs, out = frames.comparison_tabs(cfg, d)
        self.assertEqual([(offset, points) for _k, offset, points in tabs], [(0, []), (0, []), (5, [(10, 12)])])
        self.assertEqual([x.split(":")[0] for x in out], ["B", "PAL", "GONE"])


if __name__ == "__main__":
    unittest.main()
