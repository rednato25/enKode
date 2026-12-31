"""Creating films: new (one source), newbatch (several sources) and suggest-names."""
from __future__ import annotations

import argparse
import contextlib
import io
import json
import os
import time
import re
import subprocess
import sys
from datetime import datetime
from pathlib import Path

from . import indexing, paths
from .core import ask, atomic_write_text, die, lower_priority, num, progress_line
from .config import (
    COMPACT_KBPS, MASTER_DISPLAY, film_rc, group_for, group_tier, name_group, output_fps_float, rc_str, read_film,
    save_film, tune_str, update_film,
)
from .probe import (
    chapter_times, dv_info, extract_chapters_xml, join_release_name, odd_pixels, picture_class, probe_source, release_parts, write_qpfile,
)
from .audio import build_audio_entries, fill_delays, find_dual_mono, load_audio_defaults, name_tags_by_language, region_languages
from .langs import language_base_code
from .subs import cmd_subs_source
from .vpy import is_uhd, resize_report, target_size, write_vpy
from .edges import autocrop_probe, crop_scan
from .interlace import can_be_interlaced, detect_and_print, scan_record
from .hdr import has_hdr10plus, static_hdr
from .mux import _norm_imdb, _norm_tmdb, _norm_tvdb
from .encoder_defaults import new_film_tune
from .jobs_queue import queue_add, queue_test_line
from .settings import COPY_FIELDS, copy_settings_to, find_settings, read_settings


# The CRF is not copied to a new film: the user picks it, after the film's own tests.
CREATE_COPY_FIELDS = tuple(f for f in COPY_FIELDS if f != "rate")


def _check_source(inf):
    if inf["dv_profile"] == 5:
        die("Dolby Vision profile 5 is not supported: IPT-PQ-C2 without an HDR10 base layer; "
            "encoding it like HDR10 gives green/purple video")


def default_codec(inf):
    """x264 cannot carry HDR; for SDR film, also from a UHD disc, the trackers ask for x264."""
    return "x265" if inf.get("hdr10") or inf.get("dv_profile") else "x264"


def release_name_parts(src, inf, codec, group, audio="", dv=False, series=False):
    """All parts of the proposed release name; join_release_name(parts) is the name."""
    parts = release_parts(src.name, src.parent, series)
    source = "UHD.BluRay" if is_uhd(inf) else "BluRay"
    # an episode may be called just "ep1.mkv" while its folder says WEB-DL
    said = "." + src.name + "." + (src.parent.name + "." if parts["episode"] else "")
    if re.search(r"(?i)[.\- ](WEB-?DL|WEBRip|WEB)[.\- ]", said):
        source = "WEBRip"   # an encode of a WEB-DL is a WEBRip (release naming)
    # the tag describes the final file: DV.HDR10 / HDR10 (HDR source without DV) / HDR10+ when it is kept
    hdr = ("DV.HDR10" if dv else "HDR10") if inf["hdr10"] else ("DV" if dv else "")
    if inf["hdr10"] and inf.get("hdr10plus") and codec == "x265":
        hdr += "+"   # HDR10+ is kept in the encode (hdr10plus_tool injects it at mux)
    return {"title": parts["title"], "year": parts["year"], "season": parts["season"], "episode": parts["number"],
            "edition": parts["edition"], "resolution": "%dp" % min(1080, picture_class(inf["width"], inf["height"])),
            "source": source, "hdr": hdr, "audio": audio, "codec": codec, "group": group}


def dv_line(dv):
    """What the ten seconds of Dolby Vision metadata say: "P7 FEL, L1 1000/90 nits, L5 top 42 bottom 42 left 0 right 0"."""
    l5 = dv.get("l5")
    area = "top %(top)d bottom %(bottom)d left %(left)d right %(right)d" % l5 if l5 else "changes between scenes" if dv.get("l5_varies") else "not set"
    return "P%d%s, L1 %.0f/%.0f nits, L5 %s" % (dv.get("profile", 0), " " + dv["el"] if dv.get("el") else "", dv.get("l1_cll", 0), dv.get("l1_fall", 0), area)


def _check_name(name):
    if not name or re.search(r'[<>:"/\\|?*\x00-\x1f]', name) or name != name.strip(" .") or name in (".", ".."):
        die('bad release name: %r (no < > : " / \\ | ? * and no space or dot at the ends)' % name)


