#!/usr/bin/env python3
"""The final verifier, run by film mux and film verify on every system.

Checks a final release before upload: video/name/audio/subtitle metadata,
chapters, FLAC encoder signatures, film.py logs, the starved-bitrate rule,
plan.txt CRF result, the releases.csv row, attachments and container tags.

It also runs on its own: python _engines/verify_final.py --file FILM.mkv [--read-only].
Release groups, tools and the audio naming rules come from the engine package next
to this folder. The script prints plain text with ``ERROR`` / ``WARNING`` prefixes
so film.py can count them, and does not write final_verify.json (film.py owns that
file). --read-only also leaves plan.txt and _releases.csv as they are.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any, Callable, Mapping, Optional, Sequence

ENGINE_ROOT = Path(__file__).resolve().parent.parent
if str(ENGINE_ROOT) not in sys.path:
    sys.path.insert(0, str(ENGINE_ROOT))

from engine.core import atomic_write_text  # noqa: E402
from engine import audio as audio_rules, config as film_config, hdr, langs, mux, paths  # noqa: E402


CSV_HEADER = "film,tier,codec,audio,source,repack,crf,crf_rec,kbps,bqp,sursa_kbps,data"
LOSSLESS_AUDIO_CODECS = {
    "flac",
    "truehd",
    "mlp",
    "pcm_s16le",
    "pcm_s24le",
    "pcm_s32le",
}
LPCM_AUDIO_CODECS = {"pcm_s16le", "pcm_s24le", "pcm_s32le"}
CODEC_NAME_MAP = {
    "x265": "hevc",
    "hevc": "hevc",
    "x264": "h264",
    "avc": "h264",
    "av1": "av1",
}
LENGTH_TOLERANCE = 30        # seconds an audio track may differ from the film without a warning

ENCODE_SUMMARY_RE = re.compile(
    r"encoded (\d+) frames,? (?:in [\d.]+s,? )?\(?([\d.]+) fps\)?, ([\d.]+) kb/s"
)
BQP_RE = re.compile(r"frame B:\s*(?:[\d,]+)\s+Avg QP:([\d.]+)")
CRF_ARG_RE = re.compile(r"--crf ([\d.]+)")
CRF_QUCOMPRESS_RE = re.compile(r"Rate Control / qCompress\s*:\s*CRF-([\d.]+)")
STAT_LINE_RE = re.compile(
    r"^(?:x26[45] \[info\]: (?:frame [ipb]:|consecutive b-frames))|^encoded \d+ frames",
    re.IGNORECASE,
)


def release_name_re() -> re.Pattern[str]:
    names = "|".join(re.escape(name) for name in film_config.TIER_GROUP)
    return re.compile(rf"-({names})(v?[2-9])?$", re.IGNORECASE)


def group_tier(base: str) -> str:
    """The tier of the release group a name ends with; "" for a group of both tiers or somebody else's."""
    named = release_name_re().search(base)
    tiers = {name.lower(): tier for name, tier in film_config.TIER_GROUP.items()}
    tier = tiers.get(named.group(1).lower(), "") if named else ""
    return "" if tier == "any" else tier


DURATION_TAG_RE = re.compile(r"^(\d+):(\d+):([\d.]+)$")
CRF_BLOCK_RE = re.compile(r"^\[CRF (?:rezultat|result)\]", re.IGNORECASE)
TAG_RE = re.compile(
    r"<Name>(IMDB|TMDB|TVDB2?|TVDB)</Name>|<String>(.+?)</String>", re.IGNORECASE
)


@dataclass(frozen=True)
class Tools:
    ffprobe: str
    mkvmerge: str
    mkvextract: str
    mkvpropedit: str


@dataclass
class ToolResult:
    returncode: int
    stdout: str = ""
    stderr: str = ""
    error: Optional[str] = None

    @property
    def ok(self) -> bool:
        return self.error is None and self.returncode == 0


@dataclass
class Reporter:
    errors: int = 0
    warnings: int = 0

    def ok(self, text: str) -> None:
        print(f"  OK    {text}")

    def bad(self, text: str) -> None:
        print(f"  ERROR {text}")
        self.errors += 1

    def warn(self, text: str) -> None:
        print(f"  WARNING {text}")
        self.warnings += 1


def _ci_get(mapping: Any, key: str, default: Any = None) -> Any:
    """PowerShell property access is case-insensitive; mirror that for JSON."""
    if not isinstance(mapping, Mapping):
        return default
    if key in mapping:
        return mapping[key]
    lowered = key.lower()
    for candidate, value in mapping.items():
        if str(candidate).lower() == lowered:
            return value
    return default


def _tags(obj: Any) -> Mapping[str, Any]:
    tags = _ci_get(obj, "tags")
    return tags if isinstance(tags, Mapping) else {}


def _tag(obj: Any, name: str, default: Any = None) -> Any:
    return _ci_get(_tags(obj), name, default)


def _display(value: Any) -> str:
    return "" if value is None else str(value)


def _safe_float(value: Any, default: float = 0.0) -> float:
    if value is None or value == "":
        return default
    try:
        return float(value)
    except (TypeError, ValueError, OverflowError):
        return default


def _safe_int(value: Any, default: int = 0) -> int:
    if value is None or value == "":
        return default
    try:
        return int(float(value))
    except (TypeError, ValueError, OverflowError):
        return default


def ps_int(value: Any) -> int:
    """PowerShell [int] rounds a double to the nearest integer (banker's)."""
    try:
        return int(round(float(value)))
    except (TypeError, ValueError, OverflowError):
        return 0


def format_scalar(value: Any) -> str:
    """Small JSON scalar -> text similar to PowerShell's `'{0}' -f $value`."""
    if isinstance(value, bool):
        return "True" if value else "False"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def parse_fraction(value: Any) -> float:
    if value is None or value == "":
        return 0.0
    try:
        parts = str(value).split("/")
        numerator = float(parts[0])
        denominator = float(parts[1]) if len(parts) > 1 else 1.0
        return numerator / denominator if denominator else 0.0
    except (ValueError, ZeroDivisionError, IndexError):
        return 0.0


def parse_duration_tag(value: Any) -> Optional[float]:
    if value is None:
        return None
    match = DURATION_TAG_RE.match(str(value).strip())
    if not match:
        return None
    try:
        return (
            int(match.group(1)) * 3600
            + int(match.group(2)) * 60
            + float(match.group(3))
        )
    except ValueError:
        return None


def format_clock(seconds: float) -> str:
    total = max(0, int(seconds))
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}"


def format_trimmed(value: float, decimals: int) -> str:
    text = f"{float(value):.{decimals}f}"
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return "0" if text == "-0" else text


def claimed_codec_from_name(name: str) -> Optional[str]:
    lowered = name.lower()
    for claimed in CODEC_NAME_MAP:
        if claimed in lowered:
            return claimed
    return None


def claimed_resolution_from_name(name: str) -> Optional[int]:
    lowered = name.lower()
    if "2160p" in lowered:
        return 2160
    if "1080p" in lowered:
        return 1080
    if "720p" in lowered:
        return 720
    return None


