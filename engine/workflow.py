"""The encode step of a film: check and encode (with the audio/mux chain after it)."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

from . import paths
from .core import _fmt_size, _read_json, _read_log_window, _spawn_kwargs, die, file_lock, LockTimeout
from .audio import dee_problems, extra_dubs, layout_problems, main_track, name_audio_problem, tool_problems, tracker_problems
from .indexing import prepare, sees_whole_film, uses_ffms2
from .probe import chapter_times, odd_pixels, refresh_qpfile
from .langs import known_language_tag, language_base_code, language_name
from .subs import source_mkv_meta, subtitle_is_english
from .subsync import language_code_problems
from .config import (
    film_dir, DEINTERLACE, MASTER_DISPLAY, TIER_GROUP, cll_mode, deinterlace, film_rc, film_tier, film_tune, fps_float, fps_ratio, group_fits, group_names, load_film,
    read_film, name_group, output_fps_float, rc_str, tune_str, update_film,
)
from .vpy import IndexProgress, bake_method, clip_info, ensure_vpy, is_uhd, script_hash, target_size, wants_bake
from .encoder import (
    encode_can_resume, encode_rc, encoder_version, extra_args, finish_encode, now_text, print_stats, write_encode_state, x265_stats,
)
from .hdr import (
    apply_level6, cll_from_label, ensure_rpu_p81, extract_layers, inject_rpu, layer_files, measure_cll, refresh_max_cll,
    refresh_static_hdr, rpu_frames, save_video_fields, static_hdr,
)
from .quality import crf_kbps_at
from .mux import trial_mux
from .jobs_queue import QueueFile, _queue_dir, _queue_label, _queue_parse


AUDIO_BYTES_EXT = {".flac", ".mka", ".eac3", ".ac3", ".aac", ".m4a", ".ec3", ".dts", ".thd", ".wav", ".mp4"}


def audio_bytes(d):
    """Total size of the audio files already made (to estimate the final mkv during the encode)."""
    tot = 0
    ad = d / "audio"
    if ad.is_dir():
        for p in ad.iterdir():
            if p.is_file() and p.suffix.lower() in AUDIO_BYTES_EXT:
                tot += p.stat().st_size
    return tot


def aq_problems(cfg):
    """AQ mode 5 exists only in patched x265 builds; a distribution x265 stops with it after all the preparations."""
    if paths.IS_WINDOWS or cfg.get("codec", "x265") != "x265" or str(film_tune(cfg).get("aq-mode")) != "5":
        return []
    try:
        r = subprocess.run([str(paths.X265), "--version"], capture_output=True, text=True, errors="replace", timeout=30)
        patched = "patman" in (r.stdout + r.stderr).lower()
    except (OSError, subprocess.SubprocessError):
        return ["x265 is missing: %s" % paths.X265]
    return [] if patched else ["%s has no AQ mode 5: use the x265 of enKode (install.sh) or choose AQ mode 4" % paths.X265]


def start_notify(d):
    """Start film_notify.py detached (phone push on progress / finish / stall). FILM_NOTIFY=0 = off."""
    if os.environ.get("FILM_NOTIFY", "1" if paths.IS_WINDOWS else "0") == "0":
        return
    nf = paths.ENTRY.with_name("film_notify.py")
    if not nf.is_file():
        return
    exe = str(sys.executable)
    if paths.IS_WINDOWS:
        pyw = Path(sys.executable).with_name("pythonw.exe")
        exe = str(pyw if pyw.is_file() else sys.executable)
    try:
        subprocess.Popen([exe, str(nf), "--dir", str(d), "--pid", str(os.getpid())],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         close_fds=True, **_spawn_kwargs(0x00000008 | 0x00000200, new_session=True))
        print('notifications: started (ntfy; FILM_NOTIFY=0 disables them)')
    except Exception as e:
        print("notifications: couldn't start film_notify (%s)" % e)


# ---------------------------------------------------------------- disk space
def space_needed(cfg, d, resume=None, rcs=None, bake=None):
    """Bytes this film still has to write for encode + audio + mux, at the moment the disk is fullest."""
    return space_plan(cfg, d, resume, rcs, bake)[0]


def space_plan(cfg, d, resume=None, rcs=None, bake=None):
    """(space_needed, what stays on the disk when the film is done): the video, the audio and the final, until a clean-up.

    Files that already exist are not counted again. Estimates: the bitrate for 2-pass, the test curve for CRF,
    else a share of the source."""
    v, inf = cfg.get("video") or {}, cfg.get("info") or {}
    rcs = rcs or film_rc(cfg)
    bake = wants_bake(cfg) if bake is None else bake
    seconds = int(inf.get("frames") or 0) / fps_float(cfg)
    src = Path(cfg.get("source") or "")
    src_size = src.stat().st_size if src.is_file() else 0
    if resume:
        video = resume["file"].stat().st_size
    else:
        kbps = rcs[1] if rcs[0] == "2pass" else None
        if not kbps:
            points = _read_json(d / "tests" / "crf_points.json").get("points") or []
            kbps = crf_kbps_at(points, cfg.get("codec", "x265"), rcs[1]) if points else None
        video = 1.1 * kbps * 125 * seconds if kbps and seconds else src_size * (0.4 if is_uhd(inf) else 0.8)
    audio_new = audio_all = 0
    for e in cfg.get("audio") or []:
        if e.get("engine") == "skip":
            continue
        f = d / e["file"] if e.get("file") else None
        if f and f.is_file():
            audio_all += f.stat().st_size
            continue
        rate = float(e.get("bitrate") or 0) or 500 * int(e.get("channels") or 2)
        audio_new += rate * 125 * seconds
    audio_all += audio_new
    final = video + audio_all
    size = lambda q: q.stat().st_size if q.is_file() else 0
    if resume and resume["stage"] == "done":
        return int(audio_new + max(final, video if inf.get("hdr10plus") else 0)), int(audio_new + final)
    if resume:
        encode = video                                     # out.hevc is there, video_dv.hevc is not
    elif bake:
        layers = src_size * (0.25 if bake_method(cfg) == "map" else 1.05)
        encode = max(0, layers - sum(size(q) for q in layer_files(d))) + 2 * video - size(d / "out.hevc")
    else:
        encode = video - size(d / ("video.264" if cfg.get("codec") == "x264" else "video.hevc"))
    after = video + audio_new + max(final, video if inf.get("hdr10plus") else 0)
    # el.hevc stays for the comparisons
    layer = max(0, 0.12 * src_size - size(d / "el.hevc")) if bake and bake_method(cfg) == "map" else 0
    return int(max(encode, after + layer)), int(video + audio_new + final + layer)


TESTS_BYTES = 2 ** 30       # a sample and its encodes


def queue_space():
    """Does the whole queue fit? One row per drive: {drive, free, needed, short}; short is the first entry that does not."""
    drives = {}
    for raw in QueueFile.read().items():
        path, spec, error = _queue_parse(raw)
        if error:
            continue
        d = _queue_dir(raw)
        try:
            cfg = read_film(d)
            mux_only = (spec or {}).get("mode") == "mux"
            peak, kept = (TESTS_BYTES, TESTS_BYTES) if spec and not mux_only else space_plan(cfg, d, resume=encode_can_resume(cfg, d))
            drive = os.path.splitdrive(d)[0] or str(d.anchor)
            row = drives.setdefault(drive, {"drive": drive, "free": shutil.disk_usage(d).free, "needed": 0, "short": None, "kept": 0})
        except (OSError, KeyError, TypeError, ValueError, ZeroDivisionError):
            continue        # the check of the film itself says what is wrong with it
        row["needed"] = max(row["needed"], row["kept"] + peak)
        if row["short"] is None and row["needed"] + 500 * 2 ** 20 > row["free"]:
            row["short"] = raw
        row["kept"] += kept
    return [{k: v for k, v in row.items() if k != "kept"} for row in drives.values()]


def cmd_queue_space(a):
    rows = queue_space()
    if a.json:
        print(json.dumps(rows, ensure_ascii=False))
        return
    for r in rows:
        print("%s needs about %.0f GB, %.0f GB free%s" % (r["drive"], r["needed"] / 2 ** 30, r["free"] / 2 ** 30,
                                                       ": full at %s" % _queue_label(r["short"]) if r["short"] else ""))
    if not rows:
        print("the queue is empty")


def space_error(cfg, d, **kw):
    """Why the film's drive is too full for encode + audio + mux, or None."""
    try:
        need, free = space_needed(cfg, d, **kw) + 500 * 2 ** 20, shutil.disk_usage(str(d)).free
    except (OSError, TypeError, ValueError, ZeroDivisionError):
        return None
    if free >= need:
        return None
    return 'not enough space on %s: %.1f GB free, this film still needs ~%.0f GB (encode, audio and final mkv)' % (
        d.drive or d, free / 2 ** 30, need / 2 ** 30)


