"""VapourSynth scripts: video.vpy / bake.vpy builders, target size, clip info and the _vdump Y4M writer."""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from fractions import Fraction
from pathlib import Path

from . import paths
from .core import note_prepare, _py_str, atomic_write_text, die, progress_line
from .config import deinterlace, fps_ratio, load_film
from .indexing import index_path, script_lines


# ---------------------------------------------------------------- vpy generator
def dither_arg(v):
    """video.dither: error_diffusion (default) / ordered / random / none. On resize: 12->10 bit (bake) and
    the precision gained by averaging 4K->1080p; without dither zimg rounds."""
    dt = str(v.get("dither") or "error_diffusion").lower()
    return "" if dt == "none" else ', dither_type="%s"' % dt


def _filter_imports(f):
    """The import lines of video.filters, plus what the edge lines need."""
    imports = list(f.get("imports") or [])
    if f.get("edges") or f.get("edge_ranges"):
        for line in ("from rekt import rektlvls", "import awsmfunc as awf"):
            if line not in imports:
                imports.append(line)
    return imports


COPY_EDGES = '''def copy_edges(clip, top=0, bottom=0, left=0, right=0):
    """Fill lines at the edges with the line next to them (luma): for lines with too little left to scale up."""
    y = core.std.ShufflePlanes(clip, 0, vs.GRAY)
    w, h = y.width, y.height
    if top or bottom:
        y = core.std.Crop(y, top=top, bottom=bottom)
        rows = [core.std.Crop(y, bottom=y.height - 1)] * top + [y] + [core.std.Crop(y, top=y.height - 1)] * bottom
        y = core.std.StackVertical(rows)
    if left or right:
        y = core.std.Crop(y, left=left, right=right)
        columns = [core.std.Crop(y, right=y.width - 1)] * left + [y] + [core.std.Crop(y, left=y.width - 1)] * right
        y = core.std.StackHorizontal(columns)
    return core.std.ShufflePlanes([y, clip, clip], [0, 1, 2], vs.YUV)'''

ON_FRAMES = '''def _on_frames(clip, fixed, first, last):
    """`fixed` on the frames first-last, both included, and `clip` on the others."""
    parts = ([clip[:first]] if first else []) + [fixed[first:last + 1]]
    return core.std.Splice(parts + ([clip[last + 1:]] if last + 1 < clip.num_frames else []))'''


def edge_script(f, scenes=None):
    """Script lines for video.filters.edges (the whole film) and edge_ranges, which replace them on some frames.

    `scenes` = (first source frame of each scene, frames per scene) for a test sample: the ranges are moved to where
    those frames are in the sample, to within a second because the scenes are cut at keyframes."""
    lines, ranges = list(f.get("edges") or []), f.get("edge_ranges") or []
    out = []
    if any("copy_edges(" in x for x in lines + [x for r in ranges for x in r["lines"]]):
        out += COPY_EDGES.splitlines() + [""]
    if ranges:
        out += ON_FRAMES.splitlines() + ["", "_dirty = clip"]
    out += lines
    for n, r in enumerate(ranges, 1):
        first, last = int(r["from"]), int(r["to"])
        spans = [(first, last)]
        if scenes:
            starts, length = scenes
            spans = [(i * length + max(0, first - s), i * length + min(length - 1, last - s))
                     for i, s in enumerate(starts) if first < s + length and last >= s]
        out += ["", "# frames %d-%d of the source" % (first, last)]
        if not spans:
            out[-1] += ": not in this sample"
            continue
        out += ["def _edges_%d(clip):" % n] + ["    " + x for x in r["lines"]] + ["    return clip"]
        out += ["clip = _on_frames(clip, _edges_%d(_dirty), %d, %d)" % (n, a, b) for a, b in spans]
    return out


def _filter_plugins(f):
    """Lines that load video.filters.plugins (relative names come from the vsplugins folder)."""
    return ['core.std.LoadPlugin(%s, altsearchpath=True)' % _py_str(p if Path(p).is_absolute() else paths.VSPLUGINS / p)
            for p in (f.get("plugins") or [])]


