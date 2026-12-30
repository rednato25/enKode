"""The bitrate of a film over time, as pictures: plot_bitrate_source.png and plot_bitrate.png.

source_bitrate.json keeps the average of the source ({source, sig, kbps}), measured on all its video packets."""
from __future__ import annotations

import json
import subprocess
import sys
import time
from pathlib import Path

from . import paths
from .core import _file_sig, _read_json, atomic_write_text, progress_line
from .config import fps_float
from .probe import source_video_kbps
from .proofs import ensure_film_proofs

WIDTH, HEIGHT = 1920, 900
LEFT, TOP, RIGHT, BOTTOM = 150, 90, 50, 80
# With the letters of every film title; the font inside Pillow has only the English ones.
FONTS = ("segoeui.ttf", "arial.ttf", "DejaVuSans.ttf", "NotoSans-Regular.ttf", "LiberationSans-Regular.ttf")


def _font(size):
    from PIL import ImageFont
    for name in FONTS:
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size)


def bitrate_series(path, seconds, report=None):
    """kb/s of the video track in every second of a file. Reads the whole file, without decoding it."""
    cmd = [str(paths.FFPROBE), "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time,dts_time,size",
           "-of", "csv=p=0", str(path)]
    sizes, shown = {}, -1
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, text=True, encoding="utf-8", errors="replace") as p:
        for line in p.stdout:
            part = line.strip().split(",")
            try:
                at = int(float(part[0] if part[0] != "N/A" else part[1]))
                size = int(part[2])
            except (ValueError, IndexError):
                continue
            sizes[at] = sizes.get(at, 0) + size
            done = min(99, int(100 * at / seconds)) if seconds else 0
            if report and done > shown:
                shown = done
                report(done)
    if p.returncode or not sizes:
        raise RuntimeError("ffprobe could not read the packets of %s" % Path(path).name)
    first = min(sizes)
    # The last second is rarely a whole one.
    last = max(sizes) - 1 if max(sizes) > first else first
    return [sizes.get(i, 0) * 8 / 1000 for i in range(first, last + 1)]


SOURCE_BITRATE = "source_bitrate.json"


def save_source_bitrate(d, path, values):
    atomic_write_text(Path(d) / SOURCE_BITRATE, json.dumps(
        {"source": str(path), "sig": _file_sig(path), "kbps": round(sum(values) / len(values), 3)}, ensure_ascii=False, indent=1) + "\n")


def source_packet_kbps(cfg, d):
    """Average kb/s of the source video from an earlier reading of the whole file, or None. Works while the source is
    offline; a file with another size or time was not measured."""
    saved, path = _read_json(Path(d) / SOURCE_BITRATE), Path(cfg.get("source") or "")
    if not isinstance(saved, dict) or not saved.get("kbps") or saved.get("source") != str(path):
        return None
    now = _file_sig(path)
    return float(saved["kbps"]) if now is None or now == saved.get("sig") else None


def _source_rate_known(cfg, d):
    if source_packet_kbps(cfg, d):
        return True
    try:
        return bool(source_video_kbps(cfg.get("source")))
    except Exception:
        return False


def scale_step(top, lines=8):
    """A round distance between the lines of the scale."""
    step = 1
    while True:
        for factor in (1, 2, 5):
            if top / (step * factor) <= lines:
                return step * factor
        step *= 10


