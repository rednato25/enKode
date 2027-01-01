"""Source/encode comparison in VSView: compare, view, cropview, link-add and the comparison history."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import unicodedata
from datetime import datetime
from pathlib import Path

from . import paths
from .core import _fmt_size, _py_str, _vsview_open, ask, die, run
from .config import TIER_GROUP, edits_film, fps_ratio, load_film, name_group, save_film
from .vpy import bake_method, build_bake_vpy, build_vpy, clip_info, ensure_script, write_vpy
from .hdr import extract_layers, layer_files, seekable_layer
from .proofs import compare_command


def refresh_compare_script(tdir):
    """Write tests/compare_files.vpy, which VSView opens. It only runs vs/compare_files.vpy for this folder, so it is
    never older than the engine. Until 0.12.1 it was a copy, and those stayed as they were."""
    src = paths.ENGINE_DIR / "vs" / "compare_files.vpy"
    dst = Path(tdir) / "compare_files.vpy"
    if not src.is_file():
        return False
    try:
        text = "\n".join(["# Written by enKode: the comparison of the files in this folder.", "import runpy",
                          "from pathlib import Path", "",
                          "runpy.run_path(%s, init_globals={\"FOLDER\": Path(__file__).resolve().parent})" % _py_str(src), ""])
        if dst.is_file() and dst.read_text(encoding="utf-8", errors="replace") == text:
            return False
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_text(text, encoding="utf-8")
        return True
    except OSError as exc:
        print('warning: could not refresh %s: %s' % (dst, exc))
        return False


# ---------------------------------------------------------------- view
def cmd_view(a):
    cfg, d = load_film(a.dir)
    script = Path(a.script)
    if not script.is_absolute():
        script = d / script
    if script.name.lower() == "compare_files.vpy":
        refresh_compare_script(script.parent)
    if not script.is_file():
        write_vpy(cfg, d)
        script = d / "video.vpy"
    _vsview_open(script)


def cmd_cropview(a):
    """Preview the crop in VSView without saving: source only, or Before/After."""
    cfg, d = load_film(a.dir)
    v = cfg["video"]
    if getattr(a, "source", False):
        script = d / "source_view.vpy"
        script.write_text(build_vpy(cfg, view="source"), encoding="utf-8")
        _vsview_open(script)
        return
    crop = list(v["crop"])
    if getattr(a, "crop", None):
        parts = [x for x in re.split(r"[,\s]+", a.crop.strip()) if x]
        try:
            crop = [int(x) for x in parts]
        except ValueError:
            die("--crop wants 4 non-negative integers: left,right,top,bottom")
        if len(crop) != 4 or any(x < 0 for x in crop):
            die("--crop wants 4 non-negative integers: left,right,top,bottom")
    inf = cfg.get("info") or {}
    sw, sh = inf.get("width"), inf.get("height")
    if sw and sh and (crop[0] + crop[1] >= sw or crop[2] + crop[3] >= sh):
        die("crop leaves no active picture")
    if crop != list(v["crop"]):
        v["crop"] = crop
    for field, value in (("width", getattr(a, "width", None)), ("height", getattr(a, "height", None))):
        if value is not None:
            if value <= 0:
                die("--%s must be a positive integer" % field)
            v[field] = int(value)
    if getattr(a, "resize", None):
        v["resize"] = a.resize
    script = d / "crop_cmp.vpy"
    script.write_text(build_vpy(cfg, view="crop"), encoding="utf-8")
    _vsview_open(script)


BAKED_VIEW = "bake_view.vpy"        # bake.vpy for looking at single frames


def compare_baked_vpy(cfg, d):
    """The baked source (BL+EL) for comps: the same layers and the same bake.vpy as the encode."""
    inf = cfg.get("info") or {}
    if not (inf.get("dv_profile") == 7 and str(inf.get("dv_el") or "").upper() == "FEL"):
        die('--baked only makes sense for DV profile 7 FEL (source is %s %s)' % (inf.get("dv_profile") or 'no DV', inf.get("dv_el") or ""))
    src = Path(cfg["source"])
    use_map = bake_method(cfg, d) == "map"
    if not all(q.is_file() for q in layer_files(d)):
        need_bytes = src.stat().st_size * (0.25 if use_map else 1.05)
        free = shutil.disk_usage(str(d)).free
        if free < need_bytes:
            die('not enough space for the EL: %s free, needs ~%s' % (_fmt_size(free), _fmt_size(need_bytes)))
    ensure_script(d / "video.vpy", build_vpy(cfg))
    source = clip_info(d / "video.vpy")
    if source.get("error"):
        die("video.vpy does not run: %s" % source["error"])
    extract_layers(cfg, d, source["frames"], need_rpu=False)
    vpy, clip = d / "bake.vpy", {}
    ensure_script(vpy, build_bake_vpy(cfg, d))
    if seekable_layer(cfg, d):
        view = d / BAKED_VIEW
        ensure_script(view, build_bake_vpy(cfg, d, view=True))
        clip = clip_info(view)
        if clip.get("frames") == source["frames"]:
            vpy = view
        else:
            print("warning: %s does not show the whole film (%s); using bake.vpy, where a jump takes minutes" % (view.name, clip.get("error") or clip.get("frames")))
    if vpy.name != BAKED_VIEW:
        clip = clip_info(vpy)
    if clip.get("error"):
        die("%s won't start: %s" % (vpy.name, clip["error"]))
    print('baked source: %s frames (%s, %s). The enhancement layer stays for comparisons; Storage deletes it.' % (
        clip["frames"], vpy.name, "MapDolbyVision" if use_map else "felbaker"))
    return vpy


def _compare_roots():
    """Where other releases of a film are looked for: compare_folders.json in the tools folder (a list of folders),
    FILM_COMPARE_ROOTS, and the usual places."""
    try:
        saved = json.loads((paths.TOOLS / "compare_folders.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        saved = []
    saved = [x for x in saved if isinstance(x, str)] if isinstance(saved, list) else []
    named = saved + os.environ.get("FILM_COMPARE_ROOTS", "").split(os.pathsep)
    return ([Path(p).expanduser() for p in named if p.strip()]
            + [Path.home() / "Downloads", Path.home() / "Videos", paths.ROOT / ("_sources" if paths.IS_WINDOWS else "sources")])


COMPARE_ROOTS = _compare_roots()


def _norm(t):
    t = unicodedata.normalize("NFKD", str(t))
    t = "".join(ch for ch in t if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9]+", ".", t.lower()).strip(".")


def compare_candidates(cfg, d):
    """Other releases of the same film in COMPARE_ROOTS (title + year from the name), without the source and yours."""
    name = cfg.get("name", d.name)
    m = re.match(r"^(.+?)\.((?:19|20)\d\d)\.", name)
    if not m:
        return []
    key = _norm(m.group(1)) + "." + m.group(2)
    skip = {os.path.normcase(str(Path(cfg.get("source", "")).resolve()))}
    out = []
    for root in COMPARE_ROOTS:
        if not root.is_dir():
            continue
        for p in list(root.glob("*.mkv")) + list(root.glob("*/*.mkv")) + list(root.glob("*.mp4")) + list(root.glob("*/*.mp4")):
            try:
                if key in _norm(p.name) and os.path.normcase(str(p.resolve())) not in skip and "sample" not in p.name.lower():
                    out.append(p)
            except OSError:
                pass
    seen, res = set(), []
    for p in sorted(out, key=lambda x: x.name.lower()):
        if p.name.lower() not in seen:
            seen.add(p.name.lower())
            res.append(p)
    return res


def compare_offset(src, other):
    """Frame offset of another encode against the source (vs/offset_find.py). (frames, confidence) or (None, 0)."""
    print('  %s: looking for offset from source (~1-2 min; indexes on first run)...' % Path(other).name, flush=True)
    r = subprocess.run([str(paths.VSPY), str(paths.ENGINE_DIR / "vs" / "offset_find.py"), str(src), str(other)],
                       capture_output=True, text=True, errors="replace")
    m = re.search(r"OFFSET (-?\d+) ([\d.]+)", r.stdout or "")
    if not m:
        print("  couldn't measure: %s" % ((r.stderr or "").strip().splitlines() or ["?"])[-1])
        return None, 0.0
    return int(m.group(1)), float(m.group(2))


def _group_of(path):
    n = Path(path).stem
    return n.rsplit("-", 1)[-1] if "-" in n else n[:20]


# ---------------------------------------------------------------- release names
VIDEO_EXT = re.compile(r"(?i)\.(?:mkv|mp4|m2ts|ts|avi|mov|vob|iso|mpls)$")
_RELEASE = re.compile(r"(?i)(?<![a-z0-9])(?:\d{3,4}[pi]|remux|blu-?ray|web-?dl|web-?rip|dvd\w*|hdtv)(?![a-z0-9])")
# Last part of a name without a group: "...DTS-HD", "...WEB-DL", "...Blu-ray".
_NOT_A_GROUP = {"hd", "dl", "ray", "rip", "es", "x", "ma", "hra", "ex", "r", "remux"}


def _name_key(name):
    return re.sub(r"[\W_]+", "", VIDEO_EXT.sub("", str(name).strip()).casefold())


def release_name(path):
    """Release name of a file: its stem, or its folder when the folder carries the same or the only release name."""
    parts = [p for p in re.split(r"[\\/]+", str(path or "").strip()) if p]
    if not parts:
        return ""
    stem = VIDEO_EXT.sub("", parts[-1])
    folders = [p for p in parts[:-1] if p.upper() not in ("BDMV", "STREAM", "PLAYLIST")]
    folder = folders[-1] if folders else ""
    if folder and _RELEASE.search(folder):
        if _name_key(folder).endswith(_name_key(stem)) or not _RELEASE.search(stem):
            return folder
    return stem


def release_group(name):
    """Group at the end of a release name ("LK@GRPB", "FFansDIY@至尊宝"), or "" when the name has none."""
    name = VIDEO_EXT.sub("", str(name).strip())
    name = re.sub(r"\s*\(\d+\)$|\[[^\]]*\]$", "", name).strip()
    group = name.rpartition("-")[2].strip() if "-" in name else ""
    if not re.fullmatch(r"[^\s.()\[\]\\/]+", group) or group.isdigit() or group.lower() in _NOT_A_GROUP:
        return ""
    return group


_OWN_GROUP = re.compile(r"(?i)(?:%s)(?:v?\d+)?" % "|".join(map(re.escape, TIER_GROUP)))


def is_own_release(name):
    """True for a release by one of the user's groups, version suffix included (-Clearv2)."""
    return bool(_OWN_GROUP.fullmatch(release_group(name)))


