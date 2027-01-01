"""HDR metadata: Dolby Vision RPU, HDR10+, CLL/FALL measurement and plots."""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from fractions import Fraction
from pathlib import Path

from . import indexing, paths
from .core import (
    LockTimeout, PrepareStep, _file_sig, _fmt_eta, _fmt_size, _py_str, _read_json, _run_wait, atomic_write_text,
    die, file_lock, progress_line, run,
)
from .config import MASTER_DISPLAY, load_film, update_film
from .probe import parse_dv_info
from .vpy import bake_method, unstamp_script
from .encoder import x265_stats


def save_video_fields(cfg, d, **values):
    """Set video.* fields here and in film.json as it is now: a long step must not undo edits made meanwhile."""
    cfg.setdefault("video", {}).update(values)
    update_film(d, lambda current: current.setdefault("video", {}).update(values))


# ---------------------------------------------------------------- static metadata
def static_hdr(path):
    """Colour tags, mastering display and MaxCLL/MaxFALL of the first video frame of a file.

    Discs keep them in the stream (SEI), so `ffprobe -show_streams` does not list them.
    -> {primaries, transfer, matrix, chroma, master_display (x265 text), max_cll ('cll,fall')}; missing ones ''."""
    out = {"primaries": "", "transfer": "", "matrix": "", "chroma": "", "master_display": "", "max_cll": ""}
    r = run([paths.FFPROBE, "-v", "error", "-select_streams", "v:0", "-read_intervals", "%+#1", "-show_frames",
             "-show_entries", "frame=color_space,color_primaries,color_transfer,chroma_location,side_data_list",
             "-of", "json", str(path)])
    try:
        frame = (json.loads(r.stdout or "{}").get("frames") or [{}])[0]
    except ValueError:
        return out
    for key, name in (("primaries", "color_primaries"), ("transfer", "color_transfer"), ("matrix", "color_space"),
                      ("chroma", "chroma_location")):
        value = str(frame.get(name) or "")
        out[key] = "" if value in ("unknown", "unspecified", "reserved") else value
    for sd in frame.get("side_data_list") or []:
        try:
            if "red_x" in sd and "max_luminance" in sd:
                xy = lambda key: round(Fraction(str(sd[key])) * 50000)
                nits = lambda key: round(Fraction(str(sd[key])) * 10000)
                out["master_display"] = "G(%d,%d)B(%d,%d)R(%d,%d)WP(%d,%d)L(%d,%d)" % (
                    xy("green_x"), xy("green_y"), xy("blue_x"), xy("blue_y"), xy("red_x"), xy("red_y"),
                    xy("white_point_x"), xy("white_point_y"), nits("max_luminance"), nits("min_luminance"))
            elif int(sd.get("max_content") or 0) > 0:
                out["max_cll"] = "%d,%d" % (int(sd["max_content"]), int(sd.get("max_average") or 0))
        except (KeyError, ValueError, ZeroDivisionError):
            continue
    return out


def refresh_static_hdr(cfg, d):
    """Replace the built-in mastering display, and a missing MaxCLL, with the values of the source."""
    v = cfg.get("video") or {}
    if not v.get("hdr") or not Path(cfg.get("source") or "").is_file():
        return
    want_md = (v.get("master_display") or MASTER_DISPLAY) == MASTER_DISPLAY
    if not want_md and v.get("max_cll"):
        return
    found, new = static_hdr(cfg["source"]), {}
    if want_md and found["master_display"] and found["master_display"] != v.get("master_display"):
        new["master_display"] = found["master_display"]
    elif want_md and not found["master_display"] and v.get("master_display") and not v.get("dv"):
        new["master_display"] = ""      # the built-in one, saved by an older version: the source says nothing
    if not v.get("max_cll") and found["max_cll"]:
        new.update(max_cll=found["max_cll"], max_cll_from="source")
    if new:
        print("HDR10 metadata from the source: " + ", ".join(
            "%s %s" % (k, x or "none") for k, x in new.items() if k != "max_cll_from"))
        save_video_fields(cfg, d, **new)


# ---------------------------------------------------------------- reading the source once, through a pipe
def _frames_read(path):
    """The last `frame=` of an ffmpeg -progress file."""
    try:
        with open(path, "rb") as fh:
            fh.seek(max(0, os.path.getsize(path) - 2000))
            found = re.findall(rb"^frame=\s*(\d+)", fh.read(), re.M)
        return int(found[-1]) if found else 0
    except OSError:
        return 0


