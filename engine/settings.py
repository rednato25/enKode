"""film tune, film set and film copy-settings: validated edits of film.json."""
from __future__ import annotations

import contextlib
import io
import json
import re
import sys
from datetime import datetime
from pathlib import Path

from . import paths
from .core import die, num
from .config import (
    TUNE_NOTES, TUNE_NOTES_X264, TUNE_X264, TUNE_X265, _set_bool, default_tune, edits_film, film_lock,
    film_p7fel, film_rc, film_tier, film_tune, fps_ratio, load_film, read_film, save_film, tune_str,
)
from .audio import _apply_audio_field, _validate_audio_entry, measure_before_nudge, remove_added_audio
from .subs import _apply_subs_field
from .vpy import resize_report, target_size, write_vpy
from .quality import picture_of, test_summary
from .history import read_recipe, recipe_path


def _test_settings(cfg):
    """What a test was measured with, as far as film set can change it."""
    v = cfg.get("video") or {}
    return json.dumps([film_tune(cfg), v.get("x265_extra") or "", v.get("preset"), picture_of(cfg)], sort_keys=True)


def _refresh_tests(cfg, d, before):
    """Judge the tests of the film again after a change they depend on, so an old recommendation does not stay."""
    if _test_settings(cfg) == before or not any((d / "tests").glob("crf_*.log")):
        return
    try:
        test_summary(cfg, d, show=False)
    except (Exception, SystemExit) as exc:
        print("warning: the tests summary was not renewed: %s" % exc)


# ---------------------------------------------------------------- tune
@edits_film
def cmd_tune(a):
    cfg, d = load_film(a.dir)
    codec = cfg.get("codec", "x265")
    v = cfg["video"]
    before = _test_settings(cfg)
    if a.reset:
        v["tune"] = default_tune(codec, film_tier(cfg))
        save_film(cfg, d)
        _refresh_tests(cfg, d, before)
        print('tune reset to default (%s): %s' % (codec, tune_str(cfg)))
        return
    if a.set:
        t = film_tune(cfg)
        base = TUNE_X264 if codec == "x264" else TUNE_X265
        for kv in a.set:
            if "=" not in kv:
                die('write key=val (e.g. aq-strength=0.9 bframes=8)')
            k, val = kv.split("=", 1)
            k = k.strip()
            if k not in TUNE_X265 and k not in TUNE_X264:
                die('unknown key: %s (keys: %s)' % (k, ", ".join(base)))
            if isinstance(base.get(k), str):
                t[k] = val
            else:
                try:
                    f = float(val)
                except ValueError:
                    die('numeric value for %s: %s' % (k, val))
                t[k] = int(f) if (isinstance(base.get(k), int) and f.is_integer()) else f
        v["tune"] = t
        save_film(cfg, d)
        _refresh_tests(cfg, d, before)
        print("tune written to film.json -> video.tune: %s" % tune_str(cfg))
        print('film test and film encode use it (now, with no extra step)')
        return
    t = film_tune(cfg)
    print("%s  (codec %s)" % (cfg.get("name", d.name), codec))
    print('now    : %s' % tune_str(cfg))
    print("default: %s  (tier %s)" % (tune_str({"codec": codec, "tier": film_tier(cfg), "video": {}}), film_tier(cfg)))
    notes = TUNE_NOTES_X264 if codec == "x264" else TUNE_NOTES
    for k in (TUNE_X264 if codec == "x264" else TUNE_X265):
        print("  %-12s %-8s %s" % (k, t.get(k, "-"), notes.get(k, "")))
    print("change: film tune aq-strength=0.85 bframes=8   |   reset: film tune --reset")


# ---------------------------------------------------------------- set
SET_RESIZE_KERNELS = ("Spline16", "Spline36", "Spline64", "Lanczos", "Bicubic", "Bilinear",
                      "Point", "Mitchell", "CatmullRom", "Hermite", "Robidoux",
                      "RobidouxSharp", "RobidouxSoft", "BicubicSharp")
