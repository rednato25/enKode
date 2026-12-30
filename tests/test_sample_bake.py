"""film test on a FEL film: the scenes are baked like the final encode, and older tests stay comparable."""

from __future__ import annotations

import contextlib
import copy
import io
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
for folder in (ROOT, ROOT / "tests"):
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))

import test_sample
from engine import quality, vpy

FEL = copy.deepcopy(test_sample.CFG)
FEL.update(codec="x265")
FEL["info"].update(width=3840, height=2160)
FEL["video"].update(bake=True, hdr=True, dv=True)


class BakedSample(test_sample.SampleCase):
    def setUp(self) -> None:
        super().setUp()
        self.demuxed = []
        patcher = mock.patch.object(quality, "pipe_source", self.demux)
        patcher.start()
        self.addCleanup(patcher.stop)

    def demux(self, src, args, outs, label, total=0):
        self.demuxed.append(Path(src).name)
        outs[0].write_bytes(b"el")

    def cut_for(self, cfg, **kw):
        with contextlib.redirect_stdout(io.StringIO()):
            return quality.make_sample(cfg, self.tdir, **kw)

    def test_every_scene_is_baked_with_its_own_layer_once(self) -> None:
        files = self.cut_for(FEL, chunks=5)
        for method, call in (("map", "awf.MapDolbyVision(_bl, _el)"), ("fel", "core.fel.Bake(_bl, _el")):
            with mock.patch.object(vpy, "bake_method", return_value=method):
                script = quality.sample_vpy(FEL, self.tdir)
            compile(script, "sample.vpy", "exec")
            self.assertEqual(script.count(call), 1)
            self.assertLess(script.index(call), script.index("core.resize.Spline36(clip"))
        self.assertEqual(self.demuxed, [f.name for f in files])
        self.assertTrue(all(f.name.replace("sample_", "el_").replace(".mkv", ".hevc") in script for f in files))

    def test_a_film_without_bake_reads_only_the_scenes(self) -> None:
        self.cut_for(test_sample.CFG, chunks=5)
        self.assertNotIn("EL =", quality.sample_vpy(test_sample.CFG, self.tdir))
        self.assertEqual((self.demuxed, quality.sample_info(self.tdir)["baked"]), ([], False))

    def test_a_sample_from_before_stays_on_the_base_layer_until_a_new_one_is_cut(self) -> None:
        self.cut_for(FEL)
        pj = self.tdir / quality.SAMPLE_JSON
        saved = json.loads(pj.read_text(encoding="utf-8"))
        del saved["bake"]
        pj.write_text(json.dumps(saved), encoding="utf-8")
        self.cut_for(FEL)
        self.assertEqual(quality.sample_info(self.tdir)["key"], saved["key"])
        self.assertNotIn("EL =", quality.sample_vpy(FEL, self.tdir))
        self.cut_for(FEL, force=True)
        self.assertEqual(quality.sample_info(self.tdir)["key"], saved["key"] + "-baked")

    def test_the_sample_follows_the_bake_setting(self) -> None:
        self.cut_for(FEL)
        cuts, off = len(self.cuts), copy.deepcopy(FEL)
        off["video"]["bake"] = False
        self.cut_for(off)
        self.assertFalse(quality.sample_info(self.tdir)["baked"])
        self.cut_for(FEL)
        self.assertTrue(quality.sample_info(self.tdir)["baked"])
        self.assertEqual(len(self.cuts), cuts)

    def test_a_new_sample_drops_the_old_layers(self) -> None:
        self.cut_for(FEL, chunks=5)
        quality.sample_vpy(FEL, self.tdir)
        self.assertTrue(list(self.tdir.glob("el_*.hevc")))
        self.cut_for(FEL, chunks=5, force=True)
        self.assertEqual(list(self.tdir.glob("el_*.hevc")), [])


if __name__ == "__main__":
    unittest.main()
