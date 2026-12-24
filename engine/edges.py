"""Picture measurements: autocrop (black bars) and dirty edge lines (rektlvls/bbmod)."""
from __future__ import annotations

import json
import re
import subprocess
import sys
import time
from pathlib import Path

from . import indexing, paths
from .core import _py_str, _vsview_open, die, progress_line
from .config import load_film, save_film, update_film
from .vpy import target_size, write_vpy

# ---------------------------------------------------------------- edges (dirty lines)
MARGIN_OK = 3.0        # accepted deviation, in percent
MARGIN_GENTLE = 6.0    # bbmod alone is enough up to here; above it, rektlvls first
MARGIN_BLACK = 50.0    # below this the line is practically a black bar: crop it, do not repair it
MARGIN_SAMPLES = 30
MARGIN_STRIP = 24
MARGIN_SIDES = ("sus", "jos", "stanga", "dreapta")
MARGIN_SIDE_LABELS = {"sus": "top", "jos": "bottom", "stanga": "left", "dreapta": "right"}
CROP_SIDE_LABELS = {"st": "left", "dr": "right", "sus": "top", "jos": "bottom"}


def margins_bright_frames(np, clip, samples=MARGIN_SAMPLES):
    n = clip.num_frames
    peak = 40 * (1 << (clip.format.bits_per_sample - 8))
    out = []
    for i in range(samples):
        f = int(n * (0.05 + 0.9 * (i + 0.5) / samples))
        if np.asarray(clip.get_frame(f)[0]).mean() >= peak:
            out.append(f)
    return out


def margins_line_profile(np, clip, frames):
    """{side: [line 0 (the edge), 1, 2]} in percent of the inside (100 = the same)."""
    acc = {k: [] for k in MARGIN_SIDES}
    for f in frames:
        y = np.asarray(clip.get_frame(f)[0]).astype(np.float32)
        acc["sus"].append(y[:3].mean(1) / y[8:16].mean())
        acc["jos"].append(y[-1:-4:-1].mean(1) / y[-16:-8].mean())
        acc["stanga"].append(y[:, :3].mean(0) / y[:, 8:16].mean())
        acc["dreapta"].append(y[:, -1:-4:-1].mean(0) / y[:, -16:-8].mean())
    return {k: (np.mean(v, 0) * 100) for k, v in acc.items() if v}


def margins_line_numbers(side, w, h):
    return {"sus": [0, 1, 2], "jos": [h - 1, h - 2, h - 3],
            "stanga": [0, 1, 2], "dreapta": [w - 1, w - 2, w - 3]}[side]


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


def margins_suggest(np, ctypes, core, rektlvls, before, frames, prof):
    w, h = before.width, before.height
    rows, cols, bb, notes = {}, {}, {}, []
    for side in MARGIN_SIDES:
        if side not in prof:
            continue
        dev = prof[side] - 100
        bad = [i for i in range(3) if abs(dev[i]) > MARGIN_OK]
        if not bad:
            continue
        nums = margins_line_numbers(side, w, h)
        black = [i for i in bad if prof[side][i] < MARGIN_BLACK]
        if black:
            px = max(black) + 1
            px += px % 2
            side_label = MARGIN_SIDE_LABELS.get(side, side)
            notes.append('%s: line %s is almost black (%.0f). Crop %d px from the %s, then run film vpy.' % (
                side_label, ", ".join(str(nums[i]) for i in black), prof[side][black[0]], px, side_label))
            continue
        if max(abs(dev[i]) for i in bad) > MARGIN_GENTLE:
            strip = margins_edge_strip(np, ctypes, core, before, frames, side)
            vals = margins_solve_rekt(np, rektlvls, strip, side, bad)
            target = rows if side in ("sus", "jos") else cols
            for i, v in zip(bad, vals):
                if v:
                    target[nums[i]] = v
        bb[side] = min(3, max(2, max(bad) + 1))
    return rows, cols, bb, notes


def margins_code_lines(rows, cols, bb):
    r, c = sorted(rows.items()), sorted(cols.items())
    rk = ("clip = rektlvls(clip, rownum=%s, rowval=%s, colnum=%s, colval=%s)" % (
        [k for k, _ in r], [v for _, v in r], [k for k, _ in c], [v for _, v in c]))
    b = ("clip = awf.bbmod(clip, top=%d, bottom=%d, left=%d, right=%d, thresh=100, blur=200)" % (
        bb.get("sus", 0), bb.get("jos", 0), bb.get("stanga", 0), bb.get("dreapta", 0)))
    return rk, b