SET_PRESETS = ("ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow",
               "slower", "veryslow", "placebo")
SET_DITHERS = ("error_diffusion", "ordered", "random", "none")


def now_stamp():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def edge_ranges_from(value, frames=0):
    """video.filters.edge_ranges from JSON: [{"from": 0, "to": 100, "lines": ["clip = ..."]}], sorted; dies on a mistake."""
    try:
        rows = json.loads(value.strip() or "[]") if value.strip() != "none" else []
        out = [dict({"from": int(r["from"]), "to": int(r["to"]),
                     "lines": [str(x).rstrip() for x in r["lines"] if str(x).strip()]}, **({"auto": True} if r.get("auto") else {}))
               for r in rows]
    except (ValueError, KeyError, TypeError):
        die('edge_ranges wants JSON: [{"from": 0, "to": 100, "lines": ["clip = ..."]}]')
    out.sort(key=lambda r: r["from"])
    for r in out:
        if r["from"] < 0 or r["to"] < r["from"]:
            die("edge range %d-%d: the last frame comes before the first" % (r["from"], r["to"]))
        if frames and r["to"] >= frames:
            die("edge range %d-%d: the film has %d frames, the last is %d" % (r["from"], r["to"], frames, frames - 1))
    for a, b in zip(out, out[1:]):
        if b["from"] <= a["to"]:
            die("edge ranges %d-%d and %d-%d overlap" % (a["from"], a["to"], b["from"], b["to"]))
    return out