def release_credit(name):
    """Whom to thank for a release: its group, but never the user."""
    return "" if is_own_release(name) else release_group(name)


def _in_work_folder(path):
    root, path = (os.path.normcase(os.path.abspath(p)) for p in (paths.WORKROOT, path))
    return path.startswith(os.path.join(root, ""))


def compare_items(config):
    """[{name, label, own}] of the extra files ("path|Label|offset") of a comparison config; own: made by the user."""
    items = []
    for raw in config["extra"]:
        path, *rest = raw.split("|")
        # as compare_tool.py reads it: a number without a sign right after the path is a name
        if rest and re.fullmatch(r"\s*[+-]?\d+\s*" if len(rest) > 1 else r"\s*[+-]\d+\s*", rest[-1]):
            rest.pop()
        name = release_name(path)
        label = " ".join("|".join(rest).strip(" |").split())
        label = re.sub(r"(?:\s*(?:@\d+==?\d+|\^[-+\d.,]+))+$", "", label)      # frame and picture moves of compare_tool.py
        items.append({"name": name, "label": label or release_group(name) or name,
                      "own": is_own_release(name) or _in_work_folder(path)})
    return items


# ---------------------------------------------------------------- comparison config and history
def compare_config_from_vpy(cfg, d):
    """Recover the extra-source list from a compare.vpy generated before
    cfg["compare"] was persisted. Old app invocations passed extras directly,
    so the script has the labels/offsets but film.json does not."""
    try:
        text = (Path(d) / "compare.vpy").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    paths, named, outputs, offsets = {}, {}, {}, {}
    for m in re.finditer(r'^c(\d+) = core\.(?:ffms2\.Source|bs\.VideoSource)\(r"(.*?)"', text, re.M):
        paths[int(m.group(1))] = m.group(2)
    for m in re.finditer(r'^_g(\d+) = _rp\.run_path\(r"(.*?)"\)', text, re.M):
        paths[int(m.group(1))] = m.group(2)
    for m in re.finditer(r'^clips\[(\d+)\] = _label\(clips\[\d+\], r"(.*)" \+ _sfx\[\d+\], _h\)', text, re.M):
        named[int(m.group(1))] = m.group(2)
    for m in re.finditer(r'^_out\(clips\[(\d+)\], \d+, "(.*)" \+ _sfx\[\d+\]\)', text, re.M):
        outputs[int(m.group(1))] = m.group(2)
    for m in re.finditer(r'^c(\d+) = c\1\[(\d+):\]', text, re.M):
        offsets[int(m.group(1))] = int(m.group(2))
    for m in re.finditer(r'^c(\d+) = core\.std\.BlankClip\(c\1, length=(\d+)\) \+ c\1', text, re.M):
        offsets[int(m.group(1))] = -int(m.group(2))
    final = Path(d) / (str(cfg.get("name") or Path(d).name) + ".mkv")
    own = {os.path.normcase(os.path.normpath(str(x))) for x in (cfg.get("source"), final)}
    if os.path.normcase(os.path.normpath(str(final))) not in {os.path.normcase(os.path.normpath(x)) for x in paths.values()}:
        # the film folder was moved or copied: the script has the final's old path
        moved = next((paths[k] for k in sorted(paths) if re.split(r"[\\/]", paths[k])[-1].lower() == final.name.lower()), None)
        if moved:
            own.add(os.path.normcase(os.path.normpath(moved)))
    extra, baked = [], False
    for k in sorted(paths):
        p = paths[k]
        if os.path.normcase(os.path.normpath(p)) in own:
            continue
        if Path(p).name.lower() in ("bake.vpy", BAKED_VIEW):
            baked = True
            continue
        label = named.get(k) or outputs.get(k) or _group_of(p)
        off = offsets.get(k)
        extra.append(p + ("|" + label if label else "") + ("|%+d" % (off or 0) if off or re.fullmatch(r"[+-]?\d+", label) else ""))
    return {"baked": baked, "extra": extra, "labels": bool(named)}


