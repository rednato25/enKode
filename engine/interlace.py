"""Does a source need deinterlacing, and which kind: film deinterlace, and film new for sources that can be interlaced.

It looks at the motion between fields and not at combing: idet, also after field matching, calls quiet scenes of
telecined film interlaced. With the fields in the order they are shown:
  telecine      one field in five is shown twice                           -> TIVTC
  shifted film  a field moves away from the other one of its frame, and is the same picture as the next -> TIVTC, no decimation
  video         every field is another moment                              -> QTGMC
  progressive   both fields of a frame are the same moment                 -> nothing"""
from __future__ import annotations

import subprocess
from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

from . import paths
from .core import _py_str, _vsview_open, die
from .config import TIER_GROUP, load_film, update_film
from .probe import probe_source
from .vpy import build_vpy, write_vpy

SCENES, FRAMES = 40, 100
THOROUGH_SCENES = 120
WIDE, HIGH = 480, 132           # of a field: small enough that grain and compression do not hide the motion
STILL = 0.5                     # less motion than this says nothing
REPEATED = 0.62                 # telecine 0.02-0.60, everything else from 0.66 (10 films)
SWAPPED = 1.2                   # wrong / right field order: film to 1.17, video from 1.2
INTERLACED = ("tt", "bb", "tb", "bt")


def _stream(inf):
    return next((s for s in (inf.get("raw") or {}).get("streams", []) if s.get("codec_type") == "video"), {})


def can_be_interlaced(inf):
    """Film at 24 fps, UHD and 50/60p that is marked progressive is not worth the measurement."""
    if _stream(inf).get("field_order") in INTERLACED:
        return True
    return 24.5 < float(inf.get("fps_f") or 0) < 31 and inf["height"] <= 1088 and not inf.get("hdr10")