# ---------------------------------------------------------------- checks before encoding
def length_problem(cfg, frames):
    """Why the picture would drift away from the sound, or None.

    The final gets one constant frame rate. When the source's own length is not frames / rate, its rate varies or is not
    the one it says."""
    said = (cfg.get("info") or {}).get("video_seconds")
    if not said or not frames:
        return None
    made = frames / fps_float(cfg)
    if abs(made - float(said)) <= 3:        # a late start and rounding stay below this
        return None
    if not 1 / 3 < made / float(said) < 3:  # the count of another file; the frames are measured before the encode
        return None
    return ("the video track of the source lasts %.1f s, but its %d frames at %.3f fps last %.1f s: the frame rate varies or is "
            "wrong, and the sound would drift. Use a source with a constant frame rate" % (
                float(said), frames, fps_float(cfg), made))


def encoder_changed(cfg, d):
    """The tests were made with another build of the encoder than the encode will be: said, not refused."""
    logs = sorted((d / "tests").glob("crf_*.log"), key=lambda p: p.stat().st_mtime)
    if not logs:
        return []
    codec = cfg.get("codec", "x265")
    try:
        r = subprocess.run([str(paths.X264 if codec == "x264" else paths.X265), "--version"], capture_output=True, text=True,
                           errors="replace", timeout=30)
        was, now = encoder_version(_read_log_window(logs[-1])), encoder_version(r.stdout + r.stderr)
    except (OSError, subprocess.SubprocessError):
        return []
    if not was or not now or was == now:
        return []
    return ["%s was updated since the tests (%s, now %s): bitrate and size can differ from the prediction" % (codec, was, now)]


