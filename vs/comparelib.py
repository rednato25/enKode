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
        data = json.loads(p.read_text(encoding="utf-8-sig"))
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


# clip_kind, to_bt709 and tonemap use nothing else from this module: compare_tool.py copies them into compare.vpy.
def clip_kind(clip):
    """"pq", "hlg" or "sdr", from the first frame."""
    return {16: "pq", 18: "hlg"}.get(int(clip.get_frame(0).props.get("_Transfer", 2)), "sdr")


def to_bt709(clip):
    """SDR of another matrix converted to BT.709, not only labelled so. Untagged SD counts as BT.601."""
    import vapoursynth as vs

    props = clip.get_frame(0).props
    matrix = int(props.get("_Matrix", 2))
    if matrix == 2:
        matrix = 6 if clip.height <= 576 and clip.width <= 1024 else 1
    if matrix != 1:
        change = {"matrix_in": matrix, "matrix": 1}
        if int(props.get("_Primaries", 2)) == 9:
            change.update(transfer_in=1, transfer=1, primaries_in=9, primaries=1)
        clip = vs.core.resize.Spline36(clip, format=vs.YUV444P16, **change)
    return vs.core.std.SetFrameProps(clip, _Matrix=1, _Transfer=1, _Primaries=1)


def tonemap(clip, kind, reference):
    """HDR -> BT.709 SDR for 203 nits. The same input gives the same picture in every file of a comparison.

    libplacebo's own peak detection looks at each file, so an encode that lost a highlight became brighter than its
    source. Here the brightness of every PQ frame is measured on the same frame of the reference.
    """
    import vapoursynth as vs
    core = vs.core

    if not hasattr(core, "placebo"):
        raise RuntimeError("the libvs_placebo plugin is missing: HDR cannot be tonemapped (film compare --no-tonemap shows it raw)")

    def prepare(c):
        # The metadata of a file changes its tonemapping too, and an encode can have other values or none.
        c = core.std.RemoveFrameProps(c, ["MasteringDisplay*", "ContentLight*", "DolbyVision*", "HDR10Plus*"])
        return core.resize.Spline36(c, format=vs.YUV444P16, matrix_in=9)

    clip = prepare(clip)
    if kind == "hlg":
        out = core.placebo.Tonemap(clip, src_csp=2, dst_csp=0, dst_max=203, dynamic_peak_detection=0)
    else:
        reference = prepare(reference)
        missing = clip.num_frames - reference.num_frames
        if missing > 0:
            reference = reference + core.std.Loop(reference[-1], missing)
        reference = reference[:clip.num_frames]
        try:
            import awsmfunc
            from awsmfunc.types.placebo import PlaceboTonemapOpts

            # With peak_detect=True, its default, awsmfunc ignores the reference.
            out = awsmfunc.DynamicTonemap(clip, reference=reference, src_fmt=True,
                                          placebo_opts=PlaceboTonemapOpts(peak_detect=False))
        except Exception:
            out = core.placebo.Tonemap(clip, src_csp=1, src_max=1000, dst_csp=0, dst_max=203, dynamic_peak_detection=0)
    return core.std.SetFrameProps(out, _Matrix=1, _Transfer=1, _Primaries=1)


def color_plan(clip):
    """What to_rgb() will do with this clip, and why: kind, matrix, transfer, tonemap, tag.

    `tag` ends up in the VSView tab title, so there is no need to read
    the console to know which path each file took.
    """
    props = clip.get_frame(0).props
    matrix = int(props.get("_Matrix", 2))
    transfer = int(props.get("_Transfer", 1))
    mode = tonemap_mode()
    force = mode in ("force", "1", "yes", "on")
    kind = clip_kind(clip)
    if force and kind == "sdr" and transfer != 1:
        kind = "pq"
    tonemapped = mode != "0" and kind != "sdr" and _placebo() is not None
    if tonemapped:
        tag = "HDR>SDR"
        why = f"tonemap {kind.upper()}->SDR (transfer={transfer}, matrix={matrix}, mode={mode})"
    else:
        tag = "SDR" if kind == "sdr" else "HDR raw"
        why = f"{tag} passthrough (transfer={transfer}, matrix={matrix}, mode={mode})"
    return {"kind": kind, "matrix": matrix, "transfer": transfer, "tonemap": tonemapped,
            "mode": mode, "tag": tag, "why": why}


def describe(clip) -> str:
    """The tab title: 'SDR', 'HDR>SDR' or 'HDR raw', so the decision is visible at a glance."""
    return color_plan(clip)["tag"]


def to_rgb(clip, reference=None):
    """RGB24 for VSView. Tonemap ONLY when the signal is really HDR (PQ/HLG).

    `reference` = the PQ file on which the brightness is measured, the same one for all files of a comparison.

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
        clip = tonemap(clip, plan["kind"], clip if reference is None else reference)
    elif plan["kind"] == "sdr":
        clip = to_bt709(clip)
    clip = core.resize.Bicubic(clip, format=vs.RGB24, matrix_in=9 if plan["tag"] == "HDR raw" else 1,
                               dither_type="error_diffusion")
    return core.std.SetFrameProps(
        clip,
        _Matrix=vs.MATRIX_RGB,
        _Transfer=vs.TRANSFER_BT709,
        _Primaries=vs.PRIMARIES_BT709,
    )


def _report(msg):
    import sys
    print(f"[compare] {msg}", file=sys.stderr)