def compare_config_for_state(cfg, d):
    raw = cfg.get("compare")
    if isinstance(raw, dict):
        return {"baked": bool(raw.get("baked")),
                "extra": [str(x) for x in raw.get("extra") or [] if isinstance(x, str)],
                "labels": raw.get("labels") is not False}
    return compare_config_from_vpy(cfg, d)


COMPARE_HISTORY_LIMIT = 24


def compare_history_clean(raw):
    """Normalize the per-film comparison history stored in film.json."""
    out = []
    if not isinstance(raw, list):
        return out
    for item in raw:
        if not isinstance(item, dict) or not isinstance(item.get("extra"), list):
            continue
        extra = [str(x) for x in item["extra"] if isinstance(x, str)]
        entry = {"baked": bool(item.get("baked")), "extra": extra,
                 "labels": item.get("labels") is not False}
        at = item.get("at")
        if isinstance(at, str) and at:
            entry["at"] = at
        out.append(entry)
    return out[:COMPARE_HISTORY_LIMIT]


def _compare_history_key(entry):
    return json.dumps([bool(entry.get("baked")), entry.get("labels") is not False,
                       [str(x) for x in entry.get("extra") or []]],
                      ensure_ascii=False, separators=(",", ":"))


def _compared_files(entry):
    return [x.split("|")[0] for x in entry.get("extra") or []]


