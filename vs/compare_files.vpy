"""All files compared at once, as separate outputs in VSView (no strips).

It creates `compare_files.txt` itself on first open, with all .mkv in the
folder, one per line, short name after `|`. Edit it only if you want
another name or sources from outside the folder:

    D:\\Downloads\\Film.2020.1080p.BluRay.x264-GRP\\Film.mkv | GRP
    Film.2020.1080p.BluRay.x264-Small.mkv | Small
    D:\\films\\_sources\\Film.2020.REMUX.mkv | remux

What this script does:

* AUTOMATIC CROP on all four sides -- each file is cropped to the
  active image (black bars disappear), detected on ~9 frames. A 1920x1080 remux with
  140 px top/bottom comes out 1920x800, a 4:3 film with 238 px side bars comes out 1444x1080.
  If the widths differ by up to 16 px (1444 vs 1440), it is cropped centered to the
  smaller one, so they compare 1:1. It can be forced in the list with a line
  `crop: 238,238,0,0` (left,right,top,bottom) or disabled with `crop: 0`.
* BestSource for every file -- the same source filter the encode uses, so frame
  counts and seeks match. BestSource keeps its index in its own cache, never next
  to the (possibly seeded) source.

In VSView: append outputs (each appears with its own name), then from the Comparison
panel use Extract & Upload -- each output goes as a separate set to slow.pics.
Colorizes and tonemaps through comparelib.
"""

import ctypes
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import comparelib as cl  # noqa: E402
from vsview import set_output  # noqa: E402

HERE = Path(globals().get("FOLDER") or Path(__file__).resolve().parent)        # the folder with the files
LIST = HERE / "compare_files.txt"


def short_name(stem: str) -> str:
    """Malcolm.X.1992.1080p.BluRay.x264.DDP5.1-Small -> Small, test_a_crf16 -> test_a_crf16."""
    if "-" in stem:
        tail = stem.rsplit("-", 1)[1].strip()
        if 2 <= len(tail) <= 20:
            return tail
    return stem


def write_template() -> int:
    mkvs = sorted(HERE.glob("*.mkv"))
    lines = [
        "# Comparisons: one file per line, name after | (optional).",
        "# Relative paths resolve against this folder.",
        "# crop: auto (default) | 0,0,140,140 | 0 = no cropping",
        "",
    ]
    for p in mkvs:
        lines.append(f"{p.name} | {short_name(p.stem)}")
    lines += [
        "",
        "# Sources from outside the folder -- uncomment the line and put the full path:",
        "# D:\\films\\_sources\\Film.2020.1080p.REMUX.mkv | remux",
    ]
    LIST.write_text("\n".join(lines) + "\n", encoding="utf-8")
    cl._report(f"wrote {LIST.name} with {len(mkvs)} files -- change the names after | if you want")
    return len(mkvs)


def read_list():
    """(files, crop mode, label on frames, font)."""
    files, crop, label, font = [], "auto", "on", None
    if not LIST.exists():
        write_template()
    for line in LIST.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        low = line.lower()
        if low.startswith("crop:"):
            crop = line.split(":", 1)[1].strip()
            continue
        if low.startswith("label:"):
            v = line.split(":", 1)[1].strip().lower()
            label = "off" if v in ("0", "off", "nu", "no") else ("full" if v.startswith("full") or v.startswith("tot") else "on")
            continue
        if low.startswith("font:"):
            font = line.split(":", 1)[1].strip()
            continue
        parts = [x.strip() for x in line.split("|")]
        raw, name = parts[0], (parts[1] if len(parts) > 1 else "")
        # optional third column: frame offset, e.g. `... | Criterion | 504`
        # (crops 504 frames from the start; negative = prepends black frames)
        # optional columns after the name: frame offset (`| 504`) and/or per-file crop
        # (`| crop:0,0,42,42` or `| crop:auto`) -- the explicit crop beats the global mode
        offset, pcrop = 0, None
        for part in parts[2:]:
            lowp = part.lower().strip()
            if not lowp:
                continue
            if lowp.startswith("crop:"):
                pcrop = part.split(":", 1)[1].strip() or "auto"
                continue
            try:
                offset = int(lowp.replace("offset", "").replace(":", "").strip())
            except ValueError:
                cl._report(f"offset ignored (not a number): {part}")
        p = Path(raw.strip().strip('"'))
        if not p.is_absolute():
            p = HERE / p
        files.append((p, (name.strip() or p.stem), offset, pcrop))
    return files, crop, label, font


