#!/usr/bin/env python3
"""Cross-platform port of compare-tool.ps1 for VSView comparisons.

Creates ``compare.vpy`` with one tab per input plus an optional interleaved
COMPARE tab. It uses only the Python standard library. VapourSynth work
(probing ``.vpy`` sources, FFMS2/BestSource pre-indexing) is delegated to the
configured VSPY interpreter.

CLI (used by film.py):
    python compare_tool.py --out-dir DIR --crop "T,B,L,R" \
        --input "path|Label|+N" [--input ...] [--width N] [--no-labels] \
        [--no-tonemap] [--interleave] [--no-open]

``--crop`` is top,bottom,left,right, matching compare-tool.ps1 -Crop and
film.py's saved video.crop mapping ``ct,cb,cl,cr``.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import math
import os
import re
import shlex
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Sequence

DEFAULT_FPS = (24000, 1001)
VIDEO_EXTENSIONS = {".mkv", ".mp4", ".m2ts", ".ts", ".mov", ".webm"}

# Label defaults copied from compare-tool.ps1. Sizes are relative to image height.
LABEL_SIZE = 30
LABEL_SMALL = 0.50
LABEL_PAD = 0.45
LABEL_GAP = 0.30
LABEL_LINE_GAP = 1.1
LABEL_STROKE = 14
LABEL_COLOR = (255, 255, 255)
LABEL_SMALL_COLOR = (235, 235, 235)
LABEL_SHOW_INFO = True

BOLD_FONT_NAMES = (
    "arialbd.ttf",
    "segoeuib.ttf",
    "DejaVuSans-Bold.ttf",
    "LiberationSans-Bold.ttf",
    "NotoSans-Bold.ttf",
    "FreeSansBold.ttf",
    "Ubuntu-B.ttf",
    "UbuntuSans-Bold.ttf",
)
REGULAR_FONT_NAMES = (
    "arial.ttf",
    "segoeui.ttf",
    "DejaVuSans.ttf",
    "LiberationSans-Regular.ttf",
    "LiberationSans.ttf",
    "NotoSans-Regular.ttf",
    "FreeSans.ttf",
    "Ubuntu-R.ttf",
    "UbuntuSans-Regular.ttf",
)


class CompareError(RuntimeError):
    """A user-facing comparison setup error."""


@dataclass(frozen=True)
class Crop:
    """Crop in top,bottom,left,right order (the compare-tool.ps1 -Crop order)."""

    top: int = 0
    bottom: int = 0
    left: int = 0
    right: int = 0

    def any(self) -> bool:
        return bool(self.top or self.bottom or self.left or self.right)


@dataclass(frozen=True)
class InputSpec:
    path_text: str
    label: str = ""
    offset: int = 0
    moves: tuple[tuple[int, int], ...] = ()


@dataclass(frozen=True)
class MediaInfo:
    path: Path
    label: str
    offset: int
    width: int
    height: int
    fps_text: str
    duration: float
    is_vpy: bool
    moves: tuple[tuple[int, int], ...] = ()


@dataclass(frozen=True)
class FileGeometry:
    index: int
    same_format: bool
    # crop_resize: src_left/src_top/src_width/src_height crop-resize the full frame.
    # margin_resize: src_top/src_height crop or extend margins by at most 16 px.
    # resize: straight Spline36 to the target size.
    kind: str
    src_left: float = 0.0
    src_top: float = 0.0
    src_width: float | None = None
    src_height: float | None = None


@dataclass(frozen=True)
class GeometryPlan:
    reference_index: int
    max_w: int
    max_h: int
    has_crop: bool
    fps_num: int
    fps_den: int
    target_w: int
    target_h: int
    files: tuple[FileGeometry, ...]


@dataclass(frozen=True)
class ToolPaths:
    engine_root: Path
    config: Mapping[str, str]
    tools_root: Path
    plugins_dir: Path
    vspy: Path
    ffprobe: Path | None
    vsview: Path | None
    bestsource: Path | None
    placebo: Path | None
    ffms2: Path | None
    ffmsindex: Path | None


# --------------------------------------------------------------------------- CLI


def parse_crop(text: str | None) -> Crop:
    """Parse top,bottom,left,right (or an empty string / ``0`` for no crop)."""

    value = (text or "").strip()
    if not value or value == "0":
        return Crop()
    parts = [part.strip() for part in value.split(",")]
    if len(parts) != 4 or any(not part.isdigit() for part in parts):
        raise ValueError(
            "--crop needs four non-negative integers in top,bottom,left,right order (or 0)."
        )
    top, bottom, left, right = (int(part) for part in parts)
    return Crop(top=top, bottom=bottom, left=left, right=right)


def parse_input_arg(value: str) -> InputSpec:
    """Parse PS1-style ``path|Label|+N`` input (label and offset are optional).

    ``Label @46000=46120``: from frame 46000 on, show the picture seen at 46120 in this file's tab.
    """

    if not value or not value.strip():
        raise ValueError("An --input value cannot be empty.")
    parts = value.split("|")
    path_text = parts[0].strip()
    if not path_text:
        raise ValueError(f"Input has no file path before '|': {value!r}")
    rest = parts[1:]
    offset = 0
    if rest and re.fullmatch(r"[+-]?\d+", rest[-1].strip()):
        offset = int(rest.pop().strip())
    label = "|".join(rest).strip()
    moves: tuple[tuple[int, int], ...] = ()
    match = re.fullmatch(r"(.*?)((?:\s*@\d+=\d+)+)", label)
    if match:
        label = match.group(1).strip()
        moves = tuple((int(a), int(b)) for a, b in re.findall(r"@(\d+)=(\d+)", match.group(2)))
    return InputSpec(path_text=path_text, label=label, offset=offset, moves=moves)


def collect_inputs(values: Sequence[str]) -> list[InputSpec]:
    """Resolve input files/folders, validate them, and remove duplicates."""

    specs: list[InputSpec] = []
    seen: set[str] = set()
    for raw in values:
        parsed = parse_input_arg(raw)
        candidate = Path(parsed.path_text).expanduser()
        if candidate.is_dir():
            children = sorted(
                (
                    child
                    for child in candidate.iterdir()
                    if child.is_file() and child.suffix.lower() in VIDEO_EXTENSIONS
                ),
                key=lambda child: child.name.lower(),
            )
            for child in children:
                resolved = child.resolve()
                key = os.path.normcase(str(resolved))
                if key not in seen:
                    seen.add(key)
                    specs.append(InputSpec(path_text=str(resolved)))
            continue
        if not candidate.is_file():
            raise CompareError(f"Input does not exist: {parsed.path_text}")
        resolved = candidate.resolve()
        key = os.path.normcase(str(resolved))
        if key in seen:
            continue
        seen.add(key)
        specs.append(InputSpec(path_text=str(resolved), label=parsed.label, offset=parsed.offset, moves=parsed.moves))
    if len(specs) < 2:
        raise CompareError(
            "At least two input files are required. Pass --input once per file "
            "(or point --input at a folder with at least two videos)."
        )
    return specs


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="compare_tool.py",
        description=(
            "Create a VSView comparison script (cross-platform port of compare-tool.ps1). "
            "Crop order is top,bottom,left,right."
        ),
    )
    parser.add_argument("--out-dir", help="Folder for compare.vpy (default: next to the last input)")
    parser.add_argument(
        "--crop",
        default="",
        help='Crop in top,bottom,left,right order, e.g. "42,42,0,0" (or 0 for none)',
    )
    parser.add_argument(
        "--crop-first",
        action="store_true",
        help="The crop is in the first input's pixels (default: the largest input's)",
    )
    parser.add_argument(
        "--input",
        dest="inputs",
        action="append",
        default=[],
        metavar="PATH|LABEL|+N",
        help="Input video or .vpy source; repeat at least twice. +N skips N frames, -N prepends black frames.",
    )
    parser.add_argument("--width", type=int, default=0, help="Target width override (even-rounded)")
    parser.add_argument("--no-labels", action="store_true", help="Do not burn names/frame info into the image")
    parser.add_argument(
        "--no-tonemap",
        action="store_true",
        help="Keep HDR raw when all inputs are HDR; mixed HDR+SDR still tonemaps HDR inputs",
    )
    parser.add_argument("--interleave", action="store_true", help="Add the interleaved COMPARE tab first")
    parser.add_argument("--no-open", action="store_true", help="Do not launch VSView after writing the script")
    parser.add_argument("--vspy", metavar="PATH", help="Python with VapourSynth (default: tool_paths.json / venv / PATH)")
    parser.add_argument("--ffprobe", metavar="PATH", help="ffprobe executable (default: tool_paths.json / PATH)")
    parser.add_argument("--vsview", metavar="PATH", help="VSView executable (default: tool_paths.json / PATH)")
    parser.add_argument("--bestsource", metavar="PATH", help="BestSource plugin override")
    parser.add_argument("--placebo", metavar="PATH", help="libplacebo VapourSynth plugin override")
    parser.add_argument("--ffms2", metavar="PATH", help="FFMS2 plugin override")
    parser.add_argument("--ffmsindex", metavar="PATH", help="ffmsindex executable override")
    parser.add_argument("--vsplugins-dir", metavar="DIR", help="VapourSynth plugins folder override")
    return parser


# ------------------------------------------------------------------------ names


def short_name(path: Path | str) -> str:
    """Short tab/label name, matching compare-tool.ps1 ShortName."""

    stem = Path(path).stem
    match = re.fullmatch(r"(crf|abr)[_-]?(\d+(?:[.,]\d+)?)", stem, re.IGNORECASE)
    if match:
        return f"{match.group(1).upper()} {match.group(2).replace(',', '.')}"
    if re.search(r"remux", stem, re.IGNORECASE):
        return "REMUX"
    if re.search(r"-nogroup$", stem, re.IGNORECASE):
        return "NoGroup"
    match = re.search(r"-([A-Za-z0-9]{3,18})$", stem)
    if match:
        return match.group(1)
    return stem[:26] if len(stem) > 26 else stem


def clean_tab_name(name: str) -> str:
    """VSView treats braces specially; PS1 strips them from tab names."""

    return name.replace("{", "").replace("}", "")


def display_name(info: MediaInfo) -> str:
    return clean_tab_name(info.label.strip() or short_name(info.path))


def parse_fps(value: str | None) -> tuple[int, int] | None:
    match = re.fullmatch(r"(\d+)/(\d+)", (value or "").strip())
    if not match:
        return None
    num, den = int(match.group(1)), int(match.group(2))
    return (num, den) if num > 0 and den > 0 else None


def frame_speed(info: MediaInfo, first: MediaInfo) -> float:
    """Frames of info per frame of first: 25/24 for a 24 fps film stored as 25 fps with doubled frames
    (same duration), 1 for the same frames played faster (same frame count)."""

    a, b = parse_fps(info.fps_text), parse_fps(first.fps_text)
    if not a or not b or info.duration <= 0 or first.duration <= 0:
        return 1.0
    ratio = (a[0] / a[1]) / (b[0] / b[1])
    if abs(ratio - 1) < 0.01:
        return 1.0
    time = abs(math.log(info.duration / first.duration))
    count = abs(math.log(info.duration * ratio / first.duration))
    return ratio if time < count else 1.0


def ffms2_expected_frames(fps_text: str | None, duration: float) -> int:
    fps = parse_fps(fps_text)
    if not fps or duration <= 0:
        return 0
    return int(duration * fps[0] / fps[1])


# --------------------------------------------------------------------- geometry


def plan_geometry(
    infos: Sequence[MediaInfo],
    crop: Crop = Crop(),
    width_override: int = 0,
    crop_first: bool = False,
) -> GeometryPlan:
    """Port of compare-tool.ps1's target geometry/crop selection.

    - reference = the largest image by area, or the first input with crop_first
      (an already cropped 2160p release can be larger than the uncropped source);
    - crop applies only to inputs whose aspect ratio is within 0.01 of the reference;
    - target width = smallest active width (or --width), rounded down to even;
    - target height = even-rounded aspect-correct height from the first input's active size.
    """

    if not infos:
        raise ValueError("At least one input is needed for geometry.")
    for info in infos:
        if info.width <= 0 or info.height <= 0:
            raise ValueError(f"Invalid image geometry {info.width}x{info.height} for {info.path}.")
    ref_index = max(range(len(infos)), key=lambda i: infos[i].width * infos[i].height)
    if crop_first:
        ref_index = 0
    max_w, max_h = infos[ref_index].width, infos[ref_index].height
    ref_ratio = max_w / max_h
    has_crop = crop.any()
    same_format = tuple(abs(info.width / info.height - ref_ratio) < 0.01 for info in infos)

    def active_w(index: int) -> float:
        info = infos[index]
        if has_crop and same_format[index]:
            return info.width - (crop.left + crop.right) * info.height / max_h
        return float(info.width)

    def active_h(index: int) -> float:
        info = infos[index]
        if has_crop and same_format[index]:
            return info.height - (crop.top + crop.bottom) * info.height / max_h
        return float(info.height)

    min_w = min(active_w(index) for index in range(len(infos)))
    fps = parse_fps(infos[0].fps_text) or DEFAULT_FPS
    if width_override > 0:
        min_w = float(width_override)
    target_w = int(math.floor(min_w / 2.0) * 2)
    first_active_w = active_w(0)
    first_active_h = active_h(0)
    if first_active_w <= 0:
        raise ValueError("The first input has no active width after crop.")
    target_h = int(round((first_active_h * target_w / first_active_w) / 2.0) * 2)
    if target_w < 2 or target_h < 2:
        raise ValueError(f"Calculated target geometry is invalid: {target_w}x{target_h}.")

    files: list[FileGeometry] = []
    for index, info in enumerate(infos):
        if has_crop and same_format[index]:
            scale = info.height / max_h
            left = crop.left * scale
            right = crop.right * scale
            top = crop.top * scale
            bottom = crop.bottom * scale
            files.append(
                FileGeometry(
                    index=index,
                    same_format=True,
                    kind="crop_resize",
                    src_left=left,
                    src_top=top,
                    src_width=info.width - left - right,
                    src_height=info.height - top - bottom,
                )
            )
        elif (
            info.width == target_w
            and info.height != target_h
            and abs(info.height - target_h) <= 16
        ):
            files.append(
                FileGeometry(
                    index=index,
                    same_format=same_format[index],
                    kind="margin_resize",
                    src_top=(info.height - target_h) / 2.0,
                    src_height=float(target_h),
                )
            )
        else:
            files.append(
                FileGeometry(index=index, same_format=same_format[index], kind="resize")
            )
    return GeometryPlan(
        reference_index=ref_index,
        max_w=max_w,
        max_h=max_h,
        has_crop=has_crop,
        fps_num=fps[0],
        fps_den=fps[1],
        target_w=target_w,
        target_h=target_h,
        files=tuple(files),
    )


def _num(value: float | int) -> str:
    value = float(value)
    if value == int(value):
        return str(int(value))
    return format(value, ".15g")


# ------------------------------------------------------------------ fonts


def default_font_roots() -> list[Path]:
    """Font folders for the current platform (no Windows paths on Linux)."""

    if os.name == "nt":
        roots: list[Path] = []
        windows_dir = os.environ.get("WINDIR") or os.environ.get("SystemRoot")
        if windows_dir:
            roots.append(Path(windows_dir) / "Fonts")
        local = os.environ.get("LOCALAPPDATA")
        if local:
            roots.append(Path(local) / "Microsoft" / "Windows" / "Fonts")
        return roots
    if sys.platform == "darwin":
        home = Path.home()
        return [
            Path("/System/Library/Fonts"),
            Path("/System/Library/Fonts/Supplemental"),
            Path("/Library/Fonts"),
            home / "Library" / "Fonts",
        ]
    home = Path.home()
    roots = [Path("/usr/share/fonts"), Path("/usr/local/share/fonts")]
    xdg_data = os.environ.get("XDG_DATA_HOME")
    if xdg_data:
        roots.append(Path(xdg_data) / "fonts")
    roots.extend([home / ".local" / "share" / "fonts", home / ".fonts"])
    return roots


def find_fonts(roots: Sequence[Path] | None = None) -> tuple[str, str]:
    """Find a (bold, regular) TTF/OTF pair using platform-appropriate folders.

    Returns empty strings when nothing was found; the generated script then
    falls back to Pillow's built-in default font.
    """

    search_roots = list(roots) if roots is not None else default_font_roots()
    files: list[Path] = []
    for root in search_roots:
        try:
            if not root.is_dir():
                continue
            for candidate in root.rglob("*"):
                if candidate.is_file() and candidate.suffix.lower() in (".ttf", ".otf"):
                    files.append(candidate)
        except OSError:
            continue
    files.sort(key=lambda p: str(p).lower())
    by_name: dict[str, Path] = {}
    for candidate in files:
        by_name.setdefault(candidate.name.lower(), candidate)

    def pick(names: Sequence[str], keyword_groups: Sequence[Sequence[str]]) -> str:
        for name in names:
            found = by_name.get(name.lower())
            if found is not None:
                return str(found)
        for keywords in keyword_groups:
            for candidate in files:
                low = candidate.name.lower()
                if all(keyword in low for keyword in keywords):
                    return str(candidate)
        return ""

    bold = pick(BOLD_FONT_NAMES, (("sans", "bold"), ("bold",), ("heavy",)))
    regular = pick(REGULAR_FONT_NAMES, (("sans", "regular"), ("sans",)))
    if not bold:
        bold = regular
    if not regular:
        regular = bold
    return bold, regular


# ---------------------------------------------------------------- tool discovery


def load_tool_paths(engine_root: Path) -> dict[str, str]:
    """Read engine-root tool_paths.json; malformed/missing files mean no overrides."""

    try:
        raw = (Path(engine_root) / "tool_paths.json").read_text(encoding="utf-8")
        data = json.loads(raw)
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    return {
        str(key): value.strip()
        for key, value in data.items()
        if isinstance(value, str) and value.strip()
    }


def _config_path(value: str | None, base: Path) -> Path | None:
    if not value:
        return None
    path = Path(value).expanduser()
    return path if path.is_absolute() else base / path


def _cli_path(value: str | None) -> Path | None:
    if not value:
        return None
    return Path(value).expanduser()


def _unique_paths(paths: Iterable[Path | None]) -> list[Path]:
    seen: set[str] = set()
    result: list[Path] = []
    for path in paths:
        if path is None:
            continue
        key = os.path.normcase(str(path))
        if key not in seen:
            seen.add(key)
            result.append(path)
    return result


def _first_file(paths: Iterable[Path | None]) -> Path | None:
    for path in _unique_paths(paths):
        try:
            if path.is_file():
                return path
        except OSError:
            continue
    return None


def _python_has_vapoursynth() -> bool:
    try:
        return importlib.util.find_spec("vapoursynth") is not None
    except (ImportError, ValueError):
        return False


def plugin_suffix() -> str:
    if os.name == "nt":
        return ".dll"
    if sys.platform == "darwin":
        return ".dylib"
    return ".so"


def plugin_names(kind: str) -> tuple[str, ...]:
    """Platform-appropriate plugin filenames."""

    suffix = plugin_suffix()
    if kind == "bestsource":
        return ("bestsource.dll", "libbestsource.dll") if os.name == "nt" else (
            f"libbestsource{suffix}",
            f"bestsource{suffix}",
        )
    if kind == "placebo":
        return ("libvs_placebo.dll",) if os.name == "nt" else (f"libvs_placebo{suffix}",)
    if kind == "ffms2":
        return ("ffms2.dll",) if os.name == "nt" else (f"libffms2{suffix}", f"ffms2{suffix}")
    raise KeyError(kind)


def _python_plugin_dirs(vspy: Path) -> list[Path]:
    """Candidate VapourSynth plugin directories near the VSPY interpreter."""

    if os.name == "nt":
        candidates = [
            vspy.parent / "Lib" / "site-packages" / "vapoursynth" / "plugins",
            vspy.parent / "Lib" / "site-packages" / "vapoursynth" / "plugins" / "ffms2",
        ]
    else:
        roots = {vspy.parent.parent, vspy.parent}
        candidates = []
        for root in roots:
            for pattern in (
                "lib/python*/site-packages/vapoursynth/plugins",
                "lib/python*/dist-packages/vapoursynth/plugins",
                "lib/vapoursynth/plugins",
            ):
                try:
                    candidates.extend(root.glob(pattern))
                except OSError:
                    continue
    return _unique_paths(candidates)


def _system_plugin_dirs() -> list[Path]:
    if os.name == "nt":
        return []
    if sys.platform == "darwin":
        raw = ["/opt/homebrew/lib/vapoursynth", "/usr/local/lib/vapoursynth"]
    else:
        raw = [
            "/usr/lib/vapoursynth",
            "/usr/lib64/vapoursynth",
            "/usr/local/lib/vapoursynth",
            "/usr/lib/x86_64-linux-gnu/vapoursynth",
            "/usr/lib/aarch64-linux-gnu/vapoursynth",
        ]
    return [Path(item) for item in raw if Path(item).is_dir()]


def discover_tools(
    engine_root: Path,
    explicit: Mapping[str, str | None] | None = None,
    *,
    which: Callable[[str], str | None] = shutil.which,
    python_has_vs: bool | None = None,
) -> ToolPaths:
    """Resolve VSPY, ffprobe, VSView and source plugins.

    Precedence: explicit CLI flags, engine-root tool_paths.json, then
    platform candidates (engine venv, VSPY package plugins, system locations,
    PATH). Plugin filenames use .so on Linux and .dll on Windows.
    """

    engine_root = Path(engine_root).resolve()
    config = load_tool_paths(engine_root)
    explicit = {key: value for key, value in (explicit or {}).items() if value}
    tools_root = _config_path(config.get("tools_dir"), engine_root) or engine_root
    plugins_dir = (
        _cli_path(explicit.get("vsplugins_dir"))
        or _config_path(config.get("vsplugins_dir"), tools_root)
        or tools_root / "vsplugins"
    )
    cwd = Path.cwd()

    def resolve_command(value: str | None, *, explicit_value: bool) -> Path | None:
        """Resolve a tool setting that may be a path or a bare command name."""

        if not value:
            return None
        raw = str(value).strip()
        base = cwd if explicit_value else engine_root
        path = Path(raw).expanduser()
        if path.is_absolute():
            return path
        if "/" in raw or "\\" in raw:
            return base / path
        found = which(raw)
        if found:
            return Path(found)
        candidate = base / path
        if candidate.exists():
            return candidate
        return path

    vspy_override = (
        resolve_command(explicit.get("vspy"), explicit_value=True)
        or resolve_command(config.get("vspy"), explicit_value=False)
        # enKode writes the configured engine interpreter as "python"; the
        # engine itself defaults VSPY to that interpreter when "vspy" is absent.
        or resolve_command(config.get("python"), explicit_value=False)
    )
    if vspy_override is not None:
        vspy = vspy_override
    else:
        candidates: list[Path | None] = []
        if python_has_vs is None:
            python_has_vs = _python_has_vapoursynth()
        if python_has_vs:
            candidates.append(Path(sys.executable))
        for base in (engine_root, tools_root):
            candidates.extend(
                [
                    base / ".venv" / "bin" / "python",
                    base / ".venv" / "Scripts" / "python.exe",
                    base / "venv" / "bin" / "python",
                    base / "venv" / "Scripts" / "python.exe",
                ]
            )
        if os.name == "nt":
            local = os.environ.get("LOCALAPPDATA")
            if local:
                candidates.extend(sorted((Path(local) / "Python").glob("pythoncore-3.*-64/python.exe"), reverse=True))
        for name in ("python3", "python"):
            found = which(name)
            if found:
                candidates.append(Path(found))
        candidates.append(Path(sys.executable))
        vspy = _first_file(candidates) or Path(sys.executable)

    python_plugins = _python_plugin_dirs(vspy)
    system_plugins = _system_plugin_dirs()

    def resolve_plugin(key: str, subdir: str | None = None) -> Path | None:
        override = _cli_path(explicit.get(key)) or _config_path(config.get(key), engine_root)
        if override is not None:
            return override
        names = plugin_names("bestsource" if key == "bestsource" else key)
        directories: list[Path] = []
        if subdir:
            directories.append(plugins_dir / subdir)
        directories.append(plugins_dir)
        directories.extend(python_plugins)
        directories.extend(system_plugins)
        return _first_file(directory / name for directory in directories for name in names)

    ffprobe_override = resolve_command(explicit.get("ffprobe"), explicit_value=True) or resolve_command(
        config.get("ffprobe"), explicit_value=False
    )
    if ffprobe_override is not None:
        ffprobe: Path | None = ffprobe_override
    else:
        ffprobe_candidates: list[Path | None] = []
        ffmpeg_bin = _config_path(config.get("ffmpeg_bin"), engine_root)
        if ffmpeg_bin is not None:
            ffprobe_candidates.append(
                ffmpeg_bin / ("ffprobe.exe" if os.name == "nt" else "ffprobe")
            )
        for name in ("ffprobe", "ffprobe.exe"):
            found = which(name)
            if found:
                ffprobe_candidates.append(Path(found))
        ffprobe_candidates.extend(
            [
                tools_root / "bin" / ("ffprobe.exe" if os.name == "nt" else "ffprobe"),
                tools_root / ("ffprobe.exe" if os.name == "nt" else "ffprobe"),
            ]
        )
        ffprobe = _first_file(ffprobe_candidates)

    vsview_override = resolve_command(explicit.get("vsview"), explicit_value=True) or resolve_command(
        config.get("vsview"), explicit_value=False
    )
    if vsview_override is not None:
        vsview: Path | None = vsview_override
    else:
        vsview_candidates: list[Path | None] = []
        for name in ("vsview", "VSView"):
            found = which(name)
            if found:
                vsview_candidates.append(Path(found))
        home = Path.home()
        vsview_candidates.extend(
            [
                home / ".local" / "bin" / "VSView",
                home / ".local" / "bin" / "vsview",
                vspy.parent / ("Scripts/vsview.exe" if os.name == "nt" else "vsview"),
                Path(sys.executable).parent / ("Scripts/vsview.exe" if os.name == "nt" else "vsview"),
            ]
        )
        vsview = _first_file(vsview_candidates)

    ffmsindex_override = resolve_command(explicit.get("ffmsindex"), explicit_value=True) or resolve_command(
        config.get("ffmsindex"), explicit_value=False
    )
    if ffmsindex_override is not None:
        ffmsindex: Path | None = ffmsindex_override
    else:
        ffmsindex_name = "ffmsindex.exe" if os.name == "nt" else "ffmsindex"
        ffmsindex_candidates: list[Path | None] = []
        found = which("ffmsindex")
        if found:
            ffmsindex_candidates.append(Path(found))
        ffmsindex_candidates.extend(
            [
                plugins_dir / "ffms2" / ffmsindex_name,
                plugins_dir / "ffms2" / "ffmsindex",
                tools_root / "bin" / ffmsindex_name,
                tools_root / ffmsindex_name,
            ]
        )
        ffmsindex = _first_file(ffmsindex_candidates)

    return ToolPaths(
        engine_root=engine_root,
        config=config,
        tools_root=tools_root,
        plugins_dir=plugins_dir,
        vspy=vspy,
        ffprobe=ffprobe,
        vsview=vsview,
        bestsource=resolve_plugin("bestsource", "bestsource"),
        placebo=resolve_plugin("placebo", "placebo"),
        ffms2=resolve_plugin("ffms2", "ffms2"),
        ffmsindex=ffmsindex,
    )


# ------------------------------------------------------------------ probing


_VPY_PROBE_CODE = r"""
import json
import sys