@edits_film
def cmd_set(a):
    """Set video{} fields + title/tags/chapters in film.json (not codec/tier)."""
    cfg, d = load_film(a.dir)
    codec = cfg.get("codec", "x265")
    v = cfg["video"]
    before = _test_settings(cfg)
    changed = []
    crop_changed = False
    geometry_changed = False
    bake_changed = False
    edges_changed = False
    audio = cfg.get("audio") or []
    subs = cfg.get("subs") or []
    audio_order = None
    subs_order = None
    audio_touched = set()
    audio_invalidated = set()
    audio_removals = []
    width_set = False
    height_set = False

    measure_before_nudge(cfg, d, a.set)
    for kv in a.set:
        if "=" not in kv:
            die("write key=value (e.g. crf=18.9 crop=0,0,0,0 preset=veryslow tune.aq-strength=0.8)")
        key, value = kv.split("=", 1)
        key = key.strip()
        value = value.strip()

        if key in ("codec", "tier", "group"):
            die("%s can't be changed in-place; codec/tier can only be changed via film new" % key)

        if key == "audio.order":
            bits = [x.strip() for x in value.split(",") if x.strip() != ""]
            try:
                order = [int(x) for x in bits]
            except ValueError:
                die('audio.order wants comma-separated indices (e.g. 2,0,1)')
            if sorted(order) != list(range(len(audio))):
                die('audio.order must be a permutation of 0..%d' % (len(audio) - 1))
            audio_order = order
            changed.append("audio.order=%s" % ",".join(str(x) for x in order))
            continue
        if key.startswith("audio."):
            parts = key.split(".")
            if len(parts) != 3:
                die('audio key: audio.INDEX.FIELD=value (e.g. audio.0.lang=eng)')
            try:
                index = int(parts[1])
            except ValueError:
                die("index audio invalid: %s" % parts[1])
            if index < 0 or index >= len(audio):
                die('audio index %d invalid (track 0..%d)' % (index, len(audio) - 1))
            if parts[2] == "remove":
                if not _set_bool(value, "audio.remove"):
                    die('audio.%d.remove=true deletes the row from film.json' % index)
                if not isinstance(audio[index].get("added_from"), dict):
                    die('audio[%d] comes from the film source; set its Output to Leave out instead of removing it' % index)
                audio_removals.append(index)
                continue
            line, invalidate = _apply_audio_field(audio[index], parts[2], value)
            changed.append("audio.%d.%s" % (index, line))
            audio_touched.add(index)
            if invalidate:
                audio_invalidated.add(index)
            continue
        if key == "subs.order":
            bits = [x.strip() for x in value.split(",") if x.strip() != ""]
            try:
                order = [int(x) for x in bits]
            except ValueError:
                die('subs.order wants comma-separated indices (e.g. 2,0,1)')
            if sorted(order) != list(range(len(subs))):
                die('subs.order must be a permutation of 0..%d' % (len(subs) - 1))
            subs_order = order
            changed.append("subs.order=%s" % ",".join(str(x) for x in order))
            continue
        if key.startswith("subs."):
            parts = key.split(".")
            if len(parts) != 3:
                die('subs key: subs.INDEX.FIELD=value (e.g. subs.0.lang=eng)')
            try:
                index = int(parts[1])
            except ValueError:
                die('subs index invalid: %s' % parts[1])
            if index < 0 or index >= len(subs):
                die('subs index %d invalid (track 0..%d)' % (index, len(subs) - 1))
            line = _apply_subs_field(subs[index], parts[2], value, index)
            changed.append("subs.%d.%s" % (index, line))
            continue

        if key == "title":
            cfg["title"] = value
            changed.append("title=%s" % (value or 'empty'))
        elif key.startswith("tags."):
            field = key[5:]
            if field not in ("imdb", "tmdb", "tvdb"):
                die('unknown tag: %s (imdb, tmdb, tvdb)' % field)
            cfg.setdefault("tags", {})[field] = value
            changed.append("tags.%s=%s" % (field, value or 'empty'))
        elif key in ("chapters", "subs_auto"):
            flag = _set_bool(value, key)
            cfg[key] = flag
            changed.append("%s=%s" % (key, "true" if flag else "false"))
        elif key == "crop":
            bits = [x.strip() for x in value.replace(" ", ",").split(",") if x.strip() != ""]
            try:
                crop = [int(x) for x in bits]
            except ValueError:
                die('crop wants 4 integers: left,right,top,bottom')
            if len(crop) != 4 or any(x < 0 for x in crop):
                die('crop wants 4 positive integers: left,right,top,bottom')
            if list(v.get("crop") or [0, 0, 0, 0]) != crop:
                v["crop"] = crop
                v["crop_from"] = "manual"
                crop_changed = True
                geometry_changed = True
            changed.append("crop=%s" % ",".join(str(x) for x in crop))
        elif key in ("width", "height"):
            if not re.fullmatch(r"\d+", value) or int(value) <= 0:
                die('%s wants a positive integer' % key)
            n = int(value)
            if key == "width":
                width_set = True
            else:
                height_set = True
            if v.get(key) != n:
                v[key] = n
                geometry_changed = True
            changed.append("%s=%d" % (key, n))
        elif key == "resize":
            if value not in SET_RESIZE_KERNELS:
                die('unknown resize: %s (have: %s)' % (value, ", ".join(SET_RESIZE_KERNELS)))
            v["resize"] = value
            changed.append("resize=%s" % value)
        elif key == "preset":
            if value not in SET_PRESETS:
                die('unknown preset: %s (have: %s)' % (value, ", ".join(SET_PRESETS)))
            v["preset"] = value
            changed.append("preset=%s" % value)
        elif key == "rc":
            rc = {"crf": "crf", "2pass": "2pass", "2-pass": "2pass"}.get(value.lower())
            if not rc:
                die('rc wants crf or 2pass')
            v["rc"] = rc
            changed.append("rc=%s" % rc)
        elif key == "crf":
            try:
                crf = float(value)
            except ValueError:
                die('crf wants a number (e.g. 18.9)')
            if not 0 <= crf <= 51:
                die('crf wants 0..51')
            v["crf"] = crf
            v["rate_set"] = now_stamp()   # the user chose the rate now (state: rate_set)
            changed.append("crf=%s" % num(crf))
        elif key == "bitrate":
            try:
                bitrate = int(float(value))
            except ValueError:
                die('bitrate wants an integer (kb/s)')
            if bitrate <= 0:
                die('bitrate wants > 0')
            v["bitrate"] = bitrate
            v["rate_set"] = now_stamp()
            changed.append("bitrate=%d" % bitrate)
        elif key == "bake":
            flag = _set_bool(value, key)
            if flag and not (film_p7fel(cfg) and codec == "x265"):
                die('bake=true only for P7 FEL with codec x265')
            if bool(v.get("bake")) != flag:
                baked = bool(v.get("bake"))
                v["bake"] = flag
                bake_changed = baked != flag
            changed.append("bake=%s" % ("true" if flag else "false"))
        elif key == "max_cll":
            if value == "":
                v["max_cll"] = ""
            else:
                bits = [x.strip() for x in value.replace(" ", ",").split(",") if x.strip() != ""]
                try:
                    cll = [int(float(x)) for x in bits]
                except ValueError:
                    die("max_cll wants 'CLL,FALL' (e.g. 770,204)")
                if len(cll) != 2 or any(x < 0 for x in cll):
                    die("max_cll wants 'CLL,FALL' (e.g. 770,204)")
                v["max_cll"] = "%d,%d" % (cll[0], cll[1])
            changed.append("max_cll=%s" % (v.get("max_cll") or 'empty'))
        elif key == "dither":
            if value not in SET_DITHERS:
                die('unknown dither: %s (have: %s)' % (value, ", ".join(SET_DITHERS)))
            v["dither"] = value
            changed.append("dither=%s" % value)
        elif key == "cll_mode":
            if value not in ("full", "source", "off"):
                die('cll_mode wants full, source or off')
            v["cll_mode"] = value
            changed.append("cll_mode=%s" % value)
        elif key == "measure_cll":
            flag = _set_bool(value, key)
            v["measure_cll"] = flag
            v["cll_mode"] = "full" if flag else "off"
            changed.append("measure_cll=%s" % ("true" if flag else "false"))
        elif key == "edges":
            raw = value.strip()
            if raw.startswith("["):
                try:
                    lines = json.loads(raw)
                except Exception:
                    die('edges wants a JSON list of strings (e.g. edges=\'["clip = ..."]\')')
                if not isinstance(lines, list) or any(not isinstance(x, str) for x in lines):
                    die('edges wants a JSON list of strings')
            elif raw in ("", "none"):
                lines = []
            else:
                lines = [x.strip() for x in raw.replace("\\n", "\n").splitlines() if x.strip()]
            lines = [x.rstrip() for x in lines if x.strip()]
            flt = v.setdefault("filters", {})
            if lines:
                flt["edges"] = lines
            else:
                flt.pop("edges", None)
            edges_changed = True
            changed.append('edges=%d lines' % len(lines))
        elif key == "edge_ranges":
            flt = v.setdefault("filters", {})
            ranges = edge_ranges_from(value, int(int((cfg.get("info") or {}).get("frames") or 0) * fps_ratio(cfg)))
            if ranges:
                flt["edge_ranges"] = ranges
            else:
                flt.pop("edge_ranges", None)
            edges_changed = True
            changed.append('edge_ranges=%d' % len(ranges))
        elif key == "x265_extra":
            v["x265_extra"] = value
            changed.append("x265_extra=%s" % (value or 'empty'))
        elif key.startswith("tune."):
            tkey = key[5:]
            base = TUNE_X264 if codec == "x264" else TUNE_X265
            if tkey not in base:
                die('unknown tune key: %s (keys: %s)' % (tkey, ", ".join(base)))
            t = film_tune(cfg)
            if isinstance(base.get(tkey), str):
                t[tkey] = value
            else:
                try:
                    f = float(value)
                except ValueError:
                    die('numeric value for %s: %s' % (tkey, value))
                t[tkey] = int(f) if (isinstance(base.get(tkey), int) and f.is_integer()) else f
            v["tune"] = t
            changed.append("%s=%s" % (key, value))
        else:
            die("cheie necunoscuta: %s (am: title, tags.imdb/tmdb/tvdb, chapters, subs_auto, crop, "
                "width, height, resize, preset, rc, crf, bitrate, bake, max_cll, cll_mode, measure_cll, dither, edges, edge_ranges, "
                "x265_extra, tune.<key>, audio.INDEX.CAMP, audio.order, subs.INDEX.CAMP, subs.order)" % key)

    if audio_removals and (audio_touched or audio_invalidated or len(set(audio_removals)) != len(audio_removals)):
        die("remove audio rows in their own film set call, one index at a time")
    if audio_removals and audio_order is not None:
        die("audio.order can't be combined with audio removal in the same film set call")
    for index in sorted(audio_touched):
        _validate_audio_entry(audio[index])
    for index in audio_invalidated:
        audio[index]["done"] = False
        audio[index]["file"] = ""
    for index in sorted(audio_removals, reverse=True):
        _entry, removed_file = remove_added_audio(cfg, d, index)
        changed.append("audio.%d.remove%s" % (index, " (%s)" % removed_file if removed_file else ""))
    if audio_order is not None:
        cfg["audio"] = [audio[index] for index in audio_order]
    if subs_order is not None:
        cfg["subs"] = [subs[index] for index in subs_order]
    # a crop change recalculates width/height from the new active area (target_size):
    # x264 = active area, x265 = half of it; explicit width/height in the same
    # command always win (the app sends scaled values for a custom resize).
    if crop_changed and not (width_set and height_set):
        info = cfg.get("info") or {}
        if info.get("width") and info.get("height"):
            aw = info["width"] - v["crop"][0] - v["crop"][1]
            ah = info["height"] - v["crop"][2] - v["crop"][3]
            tw = th = None
            if aw > 0 and ah > 0:
                if width_set:
                    tw, th = target_size(codec, info, list(v["crop"]), v.get("width"))
                elif height_set:
                    th = int(v["height"])
                    tw = int(round(aw * th / ah / 2.0) * 2)
                else:
                    tw, th = target_size(codec, info, list(v["crop"]))
            if tw and th:
                if not width_set and v.get("width") != tw:
                    v["width"] = tw
                    geometry_changed = True
                    changed.append("width=%d" % tw)
                if not height_set and v.get("height") != th:
                    v["height"] = th
                    geometry_changed = True
                    changed.append("height=%d" % th)
    save_film(cfg, d)
    _refresh_tests(cfg, d, before)
    for line in changed:
        print("set: " + line)
    if crop_changed:
        print('crop changed -> run film edges and film test again (old tests use another geometry)')
    if geometry_changed:
        rr, warn = resize_report(v, cfg["info"])
        if warn:
            print(warn)
    if bake_changed and v.get("bake"):
        print('bake=true: the movie needs bake.vpy regenerated')
    if audio_invalidated:
        print('WARNING: audio reset (done=false, file=empty) for %s; run film audio --no-ask' % (
            ", ".join(str(i) for i in sorted(audio_invalidated))))
    if getattr(a, "vpy", False) or edges_changed:
        write_vpy(cfg, d)
        print('written: video.vpy')
    else:
        print('after set: film vpy  (regenerate video.vpy)')
    print('written: %s' % (d / "film.json"))
    print('for checks: film check')


