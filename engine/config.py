"""film.json: JSONC, load/save with comments, tier, rate control, tune values and the video build key."""
from __future__ import annotations

import functools
import hashlib
import json
import re
from fractions import Fraction
import os
from pathlib import Path

from . import paths
from .core import atomic_write_text, die, file_lock, num, read_text_shared

MASTER_DISPLAY = r"G(8500,39850)B(6550,2300)R(35400,14600)WP(15635,16450)L(10000000,1)"


def strip_jsonc(text: str) -> str:
    """Remove // and /* */ comments from JSON (film.json accepts comments)."""
    out, i, n = [], 0, len(text)
    in_str, esc = False, False
    while i < n:
        c = text[i]
        if in_str:
            out.append(c)
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == '"':
                in_str = False
            i += 1
            continue
        if c == '"':
            in_str = True
            out.append(c)
            i += 1
            continue
        if c == "/" and i + 1 < n and text[i + 1] == "/":
            while i < n and text[i] not in "\r\n":
                i += 1
            continue
        if c == "/" and i + 1 < n and text[i + 1] == "*":
            j = text.find("*/", i + 2)
            i = n if j < 0 else j + 2
            continue
        out.append(c)
        i += 1
    return "".join(out)


# 🔁 settings that change per film (film.json -> video.tune); the rest of the block is fixed in x265_block/x264_block
TUNE_X265 = {"aq-mode": 5, "aq-strength": 0.9, "psy-rd": 1.4, "psy-rdoq": 1.2,
             "ipratio": 1.4, "pbratio": 1.3, "bframes": 12, "ref": 5}
TUNE_X264 = {"aq-mode": 3, "aq-strength": 0.8, "psy-rd": "1.0:0.0",
             "ipratio": 1.3, "pbratio": 1.2, "bframes": 8, "ref": 4}
# explanations from film tune (also shown in film.json above each setting)
TUNE_NOTES = {
    "aq-mode": '5 is the default; change it only if tests show better',
    "aq-strength": '0.5-0.7 for grain, 0.85-0.95 for clean picture; raise only if you see banding',
    "psy-rd": '1.0-1.4 normal; 1.6-2.2 for soft sources; above 2.5 only for heavy grain',
    "psy-rdoq": '1.0-1.2 normal; 1.4-1.8 keeps grain (costs bitrate)',
    "ipratio": '1.4 normal; 1.2-1.3 for heavy grain or old film',
    "pbratio": '1.3 normal; 1.1-1.2 when B-frames lose grain',
    "bframes": '12 normal',
    "ref": "5; don't change it",
}
TUNE_NOTES_X264 = {
    "aq-mode": '3; x264 has no better option',
    "aq-strength": '0.6-0.8 for grain, 0.8-1.0 for clean picture; raise only if you see banding',
    "psy-rd": '1.0:0.0 normal; 1.1-1.3 for grain or fine detail',
    "ipratio": '1.3 normal; lower = better I-frames, higher bitrate',
    "pbratio": '1.2 normal; 1.1 when B-frames lose grain',
    "bframes": '8 normal; 10-12 when more than 5% of the runs of B-frames reach the limit (Tests shows it)',
    "ref": "4; don't change it",
}


# tier: compact = 2-pass at the 12 Mbps cap (-Small), transparent = CRF (-Clear)
def _load_groups():
    """The user's release groups: groups.json in the tools folder, {"NAME": "compact" | "transparent" | "any"}."""
    try:
        data = json.loads(Path(os.environ.get("ENKODE_GROUPS") or paths.TOOLS / "groups.json").read_text(encoding="utf-8"))
        found = {str(k): v for k, v in data.items() if v in ("compact", "transparent", "any") and re.fullmatch(r"\w+", str(k))}
    except (OSError, ValueError, AttributeError):
        found = {}
    return found or {"Small": "compact", "Clear": "transparent"}


TIER_GROUP = _load_groups()


def group_fits(group, tier):
    return TIER_GROUP.get(group) in (tier, "any")


def group_tier(group):
    """The tier a group stands for; None when it is used for both or is not the user's."""
    tier = TIER_GROUP.get(group)
    return None if tier == "any" else tier


def group_for(tier):
    """The group for new names of a tier."""
    return next((g for g, t in TIER_GROUP.items() if t in (tier, "any")), next(iter(TIER_GROUP)))


def group_names():
    return "/".join(TIER_GROUP)