def resolution_matches(claimed: int, width: int, height: int) -> bool:
    """A cropped picture still has its name's resolution when either side is close to full size."""
    full_width, low, high = {2160: (3800, 1600, 99999), 1080: (1800, 700, 1200), 720: (1200, 400, 800)}[claimed]
    return height <= high and (height >= low or width >= full_width)


def dv_compat_kind(compatibility_id: Any) -> str:
    compat = _safe_int(compatibility_id, 0)
    if compat == 1:
        return "DV + HDR10 compatible"
    if compat == 4:
        return "DV + HLG compatible"
    return "DV without compatibility layer"


def decode_codec_private_data(value: Any) -> str:
    if not value:
        return ""
    raw = bytes.fromhex(str(value))
    return raw.decode("ascii", errors="replace")


def flac_encoder_verdict(text: str) -> tuple[str, Optional[str]]:
    reference = re.search(r"reference (libFLAC [\d.]+)", text, re.IGNORECASE)
    if reference:
        return "ok", reference.group(1)
    ffmpeg = re.search(r"(Lav[fc][\d.]*)", text, re.IGNORECASE)
    if ffmpeg:
        return "ffmpeg", ffmpeg.group(1)
    return "unknown", None


def extract_stat_lines(text: str) -> list[str]:
    if not text:
        return []
    lines = [line for line in re.split(r"[\r\n]+", text) if STAT_LINE_RE.match(line)]
    last_i = -1
    for index, line in enumerate(lines):
        if "frame i:" in line.lower():
            last_i = index
    if last_i > 0:
        lines = lines[last_i:]
    return lines


def parse_encode_summary(text: str) -> Optional[tuple[int, float, float]]:
    """Return (frames, fps, kbps) from the last encoder summary line."""
    matches = list(ENCODE_SUMMARY_RE.finditer(text or ""))
    if not matches:
        return None
    match = matches[-1]
    return int(match.group(1)), float(match.group(2)), float(match.group(3))


def last_bqp(text: str) -> Optional[float]:
    matches = list(BQP_RE.finditer(text or ""))
    if not matches:
        return None
    return float(matches[-1].group(1))


def starved_targets(
    bqp: Optional[float], source_mbps: Optional[float], codec_name: str
) -> Optional[tuple[float, float, float]]:
    """Return (75% cap, base target, final target), or None when not applicable."""
    if not bqp or not source_mbps:
        return None
    cap75 = round(source_mbps * 0.75, 1)
    base_target = round(min(bqp, cap75), 1)
    target = round(base_target + 1, 1) if codec_name == "hevc" else base_target
    return cap75, base_target, target


def verdict_kind(delta: float, target: float) -> str:
    if abs(delta) <= target * 0.08:
        return "close"
    if delta < 0:
        return "under"
    return "over"


def extract_crf_used(log_text: str, film_crf: str) -> str:
    if log_text:
        match = CRF_ARG_RE.search(log_text)
        if match:
            return match.group(1)
        match = CRF_QUCOMPRESS_RE.search(log_text)
        if match:
            return match.group(1)
    return film_crf or ""


def release_crf_value(log_text: str, film_crf: str) -> str:
    if log_text:
        match = CRF_ARG_RE.search(log_text)
        if match:
            return match.group(1)
        match = CRF_QUCOMPRESS_RE.search(log_text)
        if match:
            return match.group(1)
    if film_crf and not film_crf.lower().startswith("2-pass"):
        return film_crf
    return ""


def strip_crf_block(lines: Sequence[str]) -> list[str]:
    kept: list[str] = []
    in_block = False
    for line in lines:
        if CRF_BLOCK_RE.match(line):
            in_block = True
            continue
        if in_block and line.startswith("["):
            in_block = False
        if not in_block:
            kept.append(line)
    return kept


def build_crf_block(
    crf_used: str,
    bitrate_kbps: float,
    bqp: float,
    target: Optional[float],
    enc_mbps: Optional[float],
) -> list[str]:
    block = ["[CRF result]"]
    if crf_used:
        block.append(f"  CRF used: {crf_used}")
    block.append(f"  bitrate: {ps_int(bitrate_kbps)} kbps")
    if target is None:      # the bitrate of the source is unknown
        return block + [f"  B Avg QP: {bqp:.2f}"]
    block.append(f"  B Avg QP: {bqp:.2f}  ->  target {target:.1f} Mbps")
    if enc_mbps:
        block.append(f"  verdict: {enc_mbps:.1f} Mbps ({enc_mbps - target:.1f} vs target)")
    return block


def is_release_name(base: str) -> bool:
    return release_name_re().search(base) is not None


def release_candidates(base: str) -> list[str]:
    if re.search(r"\.REPACK\.", base, re.IGNORECASE):
        alternate = re.sub(r"\.REPACK\.", ".", base, flags=re.IGNORECASE)
    else:
        alternate = re.sub(r"\.1080p\.", ".1080p.REPACK.", base, flags=re.IGNORECASE)
    return [base, alternate] if alternate != base else [base]


def find_release_row(rows: Sequence[str], base: str) -> tuple[int, str]:
    candidates = release_candidates(base)
    for index, row in enumerate(rows):
        for candidate in candidates:
            if re.match(r"^" + re.escape(candidate) + r",", row, re.IGNORECASE):
                return index, candidate
    return -1, base


def parse_tags_text(text: str) -> dict[str, str]:
    found: dict[str, str] = {}
    current: Optional[str] = None
    for line in (text or "").splitlines():
        for match in TAG_RE.finditer(line):
            if match.group(1) is not None:
                current = match.group(1).upper()
            elif current is not None:
                found[current] = match.group(2).strip()
                current = None
    return found


def parse_json_text(text: Any) -> Any:
    if not isinstance(text, str) or not text.strip():
        return None
    try:
        return json.loads(text.lstrip("\ufeff").strip())
    except (ValueError, TypeError):
        return None


def read_text_file(path: Path) -> Optional[str]:
    try:
        return path.read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return None


def read_json_file(path: Path) -> Any:
    if not path.is_file():
        return None
    text = read_text_file(path)
    return parse_json_text(text) if text is not None else None


def write_lines(path: Path, lines: Sequence[str]) -> None:
    """Write UTF-8 without BOM, using the platform newline like WriteAllLines."""
    atomic_write_text(path, "".join(str(line) + os.linesep for line in lines), newline="")


def is_logged_film(final_path: Path, work_root: Path) -> bool:
    """True for a film folder directly under the work root.

    Test folders (_tests, _x265_tests, any folder starting with _) and subfolders of a film never count."""
    folder = final_path.parent
    if os.path.normcase(os.path.abspath(folder.parent)) != os.path.normcase(os.path.abspath(work_root)):
        return False
    return not folder.name.startswith("_") and "_tests" not in Path(work_root).parts


def source_tag(name: str) -> str:
    """The source column of _releases.csv, from the release name."""
    if re.search(r"[. _-]web-?rip[. _-]", name, re.IGNORECASE):
        return "WEBRip"
    if re.search(r"[. _-]web-?dl[. _-]", name, re.IGNORECASE):
        return "WEB-DL"
    if re.search(r"[. _-]uhd[. _-]", name, re.IGNORECASE):
        return "UHD.BluRay"
    return "BluRay"