def subtitle_notes(cfg):
    """Flags of the included subtitles that the trackers want otherwise."""
    used, out = [s for s in cfg.get("subs") or [] if s.get("enabled", True)], []
    on = [s for s in used if s.get("default")]
    label = lambda s: s.get("name") or s.get("file") or "track"
    if len(on) > 1:
        out.append("%d subtitles are Default (%s): only one should be" % (len(on), ", ".join(map(label, on))))
    out += ["subtitle '%s' is Forced and Default: forced subtitles should not be Default" % label(s) for s in on if s.get("forced")]
    spoken = {language_base_code(e.get("lang") or "") for e in cfg.get("audio") or [] if e.get("engine") != "skip" and not e.get("commentary")}
    if used and spoken and not spoken & {"eng", "mul", "und", ""}:
        english = [s for s in used if subtitle_is_english(s) and not s.get("forced")]
        if not english:
            out.append("no English subtitle in a film without English sound: BLU and LST require one")
        elif not any(s.get("default") for s in english):
            out.append("the English subtitle is not Default, as it should be in a film without English sound")
    return out


def forced_left_out(cfg):
    """Forced subtitles of the source, in the language of the film or in English, that the release would miss."""
    source = Path(str(cfg.get("source") or ""))
    subs = [s for s in cfg.get("subs") or [] if s.get("enabled", True)]
    if not subs or not source.is_file():
        return []
    main = main_track(cfg.get("audio")) or {}
    wanted = {"eng", language_base_code(main.get("lang") or "")}
    have = {language_base_code(s.get("lang") or "") for s in subs if s.get("forced")}
    out = []
    for m in source_mkv_meta(source)[1]:
        lang = language_base_code(m["lang"])
        if (m["forced"] or "forced" in m["name"].lower()) and lang in wanted - have:
            have.add(lang)
            out.append("the source has a forced %s track (%s) that is not included; look at Subtitles" % (language_name(lang), m["codec"]))
    return out


def crop_warnings(cfg):
    """What the measured picture (film.json -> crop_scan) says about the crop of the film."""
    v, scan = cfg.get("video") or {}, cfg.get("crop_scan") or {}
    crop, seen = list(v.get("crop") or [0, 0, 0, 0]), scan.get("crop")
    if not seen:
        return []
    if crop == list(seen):
        return ["crop: " + x for x in scan.get("notes") or []]
    sides = ["%s %d instead of %d" % x for x in zip(("left", "right", "top", "bottom"), crop, seen) if x[1] > x[2] + 1]
    return ["the crop cuts picture that some scenes have: %s" % ", ".join(sides)] if sides else []