def name_group(name):
    """The group from the name, without the version suffix: -Clearv2 / -Small2 -> (Clear, "v2"). Clear222 stays Clear222 (wrong)."""
    g = str(name).rsplit("-", 1)[-1] if "-" in str(name) else ""
    mm = re.match(r"^(%s)(v?[2-9])$" % "|".join(map(re.escape, TIER_GROUP)), g)
    return (mm.group(1), mm.group(2)) if mm else (g, "")
COMPACT_KBPS = 11950
# x264 Compact (card 01): aq 0.7 and VBV 24000/40000; Transparent: aq 0.8 and VBV 62500/78125
TUNE_X264_COMPACT = {"aq-strength": 0.7}
X264_VBV = {"compact": ("24000", "40000"), "transparent": ("62500", "78125")}


def film_tier(cfg):
    t = cfg.get("tier")
    if t in ("compact", "transparent"):
        return t
    return group_tier(name_group(cfg.get("name", ""))[0]) or "transparent"


def film_rc(cfg, crf=None, bitrate=None):
    """('crf', value) or ('2pass', kbps). video.rc / video.bitrate; 2pass is the default only for compact."""
    v = cfg.get("video", {})
    if bitrate:
        return ("2pass", int(float(bitrate)))
    if crf is not None:
        return ("crf", float(crf))
    rc = v.get("rc") or ("2pass" if film_tier(cfg) == "compact" else "crf")
    if rc == "2pass":
        return ("2pass", int(float(v.get("bitrate") or COMPACT_KBPS)))
    return ("crf", float(v.get("crf") or 19))


def rc_str(rc):
    return ("CRF %s" % num(rc[1])) if rc[0] == "crf" else ("2-pass %d kb/s" % rc[1])


def default_tune(codec="x265", tier="transparent"):
    t = dict(TUNE_X264 if codec == "x264" else TUNE_X265)
    if codec == "x264" and tier == "compact":
        t.update(TUNE_X264_COMPACT)
    return t


def film_tune(cfg):
    codec = cfg.get("codec", "x265")
    t = dict(default_tune(codec, film_tier(cfg)))
    t.update(cfg.get("video", {}).get("tune") or {})
    return t


def tune_str(cfg):
    t = film_tune(cfg)

    def v(k):
        x = t.get(k)
        return "-" if x is None else (x if isinstance(x, str) else num(x))
    return "aq %s/%s · psy %s/%s · ip/pb %s/%s · bf/ref %s/%s" % (
        v("aq-mode"), v("aq-strength"), v("psy-rd"), v("psy-rdoq"),
        v("ipratio"), v("pbratio"), v("bframes"), v("ref"))


def tune_args(cfg):
    """The --<key> <val> flags from film.json -> video.tune (x265 or x264, by codec)."""
    a = []
    for k, val in film_tune(cfg).items():
        if val is None or val == "":
            continue
        a += ["--" + str(k), val if isinstance(val, str) else num(val)]
    return a


def fps_float(cfg) -> float:
    """The frame rate of the source. info.frames counts source frames too, so frames / fps is the length of the film."""
    try:
        return float(Fraction(cfg.get("info", {}).get("fps") or "24000/1001"))
    except Exception:
        return 23.976


DEINTERLACE = ("qtgmc", "tivtc")


def deinterlace(cfg):
    """video.filters.deinterlace as a dict with method and tff, or None.

    qtgmc: real interlaced video; preset ("Slower"), fpsdivisor (2 = 25i -> 25p, 1 = 25i -> 50p).
    tivtc: film whose fields were shifted. decimate true (default) = 29.97i telecine -> 23.976p; false = only match the
    fields, for film in 25i."""
    d = ((cfg.get("video") or {}).get("filters") or {}).get("deinterlace")
    if not d:
        return None
    d = dict(d) if isinstance(d, dict) else {"method": d}
    d["method"] = str(d.get("method") or "qtgmc").lower()
    d["tff"] = bool(d.get("tff", True))
    return d


def fps_ratio(cfg) -> Fraction:
    """Frame rate of the encode / frame rate of the source: only deinterlacing changes it."""
    d = deinterlace(cfg)
    if not d or (cfg["video"].get("bake") and cfg.get("codec", "x265") == "x265"):      # not applied to a bake
        return Fraction(1)
    if d["method"] == "tivtc":
        return Fraction(4, 5) if d.get("decimate", True) else Fraction(1)
    if d["method"] == "qtgmc":
        return Fraction(2, int(d.get("fpsdivisor", 2)))
    return Fraction(1)


