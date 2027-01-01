#!/usr/bin/env python3
"""Writes the script of a VSView comparison.

Creates ``compare.vpy`` with one tab per input plus an optional interleaved
COMPARE tab. It uses only the Python standard library. VapourSynth work
(probing ``.vpy`` sources, FFMS2/BestSource pre-indexing) is delegated to the
configured VSPY interpreter.

CLI (used by film.py):
    python compare_tool.py --out-dir DIR --crop "T,B,L,R" \
        --input "path|Label|+N" [--input ...] [--width N] [--no-labels] \
        [--no-tonemap] [--interleave] [--no-open]

``--crop`` is top,bottom,left,right, in film.json's video.crop terms ``ct,cb,cl,cr``.
"""

from __future__ import annotations

import argparse
import importlib.util
import inspect
import json
import math
import os
import re
import shlex
import shutil
import subprocess
import sys
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Sequence

from engine import indexing

DEFAULT_FPS = (24000, 1001)
VIDEO_EXTENSIONS = {".mkv", ".mp4", ".m2ts", ".ts", ".mov", ".webm"}

# The label. Sizes are relative to image height.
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
    """Crop in top,bottom,left,right order."""

    top: int = 0
    bottom: int = 0
    left: int = 0
    right: int = 0

    def any(self) -> bool:
        return bool(self.top or self.bottom or self.left or self.right)


# Right, down, wider, higher: what a file is moved and stretched by, in pixels of the comparison.
Place = tuple[float, float, float, float]
# (frame, seen), or (frame, seen, True) when it was measured and must not be looked for again.
Move = tuple[int, int] | tuple[int, int, bool]


@dataclass(frozen=True)
class InputSpec:
    path_text: str
    label: str = ""
    offset: int = 0
    moves: tuple[Move, ...] = ()
    place: Place = (0.0, 0.0, 0.0, 0.0)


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
    moves: tuple[Move, ...] = ()
    place: Place = (0.0, 0.0, 0.0, 0.0)


@dataclass(frozen=True)
class FileGeometry:
    """How one file gets to the size of the comparison.

    ``cuts`` (left, right, top, bottom) are whole pixels of the file. ``crop`` shows what is left pixel for
    pixel. ``resize`` scales it, or only its ``window`` (left, top, width, height), to the target size.
    """

    index: int
    kind: str
    cuts: tuple[int, int, int, int] = (0, 0, 0, 0)
    window: tuple[float, float, float, float] | None = None


@dataclass(frozen=True)
class GeometryPlan:
    reference_index: int
    fps_num: int
    fps_den: int
    target_w: int
    target_h: int
    files: tuple[FileGeometry, ...]
    # 4:2:0 cannot be cut at an odd pixel; then every tab is 4:4:4.
    chroma444: bool = False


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
    """Parse ``path|Label|+N`` input (label and offset are optional).

    A number without a sign right after the path is a label (``path|1080``); after a label it is the offset.

    ``Label @46000=46120``: from frame 46000 on, show the picture seen at 46120 in this file's tab.
    ``@46000==46120`` is the exact frame, as --align writes it; with one ``=`` the best frame near it is looked for.
    ``Label ^2,-1``: move the picture 2 pixels right and 1 up; ``^2,-1,4,0`` also makes it 4 pixels wider.
    """

    if not value or not value.strip():
        raise ValueError("An --input value cannot be empty.")
    parts = value.split("|")
    path_text = parts[0].strip()
    if not path_text:
        raise ValueError(f"Input has no file path before '|': {value!r}")
    rest = parts[1:]
    offset = 0
    if rest and re.fullmatch(r"[+-]?\d+" if len(rest) > 1 else r"[+-]\d+", rest[-1].strip()):
        offset = int(rest.pop().strip())
    label = "|".join(rest).strip()
    moves: tuple[Move, ...] = ()
    place: Place = (0.0, 0.0, 0.0, 0.0)
    match = re.fullmatch(r"(.*?)((?:\s*(?:@\d+==?\d+|\^%s(?:,%s){1,3}))+)" % (_NUMBER, _NUMBER), label)
    if match:
        label = match.group(1).strip()
        moves = tuple((int(a), int(b), True) if exact else (int(a), int(b))
                      for a, exact, b in re.findall(r"@(\d+)=(=?)(\d+)", match.group(2)))
        for found in re.findall(r"\^([-+\d.,]+)", match.group(2)):
            values = [float(x) for x in found.split(",")] + [0.0, 0.0]
            place = (values[0], values[1], values[2], values[3])
    return InputSpec(path_text=path_text, label=label, offset=offset, moves=moves, place=place)