# ---------------------------------------------------------------- copy-settings
COPY_FIELDS = ("tune", "rate", "filters", "crop", "audio", "subs_policy")
AUDIO_PLAN_KEYS = ("engine", "fmt", "bitrate", "extra", "downmix")


def _audio_layout(cfg):
    return [(str(e.get("src") or ""), str(e.get("label") or e.get("channels") or ""), str(e.get("lang") or "und"))
            for e in cfg.get("audio") or []]


def _source_size(cfg):
    info = cfg.get("info") or {}
    return info.get("width"), info.get("height")


def _copied(value):
    return json.loads(json.dumps(value))


def copy_settings(source, target, fields=COPY_FIELDS):
    """Copy settings from one film config to another, in place; returns (applied fields, [{field, reason}]).

    tune         video.tune, preset and x265_extra. Needs the same codec. --zones in x265_extra are frame numbers
                 of the other film: then x265_extra stays as it is (reported as tune.zones).
    rate         video.rc with crf or bitrate, recorded as chosen now (rate_set). Needs the same codec and tier.
    filters      imports, plugins, pre, post and deinterlace. The dirty_top/dirty_bottom rows need the same source
                 size (reported as filters.dirty_lines). filters.edges stays: `film edges` measures it per film.
    crop         video.crop plus the encoded size that follows from it. Needs the same source size.
    audio        engine, fmt, bitrate, extra, downmix, default and the matching texts, track by track. Needs the
                 same tracks in the same order (source codec, channels, language). Commentary names stay. A track
                 whose plan changes must be converted again; an unchanged one keeps its finished file.
    subs_policy  subs_policy (PGS from the source or not) and subs_auto. The track list itself stays.

    Values that are already the same are not rewritten, so a finished encode does not become stale for nothing.
    """
    applied, skipped = [], []
    sv, tv = source.get("video") or {}, target["video"]
    codecs = source.get("codec", "x265"), target.get("codec", "x265")
    tiers = film_tier(source), film_tier(target)
    sizes = _source_size(source), _source_size(target)
    same_size = all(sizes[0]) and sizes[0] == sizes[1]
    other_codec = "different codec (%s, here %s)" % codecs if codecs[0] != codecs[1] else ""
    other_size = "" if same_size else "different source size (%sx%s, here %sx%s)" % (sizes[0] + sizes[1])

    def skip(field, reason):
        skipped.append({"field": field, "reason": reason})

    if "tune" in fields:
        if other_codec:
            skip("tune", other_codec)
        else:
            if film_tune(source) != film_tune(target):
                tv["tune"] = _copied(film_tune(source))
            if sv.get("preset"):
                tv["preset"] = sv["preset"]
            applied.append("tune")
            if "--zones" in (sv.get("x265_extra") or ""):
                skip("tune.zones", "x265_extra has --zones with frame numbers of the other film; it was not copied")
            elif (sv.get("x265_extra") or "") != (tv.get("x265_extra") or ""):
                tv["x265_extra"] = sv.get("x265_extra") or ""
    if "rate" in fields:
        if other_codec or tiers[0] != tiers[1]:
            skip("rate", other_codec or "different tier (%s, here %s)" % tiers)
        else:
            rc = film_rc(source)
            if rc != film_rc(target):
                tv["rc"] = rc[0]
                tv["crf" if rc[0] == "crf" else "bitrate"] = rc[1]
            tv["rate_set"] = now_stamp()
            applied.append("rate")
    if "filters" in fields:
        ours, theirs = tv.setdefault("filters", {}), sv.get("filters") or {}
        rows = ("dirty_top", "dirty_bottom")
        empty = {"imports": [], "plugins": [], "pre": [], "post": [], "deinterlace": None}
        if same_size:
            empty.update(dict.fromkeys(rows, 0))
        elif any(theirs.get(key) for key in rows):
            skip("filters.dirty_lines", other_size)
        for key, nothing in empty.items():
            if (theirs.get(key) or nothing) != (ours.get(key) or nothing):
                ours[key] = _copied(theirs.get(key) or nothing)
        applied.append("filters")
    if "crop" in fields:
        if not same_size:
            skip("crop", other_size)
        else:
            crop = list(sv.get("crop") or [0, 0, 0, 0])
            if codecs[0] == codecs[1] and sv.get("width") and sv.get("height"):
                w, h = sv["width"], sv["height"]
            else:
                w, h = target_size(codecs[1], target["info"], crop)
            if (crop, w, h) != (list(tv.get("crop") or []), tv.get("width"), tv.get("height")):
                tv.update(crop=crop, width=w, height=h, crop_from="copy")
            applied.append("crop")
    if "audio" in fields:
        layouts = _audio_layout(source), _audio_layout(target)
        if not layouts[1] or layouts[0] != layouts[1]:
            skip("audio", "different audio tracks (%s, here %s)" % tuple(
                ", ".join("%s %s %s" % x for x in layout) or "none" for layout in layouts))
        else:
            for theirs, ours in zip(source["audio"], target["audio"]):
                changed = any((theirs.get(k) or None) != (ours.get(k) or None) for k in AUDIO_PLAN_KEYS)
                for key in AUDIO_PLAN_KEYS + ("suffix", "default"):
                    if key in theirs:
                        ours[key] = _copied(theirs[key])
                if changed:
                    ours.update(done=False, file="", action=theirs.get("action") or "")
                if not theirs.get("commentary") and not ours.get("commentary"):
                    for key in ("mkv_name", "desc"):
                        if key in theirs:
                            ours[key] = theirs[key]
            applied.append("audio")
    if "subs_policy" in fields:
        target["subs_policy"] = _copied(source.get("subs_policy") or {})
        if "subs_auto" in source:
            target["subs_auto"] = source["subs_auto"]
        applied.append("subs_policy")
    return applied, skipped