def output_fps_float(cfg) -> float:
    """The frame rate of the encode."""
    return fps_float(cfg) * float(fps_ratio(cfg))


def video_build_key(cfg, version=2):
    """Hash of everything that affects the encoded video image/settings (not the process-only CLL fields).

    1 (up to 0.12) also held where a value came from, the rate that is not used and the folder of the source, so a crop
    that was changed and put back, or a moved remux, asked for a new encode."""
    v = dict(cfg.get("video") or {})
    for key in ("cll_key", "measure_cll", "cll_mode", "rate_set"):
        v.pop(key, None)
    source = str(cfg.get("source") or "")
    if version > 1:
        for key in ("crop_from", "max_cll_from", "indexer", "l1_cll", "l1_fall", "crf" if film_rc(cfg)[0] == "2pass" else "bitrate"):
            v.pop(key, None)
        source = re.split(r"[\\/]", source)[-1]
    info = cfg.get("info") or {}
    data = {
        "codec": cfg.get("codec", "x265"),
        "source": source,
        "video": v,
        "info": {k: info.get(k) for k in ("width", "height", "fps", "frames", "dv_profile", "dv_el", "hdr10plus")},
    }
    raw = json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


def same_build(key, cfg):
    """Was the encode with this build_key made with the settings the film has now? Keys of both versions are read."""
    return bool(key) and key in (video_build_key(cfg), video_build_key(cfg, version=1))


def cll_mode(cfg):
    """full = scan the encode chain; source = skip the full scan and reuse source/RPU values; off = no scan."""
    v = cfg.get("video") or {}
    mode = str(v.get("cll_mode") or "").strip().lower()
    if mode in ("full", "source", "off"):
        return mode
    return "full" if v.get("measure_cll") else "off"


def mkv_fps(cfg, fpsd):
    """--default-duration for mkvmerge: the exact fraction (24000/1001p), not the rounded 23.976fps
    (that one becomes 2997/125 and VSView aligns by time, not by frame, next to a 24000/1001 source)."""
    f = str((cfg.get("info") or {}).get("fps") or "").strip()
    ratio = fps_ratio(cfg)
    if ratio != 1:
        if not re.fullmatch(r"\d+(/\d+)?", f):
            return "0:%.3ffps" % (fpsd * float(ratio))
        out = Fraction(f) * ratio
        return "0:%d/%dp" % (out.numerator, out.denominator)
    if re.fullmatch(r"\d+/\d+", f):
        return "0:%sp" % f
    if re.fullmatch(r"\d+", f):
        return "0:%sp" % f
    return "0:%.3ffps" % fpsd


def film_dir(dirarg):
    """The film folder for a --dir value (default: current folder; <film>/tests means <film>)."""
    d = Path(dirarg).resolve() if dirarg else Path.cwd()
    if not (d / "film.json").is_file() and (d.parent / "film.json").is_file() and d.name.lower() == "tests":
        d = d.parent
    return d


BACKUP = "film.json.bak"


def read_film(d):
    """film.json of a folder. Raises on a missing or broken file; load_film is the version for commands."""
    try:
        cfg = json.loads(strip_jsonc(read_text_shared(Path(d) / "film.json")))
    except ValueError as exc:
        if (Path(d) / BACKUP).is_file():
            raise ValueError("%s. %s has the version before the last change: rename it to film.json to go back" % (exc, BACKUP)) from exc
        raise
    if not isinstance(cfg, dict):
        raise ValueError("film.json is not a JSON object")
    return cfg


def load_film(dirarg):
    d = film_dir(dirarg)
    if not (d / "film.json").is_file():
        die("can't find film.json in %s (run from the movie folder or pass --dir)" % d)
    return read_film(d), d


