"""Quality tests: samples, CRF maths and calibration, test tables, VMAF and worst frames."""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shlex
import shutil
import subprocess
import threading
import time
from collections import namedtuple
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

from . import paths
from .core import (
    _file_sig, _py_str, _read_json, _read_log_window, _spawn_kwargs, _vsview_open, atomic_write_text, die, num, run,
)
from .config import (
    default_tune, deinterlace, film_rc, film_tier, film_tune, fps_float, load_film, mkv_fps, output_fps_float, rc_str, read_film,
    tune_str,
)
from .vpy import bake_method, build_bake_vpy, build_sample_source, build_vpy, clip_info, ensure_vpy, script_edited, wants_bake
from .encoder import encode_rc, is_hdr, print_stats, without_zones, x265_stats
from .probe import source_video_kbps
from .hdr import _part, layer_files, pipe_source, seekable_layer
from .compare import refresh_compare_script
from .indexing import index_path, prepare


# ---------------------------------------------------------------- test
PROBE_WORKERS = 4


def sample_probe(src, dur, count=200):
    """Statistics on ~count sparse frames of the film (seek + 1 frame scaled down to 480x270 gray): mean, hf (detail/grain)."""
    try:
        import numpy as np
    except ImportError:
        return []
    W, H = 480, 270

    def one(i):
        t = dur * (0.03 + 0.94 * (i + 0.5) / count)
        try:
            r = subprocess.run([str(paths.FFMPEG), "-v", "error", "-threads", "2", "-ss", "%.3f" % t, "-i", str(src),
                                "-map", "0:v:0", "-frames:v", "1", "-vf",
                                "scale=%d:%d:flags=area,format=gray" % (W, H), "-f", "rawvideo", "-"],
                               capture_output=True, timeout=60)
        except Exception:
            return None
        if len(r.stdout) != W * H:
            return None
        a = np.frombuffer(r.stdout, dtype=np.uint8).astype(np.float32).reshape(H, W)
        hf = float(np.abs(a[:, 2:] - 2 * a[:, 1:-1] + a[:, :-2]).mean() + np.abs(a[2:] - 2 * a[1:-1] + a[:-2]).mean()) / 2.0
        return {"t": t, "mean": float(a.mean()), "hf": hf}

    # most of the time goes into starting ffmpeg and seeking, so a few at once help even on a busy machine
    with ThreadPoolExecutor(max_workers=PROBE_WORKERS) as pool:
        return [x for x in pool.map(one, range(count)) if x]


def sample_special_frames(stats, fps, length, skip_start, end_f):
    """Start frames for the 'special' pieces: the darkest, the brightest, detail/grain, flat (banding)."""
    if len(stats) < 10:
        return []
    mid = [s for s in stats if 25 <= s["mean"] <= 200] or stats
    dark = [s for s in stats if s["mean"] >= 12] or stats
    cats = [('dark', min(dark, key=lambda s: s["mean"])),
            ('bright', max(stats, key=lambda s: s["mean"])),
            ('detail/grain', max(stats, key=lambda s: s["hf"])),
            ('flat (easy, banding risk)', min(mid, key=lambda s: s["hf"]))]
    picks, out = [], []
    for nm, st in cats:
        f = int(round(st["t"] * fps)) - length // 2
        f = max(skip_start, min(end_f - length, f))
        if f < skip_start or f + length > end_f:
            continue
        if any(abs(f - q[0]) < length * 2 for q in picks):
            continue
        picks.append((f, nm))
        out.append((f, nm))
    return out


SCENES, SCENE_FRAMES = 30, 250
SAMPLE_JSON = "sample.json"
SAMPLE_SOURCE = "sample_source.vpy"


def sample_info(tdir):
    """What the tests of a film are measured on, or None before the first test:
    {scenes, asked (scenes that overlap are left out, so it can be a few more), length, frames, kinds (the special scenes), key (tests with another key cannot be compared), joined}.

    `joined`: a sample from before 0.9.5, one MKV that can lose frames at its joins; its key is None.
    `baked`: the tests encode BL + EL, like the final encode of a FEL film; a baked test has its own key."""
    tdir = Path(tdir)
    saved = _read_json(tdir / SAMPLE_JSON)
    items = saved.get("items") if isinstance(saved, dict) else None
    if items:
        length = int(saved.get("length") or SCENE_FRAMES)
        baked, key = bool(saved.get("bake")), saved.get("key")
        return {"scenes": len(items), "asked": int(saved.get("asked") or len(items)), "length": length, "frames": int(saved.get("frames") or length * len(items)),
                "kinds": [x["kind"] for x in items if x.get("kind") != "equal"],
                "key": key + "-baked" if baked and key else key, "joined": False, "baked": baked}
    try:
        lines = (tdir / "esantion.txt").read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return None
    kinds = [m.group(1).strip() for m in (re.match(r"\s*\d+\.\s+(.+?)\s+(?:frame|cadru)\s", x) for x in lines) if m]
    return {"scenes": len(kinds), "asked": SCENES, "length": SCENE_FRAMES, "frames": 0, "kinds": [k for k in kinds if k not in ("equal", "egal")],
            "key": None, "joined": True, "baked": False} if kinds else None


def sample_files(tdir):
    """The video files of the sample, in order; [] when there is none."""
    tdir = Path(tdir)
    saved = _read_json(tdir / SAMPLE_JSON)
    items = (saved.get("items") if isinstance(saved, dict) else None) or []
    files = [tdir / x["file"] for x in items]
    if files:
        return files if all(p.is_file() for p in files) else []
    joined = tdir / "sample_src.mkv"
    return [joined] if joined.is_file() else []


def _layer_of(scene):
    """tests/sample_07.mkv -> tests/el_07.hevc"""
    return scene.with_name(scene.stem.replace("sample_", "el_") + ".hevc")


def sample_layers(tdir, files):
    """The enhancement layer of every scene of a baked sample, taken out of the scene when it is missing.
    [] for a sample that is not baked."""
    info = sample_info(tdir)
    if not info or not info["baked"] or not set(files) <= set(sample_files(tdir)):
        return []
    outs = [_layer_of(f) for f in files]
    for scene, out in zip(files, outs):
        if out.is_file() and out.stat().st_size:
            continue
        part = _part(out)
        try:
            pipe_source(scene, ["demux", "--el-only", "-", "-e", part], [part], "FEL of %s" % scene.name)
            os.replace(part, out)
        except (RuntimeError, OSError) as exc:
            part.unlink(missing_ok=True)
            die("can't prepare the FEL bake of the test sample: %s" % exc)
    return outs


def _match_bake(cfg, tdir):
    """Keep sample.json in step with the bake setting of the film.

    A sample from before baked tests has no "bake" and stays on the base layer, so its tests stay comparable."""
    saved = _read_json(tdir / SAMPLE_JSON)
    if saved.get("items") and "bake" in saved and bool(saved["bake"]) != wants_bake(cfg):
        saved["bake"] = wants_bake(cfg)
        atomic_write_text(tdir / SAMPLE_JSON, json.dumps(saved, indent=1))


def sample_vpy(cfg, tdir, files=None):
    """The script that plays the sample through the filters of the film."""
    files = files or sample_files(tdir)
    info = sample_info(tdir)
    if len(files) == 1 and (info is None or info["joined"] or files[0].name == "sample_smoke.mkv"):
        return build_vpy(cfg, src=str(files[0]))
    items = (_read_json(Path(tdir) / SAMPLE_JSON) or {}).get("items") or []
    return build_vpy(cfg, src=files, scene_frames=info["length"], scene_starts=[int(x["frame"]) for x in items],
                     els=sample_layers(tdir, files))