FONTS = {
    "segoe": "segoeuib.ttf", "segoeuib": "segoeuib.ttf", "seguisb": "seguisb.ttf",
    "arial": "arialbd.ttf", "arialbd": "arialbd.ttf", "tahoma": "tahomabd.ttf",
    "consola": "consolab.ttf", "calibri": "calibrib.ttf", "verdana": "verdanab.ttf",
}
FONT_DIR = Path(r"C:\Windows\Fonts")


def font_file(name: str | None) -> Path:
    if name and Path(name).suffix.lower() in (".ttf", ".otf"):
        p = Path(name)
        return p if p.exists() else FONT_DIR / FONTS["segoe"]
    for k, f in FONTS.items():
        if name and name.strip().lower() == k:
            return FONT_DIR / f
    return FONT_DIR / FONTS["segoe"]


def _planes(f, write: bool = False):
    """Numpy view that writes directly into the planes of an RGB24 frame."""
    out = []
    for pl in range(3):
        ptr = f.get_write_ptr(pl) if write else f.get_read_ptr(pl)
        stride = f.get_stride(pl)
        buf = np.ctypeslib.as_array(
            ctypes.cast(ptr, ctypes.POINTER(ctypes.c_uint8)), shape=(stride * f.height,))
        out.append(buf.reshape(f.height, stride)[:, :f.width])
    return out


def add_label(clip, text: str, font: str | None = None, extra=None):
    """The name burned into the top-left corner, with an antialiased TTF font, as in the JET comps.

    It is drawn with PIL on the frame (comes out resizable/clean), not with the bitmap font from
    the `text` plugin. If PIL or the font is missing, it falls back to core.text.
    """
    try:
        from PIL import Image, ImageDraw, ImageFont
    except ImportError:
        ImageDraw = None
    core = cl._vs().core
    if ImageDraw is None:
        if hasattr(core, "text"):
            return core.text.Text(clip, text, alignment=7,
                                  scale=max(1, min(3, round(clip.height / 480))))
        return clip

    size = max(16, round(clip.height / 26))
    small_size = max(12, round(size * 0.60))
    try:
        fnt = ImageFont.truetype(str(font_file(font)), size)
        fnt_small = ImageFont.truetype(str(font_file(font)), small_size)
    except OSError:
        if hasattr(core, "text"):
            return core.text.Text(clip, text, alignment=7, scale=2)
        return clip
    pad = round(size * 0.45)
    stroke = max(1, round(size / 14))

    def draw(n, f):
        # np.asarray(f) gives a read-only copy: we write through the frame pointers.
        out = f.copy()
        planes = _planes(out, write=True)
        img = Image.fromarray(np.dstack(planes))
        d = ImageDraw.Draw(img)
        d.text((pad, pad), text, font=fnt, fill=(255, 255, 255),
               stroke_width=stroke, stroke_fill=(0, 0, 0))
        if extra:
            y = pad + size + round(size * 0.30)
            for line in extra(n, f):
                d.text((pad, y), line, font=fnt_small, fill=(235, 235, 235),
                       stroke_width=max(1, stroke - 1), stroke_fill=(0, 0, 0))
                y += round(small_size * 1.25)
        rgb = np.asarray(img)
        for i in range(3):
            planes[i][:, :] = rgb[:, :, i]
        return out

    return core.std.ModifyFrame(clip, clip, draw)