def _clean(value):
    return str(value).replace("\t", " ").replace("\r", " ").replace("\n", " ")[:700]

try:
    import vapoursynth as vs
except Exception as exc:
    print("ERROR\tVapourSynth is not importable in this interpreter: " + _clean(exc))
    raise SystemExit(0)

outputs = {}
original = vs.VideoNode.set_output

def _capture_set_output(self, index=0, *args, **kwargs):
    outputs.setdefault(int(index), self)
    return None

vs.VideoNode.set_output = _capture_set_output
try:
    script_path = sys.argv[1]
    namespace = {"__file__": script_path, "__name__": "__main__"}
    with open(script_path, "r", encoding="utf-8") as handle:
        source = handle.read()
    try:
        exec(compile(source, script_path, "exec"), namespace)
    except SystemExit:
        if not outputs:
            raise
    clip = outputs.get(0)
    if clip is None and outputs:
        clip = next(iter(outputs.values()))
    if clip is None:
        raise RuntimeError("script did not set a VapourSynth output")
    if isinstance(clip, tuple):
        clip = clip[0]
    result = {"width": int(clip.width), "height": int(clip.height), "frames": int(clip.num_frames)}
    print("RESULT\t" + json.dumps(result))
except BaseException as exc:
    print("ERROR\t" + _clean(type(exc).__name__ + ": " + str(exc)))