# comments placed next to the known lines of film.json (after every save_film)
# plain text, "@key" (from TUNE_NOTES / TUNE_NOTES_X264) or function(ctx) -> text / None (no comment)
FILM_COMMENTS = [
    (r'^( +)"crf": ', lambda k: 'CRF: from film test (ratio kb/s/1000 / B QP ~ 1.0)' + ('; +1 for FEL bake' if k["p7fel"] else "")),
    (r'^( +)"preset": ', lambda k: "preset %s (veryslow)" % k["codec"]),
    (r'^( +)"rc": ', 'crf = Transparent (CRF from test); 2pass = Compact (bitrate below, 11950)'),
    (r'^( +)"dither": ', 'dither at resize: error_diffusion (default) / none'),
    (r'^(  )"tier": ', "compact (2-pass, <= 12 Mbps) / transparent (CRF)"),
    (r'^( +)"tune": \{', "🔁 CHANGES PER FILM — default = house profile; change only what doesn't fit"),
    (r'^( +)"aq-mode": ', "@aq-mode"),
    (r'^( +)"aq-strength": ', "@aq-strength"),
    (r'^( +)"psy-rd": ', "@psy-rd"),
    (r'^( +)"psy-rdoq": ', "@psy-rdoq"),
    (r'^( +)"ipratio": ', "@ipratio"),
    (r'^( +)"pbratio": ', "@pbratio"),
    (r'^( +)"bframes": ', "@bframes"),
    (r'^( +)"ref": ', "@ref"),
    (r'^( +)"x265_extra": ', lambda k: 'extra flags (anything else: deblock, qcomp%s...); added after tune and wins'
                                % (", cbqpoffs" if k["codec"] == "x265" else "")),
    (r'^( +)"bake": ', lambda k: 'P7 FEL: true = bake (required for P7 FEL)' if k["p7fel"] else None),
    (r'^( +)"measure_cll": ', lambda k: 'HDR: measure MaxCLL/MaxFALL on the encode clip before x265 (extra pass, hours); the value goes into x265 and L6'
                                 if k["hdr"] and k["codec"] == "x265" else None),
    (r'^( +)"cll_mode": ', lambda k: 'full: complete pass over the encode chain (hours); source: source/RPU metadata (fast); off: none'
                                 if k["hdr"] else None),
    (r'^( +)"subs": \[', 'subs tracks {file, lang, name, default, forced}; empty = mux takes them from subs\\ by name, unless subs_removed'),
]


def film_p7fel(cfg):
    """the source is DV profile 7 FEL (the EL is baked only there, for x265)"""
    inf = cfg.get("info") or {}
    return inf.get("dv_profile") == 7 and str(inf.get("dv_el") or "").upper() == "FEL"


def dump_film(cfg):
    codec = cfg.get("codec", "x265")
    notes = TUNE_NOTES_X264 if codec == "x264" else TUNE_NOTES
    ctx = {"codec": codec, "p7fel": film_p7fel(cfg), "hdr": bool((cfg.get("video") or {}).get("hdr"))}
    rules = [(re.compile(rx), c) for rx, c in FILM_COMMENTS]
    txt = json.dumps(cfg, indent=2, ensure_ascii=False)
    out = []
    for line in txt.splitlines():
        for rx, c in rules:
            m = rx.match(line)
            if not m:
                continue
            if callable(c):
                c = c(ctx)
            elif c.startswith("@"):
                c = notes.get(c[1:], c[1:])
            if c:
                out.append(m.group(1) + "// " + c)
            break
        out.append(line)
    return "\n".join(out) + "\n"


def film_lock_path(d):
    return Path(d) / ".film.json.lock"


def film_lock(d, timeout=15.0):
    """Lock a film.json for a read-modify-write. Keep it short: never hold it while encoding or asking."""
    return file_lock(film_lock_path(d), timeout)


def save_film(cfg, d):
    """Write film.json. The version before stays as film.json.bak, unless it was broken already."""
    path, text = Path(d) / "film.json", dump_film(cfg)
    with film_lock(d):
        try:
            before = read_text_shared(path)
            if before != text and isinstance(json.loads(strip_jsonc(before)), dict):
                atomic_write_text(path.with_name(BACKUP), before)
        except (OSError, ValueError):
            pass
        atomic_write_text(path, text)


def update_film(d, change):
    """Reload film.json, apply change(cfg) in place and save, all under the film lock; returns the config.

    Use it instead of save_film when the config was loaded a while ago, so edits made meanwhile are kept.
    change may return False to leave the file as it is."""
    with film_lock(d):
        cfg = read_film(d)
        if change(cfg) is not False:
            save_film(cfg, d)
    return cfg


def edits_film(command):
    """Decorator for short commands that load, edit and save film.json: they hold the film lock throughout."""
    @functools.wraps(command)
    def locked(a):
        d = film_dir(a.dir)
        if not (d / "film.json").is_file():
            return command(a)   # reports the missing film.json itself
        with film_lock(d):
            return command(a)
    return locked


def _set_bool(value, key):
    low = str(value).strip().lower()
    if low in ("1", "true", "da", "yes", "on"):
        return True
    if low in ("0", "false", "nu", "no", "off"):
        return False
    die('%s: wants true/false, not %s' % (key, value))
