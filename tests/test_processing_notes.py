"""Generated description notes for the processing applied to the picture."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import description  # noqa: E402


class ProcessingNotes(unittest.TestCase):
    def notes(self, video, info=None, **cfg_top):
        cfg = {"codec": "x264", "chapters": False, "video": video, "info": info or {}, **cfg_top}
        with tempfile.TemporaryDirectory() as tmp:
            return dict(description.video_notes(cfg, Path(tmp)))

    def dv_note(self, video, info, state=None, method="map"):
        cfg = {"codec": "x265", "chapters": False, "video": video, "info": info}
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(description, "bake_method", return_value=method):
            d = Path(tmp)
            if state is not None:
                (d / "encode.json").write_text(json.dumps(state), encoding="utf-8")
            return dict(description.video_notes(cfg, d)).get("dv", "")

    def test_crop_and_resize_are_written_from_the_real_dimensions(self):
        crop_only = self.notes({"info": {}, "crop": [238, 238, 0, 0], "width": 1444, "height": 1080},
                               {"width": 1920, "height": 1080})
        self.assertEqual(crop_only, {"crop": "Cropped 238 px from left and right (1444x1080 active picture)."})
        downscale = self.notes({"crop": [0, 0, 0, 0], "width": 1920, "height": 1080, "resize": "Spline36"},
                               {"width": 3840, "height": 2160})
        self.assertEqual(downscale, {"resize": "Resized from 3840x2160 to 1920x1080 with Spline36 and error diffusion dither."})
        both = self.notes({"crop": [100, 120, 40, 20], "width": 1920, "height": 1080, "resize": "Lanczos",
                           "dither": "none"}, {"width": 3840, "height": 2160})
        self.assertEqual(both, {
            "crop": "Cropped 100 px left, 120 px right and 40 px top, 20 px bottom (3620x2100 active picture).",
            "resize": "Resized from 3620x2100 to 1920x1080 with Lanczos.",
        })
        self.assertEqual(self.notes({"crop": [0, 0, 0, 0], "width": 1920, "height": 1080}, {"width": 1920, "height": 1080}), {})
        self.assertEqual(self.notes({"crop": [0, 0, 0, 0], "width": 1920, "height": 1080}, {}), {})

    def test_deinterlace_methods(self):
        self.assertEqual(
            self.notes({"filters": {"deinterlace": {"method": "tivtc", "tff": True}}})["deinterlace"],
            "Inverse telecine with TIVTC (TFF): fields matched and duplicate frames removed.",
        )
        self.assertEqual(
            self.notes({"filters": {"deinterlace": {"method": "tivtc", "tff": False, "decimate": False}}})["deinterlace"],
            "Field matching with TIVTC (BFF), without decimation.",
        )
        self.assertEqual(
            self.notes({"filters": {"deinterlace": {"method": "qtgmc", "preset": "Slower", "tff": True}}})["deinterlace"],
            "Deinterlaced with QTGMC (Slower preset, TFF).",
        )
        self.assertEqual(
            self.notes({"filters": {"deinterlace": {"method": "qtgmc", "fpsdivisor": 1}}})["deinterlace"],
            "Deinterlaced with QTGMC (Slower preset, TFF, full frame rate).",
        )
        self.assertEqual(self.notes({"filters": {"deinterlace": None}}), {})
        # A FEL bake uses its own picture path; the normal script's deinterlace is not applied there.
        self.assertEqual(self.notes({"bake": True, "filters": {"deinterlace": {"method": "tivtc"}}}, codec="x265"), {})

    def test_custom_filter_stages_name_the_effects_they_use(self):
        notes = self.notes({"filters": {
            "pre": ["# deband here? no: this is a comment", "clip = core.f3kdb.Deband(clip, range=15)",
                    "clip = havsfunc.QTGMC(clip) if False else clip"],
            "post": ["clip = core.grain.Add(clip, var=1.5)"],
        }})
        self.assertEqual(notes["filters-pre"],
                         "Custom filters before cropping and resizing: debanding, plus other adjustments.")
        self.assertEqual(notes["filters-post"], "Custom filters after resizing: grain.")

    def test_unknown_custom_filters_still_get_a_generic_note(self):
        notes = self.notes({"filters": {"pre": ["clip = myHelper(clip)"], "post": ["clip = otherHelper(clip)"]}})
        self.assertEqual(notes["filters-pre"], "Custom VapourSynth filters applied before cropping and resizing.")
        self.assertEqual(notes["filters-post"], "Custom VapourSynth filters applied after resizing.")
        self.assertEqual(self.notes({"filters": {"pre": ["# only a comment"], "post": []}}), {})

    def test_hdr10_and_hdr10plus_are_named(self):
        notes = self.notes({"hdr": True, "dv": False}, {"hdr10plus": True}, codec="x265")
        self.assertEqual(notes["hdr10"], "HDR10 (PQ, BT.2020) kept from the source.")
        self.assertEqual(notes["hdr10plus"], "HDR10+ dynamic metadata from the source is kept.")
        self.assertNotIn("hdr10plus", self.notes({"hdr": True}, {"hdr10plus": True}, codec="x264"))

    def test_import_recognizes_the_new_generated_notes(self):
        notes = self.notes({"hdr": True, "crop": [2, 2, 0, 0], "width": 1916, "height": 1080,
                            "filters": {"pre": ["clip = core.f3kdb.Deband(clip, range=15)"],
                                        "post": ["clip = core.grain.Add(clip, var=1.5)"]}},
                           {"width": 1920, "height": 1080})
        for key, text in notes.items():
            with self.subTest(key):
                self.assertEqual(description.note_key(text), key)

    def test_mel_and_single_layer_sources_say_that_no_bake_is_needed(self):
        mel = self.dv_note({"dv": True}, {"dv_profile": 7, "dv_el": "MEL"})
        self.assertEqual(
            mel,
            "Dolby Vision profile 8.1 falling back to HDR10 on non compliant devices. "
            "The source is profile 7 MEL; the EL is minimal, so no bake is required.",
        )
        self.assertEqual(description.note_key(mel), "dv")
        for profile in (5, 8):
            with self.subTest(profile=profile):
                note = self.dv_note({"dv": True}, {"dv_profile": profile})
                self.assertIn("The source is single-layer profile %d; no EL bake is required." % profile, note)
                self.assertEqual(description.note_key(note), "dv")

    def test_fel_says_whether_the_enhancement_layer_was_baked(self):
        baked = self.dv_note({"dv": True, "bake": True}, {"dv_profile": 7, "dv_el": "FEL"}, method="map")
        self.assertIn("The source is profile 7 FEL and the EL was baked in with vs-nlq.", baked)
        other_method = self.dv_note({"dv": True, "bake": True}, {"dv_profile": 7, "dv_el": "FEL"}, method="fel")
        self.assertIn("The source is profile 7 FEL and the EL was baked in with FelBaker.", other_method)
        skipped = self.dv_note({"dv": True}, {"dv_profile": 7, "dv_el": "FEL"})
        self.assertIn("The source is profile 7 FEL; the EL was not baked in (only the base layer was encoded).", skipped)
        self.assertEqual(description.note_key(skipped), "dv")

    def test_the_last_encode_decides_whether_the_el_was_baked(self):
        info = {"dv_profile": 7, "dv_el": "FEL"}
        skipped = self.dv_note({"dv": True, "bake": True}, info,
                               state={"finished": "2026-12-27 20:00", "output": "video.hevc"})
        self.assertIn("the EL was not baked in (only the base layer was encoded).", skipped)
        baked = self.dv_note({"dv": True, "bake": False}, info,
                             state={"finished": "2026-12-27 20:00", "output": "video_dv.hevc"})
        self.assertIn("the EL was baked in with vs-nlq.", baked)


if __name__ == "__main__":
    unittest.main()