def read_fields(src, at):
    """(top fields, bottom fields) of the frames from `at` seconds, as arrays; None when they cannot be read."""
    import numpy as np
    r = subprocess.run([str(paths.FFMPEG), "-v", "error", "-ss", "%.2f" % at, "-i", str(src), "-map", "0:v:0",
                        "-frames:v", str(2 * FRAMES), "-vf",
                        "format=gray,setfield=tff,separatefields,scale=%d:%d:flags=area" % (WIDE, HIGH),
                        "-fps_mode", "passthrough", "-f", "rawvideo", "-"], capture_output=True, timeout=300)
    size = 2 * WIDE * HIGH
    data = np.frombuffer(r.stdout, np.uint8)
    fields = data[:len(data) // size * size].reshape(-1, 2, HIGH, WIDE).astype(np.float32)
    return (fields[:, 0], fields[:, 1]) if len(fields) >= 50 else None


def classify(top, bottom, height, telecine=True):
    """(kind, top field first or None) of one scene; kind: telecine, shifted, video, progressive, or None = no answer."""
    import numpy as np

    def moved(a, b):
        return np.abs(a - b).mean(axis=(1, 2))

    # a bottom field lies half a line lower: bring it to the lines of the top field
    down = 0.5 * HIGH / (height / 2)
    top, bottom = top[:, 1:], (1 - down) * bottom[:, 1:] + down * bottom[:, :-1]
    same = np.empty(2 * len(top) - 2)
    same[0::2], same[1::2] = moved(top[1:], top[:-1]), moved(bottom[1:], bottom[:-1])
    if np.median(same) < STILL:
        return None, None
    within = np.median(moved(top, bottom))
    tff, bff = np.median(moved(bottom[:-1], top[1:])), np.median(moved(top[:-1], bottom[1:]))
    near, far = sorted((max(tff, 1e-6), max(bff, 1e-6)))
    order = bool(tff < bff) if far >= SWAPPED * near else None
    phases = np.sort([np.median(same[k::10]) for k in range(10)])
    if telecine and phases[:2].mean() < REPEATED * np.median(phases[2:]):
        return "telecine", order
    if order is not None:
        return ("shifted" if near < 0.5 * within else "video"), order
    return ("progressive" if within < 0.9 * near else None), None


def decide(scenes, tff=True):
    """[(kind, tff)] of the scenes -> {"deinterlace": value for film.json or None, "sure", "text"}.

    sure False: too little to go by, or the film mixes kinds."""
    seen = [x for x in scenes if x[0]]
    n = len(seen)
    count = {k: sum(x[0] == k for x in seen) for k in ("telecine", "shifted", "video", "progressive")}
    said = ", ".join("%d %s" % (v, k) for k, v in count.items() if v) or "no scene with enough motion"
    if n < 4:
        return {"deinterlace": None, "sure": False, "text": "could not tell (%s)" % said}
    woven = n - count["progressive"]
    if count["telecine"] >= 0.6 * n:
        kind, value = "telecine", {"method": "tivtc"}
    elif woven < 0.25 * n:
        return {"deinterlace": None, "sure": woven < 2, "text": "progressive, nothing to do (%s)%s" % (
            said, "" if woven < 2 else ". Some scenes are interlaced: look at them in film view")}
    elif count["shifted"] >= 0.75 * woven:
        kind, value = "shifted", {"method": "tivtc", "decimate": False}
    else:
        kind, value = "video", {"method": "qtgmc"}
    votes = [x[1] for x in seen if x[0] == kind and x[1] is not None]
    value["tff"] = sum(votes) * 2 > len(votes) if votes and sum(votes) * 2 != len(votes) else tff
    sure = count[kind] >= 0.75 * n
    name = {"telecine": "telecined film: TIVTC, to 4/5 of the frame rate", "shifted": "film with shifted fields: TIVTC without decimation",
            "video": "interlaced video: QTGMC"}[kind]
    return {"deinterlace": value, "sure": sure, "text": "%s, %s field first (%s)%s" % (
        name, "top" if value["tff"] else "bottom", said, "" if sure else ". The film is mixed: check it in film view")}


def detect(src, inf, scenes=SCENES):
    """Measure a source (as probe_source returns it); see decide."""
    try:
        import numpy  # noqa: F401
    except ImportError:
        return {"deinterlace": None, "sure": False, "text": "could not tell (numpy is missing)"}
    telecine = abs(float(inf["fps_f"]) - 30) < 0.1

    def one(i):
        try:
            fields = read_fields(src, inf["duration"] * (0.05 + 0.9 * (i + 0.5) / scenes))
        except (OSError, subprocess.TimeoutExpired):
            fields = None
        return classify(*fields, inf["height"], telecine) if fields else (None, None)

    with ThreadPoolExecutor(max_workers=4) as pool:
        found = list(pool.map(one, range(scenes)))
    return decide(found, _stream(inf).get("field_order") not in ("bb", "bt"))


def detect_and_print(src, inf, scenes=SCENES):
    print("deinterlace: measuring %d scenes..." % scenes, flush=True)
    found = detect(src, inf, scenes)
    print("%sdeinterlace: %s" % ("" if found["sure"] else "WARNING: ", found["text"]))
    return found


def scan_record(found, scenes=SCENES):
    """The answer saved in film.json -> interlace_scan, so the app can show it without measuring again."""
    recommended = found.get("deinterlace")
    return {
        "at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z",
        "text": str(found.get("text") or ""),
        "sure": bool(found.get("sure")),
        "recommended": dict(recommended) if isinstance(recommended, dict) else None,
        "scenes": int(scenes),
    }


def _save_scan(d, inf, found, apply, scenes=SCENES):
    """Save the scan and the normalized source frame facts; optionally change video.filters.deinterlace."""
    def change(cfg):
        cfg["interlace_scan"] = scan_record(found, scenes)
        if apply:
            cfg["video"].setdefault("filters", {})["deinterlace"] = found.get("deinterlace")
            info = cfg.setdefault("info", {})
            for key in ("width", "height", "fps", "frames"):
                value = inf.get(key)
                if value:
                    info[key] = value
        return True
    return update_film(d, change)


def open_deinterlace_preview(cfg, d):
    """Write a VSView script with the raw source and the deinterlaced source as separate outputs.

    Nothing is encoded: the user samples frames from the two outputs in VSView, optionally with the
    final encode as a third output, and uploads them to slow.pics.
    """
    d = Path(d)
    deint = cfg.get("video", {}).get("filters", {}).get("deinterlace")
    if not deint:
        die("there is no deinterlace setting to preview; apply one first")
    setting = dict(deint) if isinstance(deint, dict) else {"method": deint}
    method = str(setting.get("method") or "qtgmc").lower()
    if method not in ("qtgmc", "tivtc"):
        die("unknown deinterlace method: %s" % method)
    ours = d / "deinterlace"
    ours.mkdir(exist_ok=True)
    raw_cfg = deepcopy(cfg)
    raw_cfg["video"].setdefault("filters", {})["deinterlace"] = None
    for name, branch_cfg in (("raw", raw_cfg), ("deinterlaced", cfg)):
        text = build_vpy(branch_cfg)
        if "\nclip.set_output()" not in text:
            die("cannot make the %s preview branch: video.vpy has no final output" % name)
        (ours / ("%s.vpy" % name)).write_text(
            text.replace("\nclip.set_output()", "\nc = clip", 1), encoding="utf-8", newline="\n")
    tag = method.upper()
    final = d / (str(cfg.get("name") or "") + ".mkv")
    import compare_tool

    bold_font, regular_font = compare_tool.find_fonts()
    label_runtime = [
        "import vapoursynth as vs",
        "core = vs.core",
        "",
        "def _hdr(c):",
        "    try:",
        "        return int(c.get_frame(0).props.get(\"_Transfer\", 2)) == 16",
        "    except Exception:",
        "        return False",
        "",
        "def _fix(c, hdr):",
        "    pr = (9, 16, 9) if hdr else (1, 1, 1)",
        "    c = core.std.SetFrameProp(c, prop=\"_Matrix\", intval=pr[0])",
        "    c = core.std.SetFrameProp(c, prop=\"_Transfer\", intval=pr[1])",
        "    c = core.std.SetFrameProp(c, prop=\"_Primaries\", intval=pr[2])",
        "    c = core.std.SetFrameProp(c, prop=\"_ChromaLocation\", intval=0)",
        "    return c",
        "",
        "_L = dict(font=%r, font_s=%r, size=%s, small=%s, pad=%s, gap=%s, line=%s, stroke=%s, color=%r, color_s=%r, info=%r)"
        % (bold_font, regular_font, compare_tool._num(compare_tool.LABEL_SIZE),
           compare_tool._num(compare_tool.LABEL_SMALL), compare_tool._num(compare_tool.LABEL_PAD),
           compare_tool._num(compare_tool.LABEL_GAP), compare_tool._num(compare_tool.LABEL_LINE_GAP),
           compare_tool._num(compare_tool.LABEL_STROKE), compare_tool.LABEL_COLOR,
           compare_tool.LABEL_SMALL_COLOR, compare_tool.LABEL_SHOW_INFO),
        compare_tool._LABEL_HELPER,
        "",
    ]
    owner = _preview_encoder_label(cfg)
    raw_label = "No %s" % tag
    source_label = "SOURCE %s" % tag
    encode_label = "%s %s" % (owner, tag)
    lines = [
        "# generated by enKode: source frames for the deinterlace proof; nothing is encoded",
        "import runpy",
        "from vsview import set_output as _set_output",
    ] + label_runtime + [
        "_raw = runpy.run_path(%s)[\"c\"]" % _py_str(ours / "raw.vpy"),
        "_deinterlaced = runpy.run_path(%s)[\"c\"]" % _py_str(ours / "deinterlaced.vpy"),
        "_raw = _label(_raw, %r, _hdr(_raw))" % raw_label,
        "_deinterlaced = _label(_deinterlaced, %r, _hdr(_deinterlaced))" % source_label,
        "_set_output(_raw, 0, %r)" % raw_label,
        "_set_output(_deinterlaced, 1, %r)" % source_label,
    ]
    if final.is_file():
        encode = ours / "encode.vpy"
        encode.write_text(
            "import vapoursynth as vs\ncore = vs.core\nclip = core.bs.VideoSource(%s)\nc = clip\n" % _py_str(final),
            encoding="utf-8", newline="\n")
        lines += [
            "_encode = runpy.run_path(%s)[\"c\"]" % _py_str(encode),
            "_encode = _label(_encode, %r, _hdr(_encode))" % encode_label,
            "_set_output(_encode, 2, %r)" % encode_label,
        ]
    script = ours / "compare.vpy"
    script.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print("deinterlace preview: %s vs raw source%s" % (tag, " + final encode" if final.is_file() else ""))
    _vsview_open(script)
    return script


def _preview_encoder_label(cfg):
    """The user's release names on a proof image: transparent groups, then compact ones (ZZiro/kHAZZ here)."""
    names = [g for g, tier in TIER_GROUP.items() if tier == "transparent"]
    names += [g for g, tier in TIER_GROUP.items() if tier == "compact"]
    if names:
        return "/".join(names)
    return "Encode"


def cmd_deinterlace(a):
    cfg, d = load_film(a.dir)
    if getattr(a, "preview", False):
        open_deinterlace_preview(cfg, d)
        return
    inf = probe_source(cfg["source"])
    saved = cfg.get("interlace_scan") if isinstance(cfg.get("interlace_scan"), dict) else None
    if getattr(a, "apply_saved", False):
        if not saved or "recommended" not in saved:
            die("there is no saved field analysis; run film deinterlace --scan first")
        found = {"deinterlace": saved.get("recommended"), "sure": bool(saved.get("sure")), "text": saved.get("text") or ""}
        print("deinterlace: saved scan: %s%s" % ("" if found["sure"] else "WARNING: ", found["text"]))
    else:
        scenes = getattr(a, "scenes", None) or SCENES
        if not 12 <= scenes <= 1500:
            die("--scenes must be between 12 and 1500")
        found = detect_and_print(cfg["source"], inf, scenes)
    if getattr(a, "apply_saved", False):
        scenes = int(saved.get("scenes") or SCENES)
    now = (cfg["video"].get("filters") or {}).get("deinterlace")
    print("now in film.json: %s" % (now or "nothing"))
    if not found["sure"] and not found["deinterlace"]:
        if not getattr(a, "dry", False):
            _save_scan(d, inf, found, apply=False, scenes=scenes)
        if getattr(a, "scan", False):
            print("saved: no recommendation yet; check the picture in film view")
            return
        die("film.json was not changed: set video.filters.deinterlace yourself if the picture is combed")
    if getattr(a, "dry", False):
        print("not changing anything (--dry)")
        return
    scan_only = bool(getattr(a, "scan", False))
    same = (now or None) == found["deinterlace"]
    old_info = dict(cfg.get("info") or {})
    cfg = _save_scan(d, inf, found, apply=not scan_only, scenes=scenes)
    if scan_only:
        print("saved field analysis: recommended %s%s" % (found["deinterlace"] or "nothing",
                                                           "" if found["sure"] else " (mixed; check in film view)"))
        return
    if same and not getattr(a, "apply_saved", False):
        # Still save freshly normalized fps / frame count for an older film.
        if any(old_info.get(key) != inf.get(key) for key in ("width", "height", "fps", "frames")):
            write_vpy(cfg, d)
        print("not changing the deinterlace setting (it's the same); saved field analysis")
        return
    if same:
        if any(old_info.get(key) != inf.get(key) for key in ("width", "height", "fps", "frames")):
            write_vpy(cfg, d)
        print("not changing anything (it's the same); saved field analysis")
        return
    write_vpy(cfg, d)
    print("written: video.filters.deinterlace %s; video.vpy regenerated (check: film view)" % (found["deinterlace"] or "nothing"))