def _load_plugins(plugins):
    """Script lines that load the plugins ((namespace, file names to try), ...) from vsplugins, unless they are there."""
    out = ['_P = %s' % _py_str(paths.VSPLUGINS), "for _ns, _cands in ("]
    for ns, cands in plugins:
        out.append("    (%r, (%s,))," % (ns, ", ".join(_py_str(c) for c in cands)))
    return out + ["):",
                  "    if not hasattr(core, _ns):",
                  "        for _cand in _cands:",
                  "            _plugin = os.path.join(_P, _cand)",
                  "            if os.path.isfile(_plugin):",
                  "                core.std.LoadPlugin(_plugin, altsearchpath=True)",
                  "                break"]


def _qtgmc_lines(deint):
    plugins = (
        [("fmtc", ("fmtconv/fmtconv.dll",)), ("mv", ("mvtools/mvtools.dll",)),
         ("znedi3", ("nnedi3/znedi3.dll",)), ("rgvs", ("RemoveGrainVS/RemoveGrainVS.dll",)),
         ("eedi3m", ("EEDI3m/EEDI3m.dll",)), ("misc", ("MiscFilters/MiscFilters.dll",))]
        if paths.IS_WINDOWS else
        [("fmtc", ("libfmtconv.so", "fmtconv/libfmtconv.so", "fmtconv.so")),
         ("mv", ("libmvtools.so", "mvtools/libmvtools.so", "mvtools.so")),
         ("znedi3", ("libznedi3.so", "nnedi3/libznedi3.so", "znedi3.so")),
         ("rgvs", ("libremovegrain.so", "RemoveGrainVS/libremovegrain.so", "librgvs.so", "rgvs.so")),
         ("eedi3m", ("libeedi3m.so", "EEDI3m/libeedi3m.so", "eedi3m.so")),
         ("misc", ("libmiscfilters.so", "MiscFilters/libmiscfilters.so", "miscfilters.so"))]
    )
    return ["", '# ---- QTGMC deinterlace (tools/vsplugins; TFF/BFF from film.json) ----', *_load_plugins(plugins),
            'sys.path += [os.path.join(_P, "Scripts"), os.path.join(_P, "mvsfunc")]',
            "import havsfunc",
            "clip = havsfunc.QTGMC(clip, Preset=%r, TFF=%s, FPSDivisor=%d)" % (
                str(deint.get("preset", "Slower")), deint["tff"], int(deint.get("fpsdivisor", 2)))]


def _tivtc_lines(deint):
    files = ("TIVTC/tivtc.dll",) if paths.IS_WINDOWS else ("libtivtc.so", "TIVTC/libtivtc.so", "tivtc.so")
    out = ["", '# ---- TIVTC: the film frames back from their fields (tools/vsplugins; TFF/BFF from film.json) ----',
           *_load_plugins([("tivtc", files)]),
           "clip = core.tivtc.TFM(clip, order=%d)" % deint["tff"]]
    if deint.get("decimate", True):
        out.append("clip = core.tivtc.TDecimate(clip)")
    return out + ["clip = core.std.SetFieldBased(clip, 0)"]


def source_lines(cfg, joined=False):
    """Script lines after the source is opened: frame rate, field order, colour tags and deinterlacing.
    joined: a test sample, which already has its frame rate."""
    v, deint, out = cfg["video"], deinterlace(cfg), []
    if deint and not joined:        # a file can count fields: 59.94 for 29.97
        fps = Fraction(str((cfg.get("info") or {}).get("fps") or "30000/1001"))
        out.append("clip = core.std.AssumeFPS(clip, fpsnum=%d, fpsden=%d)" % (fps.numerator, fps.denominator))
    # 0 = progressive, 1 = bottom field first, 2 = top field first; the filters believe this and not their own tff
    out.append('clip = core.std.SetFrameProp(clip, prop="_FieldBased", intval=%d)' % (
        0 if not deint else 2 if deint["tff"] else 1))
    if not (v.get("hdr") or v.get("dv")):
        # SDR: keep explicit BT.709 props so VSView displays the source correctly
        out.append('# SDR BT.709: explicit color props so VSView displays correctly')
        out.append("clip = core.std.SetFrameProps(clip, _Matrix=1, _Transfer=1, _Primaries=1)")
    if deint and deint["method"] == "qtgmc":
        out += _qtgmc_lines(deint)
    elif deint and deint["method"] == "tivtc":
        out += _tivtc_lines(deint)
    return out