def _check_create_options(a):
    """Refuse wrong options before any film is created."""
    tests = getattr(a, "queue_tests", None)
    if tests is not None:
        if getattr(a, "queue", False):
            die("--queue and --queue-tests don't go together: choose the CRF after the tests, then queue the encode")
        queue_test_line("", "crf", tests)
    if getattr(a, "copy_from", None):
        try:
            a.copy_from = str(find_settings(a.copy_from))
            read_settings(a.copy_from)
        except ValueError as exc:
            die("--copy-from: %s" % exc)


def cmd_new(a):
    _check_create_options(a)
    lower_priority()   # creation may run next to an encode; the child processes inherit it
    src = Path(a.remux).resolve()
    if not src.is_file():
        die("can't find source: %s" % src)
    inf = probe_source(src)
    _check_source(inf)
    if odd_pixels(inf.get("sar")):
        print("WARNING: the pixels of this source are not square (%s): film check refuses the encode, it would look squeezed" % inf["sar"])
    codec = a.codec or default_codec(inf)

    dv = None
    if inf["dv_profile"]:
        dur = inf.get("duration") or 0
        seek = int(min(600, max(10, dur * 0.33))) if dur > 30 else 0
        dv = dv_info(src, Path(a.dir) if a.dir else paths.TEMPROOT, seek=seek)
        if dv and dv.get("frames") and dv.get("_full_rpu"):
            inf["frames"] = int(dv["frames"])

    deint = detect_and_print(src, inf) if can_be_interlaced(inf) else None
    # crop: --crop "left,right,top,bottom", else measured on bright frames, else (no measurement) from L5 of the DV metadata.
    # L5 comes from ten seconds of film here: alone it would cut the IMAX scenes, or leave bars it does not mention.
    crop, crop_from, scan = [0, 0, 0, 0], "manual", None
    indexer = "ffms2" if indexing.suits(inf) else None
    if a.crop:
        p = [int(x) for x in a.crop.split(",")]
        if len(p) != 4:
            die('--crop wants 4 numbers: left,right,top,bottom')
        crop = p
    else:
        l5 = (dv or {}).get("l5")
        ac = {"ok": False, "msg": "not measured (--no-autocrop)"}
        if not getattr(a, "no_autocrop", False):
            if indexer:
                t0 = time.time()
                if not indexing.prepare(src, lambda p: print(progress_line("Crop: indexing source", p, 100, t0=t0), flush=True)):
                    indexer = None
            ac = autocrop_probe(src, ffms2=True) if indexer else autocrop_probe(src)
            if indexer and (not ac.get("ok") or not indexing.sees_whole_film(
                    ac.get("total", 0), inf["frames"], inf.get("frames_counted"))):
                print("FFMS2 does not see the whole film (%s of %s frames): using BestSource" % (ac.get("total", 0), inf["frames"]))
                indexer, ac = None, autocrop_probe(src)
        if ac.get("ok"):
            crop, crop_from, scan = ac["crop"], "auto", crop_scan(ac, l5)
            print('auto crop: %s (left,right,top,bottom) from %d bright frames -> %dx%d' % (
                crop, ac["frames"], ac["active"][0], ac["active"][1]))
            for nt in scan["notes"]:
                print('  WARNING ' + nt)
        elif l5:
            crop, crop_from = [l5["left"], l5["right"], l5["top"], l5["bottom"]], "L5"
            scan = {"crop": crop, "frames": 0, "varies": False, "notes": [
                "the crop comes from ten seconds of the Dolby Vision metadata, not from the picture: look at Before/after crop"]}
            print("crop from the Dolby Vision metadata: %s (%s)" % (crop, ac.get("msg", "?")))
        else:
            print('auto crop: ' + ac.get("msg", "?") + ' -> 0,0,0,0 (check in film view)')

    fel = bool(dv and dv.get("profile") == 7 and dv.get("el") == "FEL")
    bake = (codec == "x265" and fel) or False
    if a.no_bake:
        bake = False
    crf = float(a.crf) if a.crf else (19.0 if codec == "x265" else 19.9)
    # tier -> group: compact = Small (2-pass), transparent = Clear (CRF). The old --group still works.
    tier = getattr(a, "tier", None) or (group_tier(a.group) if a.group else None)
    bitrate = int(a.bitrate) if getattr(a, "bitrate", None) else COMPACT_KBPS
    group = a.group or group_for(tier or "transparent")

    # HDR metadata
    max_cll = ""
    found = static_hdr(src) if inf["hdr10"] and not (inf["md"] and inf["cll"]) else {}   # discs: only in the stream
    if dv and dv.get("l1_cll"):
        max_cll = "%d,%d" % (round(dv["l1_cll"]), round(dv["l1_fall"]))
    elif inf["cll"]:
        max_cll = "%d,%d" % inf["cll"]
    elif found.get("max_cll"):
        max_cll = found["max_cll"]
    master = inf["md"] or found.get("master_display") or (MASTER_DISPLAY if dv else "")

    # audio plan
    aud = inf["audio"]
    adef = load_audio_defaults()
    audio_tier = tier if tier in ("compact", "transparent") else "transparent"
    original = getattr(a, "language", None) or ""
    audio, pi = build_audio_entries(aud, audio_tier, adef, original)
    regions = region_languages(src)
    for e in audio:
        tag = regions.get(e["track"])
        if tag and language_base_code(tag) == language_base_code(e["lang"]):
            e["lang"] = tag

    inf["hdr10plus"] = bool(inf.get("hdr10")) and has_hdr10plus(src)
    if inf["hdr10plus"]:
        print('source has HDR10+ (dynamic metadata): kept with x265 (injected at mux), lost with x264')

    def suggest_name(codec_, group_):
        p_audio = audio[pi]["suffix"] if pi < len(audio) else ""
        return join_release_name(release_name_parts(src, inf, codec_, group_, p_audio, bool(dv)))

    name = a.name or suggest_name(codec, group)
    w, h = target_size(codec, inf, crop, a.width)

    # tags: from flags or asked at the end of the questions (Enter = add them later with film tags)
    tg_imdb = getattr(a, "imdb", None)
    tg_tmdb = getattr(a, "tmdb", None)
    tg_tvdb = getattr(a, "tvdb", None)

    # the questions (as in 00-plan): only when run interactively; Enter = the suggested value
    if (sys.stdin.isatty() or os.environ.get("FILM_ASK") == "1") and not a.no_ask:
        print("")
        print('Detected: %dx%d, %s fps, %d frames, %s %s%s' % (
            inf["width"], inf["height"], inf["fps"], inf["frames"], inf["vcodec"], inf["vprofile"] or "",
            ", HDR10" if inf["hdr10"] else ""))
        if dv:
            print("DV: " + dv_line(dv))
        _tries = 0
        while tier not in ("compact", "transparent"):
            _tries += 1
            if _tries > 5:
                die('missing tier: answer c or t (or pass --tier compact|transparent)')
            t_ = ask("Tier: c = compact (2-pass), t = transparent (CRF)", "").strip().lower()
            tier = {"c": "compact", "compact": "compact", "t": "transparent", "transparent": "transparent"}.get(t_)
        group = a.group or group_for(tier)
        c = ask("Codec (x265/x264)", codec).lower()
        if c in ("x265", "x264"):
            codec = c
        w, h = target_size(codec, inf, crop, a.width)
        if codec == "x265" and fel:
            b = ask("Bake FEL? (y/n)", "y").lower()
            bake = not b.startswith("n")
        elif codec == "x264":
            bake = False
        if tier == "transparent":
            try:
                crf = float(ask("CRF", num(crf)))
            except ValueError:
                pass
        else:
            try:
                bitrate = int(float(ask("Bitrate video kb/s (2-pass)", bitrate)))
            except ValueError:
                pass
        cc = ask('Crop left,right,top,bottom', ",".join(str(x) for x in crop))
        try:
            p = [int(x) for x in cc.split(",")]
            if len(p) == 4:
                if p != crop:
                    crop_from = "manual"
                crop = p
                w, h = target_size(codec, inf, crop, a.width)
        except ValueError:
            pass
        name = ask("Release name", suggest_name(codec, group) if not a.name else name)
        print('Container tags (Enter = empty; set them anytime with: film tags):')
        if not tg_imdb:
            ti = ask('IMDb (tt... or link)', "").strip()
            if ti:
                tg_imdb = ti
        if tg_imdb:
            if not tg_tmdb:
                tg_tmdb = ask('TMDb (movie/123, tv/123 or link)', "").strip() or None
            if tg_tvdb is None and tg_tmdb:
                tg_tvdb = ask("TVDB (id or movies/...; Enter = don't set)", "").strip()

    tier = tier or group_tier(name_group(name)[0]) or "transparent"
    if tier != audio_tier:
        audio, pi = build_audio_entries(aud, tier, adef, original)
    _check_name(name)
    d = Path(a.dir).resolve() if a.dir else (paths.WORKROOT / name)
    if d in getattr(a, "_batch_dirs", ()):
        die('another file of this batch already became %s' % d.name)
    d.mkdir(parents=True, exist_ok=True)
    (d / "subs").mkdir(exist_ok=True)
    (d / "audio").mkdir(exist_ok=True)
    cfgp = d / "film.json"
    if cfgp.exists() and not a.force:
        die('film.json already exists in %s (use --force to overwrite it)' % d)

    cfg = {
        "name": name,
        "source": str(src),
        "codec": codec,
        "tier": tier,
        "created": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "video": {
            "crop": crop, "crop_from": crop_from,
            "width": w, "height": h,
            "resize": "Spline36",
            "rc": "2pass" if tier == "compact" else "crf",
            "bitrate": bitrate if tier == "compact" else None,
            "crf": crf,
            "preset": a.preset or "veryslow",
            "bake": bool(bake),
            **({"indexer": indexer} if indexer else {}),
            "hdr": bool(inf["hdr10"]),
            "dv": bool(dv),
            "max_cll": max_cll,
            "max_cll_from": ("rpu_full" if (dv and dv.get("_full_rpu")) else ("rpu_10s" if dv else
                             ("ffprobe" if inf["cll"] else "source" if max_cll else 'missing'))),
            "master_display": master,
            "tune": new_film_tune(codec, tier),
            "dither": "error_diffusion",
            "measure_cll": bool(inf["hdr10"]),
            "cll_mode": "full" if inf["hdr10"] else "off",
            "x265_extra": "",
            "filters": {"imports": [], "plugins": [], "pre": [], "post": [], "dirty_top": 0,
                        "dirty_bottom": 0, "deinterlace": deint["deinterlace"] if deint else None},
        },
        "info": {
            "width": inf["width"], "height": inf["height"], "fps": inf["fps"], "frames": inf["frames"],
            "frames_counted": bool(inf.get("frames_counted")),
            "dv_profile": dv.get("profile") if dv else None,
            "hdr10plus": bool(inf.get("hdr10plus")),
            "dv_el": dv.get("el") if dv else None,
            "l1_cll": dv.get("l1_cll") if dv else None,
            "l1_fall": dv.get("l1_fall") if dv else None,
            "l5": dv.get("l5") if dv else None,
            "video_seconds": inf.get("video_seconds"),
            "sar": inf.get("sar") or None,
        },
        "interlace_scan": scan_record(deint) if deint else None,
        "crop_scan": scan,
        "audio": audio,
        "subs": [],
    }
    if tg_imdb or tg_tmdb:
        _im = _norm_imdb(tg_imdb or "")
        _kind, _tid = _norm_tmdb(tg_tmdb or "")
        _tv = _norm_tvdb(tg_tvdb or "")
        if _im and _tid:
            cfg["tags"] = {"imdb": _im, "tmdb": "%s/%s" % (_kind or "movie", _tid), "tvdb": _tv}
            print('saved tags: IMDB %s / TMDB %s/%s%s' % (_im, _kind or "movie", _tid, (" / TVDB " + _tv) if _tv else ""))
        else:
            print("warning: incomplete tags (--imdb/--tmdb don't look good); set them later with film tags")
    save_film(cfg, d)
    fill_delays(cfg, d)
    find_dual_mono(cfg, d)

    # qpfile + chapters
    chx = extract_chapters_xml(src, d)
    write_vpy(cfg, d)
    if getattr(a, "copy_from", None):   # before edges: they are measured on the final crop
        row = copy_settings_to(Path(a.copy_from), d, CREATE_COPY_FIELDS)
        if deint and deint["sure"]:     # measured on this source, which says more than the other film
            write_vpy(update_film(d, lambda c: c["video"]["filters"].update(deinterlace=deint["deinterlace"])), d)
        if row["error"]:
            print('warning: settings were not copied: %s' % row["error"])
        else:
            print('settings copied from %s: %s' % (Path(a.copy_from).name, ", ".join(row["applied"])))
        for x in row["skipped"]:
            print('  not copied: %s (%s)' % (x["field"], x["reason"]))
        cfg = read_film(d)
        crop, w, h = cfg["video"]["crop"], cfg["video"]["width"], cfg["video"]["height"]

    # last: deinterlacing, which can also be copied from another film, decides the frame rate
    times = chapter_times(chx) if chx else []       # moved already when the picture of the source starts late
    qpn = write_qpfile([{"start_time": t} for t in times] or inf["chapters"], output_fps_float(cfg), d / "qpfile.txt")

    # plan.txt (does not overwrite an existing one without --force)
    plan_path = d / "plan.txt"
    lines = []
    lines.append("=" * 63)
    lines.append(" " + name)
    lines.append("=" * 63)
    lines.append('source : %s' % src)
    lines.append('video : %dx%d, %s fps, %d frames, %s %s%s' % (
        inf["width"], inf["height"], inf["fps"], inf["frames"], inf["vcodec"], inf["vprofile"] or "",
        ", HDR10" if inf["hdr10"] else ""))
    if dv:
        lines.append("DV    : " + dv_line(dv))
    rr, rwarn = resize_report(cfg["video"], cfg["info"])
    aw2 = inf["width"] - crop[0] - crop[1]
    ah2 = inf["height"] - crop[2] - crop[3]
    lines.append('resize: %dx%d from %dx%d (%s)' % (w, h, aw2, ah2, cfg["video"]["resize"]))
    lines += rr
    if rwarn:
        lines.append("  " + rwarn)
    if inf.get("hdr10plus"):
        lines.append('HDR10+: YES in source -> %s' % ('kept: hdr10plus_tool inject at mux (HDR10+ graph source + encode)'
                                                    if codec == "x265" else 'x264 has no HDR10; it is lost'))
    lines.append("bake  : %s" % ('YES (P7 FEL: BL+EL with felbaker, RPU P8.1 injected afterwards)' if bake else 'NO'))
    if deint:
        lines.append("fields: %s%s" % ("" if deint["sure"] else "WARNING: ", deint["text"]))
    lines.append("tier  : %s (%s)" % (tier, rc_str(film_rc(cfg))))
    if codec == "x265":
        lines.append("x265  : %s --preset %s  max-cll %s" % (rc_str(film_rc(cfg)), cfg["video"]["preset"], max_cll))
    else:
        lines.append("x264  : %s --preset %s" % (rc_str(film_rc(cfg)), cfg["video"]["preset"]))
    lines.append("tune  : " + tune_str(cfg) + "  (film.json -> video.tune; film tune key=val)")
    lines.append('qpfile: %d lines (chapters: %d)%s' % (qpn, len(inf["chapters"]), ", chapters.xml ok" if chx else ""))
    lines.append("")
    lines.append("audio :")
    for i, e in enumerate(cfg["audio"]):
        lines.append("  [%d] %-11s %-4s %-3s %-46s -> %s%s" % (
            i + 1, e["src"], e["label"], e["lang"], (e["title"] or "")[:46], e["action"],
            ("  | Track Name: " + e["mkv_name"]) if e.get("mkv_name") else ""))
        lines.append('       description: %s' % e.get("desc", ""))
    lines.append("")
    lines.append('steps :')
    lines.append('  film view                   check the crop in VSView')
    if tier == "transparent":
        compare_hint = "tests\\compare.bat" if paths.IS_WINDOWS else "film view tests/compare_files.vpy"
        lines.append('  film test %s,%s,%s          choose the CRF (%s)' % (
            num(crf - 1), num(crf), num(crf + 1), compare_hint))
    lines.append('  film encode                 %s%s; audio, mux, tags, verification' % (
        rc_str(film_rc(cfg)), ', FEL bake' if bake else "") + (", CLL/FALL measurement" if cfg["video"].get("measure_cll") else ""))
    lines.append("  film                        where you are and what's next")
    lines.append('  subtitles: in subs\\ with language in name (...eng.srt, ...eng.sdh.srt); mux picks them up automatically')
    plan_txt = "\n".join(lines) + "\n"
    if not plan_path.exists() or a.force:
        atomic_write_text(plan_path, plan_txt)

    print(plan_txt)
    if not getattr(a, "no_edges", False):
        print('checking edges (film edges)...')
        r = subprocess.run([sys.executable, str(paths.ENTRY), "edges", "--dir", str(d)])
        if r.returncode != 0:
            print('warning: edge check failed; run it manually: film edges')
    print('written: %s' % cfgp)
    print("       %s / video.vpy / qpfile.txt%s" % (d.name, " / bake.vpy" if bake else ""))
    a._created_dir = str(d)
    if getattr(a, "queue", False) or getattr(a, "queue_tests", None) is not None:
        _queue_created_film(d, getattr(a, "queue_tests", None))
    print(('run the next command from the folder: cd /d "%s"' if paths.IS_WINDOWS else
           'run the next command from the folder: cd "%s"') % d)