def _compare_history_record(cfg, compare_cfg, trying=False):
    """Keep each distinct applied comparison for this film, newest first."""
    if not compare_cfg.get("extra") and not compare_cfg.get("baked"):
        return False
    now = datetime.now().isoformat(timespec="seconds")
    key = _compare_history_key(compare_cfg)
    kept = [entry for entry in compare_history_clean(cfg.get("compare_history"))
            if _compare_history_key(entry) != key]
    # While frames are being tried out, the last try replaces the one before it: only another choice of files is new.
    if kept and trying and _compared_files(kept[0]) == _compared_files(compare_cfg):
        kept.pop(0)
    kept.insert(0, {"baked": bool(compare_cfg["baked"]), "extra": list(compare_cfg["extra"]),
                    "labels": compare_cfg.get("labels") is not False, "at": now})
    kept = kept[:COMPARE_HISTORY_LIMIT]
    if cfg.get("compare_history") != kept:
        cfg["compare_history"] = kept
        return True
    return False


def compare_history_for_state(cfg, d):
    """Saved history, or the current saved compare as the first entry for older films."""
    history = compare_history_clean(cfg.get("compare_history"))
    if history:
        return history
    current = compare_config_for_state(cfg, d)
    if current and (current.get("extra") or current.get("baked")):
        return [current]
    return []