def open_fast(path: Path):
    """Open with BestSource, the same source filter the encode uses. A sample.json is the scenes of film test,
    a .vpy the same scenes with the FEL baked in."""
    core = cl._core()
    if not hasattr(core, "bs"):
        raise RuntimeError("BestSource is not available in VSView's VapourSynth; install vsview[recommended].")
    cl._report(f"{path.name}: the same source filter as the encode")
    if path.suffix.lower() == ".vpy":
        script = {"__name__": "sample_source", "__file__": str(path)}
        text = path.read_text(encoding="utf-8").replace("clip.set_output()", "")   # the outputs are ours
        exec(compile(text, str(path), "exec"), script)
        return script["clip"]
    if path.suffix.lower() == ".json":
        sample = json.loads(path.read_text(encoding="utf-8"))
        scenes = [core.bs.VideoSource(str(path.parent / item["file"])) for item in sample["items"]]
        clip = core.std.Splice([scene[:sample["length"]] for scene in scenes])
        return core.std.AssumeFPS(clip, scenes[0])
    return cl.open_source(core, path)


def detect_crop(clip, thresh: float = 18.0, samples: int = 9):
    """(left, right, top, bottom) to crop, based on the black edges. Max across frames.

    All four sides, not only top/bottom: a 4:3 or 1.66:1 film sits on disc
    with black side bars, and a remux must not be cropped, so without
    horizontal detection 1920x1080 is compared with 1440x1080 and does not match.
    """
    # The threshold depends on bit depth: at 10 bits black is 64, not 16, so
    # a fixed threshold of 18 would count black bars as image and nothing would be cropped.
    bits = getattr(getattr(clip, "format", None), "bits_per_sample", 8) or 8
    thresh = thresh * (1 << max(0, bits - 8))

    rows = cols = None
    for i in range(samples):
        n = int(clip.num_frames * (i + 0.5) / samples)
        # Plane 0 (luma); in YUV420 the planes have different sizes, so we
        # cannot np.asarray(frame) on the whole frame.
        luma = np.asarray(clip.get_frame(n)[0]).astype(np.float32)
        m_row = luma.mean(axis=1)
        m_col = luma.mean(axis=0)
        rows = m_row if rows is None else np.maximum(rows, m_row)
        cols = m_col if cols is None else np.maximum(cols, m_col)

    def span(profile, size):
        hit = np.nonzero(profile > thresh)[0]
        if not len(hit):
            return 0, 0
        start = int(hit[0])
        end = int(size - 1 - hit[-1])
        return start - start % 2, end - end % 2

    top, bottom = span(rows, clip.height)
    left, right = span(cols, clip.width)
    return left, right, top, bottom


MAX_ALIGN = 16  # px; above this we no longer force a match between files


def plan_crop(clip, mode):
    """(left, right, top, bottom) for one file, from the list or automatic."""
    if not mode or mode.lower() in ("auto", ""):
        return detect_crop(clip)
    if mode == "0":
        return 0, 0, 0, 0
    vals = tuple(int(x) for x in mode.split(","))
    return vals if len(vals) == 4 else (0, 0, 0, 0)


def apply_offset(clip, offset, name):
    """Align a file that starts earlier/later (logo, different disc)."""
    if offset > 0:
        cl._report(f"{name}: cropped {offset} frames from the start")
        return clip[offset:]
    if offset < 0:
        cl._report(f"{name}: {-offset} black frames prepended")
        std = cl._core().std
        # with the colour properties of the film: the first frame says how a clip is shown
        return std.CopyFrameProps(std.BlankClip(clip, length=-offset), clip) + clip
    return clip


def same_fps(items):
    """The same fps on all outputs, so VSView syncs them on frames.

    VSView links outputs by TIME when the fps differs: a PAL disc (25 fps, film
    sped up 4%) next to an NTSC one (23.976) ends up on a different frame at each step and
    looks like one runs ahead. The frames are the same, so the fps is overridden.
    """
    core = cl._core()
    # nearest standard fps (mkvmerge 23.976fps -> 2997/125, container timestamps on a
    # joined sample -> 200000/8431): reference = the first file with a clean fps
    std = [(24000, 1001), (24, 1), (25, 1), (30000, 1001), (30, 1), (50, 1), (60000, 1001)]
    for x in items:
        c = x["clip"]
        f = c.fps_num / c.fps_den if c.fps_den else 0
        for n_, d_ in std:
            if f and (c.fps_num, c.fps_den) != (n_, d_) and abs(f - n_ / d_) / (n_ / d_) < 0.002:
                x["clip"] = core.std.AssumeFPS(c, fpsnum=n_, fpsden=d_)
                break
    ref = next((x["clip"] for x in items
                if (x["clip"].fps_num, x["clip"].fps_den) in std), items[0]["clip"])
    for x in items:
        c = x["clip"]
        if (c.fps_num, c.fps_den) != (ref.fps_num, ref.fps_den):
            cl._report(f"{x['name']}: fps {c.fps_num}/{c.fps_den} -> "
                       f"{ref.fps_num}/{ref.fps_den} (frame alignment, not time alignment)")
            x["clip"] = core.std.AssumeFPS(c, fpsnum=ref.fps_num, fpsden=ref.fps_den)