def _bake_plugin_lines():
    """Load what the bake needs: MapDolbyVision (vs-placebo + vs-nlq) or felbaker."""
    plugins = (("bs", paths.BESTSOURCE), ("placebo", paths.PLACEBO), ("vsnlq", paths.VSNLQ)) if bake_method() == "map" else (
        ("bs", paths.BESTSOURCE), ("fel", paths.FEL))
    return ["for _m, _d in (%s):" % ", ".join('("%s", %s)' % (name, _py_str(path)) for name, path in plugins),
            "    if not hasattr(core, _m):",
            "        core.std.LoadPlugin(_d, altsearchpath=True)"]


def _scene_lines(cfg, scene_frames, els=None):
    """`clip` = the scenes of a test sample, SRC in the script. els: their enhancement layers, for a FEL bake."""
    fps = Fraction(str((cfg.get("info") or {}).get("fps") or "24000/1001"))
    rate = "clip = core.std.AssumeFPS(clip, fpsnum=%d, fpsden=%d)" % (fps.numerator, fps.denominator)
    if not els:
        return ["clip = core.std.Splice([core.bs.VideoSource(p)[:%d] for p in SRC])" % scene_frames, rate]
    out = ["# FEL bake of the scenes: BL + EL -> 12-bit, the same as bake.vpy does for the film",
           "EL = [%s]" % ", ".join(_py_str(p) for p in els)]
    out += _bake_plugin_lines()
    out += ["_bl = [core.bs.VideoSource(p) for p in SRC]",
            "_el = [core.bs.VideoSource(p) for p in EL]",
            "for _p, _b, _e in zip(SRC, _bl, _el):",
            "    if _b.num_frames != _e.num_frames:",
            '        raise RuntimeError("%s: the base layer has %d frames, the FEL %d" % (_p, _b.num_frames, _e.num_frames))',
            # joined before the bake: one renderer for the whole sample, not one for every scene
            "_bl = core.std.Splice([c[:%d] for c in _bl])" % scene_frames,
            "_el = core.std.Splice([c[:%d] for c in _el])" % scene_frames]
    if bake_method() == "map":
        out += ["import awsmfunc as awf", "clip = awf.MapDolbyVision(_bl, _el)"]
    else:
        out += ["_el = core.resize.Spline16(_el, width=_bl.width, height=_bl.height)",
                "clip = core.fel.Bake(_bl, _el, no_resample=1)"]
    return out + ['clip = core.std.SetFrameProp(clip, prop="_Range", intval=0)', rate]


def build_sample_source(cfg, src, scene_frames, els):
    """The scenes of a test sample without crop and filters: the source tab of the test comparison.

    Baked and deinterlaced like the encode: TIVTC drops one frame in five, so raw scenes would run away from it."""
    lines = ["import os", "import sys", "import vapoursynth as vs", "core = vs.core", "SRC = [%s]" % ", ".join(_py_str(p) for p in src)]
    lines += _scene_lines(cfg, scene_frames, els) + (source_lines(cfg, joined=True) if deinterlace(cfg) else [])
    return "\n".join(lines + ["clip.set_output()", ""])