finally:
    vs.VideoNode.set_output = original
"""


def parse_ffprobe_payload(data: Mapping[str, Any]) -> tuple[int, int, str, float]:
    """Extract first video stream geometry/fps and format duration from ffprobe JSON."""

    streams = data.get("streams")
    if not isinstance(streams, list) or not streams:
        raise CompareError("ffprobe found no video stream.")
    stream = next(
        (
            item
            for item in streams
            if isinstance(item, dict) and item.get("width") is not None and item.get("height") is not None
        ),
        streams[0] if isinstance(streams[0], dict) else None,
    )
    if not isinstance(stream, dict):
        raise CompareError("ffprobe returned an unexpected video stream.")
    try:
        width = int(stream.get("width"))
        height = int(stream.get("height"))
    except (TypeError, ValueError) as exc:
        raise CompareError("ffprobe returned an invalid video geometry.") from exc
    if width <= 0 or height <= 0:
        raise CompareError(f"ffprobe returned invalid video geometry {width}x{height}.")
    fps = str(stream.get("r_frame_rate") or "").strip()
    fmt = data.get("format")
    duration_raw = fmt.get("duration") if isinstance(fmt, dict) else None
    try:
        duration = float(duration_raw)
    except (TypeError, ValueError):
        duration = 0.0
    if duration < 0 or not math.isfinite(duration):
        duration = 0.0
    return width, height, fps, duration


def _run_process(
    command: Sequence[str],
    *,
    timeout: float | None = None,
) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            [str(part) for part in command],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
    except FileNotFoundError as exc:
        raise CompareError(f"Executable not found: {command[0]}") from exc
    except PermissionError as exc:
        raise CompareError(f"Cannot execute {command[0]}: {exc}") from exc
    except subprocess.TimeoutExpired as exc:
        raise CompareError(f"Timed out running {command[0]}.") from exc
    except OSError as exc:
        raise CompareError(f"Could not start {command[0]}: {exc}") from exc


def _process_detail(proc: subprocess.CompletedProcess[str]) -> str:
    detail = (proc.stderr or proc.stdout or "").strip()
    if not detail:
        detail = f"exit code {proc.returncode}"
    return " ".join(detail.split())[:600]


def probe_media(path: Path, ffprobe: Path | None) -> tuple[int, int, str, float]:
    """Probe a media file with ffprobe (first stream/program value)."""

    if ffprobe is None:
        raise CompareError(
            f"ffprobe was not found for {path.name}. Pass --ffprobe or set ffprobe/ffmpeg_bin in tool_paths.json."
        )
    command = [
        str(ffprobe),
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,r_frame_rate:format=duration",
        "-of",
        "json",
        str(path),
    ]
    proc = _run_process(command, timeout=120)
    if proc.returncode != 0:
        raise CompareError(f"ffprobe could not read {path.name}: {_process_detail(proc)}")
    try:
        data = json.loads(proc.stdout)
    except ValueError as exc:
        raise CompareError(f"ffprobe returned invalid JSON for {path.name}: {exc}") from exc
    if not isinstance(data, dict):
        raise CompareError(f"ffprobe returned an unexpected payload for {path.name}.")
    return parse_ffprobe_payload(data)


def _parse_marker_output(
    proc: subprocess.CompletedProcess[str],
    *,
    json_marker: str | None = None,
) -> Any:
    lines = [line.strip() for line in (proc.stdout or "").splitlines() if line.strip()]
    for line in reversed(lines):
        if line.startswith("ERROR\t") or line.startswith("ERROR "):
            detail = line.split(None, 1)[1].strip() if " " in line or "\t" in line else ""
            raise CompareError(detail or "VapourSynth helper failed.")
        if json_marker and line.startswith(json_marker):
            try:
                return json.loads(line[len(json_marker) :].strip())
            except ValueError as exc:
                raise CompareError(f"VapourSynth helper returned invalid JSON: {exc}") from exc
    detail = _process_detail(proc)
    raise CompareError(detail)


def probe_vpy(path: Path, vspy: Path) -> tuple[int, int, int]:
    """Probe a .vpy script with the configured VSPY interpreter (no vspipe)."""

    if not vspy.is_file():
        raise CompareError(
            f"VapourSynth Python (VSPY) was not found: {vspy}. "
            "Pass --vspy PATH or set 'vspy' in tool_paths.json."
        )
    proc = _run_process([str(vspy), "-c", _VPY_PROBE_CODE, str(path)], timeout=300)
    if proc.returncode != 0 and "RESULT\t" not in (proc.stdout or ""):
        raise CompareError(f"VapourSynth could not probe {path.name}: {_process_detail(proc)}")
    try:
        payload = _parse_marker_output(proc, json_marker="RESULT\t")
    except CompareError as exc:
        raise CompareError(
            f"VapourSynth could not probe {path.name} with {vspy}: {exc}. "
            "Install VapourSynth in that interpreter or pass --vspy PATH."
        ) from exc
    try:
        width = int(payload["width"])
        height = int(payload["height"])
        frames = int(payload["frames"])
    except (KeyError, TypeError, ValueError) as exc:
        raise CompareError(f"VapourSynth returned invalid probe data for {path.name}.") from exc
    if width <= 0 or height <= 0 or frames <= 0:
        raise CompareError(f"VapourSynth returned invalid geometry for {path.name}: {width}x{height}, {frames} frames.")
    return width, height, frames


# ------------------------------------------------------- source indexing/preflight


_FFMS2_PROBE_CODE = r"""
import sys

