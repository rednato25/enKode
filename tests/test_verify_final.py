"""Tests for the final verifier (_engines/verify_final.py)."""

from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock


ROOT = Path(__file__).resolve().parents[1]
ENGINE_DIR = ROOT / "_engines"
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

import verify_final as vf  # noqa: E402
from engine import config, hdr, mux, paths  # noqa: E402


FAKE_FFPROBE = "fake-ffprobe"
FAKE_MKVMERGE = "fake-mkvmerge"
FAKE_MKVEXTRACT = "fake-mkvextract"
FAKE_MKVPROPEDIT = "fake-mkvpropedit"


class FakeRun:
    """In-process replacement for subprocess-backed tool calls."""

    def __init__(self) -> None:
        self.commands: list[list[str]] = []
        self.duration_text = "60.000000\n"
        self.video = {
            "codec_name": "h264",
            "profile": "High",
            "level": 41,
            "width": 1920,
            "height": 1080,
            "pix_fmt": "yuv420p",
            "r_frame_rate": "24000/1001",
            "nb_frames": "1440",
        }
        self.side_data: list[dict] = []
        self.audio = [
            {
                "codec_name": "ac3",
                "profile": "Dolby Digital",
                "channels": 6,
                "bit_rate": "384000",
                "tags": {"language": "eng"},
                "disposition": {"default": 1},
            }
        ]
        self.track_streams = [
            {
                "index": 1,
                "codec_type": "audio",
                "codec_name": "ac3",
                "tags": {"DURATION": "00:01:00.000", "language": "eng"},
            },
            {
                "index": 2,
                "codec_type": "subtitle",
                "codec_name": "subrip",
                "tags": {"DURATION": "00:01:00.000", "language": "eng"},
            },
        ]
        self.subtitles = [
            {
                "codec_name": "subrip",
                "tags": {"language": "eng"},
                "disposition": {"default": 0, "forced": 0},
            }
        ]
        self.chapters = [{"id": 0, "start_time": "0.000000", "end_time": "60.000000"}]
        self.mkv_tracks: list[dict] = []
        self.attachments: list[dict] = []
        self.source_title = "10667 kbps\n"
        self.frames: list[dict] = []
        self.tags_xml = (
            "<Tags><Tag><Simple><Name>IMDB</Name><String>tt1234567</String></Simple>"
            "<Simple><Name>TMDB</Name><String>movie/123</String></Simple></Tag></Tags>\n"
        )

    def __call__(self, args: list[str]) -> vf.ToolResult:
        args = [str(part) for part in args]
        self.commands.append(args)
        tool = Path(args[0]).name.lower()
        if tool == FAKE_FFPROBE:
            return self._ffprobe(args)
        if tool == FAKE_MKVMERGE:
            return vf.ToolResult(
                0,
                json.dumps(
                    {"tracks": self.mkv_tracks, "attachments": self.attachments}
                ),
            )
        if tool == FAKE_MKVEXTRACT:
            return vf.ToolResult(0, self.tags_xml)
        if tool == FAKE_MKVPROPEDIT and "--delete-attachment" in args:
            wanted = args[args.index("--delete-attachment") + 1]
            self.attachments = [
                attachment
                for attachment in self.attachments
                if str(attachment.get("id")) != str(wanted)
            ]
            return vf.ToolResult(0)
        return vf.ToolResult(1, "", f"unexpected tool invocation: {args}")

    def _ffprobe(self, args: list[str]) -> vf.ToolResult:
        if "-show_frames" in args:
            return vf.ToolResult(0, json.dumps({"frames": self.frames}))
        if "-show_chapters" in args:
            return vf.ToolResult(0, json.dumps({"chapters": self.chapters}))
        if "-show_entries" in args:
            entries = args[args.index("-show_entries") + 1]
            if entries == "stream_side_data":
                return vf.ToolResult(
                    0,
                    json.dumps(
                        {"streams": [{"side_data_list": self.side_data}]}
                    ),
                )
            if entries == "format=duration":
                return vf.ToolResult(0, self.duration_text)
            if entries.startswith("stream=index,codec_type,codec_name"):
                return vf.ToolResult(
                    0, json.dumps({"streams": self.track_streams})
                )
            if entries == "stream_tags=title":
                return vf.ToolResult(0, self.source_title)
        if "-select_streams" in args:
            selector = args[args.index("-select_streams") + 1]
            if selector == "v:0":
                return vf.ToolResult(0, json.dumps({"streams": [self.video]}))
            if selector == "a":
                return vf.ToolResult(0, json.dumps({"streams": self.audio}))
            if selector == "s":
                return vf.ToolResult(0, json.dumps({"streams": self.subtitles}))
        return vf.ToolResult(
            1, "", "unexpected ffprobe invocation: " + " ".join(args)
        )