def _compare_crop(cfg, a):
    cl, cr, ct, cb = (cfg.get("video") or {}).get("crop") or [0, 0, 0, 0]
    return a.crop or "%d,%d,%d,%d" % (ct, cb, cl, cr)       # top,bottom,left,right


def _aligned(a, cfg, d, final, crop, extra):
    """The extra files with the frames and the position compare_tool.py measured for them."""
    if not extra:
        die("add a release to compare with first")
    if fps_ratio(cfg) != 1:
        die("deinterlacing changed the frame rate, so the files have to be aligned by hand")
    cmd = compare_command(a, d, crop, [cfg["source"] + "|Source", str(final) + "|Encode"] + extra, "--align", "--no-open")
    found = {}
    # Its lines go on to the log, where the app follows them.
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace") as child:
        for line in child.stdout:
            if line.startswith("ALIGNED "):
                item = json.loads(line[8:])
                found[os.path.normcase(item["path"])] = item
            else:
                print(line.rstrip("\n"), flush=True)
    if child.returncode:
        die("the files could not be aligned (see above)")
    out, said = [], []
    for raw in extra:
        item = found.get(os.path.normcase(raw.split("|")[0]))
        out.append(item["line"] if item else raw)
        said.append({"line": out[-1], "problem": item["problem"] if item else "the file is not there", "remark": item["remark"] if item else ""})
    print("ALIGNED " + json.dumps(said), flush=True)
    return out