def make_sample(cfg, tdir: Path, chunks=None, length=None, skip_start=1000, skip_end=5000, force=False,
                smoke=False, probe=True):
    """Cut the sample: scenes at equal distances + the hardest/easiest to compress (dark, bright, grain, flat). -> files.

    probe=True (default for film test) reads ~200 probe frames, ~40 s; if the probe fails -> only the equal scenes.
    An existing sample is kept, so new tests can be compared with the old ones, unless force, or another number of
    scenes or frames is asked for."""
    if smoke:
        only = tdir / "sample_smoke.mkv"
        if only.is_file() and not force:
            return [only]
    elif not force:
        have, there = sample_info(tdir), sample_files(tdir)
        if there and (have is None or ((not chunks or chunks == have["asked"])
                                       and (not length or length == have["length"]))):
            _match_bake(cfg, tdir)
            return there
    chunks, length = chunks or SCENES, length or SCENE_FRAMES
    for old in tdir.glob("_seg_*.mkv"):
        old.unlink(missing_ok=True)
    src = Path(cfg["source"])
    total = int(cfg["info"].get("frames") or 0)
    fps = fps_float(cfg)
    if total <= 0:
        total = int(cfg["info"].get("duration") or 0) * fps or 100000
    # the credits are easy to compress and nobody judges them; a short source (selftest clip) keeps most of its length
    skip_end = min(max(skip_end, total * 7 // 100), total // 10)
    end_f = max(skip_start + length, total - skip_end)
    specials = []
    if probe and chunks > 1:
        print('  sample: probing %d frames from the movie (darkest/brightest, grain, flat)...' % 200, flush=True)
        dur = total / fps if total and fps else float(cfg["info"].get("duration") or 0)
        try:
            stats = sample_probe(src, dur, 200)
        except Exception:
            stats = []
        specials = sample_special_frames(stats, fps, length, skip_start, end_f)
    n_eq = max(1, chunks - len(specials))
    if n_eq == 1:
        eqs = [skip_start]
    else:
        span = (end_f - length) - skip_start
        if span < 0:
            die('movie too short for %d chunks' % chunks)
        eqs = [skip_start + int(round(j * span / (n_eq - 1))) for j in range(n_eq)]
    items = [(f, 'equal') for f in eqs]
    for f, nm in specials:
        if all(abs(f - e) > length // 2 for e in eqs):
            items.append((f, nm))
    items.sort()
    files, k = [], 0
    for f, nm in items:
        if f + length > total:
            continue
        seg = tdir / ("sample_smoke.mkv" if smoke else "_seg_%02d.mkv" % k)
        print('  sample: cutting chunk %d/%d (%s, frame %d)...' % (k + 1, len(items), nm, f), end="\r", flush=True)
        run([paths.FFMPEG, "-v", "error", "-ss", "%.3f" % (f / fps), "-t", "%.3f" % (length / fps), "-i", str(src),
             "-map", "0:v:0", "-c", "copy", "-avoid_negative_ts", "make_zero", "-y", str(seg)])
        if seg.is_file() and seg.stat().st_size > 0:
            files.append((seg, f, nm)); k += 1
    if not files:
        die("couldn't cut the sample from the source")
    print(" " * 60, end="\r")
    info = []
    for j, (_, f, nm) in enumerate(files, 1):
        info.append('%2d. %-34s frame %7d  (%d:%02d)' % (j, nm, f, int(f / fps) // 60, int(f / fps) % 60))
    (tdir / ("esantion_smoke.txt" if smoke else "esantion.txt")).write_text("\n".join(info) + "\n", encoding="utf-8")
    if smoke:
        return [x[0] for x in files]
    # only now: until here the old sample is still complete
    for old in list(tdir.glob("sample_[0-9]*.mkv")) + list(tdir.glob("el_[0-9]*.hevc")) + [tdir / "sample_src.mkv"]:
        old.unlink(missing_ok=True)
    rows = []
    for j, (seg, f, nm) in enumerate(files, 1):
        part = seg.with_name("sample_%02d.mkv" % j)
        os.replace(seg, part)
        rows.append({"file": part.name, "frame": f, "kind": nm})
    key = hashlib.sha1(json.dumps([length] + [r["frame"] for r in rows]).encode()).hexdigest()[:10]
    atomic_write_text(tdir / SAMPLE_JSON, json.dumps({"key": key, "asked": chunks, "length": length, "frames": length * len(rows),
                                                      "bake": wants_bake(cfg), "items": rows}, indent=1))
    made = [tdir / r["file"] for r in rows]
    print('sample: %d scenes x %d frames = %d frames, %.0f MB' % (
        len(made), length, len(made) * length, sum(p.stat().st_size for p in made) / 1e6))
    sp = [x for x in info if 'equal' not in x]
    for x in sp:
        print("   " + x)
    return made


def source_kbps(cfg, files=()):
    """(kb/s of the source video, where it comes from): the track itself, else the video packets of the sample."""
    try:
        kbps = source_video_kbps(cfg.get("source"))
    except Exception:
        kbps = None
    if kbps:
        return kbps, "track"
    size = seconds = 0
    for path in files:
        r = run([paths.FFPROBE, "-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries",
                 "stream=nb_read_packets", "-of", "csv=p=0", str(path)])
        try:
            seconds += int((r.stdout or "").strip().split(",")[0]) / fps_float(cfg)
            size += Path(path).stat().st_size
        except (ValueError, OSError):
            return None, None
    return (size * 8 / 1000.0 / seconds, "sample") if seconds else (None, None)


class TestProgress:
    """tests/progress.json while film test runs: what is measured, how far the whole run is and the seconds left.

    The time comes from this run: the speed of the encode in progress and how long the finished ones took."""
    VMAF_SHARE = 0.25       # of the encode, until the first VMAF is measured
    EVERY = 2.0

    def __init__(self, tdir, count):
        self.path, self.count, self.index = Path(tdir) / "progress.json", count, 0
        self.t0, self.start, self.written, self.percent = time.time(), time.time(), 0.0, 0.0
        self.kind, self.tag, self.fps, self.encode_s, self.vmaf_s = "sample", "", None, None, None
        self.lock = threading.Lock()
        self._write(None, True)

    def begin(self, kind, tag=""):
        now = time.time()
        if self.kind in ("encode", "vmaf"):
            setattr(self, self.kind + "_s", now - self.start)
        if kind == "encode":
            self.index += 1
            if self.index > self.count:     # one more CRF than planned: the bar goes back rather than stand at 99%
                self.count, self.percent = self.index, 0.0
        self.kind, self.tag, self.start, self.fps = kind, tag, now, None
        self._write(0.0 if kind == "vmaf" else None, True)

    def frames(self, done, total, fps=None):
        spent = time.time() - self.start
        if done and total and spent > 1:
            self.fps = fps
            self._write(done / total, False)

    def _write(self, share, force):
        """share = how much of the current step is done; None = not known yet."""
        with self.lock:
            now = time.time()
            if not force and now - self.written < self.EVERY:
                return
            self.written = now
            spent, encode, vmaf = now - self.start, self.encode_s, self.vmaf_s
            left = None
            if self.kind == "encode":
                here = spent * (1 - share) / share if share else (max(0.0, encode - spent) if encode else None)
                if here is not None:
                    encode = spent + here
                    vmaf = vmaf if vmaf is not None else self.VMAF_SHARE * encode
                    left = here + vmaf
            elif self.kind == "vmaf" and encode:
                vmaf = vmaf if vmaf is not None else self.VMAF_SHARE * encode
                left = max(1.0, vmaf - spent)
            if left is not None:
                left += max(0, self.count - self.index) * (encode + vmaf)
                self.percent = max(self.percent, min(99.0, 100 * (now - self.t0) / (now - self.t0 + left)))
            data = {"kind": self.kind, "tag": self.tag, "index": self.index, "count": self.count,
                    "percent": round(self.percent, 1) if left is not None or self.percent else None,
                    "seconds_left": None if left is None else round(left), "fps": self.fps, "at": round(now)}
            try:
                atomic_write_text(self.path, json.dumps(data))
            except OSError:
                pass        # only information: a file held open by a scanner must not stop a test

    def during(self, work):
        """Run `work` and keep the time current: VMAF reports nothing while it runs."""
        done = threading.Event()

        def tick():
            while not done.wait(self.EVERY):
                self._write(None, True)
        threading.Thread(target=tick, daemon=True).start()
        try:
            return work()
        finally:
            done.set()

    def close(self):
        self.path.unlink(missing_ok=True)


# average slopes per 1 CRF point, for a test with only one value (measured: x265 MC ~12-13%/CRF;
# x264 crfprobe on 5 films 15-22%/CRF; B QP ~0.9-1.0/CRF). With 2+ CRFs the measured points are used.
CRF_SLOPE = {"x265": (-0.125, 0.9), "x264": (-0.17, 1.0)}


def _crf_curve(points, codec):
    """ln(kbps) and B QP are linear in CRF: regression over the points; a single point -> the average slopes from CRF_SLOPE."""
    pts = [(float(c), float(k), float(b)) for c, k, b in points if k and b]
    if not pts:
        return None
    if len({p[0] for p in pts}) >= 2:
        n = len(pts)
        mc = sum(p[0] for p in pts) / n
        sxx = sum((p[0] - mc) ** 2 for p in pts)
        lk = [math.log(p[1]) for p in pts]
        mk = sum(lk) / n
        mb = sum(p[2] for p in pts) / n
        sk = sum((p[0] - mc) * (l - mk) for p, l in zip(pts, lk)) / sxx
        sb = sum((p[0] - mc) * (p[2] - mb) for p in pts) / sxx
        return mc, math.exp(mk), mb, sk, sb
    c0, k0, b0 = pts[0]
    sk, sb = CRF_SLOPE.get(codec, CRF_SLOPE["x265"])
    return c0, k0, b0, sk, sb


def crf_for_ratio(points, codec="x265", target=1.0, kcorr=1.0, qoff=0.0):
    """The CRF where kb/s/1000 / B QP = target. kcorr/qoff = the sample -> whole film correction (from your films)."""
    cv = _crf_curve(points, codec)
    if not cv:
        return None
    c0, k0, b0, sk, sb = cv

    def f(c):
        return kcorr * k0 * math.exp(sk * (c - c0)) / 1000.0 / (b0 + qoff + sb * (c - c0)) - target
    lo, hi = c0 - 8, c0 + 8
    if f(lo) * f(hi) > 0:
        return None
    for _ in range(60):
        mid = (lo + hi) / 2
        if f(lo) * f(mid) <= 0:
            hi = mid
        else:
            lo = mid
    return round((lo + hi) / 2, 1)


def crf_kbps_at(points, codec, crf, kcorr=1.0):
    cv = _crf_curve(points, codec)
    if not cv:
        return None
    c0, k0, b0, sk, sb = cv
    return kcorr * k0 * math.exp(sk * (float(crf) - c0))


def crf_for_kbps(points, codec, kbps, kcorr=1.0):
    """The CRF where the (corrected) bitrate reaches kbps."""
    cv = _crf_curve(points, codec)
    if not cv or not kbps or cv[3] >= 0:
        return None
    c0, k0, b0, sk, sb = cv
    return round(c0 + math.log(float(kbps) / (kcorr * k0)) / sk, 1)


# ---------------------------------------------------------------- calibration: sample -> whole film
def log_settings(text):
    """The picture settings an encoder log was made with, for comparing two logs; None when it has none.

    x264 prints its whole option line; x265 only part of it, so there the settings saved by film test count too."""
    m = re.search(r"\bcabac=\d .*", text)
    if m:
        skip = ("threads", "lookahead_threads", "sliced_threads", "crf", "rc", "zones")
        return tuple(sorted(x for x in m.group(0).split() if "=" in x and x.split("=")[0] not in skip))
    lines = []
    for key in ("Coding QT", "Residual QT", "ME / range", "Lookahead", "References", "AQ"):
        m = re.search(r"x265 \[info\]:\s*(%s.*)" % re.escape(key), text, re.I)
        if m:
            lines.append(re.sub(r"\s+", " ", m.group(1)).strip())
    lines += [re.sub(r"\s+", " ", x).strip() for x in re.findall(r"x265 \[info\]:\s*(tools:.*)", text, re.I)]
    return tuple(lines) or None


def _curve_log(path):
    """(CRF, statistics, settings) of a test log that may enter a CRF curve, else None.

    Not: smoke tests (smoke_*, or a couple of dozen frames), 2-pass tests and unfinished logs."""
    if not path.stem.startswith("crf_"):
        return None
    m = re.match(r"crf_(\d+(?:\.\d+)?)", path.stem)
    st = x265_stats(path) if m else None
    if not st or not st.get("b_qp") or st["frames"] < SMOKE_FRAMES:
        return None
    return float(m.group(1)), st, log_settings(_read_log_window(path))


SMOKE_FRAMES = 60       # a real sample has thousands; film selftest uses 120


def encoded_test_points(d, codec):
    """Test points made with the settings the film was really encoded with (base or variant): [(CRF, kb/s, B QP)]."""
    log = d / ("%s.log" % codec)
    made = _read_log_window(log) if log.is_file() else ""
    want = log_settings(made)
    if not want:
        return []
    encode, saved = _read_json(d / "encode.json"), _read_json(d / "tests" / "settings.json")
    sample = (sample_info(d / "tests") or {}).get("key")
    points = []
    for path in sorted((d / "tests").glob("crf_*.log")):
        item = _curve_log(path)
        if not item or item[2] != want:
            continue
        if other_picture(_read_log_window(path), _log_geometry(made), _log_fps(made)):
            continue        # another crop, size or frame rate: its bitrate says nothing about this encode
        mine = saved.get(path.stem)
        if ((mine or {}).get("sample") or None) != sample:
            continue        # measured on other scenes than the newest tests
        if mine and (any((mine.get(k) or None) != (encode.get(k) or None) for k in ("tune", "preset"))
                     or without_zones(mine.get("extra")) != without_zones(encode.get("extra"))):
            continue
        points.append((item[0], item[1]["kbps"], item[1]["b_qp"]))
    return points


def series_key(cfg):
    """What films of one series have in common: the show of an SxxEyy name, the title before 'Part N', or the
    folder plus the file name with its numbers masked (ep1.mkv, ep2.mkv). Unrelated films get different keys."""
    src = Path(str(cfg.get("source") or ""))
    for text in (str(cfg.get("name") or ""), src.stem):
        m = re.match(r"(?i)(.+?)[. _-]+S\d{1,2}E\d", text)
        if m:
            return "show:" + re.sub(r"[^a-z0-9]+", " ", m.group(1).lower()).strip()
    folder = os.path.normcase(str(src.parent))
    m = re.match(r"(?i)(.+?)[. _-]+(?:part|pt|vol|volume|chapter)[. _-]*(?:\d+|[ivx]+)(?=[. _-]|$)", src.stem)
    if m:
        return "part:%s:%s" % (folder, re.sub(r"[^a-z0-9]+", " ", m.group(1).lower()).strip())
    return "files:%s:%s" % (folder, re.sub(r"\d+", "#", src.stem.lower()))


# kcorr = real kb/s / kb/s predicted by the tests, qoff = real B QP - predicted; low/high = the range of kcorr over
# `films`; scope = 'series', 'codec' or '' (nothing learned yet: no correction)
Calibration = namedtuple("Calibration", "kcorr qoff films low high scope")
NO_CALIBRATION = Calibration(1.0, 0.0, [], 1.0, 1.0, "")


def _median(values):
    v = sorted(values)
    return v[len(v) // 2] if len(v) % 2 else (v[len(v) // 2 - 1] + v[len(v) // 2]) / 2


def _calibration_sample(d, codec):
    """(film.json, kcorr, qoff) of one finished CRF encode, or None when it cannot be compared with its tests."""
    encode = _read_json(d / "encode.json")
    if encode.get("codec", codec) != codec or encode.get("rc") != "crf" or not encode.get("finished"):
        return None
    if encode.get("limit") or encode.get("error") or encode.get("crf") is None:
        return None
    cfg = read_film(d)
    st = x265_stats(d / ("%s.log" % codec))
    frames = int(encode.get("frames") or (cfg.get("info") or {}).get("frames") or 0)
    if cfg.get("codec", "x265") != codec or not st or not st.get("b_qp") or (frames and abs(st["frames"] - frames) > 5):
        return None
    crf = float(encode["crf"])
    points = encoded_test_points(d, codec)      # all of them: the correction is for the curve film test shows
    curve = _crf_curve(points, codec)
    if not curve or not min(q[0] for q in points) - 1.5 <= crf <= max(q[0] for q in points) + 1.5:
        return None
    c0, k0, b0, sk, sb = curve
    return cfg, st["kbps"] / (k0 * math.exp(sk * (crf - c0))), st["b_qp"] - (b0 + sb * (crf - c0))


def crf_calibration(codec, cfg=None, d=None):
    """How far the sample is from the whole film, learned from finished encodes of this codec -> Calibration.

    Each film is compared at the CRF that was encoded, with the test points of the settings that were encoded.
    Finished films of the same series come first; without any, all films with the same codec and bake."""
    found = []
    for j in paths.WORKROOT.glob("*/tests"):
        try:
            sample = None if d is not None and j.parent == Path(d) else _calibration_sample(j.parent, codec)
        except Exception:
            continue
        if sample and (cfg is None or wants_bake(sample[0]) == wants_bake(cfg)):
            found.append((j.parent.name,) + sample)
    if not found:
        return NO_CALIBRATION
    key = series_key(cfg) if cfg else None
    same = [x for x in found if key and series_key(x[1]) == key]
    use = same or found
    ks = [x[2] for x in use]
    return Calibration(_median(ks), _median([x[3] for x in use]), sorted(x[0] for x in use), min(ks), max(ks),
                       "series" if same else "codec")


# ---------------------------------------------------------------- film test auto
def saved_recommendation(d):
    """The CRF a film's tests recommended, or None (computed from its points for tests made before it was saved)."""
    j = _read_json(d / "tests" / "crf_points.json")
    if j.get("recommended") is not None:
        return float(j["recommended"])
    points = [q for q in j.get("points") or []]
    return recommend_crf(points, j.get("codec") or "x265", j.get("src_kbps"), NO_CALIBRATION)[0] if points else None


def recommend_crf(points, codec, src_kbps, cal):
    """(recommended CRF or None, CRF of the 75%-of-source limit or None)."""
    est = crf_for_ratio(points, codec, kcorr=cal.kcorr, qoff=cal.qoff)
    cap = crf_for_kbps(points, codec, 0.75 * src_kbps, cal.kcorr) if src_kbps else None
    if est is None:
        return None, cap
    return round(max(est, cap) if cap is not None else est, 1), cap


def rate_choice(points, codec, src_kbps, cal):
    """What the tests say, for crf_points.json: {recommended, ratio_crf, limited}.

    ratio_crf is the CRF with enough bits (ratio 1.0). limited: it needs more than 75% of the source bitrate, so the
    recommendation is a higher CRF with fewer bits: the source does not compress well."""
    rec, _cap = recommend_crf(points, codec, src_kbps, cal)
    ratio = crf_for_ratio(points, codec, kcorr=cal.kcorr, qoff=cal.qoff) if rec is not None else None
    return {"recommended": rec, "ratio_crf": ratio, "limited": bool(rec is not None and rec - ratio > 0.15)}


def limit_note(choice, kbps_at, src_kbps):
    """One sentence for a recommendation that the 75% limit decided; None otherwise."""
    if not choice["limited"] or not src_kbps:
        return None
    return ("this source does not compress well: CRF %s stays under 75%% of its bitrate but has few bits; enough bits "
            "(ratio 1.0) needs CRF %s, ~%.0f kb/s = %.0f%% of the source") % (
        num(choice["recommended"]), num(choice["ratio_crf"]), kbps_at(choice["ratio_crf"]),
        100 * kbps_at(choice["ratio_crf"]) / src_kbps)


def expected_crf(cfg, d):
    """(where to start testing, why): the same series, else the median of the last ten recommendations for this
    codec and tier, else the CRF in film.json."""
    key, series, recent = series_key(cfg), [], []
    for tests in paths.WORKROOT.glob("*/tests/crf_points.json"):
        other = tests.parent.parent
        if other == Path(d):
            continue
        try:
            oc = read_film(other)
            if (oc.get("codec"), film_tier(oc), wants_bake(oc)) != (cfg.get("codec"), film_tier(cfg), wants_bake(cfg)):
                continue
            rec = saved_recommendation(other)
            if rec is None:
                continue
            recent.append((tests.stat().st_mtime, rec))
            if series_key(oc) == key:
                series.append(rec)
        except Exception:
            continue
    if series:
        return _median(series), "%d film%s of the same series" % (len(series), "" if len(series) == 1 else "s")
    if recent:
        last = [r for _at, r in sorted(recent)[-10:]]
        return _median(last), "the last %d %s recommendation%s" % (len(last), cfg.get("codec"), "" if len(last) == 1 else "s")
    return float((cfg.get("video") or {}).get("crf") or 19), "film.json"


def next_auto_crf(tested, recommended):
    """The next CRF film test auto should measure, or None when the answer is good enough.

    The second one is the estimate itself, at least half a CRF away so the slope is measured too. A third one only
    if the recommendation is still more than 0.3 from everything measured."""
    if recommended is None or len(tested) >= 3:
        return None
    if len(tested) == 1:
        step = recommended - tested[0]
        target = tested[0] + math.copysign(0.5, step) if abs(step) < 0.5 else recommended
    elif min(abs(recommended - c) for c in tested) > 0.3 + 1e-6:
        target = recommended
    else:
        return None
    target = round(min(28.0, max(10.0, target)), 1)
    return target if target not in tested else None


PLAN_TESTE = '---- tests (film test) ----'


def _variants_note(tdir, tag, ch):
    """tests/variants.json: {tag: [changes from film.json]}; [] = the test is exactly the film's setting."""
    pj = Path(tdir) / "variants.json"
    try:
        m = json.loads(pj.read_text(encoding="utf-8")) if pj.is_file() else {}
    except Exception:
        m = {}
    m[tag] = list(ch or [])
    atomic_write_text(pj, json.dumps(m, indent=1, ensure_ascii=False))


# video fields that change the picture the tests encode. The dirty lines are left out: they touch a few rows only, and
# the bake has its own sample key.
_PICTURE = ("crop", "width", "height", "resize", "dither", "hdr", "dv")
_FILTERS = ("imports", "plugins", "pre", "post", "dirty_top", "dirty_bottom", "deinterlace")


def picture_of(cfg):
    """What the picture of a test was made with, without empty values, as film.json stores it."""
    v = cfg.get("video") or {}
    f = v.get("filters") or {}
    return dict({k: v[k] for k in _PICTURE if v.get(k)}, **{k: f[k] for k in _FILTERS if f.get(k)})


def _settings_note(tdir, tag, cfg, preset, sample=None):
    """tests/settings.json: the settings and picture each test was made with. The calibration compares them with
    encode.json, the test table with film.json."""
    pj = Path(tdir) / "settings.json"
    m = _read_json(pj)
    m[tag] = {"tune": film_tune(cfg), "extra": cfg["video"].get("x265_extra") or "", "preset": preset, "picture": picture_of(cfg)}
    if sample:
        m[tag]["sample"] = sample
    atomic_write_text(pj, json.dumps(m, indent=1, ensure_ascii=False))


def _log_geometry(text):
    """(w, h) from the top of the log: 'vpy  [INFO]: 1920x1080 ...' (VapourSynth), x264 'raw ...', x265 'yuv ...'."""
    m = re.search(r"^(?:vpy|raw|yuv|y4m)\s+\[INFO\]:\s*(\d+)x(\d+)", text, re.M | re.I)
    return (int(m.group(1)), int(m.group(2))) if m else None


def _log_fps(text):
    """The frame rate the frame server gave the encoder: x264 '@ 30000/1001 fps', x265 'fps 24/1'."""
    m = (re.search(r"@\s*(\d+(?:\.\d+)?)\s*/\s*(\d+(?:\.\d+)?)\s+fps\b", text, re.I)
         or re.search(r"\bfps\s+(\d+(?:\.\d+)?)\s*/\s*(\d+(?:\.\d+)?)\b", text, re.I))
    if not m or float(m.group(2)) == 0:
        return None
    return float(m.group(1)) / float(m.group(2))


def same_size(a, b):
    """Sizes whose tests can stand for each other: a crop corrected by a few lines does not change the bitrate."""
    return abs(a[0] * a[1] / (b[0] * b[1]) - 1) <= 0.01


def other_picture(text, size, fps):
    """Was this log made at another size, or another frame rate? What a log does not say does not count.

    24 vs 23.976 in an old log is rounding; deinterlace changes the rate by 20-50%."""
    its_size, its_fps = _log_geometry(text), _log_fps(text)
    return (bool(its_size and size and all(size) and not same_size(its_size, size))
            or bool(its_fps and fps and abs(its_fps - fps) > max(0.05, fps * 0.01)))


def _is_base_test(stem, manifest):
    """A test goes into the CRF curve only if it has the film.json settings: crf_19 or a variant without changes."""
    if stem in manifest:
        return not manifest[stem]
    rest = re.sub(r"^(?:crf|abr)_[\d.]+", "", stem)
    return rest in ("", "_base")


def _save_points(tdir, codec, points, **fields):
    """tests/crf_points.json: the measured base points and what they recommend. The verifier copies `recommended`
    into _releases.csv; film test auto starts from it for the next film."""
    pj = tdir / "crf_points.json"
    data = {k: v for k, v in _read_json(pj).items() if k in ("src_kbps", "src_from", "geometry", "calibration")}
    data.update(codec=codec, date=datetime.now().strftime("%Y-%m-%d"),
                points=[[c, round(k, 2), round(b, 2)] for c, k, b in sorted(set(points))])
    data.update(fields)
    data.setdefault("src_kbps", 0)
    atomic_write_text(pj, json.dumps(data, indent=1))


def bframes_distribution(text):
    """x264's last consecutive B-frames histogram -> {limit, hit, buckets}; None when the log has none.

    There are limit+1 buckets (0..limit B-frames in a row). hit is the last bucket: the share of runs that
    reached the bframes limit. It is worth raising bframes when that share is above about 5%."""
    found = re.findall(r"consecutive B-frames:\s*([^\r\n]+)", text or "", re.I)
    if not found:
        return None
    tokens = found[-1].strip().split()
    if len(tokens) < 2 or any(not re.fullmatch(r"\d+(?:\.\d+)?%", token) for token in tokens):
        return None
    buckets = [float(token[:-1]) for token in tokens]
    return {"limit": len(buckets) - 1, "hit": buckets[-1], "buckets": buckets}


def _setting_text(value):
    if value is None or value == "":
        return "(none)"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def picture_changes(saved, cfg):
    """Differences between the picture of a test and the one of the film now; [] when the test did not save it."""
    was = saved.get("picture") if isinstance(saved, dict) else None
    if not isinstance(was, dict):
        return []
    now = json.loads(json.dumps(picture_of(cfg)))
    if all(x.get(k) for x in (was, now) for k in ("width", "height")) and same_size((was["width"], was["height"]), (now["width"], now["height"])):
        was = dict(was, **{k: now.get(k) for k in ("crop", "width", "height")})

    def text(value):
        return ("(none)" if value is None else ",".join(map(str, value)) if isinstance(value, list) else
                value.get("method", "on") if isinstance(value, dict) else str(value))
    return ["%s %s -> %s" % (k, text(was.get(k)), text(now.get(k))) for k in sorted(set(was) | set(now)) if was.get(k) != now.get(k)]


def test_settings_changes(saved, cfg):
    """Human-readable differences between a test's saved settings and the film.json settings now."""
    if not isinstance(saved, dict):
        return []
    v = cfg.get("video") or {}
    now_tune = film_tune(cfg)
    old_tune = saved.get("tune") if isinstance(saved.get("tune"), dict) else {}
    out = []
    for key in sorted(set(old_tune) | set(now_tune)):
        was, now = old_tune.get(key), now_tune.get(key)
        if was != now:
            out.append("%s %s -> %s" % (key, _setting_text(was), _setting_text(now)))
    if "extra" in saved:
        was, now = without_zones(str(saved.get("extra") or "")), without_zones(str(v.get("x265_extra") or ""))
        if was != now:
            out.append("extra %s -> %s" % (_setting_text(was), _setting_text(now)))
    if "preset" in saved:
        was, now = str(saved.get("preset") or ""), str(v.get("preset") or "")
        if was != now:
            out.append("preset %s -> %s" % (_setting_text(was), _setting_text(now)))
    return out


def test_summary(cfg, d, show=True):
    """Table of the tests from tests\\*.log (+ VMAF): CRF, kb/s, QP I/P/B, ratio, VMAF.
    Writes tests\\rezultate.txt and the tests section of plan.txt (replaced on every run).
    Plus the target for the final encode: the B QP / kb/s to expect in x264.log at the CRF from film.json."""
    tdir = d / "tests"
    codec = cfg.get("codec", "x265")
    v = cfg.get("video") or {}
    geom = (int(v.get("width") or 0), int(v.get("height") or 0))
    try:
        manifest = json.loads((tdir / "variants.json").read_text(encoding="utf-8")) if (tdir / "variants.json").is_file() else {}
    except Exception:
        manifest = {}
    rows, pts, stale, fps_stale, elsewhere, settings_stale = [], [], [], [], [], []
    current_fps = output_fps_float(cfg)
    checks = {}
    made_with, sample = _read_json(tdir / "settings.json"), (sample_info(tdir) or {}).get("key")
    for lg in tdir.glob("*.log"):
        if lg.name.endswith(".pass1.log") or lg.name.startswith("smoke_"):
            continue
        st = x265_stats(lg)
        if not st or st["frames"] < SMOKE_FRAMES:
            continue
        t = lg.read_text(encoding="utf-8", errors="replace")
        qp = dict((k, float(q)) for k, q in re.findall(r"frame ([IPB]):\s*[\d,]+,?\s+Avg QP:\s*([\d.]+)", t))
        m = re.search(r"\bcrf=([\d.]+)", t) or re.search(r"(?:crf|abr)_([\d.]+)", lg.stem)
        crf = float(m.group(1)) if m and "crf" in lg.stem else None
        lg_geom = _log_geometry(t)
        other = bool(lg_geom and all(geom) and not same_size(lg_geom, geom))
        lg_fps = _log_fps(t)
        # 24 vs 23.976 in an old log is rounding; deinterlace changes the rate by 20-50%.
        rate_stale = bool(lg_fps and current_fps and abs(lg_fps - current_fps) > max(0.05, current_fps * 0.01))
        vm = {}
        vj = lg.with_suffix(".vmaf.json")
        if vj.is_file():
            try:
                vm = json.loads(vj.read_text(encoding="utf-8"))
            except Exception:
                vm = {}
        base = _is_base_test(lg.stem, manifest)
        made = made_with.get(lg.stem) or {}
        moved = (made.get("sample") or None) != sample
        differs = test_settings_changes(made, cfg) if made else []
        if made and all(k in made for k in ("tune", "extra", "preset")) and not differs:
            base = True         # a variant whose settings the film has now is a test of the film
        # A variant differs on purpose. Only a base test (the film's own settings) can be outdated as a whole; another
        # crop or filter makes every test outdated.
        changed = (differs if base else []) + picture_changes(made, cfg)
        bframes = bframes_distribution(t) if codec == "x264" else None
        check = {}
        if bframes:
            check["bframes"] = bframes
        if changed:
            check["settings_changed"] = changed
            settings_stale.append((lg.stem, changed))
        if check:
            checks[lg.stem] = check
        stale_row = other or rate_stale or moved or bool(changed)
        rows.append((lg.stem, crf, st, qp, vm, stale_row, base))
        if other:
            stale.append((lg.stem, lg_geom))
        if rate_stale:
            fps_stale.append((lg.stem, lg_fps))
        elif moved:
            elsewhere.append(lg.stem)
        elif not changed and not other and crf is not None and st.get("b_qp") and base:
            pts.append((crf, st["kbps"], st["b_qp"]))
    if not rows:
        if show:
            print('no tests found in %s (run film test)' % tdir)
        return None
    atomic_write_text(tdir / "checks.json", json.dumps(
        {"version": 1, "codec": codec, "tests": checks}, indent=1, ensure_ascii=False) + "\n")
    rows.sort(key=lambda r: (r[1] is None, r[1] or 0, r[0]))
    out = ["%-22s %9s %6s %6s %6s %8s %7s %7s" % ("test", "kb/s", "QP I", "QP P", "QP B", 'ratio', "VMAF", '5% low')]
    for stem, crf, st, qp, vm, other, base in rows:
        bq = qp.get("B")
        ratio = (st["kbps"] / 1000.0 / bq) if bq else None
        mark = " x" if other else ("" if base or crf is None else " *")
        out.append("%-22s %9.0f %6s %6s %6s %8s %7s %7s" % (
            stem + mark, st["kbps"], *["%.2f" % qp[k] if k in qp else "-" for k in "IPB"],
            ("%.2f" % ratio) if ratio else "-",
            ("%.2f" % vm["mean"]) if vm.get("mean") is not None else "-",
            ("%.2f" % vm["p5"]) if vm.get("p5") is not None else "-"))
    if stale:
        out.append(' x = different resolution than the current movie (%dx%d), ignored for recommendation: %s' % (
            geom[0], geom[1], ", ".join("%s %dx%d" % (s, g[0], g[1]) for s, g in sorted(stale))))
        out.append('     (redo them with film test after changing crop / width; you can delete the old ones)')
    if fps_stale:
        out.append(' x = different frame rate than the current video pipeline (%.3f fps now), ignored for recommendation: %s'
                   % (current_fps, ", ".join("%s %.3f" % (s, f) for s, f in sorted(fps_stale))))
        out.append('     rerun film test after changing deinterlacing or the frame rate; old results cannot be compared')
    if elsewhere:
        out.append(' x = measured on other scenes than the newest tests, or without the FEL bake, ignored for recommendation: %s'
                   % ", ".join(sorted(elsewhere)))
    if settings_stale:
        out.append(' x = made with other settings than film.json now, ignored for recommendation: %s' % ", ".join(
            "%s [%s]" % (stem, "; ".join(changed)) for stem, changed in sorted(settings_stale)))
        out.append('     rerun film test to measure the current tune / preset / extra flags')
    if any((not r[6]) and r[1] is not None and not r[5] for r in rows):
        out.append(" * = variant with different settings than film.json: doesn't enter the CRF curve")
    tinta = []
    rec, choice = None, {"recommended": None, "ratio_crf": None, "limited": False}
    if film_rc(cfg)[0] == "crf" and len({p[0] for p in pts}) >= 1:
        cv = _crf_curve(pts, codec)
        if cv:
            c0, k0, b0, sk, sb = cv
            cal = crf_calibration(codec, cfg, d)
            kcorr, qoff = cal.kcorr, cal.qoff

            def at(c):
                kb = kcorr * k0 * math.exp(sk * (c - c0))
                bq = b0 + qoff + sb * (c - c0)
                return kb, bq, kb / 1000.0 / bq

            src_kbps, src_from = source_kbps(cfg)
            if not src_kbps:        # the source is offline: only a number that was read from it
                saved = _read_json(tdir / "crf_points.json")
                src_kbps, src_from = (saved.get("src_kbps"), saved["src_from"]) if saved.get("src_from") else (None, None)
            choice = rate_choice(pts, codec, src_kbps, cal)
            rec = choice["recommended"]
            cur = float(v["crf"]) if v.get("crf") else None
            ncrf = len({p[0] for p in pts})
            tinta.append('WHICH CRF TO USE:')
            if rec is not None:
                kb, bq, r = at(rec)
                tinta.append('  recommended by tests : CRF %-5s -> for the full film ~%.0f kb/s, QP B ~%.1f, ratio ~%.2f' % (num(rec), kb, bq, r))
                if cal.films:
                    tinta.append('  range over %d finished %s: ~%.0f to ~%.0f kb/s' % (
                        len(cal.films), "film(s) of this series" if cal.scope == "series" else codec + " film(s)",
                        kb / kcorr * cal.low, kb / kcorr * cal.high))
                note = limit_note(choice, lambda c: at(c)[0], src_kbps)
                if note:
                    tinta.append('  ' + note)
                step = kb * (1 - math.exp(sk * 0.1))
                tinta.append('  step: 0.1 CRF = ~%.0f kb/s here (from %s)' % (
                    step, ('%d measured CRFs: %s' % (ncrf, ", ".join(num(c) for c in sorted({p[0] for p in pts}))))
                    if ncrf >= 2 else 'single CRF + average slope %s; test 2 CRFs for accuracy' % codec))
            if cur is not None:
                kb, bq, r = at(cur)
                tinta.append('  currently in film.json: CRF %-5s -> for the full film ~%.0f kb/s, QP B ~%.1f, ratio ~%.2f' % (num(cur), kb, bq, r))
                if rec is not None and abs(cur - rec) >= 0.25:
                    tinta.append('  -> film encode --crf %s  (or change "crf" in film.json)' % num(rec))
            tinta.append("")
            tinta.append("AFTER ENCODE check the 'frame B: ... Avg QP:' line in <film>\\%s.log - it should come out close to the B QP of the CRF used." % codec)
            tinta.append('ratio = kb/s / 1000 / QP B: a number to compare films by. The CRF above is where to start; the eye decides.')
    if (settings_stale or fps_stale or stale) and not pts:
        tinta = ["WHICH CRF TO USE:",
                 "  no current recommendation: the base tests were made with other settings, another picture or a different frame rate.",
                 "  rerun film test to measure the current video pipeline / settings."]
    if pts:
        known = {"src_kbps": round(src_kbps), "src_from": src_from} if rec is not None and src_kbps else {}
        _save_points(tdir, codec, pts, geometry="%dx%d" % geom, **choice, **known)
    elif settings_stale or fps_stale or stale or (tdir / "crf_points.json").is_file():
        _save_points(tdir, codec, [], geometry="%dx%d" % geom, **choice)
    sect = [PLAN_TESTE, '(from tests\\*.log; QP B = the one to go by, B-frames are ~80% of the movie)'] + out + [""] + tinta
    atomic_write_text(tdir / "rezultate.txt", "\n".join(sect) + "\n")
    pp = d / "plan.txt"
    if pp.is_file():
        old = pp.read_text(encoding="utf-8", errors="replace")
        base = old.split(PLAN_TESTE)[0].rstrip("\n")
        atomic_write_text(pp, base + "\n\n" + "\n".join(sect) + "\n")
    if show:
        print("\n" + "\n".join(sect))
        print('(saved in tests\\rezultate.txt and in plan.txt)')
    return sect


def cmd_teste(a):
    cfg, d = load_film(a.dir)
    test_summary(cfg, d)


def cmd_test(a, quick=None):
    """quick: what `film test --quick` runs instead of the CRF tests (engine/quick.py)."""
    cfg, d = load_film(a.dir)
    codec = cfg.get("codec", "x265")
    if codec not in ("x265", "x264"):
        die('unknown codec in film.json: %s' % codec)
    tdir = d / "tests"
    tdir.mkdir(parents=True, exist_ok=True)
    print("codec: %s | tier: %s | tune: %s" % (codec, film_tier(cfg), tune_str(cfg)))
    tkeys = default_tune(codec, film_tier(cfg))

    def _parse_kv(k, val):
        if k == "extra":
            return ("extra", val)
        if k not in tkeys:
            die('--variant/--tune: unknown key %s (keys: %s, extra)' % (k, ", ".join(tkeys)))
        if isinstance(tkeys[k], str):          # x264 psy-rd "1.0:0.15"
            return (k, val)
        try:
            return (k, int(float(val)) if isinstance(tkeys[k], int) else float(val))
        except ValueError:
            die('numeric value for %s: %s' % (k, val))

    def _apply(vc, items):
        ch = []
        for kv in items:
            if "=" not in kv:
                die('write key=val (e.g. aq-strength=0.85) or extra=--deblock -4:-4')
            k, val = kv.split("=", 1)
            kk, vv = _parse_kv(k.strip(), val.strip())
            if kk == "extra":
                vc["video"]["x265_extra"] = ((vc["video"].get("x265_extra") or "") + " " + vv).strip()
                ch.append("extra=" + vv)
            else:
                vc["video"].setdefault("tune", {})[kk] = vv
                ch.append("%s=%s" % (kk, vv if isinstance(vv, str) else num(vv)))
        return ch

    global_assign = []
    for item in (a.tune or []):
        global_assign += str(item).replace(",", " ").split()
    if a.extra:
        global_assign.append("extra=" + a.extra)

    # --variant "NAME[:key=val;key=val;extra=--flag]" repeated = 2-3 variants at once, at every CRF in the list;
    # they apply over film.json only for this run (not saved)
    specs = []
    if getattr(a, "variant", None):
        seen = set()
        for vs_ in a.variant:
            nm, _, rest = vs_.partition(":")
            nm = nm.strip()
            if not nm:
                die('--variant: give a name (e.g. --variant "aq085:aq-strength=0.85")')
            nm = re.sub(r"[^A-Za-z0-9.-]+", "_", nm)
            if nm in seen:
                die('--variant: duplicate name: %s' % nm)
            seen.add(nm)
            specs.append((nm, global_assign + [x.strip() for x in rest.split(";") if x.strip()]))
    else:
        nm = getattr(a, "tag", None)
        nm = re.sub(r"[^A-Za-z0-9.-]+", "_", nm.strip()) if nm else None
        specs.append((nm, global_assign))

    runs = []
    for nm, items in specs:
        vc = json.loads(json.dumps(cfg))   # copy: the test overrides are not saved to film.json
        ch = _apply(vc, items)
        runs.append((nm, vc, ch))
    if any(ch for _, _, ch in runs):
        for nm, vc, ch in runs:
            print('variant %-10s %-44s | tune: %s' % (nm or "-", ", ".join(ch) if ch else '(as in film.json)', tune_str(vc)))
        print('(test overrides are not saved to film.json)')

    if any("--zones" in (vc["video"].get("x265_extra") or "") for _, vc, _ in runs):
        print("zones: left out of the tests, their frame numbers are those of the film")
        for _, vc, _ in runs:
            vc["video"]["x265_extra"] = without_zones(vc["video"].get("x265_extra"))
    if script_edited(d / "video.vpy"):
        print("WARNING: video.vpy was changed by hand. The encode uses it, the tests do not: put the lines in film.json -> "
              "video.filters pre / post, so both have them")
    if quick:
        quick(a, cfg, d, runs)
        return

    chunks, length, skip_start, preset = a.chunks, a.len, a.skip_start, (a.preset or cfg["video"]["preset"])
    if a.smoke:
        chunks, length, skip_start, preset = 1, 24, 240, "ultrafast"
    asked = str(a.crf or a.crfs or num(cfg["video"]["crf"])).strip().lower()
    # auto measures two or three CRFs
    expected = 1 if a.abr else 3 if asked == "auto" else len([x for x in asked.split(",") if x.strip()])
    progress = None if a.smoke else TestProgress(tdir, max(1, expected) * len(runs))
    try:
        _run_tests(a, cfg, d, tdir, codec, runs, asked, chunks, length, skip_start, preset, progress)
    finally:
        if progress:
            progress.close()


def _run_tests(a, cfg, d, tdir, codec, runs, asked, chunks, length, skip_start, preset, progress):
    """The part of film test that measures; cmd_test has read the arguments."""
    sample = make_sample(cfg, tdir, chunks=chunks, length=length, skip_start=skip_start, force=a.resample,
                         smoke=a.smoke, probe=not (a.smoke or getattr(a, "no_probe", False)))
    sample_key = None if a.smoke else (sample_info(tdir) or {}).get("key")
    baked = not a.smoke and bool((sample_info(tdir) or {}).get("baked"))
    if baked:
        print("sample: FEL bake (BL + EL, %s), like the final encode" % ("MapDolbyVision" if bake_method() == "map" else "felbaker"))
    elif wants_bake(cfg) and not a.smoke:
        print("sample: base layer only, so it stays comparable with the earlier tests; a new sample (--resample) is baked")
    (tdir / "sample.vpy").write_text(sample_vpy(cfg, tdir, sample), encoding="utf-8")

    clip = clip_info(tdir / "sample.vpy")
    if clip.get("error"):
        die("tests\\sample.vpy does not run: %s" % clip["error"])
    test_frames = clip["frames"]
    auto = asked == "auto"
    if auto and not a.smoke:
        start, why = expected_crf(cfg, d)
        crfs = [num(round(min(28.0, max(10.0, start)) * 2) / 2)]
        print("auto: starting at CRF %s (%s); then the estimate, and a third CRF only if needed" % (crfs[0], why))
    else:
        crfs = [num(cfg["video"]["crf"])] if auto else [x.strip() for x in asked.split(",") if x.strip()]
    made = []
    fpsd = fps_float(cfg)
    primaries, transfer = ("9", "16") if codec == "x265" and is_hdr(cfg) else ("1", "1")
    col = ["--color-primaries", "0:" + primaries, "--color-transfer-characteristics", "0:" + transfer,
           "--color-matrix-coefficients", "0:" + primaries]
    ext = ".264" if codec == "x264" else ".hevc"

    _no_metric = bool(a.smoke or getattr(a, "no_metric", False))
    ssim_res = {}
    failed = []

    def _one(tag, vc, rcs, crf_v, ch):
        if a.smoke:
            tag = "smoke_" + tag        # 24 frames at ultrafast must never look like a real test
        else:
            _variants_note(tdir, tag, ch)
            _settings_note(tdir, tag, vc, preset, sample_key)
            progress.begin("encode", tag)
        es = tdir / (tag + ext)
        mkv = tdir / (tag + ".mkv")
        log = tdir / (tag + ".log")
        print("=== %s (%s, %s)%s" % (tag, rc_str(rcs), preset, ("  | tune: " + tune_str(vc)) if ch else ""))
        if not encode_rc(vc, tdir / "sample.vpy", es, log, crf_v, preset, rcs, total=test_frames, label=tag,
                         chromaloc=clip.get("chromaloc"), on_progress=progress.frames if progress else None):
            failed.append(tag)
            return None
        st = x265_stats(log)
        print_stats(st)
        if es.is_file():
            run([paths.MKVMERGE, "-q", "-o", str(mkv), "--default-duration", mkv_fps(cfg, fpsd)] + col + [str(es)])
            es.unlink(missing_ok=True)
            made.append(mkv)
            if not _no_metric:
                print('   VMAF on %d frames: filtered source vs variant...' % test_frames, flush=True)
                progress.begin("vmaf", tag)
                sc = progress.during(lambda: metric_score(tdir / "sample.vpy", mkv, tdir / (tag + ".vmaf.json")))
                print(metric_line(sc))
                if "error" not in sc:
                    ssim_res[tag] = sc
        return st

    abr = getattr(a, "abr", None)
    if not abr and not (a.crf or a.crfs) and film_rc(cfg)[0] == "2pass" and not a.smoke:
        # Compact: the final encode is 2-pass at a fixed bitrate, so the tests (variants) also run at the same
        # bitrate - with CRF every variant would spend different bits and the comparison would not be fair
        abr = str(int(film_rc(cfg)[1]))
        print('compact tier: tests at %s kb/s 2-pass, like the final encode (film test 19,20 = CRF probes)' % abr)
    if abr:
        # fair A/B: all variants at the SAME bitrate (2-pass); only the setting differs, not the bits spent
        if abr == "auto":
            nm0, vc0, ch0 = runs[0]
            base_tag = "crf_%s%s" % (crfs[0], ("_" + nm0) if nm0 else "")
            st0 = x265_stats(tdir / (base_tag + ".log")) if (tdir / (base_tag + ".log")).is_file() else None
            if not st0:
                print('abr: measuring the base variant bitrate at CRF %s first' % crfs[0])
                st0 = _one(base_tag, vc0, ("crf", float(crfs[0])), crfs[0], ch0)
            if not st0:
                die("abr: couldn't measure the base bitrate")
            kb = int(round(st0["kbps"]))
            print('abr: target = %d kb/s (= %s at CRF %s)' % (kb, nm0 or 'base', crfs[0]))
        else:
            kb = int(float(abr))
        res = []
        for vname, vc, ch in runs:
            tag = "abr_%d%s" % (kb, ("_" + vname) if vname else "")
            st = _one(tag, vc, ("2pass", kb), crfs[0], ch)
            if st:
                res.append((vname or "-", st))
        if res:
            print('\nA/B at %d kb/s (2-pass): quality differences come only from the settings' % kb)
            for vname, st in res:
                print("   %-12s %6.0f kb/s  Avg QP %s  B QP %s" % (vname, st["kbps"], num(round(st.get("avg_qp") or 0, 2)),
                                                                   num(round(st.get("b_qp") or 0, 2))))
            print('   (lower Avg QP at the same bitrate = encoder did more with the same bits; your eyes decide)')
    else:
        src_kbps, src_from = (None, None) if a.smoke else source_kbps(cfg, sample)
        cal = crf_calibration(codec, cfg, d) if not a.smoke else NO_CALIBRATION
        per_variant = {}
        base_nm, _bvc, base_ch = runs[0]

        def _measure(crf):
            for vname, vc, ch in runs:
                st = _one("crf_%s%s" % (crf, ("_" + vname) if vname else ""), vc, ("crf", float(crf)), crf, ch)
                if st and st.get("b_qp"):
                    per_variant.setdefault(vname, []).append((float(crf), st["kbps"], st["b_qp"]))

        def _tested(vname):
            return sorted({p[0] for p in per_variant.get(vname) or []})

        todo = list(crfs)
        while todo:
            _measure(todo.pop(0))
            if auto and not a.smoke and not failed:
                more = next_auto_crf(_tested(base_nm), recommend_crf(per_variant.get(base_nm) or [], codec, src_kbps, cal)[0])
                if more is not None:
                    print("\nauto: measuring CRF %s next" % num(more))
                    todo.append(num(more))
        if per_variant.get(base_nm) and not a.smoke:
            rec, cap = recommend_crf(per_variant[base_nm], codec, src_kbps, cal)
            tested = _tested(base_nm)
            # the answer is outside the tested CRFs: measure it instead of guessing
            if not auto and rec is not None and len(runs) == 1 and (rec < tested[0] - 0.25 or rec > tested[-1] + 0.25):
                third = min(28.0, max(10.0, round(rec * 2) / 2))
                if third not in tested:
                    print('\nrecommendation (%.1f) falls outside the tested CRFs: also measuring CRF %s' % (rec, num(third)))
                    _measure(num(third))
                    rec, cap = recommend_crf(per_variant[base_nm], codec, src_kbps, cal)
            if not base_ch:
                _save_points(tdir, codec, per_variant[base_nm], src_kbps=round(src_kbps or 0), src_from=src_from,
                             **rate_choice(per_variant[base_nm], codec, src_kbps, cal),
                             calibration={"kcorr": round(cal.kcorr, 4), "qoff": round(cal.qoff, 2), "low": round(cal.low, 4),
                                          "high": round(cal.high, 4), "scope": cal.scope, "films": cal.films})
        for vname, pts in per_variant.items():
            if a.smoke:
                continue
            rec, cap = recommend_crf(pts, codec, src_kbps, cal)
            if rec is None:
                print("CRF%s: can't find ratio 1.0 within +-8 of the tested CRFs; test other values" % (
                    (" [%s]" % vname) if vname else ""))
                continue
            r = round(rec * 2) / 2
            print('\nRecommendation%s: CRF %.1f (~%.0f kb/s for the full film). Test CRF %s, %s, %s in VSView.' % (
                (" [%s]" % vname) if vname else "", rec, crf_kbps_at(pts, codec, rec, cal.kcorr) or 0,
                num(r - 0.5), num(r), num(r + 0.5)))
            note = limit_note(rate_choice(pts, codec, src_kbps, cal), lambda c: crf_kbps_at(pts, codec, c, cal.kcorr), src_kbps)
            if note:
                print('   ' + note)
            print('   from %s' % ("%d measured CRFs" % len({p[0] for p in pts}) if len({p[0] for p in pts}) >= 2
                                else 'single CRF + average slope %s (test 2-3 CRFs for accuracy)' % codec))
        if per_variant and not a.smoke:
            if cal.films:
                print('   sample -> full movie correction from %d %s%s: bitrate x%.2f (from x%.2f to x%.2f), B QP %+.2f' % (
                    len(cal.films), 'finished movie' if len(cal.films) == 1 else 'finished movies',
                    " of the same series" if cal.scope == "series" else "", cal.kcorr, cal.low, cal.high, cal.qoff))
            else:
                print('   no correction yet: learned from finished %s movies (CRF test + full CRF encode with the same settings)' % codec)
            print('(the CRF is a starting point: compare via %s)' % (
                "tests\\compare.bat" if paths.IS_WINDOWS else "film view tests/compare_files.vpy"))
    if ssim_res:
        print('\nVMAF (on the whole sample; 0-100, higher = closer to source; libvmaf):')
        for tag in sorted(ssim_res):
            sc = ssim_res[tag]
            print('   %-18s average %6.2f | median %6.2f | 5%% low %6.2f | min %6.2f | worst: %s' % (
                tag, sc["mean"], sc["median"], sc["p5"], sc["min"], ", ".join(str(i) for i, _ in sc["worst"][:6])))
        print('   (5% low / min = frames where the encoder gave up; jump to the frame number in the sample in VSView)')
    if made:
        # manifest for compare_files.vpy: all crf_*/abr_*.mkv from tests
        def _crfkey(p):
            m = re.search(r"(?:crf|abr)_([\d.]+)", p.stem)
            return (p.stem.startswith("abr"), float(m.group(1)) if m else 999, p.name)
        rows = ['# Tests (film test) — source = the sample the variants were made from',
                "label: full", "crop: auto", ""]
        _cr = cfg["video"].get("crop") or [0, 0, 0, 0]
        _cx = (" | crop:%d,%d,%d,%d" % tuple(_cr)) if any(_cr) else ""
        made_source = sample_key and (baked or deinterlace(cfg))      # else the scenes are the source as they are
        if made_source:
            (tdir / SAMPLE_SOURCE).write_text(build_sample_source(cfg, sample, sample_info(tdir)["length"], sample_layers(tdir, sample)),
                                              encoding="utf-8")
        rows.append('%s | source%s' % (SAMPLE_SOURCE if made_source else SAMPLE_JSON if sample_key else sample[0].name, _cx))
        shown = made if a.smoke else list(tdir.glob("crf_*.mkv")) + list(tdir.glob("abr_*.mkv"))
        for p in sorted(shown, key=_crfkey):
            rows.append("%s | %s" % (p.name, p.stem.replace("_", " ")))
        (tdir / "compare_files.txt").write_text("\n".join(rows) + "\n", encoding="utf-8")
        refresh_compare_script(tdir)
        if paths.IS_WINDOWS:
            bat = tdir / "compare.bat"
            bat.write_text("@echo off\n"
                           "rem compare test variants (VSView)\n"
                           "chcp 65001 >nul\n"
                           'set "V=' + str(paths.VSVIEW) + '"\n'
                           'if not exist "%V%" set "V=vsview"\n'
                           '"%V%" "%~dp0compare_files.vpy"\n', encoding="utf-8", newline="\r\n")
        else:
            bat = tdir / "compare.sh"
            vs = str(paths.VSVIEW) if paths.VSVIEW.is_file() else (shutil.which("vsview") or "vsview")
            bat.write_text("#!/bin/sh\nexec %s --file-log \"$(dirname \"$0\")/compare_files.vpy\"\n"
                           % shlex.quote(vs), encoding="utf-8")
            try:
                bat.chmod(0o755)
            except OSError:
                pass
        print('files: %s' % tdir)
        print('compare: %s  (or film view %s)' % (bat, "tests\\compare_files.vpy" if paths.IS_WINDOWS
                                                    else "tests/compare_files.vpy"))
    try:
        if not a.smoke:
            test_summary(cfg, d)
    except Exception as e:
        print('warning: the tests summary was not written: %s' % e)
    if failed:
        die("test encode failed for %s; see the .log in tests" % ", ".join(failed))


def _vmaf_heartbeat(done):
    t0 = time.time()
    while not done.wait(60):
        print('Final VMAF: running for %d min' % int((time.time() - t0) // 60), flush=True)


def cmd_vmaf(a):
    """VMAF on the complete final film, against the source chain used for the encode."""
    cfg, d = load_film(a.dir)
    final = d / (cfg["name"] + ".mkv")
    if not final.is_file():
        die("can't find the final %s" % final)
    baked = _read_json(d / "encode.json").get("output", "video_dv.hevc") == "video_dv.hevc" and wants_bake(cfg)
    vpy = d / ("bake.vpy" if baked else "video.vpy")
    ensure_vpy(cfg, d)
    if baked and not all(q.is_file() for q in layer_files(d)):
        die("the FEL layer was deleted after the encode, so there is no baked reference to compare with; "
            "film compare --baked extracts it again")
    print('full final VMAF: %s vs %s' % (final.name, vpy.name))
    if cfg["video"].get("hdr"):
        print('warning: VMAF on HDR is approximate; libvmaf does not tonemap.')
    import threading
    done = threading.Event()
    hb = threading.Thread(target=_vmaf_heartbeat, args=(done,), daemon=True)
    hb.start()
    try:
        sc = metric_score(vpy, final, d / "final.vmaf.json")
    finally:
        done.set()
    if "error" in sc:
        die("VMAF final: %s" % sc["error"])
    sc["final"] = final.name
    sc["final_sig"] = _file_sig(final)
    sc["at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    sc["worst"] = spread_worst(sc.pop("scores", None) or [], gap=int(2 * output_fps_float(cfg))) or sc["worst"]
    atomic_write_text(d / "final.vmaf.json", json.dumps(sc))
    print(metric_line(sc))
    print('saved: %s' % (d / "final.vmaf.json"))


def spread_worst(scores, count=12, gap=48):
    """[[frame, score]] of the weakest places, at least `gap` frames apart: twelve frames of one shot say one thing."""
    out = []
    for n in sorted(range(len(scores)), key=lambda i: scores[i]):
        if all(abs(n - m) >= gap for m, _score in out):
            out.append([n, round(scores[n], 1)])
            if len(out) == count:
                break
    return out


def _worst_of_final(cfg, d, count):
    """The weakest places of the final next to the picture the encoder got."""
    final, data = d / (cfg["name"] + ".mkv"), _read_json(d / "final.vmaf.json") or {}
    if not final.is_file() or not data.get("worst"):
        die("no VMAF of the final yet: run film vmaf first")
    if data.get("final_sig") != _file_sig(final):
        die("the VMAF was measured on an older final: run film vmaf again")
    baked = _read_json(d / "encode.json").get("output") == "video_dv.hevc" and wants_bake(cfg)
    if baked and not all(q.is_file() for q in layer_files(d)):
        die("the FEL layer was deleted after the encode, so there is no baked picture to compare with")
    ensure_vpy(cfg, d)
    frames = [int(n) for n, _score in data["worst"][:count]]
    if baked:
        source = build_bake_vpy(cfg, d, view=seekable_layer(cfg, d)).replace("c.set_output()", "clip = c")
    else:
        source = (d / "video.vpy").read_text(encoding="utf-8").replace("clip.set_output()", "")
    if paths.FFMS2.is_file() and paths.FFMSINDEX.is_file() and prepare(final):
        encoded = ["if not hasattr(core, 'ffms2'):", "    core.std.LoadPlugin(%s, altsearchpath=True)" % _py_str(paths.FFMS2),
                   "_final = core.ffms2.Source(%s, cachefile=%s)" % (_py_str(final), _py_str(index_path(final)))]
    else:
        encoded = ["if not hasattr(core, 'bs'):", "    core.std.LoadPlugin(%s, altsearchpath=True)" % _py_str(paths.BESTSOURCE),
                   "_final = core.bs.VideoSource(%s)" % _py_str(final)]
    script = "\n".join([source, "from vsview import set_output", *encoded, "_at = %r" % frames,
                        "_pick = lambda c: core.std.Splice([c[n] for n in _at])",
                        'set_output(_pick(clip), "source")', 'set_output(_pick(_final), "final")', ""])
    out = d / "worst_final.vpy"
    atomic_write_text(out, script)
    print("weakest places of the final: %s" % ", ".join("%d (%.1f)" % (n, score) for n, score in data["worst"][:count]))
    _vsview_open(out)


def cmd_worst(a):
    """Open the worst VMAF frames of a test variant, or of the final, in VSView."""
    cfg, d = load_film(a.dir)
    if getattr(a, "final", False):
        _worst_of_final(cfg, d, max(1, int(getattr(a, "count", 12) or 12)))
        return
    tdir = d / "tests"
    vmafs = sorted(tdir.glob("*.vmaf.json")) if tdir.is_dir() else []
    if not vmafs:
        die("can't find *.vmaf.json in tests\\; run the tests with VMAF")
    if getattr(a, "tag", None):
        wanted = a.tag if a.tag.endswith(".vmaf.json") else a.tag + ".vmaf.json"
        cand = [p for p in vmafs if p.name == wanted]
        if not cand:
            die("can't find tests\\%s" % wanted)
        src = cand[0]
    else:
        def _mean(p):
            try:
                return float(json.loads(p.read_text(encoding="utf-8")).get("mean") or 0)
            except Exception:
                return 0.0
        src = min(vmafs, key=_mean)
    tag = src.name[:-len(".vmaf.json")]
    try:
        data = json.loads(src.read_text(encoding="utf-8"))
    except Exception as e:
        die("can't read %s: %s" % (src.name, e))
    frames = []
    for item in data.get("worst") or []:
        try:
            n = int(item[0])
        except Exception:
            continue
        if n not in frames:
            frames.append(n)
        if len(frames) >= max(1, int(getattr(a, "count", 8) or 8)):
            break
    if not frames:
        die('%s has no worst list' % src.name)
    variant = tdir / (tag + ".mkv")
    if not variant.is_file():
        die("can't find variant %s (needs .mkv for VSView)" % variant.name)
    if not sample_files(tdir):
        die("can't find the sample in tests\\; run film test again")
    script = sample_vpy(cfg, tdir).replace("clip.set_output()", "")
    script += "\nfrom vsview import set_output\n"
    script += 'var = core.bs.VideoSource(%s)\n' % _py_str(variant)
    script += "frames = %s\n" % repr(frames)
    script += "def _pick(c, fs):\n"
    script += "    out = None\n"
    script += "    for n in fs:\n"
    script += "        part = core.std.Trim(c, first=n, last=n)\n"
    script += "        out = part if out is None else core.std.Splice([out, part], mismatch=False)\n"
    script += "    return out\n"
    script += 'set_output(_pick(clip, frames), "source (worst)")\n'
    script += 'set_output(_pick(var, frames), "%s (worst)")\n' % tag.replace('"', "'")
    wpath = tdir / ("worst_%s.vpy" % tag)
    wpath.write_text(script, encoding="utf-8")
    txt = tdir / ("worst_%s.txt" % tag)
    lines = ["%s  VMAF mean %.2f | p5 %.2f | min %.2f" % (tag, data.get("mean") or 0, data.get("p5") or 0,
                                                         data.get("min") or 0), ""]
    for n, sc in (data.get("worst") or [])[:len(frames)]:
        lines.append("sample frame %7d  VMAF %.1f" % (int(n), float(sc)))
    txt.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("worst frames %s: %s" % (tag, ", ".join(str(n) for n in frames)))
    print('list: %s' % txt)
    _vsview_open(wpath)


def metric_score(ref_vpy, dist_mkv, out_json):
    """VMAF (libvmaf in ffmpeg) of an encode against the script it was made from.

    The reference frames come from _vdump (Y4M). Returns mean/median/5%/min and the worst frames, or {"error": ...}
    unless every frame of the script was compared: a partial result would look like a score."""
    out_json = Path(out_json)
    out_json.unlink(missing_ok=True)
    res = _metric_score(ref_vpy, dist_mkv, out_json)
    if "error" in res:
        out_json.unlink(missing_ok=True)        # ffmpeg writes its partial log to the same file
    else:
        atomic_write_text(out_json, json.dumps(res))
    return res


def _metric_score(ref_vpy, dist_mkv, out_json):
    if not paths.PYEXE.is_file() or not paths.VSPY.is_file():
        return {"error": "can't find VapourSynth python"}
    t0 = time.time()
    clip = clip_info(ref_vpy)
    if clip.get("error"):
        return {"error": "%s does not run: %s" % (Path(ref_vpy).name, clip["error"])}
    n = clip["frames"]
    # the log name is relative (ffmpeg runs in its folder): the ':' of an absolute path breaks the filter syntax.
    # Both inputs: trim to N frames and number them (settb + setpts), so libvmaf pairs frames and not timestamps.
    # shortest=1: when one input ends early the other must not go on against its repeated last frame.
    # No format= on one input only: it would change that one's range.
    tb = "trim=end_frame=%d,settb=AVTB,setpts=N" % n
    # VMAF is verification only: cap its threads and its priority, so it cannot saturate a desktop in use
    flt = "[0:v]%s[d];[1:v]%s[r];[d][r]libvmaf=log_fmt=json:log_path=%s:n_threads=%d:shortest=1" % (
        tb, tb, out_json.name, max(2, min(8, os.cpu_count() or 8)))
    low_priority = getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0)
    try:
        vp = subprocess.Popen([str(paths.VSPY), str(paths.ENTRY), "_vdump", str(Path(ref_vpy).resolve())],
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, **_spawn_kwargs(low_priority))
    except OSError as e:
        return {"error": str(e)}
    try:
        ff = subprocess.Popen([str(paths.FFMPEG), "-v", "error", "-y", "-threads", "4", "-i", str(Path(dist_mkv).resolve()),
                               "-f", "yuv4mpegpipe", "-i", "-", "-lavfi", flt, "-f", "null", "-"],
                              stdin=vp.stdout, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                              cwd=str(out_json.parent), **_spawn_kwargs(low_priority))
    except OSError as e:
        vp.kill()
        vp.wait()
        return {"error": str(e)}
    vp.stdout.close()
    try:
        _, err = ff.communicate()
        try:
            server = vp.wait(timeout=20)
        except subprocess.TimeoutExpired:
            server = None                       # it still had frames that ffmpeg did not want
    except BaseException:
        ff.kill()
        ff.wait()
        raise
    finally:
        if vp.poll() is None:
            vp.kill()
        vp.wait()
    if ff.returncode != 0 or not out_json.is_file():
        msg = (err or b"").decode("utf-8", "replace").strip().splitlines()
        e = (msg[-1] if msg else "rc=%d" % ff.returncode)
        if os.environ.get("FILM_DEBUG"):
            e = " || ".join(msg[-6:]) + " || flt=" + flt + " || n=" + str(n) + " ref=" + str(ref_vpy) + " dist=" + str(dist_mkv)
        if "libvmaf" in e or "No such filter" in e:
            e = 'ffmpeg has no libvmaf (%s)' % e[:80]
        return {"error": e[:200]}
    try:
        fr = [(f["frameNum"], float(f["metrics"]["vmaf"])) for f in json.loads(out_json.read_text(encoding="utf-8"))["frames"]]
    except (OSError, ValueError, KeyError, TypeError) as e:
        return {"error": "VMAF json: %s" % e}
    if len(fr) != n:
        return {"error": "only %d of %d frames were compared (%s)" % (len(fr), n, (
            "the frame server stopped with exit code %s" % server) if server else "the encode is shorter than the script")}
    if server not in (0, None, 3):              # 3 = ffmpeg closed the pipe after the last frame it needed
        return {"error": "the frame server stopped with exit code %d" % server}
    sc = [v for _, v in fr]
    ss = sorted(sc)
    worst = sorted(fr, key=lambda x: x[1])[:12]
    return {"frames": n, "mean": sum(sc) / n, "median": ss[n // 2], "p5": ss[int(n * 0.05)], "p1": ss[int(n * 0.01)],
            "min": ss[0], "worst": [[i, round(v, 1)] for i, v in worst], "sec": round(time.time() - t0, 1),
            "scores": [round(x, 1) for x in sc]}


def metric_line(sc):
    if not sc or "error" in sc:
        return '   VMAF: unavailable (%s)' % ((sc or {}).get("error", "?")[:120])
    w = ", ".join("%d (%.1f)" % (i, v) for i, v in sc["worst"][:8])
    return ('   VMAF: %.2f average | 5%% low %.2f | min %.2f  -> worst frames: %s  [%.0f s]' %
            (sc["mean"], sc["p5"], sc["min"], w, sc.get("sec", 0)))