def make_fixture(root: Path, *, attachments: list[dict] | None = None) -> tuple[Path, FakeRun, Path]:
    work = root / "work"
    film_dir = work / "Film.2020.1080p.BluRay.DD5.1.x264-Small"
    film_dir.mkdir(parents=True)
    final = film_dir / "Film.2020.1080p.BluRay.DD5.1.x264-Small.mkv"
    final.write_bytes(b"not-real-media")
    source = root / "source.mkv"
    source.write_bytes(b"not-real-media")
    source_title = "10667 kbps"
    (film_dir / "film.json").write_text(
        json.dumps(
            {"name": final.stem, "codec": "x264", "crf": 20, "source": str(source)}
        ),
        encoding="utf-8",
    )
    (film_dir / "encode.json").write_text(
        json.dumps({"rc": "crf", "crf": 20}), encoding="utf-8"
    )
    log = "\n".join(
        [
            "x264 [info]: frame I:60    Avg QP:18.00  size:100000",
            "x264 [info]: frame P:480   Avg QP:20.00  size: 50000",
            "x264 [info]: frame B:900   Avg QP:9.00   size: 30000",
            "x264 [info]: consecutive B-frames: 5.0% 10.0% 85.0%",
            "encoded 1440 frames, 24.00 fps, 8000.00 kb/s, duration 0:01:00.00",
        ]
    ) + "\n"
    (film_dir / "x264.log").write_text(log, encoding="utf-8")
    (film_dir / "plan.txt").write_text(
        "before\n[CRF result]\n  CRF used: 19\n  old line\n[after]\nkeep me\n",
        encoding="utf-8",
    )
    (work / "_releases.csv").write_text(vf.CSV_HEADER + "\n", encoding="utf-8")
    fake = FakeRun()
    fake.source_title = source_title + "\n"
    if attachments:
        fake.attachments = [dict(attachment) for attachment in attachments]
    return final, fake, source


def cli_args(final: Path, *extra: str) -> list[str]:
    # always name the work root: the default one is the real folder with the real _releases.csv
    return [
        "--file",
        str(final),
        "--work-root",
        str(final.parent.parent),
        "--ffprobe",
        FAKE_FFPROBE,
        "--mkvmerge",
        FAKE_MKVMERGE,
        "--mkvextract",
        FAKE_MKVEXTRACT,
        "--mkvpropedit",
        FAKE_MKVPROPEDIT,
        *extra,
    ]