_NUMBER = r"[-+]?\d+(?:\.\d+)?"


def input_line(spec: InputSpec) -> str:
    """The text parse_input_arg() reads."""

    place = [_num(round(x, 2)) for x in spec.place]
    if place[2:] == ["0", "0"]:
        place = place[:2]
    name = " ".join([
        *([spec.label] if spec.label else []),
        *("@%d%s%d" % (move[0], "==" if len(move) > 2 else "=", move[1]) for move in spec.moves),
        *(["^" + ",".join(place)] if any(spec.place) else []),
    ])
    offset = "%+d" % spec.offset if spec.offset or re.fullmatch(r"[+-]?\d+", name) else ""
    return "|".join(part for part in (spec.path_text, name, offset) if part)


def collect_inputs(values: Sequence[str], needed: int = 0) -> list[InputSpec]:
    """Resolve input files/folders, validate them, and remove duplicates.

    A file that is gone is left out with a warning, but not one of the first ``needed`` ones.
    """

    specs: list[InputSpec] = []
    seen: set[str] = set()
    for number, raw in enumerate(values):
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
            if number < needed:
                raise CompareError(f"Input does not exist: {parsed.path_text}")
            print(f"  WARNING: does not exist, left out: {parsed.path_text}")
            continue
        resolved = candidate.resolve()
        key = os.path.normcase(str(resolved))
        if key in seen:
            continue
        seen.add(key)
        specs.append(replace(parsed, path_text=str(resolved)))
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
            "Create a VSView comparison script. "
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
        help="The inputs are a film's source and its encode, then others: the crop is in the source's pixels, "
        "the picture is shown at the scale of the encode, and only the others may be missing",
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
    parser.add_argument(
        "--align",
        action="store_true",
        help="Find frame offset and position of the files after the first two, print them as ALIGNED lines and use them",
    )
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
    """Short tab/label name."""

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
    """VSView treats braces specially."""

    return name.replace("{", "").replace("}", "")


def display_name(info: MediaInfo) -> str:
    return clean_tab_name(info.label.strip() or short_name(info.path))


def parse_fps(value: str | None) -> tuple[int, int] | None:
    match = re.fullmatch(r"(\d+)/(\d+)", (value or "").strip())
    if not match:
        return None
    num, den = int(match.group(1)), int(match.group(2))
    return (num, den) if num > 0 and den > 0 else None


def frame_rate(rate: str, field_order: str | None) -> str:
    """Frames per second as ``num/den``. A 1080i stream can count fields, and some files round that (19001/317)."""

    fps = parse_fps(rate)
    if fps and field_order in ("tt", "bb", "tb", "bt") and fps[0] / fps[1] > 31:
        half = fps[0] / fps[1] / 2
        fps = min(((25, 1), (30000, 1001), (30, 1)), key=lambda x: abs(x[0] / x[1] - half))
        return "%d/%d" % fps
    return rate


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


def counted_frames(path: Path, ffprobe: Path | None, by_length: int) -> int:
    """How many video frames the file says it has (mkvmerge counts them), or 0. The length is only a guess: it is that of
    the longest track."""
    if ffprobe is None:
        return 0
    try:
        proc = _run_process([str(ffprobe), "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames:stream_tags",
                             "-of", "json", str(path)], timeout=120)
        stream = (json.loads(proc.stdout or "{}").get("streams") or [{}])[0]
    except (CompareError, ValueError, AttributeError, IndexError):
        return 0
    tags = stream.get("tags") or {}
    said = [stream.get("nb_frames"), *(v for k, v in tags.items() if k.upper().startswith("NUMBER_OF_FRAMES"))]
    frames = next((int(x) for x in said if str(x or "").isdigit() and int(x)), 0)
    return frames // 2 if by_length and frames > 1.5 * by_length else frames      # an interlaced file can count fields


# --------------------------------------------------------------------- geometry


# Scales one release can have against another: 2160p, 1440p, 1080p and 720p.
SCALES = (1.0, 2.0, 0.5, 1.5, 2 / 3, 3.0, 1 / 3, 4 / 3, 0.75)
Span = tuple[float, float]      # start and length


@dataclass(frozen=True)
class _Axis:
    """Where one side of a file lies on the grid: ``start + pixel * scale``."""

    start: float
    scale: float
    cropped: bool = False