def _clean(value):
    return str(value).replace("\t", " ").replace("\r", " ").replace("\n", " ")[:700]

try:
    import vapoursynth as vs
    core = vs.core
    if not hasattr(core, "ffms2"):
        core.std.LoadPlugin(sys.argv[3], altsearchpath=True)
    clip = core.ffms2.Source(sys.argv[1], threads=4, cachefile=sys.argv[2])
    print("FRAMES\t%d" % clip.num_frames)
except Exception as exc:
    print("ERROR\t" + _clean(type(exc).__name__ + ": " + str(exc)))
"""

_BESTSOURCE_PREINDEX_CODE = r"""
import sys
import os

def _clean(value):
    return str(value).replace("\t", " ").replace("\r", " ").replace("\n", " ")[:700]

# BestSource indexing can decode the whole source. Keep it in the background
# priority class like the PS1 helper did, but use APIs available on each OS.
try:
    if os.name == "nt":
        import ctypes
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.GetCurrentProcess.restype = ctypes.c_void_p
        process = kernel32.GetCurrentProcess()
        kernel32.SetPriorityClass(ctypes.c_void_p(process), 0x40)  # IDLE_PRIORITY_CLASS
        io_priority = ctypes.c_ulong(0)
        ctypes.WinDLL("ntdll").NtSetInformationProcess(
            ctypes.c_void_p(process), 33, ctypes.byref(io_priority), ctypes.sizeof(io_priority)
        )
    else:
        try:
            os.nice(10)
        except Exception:
            pass