class PureHelperTests(unittest.TestCase):
    def test_duration_fraction_and_number_helpers(self) -> None:
        self.assertAlmostEqual(vf.parse_fraction("24000/1001"), 23.976023976, places=6)
        self.assertEqual(vf.parse_fraction("bad"), 0.0)
        self.assertEqual(vf.parse_fraction("1/0"), 0.0)
        self.assertEqual(vf.parse_duration_tag("01:02:03.5"), 3723.5)
        self.assertIsNone(vf.parse_duration_tag("n/a"))
        self.assertEqual(vf.format_clock(3723.5), "01:02:03")
        self.assertEqual(vf.format_trimmed(23.976, 3), "23.976")
        self.assertEqual(vf.format_trimmed(24.0, 3), "24")
        self.assertEqual(vf.ps_int(2.5), 2)
        self.assertEqual(vf.ps_int(3.5), 4)
        self.assertEqual(vf.ps_int("8000.6"), 8001)
        self.assertEqual(vf.format_scalar(18.0), "18")

    def test_name_claims_and_dv_compatibility(self) -> None:
        self.assertEqual(
            vf.claimed_codec_from_name("Film.2019.1080p.BluRay.x265-Clear"), "x265"
        )
        self.assertEqual(vf.claimed_codec_from_name("Film.avc-Small"), "avc")
        self.assertIsNone(vf.claimed_codec_from_name("Film.2019-Small"))
        self.assertEqual(vf.claimed_resolution_from_name("Film.2160p-Small"), 2160)
        self.assertEqual(vf.claimed_resolution_from_name("Film.720p-Small"), 720)
        self.assertIsNone(vf.claimed_resolution_from_name("Film-Small"))
        self.assertEqual(vf.dv_compat_kind(1), "DV + HDR10 compatible")
        self.assertEqual(vf.dv_compat_kind(4), "DV + HLG compatible")
        self.assertEqual(vf.dv_compat_kind("0"), "DV without compatibility layer")

    def test_flac_signatures(self) -> None:
        self.assertEqual(
            vf.decode_codec_private_data("7265666572656e6365"), "reference"
        )
        self.assertEqual(
            vf.flac_encoder_verdict("reference libFLAC 1.4.3 20230623"),
            ("ok", "libFLAC 1.4.3"),
        )
        self.assertEqual(
            vf.flac_encoder_verdict("encoder Lavf60.16.100"), ("ffmpeg", "Lavf60.16.100")
        )
        self.assertEqual(vf.flac_encoder_verdict(""), ("unknown", None))

    def test_log_statistics_and_summary_parsing(self) -> None:
        text = (
            "x265 [info]: frame I: 1, Avg QP:1.00\n"
            "noise\n"
            "x265 [info]: frame I: 2, Avg QP:2.00\n"
            "x265 [info]: frame P: 3\n"
            "encoded 6 frames in 1.0s (6.0 fps), 100.00 kb/s\n"
            "x265 [info]: frame I: 9\n"
            "x265 [info]: frame B: 9\n"
            "encoded 18 frames in 2.0s (9.0 fps), 200.00 kb/s\n"
        )
        self.assertEqual(
            vf.extract_stat_lines(text),
            [
                "x265 [info]: frame I: 9",
                "x265 [info]: frame B: 9",
                "encoded 18 frames in 2.0s (9.0 fps), 200.00 kb/s",
            ],
        )
        self.assertEqual(
            vf.parse_encode_summary("encoded 1440 frames, 24.00 fps, 8000.00 kb/s, duration 1"),
            (1440, 24.0, 8000.0),
        )
        self.assertEqual(
            vf.parse_encode_summary(
                "encoded 162737 frames in 55624.48s (2.93 fps), 23736.79 kb/s, Avg QP:21.63"
            ),
            (162737, 2.93, 23736.79),
        )
        self.assertIsNone(vf.parse_encode_summary("nothing here"))
        self.assertEqual(vf.last_bqp("frame B: 5, Avg QP:21.85\nframe B: 6 Avg QP:22.5\n"), 22.5)

    def test_starved_targets_and_verdicts(self) -> None:
        self.assertEqual(vf.starved_targets(9.0, 10.667, "h264"), (8.0, 8.0, 8.0))
        self.assertEqual(vf.starved_targets(9.0, 10.667, "hevc"), (8.0, 8.0, 9.0))
        self.assertEqual(vf.starved_targets(5.0, 10.0, "h264"), (7.5, 5.0, 5.0))
        self.assertIsNone(vf.starved_targets(None, 10.0, "h264"))
        self.assertIsNone(vf.starved_targets(9.0, None, "h264"))
        self.assertEqual(vf.verdict_kind(0.5, 8.0), "close")
        self.assertEqual(vf.verdict_kind(-1.0, 8.0), "under")
        self.assertEqual(vf.verdict_kind(1.0, 8.0), "over")

    def test_crf_blocks_and_plan_update_helpers(self) -> None:
        lines = [
            "before",
            "[CRF result]",
            "  old",
            "[next section]",
            "keep me",
        ]
        self.assertEqual(vf.strip_crf_block(lines), ["before", "[next section]", "keep me"])
        block = vf.build_crf_block("20", 8000.4, 9.0, 8.0, 8.0)
        self.assertEqual(
            block,
            [
                "[CRF result]",
                "  CRF used: 20",
                "  bitrate: 8000 kbps",
                "  B Avg QP: 9.00  ->  target 8.0 Mbps",
                "  verdict: 8.0 Mbps (0.0 vs target)",
            ],
        )
        self.assertEqual(vf.build_crf_block("18.4", 20604.2, 20.88, None, 20.6),        # the source bitrate is unknown
                         ["[CRF result]", "  CRF used: 18.4", "  bitrate: 20604 kbps", "  B Avg QP: 20.88"])
        self.assertEqual(
            vf.extract_crf_used(
                "x265 [INFO]: Rate Control / qCompress : CRF-18.2 / 0.60", "20"
            ),
            "18.2",
        )
        self.assertEqual(vf.extract_crf_used("--crf 19.9", "20"), "19.9")
        self.assertEqual(vf.extract_crf_used("", "20"), "20")
        self.assertEqual(vf.release_crf_value("", "2-pass 18000"), "")
        self.assertEqual(vf.release_crf_value("", "18.2"), "18.2")

    def test_release_row_helpers(self) -> None:
        self.assertTrue(vf.is_release_name("Film.1080p.x264-Small"))
        self.assertTrue(vf.is_release_name("Film.1080p.x264-Clearv2"))
        self.assertTrue(vf.is_release_name("Film.1080p.x264-Small"))
        self.assertFalse(vf.is_release_name("Film.1080p.x264-NoGroup"))
        self.assertFalse(vf.is_release_name("Film.1080p.x264-Clear222"))
        self.assertEqual(
            vf.release_candidates("Film.1080p.x264-Small"),
            ["Film.1080p.x264-Small", "Film.1080p.REPACK.x264-Small"],
        )
        self.assertEqual(
            vf.release_candidates("Film.1080p.REPACK.x264-Small"),
            ["Film.1080p.REPACK.x264-Small", "Film.1080p.x264-Small"],
        )
        rows = [
            vf.CSV_HEADER,
            "Film.1080p.REPACK.x264-Small,compact,x264,DD5.1,BluRay,REPACK,20,rec,8000,9.00,10667,2026-01-01",
        ]
        self.assertEqual(
            vf.find_release_row(rows, "Film.1080p.x264-Small"),
            (1, "Film.1080p.REPACK.x264-Small"),
        )
        self.assertEqual(vf.find_release_row([vf.CSV_HEADER], "Missing-Small"), (-1, "Missing-Small"))

    def test_tags_and_source_helpers(self) -> None:
        found = vf.parse_tags_text(
            "<Tag><Simple><Name>imdb</Name><String> tt123 </String></Simple>"
            "<Simple><Name>TMDB</Name><String>movie/5</String></Simple>"
            "<Simple><Name>TVDB2</Name><String>movies/7</String></Simple></Tag>"
        )
        self.assertEqual(
            found, {"IMDB": "tt123", "TMDB": "movie/5", "TVDB2": "movies/7"}
        )
        self.assertEqual(vf.parse_tags_text("no tags"), {})
        raw = '{"source":"D:\\\\films\\\\a.mkv"}'
        self.assertEqual(
            vf.source_from_film_json(raw, None), "D:\\films\\a.mkv"
        )
        self.assertEqual(
            vf.source_from_film_json("", {"source": "/home/me/a.mkv"}),
            "/home/me/a.mkv",
        )
        self.assertEqual(vf.source_from_film_json("", None), "")