def cmd_compare(a):
    cfg, d = load_film(a.dir)
    final = d / (cfg["name"] + ".mkv")
    if not final.is_file():
        tdir = d / "tests"
        tvpy = tdir / "compare_files.vpy"
        if tvpy.is_file() or (tdir / "compare_files.txt").is_file():
            refreshed = refresh_compare_script(tdir)
            if tvpy.is_file():
                if refreshed:
                    print('updated tests\\compare_files.vpy to the current script')
                print('not a final encode yet -> opening the tests: %s' % tvpy)
                _vsview_open(tvpy)
                return
        die("can't find %s (run film mux first, or film test for variants)" % final)
    inf = cfg.get("info") or {}
    fel = inf.get("dv_profile") == 7 and str(inf.get("dv_el") or "").upper() == "FEL"
    extra = []
    for x in (getattr(a, "extra", None) or []):
        pth, _, lab = x.partition("|")   # '|' cannot appear in a Windows path
        px = Path(pth.strip().strip('"'))
        if not px.is_file():        # a deleted download must not stop the others; it stays in the list
            print("WARNING: not there any more, left out: %s" % px)
        extra.append(str(px.resolve()) + ("|" + lab.strip() if lab.strip() else ""))
    want_baked = bool(getattr(a, "baked", False))
    update_only = bool(getattr(a, "update", False))
    prev = cfg.get("compare") or {}
    # no files on the command line: ask for them (and remember them for next time)
    if not extra and not want_baked and (sys.stdin.isatty() or os.environ.get("FILM_ASK") == "1") and not getattr(a, "no_ask", False):
        print("compare: %s" % cfg["name"])
        reuse = False
        if prev.get("extra") or prev.get("baked"):
            desc = ", ".join(([ 'baked source'] if prev.get("baked") else []) +
                             ["%s%s" % (x.split("|")[1] if "|" in x else Path(x).stem,
                                        (" " + x.split("|")[2]) if x.count("|") >= 2 else "") for x in prev.get("extra") or []])
            reuse = ask('last time: %s. Same? (Enter = yes, n = choose again)' % desc, "y").lower().startswith(("d", "y"))
        if reuse:
            want_baked = bool(prev.get("baked")) and fel
            extra = [x for x in (prev.get("extra") or []) if Path(x.split("|")[0]).is_file()]
        else:
            if fel:
                want_baked = ask('source is DV FEL: also add the baked source (BL+EL)? (Enter = yes, n = no)', "y").lower().startswith(("d", "y"))
            cands = compare_candidates(cfg, d)
            if cands:
                print("other releases found:")
                for k, p in enumerate(cands, 1):
                    try:
                        sz = _fmt_size(p.stat().st_size)
                    except OSError:
                        sz = "?"
                    print("  %d. %s  (%s, %s)" % (k, p.name, sz, p.parent))
            r = ask('which ones do I add? (e.g. 1,2 or a path dragged here; Enter = none)', "")
            picks = []
            for tok in [t.strip().strip('"') for t in re.split(r"[,;]", r) if t.strip()]:
                if tok.isdigit() and 1 <= int(tok) <= len(cands):
                    picks.append(cands[int(tok) - 1])
                elif Path(tok).is_file():
                    picks.append(Path(tok))
                else:
                    print("  ignored: %s" % tok)
            for p in picks:
                off, conf = compare_offset(cfg["source"], p)
                if off is None or conf < 0.9:
                    v = ask('  %s: offset uncertain (%s). How many frames? (+N = it has N extra frames at the start)' % (
                        p.name, "%+d" % off if off is not None else "?"), str(off or 0))
                    try:
                        off = int(v)
                    except ValueError:
                        off = 0
                else:
                    print("  %s: offset %+d frames (safe, %.3f)" % (_group_of(p), off, conf))
                extra.append("%s|%s%s" % (p.resolve(), _group_of(p), ("|%+d" % off) if off else ""))
        if not getattr(a, "no_labels", False):
            lab_prev = prev.get("labels", True)
            r = ask('text on image (name, frame, frame type)? (y = with text, n = clean image; Enter = %s)'
                    % ('with text' if lab_prev else 'no text'), "y" if lab_prev else "n")
            a.no_labels = r.strip().lower().startswith("n")
        cfg["compare"] = {"baked": want_baked, "extra": extra, "labels": not a.no_labels}
        save_film(cfg, d)
    crop = _compare_crop(cfg, a)
    if getattr(a, "align", False):
        extra = _aligned(a, cfg, d, final, crop, extra)
    # Explicit app/CLI arguments must also survive reload (including an empty
    # list, which clears old extras). Previously only the interactive branch
    # wrote cfg["compare"], so the UI reopened with an empty editor.
    compare_cfg = {"baked": want_baked, "extra": extra, "labels": not a.no_labels}
    history_changed = _compare_history_record(cfg, compare_cfg, trying=update_only)
    if cfg.get("compare") != compare_cfg or history_changed:
        cfg["compare"] = compare_cfg
        save_film(cfg, d)
    src_lab = (a.names[0] if a.names else "")
    fin_lab = (a.names[1] if a.names and len(a.names) > 1 else "")
    baked = []
    if want_baked:
        baked = [str(compare_baked_vpy(cfg, d)) + "|" + (src_lab + " (baked)" if src_lab else "Source (baked)")]
    inputs = [cfg["source"] + "|" + (src_lab or "Source"), *baked,
              str(final) + "|" + (fin_lab or name_group(cfg["name"])[0])] + extra
    cmd = compare_command(a, d, crop, inputs, *(["--no-open"] if update_only else []))
    print('compare: source%s + %s%s' % (' + baked source' if baked else "", final.name, "".join(" + " + Path(x.split("|")[0]).name for x in extra)))
    if fps_ratio(cfg) != 1:
        print("WARNING: deinterlacing changed the frame rate, so frame N of the source is not frame N of the encode")
    run(cmd, capture=False, check=True)


@edits_film
def cmd_link_add(a):
    """Add a slow.pics link to film.json -> links.slowpics[], and what was compared to links.slowpics_meta."""
    cfg, d = load_film(a.dir)
    url = a.url.strip().rstrip("/")
    if not re.fullmatch(r"https://slow\.pics/c/[A-Za-z0-9]+", url):
        die("link slow.pics invalid: %s" % a.url)
    links = cfg.get("links")
    if not isinstance(links, dict):
        links = {}
        cfg["links"] = links
    urls = links.get("slowpics")
    if not isinstance(urls, list):
        urls = []
        links["slowpics"] = urls
    if url in urls:
        print('slowpics link already saved: %s' % url)
        return
    urls.append(url)
    config = compare_config_for_state(cfg, d)
    if config:                                 # unknown is not the same as only source and encode
        meta = links.get("slowpics_meta")
        if not isinstance(meta, dict):
            meta = links["slowpics_meta"] = {}
        meta[url] = {"labels": [x["label"] for x in compare_items(config)], "baked": config["baked"],
                     "at": datetime.now().isoformat(timespec="seconds")}
    save_film(cfg, d)
    print('slowpics link saved: %s' % url)