def _queue_created_film(d, tests=None):
    """Import source subtitles like the app, then queue the new film: its tests (a CRF list or auto) or its encode."""
    # Import before enqueueing so an automatic encode includes them.
    try:
        cmd_subs_source(argparse.Namespace(dir=str(d), pgs=True))
    except SystemExit as exc:
        print('warning: source subtitle import failed (code %s); continuing to queue' % exc.code)
    queue_add(d if tests is None else queue_test_line(d, "crf", tests))
    print('queue: added %s%s' % (d.name, '' if tests is None else ' (tests: CRF %s)' % tests))


def _read_plan(text):
    """[(source path, name or None, {imdb, tmdb, tvdb, language})] from --plan: a JSON list of {src, name?, imdb?, tmdb?, tvdb?,
    language? (the original one of the film, as TMDb writes it)},
    or @file with one. Other keys are ignored, so rows from suggest-names can be passed back as they are."""
    try:
        if text.startswith("@"):
            text = Path(text[1:]).read_text(encoding="utf-8-sig")
        rows = json.loads(text)
        if not isinstance(rows, list) or not rows:
            raise ValueError("it must be a list of {src, name}")
        plan = []
        for row in rows:
            if not isinstance(row, dict) or not isinstance(row.get("src"), str) or not row["src"].strip():
                raise ValueError("every entry needs src")
            name = row.get("name")
            if name is not None and not isinstance(name, str):
                raise ValueError("name must be text")
            tags = {key: row[key] for key in ("imdb", "tmdb", "tvdb", "language") if row.get(key)}
            if not all(isinstance(value, str) for value in tags.values()):
                raise ValueError("imdb, tmdb, tvdb and language must be text")
            if tags.get("language") == "cn":        # TMDb: Cantonese
                tags["language"] = "chi"
            plan.append((row["src"], (name or "").strip() or None, tags))
        return plan
    except (OSError, ValueError) as exc:
        die("newbatch --plan: %s" % exc)