def recommended_crf(film_dir: Path) -> str:
    """The CRF the film's tests recommended ('' when unknown); film test stores it in crf_points.json."""
    points = read_json_file(film_dir / "tests" / "crf_points.json")
    value = _ci_get(points, "recommended") if isinstance(points, Mapping) else None
    return format_trimmed(value, 2) if isinstance(value, (int, float)) and not isinstance(value, bool) else ""


def source_from_film_json(raw_film_json: str, config: Any) -> str:
    if isinstance(config, Mapping):
        value = _ci_get(config, "source")
        if isinstance(value, str):
            return value
    match = re.search(r'"source":\s*"((?:[^"\\]|\\.)*)"', raw_film_json or "")
    if not match:
        return ""
    try:
        decoded = json.loads('"' + match.group(1) + '"')
        return decoded if isinstance(decoded, str) else ""
    except ValueError:
        return match.group(1).replace("\\\\", "\\")


def _short_detail(*parts: Any) -> str:
    text = " ".join(str(part) for part in parts if part)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:300]


def tool_problem(result: ToolResult) -> str:
    if result.error:
        return result.error
    detail = (result.stderr or result.stdout or "").strip()
    return _short_detail(detail) if detail else f"exit code {result.returncode}"


def run_tool(args: Sequence[str]) -> ToolResult:
    command = [str(part) for part in args]
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            stdin=subprocess.DEVNULL,
        )
        return ToolResult(
            completed.returncode,
            completed.stdout or "",
            completed.stderr or "",
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return ToolResult(127, "", "", error=str(exc))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Verify an enKode final MKV."
    )
    parser.add_argument("--file", required=True, help="final .mkv file to verify")
    parser.add_argument(
        "--group",
        default="",
        help="expected release group at the end of the base name (without the dash)",
    )
    parser.add_argument(
        "--no-prompt",
        action="store_true",
        help="never modify attachments",
    )
    parser.add_argument(
        "--read-only",
        action="store_true",
        help="only check: write neither plan.txt nor _releases.csv, and do not touch attachments",
    )
    parser.add_argument(
        "--work-root",
        default=None,
        help="folder with the film folders and _releases.csv; only films directly under it are logged",
    )
    parser.add_argument("--ffprobe", default=None, help="override ffprobe executable")
    parser.add_argument("--mkvmerge", default=None, help="override mkvmerge executable")
    parser.add_argument("--mkvextract", default=None, help="override mkvextract executable")
    parser.add_argument("--mkvpropedit", default=None, help="override mkvpropedit executable")
    return parser