def build_vpy(cfg, src=None, fmt=None, view=None, scene_frames=0, scene_starts=None, els=None):
    """The VapourSynth script of a film. A list as `src` is a test sample: the first scene_frames frames of each file.

    They are joined here and not in one MKV: the scenes of many Blu-rays start on an open-GOP keyframe, and a decoder
    that reads them as one stream drops up to a few seconds after every join.
    els: the enhancement layer of each scene, when the film is baked."""
    v = cfg["video"]
    f = v.get("filters") or {}
    codec = cfg.get("codec", "x265")
    scenes = [str(p) for p in src] if isinstance(src, (list, tuple)) else None
    src = str(src if src is not None else cfg["source"])
    if fmt is None:
        fmt = "YUV420P8" if codec == "x264" else "YUV420P10"
    cl, cr, ct, cb = v["crop"]
    w, h = v["width"], v["height"]
    kernel = v.get("resize") or "Spline36"

    out = []
    out.append("import os")
    out.append("import sys")
    out.append("import vapoursynth as vs")
    out.append("core = vs.core")
    if view in ("crop", "source"):
        out.append("from vsview import set_output")
        out.append('sys.path.insert(0, %s)' % _py_str(paths.ENGINE_DIR / "vs"))
        out.append("import comparelib as cl")
    out.append("")
    out.append('# generated by film.py from film.json (film vpy rewrites it)')
    out.append('SRC = %s' % ("[%s]" % ", ".join(_py_str(p) for p in scenes) if scenes else _py_str(src)))
    for line in _filter_imports(f):
        out.append(line)
    out.append("")
    whole = not scenes and src == str(cfg["source"])
    if whole:
        opened = script_lines(cfg)
        out += opened[:2]
    else:
        out.append('if not hasattr(core, "bs"):')
        out.append('    core.std.LoadPlugin(%s, altsearchpath=True)' % _py_str(paths.BESTSOURCE))
    out += _filter_plugins(f)
    out.append("")
    if scenes:
        out += _scene_lines(cfg, scene_frames, els)
    else:
        out.append(opened[2] if whole else "clip = core.bs.VideoSource(SRC)")
    out += source_lines(cfg, joined=bool(scenes))
    out.append("")
    out.append('# ---- custom filters: before crop (write lines that change `clip`) ----')
    for line in (f.get("pre") or []):
        out.append(line)
    out.append("")
    if f.get("dirty_top") or f.get("dirty_bottom"):
        out.append('# ---- dirty lines (chroma rows from odd bars), from the Chevron 3.5 guide ----')
        out.append("def _restore_row(c, row):")
        out.append("    neutral = 1 << (c.format.bits_per_sample - 1)")
        out.append("    y, u, v = core.std.SplitPlanes(c)")
        out.append("    done = []")
        out.append("    for plane in (u, v):")
        out.append("        target = plane.std.Crop(top=row, bottom=plane.height - row - 1)")
        out.append("        lower = plane.std.Crop(top=row + 1)")
        out.append("        higher = plane.std.Crop(bottom=plane.height - row)")
        out.append('        done.append(core.std.StackVertical([higher, target.std.Expr(f"x 2 * {neutral} -"), lower]))')
        out.append("    return core.std.ShufflePlanes([y, done[0], done[1]], planes=[0, 0, 0], colorfamily=vs.YUV)")
        if f.get("dirty_top"):
            out.append("clip = _restore_row(clip, %d)" % int(f["dirty_top"]))
        if f.get("dirty_bottom"):
            out.append("clip = _restore_row(clip, %d)" % int(f["dirty_bottom"]))
        out.append('clip = core.resize.Point(clip, src_top=1, dither_type="error_diffusion", resample_filter_uv="spline36", format=vs.%s)' % fmt)
        out.append("")
    if view in ("crop", "source"):
        out.append("_before_crop = clip")
    if view == "source":
        out.append('set_output(cl.to_rgb(_before_crop), "Source (uncropped)")')
        out.append("")
        return "\n".join(out)
    if cl or cr or ct or cb:
        out.append("clip = core.std.Crop(clip, %d, %d, %d, %d)" % (cl, cr, ct, cb))
    if f.get("edges") or f.get("edge_ranges"):
        out.append('# ---- dirty lines (film edges): rektlvls / bbmod, on the cropped frame ----')
        ratio = fps_ratio(cfg)      # the ranges count the frames after deinterlacing
        out += edge_script(f, ([int(s * ratio) for s in scene_starts], int(scene_frames * ratio))
                           if scenes and scene_starts else None)
    if (w, h) != (cfg["info"]["width"] - cl - cr, cfg["info"]["height"] - ct - cb):
        out.append("clip = core.resize.%s(clip, %d, %d, format=vs.%s%s)" % (kernel, w, h, fmt, dither_arg(v)))
    elif codec == "x265":
        # no resize, so nothing converts an 8-bit source; keep the clip at the encoder's depth
        out.append("if clip.format.id != vs.%s:" % fmt)
        out.append("    clip = core.resize.Point(clip, format=vs.%s%s)" % (fmt, dither_arg(v)))
    out.append("")
    out.append('# ---- custom filters: after resize ----')
    for line in (f.get("post") or []):
        out.append(line)
    out.append("")
    if view == "crop":
        out.append('set_output(cl.to_rgb(_before_crop), "Before (uncropped)")')
        out.append('set_output(cl.to_rgb(clip, _before_crop), "After (cropped)")')
    else:
        out.append("clip.set_output()")
    out.append("")
    return "\n".join(out)


