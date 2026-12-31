"""Picture measurements: autocrop (black bars) and dirty edge lines (rektlvls/bbmod)."""
from __future__ import annotations

import json
import re
import subprocess
import sys
import time
from pathlib import Path

from . import edgescan, indexing, paths
from .core import _py_str, _vsview_open, die, progress_line
from .config import fps_ratio, load_film, save_film, update_film
from .vpy import _filter_imports, edge_script, source_lines, target_size, write_vpy

# ---------------------------------------------------------------- edges (dirty lines)
MARGIN_GENTLE = 6.0    # bbmod alone is enough up to here; above it, rektlvls first
MARGIN_STRIP = 24


def margins_line_numbers(side, w, h):
    count = edgescan.MAX_LINES
    return {"sus": list(range(count)), "jos": [h - 1 - k for k in range(count)],
            "stanga": list(range(count)), "dreapta": [w - 1 - k for k in range(count)]}[side]


def margins_planes(np, ctypes, f):
    out = []
    for p in range(f.format.num_planes):
        ph, pw = np.asarray(f[p]).shape
        ptr = f.get_write_ptr(p)
        stride = f.get_stride(p)
        bps = f.format.bytes_per_sample
        ct = ctypes.c_uint8 if bps == 1 else ctypes.c_uint16
        buf = np.ctypeslib.as_array(ctypes.cast(ptr, ctypes.POINTER(ct)), shape=(stride // bps * ph,))
        out.append(buf.reshape(ph, stride // bps)[:, :pw])
    return out


def margins_edge_strip(np, ctypes, core, clip, frames, side):
    w, h = clip.width, clip.height
    crop = {"sus": dict(bottom=h - MARGIN_STRIP), "jos": dict(top=h - MARGIN_STRIP),
            "stanga": dict(right=w - MARGIN_STRIP), "dreapta": dict(left=w - MARGIN_STRIP)}[side]
    strip = core.std.Crop(clip, **crop)
    data = [[np.asarray(fr[p]).copy() for p in range(fr.format.num_planes)]
            for fr in (strip.get_frame(f) for f in frames)]
    blank = core.std.BlankClip(strip, length=len(frames))

    def fill(n, f):
        o = f.copy()
        for dst, src in zip(margins_planes(np, ctypes, o), data[n]):
            dst[:, :] = src
        return o

    return core.std.ModifyFrame(blank, blank, fill)


def margins_strip_dev(np, strip, side, idx):
    vals = []
    for n in range(strip.num_frames):
        y = np.asarray(strip.get_frame(n)[0]).astype(np.float32)
        if side == "jos":
            y = y[::-1]
        elif side == "dreapta":
            y = y[:, ::-1]
        if side in ("sus", "jos"):
            vals.append([y[i].mean() / y[8:16].mean() for i in idx])
        else:
            vals.append([y[:, i].mean() / y[:, 8:16].mean() for i in idx])
    return np.mean(vals, 0) * 100 - 100


def margins_solve_rekt(np, rektlvls, strip, side, idx):
    s = MARGIN_STRIP
    to_local = (lambda i: i) if side in ("sus", "stanga") else (lambda i: s - 1 - i)
    kw_num, kw_val = ("rownum", "rowval") if side in ("sus", "jos") else ("colnum", "colval")

    def dev_for(vals):
        c = rektlvls(strip, **{kw_num: [to_local(i) for i in idx], kw_val: [int(v) for v in vals]})
        return margins_strip_dev(np, c, side, idx)

    prev_v = np.zeros(len(idx))
    prev_d = margins_strip_dev(np, strip, side, idx)
    vals = np.where(prev_d < 0, 10.0, -10.0)
    best_v, best_d = prev_v.copy(), prev_d.copy()
    for _ in range(7):
        dd = dev_for(np.round(vals))
        better = np.abs(dd) < np.abs(best_d)
        best_v = np.where(better, np.round(vals), best_v)
        best_d = np.where(better, dd, best_d)
        if np.all(np.abs(best_d) < 1.0):
            break
        dv = vals - prev_v
        slope = np.where(np.abs(dv) > 0.5, (dd - prev_d) / np.where(np.abs(dv) > 0.5, dv, 1), 0.5)
        slope = np.where(np.abs(slope) < 0.05, 0.05 * np.sign(slope + 1e-9), slope)
        prev_v, prev_d = vals.copy(), dd
        vals = np.clip(vals - dd / slope, -60, 100)
    return [int(v) for v in best_v]


def _repair(np, ctypes, core, rektlvls, clip, frames, bad):
    """Script lines that repair the sides in `bad` ({side: {line: level}}), solved on frames of that part.

    A bright white edge is levelled by bbmod alone: its local filter follows a line whose strength changes with the
    scene. Lines with something left are scaled up (rektlvls), nearly black ones are copied from their neighbour, and
    bbmod evens out what remains, with the colours."""
    if not frames:
        return []
    rows, cols, copied, count = {}, {}, {}, {}
    for side, lines in bad.items():
        old = {"top": "sus", "bottom": "jos", "left": "stanga", "right": "dreapta"}[side]
        if lines.get(0, 100) > 100 + MARGIN_GENTLE:
            # Additive white dirt is stronger over dark parts of the picture than over bright ones.
            # A fixed rektlvls subtraction would over-darken the weaker scenes; bbmod works per frame.
            count[side] = min(edgescan.MAX_LINES, max(edgescan.LINES, max(lines) + 1))
            continue
        black = [k for k, level in lines.items() if level < edgescan.BLACK]
        if black:
            copied[side] = max(black) + 1
        scaled = [k for k in lines if k < edgescan.LINES and k >= copied.get(side, 0)
                  and abs(lines[k] - 100) > MARGIN_GENTLE]
        if scaled:
            strip = margins_edge_strip(np, ctypes, core, clip, frames, old)
            numbers = margins_line_numbers(old, clip.width, clip.height)
            target = rows if side in ("top", "bottom") else cols
            for k, value in zip(scaled, margins_solve_rekt(np, rektlvls, strip, old, scaled)):
                if value:
                    target[numbers[k]] = value
        count[side] = min(edgescan.MAX_LINES, max(2, max(lines) + 1))
    out = []
    if rows or cols:
        r, c = sorted(rows.items()), sorted(cols.items())
        out.append("clip = rektlvls(clip, rownum=%s, rowval=%s, colnum=%s, colval=%s)" % (
            [k for k, _ in r], [v for _, v in r], [k for k, _ in c], [v for _, v in c]))
    if copied:
        out.append("clip = copy_edges(clip, %s)" % ", ".join("%s=%d" % x for x in copied.items()))
    if count:
        out.append("clip = awf.bbmod(clip, top=%d, bottom=%d, left=%d, right=%d, thresh=100, blur=200)" % tuple(
            count.get(side, 0) for side in edgescan.SIDES))
    return out


def _middle(np, rows):
    """Median over frames; NaN where every frame is too dark."""
    rows = np.array(rows)
    out = np.full(rows.shape[1:], np.nan)
    lit = ~np.isnan(rows).all(0)
    out[lit] = np.nanmedian(rows[:, lit], 0)
    return out


def _run_lines(clip, filters):
    """The clip with the edge repairs, run as in the generated script."""
    import vapoursynth as vs
    from rekt import rektlvls
    import awsmfunc as awf
    names = {"clip": clip, "core": vs.core, "vs": vs, "rektlvls": rektlvls, "awf": awf}
    exec("\n".join(edge_script(filters)), names)
    return names["clip"]


def moved_ranges(ranges, ratio):
    """edge_ranges in another frame count: fps_ratio(cfg) from source frames to those of the encode, 1 / it back.

    The edges are measured on the source, while video.vpy repairs them after deinterlacing, which can drop one frame
    in five. Neighbouring parts stay next to each other."""
    if ratio == 1:
        return [dict(r) for r in ranges]
    out = [dict(r, **{"from": int(r["from"] * ratio), "to": int((r["to"] + 1) * ratio) - 1}) for r in ranges]
    return [r for r in out if r["to"] >= r["from"]]


AUTOCROP_SAMPLES = 240
OPENING_SHARE = 20      # one more sample in the first minutes for every 20 in the film


def _index_ready(cfg):
    """Open the film with FFMS2? Makes the index first when it is missing, with a bar."""
    return indexing.uses_ffms2(cfg) and indexing.prepare(
        cfg["source"], lambda p: print(progress_line("Indexing source", p, 100), flush=True))


def choose_crop(bars, size, opening=()):
    """(crop, notes, varies) from the black bars (left, right, top, bottom) of bright frames.

    For each side the smallest bar decides, so a scene with a taller picture (IMAX) is never cut and the bars of the
    other scenes stay. Bars are rounded up to even (4:2:0). The opening counts only when a third of its frames show
    more picture: a studio logo often fills a frame that the film does not."""
    w, h = size
    crop, notes, varies = [], [], False
    for i, side in enumerate(("left", "right", "top", "bottom")):
        values = sorted(b[i] for b in bars)
        low, usual = values[0], values[len(values) // 2]
        if low > (w if i < 2 else h) * 0.4:
            notes.append("%s: %d px looks wrong, setting 0" % (side, low))
            low = usual = 0
        first = sorted(b[i] for b in opening)
        taller = [x for x in first if x < low - 2]
        if taller and len(taller) * 3 >= len(first):
            notes.append("%s: the opening shows more picture than the rest of the film (%d px of bars instead of %d); it is kept" % (
                side, taller[0], low))
            low = taller[0]
        elif taller:
            notes.append("%s: a few frames in the opening show more picture (%d px of bars instead of %d); usually a studio "
                         "logo, but look at the first minutes" % (side, taller[0], low))
        keep = low + low % 2
        if usual - low >= 8:
            varies = True
            share = sum(1 for x in values if x - low >= 8) * 100 // len(values)
            notes.append("%s varies: %d px on %d%% of frames, %d px on the rest (IMAX / alternate format in some scenes); set %d "
                         "so as not to cut the picture" % (side, usual, share, low, keep))
        elif usual - low >= 2:
            notes.append("%s: %d px on most frames, but %d px on some; set %d, so a thin black line can remain: look at "
                         "Before/after crop" % (side, usual, low, keep))
        crop.append(keep)
    return crop, notes, varies


def autocrop_measure(src, samples=AUTOCROP_SAMPLES, progress=False, ffms2=False):
    """Black bars measured on bright frames spread over the film (in the VapourSynth python).
    How they become a crop: choose_crop."""
    import numpy as np
    import vapoursynth as vs
    clip = indexing.open_clip(vs.core, src, ffms2)
    t_measure = time.time()
    n, w, h = clip.num_frames, clip.width, clip.height
    sc = 1 << (clip.format.bits_per_sample - 8)
    black_mean, bright_px, frame_min = 24 * sc, 40 * sc, 30 * sc
    first = samples // OPENING_SHARE
    places = [(True, 0.005 + 0.045 * (i + 0.5) / first) for i in range(first)]
    places += [(False, 0.05 + 0.9 * (i + 0.5) / samples) for i in range(samples)]
    opening, bars = [], []
    for i, (early, share) in enumerate(places):
        f = int(n * share)
        y = np.asarray(clip.get_frame(f)[0]).astype(np.float32)
        if y.mean() < frame_min:
            continue
        rows = (y.mean(1) > black_mean) | ((y > bright_px).mean(1) > 0.01)
        cols = (y.mean(0) > black_mean) | ((y > bright_px).mean(0) > 0.01)
        if not rows.any() or not cols.any():
            continue
        r_idx, c_idx = np.flatnonzero(rows), np.flatnonzero(cols)
        (opening if early else bars).append((int(c_idx[0]), int(w - 1 - c_idx[-1]), int(r_idx[0]), int(h - 1 - r_idx[-1])))
        if progress:
            print(progress_line("Crop: measuring black bars", i + 1, len(places), t0=t_measure), flush=True)
    if len(bars) < 5:
        return {"ok": False, "msg": 'only %d bright frames out of %d; set the crop manually (--crop)' % (len(bars), samples)}
    crop, notes, varies = choose_crop(bars, (w, h), opening)
    return {"ok": True, "crop": crop, "frames": len(bars), "size": [w, h], "notes": notes, "varies": varies, "total": n,
            "active": [w - crop[0] - crop[1], h - crop[2] - crop[3]]}


def crop_scan(measured, l5=None):
    """What the measurement found, saved in film.json -> crop_scan for film check and the app.

    l5: the active area of the Dolby Vision metadata. It is only a claim of the disc, and film new reads it from ten
    seconds of film, so the measured picture decides and a difference is said."""
    notes = list(measured.get("notes") or [])
    if l5:
        said = [int(l5.get(k) or 0) for k in ("left", "right", "top", "bottom")]
        if any(abs(a - b) > 2 for a, b in zip(said, measured["crop"])):
            notes.append("the Dolby Vision metadata says %s (left,right,top,bottom), the picture itself %s: the picture was "
                         "used" % (said, measured["crop"]))
    return {"crop": list(measured["crop"]), "frames": measured.get("frames"), "varies": bool(measured.get("varies")), "notes": notes}


def autocrop_probe(src, ffms2=False):
    """From the normal python: run the measurement in the VapourSynth python and return the dict."""
    if not paths.VSPY.is_file():
        return {"ok": False, "msg": "can't find %s" % paths.VSPY}
    print('crop: measuring black bars on %d frames (first run indexes the source, 1-3 min)...' % AUTOCROP_SAMPLES, flush=True)
    p = subprocess.Popen(
        [str(paths.VSPY), str(paths.ENTRY), "autocrop", "--src", str(src), "--json"] + (["--ffms2"] if ffms2 else []),
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, encoding="utf-8", errors="replace", bufsize=1,
    )
    lines = []
    for line in p.stdout or []:
        lines.append(line)
        if not line.startswith("AUTOCROP "):
            sys.stdout.write(line if line.endswith("\n") else line + "\n")
            sys.stdout.flush()
    p.wait()
    output = "".join(lines)
    m = re.search(r"^AUTOCROP (\{.*\})$", output, re.M)
    if not m:
        return {"ok": False, "msg": 'measurement failed: %s' % (output.strip()[-300:])}
    return json.loads(m.group(1))


def cmd_autocrop(a):
    if getattr(a, "src", None):
        try:
            import vapoursynth  # noqa
        except ImportError:
            sys.exit(subprocess.run([str(paths.VSPY), str(paths.ENTRY), "autocrop", "--src", a.src, "--json"]
                                    + (["--ffms2"] if getattr(a, "ffms2", False) else [])).returncode)
        import vapoursynth as vs
        t_index = time.time()

        def _index_progress(_message_type, message):
            m = re.search(r"index progress\s+(\d+)%", str(message))
            if m:
                print(progress_line("Crop: indexing source", int(m.group(1)), 100, t0=t_index), flush=True)

        vs.core.add_log_handler(_index_progress)
        if not getattr(a, "ffms2", False):
            print(progress_line("Crop: indexing source", 0, 100), flush=True)
        res = autocrop_measure(a.src, a.samples or AUTOCROP_SAMPLES, progress=True, ffms2=getattr(a, "ffms2", False))
        print("AUTOCROP " + json.dumps(res))
        return
    cfg, d = load_film(a.dir)
    res = autocrop_probe(cfg["source"], ffms2=_index_ready(cfg))
    if not res.get("ok"):
        die("autocrop: " + res.get("msg", "?"))
    v = cfg["video"]
    scan = crop_scan(res, (cfg.get("info") or {}).get("l5"))
    print('crop measured: %s (left,right,top,bottom) from %d frames -> active picture %dx%d' % (
        res["crop"], res["frames"], res["active"][0], res["active"][1]))
    for nt in scan["notes"]:
        print('  WARNING ' + nt)
    print('now in film.json: %s' % v.get("crop"))
    if not a.dry:
        update_film(d, lambda c: c.update(crop_scan=scan))
    if a.dry or list(v.get("crop") or []) == res["crop"]:
        print('not changing anything' + (" (--dry)" if a.dry else " (it's the same)"))
        return
    inf = {"width": res["size"][0], "height": res["size"][1]}
    w, h = target_size(cfg.get("codec", "x265"), inf, res["crop"])
    # reload: the measurement took minutes and film.json may have been edited meanwhile
    cfg = update_film(d, lambda c: c["video"].update(crop=res["crop"], width=w, height=h, crop_from="auto"))
    v = cfg["video"]
    write_vpy(cfg, d)
    print('written: video.crop %s, %dx%d; video.vpy regenerated (check: film view)' % (res["crop"], v["width"], v["height"]))


def build_edges_view_vpy(cfg):
    """VSView script with two outputs: Before (crop, no edges) and After (with the repairs in film.json)."""
    v = cfg["video"]
    f = v.get("filters") or {}
    src = str(cfg["source"])
    cl, cr, ct, cb = v["crop"]
    out = ["import os", "import sys", "import vapoursynth as vs", "core = vs.core", "",
           '# generated by film.py edges --view (Before / After edges); film edges --view rewrites it',
           'SRC = %s' % _py_str(src),
           'sys.path.insert(0, %s)' % _py_str(paths.ENGINE_DIR / "vs"),
           "import comparelib as cl",
           "from vsview import set_output"]
    imports = _filter_imports(f)
    out += imports
    out.append("")
    out += indexing.script_lines(cfg)
    out += source_lines(cfg)        # deinterlaced like the encode: its frame numbers are the ones of the parts
    out.append("")
    out.append('# ---- custom filters: before crop ----')
    for line in (f.get("pre") or []):
        out.append(line)
    out.append("")
    out.append("clip = core.std.Crop(clip, %d, %d, %d, %d)" % (cl, cr, ct, cb))
    out.append("before = clip")
    out.append("")
    out.append('# ---- After: edge lines (rektlvls / bbmod) ----')
    out += edge_script(f)
    out.append("after = clip")
    out.append("")
    out.append('set_output(cl.to_rgb(before), "Before")')
    out.append('set_output(cl.to_rgb(after, before), "After (edges)")')
    out.append("")
    return "\n".join(out)


def open_edges_view(cfg, d):
    pth = Path(d) / "edges_cmp.vpy"
    pth.write_text(build_edges_view_vpy(cfg), encoding="utf-8")
    _vsview_open(pth)


def cmd_edges(a):
    cfg, d = load_film(a.dir)
    f = cfg["video"].setdefault("filters", {})
    if getattr(a, "clear", False):
        f.pop("edges", None)
        f.pop("edge_ranges", None)
        save_film(cfg, d)
        write_vpy(cfg, d)
        print("removed video.filters.edges; video.vpy regenerated")
        return
    try:
        import ctypes
        import numpy as np
        import vapoursynth as vs
        from rekt import rektlvls
        import awsmfunc  # noqa: F401
    except ImportError:
        # VapourSynth and numpy live in the configured VapourSynth Python: re-exec there
        if not paths.VSPY.is_file():
            die("can't find %s" % paths.VSPY)
        cmd = [str(paths.VSPY), str(paths.ENTRY), "edges", "--dir", str(d)]
        if a.dry:
            cmd.append("--dry")
        if getattr(a, "view", False):
            cmd.append("--view")
        if getattr(a, "samples", None):
            cmd += ["--samples", str(a.samples)]
        sys.exit(subprocess.run(cmd).returncode)

    crop = tuple(cfg["video"]["crop"])
    core = vs.core
    clip = indexing.open_clip(core, cfg["source"], _index_ready(cfg))
    before = core.std.Crop(clip, *crop) if any(crop) else clip
    w, h = before.width, before.height
    if getattr(a, "view", False) and not a.dry and (f.get("edges") or f.get("edge_ranges")):
        open_edges_view(cfg, d)         # what is saved, also when it was written by hand
        return
    w, h = before.width, before.height
    t0 = time.time()
    frames, levels = edgescan.scan(np, before, most=a.samples or edgescan.MOST,
                                   report=lambda i, total: print(progress_line("Scanning the edges", i, total, t0=t0), flush=True))
    if np.isnan(levels).all():
        die("didn't find bright frames for measurement")
    parts = edgescan.film_parts(np, before, frames, levels)
    fps = float(before.fps) or 24.0

    def clock(frame):
        s = int(frame / fps)
        return "%d:%02d:%02d" % (s // 3600, s % 3600 // 60, s % 60)

    def lit(spans, most=24):
        """Bright measured frames of these parts, spread over them."""
        inside = [i for i, x in enumerate(frames) if any(s <= x <= e for s, e in spans) and not np.isnan(levels[i]).all()]
        return [int(frames[i]) for i in inside[::max(1, len(inside) // most)]]

    kinds = {}          # the same repair is made once
    for first, last, bad in parts:
        kinds.setdefault(json.dumps(bad, sort_keys=True), []).append((first, last, bad))
    length = {k: sum(e - s + 1 for s, e, _ in v) for k, v in kinds.items()}
    base = max(length, key=length.get)
    fixes, warned = {}, []
    for k, v in kinds.items():
        bad = {side: lines for side, lines in v[0][2].items() if -1 not in lines}
        for side, lines in v[0][2].items():
            if -1 in lines:
                warned.append("%s: more than %d lines are nearly black in %s; crop them, or leave this part as it is" % (
                    side, edgescan.LINES, ", ".join("%s-%s" % (clock(s), clock(e)) for s, e, _ in v)))
        samples = lit([(s, e) for s, e, _ in v])
        if bad and not samples:     # a part shorter than the sampling step can have no measured frame
            warned.append("no bright measured frame in %s; left that part without an automatic repair" %
                          ", ".join("%s-%s" % (clock(s), clock(e)) for s, e, _ in v))
        fixes[k] = _repair(np, ctypes, core, rektlvls, before, samples, bad) if bad and samples else []
    kept = [r for r in f.get("edge_ranges") or [] if not r.get("auto")]      # written by hand: never replaced
    ranges = [{"from": s, "to": e, "lines": fixes[k] or ["pass"], "auto": True}
              for k, v in kinds.items() if k != base and fixes[k] != fixes[base] for s, e, _ in v]
    ratio = fps_ratio(cfg)
    ranges = [r for r in moved_ranges(ranges, ratio) if not any(r["from"] <= m["to"] and m["from"] <= r["to"] for m in kept)]
    found = {"edges": fixes[base], "edge_ranges": sorted(ranges + kept, key=lambda r: r["from"])}
    after = _run_lines(before, dict(found, edge_ranges=moved_ranges(found["edge_ranges"], 1 / ratio)))

    out = ["edges: %dx%d (crop %s), %d frames measured, one every %.0f s" % (
        w, h, list(crop), len(frames), before.num_frames / fps / len(frames)), ""]
    if not fixes[base] and not found["edge_ranges"]:
        out.append('Nothing to repair.' if warned else 'Edges are clean, nothing to fix.')
    else:
        out.append("brightness of the lines from the edge inwards, 100 = as the picture next to it; before -> after")
    for first, last, bad in parts:
        if not bad and not fixes[base]:
            continue
        some = lit([(first, last)], 9)
        black = 16 << (before.format.bits_per_sample - 8)
        old, new = (_middle(np, [edgescan.line_levels(np, np.asarray(c.get_frame(x)[0]), black) for x in some])
                    if some else np.full((4, edgescan.ROW_WIDTH), np.nan) for c in (before, after))
        out += ["", "%s - %s, frames %d-%d%s" % (clock(first), clock(last), first, last, "" if bad else ": clean")]
        for side, lines in bad.items():
            i = edgescan.SIDES.index(side)
            count = max(edgescan.LINES, max(lines) + 1)
            def shown(row, k):
                return row[k] if k < edgescan.DEPTH else row[edgescan.DEEP + k]
            out.append("  %-7s %s" % (side, "  ".join("%.0f -> %.0f" % (shown(old[i], k), shown(new[i], k))
                                                        for k in range(count))))
    if fixes[base]:
        out += ["", "whole film:"] + ["  " + x for x in fixes[base]]
    for r in found["edge_ranges"]:
        out += ["", "frames %d-%d%s:" % (r["from"], r["to"], "" if r.get("auto") else " (yours)")] + ["  " + x for x in r["lines"]]
    out += [""] * bool(warned) + ["WARNING " + x for x in warned]
    txt = "\n".join(out) + "\n"
    print(txt)
    (d / "edges.txt").write_text(txt, encoding="utf-8")
    if a.dry:
        return

    def store(c):
        flt = c["video"].setdefault("filters", {})
        for key, value in found.items():
            if value:
                flt[key] = value
            else:
                flt.pop(key, None)
    cfg = update_film(d, store)
    write_vpy(cfg, d)
    print('written to film.json -> video.filters; video.vpy regenerated')
    if getattr(a, "view", False) and any(found.values()):
        open_edges_view(cfg, d)