def cmd_new_batch(a):
    """Create independent film folders from several sources, in order.

    Each file uses the same quality settings and its own auto release name, or the name given in --plan.
    Continue after per-file failures; exit 2 when at least one succeeded but
    others failed, so the app can still start the queue for successful films.
    """
    plan = [(raw, None, {}) for raw in a.remuxes or []]
    if getattr(a, "plan", None) is not None:
        if plan:
            die('newbatch: give the files either as arguments or in --plan, not both')
        plan = _read_plan(a.plan)
    _check_create_options(a)
    sources, seen = [], set()
    for raw, name, tags in plan:
        p = Path(raw).resolve()
        key = os.path.normcase(str(p))
        if key not in seen:
            seen.add(key)
            sources.append((p, name, tags))
    if not sources:
        die('newbatch needs at least one source file')
    print('new batch: %d sources; each becomes its own film folder' % len(sources))
    done, failed = [], []
    for index, (src, name, tags) in enumerate(sources, 1):
        print('\n=== [%d/%d] %s ===' % (index, len(sources), src.name), flush=True)
        ns = argparse.Namespace(**vars(a))
        ns.remux = str(src)
        ns.name = name
        for key, value in tags.items():
            setattr(ns, key, value)
        ns.dir = None
        ns._batch_dirs = set(done)   # with --force too, one film never replaces another of the same batch
        try:
            cmd_new(ns)
        except SystemExit as exc:
            if exc.code in (0, None):
                failed.append((src, 'unexpected exit'))
            else:
                failed.append((src, 'exit %s' % exc.code))
            print('new batch: FAILED %s' % src.name, flush=True)
            continue
        except Exception as exc:
            failed.append((src, str(exc)))
            print('new batch: FAILED %s: %s' % (src.name, exc), flush=True)
            continue
        created = getattr(ns, '_created_dir', None)
        if not created or not (Path(created) / 'film.json').is_file():
            failed.append((src, 'no film.json was created'))
            print('new batch: FAILED %s (no film.json)' % src.name, flush=True)
            continue
        queued = getattr(a, 'queue', False) or getattr(a, 'queue_tests', None) is not None
        if not queued:
            # cmd_new imports subs itself when it queues; batch without queue still
            # mirrors the app's post-create subtitle import for every episode.
            try:
                cmd_subs_source(argparse.Namespace(dir=created, pgs=True))
            except SystemExit as exc:
                print('warning: source subtitle import failed (code %s)' % exc.code)
        done.append(Path(created))
    print('\n' + '=' * 63)
    print('new batch finished: %d created%s, %d failed' % (
        len(done), ' and queued' if getattr(a, 'queue', False) else
        ', tests queued' if getattr(a, 'queue_tests', None) is not None else '', len(failed)))
    for path in done:
        print('  OK      %s' % path)
    for src, reason in failed:
        print('  FAILED  %s (%s)' % (src, reason))
    if failed:
        sys.exit(2 if done else 1)