class CliBasicsTests(unittest.TestCase):
    def test_missing_file_is_an_error_without_tools(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "missing.mkv"
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                code = vf.main(["--file", str(missing)])
            text = output.getvalue()
            self.assertNotEqual(code, 0)
            self.assertRegex(text, r"(?m)^\s*ERROR\s+File not found:")

    def test_parser_exposes_contract_options(self) -> None:
        help_text = vf.build_parser().format_help()
        for option in (
            "--file",
            "--no-prompt",
            "--ffprobe",
            "--mkvmerge",
            "--mkvextract",
            "--mkvpropedit",
            "--group",
        ):
            self.assertIn(option, help_text)


class FakeFlowTests(unittest.TestCase):
    def run_cli(
        self,
        final: Path,
        fake: FakeRun,
        *extra: str,
        stdin: object | None = None,
    ) -> tuple[int, str]:
        stdout = io.StringIO()
        patches = [mock.patch.object(vf, "run_tool", new=fake)]
        if stdin is not None:
            patches.append(mock.patch.object(sys, "stdin", new=stdin))
        with contextlib.ExitStack() as stack:
            for active in patches:
                stack.enter_context(active)
            with contextlib.redirect_stdout(stdout):
                code = vf.main(cli_args(final, *extra))
        return code, stdout.getvalue()

    def test_happy_path_writes_plan_and_release_row_only(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            final, fake, _source = make_fixture(root)
            film_dir = final.parent
            work = film_dir.parent
            original_final = final.read_bytes()

            code, text = self.run_cli(final, fake, "--no-prompt", stdin=io.StringIO(""))

            self.assertEqual(code, 0, text)
            self.assertIn("[video]", text)
            self.assertIn("[name vs stream]", text)
            self.assertIn("[audio]", text)
            self.assertIn("[subtitles] 1", text)
            self.assertIn("[chapters] 1", text)
            self.assertIn("[log]", text)
            self.assertIn("[starved]  B QP vs 75% of source", text)
            self.assertIn("close to target", text)
            self.assertIn("In plan.txt: [CRF result] written.", text)
            self.assertIn("[releases.csv] row written:", text)
            self.assertIn("  IMDB   tt1234567", text)
            self.assertTrue(text.rstrip().endswith("OK: nothing to fix."))

            self.assertEqual(
                (film_dir / "plan.txt").read_text(encoding="utf-8").splitlines(),
                [
                    "before",
                    "[after]",
                    "keep me",
                    "[CRF result]",
                    "  CRF used: 20",
                    "  bitrate: 8000 kbps",
                    "  B Avg QP: 9.00  ->  target 8.0 Mbps",
                    "  verdict: 8.0 Mbps (0.0 vs target)",
                ],
            )
            rows = (work / "_releases.csv").read_text(encoding="utf-8").splitlines()
            self.assertEqual(
                rows,
                [
                    vf.CSV_HEADER,
                    "Film.2020.1080p.BluRay.DD5.1.x264-Small,compact,x264,DD5.1,"
                    "BluRay,,20,,8000,9.00,10667,"
                    + date.today().strftime("%Y-%m-%d"),
                ],
            )
            self.assertEqual(final.read_bytes(), original_final)
            self.assertFalse((film_dir / "final_verify.json").exists())

    def test_audio_that_ends_before_the_film_is_the_source_not_an_error(self):
        # Death.by.Hanging: the first mono mix lasts 01:58:05.355, the film 01:58:12.096.
        with tempfile.TemporaryDirectory() as tmp:
            final, fake, _source = make_fixture(Path(tmp))
            fake.track_streams[0]["tags"]["DURATION"] = "00:00:53.300"

            code, text = self.run_cli(final, fake, "--no-prompt", stdin=io.StringIO(""))

            self.assertEqual(code, 0, text)
            self.assertIn(
                "ok    audio #1 ac3 (eng): 00:00:53 (6.7s under the film of 00:01:00)",
                text,
            )
            self.assertNotIn("truncated or wrong", text)
            self.assertNotIn("ERROR", text)
            self.assertTrue(text.rstrip().endswith("OK: nothing to fix."))

    def test_forced_lines_may_end_early(self) -> None:
        for title, forced, wanted in (("French (France) Forced", 0, False), ("French", 1, False), ("French", 0, True)):
            with self.subTest(title=title, forced=forced), tempfile.TemporaryDirectory() as tmp:
                final, fake, _source = make_fixture(Path(tmp))
                fake.video["tags"] = {"DURATION": "02:23:46.000"}
                fake.track_streams = [{"index": 7, "codec_type": "subtitle", "codec_name": "subrip", "disposition": {"forced": forced},
                                       "tags": {"DURATION": "00:29:57.000", "language": "fre", "title": title}}]
                _code, text = self.run_cli(final, fake, "--no-prompt", stdin=io.StringIO(""))
                self.assertEqual("check whether it is complete" in text, wanted, text)

    def test_audio_more_than_30_s_off_is_a_warning_with_what_the_source_says(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            final, fake, source = make_fixture(Path(tmp))
            fake.video["tags"] = {"DURATION": "01:00:00.000"}
            fake.track_streams = [dict(fake.track_streams[0], tags={"DURATION": "00:59:25.000", "language": "eng"}),
                                  dict(fake.track_streams[0], index=2, tags={"DURATION": "01:00:29.000", "language": "eng"}),
                                  dict(fake.track_streams[0], index=3, tags={"DURATION": "01:00:40.000", "language": "fre"})]
            fake.audio = fake.audio + [dict(fake.audio[0], disposition={"default": 0})] * 2
            for lengths, notes in ((None, ("", "")),
                                   ([3565.0, 3629.0, 3640.0], ("; the source track is equally short", "; the source track is equally long")),
                                   ([3600.0, 3600.0, 3600.0], ("; the source track lasts 01:00:00", "; the source track lasts 01:00:00"))):
                with self.subTest(lengths=lengths):
                    config.update_film(final.parent, lambda c: c.update(audio=[
                        {"track": 0, "engine": "copy"}, {"track": 1, "engine": "skip"}, {"track": 2, "engine": "copy"},
                        {"track": 3, "engine": "copy"}] if lengths else []))
                    asked = []
                    with mock.patch.object(vf.audio_rules, "_source_track",
                                           side_effect=lambda path, index: (asked.append((path, index)), ({}, lengths[index - (index > 0)]))[1]):
                        code, text = self.run_cli(final, fake, "--no-prompt", stdin=io.StringIO(""))
                    self.assertEqual(code, 0, text)
                    self.assertIn("  WARNING audio #1 ac3 (eng) is 35 s shorter than the film: 00:59:25, the film 01:00:00%s\n" % notes[0], text)
                    self.assertIn("  WARNING audio #3 ac3 (fre) is 40 s longer than the film: 01:00:40, the film 01:00:00%s\n" % notes[1], text)
                    self.assertNotIn("WARNING audio #2", text)
                    self.assertEqual(asked, [(source, 0), (source, 3)] if lengths else [])

    def test_the_tier_comes_from_the_release_group_not_from_a_word_in_the_title(self) -> None:
        def text(name, kbps, tier=None):
            with tempfile.TemporaryDirectory() as tmp:
                final, fake, _source = make_fixture(Path(tmp))
                config.update_film(final.parent, lambda c: c.update(tier=tier))
                log = final.parent / "x264.log"
                log.write_text(log.read_text(encoding="utf-8").replace("8000.00 kb/s", "%d.00 kb/s" % kbps), encoding="utf-8")
                named = final.with_name(name + ".mkv")
                final.rename(named)
                return self.run_cli(named, fake, "--no-prompt", stdin=io.StringIO(""))[1]
        groups = {"Tiny": "compact", "Big": "transparent", "Both": "any"}
        too_big, too_small = "ERROR Compact but 15000 kbps > 12000", "WARNING Transparent but 8000 kbps < 12000"
        with mock.patch.object(config, "TIER_GROUP", groups):
            for name, kbps, tier, want in (
                ("Small.Things.2020.1080p.BluRay.DD5.1.x264-Big", 15000, None, None),
                ("Clear.and.Present.Danger.1994.1080p.BluRay.DD5.1.x264-Tiny", 8000, None, None),
                ("Film.2020.1080p.BluRay.DD5.1.x264-Tiny", 15000, None, too_big),
                ("Film.2020.1080p.BluRay.DD5.1.x264-tinyv2", 15000, None, too_big),
                ("Film.2020.1080p.BluRay.DD5.1.x264-Big", 8000, None, too_small),
                ("Film.2020.1080p.BluRay.DD5.1.x264-Both", 8000, "transparent", too_small),
                ("Film.2020.1080p.BluRay.DD5.1.x264-Both", 15000, "compact", too_big),
                ("Film.2020.1080p.BluRay.DD5.1.x264-Both", 8000, "compact", None),
            ):
                with self.subTest(name=name, kbps=kbps):
                    said = text(name, kbps, tier)
                    if want:
                        self.assertIn(want, said)
                    else:
                        self.assertNotRegex(said, "Compact but|Transparent but")

    def test_a_name_from_the_engine_is_right_for_the_finished_file(self) -> None:
        for tag, codec, channels, layout, profile in (
            ("DTSHDMA5.1", "dts", 6, "5.1(side)", "DTS-HD MA"), ("DTSX7.1", "dts", 8, "7.1", "DTS-HD MA + DTS:X"),
            ("DDP3.1", "eac3", 4, "3.1", ""), ("DDP7.0", "eac3", 7, "7.0", "")):
            with self.subTest(tag), tempfile.TemporaryDirectory() as tmp:
                final, fake, _source = make_fixture(Path(tmp))
                fake.audio[0].update(codec_name=codec, channels=channels, channel_layout=layout, profile=profile)
                named = final.with_name("Film.2020.1080p.BluRay.%s.x264-Small.mkv" % tag)
                final.rename(named)
                code, text = self.run_cli(named, fake, "--no-prompt", stdin=io.StringIO(""))
                self.assertEqual(code, 0, text)
                self.assertIn("audio from name: " + tag, text)

    def test_the_core_of_a_7_1_track_is_accepted_when_7_1_was_planned(self) -> None:
        for planned, want in (([{"track": 0, "engine": "deew", "fmt": "ddp", "label": "7.1", "channels": 8}], 0), ([], 1)):
            with self.subTest(planned=planned), tempfile.TemporaryDirectory() as tmp:
                final, fake, _source = make_fixture(Path(tmp))
                config.update_film(final.parent, lambda c: c.update(audio=planned))
                fake.audio[0].update(codec_name="eac3", channel_layout="5.1(side)")
                named = final.with_name("Film.2020.1080p.BluRay.DDP7.1.x264-Small.mkv")
                final.rename(named)
                code, text = self.run_cli(named, fake, "--no-prompt", stdin=io.StringIO(""))
                self.assertEqual(code, want, text)

    def test_the_plan_is_updated_without_a_known_source_bitrate(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            final, fake, source = make_fixture(Path(tmp))
            source.unlink()
            _code, text = self.run_cli(final, fake, "--no-prompt", stdin=io.StringIO(""))
            self.assertIn("In plan.txt: [CRF result] written.", text)
            plan = (final.parent / "plan.txt").read_text(encoding="utf-8")
            self.assertIn("  B Avg QP: 9.00\n", plan)
            self.assertNotIn("old line", plan)

    def test_read_only_writes_nothing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            final, fake, _source = make_fixture(Path(tmp))
            before = {p: p.read_bytes() for p in final.parent.parent.rglob("*") if p.is_file()}
            code, text = self.run_cli(final, fake, "--read-only", stdin=io.StringIO(""))
            self.assertEqual(code, 0, text)
            self.assertIn("close to target", text)
            self.assertEqual({p: p.read_bytes() for p in final.parent.parent.rglob("*") if p.is_file()}, before)

    def rows(self, final: Path) -> list[str]:
        return (final.parent.parent / "_releases.csv").read_text(encoding="utf-8").splitlines()

    def test_only_films_directly_under_the_work_root_are_logged(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            final, fake, _source = make_fixture(root)
            other = root / "elsewhere"
            other.mkdir()
            code, text = self.run_cli(final, fake, "--no-prompt", "--work-root", str(other), stdin=io.StringIO(""))
            self.assertEqual(code, 0, text)
            self.assertEqual(self.rows(final), [vf.CSV_HEADER])
            self.assertIn("[releases.csv] skip: not a film folder of", text)

    def test_test_folders_are_never_logged(self) -> None:
        self.assertTrue(vf.is_logged_film(Path("/w/Film/Film.mkv"), Path("/w")))
        for path, root in (
            ("/w/_x265_tests/Film/Film.mkv", "/w"),
            ("/w/Film/old_crf19/Film.mkv", "/w"),
            ("/w/_selftest/Film.mkv", "/w"),
            ("/films/_tests/work/Film/Film.mkv", "/films/_tests/work"),
        ):
            with self.subTest(path):
                self.assertFalse(vf.is_logged_film(Path(path), Path(root)))

    def test_the_recommended_crf_of_the_tests_is_logged(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            final, fake, _source = make_fixture(Path(tmp))
            (final.parent / "tests").mkdir()
            (final.parent / "tests" / "crf_points.json").write_text(
                json.dumps({"codec": "x264", "points": [[19, 9000, 20]], "recommended": 18.6}), encoding="utf-8")
            self.run_cli(final, fake, "--no-prompt", stdin=io.StringIO(""))
            self.assertEqual(self.rows(final)[1].split(",")[6:8], ["20", "18.6"])
            (final.parent / "tests" / "crf_points.json").unlink()
            self.run_cli(final, fake, "--no-prompt", stdin=io.StringIO(""))
            self.assertEqual(self.rows(final)[1].split(",")[7], "18.6")    # known value stays

    def test_wide_pictures_keep_their_resolution_name(self) -> None:
        # 2.75:1 at 1080p is 1920x698; the height alone said "not 1080p"
        for claimed, width, height, ok in (
            (1080, 1920, 1080, True), (1080, 1920, 698, True), (1080, 1440, 1080, True), (1080, 960, 540, False),
            (1080, 1280, 720, True), (1080, 1280, 536, False), (1080, 3840, 2160, False),
            (720, 1280, 464, True), (720, 1280, 366, True), (720, 640, 360, False), (720, 1920, 1080, False),
            (2160, 3840, 1396, True), (2160, 1920, 1080, False),
        ):
            with self.subTest(claimed=claimed, size=(width, height)):
                self.assertEqual(vf.resolution_matches(claimed, width, height), ok)

    def test_source_tag(self) -> None:
        for name, want in (
            ("Show.S01E01.1080p.WEBRip.DD5.1.x264-Clear", "WEBRip"),
            ("Show.S01E01.1080p.WEB-DL.DD5.1.x264-Clear", "WEB-DL"),
            ("Film.2020.2160p.UHD.WEB-DL.DD5.1.x265-Clear", "WEB-DL"),
            ("Film.2020.1080p.UHD.BluRay.DD5.1.x265-Clear", "UHD.BluRay"),
            ("Film.2020.1080p.BluRay.DD5.1.x264-Clear", "BluRay"),
            ("Charlottes.Web.2006.1080p.BluRay.DD5.1.x264-Clear", "BluRay"),
        ):
            with self.subTest(name):
                self.assertEqual(vf.source_tag(name), want)

    def test_hdr10plus_in_the_name_must_be_in_the_stream(self) -> None:
        for side, code in (([{"side_data_type": "HDR Dynamic Metadata SMPTE2094-40 (HDR10+)"}], 0), ([], 1)):
            with self.subTest(side=side), tempfile.TemporaryDirectory() as tmp:
                final, fake, _source = make_fixture(Path(tmp))
                named = final.with_name("Film.2020.1080p.UHD.BluRay.HDR10+.DD5.1.x264-Small.mkv")
                final.rename(named)
                fake.frames = [{"color_transfer": "smpte2084", "side_data_list": side}]
                got, text = self.run_cli(named, fake, "--no-prompt", stdin=io.StringIO(""))
                self.assertEqual(got, code, text)

    def test_no_prompt_and_noninteractive_input_leave_attachments_alone(self) -> None:
        for extra, stdin in (
            (("--no-prompt",), io.StringIO("")),
            ((), io.StringIO("")),
        ):
            with self.subTest(extra=extra), tempfile.TemporaryDirectory() as tmp:
                final, fake, _source = make_fixture(
                    Path(tmp),
                    attachments=[
                        {
                            "id": 1,
                            "file_name": "cover.jpg",
                            "content_type": "image/jpeg",
                        }
                    ],
                )
                original = final.read_bytes()
                code, text = self.run_cli(final, fake, *extra, stdin=stdin)
                self.assertEqual(code, 1, text)
                self.assertRegex(
                    text, r"(?m)^\s*ERROR\s+1 attachments in file:$"
                )
                self.assertIn("id 1: cover.jpg (image/jpeg)", text)
                self.assertIn("file not touched", text)
                self.assertFalse(
                    any(
                        Path(command[0]).name.lower() == FAKE_MKVPROPEDIT
                        for command in fake.commands
                    )
                )
                self.assertEqual(final.read_bytes(), original)
                self.assertEqual(len(fake.attachments), 1)

    def test_interactive_yes_removes_attachments_and_clears_error(self) -> None:
        class InteractiveInput(io.StringIO):
            def isatty(self) -> bool:
                return True

        with tempfile.TemporaryDirectory() as tmp:
            final, fake, _source = make_fixture(
                Path(tmp),
                attachments=[
                    {"id": 7, "file_name": "cover.jpg", "content_type": "image/jpeg"}
                ],
            )
            code, text = self.run_cli(
                final, fake, stdin=InteractiveInput("y\n")
            )
            self.assertEqual(code, 0, text)
            self.assertIn("attachments removed", text)
            self.assertTrue(text.rstrip().endswith("OK: nothing to fix."))
            self.assertEqual(fake.attachments, [])
            delete_calls = [
                command
                for command in fake.commands
                if Path(command[0]).name.lower() == FAKE_MKVPROPEDIT
            ]
            self.assertEqual(len(delete_calls), 1)
            self.assertEqual(delete_calls[0][2:], ["--delete-attachment", "7"])

    def test_one_audio_track_has_to_be_default(self) -> None:
        for flags in ((0,), (1, 1)):        # The Brute was released with none
            with self.subTest(flags), tempfile.TemporaryDirectory() as tmp:
                final, fake, _source = make_fixture(Path(tmp))
                fake.audio = [dict(fake.audio[0], disposition={"default": x}) for x in flags]
                code, text = self.run_cli(final, fake, "--no-prompt", stdin=io.StringIO(""))
                self.assertEqual(code, 1, text)
                self.assertIn(f"{sum(flags)} audio tracks are Default", text)

    def test_audio_that_lost_seconds_is_not_called_the_source(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            final, fake, _source = make_fixture(Path(tmp))
            fake.track_streams[0]["tags"]["DURATION"] = "00:00:53.300"
            config.update_film(final.parent, lambda c: c.update(audio=[{"track": 0, "engine": "copy"}]))
            with mock.patch.object(vf.audio_rules, "_source_track", return_value=({}, 60.0)):
                text = self.run_cli(final, fake, "--no-prompt", stdin=io.StringIO(""))[1]
            self.assertIn("WARNING audio #1 ac3 (eng) is 6.7 s shorter than the film; the source track lasts 00:01:00", text)

    VIDEO, SOUND, TEXT = ({"type": k, "properties": v} for k, v in (
        ("video", {"tag_number_of_frames": "1440"}),
        ("audio", {"language": "fre", "default_track": True, "flag_commentary": False}),
        ("subtitles", {"language": "eng", "language_ietf": "en-GB", "default_track": True, "forced_track": False})))

    def plan(self, tracks, *, summary=None, static=None, l5=None, stale=False, **video):
        """The verifier on a film muxed as planned: French sound, a commentary, English subtitles."""
        with tempfile.TemporaryDirectory() as tmp:
            final, fake, _source = make_fixture(Path(tmp))
            d = final.parent
            cfg = config.update_film(d, lambda c: c.update(
                video=video, info={"video_seconds": 60.0, "fps": "24000/1001"},
                audio=[{"track": 0, "engine": "copy", "lang": "fre", "default": False}, {"track": 1, "engine": "skip"},
                       {"track": 2, "engine": "copy", "lang": "eng", "commentary": True}],
                subs=[{"file": "a", "lang": "en-GB", "default": True}, {"file": "b", "lang": "fre", "enabled": False}]))
            mux.write_mux_manifest(cfg, d)
            (d / "encode.json").write_text(json.dumps({"rc": "crf", "crf": 20, "stats": {"frames": 1440}}), encoding="utf-8")
            if stale:
                config.update_film(d, lambda c: c.update(title="edited later"))
            fake.mkv_tracks = tracks
            if video:
                fake.video["codec_name"] = "hevc"
            if l5:
                (d / "p81.rpu").write_bytes(b"rpu")
            said = mock.Mock(stdout="  L5 offsets: %s" % l5, stderr="")
            with mock.patch.object(hdr, "static_hdr", return_value=static), mock.patch.object(hdr, "dovi_summary", return_value=summary), \
                    mock.patch.object(hdr, "run", return_value=said):
                text = self.run_cli(final, fake, "--no-prompt", stdin=io.StringIO(""))[1]
        return text.split("[plan]")[1].split("[log]")[0]

    def test_a_final_as_planned(self) -> None:
        comment = {"type": "audio", "properties": {"language": "eng", "default_track": False, "flag_commentary": True}}
        good = [self.VIDEO, self.SOUND, comment, self.TEXT]
        self.assertIn("OK    2 audio and 1 subtitle tracks", self.plan(good))
        self.assertIn("skip", self.plan(good[:2], stale=True))

        def other(at, **kw):
            return [dict(t, properties=dict(t["properties"], **kw)) if i == at else t for i, t in enumerate(good)]
        for tracks, want in ((good[:2] + good[3:], "1 audio tracks in the final, 2 planned"), (good[:3], "0 subtitle tracks in the final, 1 planned"),
                             (other(1, language="ger"), "audio track 1 is ger, planned fre"), (other(1, default_track=False), "audio track 1 is not Default"),
                             (other(2, flag_commentary=False), "audio track 2 is not Commentary"), (other(3, forced_track=True), "subtitle track 1 is Forced"),
                             (other(0, tag_number_of_frames="1400"), "1400 video frames, the encode 1440")):
            with self.subTest(want):
                self.assertIn("ERROR " + want, self.plan(tracks).replace("the final has ", ""))

    def test_hdr_and_dolby_vision_as_planned(self) -> None:
        comment = {"type": "audio", "properties": {"language": "eng", "flag_commentary": True}}
        tracks, video = [self.VIDEO, self.SOUND, comment, self.TEXT], {"hdr": True, "dv": True, "master_display": "G(1,2)", "max_cll": "572,63"}
        static = {"transfer": "smpte2084", "master_display": "G(1,2)", "max_cll": "572,63"}
        lines = ["Summary:", "  Frames: 1440", "  Profile: 8", "  L5 offsets: top=0..138, bottom=0..138, left=0, right=0"]
        bars = "top=0..138, bottom=0..138, left=0, right=0"
        self.assertNotIn("ERROR", self.plan(tracks, summary={"lines": lines}, static=static, l5=bars, **video))
        for change, want in ((dict(static=dict(static, max_cll="")), "MaxCLL/MaxFALL is missing, planned 572,63"),
                             (dict(static=dict(static, transfer="bt709")), "transfer of the stream is bt709"),
                             (dict(summary={"lines": ["Frames: 1438", *lines[2:]]}), "metadata for 1438 frames, the video has 1440"),
                             (dict(l5="top=0, bottom=0, left=0, right=0"), "active area is top=0..138")):
            with self.subTest(want):
                self.assertIn(want, self.plan(tracks, **dict(dict(summary={"lines": lines}, static=static, l5=bars), **change), **video))

    def test_missing_log_warns_but_does_not_write_plan_or_crash(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            final, fake, _source = make_fixture(Path(tmp))
            (final.parent / "x264.log").unlink()
            old_plan = (final.parent / "plan.txt").read_text(encoding="utf-8")
            code, text = self.run_cli(final, fake, "--no-prompt", stdin=io.StringIO(""))
            self.assertEqual(code, 0, text)
            self.assertRegex(text, r"(?m)^\s*WARNING\s+log not found for ")
            self.assertIn("Done, with", text)
            self.assertEqual(
                (final.parent / "plan.txt").read_text(encoding="utf-8"), old_plan
            )


@unittest.skipUnless(paths.FFMPEG.is_file() and paths.MKVMERGE.is_file(), "needs ffmpeg and mkvmerge")
class StandaloneTests(unittest.TestCase):
    """The script as film mux starts it, on a tiny real file. Every call names a temporary work root."""

    def verify(self, final: Path, *extra: str) -> tuple[int, str]:
        result = subprocess.run([sys.executable, "-B", str(ENGINE_DIR / "verify_final.py"), "--file", str(final), "--no-prompt", *extra],
                                capture_output=True, text=True, encoding="utf-8", cwd=final.parent)
        return result.returncode, result.stdout + result.stderr

    def test_the_release_list_and_the_exit_code(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            base = "Tiny.Show.S01E01.1080p.WEBRip.AAC1.0.x264-Clear"
            film_dir = root / "work" / base
            (film_dir / "tests").mkdir(parents=True)
            final = film_dir / (base + ".mkv")
            subprocess.run([str(paths.FFMPEG), "-v", "error", "-f", "lavfi", "-i", "color=s=1920x1080:d=1", "-f", "lavfi", "-i",
                            "anullsrc=cl=mono:d=1", "-t", "1", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-disposition:a:0", "default",
                            str(final)], check=True)
            (film_dir / "tests" / "crf_points.json").write_text('{"points": [], "recommended": 18.6}', encoding="utf-8")
            csv = root / "work" / "_releases.csv"
            csv.write_text(vf.CSV_HEADER + "\n", encoding="utf-8")
            other = root / "other"
            other.mkdir()
            (other / "_releases.csv").write_text(vf.CSV_HEADER + "\n", encoding="utf-8")

            code, text = self.verify(final, "--work-root", str(other))
            self.assertEqual(code, 0, text)
            self.assertIn("audio from name: AAC1.0", text)
            self.assertIn("[releases.csv] skip: not a film folder of", text)
            self.verify(final, "--work-root", str(root / "work"), "--read-only")
            for untouched in (csv, other / "_releases.csv"):
                self.assertEqual(untouched.read_text(encoding="utf-8").splitlines(), [vf.CSV_HEADER])

            code, text = self.verify(final, "--work-root", str(root / "work"))
            cells = csv.read_text(encoding="utf-8").splitlines()[1].split(",")
            self.assertEqual((cells[0], cells[3], cells[4], cells[7]), (base, "AAC1.0", "WEBRip", "18.6"), text)

            wrong = final.with_name(base.replace("AAC1.0", "DDP5.1") + ".mkv")
            final.rename(wrong)
            code, text = self.verify(wrong, "--work-root", str(root / "work"), "--read-only")
            self.assertEqual(code, 1, text)
            self.assertIn("ERROR name does not state audio (aac from stream); expected something like AAC1.0", text)


if __name__ == "__main__":
    unittest.main()
