"""Shared helpers for the VSView comparison scripts in the work folder.

compare_files.vpy imports this module for BestSource opening, colour analysis,
tonemapping and the tab titles. Nothing here reads StaxRip logs.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path


def _tool_path_value(key: str, default: str) -> Path:
    try:
        p = Path(__file__).resolve().parents[1] / "tool_paths.json"
        data = json.loads(p.read_text(encoding="utf-8"))
        value = data.get(key) if isinstance(data, dict) else None
        if isinstance(value, str) and value.strip():
            return Path(value)
    except Exception:
        pass
    return Path(default)


def _plugin(windows: str, linux: str) -> str:
    """A plugin in the tools folder; a dev checkout uses the one of the live folder next to it."""
    root = Path(__file__).resolve().parents[1]
    places = [p / "vsplugins" / (windows if os.name == "nt" else linux) for p in (root, root.parent / "_tools")]
    return str(next((p for p in places if p.is_file()), places[0]))


BESTSOURCE = _tool_path_value("bestsource", _plugin("bestsource.dll", "libbestsource.so"))
FFMS2 = _tool_path_value("ffms2", _plugin("ffms2/ffms2.dll", "ffms2/libffms2.so"))
PLACEBO = _tool_path_value("placebo", _plugin("libvs_placebo.dll", "libvs_placebo.so"))

# _Matrix from frame props -> the name for zimg
MATRIX_NAMES = {1: "709", 5: "470bg", 6: "170m", 9: "2020ncl", 10: "2020cl"}

# Per-work-folder flags: <folder>\.compare_flags, written by colorcheck.py.
# The environment variable takes priority, so a forgotten flag in the folder does not block another film.
FLAGS: dict[str, str] = {}
FLAGS_NAME = ".compare_flags"


def load_flags(here: Path) -> dict[str, str]:
    """COMPARE_TONEMAP and the rest of the flags from the work folder."""
    FLAGS.clear()
    f = Path(here) / FLAGS_NAME
    if f.exists():
        for line in f.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                FLAGS[k.strip()] = v.strip()
    return FLAGS


def _vs():
    import vapoursynth as vs
    return vs


def _core():
    vs = _vs()
    core = vs.core
    if BESTSOURCE.exists() and not hasattr(core, "bs"):
        core.std.LoadPlugin(str(BESTSOURCE))
    return core


def open_clip(path: Path, index_cache: bool = True):
    """Open with BestSource, the same source filter the encode uses."""
    core = _core()
    if not hasattr(core, "bs"):
        raise RuntimeError("BestSource is not available in VSView's VapourSynth; install vsview[recommended].")
    return open_source(core, path)


def open_source(core, path):
    """BestSource, or FFMS2 when the engine has indexed this file with it (engine/indexing.py)."""
    base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".cache") / "enkode-index"
    key = hashlib.sha1(os.path.normcase(os.path.abspath(str(path))).encode("utf-8")).hexdigest()[:20]
    index = base / (key + ".ffindex")
    if index.is_file() and index.stat().st_mtime >= Path(path).stat().st_mtime:
        if not hasattr(core, "ffms2") and FFMS2.is_file():
            core.std.LoadPlugin(str(FFMS2), altsearchpath=True)
        if hasattr(core, "ffms2"):
            return core.ffms2.Source(str(path), cachefile=str(index))
    return core.bs.VideoSource(str(path))


def _placebo():
    """The libplacebo plugin for HDR -> SDR tonemap, loaded only once."""
    core = _core()
    if not hasattr(core, "placebo"):
        dll = PLACEBO
        if not dll.exists():
            return None
        core.std.LoadPlugin(str(dll))
    return core if hasattr(core, "placebo") else None


def tonemap_mode() -> str:
    """The effective flag: environment -> .compare_flags -> auto."""
    return (os.environ.get("COMPARE_TONEMAP") or FLAGS.get("COMPARE_TONEMAP") or "auto").lower()


def color_plan(clip):
    """What to_rgb() will do with this clip, and why: (matrix, transfer, tonemap, tag).

    `tag` ends up in the VSView tab title, so there is no need to read
    the console to know which path each file took.
    """
    props = clip.get_frame(0).props
    matrix = MATRIX_NAMES.get(int(props.get("_Matrix", 1)), "709")
    transfer = int(props.get("_Transfer", 1))
    mode = tonemap_mode()
    do_tonemap = mode != "0"
    force = mode in ("force", "1", "yes", "on")
    is_hdr = transfer in (16, 18)
    tonemap = bool(do_tonemap and (is_hdr or (force and transfer not in (1,))) and _placebo() is not None)
    if tonemap:
        tag = "HDR>%s" % ("SDR")
        why = f"tonemap HDR->SDR (transfer={transfer}, matrix={matrix}, mode={mode})"
    else:
        tag = "SDR"
        why = f"SDR passthrough (transfer={transfer}, matrix={matrix}, mode={mode})"
    return {"matrix": matrix, "transfer": transfer, "tonemap": tonemap,
            "mode": mode, "tag": tag, "why": why}


def describe(clip) -> str:
    """The tab title: 'SDR' or 'HDR>SDR', so the decision is visible at a glance."""
    return color_plan(clip)["tag"]


def to_rgb(clip):
    """RGB24 for VSView. Tonemap ONLY when the signal is really HDR (PQ/HLG).

    The decision is made from each file's props, so it is not the same for the source
    and for the encode: a Blu-ray remux without tags (_Transfer=2) and an x264
    tagged 709 must both stay SDR. If tonemap is forced on
    the source, the reference comes out with a red cast and desaturated, the encode stays normal, and
    the user sees "different colors" that do not exist in the files.
    COMPARE_TONEMAP=0 turns tonemap off completely; =force enforces it even on files
    that are badly tagged (real HDR without transfer in the bitstream). It can also be written in
    <work folder>\\.compare_flags, so it does not depend on the process that opens VSView.
    """
    vs = _vs()
    core = vs.core
    plan = color_plan(clip)
    _report(f"to_rgb: {plan['why']}")
    if plan["tonemap"]:
        # PQ (16) or HLG (18): 16-bit YUV -> placebo tonemap -> BT.709 SDR
        c16 = core.resize.Bicubic(clip, format=vs.YUV444P16)
        tm = core.placebo.Tonemap(c16, src_csp=1, dst_csp=0)
        tm = core.std.SetFrameProps(tm, _Matrix=1, _Transfer=1, _Primaries=1)
        rgb = core.resize.Bicubic(tm, format=vs.RGB24, matrix_in_s="709")
        return core.std.SetFrameProps(
            rgb,
            _Matrix=vs.MATRIX_RGB,
            _Transfer=vs.TRANSFER_BT709,
            _Primaries=vs.PRIMARIES_BT709,
        )

    clip = core.resize.Bicubic(clip, format=vs.RGB24, matrix_in_s=plan["matrix"])
    return core.std.SetFrameProps(
        clip,
        _Matrix=vs.MATRIX_RGB,
        _Transfer=vs.TRANSFER_BT709,
        _Primaries=vs.PRIMARIES_BT709,
    )


def _report(msg):
    import sys
    print(f"[compare] {msg}", file=sys.stderr)