def _check_colours(cfg, errs, warns):
    """Sources whose colours the encoder blocks cannot describe: refuse them instead of encoding wrong colours."""
    v, inf = cfg.get("video") or {}, cfg.get("info") or {}
    if inf.get("dv_profile") == 5:
        errs.append("Dolby Vision profile 5 is not supported: its picture is IPT-PQ-C2 without an HDR10 base layer, and "
                    "encoding it like HDR10 gives green/purple video. Use an HDR10, profile 7 or profile 8.1 source")
        return
    src = Path(cfg.get("source") or "")
    if not src.is_file():
        return
    c = static_hdr(src)
    if c["transfer"] == "arib-std-b67":
        errs.append("HLG source: only HDR10 (PQ) and SDR are supported, the encode would be tagged with the wrong transfer")
    elif (v.get("hdr") or v.get("dv")) and c["transfer"] not in ("", "smpte2084"):
        errs.append("the encode would be tagged as HDR10 (PQ) but the source transfer is %s" % c["transfer"])
    elif not (v.get("hdr") or v.get("dv")) and (c["transfer"] == "smpte2084" or c["primaries"] == "bt2020"):
        errs.append("the source is %s but video.hdr is off: the encode would be tagged as BT.709 and show wrong colours" % (
            "HDR10 (PQ)" if c["transfer"] == "smpte2084" else "SDR in BT.2020, which is not supported"))
    elif not (v.get("hdr") or v.get("dv")):
        sd, said = 0 < int(inf.get("height") or 0) <= 576, c["matrix"] in ("smpte170m", "bt470bg", "fcc")
        if sd and (said or not c["matrix"]):
            errs.append("the source has SD colours (BT.601) and the encode would be tagged as BT.709: reds and greens "
                        "would shift. SD sources are not supported")
        elif said:
            warns.append("the source says its colours are BT.601, which is odd for HD; the encode is tagged BT.709: "
                         "compare skin tones with a player")
    elif not c["master_display"] and v.get("master_display") in (None, "", MASTER_DISPLAY):
        warns.append("the source has no mastering display metadata: %s" % (
            "the encode gets a standard one (BT.2020, 1000 nits), which Dolby Vision needs" if v.get("dv") else
            "the encode gets none either"))