def _place(size: int, scale: float, frame: Span, picture: Span) -> _Axis:
    """One side at a known scale, centred on what it is nearest to: the whole frame or the cropped picture."""

    got = size * scale
    cropped = abs(got - picture[1]) <= abs(got - frame[1])
    start, length = picture if cropped else frame
    cropped = cropped and picture != frame
    if scale != 1 and abs(length / scale - size) < 2:       # the same side, rounded to an even size
        return _Axis(start, length / size, cropped)
    middle = start + (length - got) / 2
    # Whole pixels at the same scale: half a pixel would blur the file.
    return _Axis(math.floor(middle + 0.499) if scale == 1 else middle, scale, cropped)


def _locate(size: tuple[int, int], frame: tuple[Span, Span], picture: tuple[Span, Span]) -> tuple[_Axis, _Axis]:
    """Find a file on the grid of another one, from the sizes alone.

    The grid has the uncropped ``frame`` and, inside it, the ``picture`` the crop leaves. Other releases have the
    same scale and a crop of their own, or another scale.
    """

    spans = tuple(zip(frame, picture))
    few = 16 * max(1.0, frame[1][1] / 1080)

    def distance(scale: float) -> tuple[float, float]:
        if any(got * scale > whole[1] + 2 * max(scale, 1) for got, (whole, _cut) in zip(size, spans)):
            return math.inf, math.inf
        x, y = (min(abs(got * scale - span[1]) for span in pair) for got, pair in zip(size, spans))
        return x, y

    def at(scale: float) -> tuple[_Axis, _Axis]:
        x, y = (_place(got, scale, *pair) for got, pair in zip(size, spans))
        return x, y

    # A DVD has pixels that are not square: its size says nothing about the scale.
    sd, grid_sd = (w <= 720 and h <= 576 for w, h in (size, (frame[0][1], frame[1][1])))
    other_tv = sd and grid_sd and {size[1], round(frame[1][1])} == {480, 576}
    if sd == grid_sd and not other_tv:
        if max(distance(1)) <= few:
            return at(1)
        best = min(SCALES, key=lambda scale: sum(distance(scale)))
        if max(distance(best)) <= few:
            return at(best)
    if not other_tv:
        for x, y in (picture, frame):       # an unusual size, resized as a whole
            if abs(y[1] * size[0] / x[1] - size[1]) < 2:
                cut = (x, y) != frame
                return _Axis(x[0], x[1] / size[0], cut), _Axis(y[0], y[1] / size[1], cut)
    if sd == grid_sd and not other_tv:
        # One side fits, the other lost much more: black bars this crop does not know about.
        best = min(SCALES, key=lambda scale: (min(distance(scale)), scale != 1))
        if min(distance(best)) <= few:
            return at(best)
    x, y = min((picture, frame), key=lambda pair: abs(math.log(size[0] / size[1] * pair[1][1] / pair[0][1])))
    cut = (x, y) != frame
    return _Axis(x[0], x[1] / size[0], cut), _Axis(y[0], y[1] / size[1], cut)


def _whole(value: float) -> float | int:
    return round(value) if abs(value - round(value)) < 1e-6 else value


def _moved(axis: _Axis, picture: Span, by: float, longer: float) -> _Axis:
    """The side after the user (or --align) moved it by and made it longer by these pixels of the comparison."""

    if not by and not longer:
        return axis
    zoom, middle = 1 + longer / picture[1], picture[0] + picture[1] / 2
    return _Axis(_whole(middle + (axis.start - middle) * zoom + by), axis.scale * zoom, axis.cropped)