def bake_method(cfg=None, work=None):
    """'map' = awsmfunc.MapDolbyVision (vs-placebo + vs-nlq), 'fel' = felbaker.Bake. Map when the plugins exist."""
    return "map" if (paths.VSNLQ.is_file() and paths.PLACEBO.is_file()) else "fel"


def _bake_picture_lines(v):
    """From the baked 12-bit clip `c` to the encoder: crop, resize and the same video.filters as video.vpy."""
    f = v.get("filters") or {}
    cl, cr, ct, cb = v["crop"]
    crop = "core.std.Crop(%%s, %d, %d, %d, %d)" % (cl, cr, ct, cb)
    resize = "core.resize.%s(%%s, %d, %d, format=vs.YUV420P10%s)" % (
        v.get("resize") or "Spline36", v["width"], v["height"], dither_arg(v))
    if not any(f.get(key) for key in ("imports", "plugins", "pre", "edges", "edge_ranges", "post")):
        lines = ["c = " + crop % "c", "c = " + resize % "c"]
    else:
        lines = ["", "# ---- filters from film.json (the same as in video.vpy); they change `clip` ----"]
        lines += _filter_plugins(f) + _filter_imports(f) + ["clip = c"] + list(f.get("pre") or []) + ["clip = " + crop % "clip"]
        lines += edge_script(f) + ["clip = " + resize % "clip"] + list(f.get("post") or []) + ["c = clip", ""]
    return lines + ['c = core.std.SetFrameProp(c, prop="_Range", intval=0)', "c.set_output()", ""]


def build_bake_vpy(cfg, work: Path, view=False):
    """The bake of the encode. `view`: the same picture for VSView, which jumps about in the film. BestSource cannot jump in
    a raw stream such as el.hevc and decodes it from the start, minutes for every frame; see hdr.seekable_layer."""
    work = Path(work)
    el_p = work / "el.hevc"
    if bake_method(cfg, work) == "map":
        #: the BL comes straight from the source (its RPU is in the frame props), only the EL is a file
        opened = ['bl = core.bs.VideoSource(%s, threads=4)' % _py_str(Path(cfg["source"])),
                  'el = core.bs.VideoSource(%s, threads=4)' % _py_str(el_p)]
        if view:
            opened = ['if not hasattr(core, "ffms2"):', "    core.std.LoadPlugin(%s, altsearchpath=True)" % _py_str(paths.FFMS2)] + [
                "%s = core.ffms2.Source(%s, cachefile=%s)" % (name, _py_str(p), _py_str(index_path(p)))
                for name, p in (("bl", Path(cfg["source"])), ("el", work / "el.mks"))]
        lines = [
            "import vapoursynth as vs",
            "core = vs.core",
            "",
            '# FEL bake: awf.MapDolbyVision(BL, EL) -> 12-bit, then crop + resize as in the normal encode',
            'for _m, _d in (("bs", %s), ("placebo", %s), ("vsnlq", %s)):'
            % tuple(_py_str(x) for x in (paths.BESTSOURCE, paths.PLACEBO, paths.VSNLQ)),
            "    if not hasattr(core, _m):",
            "        core.std.LoadPlugin(_d, altsearchpath=True)",
            "import awsmfunc as awf",
            "",
            *opened,
            "baked = awf.MapDolbyVision(bl, el)",
            'c = core.std.SetFrameProp(baked, prop="_Range", intval=0)',
        ]
    else:
        lines = [
            "import vapoursynth as vs",
            "core = vs.core",
            "",
            '# FEL bake: BL + EL -> 12-bit (felbaker), then crop + resize as in the normal encode',
            'for _m, _d in (("bs", %s), ("fel", %s)):' % (_py_str(paths.BESTSOURCE), _py_str(paths.FEL)),
            "    if not hasattr(core, _m):",
            "        core.std.LoadPlugin(_d, altsearchpath=True)",
            "",
            'bl = core.bs.VideoSource(%s, threads=4)' % _py_str(work / "bl.hevc"),
            'el = core.bs.VideoSource(%s, threads=4)' % _py_str(el_p),
            "el_4k = core.resize.Spline16(el, width=bl.width, height=bl.height)",
            "baked = core.fel.Bake(bl, el_4k, no_resample=1)",
            'c = core.std.SetFrameProp(baked, prop="_Range", intval=0)',
        ]
    return "\n".join(lines + _bake_picture_lines(cfg["video"]))