def main():
    files, crop_mode, label, font = read_list()

    # step 1: open each file and find out how much to crop
    items = []
    for i, (path, name, offset, pcrop) in enumerate(files, 1):
        if not path.exists():
            cl._report(f"missing: {path}")
            continue
        clip = open_fast(path)
        orig_total = clip.num_frames
        if cl.color_plan(clip)["kind"] == "sdr":
            clip = cl.to_bt709(clip)        # before any resize: an untagged DVD is known by its size
        clip = apply_offset(clip, offset, name)
        left, right, top, bottom = plan_crop(clip, pcrop if pcrop is not None else crop_mode)
        items.append({"i": i, "name": name, "clip": clip,
                      "offset": offset, "orig_total": orig_total,
                      "l": left, "r": right, "t": top, "b": bottom,
                      "w": clip.width - left - right,
                      "h": clip.height - top - bottom})
    if not items:
        cl._report("no output -- check compare_files.txt")
        return
    same_fps(items)

    # step 2: match to the smallest image. Small differences (1444 vs 1440 for
    # a 4:3 film) are resolved with a centered crop; large differences (a 2160p remux
    # vs a 1080p encode) with a Spline36 resize, so they compare 1:1
    tw = min(x["w"] for x in items)
    th = min(x["h"] for x in items)
    for x in items:
        for dim, target, a, b in (("w", tw, "l", "r"), ("h", th, "t", "b")):
            extra = x[dim] - target
            if extra == 0:
                continue
            if extra % 2 == 0 and extra <= MAX_ALIGN:
                first = extra // 2
                x[a] += first
                x[b] += extra - first
                x[dim] = target

    # step 3: crop, match the size and send to VSView
    vs = cl._vs()
    core = vs.core
    for x in items:
        clip = x["clip"]
        if any(x[side] % 2 for side in "lrtb"):
            # 4:2:0 cannot be cut at an odd pixel (1038 vs 1036: one row on each side)
            clip = core.resize.Spline36(clip, format=vs.YUV444P16)
        if x["l"] or x["r"] or x["t"] or x["b"]:
            clip = core.std.Crop(clip, left=x["l"], right=x["r"],
                                 top=x["t"], bottom=x["b"])
        if (clip.width, clip.height) != (tw, th):
            bw, bh = clip.width, clip.height
            clip = core.resize.Spline36(clip, tw, th)
            cl._report(f"{x['name']}: resize {bw}x{bh} -> {tw}x{th} (Spline36)")
        x["clip"] = clip
    reference = next((x["clip"] for x in items if cl.clip_kind(x["clip"]) == "pq"), None)
    for x in items:
        clip = x["clip"]
        rgb = cl.to_rgb(clip, reference)
        if label != "off":
            extra = None
            if label == "full":
                # the number in the original file, not the one after the offset
                total = x["orig_total"]
                off = x["offset"]

                def extra(n, f, total=total, off=off):
                    pt = f.props.get("_PictType", b"?")
                    if isinstance(pt, (bytes, bytearray)):
                        pt = pt.decode("ascii", "ignore")
                    src_n = n + off
                    if src_n < 0:
                        return ["Padding (black)", ""]
                    return [f"Frame {src_n} of {total}", f"Picture type: {pt}"]

            rgb = add_label(rgb, x["name"], font, extra)
        tag = f"{clip.width}x{clip.height}"
        set_output(rgb, f"{x['i']} {x['name']} [{cl.describe(clip)}] {tag}")
        cl._report(f"{x['i']} {x['name']}: {tag} crop left/right/top/bottom "
                   f"{x['l']}/{x['r']}/{x['t']}/{x['b']}")


main()