def suggest_name_row(raw, codec=None, tier=None, group=None, series=False):
    """One row of `film suggest-names`: the name parts, the joined name and where the film would be created.
    On an error the parts known from the file name are still there; name and dir are null."""
    src = Path(raw).resolve()
    tier = tier or group_tier(group) or "transparent"
    group = group or group_for(tier)
    known = release_parts(src.name, src.parent, series)
    row = {"src": str(src), "title": known["title"], "year": known["year"], "season": known["season"],
           "episode": known["number"], "edition": known["edition"], "resolution": "", "source": "", "hdr": "",
           "audio": "", "codec": codec or "", "group": group, "name": None, "dir": None, "exists": False, "error": None,
           "duration": 0, "audio_tags": {}}
    said = io.StringIO()
    try:
        if not src.is_file():
            raise ValueError("can't find source: %s" % src)
        with contextlib.redirect_stdout(said):
            inf = probe_source(src)
            _check_source(inf)
            inf["hdr10plus"] = bool(inf.get("hdr10")) and has_hdr10plus(src)
            defaults = load_audio_defaults()
            audio, pi = build_audio_entries(inf["audio"], tier, defaults)
            row["audio_tags"] = name_tags_by_language(inf["audio"], tier, defaults)
        row["duration"] = inf.get("duration") or 0
        row.update(release_name_parts(src, inf, codec or default_codec(inf), group,
                                      audio[pi]["suffix"] if pi < len(audio) else "", bool(inf["dv_profile"]), series))
        row["name"] = join_release_name(row)
        row["dir"] = str(paths.WORKROOT / row["name"])
        row["exists"] = (paths.WORKROOT / row["name"] / "film.json").is_file()
    except SystemExit:
        row["error"] = said.getvalue().replace("ERROR: ", "").strip() or "the source could not be read"
    except Exception as exc:
        row["error"] = str(exc) or type(exc).__name__
    return row


def cmd_suggest_names(a):
    """Propose release names without creating anything. The parts join as described in join_release_name."""
    lower_priority()
    rows = [suggest_name_row(x, a.codec, a.tier, a.group, a.series) for x in a.files]
    if a.json:
        print(json.dumps(rows, ensure_ascii=False, indent=1))
        return
    for row in rows:
        print("%s\n  %s%s" % (Path(row["src"]).name, row["name"] or "ERROR: " + row["error"],
                              "  (already exists)" if row["exists"] else ""))