def pipe_source(src, tool_args, outs, label, total=0, on_frames=None, frames=0):
    """ffmpeg (HEVC of the source) | dovi_tool: writes `outs` with progress. RuntimeError if either one fails.

    on_frames gets the number of frames that were read; with `frames`, how many there are, the line has a percentage."""
    t0 = time.time()
    with tempfile.TemporaryDirectory(prefix="enkode-pipe-") as tmp, tempfile.TemporaryFile() as errf:
        read = os.path.join(tmp, "progress.txt")
        ff = subprocess.Popen([str(paths.FFMPEG), "-v", "error", "-progress", read, "-i", str(src), "-map", "0:v:0", "-c", "copy",
                               "-bsf:v", "hevc_mp4toannexb", "-f", "hevc", "-"], stdout=subprocess.PIPE, stderr=errf)
        try:
            dv = subprocess.Popen([str(paths.DOVI)] + [str(x) for x in tool_args], stdin=ff.stdout,
                                  stdout=subprocess.DEVNULL, stderr=errf)
        except OSError:
            ff.kill()
            ff.wait()
            raise
        ff.stdout.close()
        try:
            while dv.poll() is None:
                time.sleep(0.5)
                seen = _frames_read(read) if on_frames or frames else 0
                if on_frames:
                    on_frames(seen)
                done = _fmt_size(sum(q.stat().st_size for q in outs if q.is_file()))
                line = progress_line(label, seen, frames, t0=t0, size_txt=done) if frames and seen else "   %s: %s%s, elapsed %s" % (
                    label, done, (" of ~" + _fmt_size(total)) if total else "", _fmt_eta(time.time() - t0))
                sys.stdout.write("\r%s   " % line)
                sys.stdout.flush()
        except BaseException:
            ff.kill()
            dv.kill()
            raise
        finally:
            ff.wait()
            dv.wait()
            sys.stdout.write("\n")
        if ff.returncode or dv.returncode or not all(q.is_file() and q.stat().st_size for q in outs):
            errf.seek(0)
            msg = errf.read().decode("utf-8", "replace").strip()
            raise RuntimeError("%s failed (ffmpeg %s, dovi_tool %s)%s" % (
                label, ff.returncode, dv.returncode, (": " + msg[-300:]) if msg else ""))


def _part(path):
    return path.with_name(path.name + ".part")


def rpu_frames(rpu):
    """Number of frames described by an RPU file (0 when it cannot be read)."""
    return int(parse_dv_info(Path(rpu)).get("frames") or 0) if Path(rpu).is_file() else 0


DOVI_SUMMARY_FILE = "dovi_summary.json"