class Verifier:
    def __init__(
        self,
        file: Path,
        tools: Tools,
        reporter: Reporter,
        *,
        group: str = "",
        no_prompt: bool = False,
        read_only: bool = False,
        work_root: Optional[Path] = None,
        stdin: Any = None,
        today: Optional[Callable[[], date]] = None,
    ) -> None:
        self.file = file
        self.tools = tools
        self.reporter = reporter
        self.group = group.strip()
        self.no_prompt = no_prompt or read_only
        self.read_only = read_only
        self.work_root = work_root
        self.stdin = sys.stdin if stdin is None else stdin
        self.today = today or date.today

        self.name = file.name
        self.base = file.stem
        self.nlow = self.name.lower()
        self.video: Mapping[str, Any] = {}
        self.codec_name = ""
        self.width = 0
        self.height = 0
        self.fr = 0.0
        self.duration = 0.0
        self.vdur = 0.0
        self.nframes = 0
        self.dv: Optional[Mapping[str, Any]] = None
        self.dv_profile: Any = None
        self.has_rpu = False
        self.has_el = False
        self.compat_id = 0
        self.audio: list[Mapping[str, Any]] = []
        self.first_audio: Optional[Mapping[str, Any]] = None
        self.subs: list[Mapping[str, Any]] = []
        self.subs_ok = False

        self.crf_film = ""
        self.log_codec = ""
        self.txt = ""
        self.raw_film_json = ""
        try:
            self.film_config: Any = film_config.read_film(file.parent)
        except (OSError, ValueError):
            self.film_config = None
        self.stats: list[str] = []
        self.src_vid: Optional[float] = None
        self.enc_kbps_real: Optional[float] = None
        self.bqp: Optional[float] = None
        self.target: Optional[float] = None

    # ------------------------------------------------------------ sections

    def run(self) -> int:
        if not self._check_video():
            return self._finish()
        self._check_name_vs_stream()
        self._check_audio()
        self._check_track_durations()
        self._check_subtitles_and_chapters()
        self._check_plan()
        self._check_log()
        self._check_starved_and_stats()
        if not self.read_only:
            self._update_plan()
            self._update_releases_csv()
        self._check_attachments()
        self._check_tags()
        return self._finish()

    def _mkvmerge_json(self) -> tuple[Optional[Mapping[str, Any]], ToolResult]:
        result = run_tool([self.tools.mkvmerge, "-J", str(self.file)])
        payload = parse_json_text(result.stdout)
        return (payload if isinstance(payload, Mapping) else None), result

    def _check_video(self) -> bool:
        core = run_tool(
            [
                self.tools.ffprobe,
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=codec_name,profile,level,width,height,pix_fmt,r_frame_rate,nb_frames:stream_tags=language,DURATION",
                "-of",
                "json",
                str(self.file),
            ]
        )
        if not core.ok:
            self.reporter.bad(
                f"ffprobe could not read the video stream: {_short_detail(tool_problem(core))}"
            )
            return False
        core_payload = parse_json_text(core.stdout)
        streams = _ci_get(core_payload, "streams") if isinstance(core_payload, Mapping) else None
        if not isinstance(streams, list) or not streams or not isinstance(streams[0], Mapping):
            self.reporter.bad(f"no video stream found in {self.name}")
            return False
        video = streams[0]

        side_data: list[Any] = []
        side = run_tool(
            [
                self.tools.ffprobe,
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream_side_data",
                "-of",
                "json",
                str(self.file),
            ]
        )
        if not side.ok:
            self.reporter.warn(
                f"could not read Dolby Vision side data (ffprobe: {_short_detail(tool_problem(side))})"
            )
        else:
            side_payload = parse_json_text(side.stdout)
            if not isinstance(side_payload, Mapping):
                self.reporter.warn("could not read Dolby Vision side data (invalid ffprobe JSON)")
            else:
                side_streams = _ci_get(side_payload, "streams")
                if isinstance(side_streams, list) and side_streams:
                    candidate = _ci_get(side_streams[0], "side_data_list")
                    if isinstance(candidate, list):
                        side_data = candidate

        dv: Optional[Mapping[str, Any]] = None
        for item in side_data:
            if not isinstance(item, Mapping):
                continue
            kind = str(_ci_get(item, "side_data_type", "") or "").lower()
            if "dovi" in kind or "dolby vision" in kind:
                dv = item
                break

        duration = 0.0
        format_result = run_tool(
            [
                self.tools.ffprobe,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "csv=p=0",
                str(self.file),
            ]
        )
        if format_result.ok:
            first_line = next(
                (line.strip() for line in format_result.stdout.splitlines() if line.strip()), ""
            )
            try:
                duration = float(first_line)
            except ValueError:
                self.reporter.warn(
                    f"could not read container duration (ffprobe returned {first_line!r})"
                )
        else:
            self.reporter.warn(
                f"could not read container duration (ffprobe: {_short_detail(tool_problem(format_result))})"
            )

        fr = parse_fraction(_ci_get(video, "r_frame_rate"))
        vdur = duration
        tag_duration = parse_duration_tag(_tag(video, "DURATION"))
        if tag_duration is not None:
            vdur = tag_duration

        raw_nb_frames = _ci_get(video, "nb_frames")
        if raw_nb_frames not in (None, ""):
            nframes = _safe_int(raw_nb_frames, 0)
        else:
            nframes = ps_int(vdur * fr)

        codec = _display(_ci_get(video, "codec_name", ""))
        level_number = _safe_float(_ci_get(video, "level", 0), 0.0)
        level = round(level_number / 30, 1) if codec == "hevc" else round(level_number / 10, 1)

        print("[video]")
        print(
            "  "
            f"{codec} {_display(_ci_get(video, 'profile'))}@L{level:.1f}, "
            f"{_display(_ci_get(video, 'width'))}x{_display(_ci_get(video, 'height'))}, "
            f"{_display(_ci_get(video, 'pix_fmt'))}, {format_trimmed(fr, 3)} fps, "
            f"{nframes} frames, {format_clock(vdur)}"
        )
        if dv is not None:
            compat = _safe_int(_ci_get(dv, "dv_bl_signal_compatibility_id"), 0)
            has_rpu = _safe_int(_ci_get(dv, "rpu_present_flag"), 0) == 1
            has_el = _safe_int(_ci_get(dv, "el_present_flag"), 0) == 1
            print(
                f"  Dolby Vision profile {_display(_ci_get(dv, 'dv_profile'))}, "
                f"RPU {'present' if has_rpu else 'MISSING'}, "
                f"EL {'present' if has_el else 'absent'}, {dv_compat_kind(compat)}"
            )
        else:
            has_rpu = False
            has_el = False
            compat = 0

        self.video = video
        self.codec_name = codec
        self.width = _safe_int(_ci_get(video, "width"), 0)
        self.height = _safe_int(_ci_get(video, "height"), 0)
        self.fr = fr
        self.duration = duration
        self.vdur = vdur
        self.nframes = nframes
        self.dv = dv
        self.dv_profile = _ci_get(dv, "dv_profile") if dv is not None else None
        self.has_rpu = has_rpu
        self.has_el = has_el
        self.compat_id = compat
        return True

    def _check_name_vs_stream(self) -> None:
        print("[name vs stream]")
        if re.search(r"\.mkv\.mkv$", self.name, re.IGNORECASE):
            self.reporter.bad("name has a double extension (.mkv.mkv)")

        claimed = claimed_codec_from_name(self.name)
        if not claimed:
            self.reporter.warn("name does not state the codec")
        elif CODEC_NAME_MAP[claimed] != self.codec_name:
            self.reporter.bad(f"name says {claimed}, stream is {self.codec_name}")
        else:
            self.reporter.ok(f"codec: {claimed} = {self.codec_name}")

        claimed_res = claimed_resolution_from_name(self.name)
        if claimed_res is None:
            self.reporter.warn("name does not state the resolution")
        elif not resolution_matches(claimed_res, self.width, self.height):
            self.reporter.bad(f"name says {claimed_res}p, the picture is {self.width}x{self.height}")
        else:
            self.reporter.ok(f"resolution: {claimed_res}p, {self.width}x{self.height}")

        says_dv = re.search(r"(^|[. _-])(dv|dovi)([. _-]|$)", self.nlow) is not None
        if says_dv and self.dv is None:
            self.reporter.bad("name says DV, stream has no Dolby Vision")
        if "hdr10" in self.nlow and self.dv is not None and self.compat_id != 1:
            self.reporter.warn("name says HDR10, DV is not HDR10 compatible")
        if self.dv is not None and not says_dv:
            self.reporter.bad("stream has Dolby Vision, name does not say DV")
        if "remux" in self.nlow:
            self.reporter.bad("name says REMUX, but it is an encode")
        if "hdr" in self.nlow:
            self._check_hdr_metadata()
        elif not says_dv and ((self.film_config or {}).get("video") or {}).get("hdr"):
            self.reporter.bad("an HDR film, the name does not say HDR")

        if self.group:
            if re.search(r"-" + re.escape(self.group.lower()) + r"$", self.base.lower()):
                self.reporter.ok(f"group: -{self.group}")
            else:
                self.reporter.bad(f"missing the -{self.group} tag in the name")
        elif not is_release_name(self.base) and not self.base.lower().endswith("-nogroup"):
            self.reporter.warn("no group tag of yours at the end of the name")

    def _check_hdr_metadata(self) -> None:
        result = run_tool(
            [
                self.tools.ffprobe, "-v", "error", "-select_streams", "v:0", "-read_intervals", "%+#3",
                "-show_frames", "-show_entries", "frame=color_transfer,side_data_list", "-of", "json", str(self.file),
            ]
        )
        payload = parse_json_text(result.stdout)
        frames = _ci_get(payload, "frames") if isinstance(payload, Mapping) else None
        if not frames:
            return
        transfer = _display(_ci_get(frames[0], "color_transfer"))
        if transfer != "smpte2084":
            self.reporter.bad(f"name says HDR, the stream transfer is {transfer or 'not set'}")
        kinds = " ".join(
            _display(_ci_get(item, "side_data_type"))
            for frame in frames
            for item in (_ci_get(frame, "side_data_list") or [])
        )
        if re.search(r"hdr10(\+|p)", self.nlow) and "2094-40" not in kinds and "HDR10+" not in kinds:
            self.reporter.bad("name says HDR10+, the stream has no HDR10+ metadata")

    def _check_audio(self) -> None:
        print("[audio]")
        result = run_tool(
            [
                self.tools.ffprobe,
                "-v",
                "error",
                "-select_streams",
                "a",
                "-show_entries",
                "stream=codec_name,profile,channels,channel_layout,bit_rate:stream_tags=language,title:stream_disposition=default",
                "-of",
                "json",
                str(self.file),
            ]
        )
        if not result.ok:
            self.reporter.bad(
                f"ffprobe could not read audio streams: {_short_detail(tool_problem(result))}"
            )
            return
        payload = parse_json_text(result.stdout)
        streams = _ci_get(payload, "streams") if isinstance(payload, Mapping) else None
        if not isinstance(streams, list):
            self.reporter.bad("ffprobe returned invalid audio stream data")
            return

        self.audio = [stream for stream in streams if isinstance(stream, Mapping)]
        if not self.audio:
            self.reporter.bad("no audio tracks")

        defaults = 0
        for audio in self.audio:
            codec = _display(_ci_get(audio, "codec_name", ""))
            codec_low = codec.lower()
            profile = _display(_ci_get(audio, "profile", ""))
            channels = _safe_int(_ci_get(audio, "channels"), 0)
            language = _display(_tag(audio, "language") or "und")
            is_default = _safe_int(_ci_get(_ci_get(audio, "disposition") or {}, "default"), 0) == 1
            default_text = "DEFAULT" if is_default else ""
            if is_default:
                defaults += 1

            lossless = codec_low in LOSSLESS_AUDIO_CODECS
            raw_bit_rate = _ci_get(audio, "bit_rate")
            if raw_bit_rate not in (None, ""):
                kbps = f"{ps_int(_safe_float(raw_bit_rate) / 1000):6d} kbps"
            elif lossless:
                kbps = " lossless "
            else:
                kbps = "        ? "
            print(f"  {codec:<8} {channels:>2}ch {kbps} {language:<4} {default_text} {profile}")

            if codec_low in LPCM_AUDIO_CODECS:
                self.reporter.bad("LPCM in release (not allowed)")
            if codec_low == "flac" and channels > 2:
                self.reporter.warn("multichannel FLAC (allowed only for anime, at staff discretion)")
            if codec_low == "dts" and profile.lower() == "dts-hd ma":
                self.reporter.warn("DTS-HD MA kept (multichannel lossless not allowed at 1080p)")

        if self.audio and defaults != 1:
            self.reporter.bad(f"{defaults} audio tracks are Default, exactly one has to be; choose it on the Audio page and run mux")
        self.first_audio = audio_rules.main_track(self.audio)

    def _tier(self) -> str:
        """compact or transparent: what the release group stands for, else the tier of the film."""
        tier = group_tier(self.base) or _ci_get(self.film_config, "tier")
        return tier if tier in ("compact", "transparent") else ""

    def _planned_audio(self) -> list[Mapping[str, Any]]:
        """The film.json entry of each audio track of the final, or [] when they do not match."""
        left_out = _ci_get(read_json_file(self.file.parent / "mux.json"), "missing_audio") or []
        entries = [
            entry for entry in _ci_get(self.film_config, "audio") or []
            if isinstance(entry, Mapping) and entry.get("engine") != "skip" and entry.get("track") not in left_out
        ]
        return entries if len(entries) == len(self.audio) else []

    def _source_length_note(self, number: int, seconds: float) -> str:
        """What the source says about a track that is much shorter or longer than the film."""
        planned = self._planned_audio()
        if number >= len(planned):
            return ""
        path, index = audio_rules.entry_source(self.film_config, planned[number])
        if not path.is_file():
            return ""
        length = audio_rules._source_track(path, index)[1]
        if not length:
            return ""
        if abs(length - seconds) <= 1:
            return f"; the source track is equally {'short' if seconds < self.vdur else 'long'}"
        return f"; the source track lasts {format_clock(length)}"

    def _check_audio_name(self) -> None:
        first = self.first_audio
        if first is None:
            return
        problem = audio_rules.name_audio_problem(self.base, first)
        planned = audio_rules.main_track(self._planned_audio())
        # ffprobe may report the 5.1 core of a 7.1 track, and a 5.0 source may come back as 5.1
        if (
            problem
            and planned
            and (_safe_int(planned.get("channels")), _safe_int(first.get("channels"))) in ((5, 6), (8, 6))
            and audio_rules.FMT_CODEC.get(planned.get("fmt") or "") == first.get("codec_name")
        ):
            problem = audio_rules.name_audio_problem(self.base, planned)
        if problem:
            self.reporter.bad(problem)
        elif audio_rules.audio_name_tags(first):
            self.reporter.ok(f"audio from name: {audio_rules.audio_name_tags(first)[0].upper()}")

    def _check_track_durations(self) -> None:
        result = run_tool(
            [
                self.tools.ffprobe,
                "-v",
                "error",
                "-show_entries",
                "stream=index,codec_type,codec_name:stream_disposition=forced:stream_tags=DURATION,language,title",
                "-of",
                "json",
                str(self.file),
            ]
        )
        if not result.ok:
            self.reporter.warn(
                f"could not read per-track durations (ffprobe: {_short_detail(tool_problem(result))})"
            )
        else:
            payload = parse_json_text(result.stdout)
            streams = _ci_get(payload, "streams") if isinstance(payload, Mapping) else None
            if not isinstance(streams, list):
                self.reporter.warn("could not read per-track durations (invalid ffprobe JSON)")
            else:
                number = -1
                for stream in streams:
                    if not isinstance(stream, Mapping):
                        continue
                    stream_type = _display(_ci_get(stream, "codec_type", "")).lower()
                    if stream_type not in {"audio", "subtitle"}:
                        continue
                    number += stream_type == "audio"
                    duration = parse_duration_tag(_tag(stream, "DURATION"))
                    if duration is None:
                        continue
                    what = (
                        f"{stream_type} #{_display(_ci_get(stream, 'index'))} "
                        f"{_display(_ci_get(stream, 'codec_name'))} "
                        f"({_display(_tag(stream, 'language'))})"
                    )
                    shown = format_clock(duration)
                    film_shown = format_clock(self.vdur)
                    if stream_type == "audio":
                        diff = duration - self.vdur
                        if abs(diff) > LENGTH_TOLERANCE:
                            self.reporter.warn(
                                f"{what} is {abs(diff):.0f} s {'shorter' if diff < 0 else 'longer'} than the film: "
                                f"{shown}, the film {film_shown}{self._source_length_note(number, duration)}"
                            )
                        elif diff > 2:
                            print(
                                f"  ok    {what}: {shown} ({diff:.1f}s over the film of "
                                f"{film_shown} - padding/commentary, normal)"
                            )
                        elif diff < -1.5:
                            note = self._source_length_note(number, duration)
                            if "the source track lasts" in note:
                                self.reporter.warn(f"{what} is {-diff:.1f} s shorter than the film{note}")
                            else:
                                print(f"  ok    {what}: {shown} ({-diff:.1f}s under the film of {film_shown}{note})")
                        else:
                            self.reporter.ok(f"{what}: {shown}, same as the film")
                    elif _ci_get(_ci_get(stream, "disposition") or {}, "forced") or "forced" in _display(
                        _ci_get(_ci_get(stream, "tags") or {}, "title", "")
                    ).lower():
                        print(f"  ok    {what}: forced lines only, the last one at {shown}")
                    elif duration < 0.8 * self.vdur:
                        self.reporter.warn(
                            f"{what} ends at {shown}, the film at {film_shown}: "
                            "check whether it is complete"
                        )

        mkv_json, _mkv_result = self._mkvmerge_json()
        if mkv_json is None:
            self.reporter.warn("could not read the FLAC encoder (mkvmerge -J)")
        else:
            tracks = _ci_get(mkv_json, "tracks")
            if isinstance(tracks, list):
                for track in tracks:
                    if not isinstance(track, Mapping):
                        continue
                    if _display(_ci_get(track, "codec", "")).upper() != "FLAC":
                        continue
                    track_id = _display(_ci_get(track, "id"))
                    properties = _ci_get(track, "properties") or {}
                    hex_value = _ci_get(properties, "codec_private_data", "")
                    try:
                        text_cp = decode_codec_private_data(hex_value)
                    except ValueError:
                        self.reporter.warn("could not read the FLAC encoder (mkvmerge -J)")
                        continue
                    verdict, detail = flac_encoder_verdict(text_cp)
                    if verdict == "ok":
                        self.reporter.ok(f"FLAC #{track_id}: written with {detail}")
                    elif verdict == "ffmpeg":
                        self.reporter.bad(
                            f"FLAC #{track_id}: written with {detail} (ffmpeg), encode it with flac.exe"
                        )
                    else:
                        self.reporter.warn(
                            f"FLAC #{track_id}: no encoder signature, probably made with ffmpeg; "
                            "redo it with flac.exe"
                        )

        self._check_audio_name()

    def _check_subtitles_and_chapters(self) -> None:
        subtitle_result = run_tool(
            [
                self.tools.ffprobe,
                "-v",
                "error",
                "-select_streams",
                "s",
                "-show_entries",
                "stream=codec_name:stream_tags=language:stream_disposition=default,forced",
                "-of",
                "json",
                str(self.file),
            ]
        )
        if not subtitle_result.ok:
            self.reporter.warn(
                f"could not read subtitles (ffprobe: {_short_detail(tool_problem(subtitle_result))})"
            )
            print("[subtitles] ?")
        else:
            payload = parse_json_text(subtitle_result.stdout)
            streams = _ci_get(payload, "streams") if isinstance(payload, Mapping) else None
            if not isinstance(streams, list):
                self.reporter.warn("could not read subtitles (invalid ffprobe JSON)")
                print("[subtitles] ?")
            else:
                self.subs_ok = True
                self.subs = [stream for stream in streams if isinstance(stream, Mapping)]
                print(f"[subtitles] {len(self.subs)}")
                english = 0
                for subtitle in self.subs:
                    codec = _display(_ci_get(subtitle, "codec_name", ""))
                    language = _display(_tag(subtitle, "language"))
                    flags: list[str] = []
                    disposition = _ci_get(subtitle, "disposition") or {}
                    if _safe_int(_ci_get(disposition, "default"), 0) == 1:
                        flags.append("default")
                    if _safe_int(_ci_get(disposition, "forced"), 0) == 1:
                        flags.append("forced")
                    print(f"  {codec:<8} {language:<4} {' '.join(flags)}")
                    if language.lower() in {"eng", "en"}:
                        english += 1
                if english == 0:
                    self.reporter.warn("no English subtitle")

        chapter_result = run_tool(
            [
                self.tools.ffprobe,
                "-v",
                "error",
                "-show_chapters",
                "-of",
                "json",
                str(self.file),
            ]
        )
        if not chapter_result.ok:
            self.reporter.warn(
                f"could not read chapters (ffprobe: {_short_detail(tool_problem(chapter_result))})"
            )
            print("[chapters] ?")
            return
        chapter_payload = parse_json_text(chapter_result.stdout)
        chapters = _ci_get(chapter_payload, "chapters") if isinstance(chapter_payload, Mapping) else None
        count = len(chapters) if isinstance(chapters, list) else 0
        print(f"[chapters] {count}")
        if count == 0:
            self.reporter.warn("no chapters")

    def _check_plan(self) -> None:
        """The final against film.json: every track with its flags, the frames, the length and the HDR metadata.

        Only for a final that is up to date: after an edit of the film the differences are the edit."""
        cfg, d = self.film_config, self.file.parent
        manifest = read_json_file(d / "mux.json")
        if not isinstance(cfg, Mapping) or not isinstance(manifest, Mapping) or manifest.get("final") != self.name:
            return
        print("[plan]")
        if not mux.mux_is_current(cfg, d, manifest):
            print("  skip: the film was changed after this mux")
            return
        payload, result = self._mkvmerge_json()
        if payload is None:
            self.reporter.bad(f"could not read the tracks (mkvmerge: {_short_detail(tool_problem(result))})")
            return
        before = self.reporter.errors
        tracks: dict[str, list[Mapping[str, Any]]] = {"video": [], "audio": [], "subtitles": []}
        for track in _ci_get(payload, "tracks") or []:
            tracks.setdefault(str(track.get("type")), []).append(track.get("properties") or {})
        left_out = manifest.get("missing_audio") or []
        audio = [e for e in cfg.get("audio") or [] if e.get("engine") != "skip" and e.get("track") not in left_out]
        main = mux.default_track(audio)
        self._compare_tracks("audio", tracks["audio"], [
            {"language": e.get("lang"), "default_track": e is main, "flag_commentary": bool(e.get("commentary"))} for e in audio])
        self._compare_tracks("subtitle", tracks["subtitles"], [
            {"language": s.get("lang"), "default_track": bool(s.get("default")), "forced_track": bool(s.get("forced"))}
            for s in cfg.get("subs") or [] if s.get("enabled", True)])
        encoded = _safe_int(_ci_get((read_json_file(d / "encode.json") or {}).get("stats") or {}, "frames"), 0)
        muxed = _safe_int(tracks["video"][0].get("tag_number_of_frames"), 0) if tracks["video"] else 0
        if encoded and muxed and encoded != muxed:
            self.reporter.bad(f"the final has {muxed} video frames, the encode {encoded}")
        length = _safe_float((cfg.get("info") or {}).get("video_seconds"))
        if length and self.vdur and abs(length - self.vdur) > 1:
            self.reporter.bad(f"the video lasts {self.vdur:.1f} s, that of the source {length:.1f} s: the sound would drift")
        self._check_static_hdr(cfg.get("video") or {})
        self._check_rpu(cfg, d, encoded)
        if self.reporter.errors == before:
            self.reporter.ok(f"{len(audio)} audio and {len(tracks['subtitles'])} subtitle tracks, frames, length and HDR as planned")

    def _compare_tracks(self, what: str, found: list[Mapping[str, Any]], planned: list[dict[str, Any]]) -> None:
        if len(found) != len(planned):
            self.reporter.bad(f"{len(found)} {what} tracks in the final, {len(planned)} planned")
            return
        words = {"default_track": "Default", "forced_track": "Forced", "flag_commentary": "Commentary"}
        for number, (track, plan) in enumerate(zip(found, planned), 1):
            wanted = langs.language_base_code(plan.pop("language") or "") or "und"
            said = langs.language_base_code(str(track.get("language_ietf") or track.get("language") or "")) or "und"
            if wanted != said and wanted != "???":
                self.reporter.bad(f"{what} track {number} is {said}, planned {wanted}")
            for key, value in plan.items():
                if bool(track.get(key)) != value:
                    self.reporter.bad(f"{what} track {number} {'is not' if value else 'is'} {words[key]}, against the plan")

    def _check_static_hdr(self, video: Mapping[str, Any]) -> None:
        if not (video.get("hdr") or video.get("dv")) or self.codec_name != "hevc":
            return
        found = hdr.static_hdr(self.file)
        if found["transfer"] != "smpte2084":
            self.reporter.bad(f"an HDR film, but the transfer of the stream is {found['transfer'] or 'not set'}")
        for key, name in (("master_display", "mastering display"), ("max_cll", "MaxCLL/MaxFALL")):
            if video.get(key) and found[key] != video[key]:
                self.reporter.bad(f"{name} is {found[key] or 'missing'}, planned {video[key]}")

    def _check_rpu(self, cfg: Mapping[str, Any], d: Path, encoded: int) -> None:
        if not (cfg.get("video") or {}).get("dv") or self.codec_name != "hevc":
            return
        summary = hdr.dovi_summary(cfg, d)      # kept for the description, which shows it
        if not summary:
            self.reporter.warn("could not read the Dolby Vision metadata of the final (dovi_tool)")
            return
        facts = {k.strip(): v.strip() for k, _, v in (line.partition(":") for line in summary["lines"])}
        if facts.get("Profile") != "8":
            self.reporter.bad(f"Dolby Vision profile {facts.get('Profile')} instead of 8")
        if encoded and _safe_int(facts.get("Frames"), 0) != encoded:
            self.reporter.bad(f"Dolby Vision metadata for {facts.get('Frames')} frames, the video has {encoded}")
        rpu = d / "p81.rpu"
        if rpu.is_file():
            made = hdr.run([paths.DOVI, "info", "-i", str(rpu), "-s"])
            line = re.search(r"L5 offsets:\s*(.+)", (made.stdout or "") + (made.stderr or ""))
            if line and facts.get("L5 offsets") != line.group(1).strip():
                self.reporter.bad(f"the Dolby Vision active area is {facts.get('L5 offsets')}, planned {line.group(1).strip()}")

    def _check_log(self) -> None:
        print("[log]")
        fdir = self.file.parent
        film_json_path = fdir / "film.json"
        xlog: Optional[Path] = None

        if film_json_path.is_file():
            raw = read_text_file(film_json_path)
            if raw is None:
                self.reporter.warn("could not read film.json")
            else:
                self.raw_film_json = raw
                match = re.search(r'"crf":\s*([\d.]+)', raw, re.IGNORECASE)
                if match:
                    self.crf_film = match.group(1)

                encode = read_json_file(fdir / "encode.json")
                if isinstance(encode, Mapping):
                    encode_rc = _display(_ci_get(encode, "rc", "")).lower()
                    bitrate = _ci_get(encode, "bitrate")
                    crf = _ci_get(encode, "crf")
                    if encode_rc == "2pass" and bitrate not in (None, ""):
                        self.crf_film = f"2-pass {format_scalar(bitrate)}"
                    elif crf is not None:
                        self.crf_film = format_scalar(crf)

                match = re.search(r'"codec":\s*"(\w+)"', raw, re.IGNORECASE)
                if match:
                    self.log_codec = match.group(1)
                xlog = fdir / ("x264.log" if self.log_codec.lower() == "x264" else "x265.log")

        if xlog is not None and xlog.is_file():
            log_text = read_text_file(xlog)
            if log_text is None:
                self.reporter.warn(f"could not read {xlog.name}")
            else:
                self.txt = log_text
                print(
                    f"  using {xlog.name} + film.json (CRF {self.crf_film or '?'})"
                )
                source = source_from_film_json(self.raw_film_json, self.film_config)
                if source and Path(source).is_file():
                    source_result = run_tool(
                        [
                            self.tools.ffprobe,
                            "-v",
                            "error",
                            "-select_streams",
                            "v:0",
                            "-show_entries",
                            "stream_tags=title",
                            "-of",
                            "default=nw=1:nk=1",
                            source,
                        ]
                    )
                    if source_result.ok:
                        match = re.search(r"(\d+)\s*kbps", source_result.stdout, re.IGNORECASE)
                        if match:
                            self.src_vid = float(match.group(1)) / 1000
        else:
            self.reporter.warn(
                f"log not found for {self.base} (film.json + x264.log/x265.log)"
            )

        if self.txt:
            self.stats = extract_stat_lines(self.txt)
            if self.dv is not None and not re.search(
                r"VES muxing with Dolby Vision RPU file successful", self.txt, re.IGNORECASE
            ):
                if self.has_rpu:
                    self.reporter.ok("Dolby Vision: RPU present in stream (injected after encode)")
                else:
                    self.reporter.bad(
                        "log lacks 'VES muxing ... successful' and the stream has no RPU"
                    )

        summary = parse_encode_summary(self.txt)
        if summary is not None:
            frames, fps, kbps = summary
            self.enc_kbps_real = kbps
            print(f"  final: {frames} frames, {kbps / 1000:.1f} Mbps video, {fps:.1f} fps")
            if self._tier() == "compact" and kbps > 12000:
                self.reporter.bad(f"Compact but {kbps:.0f} kbps > 12000")
            if self._tier() == "transparent" and kbps < 12000:
                self.reporter.warn(
                    f"Transparent but {kbps:.0f} kbps < 12000 (read as Compact)"
                )

    def _check_starved_and_stats(self) -> None:
        self.bqp = last_bqp(self.txt)
        numbers = starved_targets(self.bqp, self.src_vid, self.codec_name)
        if numbers is not None:
            cap75, base_target, target = numbers
            self.target = target
            print("")
            print("[starved]  B QP vs 75% of source")
            print(f"  B Avg QP {self.bqp:.2f}  ->  {self.bqp:.1f} Mbps")
            print(f"  75% of source ({self.src_vid:.1f} Mbps)  ->  {cap75:.1f} Mbps")
            print(f"  target = min(...) = {base_target:.1f} Mbps")
            if self.codec_name == "hevc":
                print(f"  x265: +1 Mbps over target -> {target:.1f} Mbps")

            if self.enc_kbps_real:
                enc_mbps = self.enc_kbps_real / 1000
                delta = enc_mbps - target
                print(f"  encode {enc_mbps:.1f} Mbps  ({delta:.1f} vs target)")
                verdict = verdict_kind(delta, target)
                if verdict == "close":
                    self.reporter.ok("close to target")
                elif verdict == "under":
                    if self._tier() == "compact" and target > 12:
                        self.reporter.warn(
                            "under target: it does not fit in Compact (12 Mbps); staff may ask "
                            f"for Transparent up to {target:.1f} Mbps"
                        )
                    else:
                        self.reporter.warn(
                            f"under target by {abs(delta):.1f} Mbps; if staff asks, the reason "
                            "is the tier, not the encode"
                        )
                else:
                    self.reporter.warn(
                        f"over target by {delta:.1f} Mbps; not a problem, it just uses more bitrate"
                    )

        if self.stats:
            sets = len(re.findall(r"x26[45] \[info\]: frame I:", self.txt, re.IGNORECASE))
            note = f" (the log has {sets} passes; showing the last one)" if sets > 1 else ""
            print(f"  stats{note}:")
            for line in self.stats:
                print(f"    {line}")

    def _update_plan(self) -> None:
        plan_path = self.file.parent / "plan.txt"
        if not (
            plan_path.is_file()
            and self.bqp
            and self.enc_kbps_real
        ):
            return
        text = read_text_file(plan_path)
        if text is None:
            self.reporter.warn("could not read plan.txt")
            return
        keep = strip_crf_block(text.splitlines())
        crf_used = extract_crf_used(self.txt, self.crf_film)
        enc_mbps = self.enc_kbps_real / 1000 if self.enc_kbps_real else None
        block = build_crf_block(
            crf_used,
            self.enc_kbps_real,
            self.bqp,
            self.target,
            enc_mbps,
        )
        try:
            write_lines(plan_path, keep + block)
        except OSError as exc:
            self.reporter.warn(f"could not update plan.txt: {_short_detail(exc)}")
            return
        print("  In plan.txt: [CRF result] written.")

    def _update_releases_csv(self) -> None:
        if self.work_root is None or not is_logged_film(self.file, self.work_root):
            print(f"[releases.csv] skip: not a film folder of {self.work_root}")
            return
        csv_path = self.work_root / "_releases.csv"
        if not csv_path.is_file():
            return
        if not is_release_name(self.base):
            print(
                f"[releases.csv] skip: the name does not end in one of your groups (optionally v2): {self.base}"
            )
            return

        tier = group_tier(self.base)
        codec = "x265" if self.codec_name == "hevc" else "x264"
        crf = release_crf_value(self.txt, self.crf_film)
        kb_val = str(ps_int(self.enc_kbps_real)) if self.enc_kbps_real else ""
        qp_val = f"{self.bqp:.2f}" if self.bqp else ""
        src_val = str(ps_int(self.src_vid * 1000)) if self.src_vid else ""

        text = read_text_file(csv_path)
        if text is None:
            self.reporter.warn("could not read _releases.csv")
            return
        rows = text.splitlines()
        idx, matched_base = find_release_row(rows, self.base)
        base_to_write = matched_base if idx >= 0 else self.base

        tags = audio_rules.audio_name_tags(self.first_audio) if self.first_audio is not None else []
        audio_tag = tags[0].upper() if tags else ""
        src_tag = source_tag(self.name)
        rp_tag = "REPACK" if "repack" in self.nlow else ""
        rec = ""
        if idx >= 0:
            cells = rows[idx].split(",")
            if len(cells) >= 8:
                rec = cells[7]
            if len(cells) >= 6 and cells[5].upper() == "REPACK":
                rp_tag = "REPACK"
        rec = recommended_crf(self.file.parent) or rec

        day = self.today().strftime("%Y-%m-%d")
        line = ",".join(
            [
                base_to_write,
                tier,
                codec,
                audio_tag,
                src_tag,
                rp_tag,
                crf,
                rec,
                kb_val,
                qp_val,
                src_val,
                day,
            ]
        )
        if idx >= 0:
            rows[idx] = line
        else:
            rows.append(line)
        if not rows or not rows[0].startswith("film,"):
            rows.insert(0, CSV_HEADER)
        try:
            write_lines(csv_path, rows)
        except OSError as exc:
            self.reporter.warn(f"could not update _releases.csv: {_short_detail(exc)}")
            return
        print(
            f"[releases.csv] row written: {base_to_write} "
            f"({tier}, {codec}, CRF {crf or '?'})"
        )

    def _stdin_is_interactive(self) -> bool:
        try:
            return bool(self.stdin.isatty())
        except (AttributeError, OSError, ValueError):
            return False

    def _check_attachments(self) -> None:
        print("[attachments]")
        mkv_json, _mkv_result = self._mkvmerge_json()
        if mkv_json is None:
            self.reporter.warn("could not inspect attachments (mkvmerge -J)")
            return
        raw_attachments = _ci_get(mkv_json, "attachments")
        attachments = (
            [item for item in raw_attachments if isinstance(item, Mapping)]
            if isinstance(raw_attachments, list)
            else []
        )
        if not attachments:
            self.reporter.ok("none")
            return

        self.reporter.bad(f"{len(attachments)} attachments in file:")
        for attachment in attachments:
            print(
                f"    id {_display(_ci_get(attachment, 'id'))}: "
                f"{_display(_ci_get(attachment, 'file_name'))} "
                f"({_display(_ci_get(attachment, 'content_type'))})"
            )

        if self.no_prompt or not self._stdin_is_interactive():
            if self.no_prompt:
                print("  (--no-prompt: file not touched; run without it to remove them)")
            else:
                print(
                    "  (stdin is not interactive: behaving like --no-prompt; file not touched)"
                )
            return

        try:
            answer = input("Remove these attachments now? [y/N] ").strip().lower()
        except (EOFError, KeyboardInterrupt):
            print("")
            answer = ""
        if answer not in {"y", "yes"}:
            print("  (attachments left untouched)")
            return

        for attachment in attachments:
            attachment_id = _display(_ci_get(attachment, "id"))
            delete_result = run_tool(
                [
                    self.tools.mkvpropedit,
                    str(self.file),
                    "--delete-attachment",
                    attachment_id,
                ]
            )
            if not delete_result.ok:
                self.reporter.warn(
                    f"could not delete attachment {attachment_id} "
                    f"({_short_detail(tool_problem(delete_result))})"
                )

        check_json, _check_result = self._mkvmerge_json()
        if check_json is None:
            self.reporter.warn("could not verify attachments after removal (mkvmerge -J)")
            return
        remaining_raw = _ci_get(check_json, "attachments")
        remaining = remaining_raw if isinstance(remaining_raw, list) else []
        if not remaining:
            self.reporter.ok("attachments removed")
            self.reporter.errors = max(0, self.reporter.errors - 1)
        else:
            self.reporter.warn("attachments remain")

    def _check_tags(self) -> None:
        print("[tags]")
        result = run_tool([self.tools.mkvextract, str(self.file), "tags", "-"])
        if not result.ok:
            self.reporter.warn(
                f"could not read existing tags (mkvextract: {_short_detail(tool_problem(result))})"
            )
            return
        found = parse_tags_text(result.stdout)
        if not found:
            self.reporter.warn(
                "no IMDB/TMDB in the container (add the IDs on the Mux page)"
            )
            return
        if "IMDB" in found:
            print(f"  IMDB   {found['IMDB']}")
        if "TMDB" in found:
            print(f"  TMDB   {found['TMDB']}")
        if "TVDB" in found:
            print(f"  TVDB   {found['TVDB']}")
        if "TVDB2" in found:
            print(f"  TVDB2  {found['TVDB2']}")
        if "IMDB" in found and "TMDB" in found:
            self.reporter.ok("IMDB and TMDB present")
        else:
            self.reporter.warn("incomplete tags: IMDB or TMDB missing")

    def _finish(self) -> int:
        print("")
        if self.reporter.errors == 0 and self.reporter.warnings == 0:
            print("OK: nothing to fix.")
            return 0
        if self.reporter.errors == 0:
            print(f"Done, with {self.reporter.warnings} warnings.")
            return 0
        print(
            f"{self.reporter.errors} problems, {self.reporter.warnings} warnings. "
            "Fix before upload."
        )
        return 1