# ---------------------------------------------------------------- script freshness
SCRIPT_KEY = "# film.py script key: "


def unstamp_script(text):
    """A generated script without its key line (the key is not part of the image)."""
    return re.sub(r"(?m)^%s.*\n?" % re.escape(SCRIPT_KEY), "", text.replace("\r\n", "\n"))


def script_hash(text):
    # older scripts write paths as raw strings; the same path is the same script
    plain = re.sub(r'\br"([^"\n]*)"', lambda m: _py_str(m.group(1)), unstamp_script(text))
    return hashlib.sha1(plain.encode("utf-8")).hexdigest()[:16]


def script_edited(path):
    """True for a generated script that was changed by hand afterwards."""
    try:
        text = Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False
    m = re.search(r"(?m)^%s(\w+)" % re.escape(SCRIPT_KEY), text)
    return bool(m) and m.group(1) != script_hash(text)


def stamp_script(text):
    """Add the hash of the generated text, so a later run can tell a stale script from one edited by hand."""
    return SCRIPT_KEY + script_hash(text) + "\n" + text


def ensure_script(path, text):
    """Bring a generated script up to date with film.json, but never overwrite one the user edited.

    -> 'written' (was missing), 'ok', 'regenerated' or 'edited' (kept, with a warning)."""
    path = Path(path)
    if not path.is_file():
        atomic_write_text(path, stamp_script(text))
        return "written"
    old = path.read_text(encoding="utf-8", errors="replace")
    actual = script_hash(old)
    if actual == script_hash(text):
        return "ok"
    m = re.search(r"(?m)^%s(\w+)" % re.escape(SCRIPT_KEY), old)
    if m and m.group(1) == actual:
        atomic_write_text(path, stamp_script(text))
        print("%s was generated from older settings: regenerated from film.json" % path.name)
        return "regenerated"
    why = "was edited by hand" if m else "comes from an older version or was edited by hand"
    print("WARNING: %s %s and differs from film.json; using it as it is (film vpy regenerates it from film.json)" % (
        path.name, why))
    return "edited"


def wants_bake(cfg):
    return bool((cfg.get("video") or {}).get("bake")) and cfg.get("codec", "x265") == "x265"


def ensure_vpy(cfg, d):
    """video.vpy (and bake.vpy for a bake) as film.json asks; {file name: ensure_script result}."""
    done = {"video.vpy": ensure_script(d / "video.vpy", build_vpy(cfg))}
    if wants_bake(cfg):
        done["bake.vpy"] = ensure_script(d / "bake.vpy", build_bake_vpy(cfg, d))
    return done


def vpy_info(vpy):
    """Run the vpy script in this process and return the clip set as output."""
    try:
        import vapoursynth as vs
    except Exception as e:
        raise RuntimeError("VapourSynth is not available in this Python (import vapoursynth: %s)" % e) from e
    outputs = {}
    original = vs.VideoNode.set_output

    def _capture_set_output(self, index=0, *args, **kwargs):
        outputs.setdefault(int(index), self)
        return None

    vs.VideoNode.set_output = _capture_set_output
    try:
        ns = {"__file__": str(vpy), "__name__": "__main__"}
        exec(compile(Path(vpy).read_text(encoding="utf-8"), str(vpy), "exec"), ns)
    finally:
        vs.VideoNode.set_output = original
    if not outputs:
        raise RuntimeError("the script sets no output (set_output() is missing)")
    if 0 in outputs:
        return outputs[0]
    return next(iter(outputs.values()))


def vpy_frames(vpy):
    """Number of frames in the vpy script (for the progress bar); None if the script does not run."""
    try:
        return int(vpy_info(vpy).num_frames)
    except Exception:
        return None


def _index_file(source):
    """The index BestSource keeps for the first track of a source (Windows)."""
    local, p = os.environ.get("LOCALAPPDATA"), Path(source)
    if not local or not p.drive.endswith(":"):
        return None
    return Path(local) / "bsindex" / p.drive[0] / (str(p)[3:] + ".0.bsindex")