except Exception:
    pass

try:
    import vapoursynth as vs
    core = vs.core
    if not hasattr(core, "bs"):
        core.std.LoadPlugin(sys.argv[2], altsearchpath=True)
    clip = core.bs.VideoSource(sys.argv[1], threads=4, showprogress=False)
    print("FRAMES\t%d" % clip.num_frames)
except Exception as exc:
    print("ERROR\t" + _clean(type(exc).__name__ + ": " + str(exc)))
"""


def _parse_frames_output(stdout: str, stderr: str = "", returncode: int | None = None) -> tuple[int | None, str]:
    lines = [line.strip() for line in (stdout or "").splitlines() if line.strip()]
    for line in reversed(lines):
        if line.startswith("FRAMES\t") or line.startswith("FRAMES "):
            try:
                return int(line.split(None, 1)[1].strip()), ""
            except (IndexError, ValueError):
                return None, line
        if line.startswith("ERROR\t") or line.startswith("ERROR "):
            return None, line.split(None, 1)[1].strip() if len(line.split(None, 1)) > 1 else line
    detail = " ".join((stderr or "").split()) or (lines[-1] if lines else f"exit code {returncode}")
    return None, detail[:600]


def _helper_frames(
    vspy: Path,
    code: str,
    args: Sequence[Path | str],
    timeout: float = 3600,
) -> tuple[int | None, str]:
    try:
        proc = _run_process([str(vspy), "-c", code, *[str(arg) for arg in args]], timeout=timeout)
    except CompareError as exc:
        return None, str(exc)
    return _parse_frames_output(proc.stdout, proc.stderr, proc.returncode)


def ffms_probe_frames(vspy: Path, ffms2: Path, path: Path, index: Path) -> tuple[int | None, str]:
    return _helper_frames(vspy, _FFMS2_PROBE_CODE, [path, index, ffms2])


def bestsource_preindex_frames(vspy: Path, bestsource: Path, path: Path) -> tuple[int | None, str]:
    return _helper_frames(vspy, _BESTSOURCE_PREINDEX_CODE, [path, bestsource])


def _run_ffmsindex(ffmsindex: Path, path: Path, index: Path) -> tuple[bool, str]:
    try:
        proc = _run_process([str(ffmsindex), "-f", str(path), str(index)], timeout=7200)
    except CompareError as exc:
        return False, str(exc)
    if proc.returncode != 0:
        return False, _process_detail(proc)
    return True, ""


def prepare_sources(
    infos: Sequence[MediaInfo],
    tools: ToolPaths,
    *,
    echo: Callable[[str], None] = print,
) -> list[bool]:
    """Pre-index media with FFMS2, falling back to BestSource like the PS1 tool.

    Returns one boolean per input: True means the generated script should open
    that input with ``core.bs.VideoSource``; False (for media) means FFMS2.
    ``.vpy`` inputs are always False and opened with runpy in the script.
    """

    use_bestsource = [False] * len(infos)
    vspy_ok = tools.vspy.is_file()
    ffms_ok = (
        vspy_ok
        and tools.ffms2 is not None
        and tools.ffms2.is_file()
        and tools.ffmsindex is not None
        and tools.ffmsindex.is_file()
    )
    if not ffms_ok:
        if tools.ffms2 is None or tools.ffmsindex is None or not tools.ffms2.is_file() or not tools.ffmsindex.is_file():
            echo("  FFMS2 is not installed; using BestSource.")
        for index, info in enumerate(infos):
            if not info.is_vpy:
                use_bestsource[index] = True
    else:
        assert tools.ffms2 is not None and tools.ffmsindex is not None
        for index, info in enumerate(infos):
            if info.is_vpy:
                continue
            path = info.path
            index_path = Path(str(path) + ".ffindex")
            try:
                if index_path.exists() and index_path.stat().st_mtime < path.stat().st_mtime:
                    index_path.unlink()
            except OSError:
                pass
            expected = ffms2_expected_frames(info.fps_text, info.duration)
            valid = False
            for _attempt in range(2):
                if not index_path.is_file():
                    echo(f"  indexing with FFMS2 (may take a while): {path.name}")
                    _run_ffmsindex(tools.ffmsindex, path, index_path)
                got, detail = ffms_probe_frames(tools.vspy, tools.ffms2, path, index_path)
                if got is None or got <= 0:
                    echo(f"  FFMS2 could not index {path.name}: {detail.strip() or 'unknown error'}")
                    try:
                        index_path.unlink(missing_ok=True)
                    except OSError:
                        pass
                elif expected <= 0 or abs(got - expected) <= expected * 0.01:
                    valid = True
                    echo(f"  FFMS2 index ok: {got} frames")
                    break
                else:
                    echo(
                        f"  FFMS2 index mismatch ({got} frames vs {expected} expected) - rebuilding"
                    )
                    try:
                        index_path.unlink(missing_ok=True)
                    except OSError:
                        pass
            if not valid:
                use_bestsource[index] = True
                echo(f"  using BestSource fallback: {path.name}")

    missing_bestsource = any(
        use_bestsource[index] and not infos[index].is_vpy for index in range(len(infos))
    )
    if missing_bestsource and (
        tools.bestsource is None or not tools.bestsource.is_file()
    ):
        names = ", ".join(
            info.path.name
            for index, info in enumerate(infos)
            if use_bestsource[index] and not info.is_vpy
        )
        raise CompareError(
            "BestSource fallback is required for "
            f"{names}, but no BestSource plugin was found. Pass --bestsource or set "
            "'bestsource' in tool_paths.json."
        )

    if vspy_ok and tools.bestsource is not None and tools.bestsource.is_file():
        for index, info in enumerate(infos):
            if info.is_vpy or not use_bestsource[index]:
                continue
            echo(f"  preparing BestSource index (may take a while): {info.path.name}")
            got, detail = bestsource_preindex_frames(tools.vspy, tools.bestsource, info.path)
            if got is not None and got > 0:
                echo(f"  index ok: {got} frames")
            else:
                echo(f"  index warning: {detail.strip() or 'unknown error'}")
    return use_bestsource


# -------------------------------------------------------- generated compare.vpy


_LABEL_HELPER = r'''
try:
    import ctypes as _ct
    import numpy as _np
    from PIL import Image as _Img, ImageDraw as _ImgD, ImageFont as _ImgF
except Exception:
    _np = None


def _label(c, name, hdr):
    m = "2020ncl" if hdr else "709"
    c = _fix(c, hdr)
    if _np is None:
        try:
            return _fix(core.text.Text(c, name, alignment=7, scale=max(1, min(3, round(c.height / 480)))), hdr)
        except Exception:
            return c
    total = c.num_frames
    rgb = core.resize.Bicubic(c, format=vs.RGB24, matrix_in_s=m)
    size = max(16, round(c.height / _L["size"]))
    small = max(12, round(size * _L["small"]))
    pad = round(size * _L["pad"])
    stroke = max(1, round(size / _L["stroke"]))
    try:
        fnt = _ImgF.truetype(_L["font"], size)
        fnt_s = _ImgF.truetype(_L["font_s"], small)
    except OSError:
        fnt = _ImgF.load_default()
        fnt_s = fnt

    def draw(n, f):
        out = f.copy()
        planes = []
        for pl in range(3):
            ptr = out.get_write_ptr(pl)
            stride = out.get_stride(pl)
            buf = _np.ctypeslib.as_array(_ct.cast(ptr, _ct.POINTER(_ct.c_uint8)), shape=(stride * out.height,))
            planes.append(buf.reshape(out.height, stride)[:, :out.width])
        img = _Img.fromarray(_np.dstack(planes))
        d = _ImgD.Draw(img)
        d.text((pad, pad), name, font=fnt, fill=_L["color"], stroke_width=stroke, stroke_fill=(0, 0, 0))
        pt = f.props.get("_PictType", "?")
        if isinstance(pt, bytes):
            pt = pt.decode("ascii", "replace")
        y = pad + size + round(size * _L["gap"])
        for line in (("Frame %d of %d" % (n, total), "Picture type: %s" % pt) if _L["info"] else ()):
            d.text((pad, y), line, font=fnt_s, fill=_L["color_s"], stroke_width=max(1, stroke - 1), stroke_fill=(0, 0, 0))
            y += round(small * _L["line"])
        arr = _np.asarray(img)
        for i in range(3):
            planes[i][:, :] = arr[:, :, i]
        return out

    rgb = core.std.ModifyFrame(rgb, rgb, draw)
    out = core.resize.Bicubic(rgb, format=vs.YUV420P10, matrix_s=m)
    return _fix(out, hdr)
'''.strip("\n")


def _path_expr(path: Path | None) -> str:
    return "None" if path is None else f"Path({str(path)!r})"


_FOLLOW_HELPER = '''def _closest(c, ref, frame, guesses):
    # The frame of c that looks like frame `frame` of ref. The guesses can be far off, so the tool that writes
    # this script runs it once with ENKODE_SYNC_SEARCH, which searches wide and keeps the result next to the
    # script. VSView waits only a few seconds: there, a point that was not searched yet gets a short look.
    try:
        import json
        import os
        import numpy as np

        reach = int(os.environ.get("ENKODE_SYNC_SEARCH") or 0)
        kept, store = {}, os.path.join(os.path.dirname(os.path.abspath(__file__)), "compare_sync.json")
        key = "2: %s %s %s %s %s" % (c.num_frames, ref.num_frames, c.height, frame, guesses)
        try:
            with open(store, encoding="utf-8") as f:
                kept = json.load(f)
            if key in kept:
                return int(kept[key])
        except (OSError, ValueError, TypeError):
            kept = {}

        def pictures(clip, first, last):
            small = core.resize.Bilinear(clip[first:last + 1], 160, 72, format=vs.GRAYS)
            for n, f in enumerate(small.frames(close=True), first):
                a = np.array(f[0], dtype=np.float64).ravel()
                a -= a.mean()
                yield n, a / (np.linalg.norm(a) + 1e-9)

        want = next(pictures(ref, frame, frame))[1]
        score, best, good = {}, guesses[0], False
        for width in (6, 30, 120, 500, 1500):
            if width > 6 and width > reach:
                break
            todo = sorted({w for g in guesses for w in range(g - width, g + width + 1)
                           if 0 <= w < c.num_frames and w not in score})
            i = 0
            while i < len(todo):
                j = i
                while j + 1 < len(todo) and todo[j + 1] == todo[j] + 1:
                    j += 1
                for w, a in pictures(c, todo[i], todo[j]):
                    score[w] = float(want @ a)
                i = j + 1
            if not score:
                continue
            best = max(score, key=score.get)
            # a match at the edge of what was read may go on outside it
            good = score[best] > 0.97 and all(w in score for w in (best - 1, best + 1) if 0 <= w < c.num_frames)
            if good:
                break
        if reach and not good:
            print("  sync point %d: no matching picture found nearby (best %.2f)" % (frame, score.get(best, 0)), flush=True)
        if good or reach:
            kept[key] = best
            with open(store, "w", encoding="utf-8") as f:
                json.dump(dict(list(kept.items())[-300:]), f, indent=1)
        return best
    except Exception:
        return guesses[0]


def _follow(c, ref, offset, moves, speed):
    # frame n of the source -> frame of this file. Each move (frame, seen): from that frame on, start at the
    # picture seen at "seen" in this tab. It may have been read without the other moves or with those before
    # it applied: the pictures tell which.
    parts = [(0, offset)]

    def at(n, among):
        start, first = max((p for p in among if p[0] <= n), default=among[0])
        return first + int((n - start) * speed + 1e-6)

    for frame, seen in moves:
        first = _closest(c, ref, frame, [at(seen, parts[:1]), at(seen, parts), at(frame, parts)])
        parts[1:] = [p for p in parts[1:] if p[0] != frame] + [(frame, first)]
    black = core.std.BlankClip(c, length=1)

    def pick(n):
        w = at(n, parts)
        return c[w] if 0 <= w < c.num_frames else black

    return core.std.FrameEval(core.std.BlankClip(c, length=ref.num_frames), pick)'''


def build_compare_script(
    infos: Sequence[MediaInfo],
    geometry: GeometryPlan,
    names: Sequence[str],
    use_bestsource: Sequence[bool],
    tools: ToolPaths,
    fonts: tuple[str, str],
    *,
    no_labels: bool = False,
    no_tonemap: bool = False,
    interleave: bool = False,
) -> str:
    """Build the compare.vpy text.

    The generated script is standalone and mirrors the PS1 script's
    Spline36 geometry, YUV420P10, AssumeFPS, offsets, HDR tonemapping,
    labels, and named VSView outputs.
    """

    count = len(infos)
    if count != len(geometry.files) or count != len(names) or count != len(use_bestsource):
        raise ValueError("infos, geometry, names, and use_bestsource must have the same length.")
    need_ffms = any(not info.is_vpy and not use_bestsource[index] for index, info in enumerate(infos))
    need_bs = any(not info.is_vpy and use_bestsource[index] for index, info in enumerate(infos))
    bold_font, regular_font = fonts
    lines: list[str] = [
        '"""Generated by compare_tool.py (cross-platform compare-tool.ps1 port)."""',
        "from pathlib import Path",
        "import vapoursynth as vs",
        "",
        "core = vs.core",
        f"_PLUGIN_FFMS2 = {_path_expr(tools.ffms2 if need_ffms else None)}",
        f"_PLUGIN_BESTSOURCE = {_path_expr(tools.bestsource)}",
        f"_PLUGIN_PLACEBO = {_path_expr(tools.placebo)}",
        "",
    ]
    if need_ffms:
        lines += [
            "if _PLUGIN_FFMS2 is not None and _PLUGIN_FFMS2.is_file():",
            '    if not hasattr(core, "ffms2"):',
            '        core.std.LoadPlugin(str(_PLUGIN_FFMS2), altsearchpath=True)',
            "",
        ]
    if tools.bestsource is not None:
        lines += [
            "if _PLUGIN_BESTSOURCE is not None and _PLUGIN_BESTSOURCE.is_file():",
            '    if not hasattr(core, "bs"):',
            '        core.std.LoadPlugin(str(_PLUGIN_BESTSOURCE), altsearchpath=True)',
            "",
        ]
    lines += [
        "def _hdr(c):",
        "    try:",
        '        return int(c.get_frame(0).props.get("_Transfer", 2)) == 16',
        "    except Exception:",
        "        return False",
        "",
        "",
        "def _fix(c, hdr):",
        "    pr = (9, 16, 9) if hdr else (1, 1, 1)",
        '    c = core.std.SetFrameProp(c, prop="_Matrix", intval=pr[0])',
        '    c = core.std.SetFrameProp(c, prop="_Transfer", intval=pr[1])',
        '    c = core.std.SetFrameProp(c, prop="_Primaries", intval=pr[2])',
        '    c = core.std.SetFrameProp(c, prop="_ChromaLocation", intval=0)',
        "    return c",
        "",
        "",
        (
            "_L = dict(font=%r, font_s=%r, size=%s, small=%s, pad=%s, gap=%s, line=%s, stroke=%s, "
            "color=%r, color_s=%r, info=%r)"
            % (
                bold_font,
                regular_font,
                _num(LABEL_SIZE),
                _num(LABEL_SMALL),
                _num(LABEL_PAD),
                _num(LABEL_GAP),
                _num(LABEL_LINE_GAP),
                _num(LABEL_STROKE),
                LABEL_COLOR,
                LABEL_SMALL_COLOR,
                LABEL_SHOW_INFO,
            )
        ),
        _LABEL_HELPER,
        "",
        "",
        "def _out(c, idx, name):",
        "    # named tab in VSView; vspipe has no vsview module, so fall back",
        "    try:",
        "        from vsview import set_output as _so",
        "    except Exception:",
        "        c.set_output(idx)",
        "        return",
        "    try:",
        "        _so(c, idx, name)",
        "    except Exception:",
        "        c.set_output(idx)",
        "",
        "",
        _FOLLOW_HELPER,
        "",
        "",
        "clips = []",
    ]
    for index, (info, file_geo) in enumerate(zip(infos, geometry.files)):
        if info.is_vpy:
            lines += [
                "import runpy as _rp",
                f"_g{index} = _rp.run_path(str(Path({str(info.path)!r})))",
                f'c{index} = _g{index}["c"] if "c" in _g{index} else vs.get_output(0)',
                f"c{index} = c{index}[0] if isinstance(c{index}, tuple) else c{index}",
            ]
        elif use_bestsource[index]:
            lines.append(f"c{index} = core.bs.VideoSource(str(Path({str(info.path)!r})))")
        else:
            cache_file = str(info.path) + ".ffindex"
            lines.append(
                f"c{index} = core.ffms2.Source(str(Path({str(info.path)!r})), threads=4, "
                f"cachefile=str(Path({cache_file!r})))"
            )

        if file_geo.kind == "crop_resize":
            assert file_geo.src_width is not None and file_geo.src_height is not None
            lines.append(
                f"c{index} = core.resize.Spline36(c{index}, {geometry.target_w}, {geometry.target_h}, "
                f"format=vs.YUV420P10, src_left={_num(file_geo.src_left)}, "
                f"src_top={_num(file_geo.src_top)}, src_width={_num(file_geo.src_width)}, "
                f"src_height={_num(file_geo.src_height)})"
            )
        elif file_geo.kind == "margin_resize":
            assert file_geo.src_height is not None
            lines.append(
                f"c{index} = core.resize.Spline36(c{index}, {geometry.target_w}, {geometry.target_h}, "
                f"format=vs.YUV420P10, src_top={_num(file_geo.src_top)}, "
                f"src_height={_num(file_geo.src_height)})"
            )
        else:
            lines.append(
                f"c{index} = core.resize.Spline36(c{index}, {geometry.target_w}, {geometry.target_h}, "
                "format=vs.YUV420P10)"
            )
        lines.append(
            f"c{index} = core.std.AssumeFPS(c{index}, fpsnum={geometry.fps_num}, fpsden={geometry.fps_den})"
        )
        # Before offsets: a pad with BlankClip has no _Transfer, so frame 0 would look SDR.
        lines.append(f"_h{index} = _hdr(c{index})")
        offset = int(info.offset)
        speed = frame_speed(info, infos[0])
        if index and (info.moves or speed != 1):
            lines.append(
                f"c{index} = _follow(c{index}, c0, {offset}, {list(info.moves)!r}, {round(speed, 8)!r})"
            )
        elif offset > 0:
            lines.append(f"c{index} = c{index}[{offset}:]")
        elif offset < 0:
            lines.append(f"c{index} = core.std.BlankClip(c{index}, length={-offset}) + c{index}")
        lines.append(f'c{index} = core.std.SetFrameProp(c{index}, prop="_ChromaLocation", intval=0)')
        lines.append(f"clips.append(c{index})")
    lines.append("")
    if tools.placebo is not None:
        lines += [
            'if not hasattr(core, "placebo"):',
            "    if _PLUGIN_PLACEBO is not None and _PLUGIN_PLACEBO.is_file():",
            "        core.std.LoadPlugin(str(_PLUGIN_PLACEBO))",
        ]
    lines += [
        "_hs = [" + ", ".join(f"_h{index}" for index in range(count)) + "]",
        "_ref = next((c for c, h in zip(clips, _hs) if h), None)   # HDR source: luminance is measured on it",
        "def _tm(c):",
        "    # HDR10 -> SDR: awsmfunc.DynamicTonemap, else libplacebo directly",
        "    try:",
        "        import awsmfunc as awf",
        "        from awsmfunc.types.placebo import PlaceboTonemapOpts",
        "        t = awf.DynamicTonemap(c) if c is _ref else awf.DynamicTonemap(c, reference=_ref)",
        "    except Exception:",
        '        if not hasattr(core, "placebo"):',
        '            raise RuntimeError("placebo plugin is unavailable for HDR tonemapping; install libvs_placebo or pass --no-tonemap")',
        "        r = core.resize.Spline36(c, format=vs.RGB48)",
        "        t = core.placebo.Tonemap(r, src_csp=1, dst_csp=0, dst_max=203, dynamic_peak_detection=1, gamut_mapping=1)",
        '    t = core.resize.Spline36(t, format=vs.YUV420P10, matrix_s="709")',
        "    return core.std.SetFrameProps(t, _Matrix=1, _Transfer=1, _Primaries=1)",
        f"_tmall = {not no_tonemap!r}",
        "_tmd = [bool(h and (_tmall or not all(_hs))) for h in _hs]",
        "clips = [_tm(c) if t else c for c, t in zip(clips, _tmd)]",
        '_sfx = [" (tonemapped)" if t else "" for t in _tmd]',
        "_h = any(h and not t for h, t in zip(_hs, _tmd))",
    ]
    if not no_labels:
        for index, name in enumerate(names):
            label_text = name.replace('"', "")
            lines.append(
                f"clips[{index}] = _label(clips[{index}], {label_text!r} + _sfx[{index}], _h)"
            )
    lines += [
        "clips = [_fix(c, _h) for c in clips]",
        "n = min([c.num_frames for c in clips])",
        "clips = [c[:n] for c in clips]",
        "",
    ]
    base = 1 if interleave else 0
    if interleave:
        lines.append('_out(core.std.Interleave(clips), 0, "COMPARE")')
    for index, name in enumerate(names):
        lines.append(f"_out(clips[{index}], {index + base}, {name!r} + _sfx[{index}])")
    return "\n".join(lines) + "\n"


# --------------------------------------------------------------------- main


def _print_duration_warning(infos: Sequence[MediaInfo]) -> None:
    durations = [info.duration for info in infos if info.duration > 0]
    if len(durations) < 2:
        return
    minimum, maximum = min(durations), max(durations)
    if minimum > 0 and maximum / minimum > 1.05:
        print("")
        print(
            f"  WARNING: the files do not have the same duration "
            f"({round(minimum, 1)}s vs {round(maximum, 1)}s)."
        )
        print("  Frame N is NOT the same moment. If one is a sample (SelectRangeEvery), use compare_all.vpy")
        print("  generated by 07-crf-tests, not this comparison.")
        print("")


def _manual_open_command(vsview: Path | None, vpy: Path) -> str:
    parts = [str(vsview) if vsview is not None else "vsview", "--file-log", str(vpy)]
    return subprocess.list2cmdline(parts) if os.name == "nt" else shlex.join(parts)


def launch_vsview(vsview: Path | None, vpy: Path) -> bool:
    """Start VSView detached with the generated script; never wait for it."""

    if vsview is None:
        print("  could not start VSView: executable not found")
        print(f"  run manually: {_manual_open_command(vsview, vpy)}")
        return False
    kwargs: dict[str, Any] = {
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
    }
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(
            subprocess, "CREATE_NEW_PROCESS_GROUP", 0
        )
    else:
        kwargs["start_new_session"] = True
    try:
        subprocess.Popen([str(vsview), "--file-log", str(vpy)], **kwargs)
    except OSError as exc:
        print(f"  could not start VSView: {exc}")
        print(f"  run manually: {_manual_open_command(vsview, vpy)}")
        return False
    print("VSView started.")
    return True


def _probe_inputs(specs: Sequence[InputSpec], tools: ToolPaths) -> list[MediaInfo]:
    infos: list[MediaInfo] = []
    for spec in specs:
        path = Path(spec.path_text)
        try:
            if path.suffix.lower() == ".vpy":
                width, height, frames = probe_vpy(path, tools.vspy)
                # PS1's vspipe probe assumed 24000/1001 for .vpy sources.
                fps_text = "24000/1001"
                duration = frames * 1001 / 24000.0
                is_vpy = True
            else:
                width, height, fps_text, duration = probe_media(path, tools.ffprobe)
                is_vpy = False
        except CompareError as exc:
            raise CompareError(f"{path.name}: {exc}") from exc
        infos.append(
            MediaInfo(
                path=path,
                label=spec.label,
                offset=spec.offset,
                width=width,
                height=height,
                fps_text=fps_text,
                duration=duration,
                is_vpy=is_vpy,
                moves=spec.moves,
            )
        )
    return infos


def _write_script(path: Path, script: str) -> None:
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(script)


def main(argv: Sequence[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, OSError):
            pass
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        crop = parse_crop(args.crop)
        if args.width < 0:
            raise CompareError("--width must be zero or a positive integer.")
        specs = collect_inputs(args.inputs)
        engine_root = Path(__file__).resolve().parent
        explicit = {
            "vspy": args.vspy,
            "ffprobe": args.ffprobe,
            "vsview": args.vsview,
            "bestsource": args.bestsource,
            "placebo": args.placebo,
            "ffms2": args.ffms2,
            "ffmsindex": args.ffmsindex,
            "vsplugins_dir": args.vsplugins_dir,
        }
        tools = discover_tools(engine_root, explicit)

        out_dir = Path(args.out_dir).expanduser() if args.out_dir else Path(specs[-1].path_text).parent
        try:
            out_dir.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise CompareError(f"Could not create output folder {out_dir}: {exc}") from exc
        vpy = out_dir / "compare.vpy"

        infos = _probe_inputs(specs, tools)
        geometry = plan_geometry(infos, crop, args.width, args.crop_first)
        _print_duration_warning(infos)
        for number, info in enumerate(infos, 1):
            print(f"{number}. {info.width}x{info.height}  {info.path.name}")

        use_bestsource = prepare_sources(infos, tools)
        names = [display_name(info) for info in infos]
        fonts = find_fonts()
        script = build_compare_script(
            infos,
            geometry,
            names,
            use_bestsource,
            tools,
            fonts,
            no_labels=args.no_labels,
            no_tonemap=args.no_tonemap,
            interleave=args.interleave,
        )
        try:
            compile(script, str(vpy), "exec")
        except SyntaxError as exc:
            raise CompareError(f"Internal error: generated compare script is invalid: {exc}") from exc
        _write_script(vpy, script)
        if any(info.moves for info in infos):
            print("Looking for the sync points in the pictures (new ones can take a while)...", flush=True)
            subprocess.run(
                [str(tools.vspy), "-c", "import runpy, sys; runpy.run_path(sys.argv[1])", str(vpy)],
                env={**os.environ, "ENKODE_SYNC_SEARCH": "1500"},
                stderr=subprocess.DEVNULL,
                check=False,
            )

        print("")
        print(f"Final geometry: {geometry.target_w}x{geometry.target_h}")
        print(f"Script: {vpy}")
        print("Tabs in VSView:")
        if not args.no_tonemap:
            print("  (HDR shown tonemapped in SDR: DynamicTonemap; film compare --no-tonemap = raw HDR)")
        base = 1 if args.interleave else 0
        if args.interleave:
            print("  0  COMPARE   (one frame from each: the file changes at each frame step)")
        for number, name in enumerate(names):
            print(f"  {number + base}  {name}")
        print("")
        print(f"Open: {_manual_open_command(tools.vsview, vpy)}")
        if not args.no_open:
            launch_vsview(tools.vsview, vpy)
        return 0
    except (CompareError, ValueError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