def _configure_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if not callable(reconfigure):
            continue
        try:
            reconfigure(encoding="utf-8", errors="replace")
        except (OSError, ValueError):
            pass


def main(argv: Optional[Sequence[str]] = None) -> int:
    _configure_stdio()
    args = build_parser().parse_args(argv)
    tools = Tools(
        ffprobe=args.ffprobe or str(paths.FFPROBE),
        mkvmerge=args.mkvmerge or str(paths.MKVMERGE),
        mkvextract=args.mkvextract or str(paths.MKVEXTRACT),
        mkvpropedit=args.mkvpropedit or str(paths.MKVPROPEDIT),
    )
    reporter = Reporter()

    candidate = Path(os.path.expanduser(args.file))
    if not candidate.is_file():
        reporter.bad(f"File not found: {args.file}")
        return 1
    final_path = Path(os.path.abspath(str(candidate)))

    print("")
    print(f"=== {final_path.name}")
    verifier = Verifier(
        final_path,
        tools,
        reporter,
        group=args.group,
        no_prompt=args.no_prompt,
        read_only=args.read_only,
        work_root=Path(args.work_root).expanduser() if args.work_root else paths.WORKROOT,
        stdin=sys.stdin,
    )
    return verifier.run()


if __name__ == "__main__":
    raise SystemExit(main())
