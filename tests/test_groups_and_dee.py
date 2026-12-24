"""Release groups of the user, and the checks for tools that only some machines have."""

from __future__ import annotations

import os
import json
import os
import sys
import os
import tempfile
import os
import types
import os
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from engine import audio, compare, config, mux, paths, workflow  # noqa: E402


class Groups(unittest.TestCase):
    def load(self, text):
        with tempfile.TemporaryDirectory() as tmp:
            if text is not None:
                (Path(tmp) / "groups.json").write_text(text, encoding="utf-8")
            with mock.patch.object(paths, "TOOLS", Path(tmp)), mock.patch.dict(os.environ, {"ENKODE_GROUPS": ""}):
                return config._load_groups()

    def test_the_file_and_its_fallback(self):
        default = {"Small": "compact", "Clear": "transparent"}
        self.assertEqual(self.load('{"MYGRP": "any"}'), {"MYGRP": "any"})
        for text in (None, "", "[]", "{}", '{"MYGRP": "big"}', '{"a-b": "any"}'):
            self.assertEqual(self.load(text), default, text)

    def test_one_group_for_both_tiers(self):
        with mock.patch.object(config, "TIER_GROUP", {"MYGRP": "any"}):
            self.assertTrue(config.group_fits("MYGRP", "compact") and config.group_fits("MYGRP", "transparent"))
            self.assertFalse(config.group_fits("Clear", "transparent"))
            self.assertEqual((config.group_for("compact"), config.group_for("transparent")), ("MYGRP", "MYGRP"))
            self.assertIsNone(config.group_tier("MYGRP"))
            self.assertEqual(config.name_group("Film.2020.x264-MYGRPv2"), ("MYGRP", "v2"))
            self.assertEqual(config.film_tier({"name": "Film.2020.x264-MYGRP"}), "transparent")

    def test_the_default_groups_keep_their_tier(self):
        self.assertEqual((config.group_for("compact"), config.group_for("transparent")), ("Small", "Clear"))
        self.assertFalse(config.group_fits("Small", "transparent"))

    def test_mux_takes_the_group_of_the_user(self):
        cfg = {"name": "Film.2020.1080p.BluRay.x264-MYGRP", "tier": "compact", "codec": "x264"}
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(config, "TIER_GROUP", {"MYGRP": "any"}), \
                mock.patch.object(mux, "TIER_GROUP", {"MYGRP": "any"}):
            mux.check_name_tier(cfg, Path(tmp))
            with self.assertRaises(SystemExit):
                mux.check_name_tier(dict(cfg, name="Film.2020.1080p.BluRay.x264-Clear"), Path(tmp))


class Tools(unittest.TestCase):
    CFG = {"audio": [{"track": 0, "engine": "flac"}, {"track": 1, "engine": "deew"}, {"track": 2, "engine": "shim", "done": True}]}

    def test_a_missing_dee_is_said_before_the_encode(self):
        with mock.patch.object(paths, "DEE_DDP_ENC", Path("nowhere/dee/dee_ddp_encoder")):
            found = audio.dee_problems(self.CFG)
            self.assertEqual(len(found), 1)
            self.assertTrue(found[0].startswith("audio track 2 needs DEE"))
            self.assertEqual(audio.dee_problems({"audio": self.CFG["audio"][:1]}), [])
        with mock.patch.object(paths, "DEE_DDP_ENC", Path(__file__)):
            self.assertEqual(audio.dee_problems(self.CFG), [])

    def test_a_plain_x265_cannot_do_the_default_aq_mode(self):
        def version(text):
            return mock.patch.object(workflow.subprocess, "run", lambda *a, **k: types.SimpleNamespace(stdout="", stderr=text))
        cfg = {"codec": "x265", "name": "F-Clear", "video": {}}
        with mock.patch.object(paths, "IS_WINDOWS", False):
            with version("x265 [info]: HEVC encoder version 4.1+1"):
                self.assertEqual(len(workflow.aq_problems(cfg)), 1)
                self.assertEqual(workflow.aq_problems(dict(cfg, video={"tune": {"aq-mode": 4}})), [])
                self.assertEqual(workflow.aq_problems(dict(cfg, codec="x264")), [])
            with version("HEVC encoder version 4.3+22+73 [Mod by Patman]"):
                self.assertEqual(workflow.aq_problems(cfg), [])

    def test_the_compare_script_knows_where_its_helper_is(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertTrue(compare.refresh_compare_script(tmp))
            text = (Path(tmp) / "compare_files.vpy").read_text(encoding="utf-8")
            line = next(x for x in text.splitlines() if x.startswith("sys.path.insert"))
            self.assertIn(json.dumps(str(paths.ENGINE_DIR / "vs"))[1:-1].replace("\\\\", "\\").split("\\")[-1], line)
            scope = {"sys": types.SimpleNamespace(path=[])}
            exec(line, scope)  # noqa: S102 - the line this engine just wrote
            self.assertEqual(Path(scope["sys"].path[0]), paths.ENGINE_DIR / "vs")
            self.assertFalse(compare.refresh_compare_script(tmp))


if __name__ == "__main__":
    unittest.main()