def margins_apply(rektlvls, awf, clip, rows, cols, bb):
    r, c = sorted(rows.items()), sorted(cols.items())
    if r or c:
        clip = rektlvls(clip, rownum=[k for k, _ in r], rowval=[v for _, v in r],
                        colnum=[k for k, _ in c], colval=[v for _, v in c])
    if bb:
        clip = awf.bbmod(clip, top=bb.get("sus", 0), bottom=bb.get("jos", 0),
                         left=bb.get("stanga", 0), right=bb.get("dreapta", 0), thresh=100, blur=200)
    return clip


AUTOCROP_SAMPLES = 60


def _index_ready(cfg):
    """Open the film with FFMS2? Makes the index first when it is missing, with a bar."""
    return indexing.uses_ffms2(cfg) and indexing.prepare(
        cfg["source"], lambda p: print(progress_line("Indexing source", p, 100), flush=True))


def autocrop_measure(src, samples=AUTOCROP_SAMPLES, progress=False, ffms2=False):
    """Black bars measured on bright frames spread over the film (in the VapourSynth python).
    For each side: the minimum over the frames (never cuts picture), rounded up to even (4:2:0)."""
    import numpy as np
    import vapoursynth as vs
    clip = indexing.open_clip(vs.core, src, ffms2)
    t_measure = time.time()
    n, w, h = clip.num_frames, clip.width, clip.height
    sc = 1 << (clip.format.bits_per_sample - 8)
    black_mean, bright_px, frame_min = 24 * sc, 40 * sc, 30 * sc
    per = {"st": [], "dr": [], "sus": [], "jos": []}
    used = 0
    for i in range(samples):
        f = int(n * (0.05 + 0.9 * (i + 0.5) / samples))
        y = np.asarray(clip.get_frame(f)[0]).astype(np.float32)
        if y.mean() < frame_min:
            continue
        rows = (y.mean(1) > black_mean) | ((y > bright_px).mean(1) > 0.01)
        cols = (y.mean(0) > black_mean) | ((y > bright_px).mean(0) > 0.01)
        if not rows.any() or not cols.any():
            continue
        r_idx, c_idx = np.flatnonzero(rows), np.flatnonzero(cols)
        per["sus"].append(int(r_idx[0]))
        per["jos"].append(int(h - 1 - r_idx[-1]))
        per["st"].append(int(c_idx[0]))
        per["dr"].append(int(w - 1 - c_idx[-1]))
        used += 1
        if progress:
            print(progress_line("Crop: measuring black bars", i + 1, samples, t0=t_measure), flush=True)
    if used < 5:
        return {"ok": False, "msg": 'only %d bright frames out of %d; set the crop manually (--crop)' % (used, samples)}
    out, notes = {}, []
    for k, vals in per.items():
        vals = sorted(vals)
        lo = vals[0]
        med = vals[len(vals) // 2]
        lim = (h if k in ("sus", "jos") else w) * 0.4
        if lo > lim:
            notes.append('%s: %d px looks wrong, setting 0' % (CROP_SIDE_LABELS.get(k, k), lo))
            lo = 0
        if med - lo >= 8:
            share = sum(1 for x in vals if x - lo >= 8) * 100 // len(vals)
            notes.append('%s varies: %d px on %d%% of frames, %d px on the rest (IMAX / alternate format in some scenes); set %d so as not to cut the picture' % (CROP_SIDE_LABELS.get(k, k), med, share, lo, lo + lo % 2))
        out[k] = lo + (lo % 2)
    crop = [out["st"], out["dr"], out["sus"], out["jos"]]
    return {"ok": True, "crop": crop, "frames": used, "size": [w, h], "notes": notes, "total": n,
            "active": [w - crop[0] - crop[1], h - crop[2] - crop[3]]}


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
    print('crop measured: %s (left,right,top,bottom) from %d frames -> active picture %dx%d' % (
        res["crop"], res["frames"], res["active"][0], res["active"][1]))
    for nt in res["notes"]:
        print('  WARNING ' + nt)
    print('now in film.json: %s' % v.get("crop"))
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


def build_edges_view_vpy(cfg, edge_lines):
    """VSView script with two outputs: Before (crop, no edges) and After (with the given edges lines)."""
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
    imports = list(f.get("imports") or [])
    if edge_lines:
        for _imp in ("from rekt import rektlvls", "import awsmfunc as awf"):
            if _imp not in imports:
                imports.append(_imp)
    out += imports
    out.append("")
    out += indexing.script_lines(cfg)
    out.append('clip = core.std.SetFrameProp(clip, prop="_FieldBased", intval=0)')
    if not (v.get("hdr") or v.get("dv")):
        out.append("clip = core.std.SetFrameProps(clip, _Matrix=1, _Transfer=1, _Primaries=1)   # SDR BT.709")
    out.append("")
    out.append('# ---- custom filters: before crop ----')
    for line in (f.get("pre") or []):
        out.append(line)
    out.append("")
    out.append("clip = core.std.Crop(clip, %d, %d, %d, %d)" % (cl, cr, ct, cb))
    out.append("before = clip")
    out.append("")
    out.append('# ---- After: edge lines (rektlvls / bbmod) ----')
    for line in (edge_lines or []):
        out.append(line)
    out.append("after = clip")
    out.append("")
    out.append('set_output(cl.to_rgb(before), "Before")')
    out.append('set_output(cl.to_rgb(after), "After (edges)")')
    out.append("")
    return "\n".join(out)


def open_edges_view(cfg, d, edge_lines=None):
    pth = Path(d) / "edges_cmp.vpy"
    pth.write_text(build_edges_view_vpy(cfg, edge_lines), encoding="utf-8")
    _vsview_open(pth)


def cmd_edges(a):
    cfg, d = load_film(a.dir)
    f = cfg["video"].setdefault("filters", {})
    if getattr(a, "clear", False):
        f.pop("edges", None)
        save_film(cfg, d)
        write_vpy(cfg, d)
        print("removed video.filters.edges; video.vpy regenerated")
        return
    try:
        import ctypes
        import numpy as np
        import vapoursynth as vs
        from rekt import rektlvls
        import awsmfunc as awf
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
    ns = a.samples or MARGIN_SAMPLES
    frames = margins_bright_frames(np, before, ns)
    if not frames:
        die("didn't find bright frames for measurement")
    prof = margins_line_profile(np, before, frames)
    rows, cols, bb, notes = margins_suggest(np, ctypes, core, rektlvls, before, frames, prof)

    out = ["edges: %dx%d (crop %s), %d bright frames" % (w, h, list(crop), len(frames)), ""]
    out.append('edges (100 = same as the neighboring picture):')
    for side in MARGIN_SIDES:
        if side in prof:
            nums = margins_line_numbers(side, w, h)
            out.append("  %-8s %s" % (MARGIN_SIDE_LABELS.get(side, side), "  ".join("%d: %.0f" % (nums[i], prof[side][i]) for i in range(3))))
    if not (rows or cols or bb or notes):
        out += ["", 'Edges are clean, nothing to fix.']
        txt = "\n".join(out) + "\n"
        print(txt)
        (d / "edges.txt").write_text(txt, encoding="utf-8")
        if getattr(a, "view", False):
            print('edges are clean - nothing to compare in VSView')
        return
    lines = []
    if rows or cols:
        lines.append(margins_code_lines(rows, cols, bb)[0])
    if bb:
        lines.append(margins_code_lines(rows, cols, bb)[1])
    sug = margins_apply(rektlvls, awf, before, rows, cols, bb)
    p_sug = margins_line_profile(np, sug, frames)
    out += ["", 'SUGGESTION' + (' (dry: not writing it)' if a.dry else " (writing it to film.json -> video.filters.edges)") + ":", ""]
    out += ["  " + l for l in lines]
    if not (rows or cols):
        out.append('  rektlvls: not needed')
    if not bb:
        out.append('  bbmod: not needed')
    for n in notes:
        out.append('  WARNING ' + n)
    out += ["", 'Before -> after:']
    for side in MARGIN_SIDES:
        if side in prof:
            nums = margins_line_numbers(side, w, h)
            out.append("  %-8s %s" % (MARGIN_SIDE_LABELS.get(side, side), "  ".join("%d: %.0f -> %.0f" % (nums[i], prof[side][i], p_sug[side][i]) for i in range(3))))
    txt = "\n".join(out) + "\n"
    print(txt)
    (d / "edges.txt").write_text(txt, encoding="utf-8")
    if getattr(a, "view", False):
        open_edges_view(cfg, d, lines)
    if a.dry:
        return
    cfg = update_film(d, lambda c: c["video"].setdefault("filters", {}).update(edges=lines))
    write_vpy(cfg, d)
    print('written to film.json -> video.filters.edges; video.vpy regenerated (check: film view)')