def film_check(cfg, d, resume=None):
    """Checks before an encode (film check, and film encode itself) -> (errors, warnings).

    resume: the finished encode that will be reused (encode_can_resume), so it is not counted as space to fill."""
    errs, warns = [], []
    name = cfg.get("name", "")
    v = cfg.get("video") or {}
    inf = cfg.get("info") or {}
    grp, ver = name_group(name)
    tier = film_tier(cfg)
    if grp not in TIER_GROUP:
        errs.append("group in name is '%s', not %s (rename the release)" % (grp, group_names()))
    elif not group_fits(grp, tier):
        errs.append('name says %s (%s) but the tier is %s' % (grp, TIER_GROUP[grp], tier))
    if ver:
        warns.append("name with version (-%s%s): only okay if it's the second variant of the release" % (grp, ver))
    # the final verifier refuses a wrong audio tag: say it before hours of encoding
    said = name_audio_problem(name, main_track(cfg.get("audio")))
    if said:
        (warns if resume else errs).append(said + " (rename the release, or change its main audio track)")
    # crop / resolution
    try:
        crop = list(v.get("crop") or [0, 0, 0, 0])
        if inf.get("width"):
            aw, ah = inf["width"] - crop[0] - crop[1], inf["height"] - crop[2] - crop[3]
            if aw <= 0 or ah <= 0:
                errs.append('crop too large %s for source %sx%s' % (crop, inf["width"], inf["height"]))
            else:
                tw, th = target_size(cfg.get("codec", "x265"), inf, crop)
                if (tw, th) != (v.get("width"), v.get("height")):
                    warns.append("width/height %sx%s don't seem to come from crop %s (would give %dx%d); check film view / film vpy"
                                 % (v.get("width"), v.get("height"), crop, tw, th))
    except Exception as e:
        warns.append("couldn't verify the crop: %s" % e)
    # FEL, HDR, levels
    refused = warns if resume else errs         # a finished video is not refused for what it already is
    _check_colours(cfg, refused, warns)
    warns += crop_warnings(cfg) + ([] if resume else encoder_changed(cfg, d))
    if odd_pixels(inf.get("sar")):
        refused.append("the pixels of the source are not square (%s); the encode would look squeezed. Such sources are not "
                       "supported" % inf["sar"])
    if inf.get("frames_counted") and not deinterlace(cfg):
        drift = length_problem(cfg, int(inf.get("frames") or 0))
        if drift:
            refused.append(drift)
    if cfg.get("codec", "x265") == "x265":
        if 0 < int(v.get("width") or 0) <= 1280 and 0 < int(v.get("height") or 0) <= 720:
            refused.append("%sx%s with x265: at 720p and below the trackers accept only x264" % (v["width"], v["height"]))
        elif not (v.get("hdr") or v.get("dv")):
            warns.append("SDR film with x265: the trackers ask for x264 for SDR live action; x265 is for HDR and animation")
    if cfg.get("codec") == "x264" and v.get("width") and v.get("height"):
        blocks = -(-int(v["width"]) // 16) * -(-int(v["height"]) // 16)
        if blocks > 8192:
            errs.append("%sx%s does not fit x264 level 4.1 (at most 1920x1088): lower video.width or use x265" % (
                v["width"], v["height"]))
        elif blocks * output_fps_float(cfg) > 245760:
            warns.append("%sx%s at %.3g fps is above what x264 level 4.1 allows" % (v["width"], v["height"], output_fps_float(cfg)))
    deint = deinterlace(cfg)
    if deint and deint["method"] not in DEINTERLACE:
        errs.append("unknown video.filters.deinterlace method '%s' (use %s)" % (deint["method"], " or ".join(DEINTERLACE)))
    elif deint and deint["method"] == "tivtc" and deint.get("decimate", True) and abs(fps_float(cfg) - 30000 / 1001) > 0.05:
        errs.append("deinterlace tivtc drops one frame in five, which is for telecine at 29.97 fps, and the source has %.3f: "
                    "set \"decimate\": false to only match the fields" % fps_float(cfg))
    l5 = inf.get("l5") or {}
    if v.get("dv") and any(l5.values()) and v.get("crop") and not cfg.get("crop_scan"):     # else crop_warnings says it
        want = [int(l5.get(k) or 0) for k in ("left", "right", "top", "bottom")]
        if any(abs(x - y) > 2 for x, y in zip(want, v["crop"])):
            warns.append("crop %s is not the active area of the Dolby Vision metadata %s (left,right,top,bottom): look at "
                         "Before/after crop" % (v["crop"], want))
    if wants_bake(cfg):
        f = v.get("filters") or {}
        skipped = [k for k in ("dirty_top", "dirty_bottom", "deinterlace") if f.get(k)]
        if skipped:
            warns.append("these filters are not applied to a FEL bake: %s" % ", ".join(skipped))
    if inf.get("dv_profile") == 7 and str(inf.get("dv_el") or "").upper() == "FEL" and not v.get("bake"):
        warns.append('source is DV P7 FEL but bake is off (video.bake=false): you encode only BL, you lose EL')
    if cfg.get("codec", "x265") == "x264" and (v.get("hdr") or v.get("dv") or inf.get("hdr10") or inf.get("dv_profile")):
        errs.append('HDR/DV source is not encoded with x264 (loses HDR/DV): choose codec x265')
    if v.get("hdr"):
        cm = cll_mode(cfg)
        if cm == "source" and v.get("max_cll_from") not in ("masurat", "measured"):
            warns.append('CLL/FALL fast mode: using source metadata (%s), not measured on encode; set cll_mode=full for a complete pass' % cll_from_label(v, "missing"))
        elif cm == "off" and v.get("max_cll_from") not in ("masurat", "measured"):
            warns.append('HDR without CLL/FALL measurement (cll_mode=off, max_cll from %s): L1 may underestimate MaxFALL; set "cll_mode": "full" or film encode --measure-cll' % cll_from_label(v))
        if not v.get("max_cll"):
            warns.append('HDR without video.max_cll: the encode carries no MaxCLL/MaxFALL')
    full = space_error(cfg, d, resume=resume)
    if full:
        errs.append(full)
    errs += layout_problems(cfg) + dee_problems(cfg) + aq_problems(cfg)
    wrong, odd = tracker_problems(cfg)
    errs += wrong
    warns += odd + subtitle_notes(cfg) + forced_left_out(cfg)
    dubs = extra_dubs(cfg.get("audio"))
    if dubs:
        warns.append("extra dub: %s. Usual set: original language, one English dub, commentaries. Leave it out on the Audio page" % ", ".join(
            "%s (track %d)" % (language_name(e.get("lang")), int(e.get("track") or 0) + 1) for e in dubs))
    # subtitles / tags
    has_subs = bool(cfg.get("subs")) or (not cfg.get("subs_removed") and (d / "subs").is_dir() and any((d / "subs").iterdir()))
    if not has_subs and cfg.get("subs_removed"):
        warns.append("no subtitles: you removed them all; Import from source or Read folder brings them back")
    elif not has_subs:
        warns.append('no subtitles: put .srt in subs\\ (with language in name: film.eng.srt) or mux takes text tracks from the source')
    for i, have, better in language_code_problems(cfg.get("subs")):
        if cfg["subs"][i].get("enabled", True):
            warns.append("subtitle '%s' has the language code %s, its name says %s: correct it on the Subtitles page" % (
                cfg["subs"][i].get("name"), have or "(none)", better))
    for s in cfg.get("subs") or []:
        if s.get("enabled", True) and s.get("lang") and not known_language_tag(s["lang"]):
            errs.append("subtitle '%s' has the language code %s, which mkvmerge refuses: correct it on the Subtitles page" % (
                s.get("name") or s.get("file"), s["lang"]))
    warns += tool_problems(cfg)
    if not cfg.get("tags"):
        warns.append('no IMDb/TMDb tags (film tags tt... movie/...) - applied at mux')
    times, length = chapter_times(d / "chapters.xml"), int(inf.get("frames") or 0) / fps_float(cfg)
    if cfg.get("chapters", True) and len(times) > 1 and length and max(times) > length - 2:
        warns.append("the last chapter starts %.1f s before the end: a leftover of the disc, delete it on the Mux page" % (
            max(0.0, length - max(times))))
    # name already used by a release in _releases.csv
    csvp = paths.WORKROOT / "_releases.csv"
    try:
        if csvp.is_file() and name:
            for ln in csvp.read_text(encoding="utf-8", errors="replace").splitlines():
                if ln.startswith(name + ","):
                    warns.append("name already exists in _releases.csv (another release with the same name): if it's a new variant add -v2 / -2")
                    break
    except Exception:
        pass
    # zones from x265_extra: the ends must be inside the film, in order, without overlaps
    extra = v.get("x265_extra") or ""
    zm = re.search(r"--zones[ =]+(\S+)", extra)
    if zm:
        zones = next((x for x in extra_args(extra[zm.start():].replace("--zones=", "--zones ", 1))[1:2]), "")
        nfr = int(int(inf.get("frames") or 0) * fps_ratio(cfg))
        prev_end = -1
        for z in zones.split("/"):
            p = z.split(",")
            try:
                z0, z1 = int(p[0]), int(p[1])
            except (ValueError, IndexError):
                errs.append("unreadable zone in x265_extra: '%s' (write START,END,b=0.7)" % z)
                continue
            if z0 > z1:
                errs.append('zone %d-%d: start is after end' % (z0, z1))
            elif nfr and z1 >= nfr:
                errs.append('zone %d-%d is outside the movie (it has %d frames, last is %d)' % (z0, z1, nfr, nfr - 1))
            if z0 <= prev_end:
                errs.append('zone %d-%d overlaps the previous one or is out of order' % (z0, z1))
            prev_end = max(prev_end, z1)
    return errs, warns


def _add_trial(cfg, d, errs, warns):
    """A mux that would fail after the encode is an error now."""
    problem, notes = trial_mux(cfg, d)
    if problem:
        errs.append("the mux would fail after the encode: %s" % " ".join(problem.split()))
    warns += [x for x in notes if x not in warns]


def cmd_check(a):
    cfg, d = load_film(a.dir)
    errs, warns = film_check(cfg, d, resume=encode_can_resume(cfg, d))
    if not errs:
        _add_trial(cfg, d, errs, warns)
    for w in warns:
        print('WARNING: ' + w)
    for e in errs:
        print('ERROR: ' + e)
    if not errs and not warns:
        print('film check: all good for %s (%s)' % (cfg.get("name"), d))
    elif not errs:
        print('film check: ok (warnings only)')
    else:
        sys.exit(1)


def _clip_or_die(cfg, d, script):
    """Measure the clip a script gives (frame count, chroma siting) before spending hours on it."""
    print("checking %s (the first time the source is indexed, a few minutes)..." % script, flush=True)
    with IndexProgress(d, cfg.get("source")) as index:
        if uses_ffms2(cfg):
            prepare(cfg["source"], index.update)
        clip = clip_info(d / script, on_index=index.update)
    if clip.get("error") or not clip.get("frames"):
        die("%s does not run: %s" % (script, clip.get("error") or "no frames"))
    return clip


def _whole_film(cfg, d, clip):
    """FFMS2 can miss frames of some streams without an error, and sound and picture drift apart. Then the film is
    read with BestSource, which decodes everything. Returns the clip to use."""
    inf = cfg.get("info") or {}
    frames = int(inf.get("frames") or 0)
    if not uses_ffms2(cfg) or not frames or sees_whole_film(clip["frames"], frames, inf.get("frames_counted")):
        return clip
    print("FFMS2 sees %d of the %d frames of the source: reading the film with BestSource instead" % (clip["frames"], frames))
    cfg["video"].pop("indexer", None)
    update_film(d, lambda current: current["video"].pop("indexer", None) and None)
    ensure_vpy(cfg, d)
    return _clip_or_die(cfg, d, "video.vpy")


def _use_measured_frames(cfg, d, frames):
    """info.frames may come from the container's tags; from here on the measured count is the reference."""
    if fps_ratio(cfg) != 1:     # info.frames counts the frames of the source, the clip has another number
        return
    old = int((cfg.get("info") or {}).get("frames") or 0)
    if old == frames:
        return
    print("info.frames: %d -> %d (measured on the clip)" % (old, frames))
    cfg.setdefault("info", {})["frames"] = frames
    update_film(d, lambda current: current.setdefault("info", {}).update(frames=frames))


def _matching_rpu(cfg, d, frames):
    """p81.rpu with exactly one entry per frame; anything else would shift the metadata onto other frames."""
    rpu = d / "p81.rpu"
    old = rpu.is_file()
    n = rpu_frames(ensure_rpu_p81(cfg, d))
    if n != frames and old:
        print("p81.rpu has %d frames, the clip %d: extracting it again" % (n, frames))
        rpu.unlink()
        n = rpu_frames(ensure_rpu_p81(cfg, d))
    if n != frames:
        die("the Dolby Vision metadata has %d frames and the clip %d, so it would not line up; nothing was encoded. "
            "Check the source, and any filter in video.vpy that adds or drops frames" % (n, frames))
    return rpu


def _measure_metadata(cfg, d, a, rpu, script, var):
    """MaxCLL/MaxFALL and Level 6 before x265 starts, as video.cll_mode asks."""
    v, mode, force = cfg["video"], cll_mode(cfg), bool(getattr(a, "measure_cll", False))
    refresh_max_cll(cfg, d, rpu)
    if v.get("hdr") and (force or mode == "full"):
        measure_cll(cfg, d, d / script, var, force=force)
    elif v.get("hdr") and mode == "source":
        print('CLL/FALL: fast mode - using source metadata (%s), no complete pass' % cll_from_label(v, "missing"))


def _finish_bake(cfg, d, keep=False):
    """out.hevc + p81.rpu -> video_dv.hevc, then drop the intermediates. Safe to repeat after a failure.

    The enhancement layer stays, about a tenth of the source: the comparison with the baked source, the VMAF of the final
    and its weakest places need it, and reading it again takes as long as reading the whole source. Storage deletes it."""
    out, done = d / "out.hevc", d / "video_dv.hevc"
    apply_level6(cfg["video"], ensure_rpu_p81(cfg, d))
    inject_rpu(cfg, d, out, done)
    write_encode_state(d, output=done.name)
    print('RPU P8.1 injected -> video_dv.hevc')
    if keep:
        return
    freed = 0
    alone = bake_method(cfg) == "map"       # felbaker needs the base layer too, which is as big as the source
    for q in (d / "full.hevc", d / "bl.hevc", *(() if alone else (d / "el.hevc", d / "layers.json")), out):
        if q.is_file():
            freed += q.stat().st_size
            q.unlink(missing_ok=True)
    rpu = d / "full.rpu"
    if rpu.is_file():       # the source RPU, for the Dolby Vision graph in the description
        try:
            os.replace(rpu, d / "rpu_source.bin")
        except OSError:
            pass
    print('cleaned intermediates: %.1f GB' % (freed / 1e9))


def cmd_encode(a):
    """One encode of a film at a time: a second one would write the same files."""
    if a.limit:
        _encode_film(a)
        return
    try:
        with file_lock(film_dir(a.dir) / ".encode.lock", timeout=0.5):
            _encode_film(a)
    except LockTimeout:
        die("this film is being encoded already")


def _encode_film(a):
    """Encode the video, then audio and mux. A finished encode with the same settings is reused (--force: not;
    --reuse-only: or nothing happens). --limit only makes a test file and leaves the film as it is."""
    cfg, d = load_film(a.dir)
    v, codec, limit = cfg["video"], cfg.get("codec", "x265"), a.limit
    bitrate = getattr(a, "bitrate", None)
    resume = None
    if not limit and not getattr(a, "force", False):
        resume = encode_can_resume(cfg, d, crf=a.crf, bitrate=bitrate, preset=a.preset, no_bake=a.no_bake)
    if getattr(a, "reuse_only", False) and not resume:
        die("the finished video does not fit the settings of the film any more (crop, CRF, tune, filters...), so it was "
            "not used and nothing was encoded. Put the settings back, or start the encode again")
    if os.environ.get("FILM_SKIP_CHECK") != "1":
        errs, warns = film_check(cfg, d, resume=resume)
        if not errs and not limit and not getattr(a, "no_mux", False):
            print("trying the mux on two seconds of film...", flush=True)
            _add_trial(cfg, d, errs, warns)
        for w in warns:
            print('WARNING: ' + w)
        if errs:
            for e in errs:
                print('ERROR: ' + e)
            die('film check: %s (fix it, or FILM_SKIP_CHECK=1 skips the checks)' % "; ".join(errs))
    if not limit:
        start_notify(d)
    if resume:
        print("video: %s is already encoded with these settings (%s, %d frames, finished %s); continuing with %s. "
              "film encode --force encodes it again" % (
                  resume["file"].name, _fmt_size(resume["file"].stat().st_size), resume["frames"], resume["finished"],
                  "audio and mux" if resume["stage"] == "done" else "the Dolby Vision RPU"))
        if resume["stage"] == "inject":
            _finish_bake(cfg, d, keep=a.keep)
        _auto_after_encode(cfg, d, a)
        return

    if not limit:
        refresh_static_hdr(cfg, d)
        given = dict({"rc": "crf", "crf": float(a.crf)} if a.crf is not None and not bitrate else
                     {"rc": "2pass", "bitrate": int(float(bitrate))} if bitrate else {}, **({"preset": a.preset} if a.preset else {}))
        if given:       # saved, so a retry after a failed audio or mux finds the same encode again
            save_video_fields(cfg, d, **given)
    rcs = film_rc(cfg, crf=a.crf, bitrate=bitrate)
    crf = rcs[1] if rcs[0] == "crf" else v.get("crf")
    preset = a.preset or v["preset"]
    bake = wants_bake(cfg) and not a.no_bake
    if limit and bake:
        print("--limit + bake don't combine; using the simple path")
        bake = False
    (d / "prepare.log").unlink(missing_ok=True)       # the steps of the encode before
    ensure_vpy(cfg, d)
    clip = _clip_or_die(cfg, d, "video.vpy")
    if not limit:
        clip = _whole_film(cfg, d, clip)
        _use_measured_frames(cfg, d, clip["frames"])
        drift = length_problem(cfg, clip["frames"]) if fps_ratio(cfg) == 1 else None
        if drift:
            die(drift)
    print("tier: %s | %s | tune: %s" % (film_tier(cfg), rc_str(rcs), tune_str(cfg)))
    if not limit:
        said = refresh_qpfile(d, output_fps_float(cfg))
        if said:
            print(said)
    qp = d / "qpfile.txt" if (d / "qpfile.txt").is_file() and not limit else None
    if not limit:
        write_encode_state(d, codec=codec, tier=film_tier(cfg), rc=rcs[0],
                           crf=(rcs[1] if rcs[0] == "crf" else None), bitrate=(rcs[1] if rcs[0] == "2pass" else None),
                           preset=preset, tune=film_tune(cfg), extra=v.get("x265_extra") or "", limit=None,
                           started=now_text(), finished=None, stats=None, build_key=None, script_key=None, frames=None,
                           encoded=None, output=None, error=None)

    script, rpu, what = "video.vpy", None, "encode %s" % codec
    if bake:
        script, what = "bake.vpy", "FEL bake encode"
        extract_layers(cfg, d, clip["frames"])
        rpu = _matching_rpu(cfg, d, clip["frames"])
        baked = _clip_or_die(cfg, d, "bake.vpy")
        if baked["frames"] != clip["frames"]:
            die("the baked clip has %d frames, the source %d; nothing was encoded" % (baked["frames"], clip["frames"]))
        clip = baked
    elif codec == "x265" and v.get("dv"):
        rpu = ensure_rpu_p81(cfg, d) if limit else _matching_rpu(cfg, d, clip["frames"])
    if codec == "x265" and not limit:
        _measure_metadata(cfg, d, a, (d / "full.rpu") if bake else rpu, script, "c" if bake else "clip")
        if rpu and not bake:
            apply_level6(v, rpu)

    out = d / ("video.264" if codec == "x264" else "out.hevc" if bake else "video.hevc")
    log = d / ("%s.log" % codec)
    if limit:       # a finished video, its log and encode.json stay what they are
        out, log = d / ("limit_test" + out.suffix), d / "limit_test.log"
    frames = min(limit, clip["frames"]) if limit else clip["frames"]
    script_key = script_hash((d / script).read_text(encoding="utf-8", errors="replace"))
    print("%s %s %s%s -> %s" % ("FEL bake" if bake else codec, rc_str(rcs), preset,
                                " + RPU P8.1" if rpu and not bake else "", out.name))
    if not encode_rc(cfg, d / script, out, log, crf, preset, rcs, qpfile=qp, dv_rpu=None if bake else rpu, limit=limit,
                     total=frames, label=what, est_extra=audio_bytes(d), chromaloc=clip.get("chromaloc")):
        die("%s stopped with an error; see %s" % (codec, log.name))
    if limit:
        print_stats(x265_stats(log))
        print("test of %d frames: %s (%s). Not muxed; the film was not changed" % (frames, out, _fmt_size(out.stat().st_size)))
        return
    finish_encode(cfg, d, out, log, expected=frames, output=not bake)
    write_encode_state(d, script_key=script_key)
    print('done: %s (%.2f GB)' % (out, out.stat().st_size / 1e9))
    if bake:
        _finish_bake(cfg, d, keep=a.keep)
    print_stats(x265_stats(log))
    _auto_after_encode(cfg, d, a)


def _auto_after_encode(cfg, d, a):
    """After the encode: audio, then mux, each as its own command. Their failure is the failure of film encode."""
    if getattr(a, "no_mux", False):
        return
    for step in ("audio", "mux"):
        print("auto: film %s ..." % step, flush=True)
        rc = subprocess.run([sys.executable, str(paths.ENTRY), step, "--dir", str(d), "--no-ask"]).returncode
        if rc:
            # no die() here: the step already reported its own reason
            print("ERROR: film %s failed (exit code %d). The video encode is finished and safe: fix the problem and run "
                  "film encode (or add the film to the queue) again; it continues from here" % (step, rc))
            sys.exit(rc)