def _dovi_summary_lines(text):
    """Lines of `dovi_tool info -s` from "Summary:" on; [] when the tool printed no summary."""
    lines = str(text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    start = next((i for i, line in enumerate(lines) if line.strip() == "Summary:"), None)
    if start is None:
        return []
    return [line.rstrip() for line in lines[start:] if line.strip()]


def dovi_summary(cfg, d):
    """RPU summary read from the final MKV with dovi_tool, cached in the film folder.

    -> {"final", "size", "mtime_ns", "rpu_md5", "lines"} or None when the film is not a Dolby Vision x265
    release or the final cannot be read. The cache is tied to the final's name, size and mtime: a new mux
    extracts the new RPU. Extraction is the slow part (the whole final is read once); `info` and later loads
    are quick. The summary is only proof for the description, so a missing tool or a failed read never stops
    an encode or a description."""
    video = cfg.get("video") or {}
    if cfg.get("codec", "x265") != "x265" or not video.get("dv"):
        return None
    d = Path(d)
    final = d / ((cfg.get("name") or d.name) + ".mkv")
    sig = _file_sig(final)
    if not sig:
        return None
    cache = d / DOVI_SUMMARY_FILE
    cached = _read_json(cache)
    if (isinstance(cached, dict) and cached.get("final") == final.name and cached.get("size") == sig[0]
            and cached.get("mtime_ns") == sig[1] and isinstance(cached.get("lines"), list) and cached["lines"]):
        return cached
    try:
        with tempfile.TemporaryDirectory(prefix="enkode-dovi-") as tmp:
            rpu = Path(tmp) / "final.rpu"
            extracted = run([paths.DOVI, "extract-rpu", "-i", str(final), "-o", str(rpu)])
            if extracted.returncode or not rpu.is_file() or rpu.stat().st_size < 100:
                return None
            info = run([paths.DOVI, "info", "-i", str(rpu), "-s"])
            if info.returncode:
                return None
            lines = _dovi_summary_lines((info.stdout or "") + "\n" + (info.stderr or ""))
            if not lines:
                return None
            digest = hashlib.md5()
            with rpu.open("rb") as handle:
                for block in iter(lambda: handle.read(1024 * 1024), b""):
                    digest.update(block)
            data = {"final": final.name, "size": sig[0], "mtime_ns": sig[1],
                    "rpu_md5": digest.hexdigest(), "lines": lines}
            atomic_write_text(cache, json.dumps(data, ensure_ascii=False, indent=2) + "\n")
            return data
    except Exception:
        return None


def extract_rpu(stream, out, mode=()):
    """dovi_tool extract-rpu from an HEVC file; the target only appears when it is complete."""
    part = _part(out)
    part.unlink(missing_ok=True)
    r = run([paths.DOVI, *mode, "extract-rpu", "-i", str(stream), "-o", str(part)])
    if r.returncode or not part.is_file() or part.stat().st_size < 100:
        part.unlink(missing_ok=True)
        raise RuntimeError("dovi_tool extract-rpu failed on %s: %s" % (
            Path(stream).name, ((r.stdout or "") + (r.stderr or "")).strip()[-200:]))
    os.replace(part, out)
    return out


def layer_frames(el, rpu_out):
    """Frames in an enhancement layer, counted from its RPUs (kept as rpu_out: the source RPU of the film)."""
    try:
        return rpu_frames(extract_rpu(el, rpu_out))
    except RuntimeError:
        return 0


def layer_files(d):
    """The intermediates a bake needs: only the EL for MapDolbyVision (the BL comes from the source)."""
    return [d / "el.hevc"] if bake_method() == "map" else [d / "bl.hevc", d / "el.hevc"]


def extract_layers(cfg, d, frames, need_rpu=True):
    """One extraction of a film at a time: two of them would write the same files. The second one waits, and finds them."""
    lock = Path(d) / ".layers.lock"
    try:
        with file_lock(lock, timeout=0.5):
            return _extract_layers(cfg, d, frames, need_rpu)
    except LockTimeout:
        print("another job reads the enhancement layer of this film already; waiting for it", flush=True)
    with file_lock(lock, timeout=3 * 3600):
        return _extract_layers(cfg, d, frames, need_rpu)


def _extract_layers(cfg, d, frames, need_rpu):
    """el.hevc (and bl.hevc for felbaker) from the source, in one read and without a full copy of the video.

    `frames` is the measured length of the source; a layer with another count is a truncated leftover.
    layers.json remembers which file was already counted. The source RPU stays in full.rpu for the encode."""
    outs = layer_files(d)
    el, rpu, marker = d / "el.hevc", d / "full.rpu", d / "layers.json"
    if all(q.is_file() for q in outs):
        known = _read_json(marker)
        counted = known.get("frames") == frames and known.get("sigs") == [_file_sig(q) for q in outs]
        have = frames if counted and (rpu.is_file() or not need_rpu) else layer_frames(el, rpu)
        if have == frames:
            print("%s: already extracted (%d frames)" % (" + ".join(q.name for q in outs), have))
            atomic_write_text(marker, json.dumps({"frames": have, "sigs": [_file_sig(q) for q in outs]}))
            return
        print("%s is incomplete (%d of %d frames): extracting it again" % (el.name, have, frames))
    for q in outs:
        q.unlink(missing_ok=True)
    parts = [_part(q) for q in outs]
    args = (["demux", "--el-only", "-", "-e", parts[0]] if len(parts) == 1 else
            ["demux", "-", "-b", parts[0], "-e", parts[1]])
    size = Path(cfg["source"]).stat().st_size
    try:
        # the comparison opens the source with an index, and both read the whole file
        with PrepareStep(d, "layers", "Splitting the Dolby Vision layers") as step, indexing.meanwhile(cfg["source"]):
            pipe_source(cfg["source"], args, parts, "extracting %s from the source" % ("the EL" if len(parts) == 1 else "BL and EL"),
                        0 if len(parts) == 1 else size, on_frames=lambda n: step.update(n, frames), frames=frames)
        have = layer_frames(parts[-1], rpu)
        if have != frames:
            raise RuntimeError("the enhancement layer has %d frames, the source %d" % (have, frames))
        for part, q in zip(parts, outs):
            os.replace(part, q)
        atomic_write_text(marker, json.dumps({"frames": have, "sigs": [_file_sig(q) for q in outs]}))
    except RuntimeError as exc:
        for part in parts:
            part.unlink(missing_ok=True)
        die("can't prepare the FEL bake: %s (check disk space and the source)" % exc)


def seekable_layer(cfg, d):
    """el.mks: el.hevc with times, and the indexes to jump to any frame of it and of the source. False without FFMS2."""
    raw, out, source = d / "el.hevc", d / "el.mks", Path(cfg["source"])
    if bake_method() != "map" or not paths.FFMS2.is_file() or not paths.FFMSINDEX.is_file() or not raw.is_file():
        return False
    if not out.is_file() or out.stat().st_mtime < raw.stat().st_mtime:
        print("preparing the enhancement layer for VSView...", flush=True)
        part = _part(out)
        r = run([paths.MKVMERGE, "-q", "-o", part, "--default-duration", "0:%sp" % cfg["info"]["fps"], raw])
        if r.returncode > 1 or not part.is_file():
            part.unlink(missing_ok=True)
            print("warning: the layer could not be prepared: %s" % (r.stdout or r.stderr or "").strip()[-200:])
            return False
        os.replace(part, out)
    return indexing.prepare(source) and indexing.prepare(out)


def fitted_area(cfg, offsets):
    """L5 offsets of the source ({left, right, top, bottom}) in the pixels of the encode: what is left of the bars after
    crop and resize. All zero for a film whose bars are cropped; the bars that an IMAX film keeps stay described."""
    v, info = cfg["video"], cfg["info"]
    crop = dict(zip(("left", "right", "top", "bottom"), v.get("crop") or [0, 0, 0, 0]))
    scale = {"left": v["width"] / (info["width"] - crop["left"] - crop["right"]),
             "top": v["height"] / (info["height"] - crop["top"] - crop["bottom"])}
    scale.update(right=scale["left"], bottom=scale["top"])
    left_over = {k: int(offsets.get(k) or 0) - crop[k] for k in crop}
    return {k: int(round(n * scale[k])) if n > 2 else 0 for k, n in left_over.items()}      # 2: rounding of the crop


def fit_active_area(cfg, rpu):
    """Bring Level 5 of an RPU, scene by scene, to the picture of the encode -> the areas it has now.

    RuntimeError when dovi_tool fails; the RPU file is then as it was."""
    rpu = Path(rpu)
    said, edit, out = (rpu.with_suffix(x) for x in (".level5.json", ".level5.edit.json", ".level5.rpu"))
    try:
        r = run([paths.DOVI, "export", "-i", str(rpu), "-d", "level5=%s" % said])
        area = (_read_json(said) or {}).get("active_area") if not r.returncode else None
        if not isinstance(area, dict):
            raise RuntimeError("dovi_tool could not read Level 5 (exit code %s): %s" % (
                r.returncode, ((r.stdout or "") + (r.stderr or "")).strip()[-200:]))
        presets = [dict(fitted_area(cfg, p), id=p["id"]) for p in area.get("presets") or []]
        change = {"crop": True}         # sets every offset to zero, before the presets are applied
        if any(p[k] for p in presets for k in ("left", "right", "top", "bottom")):
            change.update(presets=presets, edits=area.get("edits") or {})
        edit.write_text(json.dumps({"active_area": change}), encoding="utf-8")
        r = run([paths.DOVI, "editor", "-i", str(rpu), "-j", str(edit), "-o", str(out)])
        if r.returncode or not out.is_file() or out.stat().st_size < 0.5 * rpu.stat().st_size:
            raise RuntimeError("dovi_tool could not set Level 5 (exit code %s): %s" % (
                r.returncode, ((r.stdout or "") + (r.stderr or "")).strip()[-200:]))
        os.replace(out, rpu)
        return presets
    finally:
        for p in (said, edit, out):
            p.unlink(missing_ok=True)


def _rpu_made_for(cfg):
    """What p81.rpu depends on: the source, and the picture its active area is described in."""
    v = cfg["video"]
    return {"source": _file_sig(cfg["source"]), "crop": list(v.get("crop") or [0, 0, 0, 0]), "size": [v["width"], v["height"]]}


def ensure_rpu_p81(cfg, d: Path):
    """p81.rpu: the source RPU converted to profile 8.1, with the active area (L5) of the encode.

    p81.json says which crop and size it was made for; another one, or a file of an older version, is made again."""
    rpu, marker, wanted = d / "p81.rpu", d / "p81.json", _rpu_made_for(cfg)
    if rpu.is_file() and rpu.stat().st_size > 1024 and _read_json(marker) == wanted:
        return rpu
    print('extracting the RPU (profile 8.1) from the source...')
    part = d / "p81.new.rpu"
    try:
        if (d / "el.hevc").is_file():       # a bake: the RPUs are in the EL
            extract_rpu(d / "el.hevc", part, mode=("-m", "2"))
        else:
            with PrepareStep(d, "rpu", "Reading the Dolby Vision metadata") as step:
                pipe_source(cfg["source"], ["-m", "2", "extract-rpu", "-", "-o", part], [part], "RPU",
                            on_frames=lambda n: step.update(n, (cfg.get("info") or {}).get("frames")))
        if part.stat().st_size <= 100:
            raise RuntimeError("the source gave an empty RPU")
        areas = [p for p in fit_active_area(cfg, part) if any(p[k] for k in ("left", "right", "top", "bottom"))]
        if areas:
            print("the encode keeps black bars in some scenes; the Dolby Vision active area follows them: %s" % "; ".join(
                "left %(left)d right %(right)d top %(top)d bottom %(bottom)d" % p for p in areas[:4]))
        marker.unlink(missing_ok=True)
        os.replace(part, rpu)
        atomic_write_text(marker, json.dumps(wanted))
        return rpu
    except RuntimeError as exc:
        part.unlink(missing_ok=True)
        die("couldn't prepare the RPU of the source: %s" % exc)


def set_rpu_level6(rpu, max_cll, master_display):
    """Set Level 6 of an RPU (static fallback): MaxCLL/MaxFALL from `max_cll` ('CLL,FALL') + mastering display.

    False when max_cll is not 'a,b'; RuntimeError when dovi_tool fails (the RPU file stays as it was)."""
    m = re.match(r"\s*(\d+)\s*,\s*(\d+)\s*$", str(max_cll or ""))
    if not m:
        return False
    cll, fall = int(m.group(1)), int(m.group(2))
    max_nits, min_lum = 1000, 1
    md = re.search(r"L\((\d+),(\d+)\)", str(master_display or ""))
    if md:
        max_nits = max(1, int(round(int(md.group(1)) / 10000.0)))
        try:
            min_lum = int(md.group(2))
        except Exception:
            pass
    rpu = Path(rpu)
    jf = rpu.with_suffix(".level6.json")
    outf = rpu.with_suffix(".level6.rpu")
    jf.write_text(json.dumps({"level6": {
        "max_display_mastering_luminance": max_nits,
        "min_display_mastering_luminance": min_lum,
        "max_content_light_level": cll,
        "max_frame_average_light_level": fall}}), encoding="utf-8")
    try:
        r = run([paths.DOVI, "editor", "-i", str(rpu), "-j", str(jf), "-o", str(outf)])
        if r.returncode or not outf.is_file() or outf.stat().st_size < 0.5 * rpu.stat().st_size:
            raise RuntimeError("dovi_tool editor failed (exit code %s): %s" % (
                r.returncode, ((r.stdout or "") + (r.stderr or "")).strip()[-200:]))
        outf.replace(rpu)
        return True
    finally:
        try: jf.unlink(missing_ok=True)
        except Exception: pass
        try:
            if outf.exists(): outf.unlink()
        except Exception: pass


def apply_level6(v, rpu):
    """Level 6 before the RPU goes into the stream. A problem here is a warning: the encode is worth more."""
    try:
        if set_rpu_level6(rpu, v.get("max_cll") or "", v.get("master_display") or ""):
            print('RPU L6 (static MaxCLL,MaxFALL) set to %s (source: %s)' % (v.get("max_cll"), cll_from_label(v, "L1")))
    except Exception as e:
        print("warning: couldn't set Level 6 in the RPU: %s" % e)


def inject_rpu(cfg, d, stream, out):
    """Put p81.rpu into an encoded stream. `out` only appears when it is complete; the input stays."""
    rpu, part = ensure_rpu_p81(cfg, d), _part(out)
    part.unlink(missing_ok=True)
    r = run([paths.DOVI, "inject-rpu", "-i", str(stream), "--rpu-in", str(rpu), "-o", str(part)])
    if r.returncode or not part.is_file() or part.stat().st_size < stream.stat().st_size:
        part.unlink(missing_ok=True)
        die("dovi_tool inject-rpu failed (exit code %s): %s. The encode is safe in %s; film encode continues from here" % (
            r.returncode, ((r.stdout or "") + (r.stderr or "")).strip()[-200:], stream.name))
    os.replace(part, out)
    return out


def cll_from_label(v, default="?"):
    value = v.get("max_cll_from") or default
    return {"masurat": "measured", "lipsa": "missing"}.get(value, value)


def measure_cll(cfg, d, vpy, var="c", force=False):
    """MaxCLL/MaxFALL measured (awsmfunc) on the clip that goes into the encoder (after bake/crop/resize).
    Writes video.max_cll + max_cll_from=measured to film.json. One full decode pass (hours at 4K)."""
    v = cfg["video"]
    txt = unstamp_script(Path(vpy).read_text(encoding="utf-8"))
    tail = (("c = %s\n" % var) if var != "c" else "") + CLL_TAIL
    if "%s.set_output()" % var not in txt:
        die('%s has no %s.set_output()' % (vpy, var))
    cll_vpy, cll_log = d / "cll.vpy", d / "cll.log"
    body = txt.replace("%s.set_output()" % var, tail)
    key = hashlib.sha1(body.replace("\r\n", "\n").encode("utf-8")).hexdigest()[:16]
    # one measurement per film: same picture (source, bake, crop, resize, filters) -> reuse the values
    if not force and v.get("max_cll_from") in ("masurat", "measured") and v.get("max_cll"):
        old_key = v.get("cll_key")
        if not old_key and cll_vpy.is_file() and cll_log.is_file() and re.search(
                r"MaxFALL:\s*[\d.]+\s*nits", cll_log.read_text(encoding="utf-8", errors="replace")):
            old_key = hashlib.sha1(cll_vpy.read_text(encoding="utf-8").replace("\r\n", "\n").encode("utf-8")).hexdigest()[:16]
        if old_key == key:
            print('CLL/FALL already measured on the same image: %s (reused; --measure-cll measures again)' % v["max_cll"])
            if v.get("cll_key") != key:
                save_video_fields(cfg, d, cll_key=key)
            return v["max_cll"]
        print('the image changed since the last measurement (crop/resize/filters/bake) -> measuring again')
    cll_vpy.write_text(body, encoding="utf-8")
    print('measuring MaxCLL/MaxFALL on the encode clip (%s; a full pass, takes time)...' % Path(vpy).name)
    with PrepareStep(d, "cll", "Measuring the light levels") as step:
        rc = _run_wait("cll", [paths.VSPY, cll_vpy], cll_log, on_progress=step.update)
    t = cll_log.read_text(encoding="utf-8", errors="replace")
    mc = re.search(r"MaxCLL:\s*([\d.]+)\s*nits", t)
    mf = re.search(r"MaxFALL:\s*([\d.]+)\s*nits", t)
    if rc != 0 or not mc or not mf:
        print(t[-800:])
        die('CLL/FALL measurement failed (rc=%d, see %s)' % (rc, cll_log))
    pair = "%d,%d" % (int(round(float(mc.group(1)))), int(round(float(mf.group(1)))))
    print('MaxCLL %s / MaxFALL %s nits -> max-cll %s (before: %s, from %s)' % (
        mc.group(1), mf.group(1), pair, v.get("max_cll"), cll_from_label(v)))
    save_video_fields(cfg, d, max_cll=pair, max_cll_from="measured", cll_key=key)
    return pair


def refresh_max_cll(cfg, d, rpu):
    """max-cll that `new` took from a 10 s RPU (source without a StaxRip _temp) = the maximum of 10 seconds, not of
    the film. When the whole RPU exists (full.rpu / p81.rpu), compute L1 again over the whole film."""
    v = cfg["video"]
    if v.get("max_cll_from") not in ("rpu_10s",) or not rpu or not Path(rpu).is_file():
        return
    try:
        dv = parse_dv_info(Path(rpu))
    except Exception as e:
        print("warning: couldn't read L1 from %s: %s" % (rpu, e))
        return
    if dv and dv.get("l1_cll"):
        pair = "%d,%d" % (round(dv["l1_cll"]), round(dv["l1_fall"]))
        print('max-cll from L1 for the full film: %s (from the 10 s probe it was %s)' % (pair, v.get("max_cll")))
        save_video_fields(cfg, d, max_cll=pair, max_cll_from="rpu_full")


def dovi_plots(cfg, d, source=True):
    """Make plot_dv.png (the encode, from p81.rpu) and plot_dv_source.png (the source). Return the list of files."""
    v = cfg.get("video") or {}
    if not v.get("dv"):
        return []
    name = cfg.get("name", d.name)
    src = Path(cfg.get("source", ""))
    enc_rpu = d / "p81.rpu"
    if not enc_rpu.is_file():
        enc_rpu = d / "rpu_encode.bin"
    out = []
    if enc_rpu.is_file():
        p = d / "plot_dv.png"
        run([paths.DOVI, "plot", "-i", str(enc_rpu), "-o", str(p), "-t", name + " (encode)"], check=True)
        out.append(p)
    if source:
        srpu = d / "rpu_source.bin"
        if not srpu.is_file():
            cached = d / "full.rpu"
            if cached.is_file() and cached.stat().st_size > 1000:
                shutil.copyfile(cached, srpu)   # the source RPU that film encode extracted from full.hevc
            elif src.is_file():
                print('extracting RPU from source for the graph (dovi_tool extract-rpu; a few minutes on a big remux, once)...', flush=True)
                try:
                    extract_rpu(src, srpu)
                except RuntimeError as exc:
                    print("warning: %s" % exc)
        if srpu.is_file() and srpu.stat().st_size > 1000:
            ps = d / "plot_dv_source.png"
            run([paths.DOVI, "plot", "-i", str(srpu), "-o", str(ps), "-t", src.name + " (untouched source)"], check=True)
            out.append(ps)
    return out


def has_hdr10plus(path):
    """True if the first video frames carry HDR10+ dynamic metadata (SMPTE 2094-40)."""
    try:
        r = subprocess.run([str(paths.FFPROBE), "-v", "error", "-select_streams", "v:0", "-read_intervals", "%+#3",
                            "-show_frames", "-show_entries", "frame=side_data_list", str(path)],
                           capture_output=True, text=True, errors="replace", timeout=120)
        return "2094-40" in (r.stdout or "") or "HDR10+" in (r.stdout or "")
    except Exception:
        return False


def hdr10plus_extract(f, js):
    """The HDR10+ JSON of a file (mkv or hevc), reused if it is newer than the file. None on failure."""
    if js.is_file() and js.stat().st_size > 100 and js.stat().st_mtime >= f.stat().st_mtime:
        return js
    print('extracting HDR10+ from %s (hdr10plus_tool extract; reads the whole file, once)...' % f.name, flush=True)
    r = run([paths.HDR10P, "extract", "-i", str(f), "-o", str(js)])
    if r.returncode != 0 or not js.is_file():
        js.unlink(missing_ok=True)
        print('warning: hdr10plus_tool extract failed on %s: %s' % (f.name, ((r.stdout or "") + (r.stderr or "")).strip()[-200:]))
        return None
    return js


def film_hdr10plus(cfg, d):
    """info.hdr10plus from film.json; for films made earlier (no key) it is detected once and saved."""
    inf = cfg.setdefault("info", {})
    if "hdr10plus" not in inf:
        src = Path(cfg.get("source", ""))
        inf["hdr10plus"] = bool((cfg.get("video") or {}).get("hdr")) and src.is_file() and has_hdr10plus(src)
        update_film(d, lambda current: current.setdefault("info", {}).update(hdr10plus=inf["hdr10plus"]))
    return bool(inf["hdr10plus"])


def hdr10plus_inject(cfg, d, vf):
    """Put the HDR10+ of the source into the x265 video (before mux). Patman x265 is built without HDR10_PLUS,
    so --dhdr10-info does not work; hdr10plus_tool inject on the .hevc does the same thing. Only if the number of
    frames matches exactly (otherwise the metadata would slide onto other frames)."""
    if cfg.get("codec", "x265") != "x265" or not film_hdr10plus(cfg, d) or not paths.HDR10P.is_file():
        return False
    if has_hdr10plus(vf):
        return True
    js = hdr10plus_extract(Path(cfg["source"]), d / "hdr10plus_source.json")
    if not js:
        return False
    try:
        n_js = len(json.loads(js.read_text(encoding="utf-8")).get("SceneInfo") or [])
    except Exception:
        n_js = 0
    n_enc = int((_read_json(d / "encode.json").get("stats") or x265_stats(d / "x265.log") or {}).get("frames") or 0)
    if not n_js or n_js != n_enc:
        print('warning: HDR10+ NOT applied: source has %d frames with metadata, encode has %d (they must match)' % (n_js, n_enc))
        return False
    tmp = vf.with_name(vf.stem + ".hdr10p" + vf.suffix)
    r = run([paths.HDR10P, "inject", "-i", str(vf), "-j", str(js), "-o", str(tmp)])
    if r.returncode != 0 or not tmp.is_file() or tmp.stat().st_size < 0.99 * vf.stat().st_size:
        tmp.unlink(missing_ok=True)
        print('warning: hdr10plus_tool inject failed: %s' % ((r.stdout or "") + (r.stderr or "")).strip()[-200:])
        return False
    os.replace(tmp, vf)
    print('HDR10+ applied to %s (%d frames, from source)' % (vf.name, n_js))
    return True


def hdr10plus_plots(cfg, d, source=True):
    """The hdr10plus_tool plot charts (as in Upload Assistant --dynamic-hdr-plot), only where HDR10+ exists:
    plot_hdr10plus_source.png from the source, plot_hdr10plus.png from the final encode if it carries HDR10+.
    The source JSON stays in hdr10plus_source.json (extracting it reads the whole remux, ~3-4 min for 13 GB)."""
    if not paths.HDR10P.is_file():
        return []
    name = cfg.get("name", d.name)
    src = Path(cfg.get("source", ""))
    jobs = []
    final = d / (name + ".mkv")
    if final.is_file() and has_hdr10plus(final):
        jobs.append((final, d / "hdr10plus_encode.json", d / "plot_hdr10plus.png", name + " (encode)"))
    if source and src.is_file() and has_hdr10plus(src):
        jobs.append((src, d / "hdr10plus_source.json", d / "plot_hdr10plus_source.png", src.name + " (untouched source)"))
    out = []
    for f, js, png, title in jobs:
        if not hdr10plus_extract(f, js):
            continue
        r = run([paths.HDR10P, "plot", "-i", str(js), "-o", str(png), "-t", title])
        if r.returncode == 0 and png.is_file():
            out.append(png)
        else:
            print('warning: hdr10plus_tool plot failed: %s' % ((r.stdout or "") + (r.stderr or "")).strip()[-200:])
    return out


def hdr_plots(cfg, d, source=True):
    """All HDR charts: dovi_tool (DV RPU) + hdr10plus_tool (HDR10+). A failure stops nothing."""
    out = []
    for fn, what in ((dovi_plots, "DV"), (hdr10plus_plots, "HDR10+")):
        try:
            out += fn(cfg, d, source=source)
        except (Exception, SystemExit) as e:   # run(check=True) exits with die() = SystemExit
            print('warning: graphs %s were not generated: %s' % (what, e))
    return out


CLL_TAIL = '\n# --- film cll: measure MaxCLL/MaxFALL on the output frame (awsmfunc) ---\nimport awsmfunc as awf\n_res = awf.measure_hdr10_content_light_level(c)\nprint("CLLFALL_FRAMES", len(_res))\n'


def _cll_source_body(path):
    return ('import vapoursynth as vs\ncore = vs.core\n'
            'if not hasattr(core, "bs"):\n'
            '    core.std.LoadPlugin(%s, altsearchpath=True)\n'
            'c = core.bs.VideoSource(%s)\n'
            '# _Range 0 = LIMITED in VapourSynth R79 (the encode is limited); with 1 (full) the peak came out ~31 percent lower\n'
            'for _p, _v in (("_Primaries", 9), ("_Transfer", 16), ("_Matrix", 9), ("_Range", 0)):\n'
            '    c = core.std.SetFrameProp(c, prop=_p, intval=_v)\n' % (_py_str(paths.BESTSOURCE), _py_str(path))) + CLL_TAIL


def cmd_cll(a):
    cfg, d = load_film(a.dir)
    v = cfg["video"]
    vpy, logp = d / "cll.vpy", d / "cll.log"
    if a.file:
        f = Path(a.file)
        if not f.is_file():
            die("can't find %s" % f)
        vpy.write_text(_cll_source_body(f.resolve()), encoding="utf-8")
        print('measuring MaxCLL/MaxFALL on %s (1080p 10-bit: ~1.5 h for a 2 h movie)...' % f.name)
    else:
        bv = d / "bake.vpy"
        if not bv.is_file():
            die("can't find bake.vpy; use --file <mkv>")
        missing = [q.name for q in layer_files(d) if not q.is_file()]
        if missing:
            die('%s missing (intermediates are deleted after the encode); use --file <mkv>' % " and ".join(missing))
        txt = unstamp_script(bv.read_text(encoding="utf-8"))
        if "c.set_output()" not in txt:
            die('bake.vpy has no c.set_output()')
        vpy.write_text(txt.replace("c.set_output()", CLL_TAIL), encoding="utf-8")
        print('measuring MaxCLL/MaxFALL on the baked clip (bake.vpy, bl+el 4K -> 1080p; takes hours)...')
    rc = _run_wait("cll", [paths.VSPY, vpy], logp)
    txt = logp.read_text(encoding="utf-8", errors="replace")
    if rc != 0:
        print(txt[-800:])
        die('measurement failed (rc=%d); see %s' % (rc, logp))
    mc = re.search(r"MaxCLL:\s*([\d.]+)\s*nits", txt)
    mf = re.search(r"MaxFALL:\s*([\d.]+)\s*nits", txt)
    if not mc or not mf:
        print(txt[-800:])
        die("didn't find MaxCLL/MaxFALL in %s" % logp)
    cll, fall = float(mc.group(1)), float(mf.group(1))
    ci, fi = int(round(cll)), int(round(fall))
    print("MaxCLL %.2f nits -> %d   |   MaxFALL %.2f nits -> %d" % (cll, ci, fall, fi))
    print('  film.json video.max_cll now: %s  (x265 --max-cll)' % v.get("max_cll"))
    if a.set:
        save_video_fields(cfg, d, max_cll="%d,%d" % (ci, fi))
        print('  film.json -> video.max_cll = %s (used at the next encode)' % v["max_cll"])
        p81 = d / "p81.rpu"
        if p81.is_file():
            try:
                if set_rpu_level6(p81, v["max_cll"], v.get("master_display") or ""):
                    print('  p81.rpu Level 6 (static MaxCLL/MaxFALL) set to %s' % v["max_cll"])
            except Exception as e:
                print("  warning: L6 couldn't be set in p81.rpu: %s" % e)
        else:
            print('  p81.rpu is missing here — L6 gets set at encode (inject)')
    else:
        print('  (with --set: writes the values to film.json video.max_cll + p81.rpu Level 6)')