def draw_bitrate(values, title, out):
    from PIL import Image, ImageDraw
    s = 2           # drawn at twice the size, for smooth lines
    image = Image.new("RGB", (WIDTH * s, HEIGHT * s), "white")
    g = ImageDraw.Draw(image)
    peak, mean = max(values), sum(values) / len(values)
    top = max(peak * 1.08, 1)
    wide, high = (WIDTH - LEFT - RIGHT) * s, (HEIGHT - TOP - BOTTOM) * s
    x0, y0 = LEFT * s, (HEIGHT - BOTTOM) * s

    def y(kbps):
        return y0 - high * kbps / top

    def text(at, words, size, anchor, colour="#444444"):
        g.text(at, words, font=_font(size * s), fill=colour, anchor=anchor)

    step = scale_step(top)
    for k in range(0, int(top) + 1, step):
        g.line([x0, y(k), x0 + wide, y(k)], fill="#d8dce2", width=s)
        text((x0 - 12 * s, y(k)), "{:,}".format(k), 17, "rm")
    text((x0, (TOP - 18) * s), "kb/s", 17, "rb")
    for column in range(wide):
        a = int(column * len(values) / wide)
        part = values[a:max(a + 1, int((column + 1) * len(values) / wide))]
        g.line([x0 + column, y(max(part)), x0 + column, y0], fill="#8fb9da")
        g.line([x0 + column, y(max(part)) - s, x0 + column, y(min(part)) + s], fill="#2f7fb8")
    for value, name, x, anchor in ((peak, "peak", x0 + 8 * s, "lb"), (mean, "average", x0 + wide - 8 * s, "rb")):
        g.line([x0, y(value), x0 + wide, y(value)], fill="black", width=2 * s)
        text((x, y(value) - 5 * s), "%s %s" % (name, "{:,.0f}".format(value)), 19, anchor, "black")
    for i in range(9):
        at = len(values) * i / 8
        clock = "%d:%02d:%02d" % (at // 3600, at % 3600 // 60, at % 60)
        text((x0 + wide * i / 8, y0 + 14 * s), clock, 17, "mt")
    text((WIDTH * s / 2, 34 * s), title if len(title) < 120 else title[:117] + "...", 22, "mm", "black")
    image.resize((WIDTH, HEIGHT), Image.LANCZOS).save(out)
    return mean, peak


def bitrate_plots(cfg, d, source=True):
    """Make the charts that are missing or older than their file. Return the pictures.

    Reading the source also gives its average bitrate, for the description; when only that is missing, the chart stays."""
    name = cfg.get("name", d.name)
    frames = int((cfg.get("info") or {}).get("frames") or 0)
    seconds = frames / (fps_float(cfg) or 24.0)
    jobs = [(d / (name + ".mkv"), d / "plot_bitrate.png", name)]
    if source and cfg.get("source"):
        jobs.insert(0, (Path(cfg["source"]), d / "plot_bitrate_source.png", Path(cfg["source"]).stem + " (source)"))
    made = []
    for path, out, title in jobs:
        if not path.is_file():
            continue
        of_source = out.name.endswith("_source.png")
        fresh = out.is_file() and out.stat().st_mtime > path.stat().st_mtime
        if of_source and fresh:
            fresh = (_read_json(d / SOURCE_BITRATE) or {"sig": _file_sig(path)}).get("sig") == _file_sig(path)
        if fresh and (not of_source or _source_rate_known(cfg, d)):
            made.append(out)
            continue
        t0 = time.time()
        label = "Bitrate of the source" if of_source else "Bitrate of the encode"
        try:
            values = bitrate_series(path, seconds, lambda p: print(progress_line(label, p, 100, t0=t0), flush=True))
            if of_source:
                save_source_bitrate(d, path, values)
            if fresh:
                mean, peak = sum(values) / len(values), max(values)
            else:
                mean, peak = draw_bitrate(values, title, out)
        except (RuntimeError, OSError, ImportError) as exc:
            print("WARNING: no bitrate chart of %s: %s" % (path.name, exc))
            continue
        print("%s: average %.0f kb/s, peak %.0f kb/s" % (label.lower(), mean, peak))
        made.append(out)
    return made


def cmd_plot(a):
    """film plot: the bitrate of source and encode, and the charts of Dolby Vision and HDR10+ where there are any."""
    from .config import load_film
    from .hdr import hdr_plots
    try:
        import PIL  # noqa: F401
    except ImportError:         # Pillow comes with VSView, in the VapourSynth Python
        if Path(sys.executable).resolve() != Path(paths.VSPY).resolve() and paths.VSPY.is_file():
            sys.exit(subprocess.run([str(paths.VSPY), str(paths.ENTRY)] + sys.argv[1:]).returncode)
    cfg, d = load_film(a.dir)
    source = getattr(a, "source", True)
    out = bitrate_plots(cfg, d, source)
    video = cfg.get("video") or {}
    if video.get("dv") or video.get("hdr") or video.get("hdr10plus"):
        out += hdr_plots(cfg, d, source=source)
    for x in out:
        print("plot: %s (%d KB)" % (x, x.stat().st_size // 1024 if x.is_file() else 0))
    if out:
        _, errors = ensure_film_proofs(cfg, d)
        for problem in errors:
            print("proof upload: %s" % problem)
        print("plot proof links are saved under COMPS in the description")