def _index_state(source):
    """(version of the library, size of the source) an index was made for; None without a readable index."""
    try:
        with open(_index_file(source), "rb") as f:
            head = f.read(28)
        return (head[:20], int.from_bytes(head[20:28], "little")) if len(head) == 28 else None
    except (OSError, TypeError):
        return None


class IndexProgress:
    """How far the index of the source is: a bar in the log, and prepare.json in the film folder for the app.
    Afterwards it says why an index that was already there was made again."""

    def __init__(self, d, source):
        self.path, self.source, self.t0, self.last = Path(d) / "prepare.json", source, None, None
        self.before = _index_state(source) if source else None

    def __enter__(self):
        self.path.unlink(missing_ok=True)
        return self

    def update(self, percent):
        now = time.time()
        if self.last is None or percent < self.last:      # another file starts
            self.t0 = now
        if percent == self.last:
            return
        self.last = percent
        spent = now - self.t0
        left = round(spent * (100 - percent) / percent) if percent and spent > 2 else None
        line = progress_line("Indexing source", percent, 100, t0=self.t0)
        print(line, flush=True)
        note_prepare(self.path.parent, "index", line, percent, left)

    def __exit__(self, *_exc):
        with contextlib.suppress(OSError):
            self.path.unlink(missing_ok=True)
        if self.last is not None and self.before:
            after = _index_state(self.source)
            why = ("it could not be read" if not after or after == self.before else
                   "another version of BestSource made it" if after[0] != self.before[0] else
                   "the source had another size")
            print("the source had an index, but it was made again: %s" % why, flush=True)