def plan_geometry(
    infos: Sequence[MediaInfo],
    crop: Crop = Crop(),
    width_override: int = 0,
    crop_first: bool = False,
) -> GeometryPlan:
    """Which pixels of each file are shown.

    The crop is in the pixels of the reference: the largest image, or the first input with crop_first (an already
    cropped 2160p release can be larger than the uncropped source). The scale is that of the film's own encode,
    the second input with crop_first, otherwise the smallest one. Files of that scale are only cut, in whole
    pixels, to the area they have in common; the others are resized to it.
    """

    if not infos:
        raise ValueError("At least one input is needed for geometry.")
    sizes = [(info.width, info.height) for info in infos]
    for info in infos:
        if info.width <= 0 or info.height <= 0:
            raise ValueError(f"Invalid image geometry {info.width}x{info.height} for {info.path}.")
    count = len(infos)
    ref = 0 if crop_first else max(range(count), key=lambda i: sizes[i][0] * sizes[i][1])
    frame: tuple[Span, Span] = ((0, sizes[ref][0]), (0, sizes[ref][1]))
    picture: tuple[Span, Span] = (
        (crop.left, sizes[ref][0] - crop.left - crop.right),
        (crop.top, sizes[ref][1] - crop.top - crop.bottom),
    )
    if picture[0][1] < 2 or picture[1][1] < 2:
        raise ValueError(f"The crop leaves nothing of {sizes[ref][0]}x{sizes[ref][1]}.")

    whole = (_Axis(0, 1), _Axis(0, 1))
    placed = [whole if i == ref else _locate(sizes[i], frame, picture) for i in range(count)]
    if width_override and width_override // 2 == picture[0][1] // 2:
        base = ref
    elif crop_first and count > 1:
        base = 1
    else:
        square = [i for i in range(count) if abs(placed[i][0].scale / placed[i][1].scale - 1) < 0.02]
        base = max(square, key=lambda i: placed[i][0].scale)

    # From here on in the pixels of the base file.
    def on_base(spans: tuple[Span, Span]) -> tuple[Span, Span]:
        x, y = (
            ((start - axis.start) / axis.scale, length / axis.scale) for (start, length), axis in zip(spans, placed[base])
        )
        return x, y

    frame, picture, files = on_base(frame), on_base(picture), []
    for i in range(count):
        if i == base:
            files.append(tuple(_Axis(0, 1, axis.cropped) for axis in placed[base]))
        elif i == ref:
            files.append(tuple(_Axis(start, length / size) for (start, length), size in zip(frame, sizes[ref])))
        else:
            files.append(_locate(sizes[i], frame, picture))
        if i != base:
            right, down, wider, higher = infos[i].place
            files[i] = (_moved(files[i][0], picture[0], right, wider), _moved(files[i][1], picture[1], down, higher))

    common: list[tuple[int, int]] = []
    for side in (0, 1):
        ends = [(axis[side].start, axis[side].start + size[side] * axis[side].scale) for axis, size in zip(files, sizes)]
        if not any(axis[side].cropped for axis in files):       # nobody took the bars away yet
            ends.append((picture[side][0], sum(picture[side])))
        low = math.ceil(max(start for start, _end in ends) - 0.02)
        common.append((low, (math.floor(min(end for _start, end in ends) + 0.02) - low) // 2 * 2))
    target = [length for _low, length in common]
    if width_override > 0 and base != ref:
        target = [width_override // 2 * 2, round(target[1] * (width_override // 2 * 2) / max(1, target[0]) / 2) * 2]
    if min(target) < 2 or min(length for _low, length in common) < 2:
        raise ValueError(f"Calculated target geometry is invalid: {target[0]}x{target[1]}.")

    result: list[FileGeometry] = []
    for i, axes in enumerate(files):
        cuts: list[int] = []
        window: list[tuple[float, float, int]] = []     # start, length, what is there after the cuts
        native = True
        for side, axis in enumerate(axes):
            size, (low, length) = sizes[i][side], common[side]
            start, shown = _whole((low - axis.start) / axis.scale), _whole(length / axis.scale)
            native = native and isinstance(start, int) and shown == target[side]
            window.append((start, shown, size))
        if native:
            for start, shown, size in window:
                cuts += [int(start), int(size - start - shown)]
            result.append(FileGeometry(i, "crop", (cuts[0], cuts[1], cuts[2], cuts[3])))
            continue
        left: list[float] = []
        for side, (start, shown, size) in enumerate(window):
            first, last = 0, size
            if not axes[side].cropped:      # the bars must not bleed into the edge of the picture
                edges = [(edge - axes[side].start) / axes[side].scale for edge in (picture[side][0], sum(picture[side]))]
                first = max(0, min(math.floor(edges[0] + 1e-6), math.floor(start)))
                last = min(size, max(math.ceil(edges[1] - 1e-6), math.ceil(start + shown)))
            cuts += [first, size - last]
            window[side] = (start - first, shown, last - first)
            left.append(start - first)
        full = all(not start and shown == size for start, shown, size in window)
        result.append(FileGeometry(
            i, "resize", (cuts[0], cuts[1], cuts[2], cuts[3]),
            None if full else (left[0], left[1], window[0][1], window[1][1])))

    fps = parse_fps(infos[0].fps_text) or DEFAULT_FPS
    return GeometryPlan(
        reference_index=ref,
        fps_num=fps[0],
        fps_den=fps[1],
        target_w=target[0],
        target_h=target[1],
        files=tuple(result),
        chroma444=any(item.kind == "crop" and any(cut % 2 for cut in item.cuts) for item in result),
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
        raw = (Path(engine_root) / "tool_paths.json").read_text(encoding="utf-8-sig")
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
    live = engine_root.parent / "_tools"        # a dev checkout uses the tools of the live folder next to it
    if not (tools_root / "vsplugins").is_dir() and (live / "vsplugins").is_dir():
        tools_root = live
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
                tools_root / "audio" / ("ffprobe.exe" if os.name == "nt" else "ffprobe"),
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
    fps = frame_rate(str(stream.get("r_frame_rate") or "").strip(), stream.get("field_order"))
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
        "stream=width,height,r_frame_rate,field_order:format=duration",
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
# priority class, with the API of each OS.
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


def _run_ffmsindex(ffmsindex: Path, path: Path, index: Path) -> None:
    """Make the index. Its percentage goes straight to our output, where the app reads it; the caller checks the index.

    The encode uses the same file, so it only appears when it is complete."""

    sys.stdout.flush()
    part = index.with_suffix(".%d.part" % os.getpid())
    try:
        index.parent.mkdir(parents=True, exist_ok=True)
        done = subprocess.run([str(ffmsindex), "-f", str(path), str(part)], stderr=subprocess.STDOUT, timeout=7200, check=False)
        if done.returncode == 0 and part.is_file():
            os.replace(part, index)
    except (OSError, subprocess.TimeoutExpired) as exc:
        print(f"  ffmsindex: {exc}")
    finally:
        part.unlink(missing_ok=True)


def prepare_sources(
    infos: Sequence[MediaInfo],
    tools: ToolPaths,
    *,
    echo: Callable[[str], None] = print,
) -> list[bool]:
    """Pre-index media with FFMS2, falling back to BestSource.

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
            index_path = indexing.index_path(path)
            indexing.adopt(path)
            try:
                if index_path.exists() and index_path.stat().st_mtime < path.stat().st_mtime:
                    index_path.unlink()
            except OSError:
                pass
            by_length = ffms2_expected_frames(info.fps_text, info.duration)
            counted = counted_frames(path, tools.ffprobe, by_length)
            expected = counted or by_length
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
                elif expected <= 0 or indexing.sees_whole_film(got, expected, counted > 0):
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
    # The text is laid over the picture; everything around it keeps its own pixels.
    c = _fix(c, hdr)
    if _np is None:
        try:
            return _fix(core.text.Text(c, name, alignment=7, scale=max(1, min(3, round(c.height / 480)))), hdr)
        except Exception:
            return c
    total = c.num_frames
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
    first = pad + size + round(size * _L["gap"])
    step = round(small * _L["line"])
    high = min(c.height, (first + (2 * step if _L["info"] else 0) + small + 3) // 4 * 4)

    def draw(n, f):
        out = f[0].copy()
        pt = f[1].props.get("_PictType", "?")
        if isinstance(pt, bytes):
            pt = pt.decode("ascii", "replace")
        text = [(pad, name, fnt, _L["color"], stroke)]
        if _L["info"]:
            for i, line in enumerate(("Frame %d of %d" % (n, total), "Picture type: %s" % pt)):
                text.append((first + i * step, line, fnt_s, _L["color_s"], max(1, stroke - 1)))
        # above the grey of the letters and their black outline, below where they cover the picture
        both = _np.ctypeslib.as_array(_ct.cast(out.get_write_ptr(0), _ct.POINTER(_ct.c_uint8)),
                                      shape=(out.height, out.get_stride(0)))
        for top, cover in ((0, False), (high, True)):
            img = _Img.new("L", (c.width, high))
            d = _ImgD.Draw(img)
            for y, line, font, color, width in text:
                d.text((pad, y), line, font=font, fill=255 if cover else sum(color) // 3, stroke_width=width,
                       stroke_fill=255 if cover else 0)
            both[top:top + high, :c.width] = _np.asarray(img)
        return out

    drawn = core.std.BlankClip(format=vs.GRAY8, width=c.width, height=2 * high, length=total, fpsnum=c.fps_num or 1,
                               fpsden=c.fps_den or 1, keep=True)
    drawn = core.std.ModifyFrame(drawn, [drawn, c], draw)
    bits = c.format.bits_per_sample
    gray = c.format.replace(color_family=vs.GRAY, subsampling_w=0, subsampling_h=0).id
    letters = core.resize.Point(core.std.Crop(drawn, bottom=high), format=gray, range_in_s="full", range_s="limited")
    cover = core.resize.Point(core.std.Crop(drawn, top=high), format=gray, range_in_s="full", range_s="full")
    corner = core.std.Crop(c, bottom=c.height - high)
    plain = core.std.BlankClip(corner, color=[0, 1 << (bits - 1), 1 << (bits - 1)], keep=True)
    letters = core.std.ShufflePlanes([letters, plain, plain], [0, 1, 2], vs.YUV)
    corner = core.std.MaskedMerge(corner, letters, cover, first_plane=True)
    return _fix(core.std.StackVertical([corner, core.std.Crop(c, top=high)]) if high < c.height else corner, hdr)
'''.strip("\n")


def _colour_helpers() -> str:
    """The colour code of vs/comparelib.py, copied into the script so that it keeps working on its own."""

    path = Path(__file__).resolve().parent / "vs" / "comparelib.py"
    spec = importlib.util.spec_from_file_location("enkode_comparelib", path)
    if spec is None or spec.loader is None:
        raise CompareError(f"Missing file: {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return "\n\n\n".join(
        inspect.getsource(function).rstrip() for function in (module.clip_kind, module.to_bt709, module.tonemap)
    )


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
        key = "3: %s %s %s %s %s" % (c.num_frames, ref.num_frames, c.height, frame, guesses)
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

        # Two seconds of film: in a slow shot a single frame looks like its neighbours too.
        steps = [n for n in range(0, 48, 6) if frame + n < ref.num_frames]
        want = [next(pictures(ref, frame + n, frame + n))[1] for n in steps]
        kept_pictures, score, best, good = {}, {}, guesses[0], False
        for width in (6, 30, 120, 500, 1500):
            if width > 6 and width > reach:
                break
            starts = {w for g in guesses for w in range(g - width, g + width + 1) if 0 <= w < c.num_frames}
            todo = sorted({w + n for w in starts for n in steps if w + n < c.num_frames and w + n not in kept_pictures})
            i = 0
            while i < len(todo):
                j = i
                while j + 1 < len(todo) and todo[j + 1] == todo[j] + 1:
                    j += 1
                kept_pictures.update(pictures(c, todo[i], todo[j]))
                i = j + 1
            for w in starts:
                seen = [float(a @ kept_pictures[w + n]) for n, a in zip(steps, want) if w + n in kept_pictures]
                score[w] = sum(seen) / len(seen)
            if not score:
                continue
            best = max(score, key=score.get)
            # a match at the edge of what was read may go on outside it
            inside = all(w in score for w in (best - 1, best + 1) if 0 <= w < c.num_frames)
            # another scan never fits as well as another encode: there it is enough that nothing else comes near
            others = [s for w, s in score.items() if abs(w - best) > 20]
            # in a shot where nothing moves the frame that was named is as good as any other
            named = score.get(guesses[0], -1)
            if width >= 30 and named > 0.65 and named > score[best] - 0.004:
                best, good = guesses[0], True
                break
            good = inside and (score[best] > 0.97 or bool(others) and score[best] > max(0.65, max(others) + 0.03))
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

    for frame, seen, *exact in moves:
        first = at(seen, parts[:1]) if exact else _closest(c, ref, frame, [at(seen, parts[:1]), at(seen, parts), at(frame, parts)])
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
    whole: bool = False,
) -> str:
    """Build the compare.vpy text.

    The script is standalone: geometry, frame rate, offsets, colours, labels
    and named VSView outputs.
    """

    count = len(infos)
    if count != len(geometry.files) or count != len(names) or count != len(use_bestsource):
        raise ValueError("infos, geometry, names, and use_bestsource must have the same length.")
    need_ffms = any(not info.is_vpy and not use_bestsource[index] for index, info in enumerate(infos))
    need_bs = any(not info.is_vpy and use_bestsource[index] for index, info in enumerate(infos))
    bold_font, regular_font = fonts
    lines: list[str] = [
        '"""Generated by compare_tool.py."""',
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
        _colour_helpers(),
        "",
        "",
        "def _fix(c, hdr):",
        "    # hdr: the transfer (16 or 18) of a tab that shows raw HDR, else 0",
        "    return core.std.SetFrameProps(c, _Matrix=9 if hdr else 1, _Transfer=hdr or 1, _Primaries=9 if hdr else 1)",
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
        "def _format(c, **size):",
        "    # the format of every tab; without a size the brightness of every pixel stays as it is",
        f"    return core.resize.Spline36(c, format=vs.{'YUV444P10' if geometry.chroma444 else 'YUV420P10'}, "
        'dither_type="error_diffusion", **size)',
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
            cache_file = str(indexing.index_path(info.path))
            lines.append(
                # a jump in a 1080p file takes half the time with more threads; for 2160p they change nothing but the memory
                f"c{index} = core.ffms2.Source(str(Path({str(info.path)!r})), threads={4 if info.width > 1920 else 12}, "
                f"cachefile=str(Path({cache_file!r})))"
            )

        lines += [
            f"c{index} = core.std.SetFrameProps(c{index}, _FieldBased=0)",
            # Read here: the black frames of a negative offset have no colour properties.
            f"_k{index} = clip_kind(c{index})",
            f'if _k{index} == "sdr":',
            f"    c{index} = to_bt709(c{index})",
        ]
        cut = "c{0} = core.std.Crop(c{0}, left={1}, right={2}, top={3}, bottom={4})".format(index, *file_geo.cuts)
        if file_geo.kind == "crop":
            lines.append(f"c{index} = _format(c{index})")
            if any(file_geo.cuts):
                lines.append(cut)
        else:
            if any(value % 2 for value in file_geo.cuts):
                lines.append(f"c{index} = core.resize.Spline36(c{index}, format=vs.YUV444P16)")
            if any(file_geo.cuts):
                lines.append(cut)
            part = ""
            if file_geo.window:
                part = ", src_left={}, src_top={}, src_width={}, src_height={}".format(*map(_num, file_geo.window))
            lines.append(f"c{index} = _format(c{index}, width={geometry.target_w}, height={geometry.target_h}{part})")
        lines.append(
            f"c{index} = core.std.AssumeFPS(c{index}, fpsnum={geometry.fps_num}, fpsden={geometry.fps_den})"
        )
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
        lines.append(f"clips.append(c{index})")
    lines.append("")
    if tools.placebo is not None:
        lines += [
            'if not hasattr(core, "placebo"):',
            "    if _PLUGIN_PLACEBO is not None and _PLUGIN_PLACEBO.is_file():",
            "        core.std.LoadPlugin(str(_PLUGIN_PLACEBO))",
        ]
    lines += [
        "_kinds = [" + ", ".join(f"_k{index}" for index in range(count)) + "]",
        "_ref = next((c for c, k in zip(clips, _kinds) if k == \"pq\"), None)   # brightness is measured on this one",
        # Raw HDR only when nothing beside it is SDR.
        f"_tmd = [k != \"sdr\" and ({not no_tonemap!r} or \"sdr\" in _kinds) for k in _kinds]",
        "clips = [_format(tonemap(c, k, _ref)) if t else c for c, k, t in zip(clips, _kinds, _tmd)]",
        '_sfx = [" (tonemapped)" if t else "" for t in _tmd]',
        '_raw = [0 if t else {"pq": 16, "hlg": 18}.get(k, 0) for k, t in zip(_kinds, _tmd)]',
    ]
    if not no_labels:
        for index, name in enumerate(names):
            label_text = name.replace('"', "")
            lines.append(
                f"clips[{index}] = _label(clips[{index}], {label_text!r} + _sfx[{index}], _raw[{index}])"
            )
    lines += [
        *(["_whole = list(clips)"] if whole else []),       # for align_find.py
        "clips = [_fix(c, raw) for c, raw in zip(clips, _raw)]",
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
        # vsview.exe is a console program: a detached one opens a black window for its Python.
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(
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
                place=spec.place,
            )
        )
    return infos


def _tidy(info: MediaInfo, geometry: FileGeometry, move: Sequence[float]) -> Place:
    """The measured place without what is only noise. A file shown pixel for pixel moves by whole pixels: a part of
    one would blur it."""

    right, down, wider, higher = (float(x) for x in move)
    if abs(wider) < 1 and abs(higher) < 1:
        wider = higher = 0.0
    if geometry.kind == "crop" and not wider and not higher:
        return (float(round(right)), float(round(down)), 0.0, 0.0)
    quarter = [round(x * 4) / 4 for x in (right, down)]
    return (quarter[0], quarter[1], round(wider * 2) / 2, round(higher * 2) / 2)


def align(infos: list[MediaInfo], specs: list[InputSpec], crop: Crop, args: argparse.Namespace, tools: ToolPaths,
          use_bestsource: Sequence[bool], script_path: Path) -> tuple[list[MediaInfo], list[InputSpec]]:
    """Where the files after the first two belong. What the user set for the frames of a file with sync points stays."""

    infos, specs = list(infos), list(specs)
    first = 2 if args.crop_first else 1
    jobs = [{"index": i, "offset": infos[i].offset, "time": not infos[i].moves and frame_speed(infos[i], infos[0]) == 1}
            for i in range(first, len(infos))]
    notes = {job["index"]: "" for job in jobs}
    remarks = dict(notes)
    helper = Path(__file__).resolve().parent / "vs" / "align_find.py"

    def measure(todo: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], GeometryPlan]:
        geometry = plan_geometry(infos, crop, args.width, args.crop_first)
        searched = {job["index"] for job in todo if job["time"]}
        plain = [replace(info, offset=0) if i in searched else info for i, info in enumerate(infos)]
        script_path.write_text(build_compare_script(plain, geometry, [str(i) for i in range(len(infos))], use_bestsource, tools,
                                                    ("", ""), no_labels=True, whole=True), encoding="utf-8", newline="\n")
        found = []
        with subprocess.Popen([str(tools.vspy), str(helper), str(script_path), json.dumps(todo)], stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
                              env={**os.environ, "PYTHONUTF8": "1", "ENKODE_SYNC_SEARCH": "1500"}) as child:
            said = ""
            for line in child.stdout or ():
                if line.startswith("FOUND "):
                    found.append(json.loads(line[6:]))
                elif line.strip():
                    said = line.strip()
                    if line.startswith("  frame "):
                        print(line.rstrip(), flush=True)
        if not found and todo:
            raise CompareError(f"The pictures could not be read: {said[:300]}")
        return found, geometry

    try:
        if jobs:
            print("Looking for the same pictures (a minute or two per file)...", flush=True)
        for step in range(2):
            found, geometry = measure(jobs)
            again = []
            for item in found:
                i, problem = item["index"], item["problem"]
                if step == 0 and item["offset"] != infos[i].offset or item["points"]:
                    points = tuple((int(a), int(b), True) for a, b in item["points"])
                    infos[i] = replace(infos[i], offset=int(item["offset"]), moves=points)
                remarks[i] = item.get("remark") or remarks[i]
                move = _tidy(infos[i], geometry.files[i], item["move"]) if item["move"] else None
                if problem or move is None:
                    notes[i] = problem or notes[i]
                    continue
                if any(move):
                    was = infos[i].place
                    infos[i] = replace(infos[i], place=(was[0] + move[0], was[1] + move[1], was[2] + move[2], was[3] + move[3]))
                    if step == 0:       # look once more at what it is now
                        again.append({"index": i, "offset": infos[i].offset, "time": False,
                                      # a scan that was only moved is not stretched by the second look either
                                      "again": "moved" if remarks[i] and not any(infos[i].place[2:]) else True})
            jobs = again
            if not jobs:
                break
    finally:
        script_path.unlink(missing_ok=True)
    for i in notes:
        specs[i] = replace(specs[i], offset=infos[i].offset, moves=infos[i].moves, place=infos[i].place)
        print("ALIGNED " + json.dumps({"path": specs[i].path_text, "line": input_line(specs[i]), "problem": notes[i], "remark": remarks[i]}), flush=True)
    return infos, specs


def _write_script(path: Path, script: str) -> None:
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(script)


def prepare_output() -> None:
    """UTF-8, and every line at once: the app follows the log while a file is indexed."""

    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
        except (AttributeError, OSError):
            pass


def main(argv: Sequence[str] | None = None) -> int:
    prepare_output()
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        crop = parse_crop(args.crop)
        if args.width < 0:
            raise CompareError("--width must be zero or a positive integer.")
        specs = collect_inputs(args.inputs, 2 if args.crop_first else 0)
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
        if args.align:
            infos, specs = align(infos, specs, crop, args, tools, use_bestsource, out_dir / ".compare_align.vpy")
            geometry = plan_geometry(infos, crop, args.width, args.crop_first)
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
        if any(len(move) == 2 for info in infos for move in info.moves):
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