def find_film(folder):
    """Film folder from a path or a name in the work folder; ValueError when it has no film.json."""
    for d in (paths.WORKROOT / folder, Path(folder)):
        if (d / "film.json").is_file():
            return d.resolve()
    raise ValueError("can't find film.json for %s" % folder)


def find_settings(name):
    """Where settings can be copied from: a film folder, or the recipe of a release whose folder is gone."""
    try:
        return find_film(name)
    except ValueError:
        return recipe_path(read_recipe(name)["name"])


def read_settings(source):
    """film.json of what find_settings gave."""
    source = Path(source)
    return read_recipe(source)["film"] if source.is_file() else read_film(source)


def copy_settings_to(source, folder, fields=COPY_FIELDS):
    """copy_settings into one film folder: saves film.json and regenerates video.vpy.
    Returns {dir, applied, skipped, error}; never raises for a bad target."""
    row = {"dir": str(folder), "applied": [], "skipped": [], "error": None}
    try:
        d = find_film(folder)
        row["dir"] = str(d)
        if d == source:
            raise ValueError("this is the film the settings come from")
        theirs = read_settings(source)
        with film_lock(d):
            cfg = read_film(d)
            applied, skipped = copy_settings(theirs, cfg, fields)
            if applied:
                save_film(cfg, d)
                write_vpy(cfg, d)
        row.update(applied=applied, skipped=skipped)
    except Exception as exc:
        row["error"] = ("film.json has no %s" % exc) if isinstance(exc, KeyError) else str(exc) or type(exc).__name__
    return row