def clip_info(vpy, on_index=None):
    """{frames, width, height, format, chromaloc} of a script, measured in a separate process (so no source file stays
    open here), or {'error': ...} when the script does not run."""
    lines = []
    with subprocess.Popen([str(paths.VSPY), str(paths.ENTRY), "_vdump", str(vpy), "--info"], stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace") as r:
        for line in r.stdout:
            m = re.match(r"#index (\d+)", line)
            if not m:
                lines.append(line.rstrip())
            elif on_index:
                on_index(min(100, int(m.group(1))))
    for line in reversed(lines):
        if line.startswith("{"):
            try:
                return json.loads(line)
            except ValueError:
                break
    msg = "\n".join(lines).strip().splitlines()
    return {"error": msg[-1] if msg else "exit code %d" % r.returncode}


def vdump_y4m(vpy, frames=None):
    """Write the script's output to stdout as Y4M. VapourSynth prepares the frames ahead, in parallel."""
    clip = vpy_info(vpy)
    fmt = clip.format
    if (fmt is None or int(fmt.bits_per_sample) not in (8, 10) or int(fmt.subsampling_w) != 1
            or int(fmt.subsampling_h) != 1 or int(fmt.num_planes) != 3):
        raise RuntimeError("_vdump: only YUV420 with 8 or 10 bits is supported (the script gives %s)" % (
            fmt.name if fmt else "a variable format"))
    if frames is not None and int(frames) < clip.num_frames:
        clip = clip[:max(1, int(frames))]
    out = sys.stdout.buffer
    try:
        clip.output(out, y4m=True)
        out.flush()
    except BrokenPipeError:
        _drop_stdout()
    except OSError as exc:
        if exc.errno != 22:      # Windows reports a closed pipe as EINVAL
            raise
        _drop_stdout()


def _drop_stdout():
    """The reader is gone: close stdout quietly, so the interpreter does not fail again while exiting."""
    try:
        sys.stdout.close()
    except Exception:
        pass
    sys.exit(3)


def vdetail_cli(argv):
    """Hidden command _vdetail <script.vpy> <encode.mkv>: how much of the fine detail and grain is left, in percent.

    Fine detail = the difference between the luma and its 3x3 average, on every fifth frame."""
    if len(argv) != 2:
        die("_vdetail: usage: film.py _vdetail <script.vpy> <encode.mkv>")
    import vapoursynth as vs
    core, ref = vs.core, vpy_info(argv[0])
    enc = core.bs.VideoSource(argv[1], cachemode=0)
    if (enc.num_frames, enc.width, enc.height, enc.format.id) != (ref.num_frames, ref.width, ref.height, ref.format.id):
        die("_vdetail: the encode does not match the script")

    def measured(clip):
        luma = core.std.ShufflePlanes(clip[::5], 0, vs.GRAY)
        fine = core.std.Expr([luma, core.std.BoxBlur(luma, hradius=1, vradius=1)], "x y - abs", format=vs.GRAYS)
        return sum(f.props["PlaneStatsAverage"] for f in core.std.PlaneStats(fine).frames(close=True))
    source = measured(ref)
    print("detail %.2f" % (100 * measured(enc) / source if source else 100.0))


def vdump_cli(argv):
    """Hidden command _vdump: film.py _vdump <script.vpy> [--frames N | --info]."""
    frames = None
    rest = list(argv)
    info = "--info" in rest
    if info:
        rest.remove("--info")
    if "--frames" in rest:
        i = rest.index("--frames")
        try:
            frames = int(rest[i + 1])
        except (IndexError, ValueError):
            die("_vdump: --frames wants a number")
        del rest[i:i + 2]
    if len(rest) != 1:
        die("_vdump: usage: film.py _vdump <script.vpy> [--frames N | --info]")
    if info:
        import vapoursynth as vs

        def report(_kind, message):
            m = re.search(r"index progress\s+(\d+)%", str(message))
            if m:
                print("#index " + m.group(1), flush=True)

        vs.core.add_log_handler(report)
        clip = vpy_info(rest[0])
        print(json.dumps({"frames": int(clip.num_frames), "width": int(clip.width), "height": int(clip.height),
                          "format": clip.format.name if clip.format else None,
                          # not set = VapourSynth treats 4:2:0 as left-sited
                          "chromaloc": int(clip.get_frame(0).props.get("_ChromaLocation", 0))}))
        return
    vdump_y4m(rest[0], frames)


def write_vpy(cfg, d):
    """Regenerate the scripts from film.json, also over edits made by hand."""
    atomic_write_text(d / "video.vpy", stamp_script(build_vpy(cfg)))
    if wants_bake(cfg):
        atomic_write_text(d / "bake.vpy", stamp_script(build_bake_vpy(cfg, d)))


def is_uhd(inf):
    """A source above 1080p, which these encodes always bring down to 1080p."""
    return int(inf.get("width") or 0) > 2000 or int(inf.get("height") or 0) > 1100


def target_size(codec, inf, crop, width_arg=None):
    """Size after crop: half for UHD sources (both codecs: x264 level 4.1 cannot carry 2160p), else unchanged."""
    cl, cr, ct, cb = crop
    aw, ah = inf["width"] - cl - cr, inf["height"] - ct - cb
    if width_arg:
        w = int(width_arg)
        h = int(round(ah * w / aw / 2.0) * 2)
    elif is_uhd(inf):
        w, h = int(aw // 4) * 2, int(ah // 4) * 2
    else:
        w, h = aw, ah
    return w, h


def resize_report(v, info):
    """The block from the StaxRip Resize panel: DAR, SAR, PAR, Zoom, Error."""
    cl, cr, ct, cb = v["crop"]
    aw, ah = info["width"] - cl - cr, info["height"] - ct - cb
    w, h = v["width"], v["height"]
    dar = aw / ah
    sar = w / h
    par = dar / sar
    err = (sar / dar - 1.0) * 100.0
    if abs(par - 1.0) < 0.0005:
        pars = "1:1"
    else:
        fr = Fraction(par).limit_denominator(400)
        pars = "%d:%d" % (fr.numerator, fr.denominator)
    lines = ["  Crop: %d, %d / %d, %d" % (cl, cr, ct, cb),
             "  DAR: %.6f   SAR: %.6f   PAR: %s" % (dar, sar, pars),
             "  Zoom: %.1f/%.1f   Error: %.2f%%" % (w / aw * 100.0, h / ah * 100.0, err)]
    warn = ""
    if abs(err) > 0.05:
        warn = "WARNING: PAR %s, Error %+.2f%% - width/height doesn't preserve aspect ratio after crop (round it or change the crop)" % (pars, err)
    return lines, warn


def cmd_vpy(a):
    cfg, d = load_film(a.dir)
    write_vpy(cfg, d)
    print('written %s%s' % (d / "video.vpy", ' and bake.vpy' if cfg["video"].get("bake") else ""))