def cmd_copy_settings(a):
    """film copy-settings --from A --to B C ...; exit 2 when some targets failed, 1 when all did."""
    fields = [x.strip().lower() for x in (a.fields or ",".join(COPY_FIELDS)).split(",") if x.strip()]
    bad = [x for x in fields if x not in COPY_FIELDS]
    if bad or not fields:
        die('unknown field in --fields: %s (have: %s)' % (", ".join(bad) or "none", ", ".join(COPY_FIELDS)))
    try:
        source = find_settings(a.source)
        read_settings(source)
    except ValueError as exc:
        die("copy-settings --from: %s" % exc)
    noise = io.StringIO()
    with contextlib.redirect_stdout(noise):   # --json must stay pure JSON
        rows = [copy_settings_to(source, folder, fields) for folder in a.to]
    if a.json:
        print(json.dumps(rows, ensure_ascii=False, indent=1))
    else:
        for row in rows:
            print("%s: %s" % (Path(row["dir"]).name, "ERROR: " + row["error"] if row["error"] else
                              "copied " + (", ".join(row["applied"]) or "nothing")))
            for x in row["skipped"]:
                print("  skipped %s: %s" % (x["field"], x["reason"]))
    failed = sum(1 for row in rows if row["error"])
    if failed:
        sys.exit(1 if failed == len(rows) else 2)
