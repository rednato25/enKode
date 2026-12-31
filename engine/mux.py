"""Final .mkv: mux, container tags, verification and the mux manifest / freshness check."""
from __future__ import annotations

import contextlib
import copy
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

from . import paths
from .core import _file_sig, _read_json, _retry_busy, ask, atomic_write_text, die, progress_line, run
from .config import (
    TIER_GROUP, film_tier, fps_float, group_fits, group_names, load_film, mkv_fps, name_group, output_fps_float, save_film,
    same_build, video_build_key,
)
from .probe import extract_chapters_xml, picture_start_ms, probe_chapters_count, title_from_name
from .subs import (
    auto_src_subs, choose_default_sub, dedupe_sub_names, discover_subs, merge_src_subs, normalize_subtitle_languages,
    source_mkv_meta,
)
from .subsync import decode
from .langs import _split_sub_markers
from .encoder import encoded_stream, is_hdr, x265_stats
from .hdr import has_hdr10plus, hdr10plus_inject, hdr_plots
from .charts import bitrate_plots
from .describe import refresh_description
from .history import save_recipe
from .audio import CONVERSION_KEYS, added_delay_ms, fill_delays, mux_sync_ms, track_origin


MUX_KEY_VERSION = 3


def mux_build_key(cfg, d, version=MUX_KEY_VERSION):
    """Hash of the inputs/fields that determine the final mux, independent of description/links/process settings.

    A final is compared with the formula it was written with (key_version in mux.json), so a new formula gets a new
    number and never makes finished films stale. 1: no delay_ms (up to 0.9.18). 2: no conversion settings (up to
    0.9.26). mux.json has key_version since 3."""
    audio = []
    for entry in cfg.get("audio") or []:
        if entry.get("engine") == "skip" or not entry.get("file"):
            continue
        item = {
            "file": entry.get("file"), "engine": entry.get("engine"), "mkv_name": entry.get("mkv_name"),
            "lang": entry.get("lang"), "default": bool(entry.get("default")),
            "commentary": bool(entry.get("commentary")),
        }
        if version >= 2:
            item["delay_ms"] = added_delay_ms(entry)
        if version >= 3:        # another bitrate gives another file with the same name
            item.update({k: entry.get(k) or None for k in CONVERSION_KEYS})
            path, index = track_origin(entry)
            item["from"] = [os.path.basename(path), index]
        audio.append(item)
    subs = []
    for entry in cfg.get("subs") or []:
        item = {k: entry.get(k) for k in ("src_id", "file", "lang", "name", "default", "forced", "enabled", "codec")}
        if entry.get("file"):
            item["sig"] = _file_sig(d / entry["file"])
        subs.append(item)
    use_chapters = bool(cfg.get("chapters", True))
    data = {
        "name": cfg.get("name"),
        "title": cfg.get("title") or "",
        "tags": cfg.get("tags") or {},
        "chapters": use_chapters,
        "chapters_sig": _file_sig(d / "chapters.xml") if use_chapters else None,
        "source": cfg.get("source") or "",
        "audio": audio,
        "subs": subs,
        "subs_auto": bool(cfg.get("subs_auto", True)),
        "subs_policy": cfg.get("subs_policy") or {},
    }
    raw = json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


def mux_is_current(cfg, d, manifest):
    """Does the final of this mux.json still hold what film.json says?"""
    key, version = manifest.get("key"), manifest.get("key_version")
    if version:
        same = version == MUX_KEY_VERSION and key == mux_build_key(cfg, d)
    else:
        delayed = any(added_delay_ms(e) for e in cfg.get("audio") or [] if e.get("engine") != "skip")
        same = key == mux_build_key(cfg, d, 2) or not delayed and key == mux_build_key(cfg, d, 1)
    return same and not _audio_newer_than(cfg, d, manifest.get("at"))


def tags_written(cfg, d):
    """film tags put the IDs of film.json into the final: when nothing else changed, it needs no new mux."""
    mux = _read_json(d / "mux.json")
    if (mux.get("key_version") == MUX_KEY_VERSION and mux.get("key_without_tags") == mux_build_key(dict(cfg, tags={}), d)
            and mux.get("final") == cfg.get("name", "") + ".mkv"):
        atomic_write_text(d / "mux.json", json.dumps(dict(mux, key=mux_build_key(cfg, d)), indent=2, ensure_ascii=False))


def _audio_newer_than(cfg, d, at):
    """Was an audio file written after the mux? The key knows the settings, not a second conversion with the same ones."""
    try:
        muxed = datetime.strptime(str(at), "%Y-%m-%d %H:%M:%S").timestamp()
    except ValueError:
        return False
    signatures = [_file_sig(d / e["file"]) for e in cfg.get("audio") or [] if e.get("engine") != "skip" and e.get("file")]
    return any(sig and sig[1] // 10 ** 9 > muxed for sig in signatures)


def write_mux_manifest(cfg, d, na=0, ns=0, stream=None, missing_audio=()):
    encode = _read_json(d / "encode.json") or {}
    data = {
        "schema": 1,
        "at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "key": mux_build_key(cfg, d),
        "key_version": MUX_KEY_VERSION,
        "key_without_tags": mux_build_key(dict(cfg, tags={}), d),
        "final": cfg.get("name", "") + ".mkv",
        "encode_key": encode.get("build_key"),
        "encode_finished": encode.get("finished"),
        "audio": na,
        "subs": ns,
        "stream": stream,
        "missing_audio": list(missing_audio),
    }
    atomic_write_text(d / "mux.json", json.dumps(data, indent=2, ensure_ascii=False))
    return data


def final_freshness(cfg, d):
    """Compare the current film config with the last video encode and mux manifest."""
    final = d / (cfg.get("name", "") + ".mkv")
    encode = _read_json(d / "encode.json")
    encoded_key = encode.get("build_key")
    current_video_key = video_build_key(cfg)
    video_stale = None
    if encoded_key:
        video_stale = not same_build(encoded_key, cfg)
    mux = _read_json(d / "mux.json")
    current_mux_key = mux_build_key(cfg, d)
    mux_stale = None
    if mux.get("key"):
        mux_stale = not mux_is_current(cfg, d, mux)
        if mux.get("encode_key") and encoded_key and mux["encode_key"] != encoded_key:
            mux_stale = True        # encoded again after this mux
        if mux.get("encode_finished") and encode.get("finished") and mux["encode_finished"] != encode["finished"]:
            mux_stale = True        # the same, with settings the key does not cover (--crf)
    verify = _read_json(d / "final_verify.json")
    vmaf = _read_json(d / "final.vmaf.json")
    final_sig = _file_sig(final) if final.is_file() else None
    vmaf_stale = None
    if vmaf:
        vmaf_stale = vmaf.get("final_sig") != final_sig or vmaf.get("final") != final.name
    verify_stale = None
    if verify:
        verify_stale = verify.get("final_sig") != final_sig or verify.get("final") != final.name
    return {
        "final_exists": final.is_file(),
        "video_key": current_video_key,
        "encoded_key": encoded_key,
        "video_stale": video_stale,
        "mux_key": current_mux_key,
        "mux_key_saved": mux.get("key"),
        "mux_stale": mux_stale,
        "mux_at": mux.get("at"),
        "verify_present": bool(verify),
        "verify_ok": verify.get("ok"),
        "verify_errors": verify.get("errors"),
        "verify_warnings": verify.get("warnings"),
        "verify_stale": verify_stale,
        "vmaf_present": bool(vmaf),
        "vmaf_stale": vmaf_stale,
    }


def moved_final(cfg, d):
    """The final .mkv when it was renamed outside enKode, else None.

    The verifier's size and time identify it. A final changed after that check counts only when it is the one
    .mkv in the folder and is big enough for the encoded video."""
    expected = cfg.get("name", "") + ".mkv"
    if (d / expected).is_file() or not _read_json(d / "mux.json").get("final"):
        return None
    source = os.path.normcase(str(cfg.get("source") or ""))
    found = [p for p in d.glob("*.mkv") if p.is_file() and not p.name.endswith(".muxing.mkv")
             and os.path.normcase(str(p)) != source]
    sig = _read_json(d / "final_verify.json").get("final_sig")
    for p in found:
        if sig and _file_sig(p) == sig:
            return p
    if len(found) != 1:
        return None
    stats = _read_json(d / "encode.json").get("stats") or {}
    try:
        video = float(stats["kbps"]) * 125 * float(stats["frames"]) / output_fps_float(cfg)
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        return None
    return found[0] if found[0].stat().st_size >= 0.95 * video else None


def run_final_verify(cfg, d, out):
    """Run the final verifier, save its text and JSON summary, and print it."""
    rv = run([sys.executable, str(paths.ENGINE_DIR / "_engines" / "verify_final.py"), "--file", str(out), "--no-prompt",
              "--work-root", str(paths.WORKROOT)], capture=True)
    text = ((rv.stdout or "") + (rv.stderr or "")).strip()
    clean = re.sub(r"\x1b\[[0-9;]*m", "", text)
    errors = sum(1 for line in clean.splitlines() if re.match(r"^\s*(?:EROARE|ERROR)\b", line, re.I))
    warnings = sum(1 for line in clean.splitlines() if re.match(r"^\s*(?:atentie|ATENTIE|warning|WARNING)\b", line, re.I))
    data = {
        "schema": 1,
        "at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "final": out.name,
        "final_sig": _file_sig(out),
        "ok": rv.returncode == 0,
        "errors": errors,
        "warnings": warnings,
        "output": text,
    }
    atomic_write_text(d / "final_verify.json", json.dumps(data, indent=2, ensure_ascii=False))
    atomic_write_text(d / "final_verify.log", clean + "\n")
    print(text)
    print('verification: %s (%d errors, %d warnings)' % ("OK" if data["ok"] else 'PROBLEMS', errors, warnings))
    return rv.returncode, text, data


def apply_saved_tags(cfg, d, f):
    """Write the tags saved in film.json (imdb, tmdb movie/..|tv/.., tvdb) into an mkv. RuntimeError on failure."""
    t = cfg.get("tags") or {}
    imdb = str(t.get("imdb") or "").strip()
    tmdb_val = str(t.get("tmdb") or "").strip()
    tvdb_val = t.get("tvdb") or ""
    if not imdb or not re.fullmatch(r"(movie|tv)/\d+", tmdb_val):
        return False
    is_tv = tmdb_val.startswith("tv/")
    if re.search(r"(?i)S(\d{1,2})E(\d{1,3})", f.name):
        is_tv = True
    if is_tv:
        tvdb_tag, tvdb_out = "TVDB", ""
        if str(tvdb_val).strip():
            tvdb_out = str(tvdb_val).strip()
            tvdb_tag = "TVDB2" if tvdb_out.startswith("movies/") else "TVDB"
        body = _tag_simple("IMDB", imdb) + _tag_simple("TMDB", tmdb_val)
        if tvdb_out:
            body += _tag_simple(tvdb_tag, tvdb_out)
        blocks = _tag_block(70, body)
    else:
        body = _tag_simple("IMDB", imdb) + _tag_simple("TMDB", tmdb_val)
        tvdb_out = ""
        if str(tvdb_val).strip():
            tv = str(tvdb_val).strip()
            tvdb_out = tv if tv.startswith("movies/") else "movies/" + tv
            body += _tag_simple("TVDB2", tvdb_out)
        blocks = _tag_block(50, body)
    xml = ('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE Tags SYSTEM "matroskatags.dtd">\n'
           "<Tags>\n" + blocks + "</Tags>\n")
    tf = d / ".tags-auto.xml"
    tf.write_text(xml, encoding="utf-8")
    j = {}
    try:
        j = json.loads(run([paths.MKVMERGE, "-J", str(f)]).stdout or "{}")
    except Exception:
        pass
    for at in (j.get("attachments") or []):
        run([paths.MKVPROPEDIT, str(f), "--delete-attachment", str(at.get("id"))])
    r = run([paths.MKVPROPEDIT, str(f), "--tags", "global:" + str(tf)])
    tf.unlink(missing_ok=True)
    if r.returncode > 1:
        raise RuntimeError("mkvpropedit exit code %d: %s" % (r.returncode, ((r.stdout or "") + (r.stderr or "")).strip()[-200:]))
    extra = (", %s %s" % ("TVDB2" if is_tv and tvdb_out.startswith("movies/") else "TVDB", tvdb_out)) if tvdb_out else ""
    print('tags applied automatically: IMDB %s, TMDB %s%s' % (imdb, tmdb_val, extra))
    return True


def check_name_tier(cfg, d, force=False):
    """Before mux: the group in the name must be Small/Clear and match the tier,
    and the video bitrate from the log must fit the tier (Compact <= 12000 kb/s)."""
    name = cfg["name"]
    grp, ver = name_group(name)
    tier = film_tier(cfg)
    errs, warns = [], []
    if ver:
        warns.append("name with version (-%s%s): ok if it's the second variant of the release" % (grp, ver))
    if grp not in TIER_GROUP:
        errs.append("group in name is '%s', not %s (rename the release)" % (grp, group_names()))
    elif not group_fits(grp, tier):
        errs.append('name says %s (%s) but the tier is %s' % (grp, TIER_GROUP[grp], tier))
    log = d / ("%s.log" % cfg.get("codec", "x265"))
    for st in (_read_json(d / "encode.json").get("stats"), x265_stats(log) if log.is_file() else None):
        if st and st.get("kbps"):
            kb = st["kbps"]
            if tier == "compact" and kb > 12000:
                errs.append("Compact but video %.0f kb/s > 12000: doesn't fit the tier (re-encode 2-pass or switch to transparent)" % kb)
            if tier == "transparent" and kb <= 12000:
                warns.append('Transparent but video %.0f kb/s <= 12000: appears as Compact on the site' % kb)
            break
    for w in warns:
        print('WARNING: ' + w)
    if errs:
        for e in errs:
            print('ERROR: ' + e)
        if not force:
            die("mux stopped (force with --force-name if you know what you're doing)")


def run_mux_progress(args):
    """Run mkvmerge with --gui-mode and print a live percent line to stdout."""
    p = subprocess.Popen(
        [str(paths.MKVMERGE), "--gui-mode"] + [str(a) for a in args],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, encoding="utf-8", errors="replace", bufsize=1,
    )
    lines = []
    last_pct = -1
    t0 = time.time()
    try:
        for raw in p.stdout:
            line = raw.rstrip("\r\n")
            lines.append(line)
            m = re.fullmatch(r"#GUI#progress\s+(\d+)%", line.strip())
            if m:
                pct = max(0, min(100, int(m.group(1))))
                if pct != last_pct:
                    last_pct = pct
                    sys.stdout.write("\r" + progress_line("mkvmerge", pct, 100, t0=t0, maxw=116))
                    sys.stdout.flush()
    except KeyboardInterrupt:
        p.kill()
        raise
    rc = p.wait()
    if last_pct >= 0:
        sys.stdout.write("\r" + " " * 120 + "\r")
        sys.stdout.flush()
    return rc, "\n".join(lines)


def audio_to_mux(cfg, d):
    """(tracks to mux, planned tracks that are not ready). engine=skip is the only way to leave a track out."""
    ready, missing = [], []
    for e in cfg.get("audio") or []:
        if e.get("engine") == "skip":
            continue
        there = bool(e.get("file")) and (d / e["file"]).is_file()
        (ready if there and (e.get("done") or e.get("engine") == "manual") else missing).append(e)
    return ready, missing


def _missing_audio_text(cfg, missing):
    lines = []
    for e in missing:
        label = "[%d] %s %s %s" % (int(e.get("track") or 0) + 1, e.get("src"), e.get("label"), e.get("lang"))
        if e.get("engine") == "manual":
            index = (cfg.get("audio") or []).index(e)
            why = ("is manual (%s): give it a file with film audio-set %d file=audio/NAME done=true, or leave it out with "
                   "film audio-set %d engine=skip" % (e.get("action") or "no automatic plan", index, index))
        elif e.get("file") and not e.get("done"):
            why = "was converted with other settings"
        elif e.get("file"):
            why = "file is gone: %s" % e["file"]
        else:
            why = "was not converted"
        lines.append("%s %s" % (label, why))
    return "; ".join(lines)


def video_track(path):
    """{id, frames} of the video track of an mkv, frames from mkvmerge's statistics tags (None without them)."""
    try:
        for t in json.loads(run([paths.MKVMERGE, "-J", str(path)]).stdout or "{}").get("tracks") or []:
            if t.get("type") == "video":
                return {"id": int(t["id"]), "frames": int((t.get("properties") or {}).get("tag_number_of_frames") or 0) or None}
    except (KeyError, ValueError, TypeError):
        pass
    return None


def muxed_frames(path):
    """Video frames of an mkv; None when it does not say."""
    return (video_track(path) or {}).get("frames")


def _mux_messages(text, kind=None):
    """mkvmerge --gui-mode output without the progress lines; kind = only its 'warning' or 'error' lines."""
    lines = []
    for line in text.splitlines():
        m = re.match(r"#GUI#(\w+)\s*(.*)", line.strip())
        if kind:
            if m and m.group(1) == kind:
                lines.append(m.group(2))
        elif line.strip() and not m:
            lines.append(line)
    return "\n".join(lines)


MUX_VERIFY_FAILED = 3      # exit code: the final was written, but the verifier found errors


def default_track(ready):
    """The one track that gets the Default flag: the first chosen main track, else the first main track, else the first."""
    spoken = [e for e in ready if not e.get("commentary")]
    return next((e for e in spoken if e.get("default")), (spoken or ready or [None])[0])


def missing_subs(cfg, d):
    """Included subtitle files that are gone, as mux would need them."""
    return [x["file"] for x in cfg.get("subs") or [] if x.get("enabled", True) and not x.get("src_id") and not (d / x["file"]).is_file()]


MISSING_SUBS = "subtitle file is missing: %s. Put it back, or untick Include on the Subtitles page"


def sub_charset(f, lang):
    """--sub-charset for a text subtitle that is not Unicode; without it mkvmerge takes the code page of this computer."""
    if f.suffix.lower() not in (".srt", ".ass", ".ssa", ".vtt"):
        return []
    try:
        codec = decode(f.read_bytes(), lang)[1]
    except (OSError, UnicodeDecodeError):
        return []           # mkvmerge says what is wrong with it
    return [] if codec.startswith("utf") else ["--sub-charset", "0:%s" % codec.upper()]


def main_language(ready):
    """Language of the picture: that of the default audio track, never of a commentary; und when unknown."""
    spoken = [e for e in ready if not e.get("commentary")]
    main = next((e for e in spoken if e.get("default")), spoken[0] if spoken else {})
    return main.get("lang") if main.get("lang") not in (None, "", "???") else "und"


def _clean_intermediates(cfg, d, files):
    """Delete the files a verified final was made from; only inside the film folder, and never a source."""
    root = d.resolve()
    sources = [cfg.get("source")] + [(e.get("added_from") or {}).get("file") for e in cfg.get("audio") or []]
    sources = {os.path.normcase(str(Path(p).resolve())) for p in sources if p}
    for f in files:
        real = f.resolve()
        if root in real.parents and os.path.normcase(str(real)) not in sources:
            f.unlink(missing_ok=True)
        else:
            print("kept: %s (not an intermediate of this film)" % f)
    print('cleaned intermediate video + audio')


def _mux_args(cfg, d, a, vf, from_final, ready, src_meta, out):
    """The mkvmerge arguments for a film -> (args, audio tracks, subtitle tracks, was film.json changed).

    Used for the real mux and for trial_mux, so the trial cannot pass where the mux would fail."""
    changed = False
    fpsd, src_path = fps_float(cfg), Path(cfg["source"])
    vid = from_final["id"] if from_final else 0
    primaries, transfer = ("9", "16") if is_hdr(cfg) else ("1", "1")
    args = ["-o", str(out)]
    if from_final:      # only the picture: everything else comes from its own file, as in the first mux
        args += ["--video-tracks", str(vid), "--no-audio", "--no-subtitles", "--no-buttons", "--no-chapters",
                 "--no-attachments", "--no-global-tags", "--no-track-tags"]
    na, audio_args, main = 0, [], default_track(ready)
    for e in ready:
        f = d / e["file"]
        lang = e.get("lang") or "und"
        if lang in ("und", "", "???") and not getattr(a, "no_ask", False) and (sys.stdin.isatty() or os.environ.get("FILM_ASK") == "1"):
            lang = (ask('Language for audio track [%d] %s' % (e["track"] + 1, e.get("mkv_name") or e.get("src") or ""), "eng") or "eng").strip()
            e["lang"] = lang
            changed = True
        o = ["--no-chapters", "--language", "0:%s" % lang]
        if e.get("mkv_name"):
            o += ["--track-name", "0:%s" % e["mkv_name"]]
        delay_ms = mux_sync_ms(e, f)
        if delay_ms:
            o += ["--sync", "0:%d" % delay_ms]
        # written also when off: a copied track can carry the flags of its source
        o += ["--default-track-flag", "0:%d" % (e is main), "--commentary-flag", "0:%d" % bool(e.get("commentary"))]
        audio_args += o + [str(f)]
        na += 1
    args += ["--default-duration", mkv_fps(cfg, fpsd).replace("0:", "%d:" % vid, 1),
             "--color-primaries", "%d:%s" % (vid, primaries),
             "--color-transfer-characteristics", "%d:%s" % (vid, transfer),
             "--color-matrix-coefficients", "%d:%s" % (vid, primaries),
             "--language", "%d:%s" % (vid, main_language(ready)),
             "--default-track-flag", "%d:1" % vid,
             str(vf)] + audio_args

    # subtitles: film.json -> subs\ (files) -> all the text ones from the source (+ PGS if answered yes)
    # An empty list is filled here, unless the user removed the last track (until a new import or --pgs).
    subs = cfg.get("subs") or []
    if getattr(a, "pgs", None) and not subs and cfg.pop("subs_removed", None):
        changed = True
    removed = not subs and cfg.get("subs_removed")
    if not subs and not removed:
        subs = choose_default_sub(cfg, discover_subs(d))
        if subs:
            cfg["subs"] = subs
            changed = True
            print('subs from subs\\: ' + ", ".join("%s [%s]" % (Path(s["file"]).name, s["lang"]) for s in subs))
    if not subs and not removed and src_meta and cfg.get("subs_auto", True):
        pol = cfg.setdefault("subs_policy", {})
        npgs = sum(1 for m in src_meta if m["pgs"])
        if npgs and "pgs" not in pol:
            if not getattr(a, "no_ask", False) and (sys.stdin.isatty() or os.environ.get("FILM_ASK") == "1"):
                ex = ", ".join((m["lang"] + (" " + m["name"] if m["name"] else "")) for m in src_meta if m["pgs"])
                ans = ask('Source has %d PGS tracks (%s...). Include them in the mux? (y/n)' % (npgs, ex[:70]), "n")
                pol["pgs"] = ans.strip().lower() in ("d", "da", "y", "yes", "1", "true")
            else:
                pol["pgs"] = False
            changed = True
        if getattr(a, "pgs", None) is not None and pol.get("pgs") != bool(a.pgs):
            pol["pgs"] = bool(a.pgs)
            changed = True
        entries, sel = auto_src_subs(src_meta, bool(pol.get("pgs")))
        if entries:
            cfg["subs"] = subs = choose_default_sub(cfg, entries)
            changed = True
            print('subs auto from source: %d text + %d PGS%s' % (
                sum(1 for m in sel if not m["pgs"]), sum(1 for m in sel if m["pgs"]),
                "" if pol.get("pgs") else ' (not PGS — film mux --pgs to include them)'))

    if getattr(a, "pgs", None) is not None and src_meta and subs:
        pol = cfg.setdefault("subs_policy", {})
        want = bool(a.pgs)
        if bool(pol.get("pgs")) != want or any(x.get("src_id") for x in subs):
            pol["pgs"] = want
            changed = True
            file_entries = [x for x in subs if not x.get("src_id")]
            merged = merge_src_subs(src_meta, True, subs)
            for x in merged:
                if x.get("codec") == "PGS":
                    x["enabled"] = want
            subs = merged + file_entries
            cfg["subs"] = subs
            print('source subs: %d text + %d PGS (%s) + %d files' % (
                sum(1 for x in merged if x.get("codec") != "PGS"), sum(1 for x in merged if x.get("codec") == "PGS"),
                "PGS checked" if want else "PGS unchecked", len(file_entries)))

    dedupe_sub_names(subs)
    subs = [x for x in subs if x.get("enabled", True)]
    src_entries = [x for x in subs if x.get("src_id")]
    file_entries = []
    for x in subs:
        if x.get("src_id"):
            continue
        f = d / x["file"]
        if not f.is_file():
            die(MISSING_SUBS % x["file"])
        file_entries.append((x, f))

    src_fid = 1 + na if src_entries else None
    file_first_fid = 1 + na + (1 if src_entries else 0)
    file_fids = {id(x): file_first_fid + index for index, (x, _f) in enumerate(file_entries)}

    file_args = []
    for x, f in file_entries:
        o = ["--no-chapters", "--language", "0:%s" % x.get("lang", "eng")] + sub_charset(f, x.get("lang") or "")
        if x.get("name"):
            o += ["--track-name", "0:%s" % x["name"]]
        o += ["--default-track-flag", "0:%d" % (1 if x.get("default") else 0), "--forced-display-flag", "0:%d" % bool(x.get("forced"))]
        if _split_sub_markers(x.get("name"))[1]:        # players pick these tracks by the flag, not by "SDH" in the name
            o += ["--hearing-impaired-flag", "0:1"]
        file_args += o + [str(f)]
    ns = len(file_entries)
    if src_entries:
        args += ["--no-video", "--no-audio", "--no-buttons", "--no-chapters", "--no-attachments", "--no-global-tags", "--no-track-tags",
                 "--subtitle-tracks", ",".join(str(x["src_id"]) for x in src_entries)]
        late = picture_start_ms(src_path)
        for x in src_entries:
            tid = x["src_id"]
            if late:        # their times count from the start of the source, those of the encode from its first frame
                args += ["--sync", "%s:%d" % (tid, -late)]
            args += ["--language", "%s:%s" % (tid, x.get("lang", "eng"))]
            if x.get("name"):
                args += ["--track-name", "%s:%s" % (tid, x["name"])]
            args += ["--default-track-flag", "%s:%d" % (tid, 1 if x.get("default") else 0),
                     "--forced-display-flag", "%s:%d" % (tid, bool(x.get("forced")))]
            if _split_sub_markers(x.get("name"))[1]:    # a flag that the source has already is kept by mkvmerge
                args += ["--hearing-impaired-flag", "%s:1" % tid]
        args += [str(src_path)]
        ns += len(src_entries)
    args += file_args

    if src_entries or file_entries:
        track_order = ["0:%d" % vid] + ["%d:0" % index for index in range(1, na + 1)]
        for x in subs:
            if x.get("src_id"):
                if src_fid is not None:
                    track_order.append("%d:%s" % (src_fid, x["src_id"]))
            elif id(x) in file_fids:
                track_order.append("%d:0" % file_fids[id(x)])
        args += ["--track-order", ",".join(track_order)]

    chx = d / "chapters.xml"
    use_chapters = bool(cfg.get("chapters", True))
    if use_chapters:
        if not chx.is_file() and src_path.is_file() and (probe_chapters_count(src_path) or 0) > 0:
            print('chapters.xml was missing: extracting it now from the source')
            extract_chapters_xml(src_path, d)
        if chx.is_file():
            args += ["--chapters", str(chx)]
    if a.title:
        args += ["--title", a.title]
    return args, na, ns, changed


def trial_mux(cfg, d):
    """The mux of this film with two seconds of black instead of the video, before hours of encoding.

    Everything else is real: subtitle files, languages, names, chapters, tags, audio that is already converted.
    -> (why mkvmerge refuses it, or None; [warnings]). Nothing in the film folder is changed."""
    cfg = copy.deepcopy(cfg)
    source = Path(cfg.get("source") or "")
    if not source.is_file():
        return None, []         # film check says so itself
    gone = missing_subs(cfg, d)
    if gone:
        return MISSING_SUBS % ", ".join(gone), []
    said, warns = io.StringIO(), []
    with tempfile.TemporaryDirectory(prefix="enkode-trial-") as folder:
        t = Path(folder)
        picture, sound = t / "video.264", t / "sound.flac"
        for wanted, made in ((["-f", "lavfi", "-i", "color=s=640x360:r=24:d=2", "-pix_fmt", "yuv420p", "-c:v", "libx264"], picture),
                             (["-f", "lavfi", "-i", "anullsrc=d=2"], sound)):
            r = run([paths.FFMPEG, "-v", "error", "-y"] + wanted + [made])
            if r.returncode or not made.is_file():
                return None, ["the trial mux could not run: ffmpeg: %s" % (r.stderr or "").strip()[-200:]]
        ready = []
        for e in cfg.get("audio") or []:
            if e.get("engine") == "skip":
                continue
            f = d / e["file"] if e.get("file") else None
            ready.append(dict(e, file=str(f if f and f.is_file() else sound)))
        cfg["chapters"] = bool(cfg.get("chapters", True)) and (d / "chapters.xml").is_file()
        title, meta = source_mkv_meta(source)
        a = SimpleNamespace(no_ask=True, pgs=None, title=cfg.get("title") or title_from_name(cfg["name"]) or title)
        out = t / "trial.mkv"
        with contextlib.redirect_stdout(said):
            normalize_subtitle_languages(cfg, d, meta)
            # Source subtitles are tested with tiny stand-ins, like audio that is not converted yet.
            # Giving mkvmerge the real source plus only its subtitle tracks makes it scan a feature-length
            # file before it writes the first packet, even with --stop-after-video-ends.
            source_subs = {m["id"] for m in meta}
            for index, entry in enumerate(cfg.get("subs") or []):
                if not entry.get("enabled", True) or entry.get("src_id") is None:
                    continue
                if entry["src_id"] not in source_subs:
                    return "source has no subtitle track %s for the mux" % entry["src_id"], warns
                stub = t / ("source-sub-%d.srt" % index)
                stub.write_text("1\n00:00:00,500 --> 00:00:01,500\nTrial\n", encoding="utf-8")
                entry["file"] = str(stub)
                del entry["src_id"]
            args, na, ns, _changed = _mux_args(cfg, d, a, picture, None, ready, meta, out)
            rc, merged = run_mux_progress(["--stop-after-video-ends"] + args)
        warns += [x[9:] for x in said.getvalue().splitlines() if x.startswith("WARNING: ")]
        if rc > 1 or not out.is_file():
            return (_mux_messages(merged, "error") or _mux_messages(merged) or "mkvmerge failed (%d)" % rc)[-600:].strip(), warns
        warns += ["mkvmerge: " + x for x in _mux_messages(merged, "warning").splitlines() if x.strip()]
        found = len(json.loads(run([paths.MKVMERGE, "-J", str(out)]).stdout or "{}").get("tracks") or [])
        if found != 1 + na + ns:
            warns.append("the trial mux has %d tracks instead of %d" % (found, 1 + na + ns))
        try:
            with contextlib.redirect_stdout(said):
                apply_saved_tags(cfg, t, out)
        except Exception as exc:
            warns.append("the tags could not be written: %s" % exc)
    return None, warns


def cmd_mux(a):
    """Video + audio + subtitles + chapters -> <name>.mkv, then tags and the final checks.

    The new file is built as <name>.muxing.mkv and replaces the final only when it is complete. When film cleanup
    removed the video stream, the video track is copied from the final itself.
    Exit codes: 1 = no new final, 3 = the final is there but the verifier found errors."""
    cfg, d = load_film(a.dir)
    fill_delays(cfg, d)
    check_name_tier(cfg, d, force=getattr(a, "force_name", False))
    vf = encoded_stream(cfg, d)
    encode = _read_json(d / "encode.json")
    from_final = video_track(vf) if vf.suffix.lower() == ".mkv" else None
    if vf.suffix.lower() == ".mkv":
        expected = int((encode.get("stats") or {}).get("frames") or 0)
        if not from_final or from_final["frames"] != expected:
            die("the video stream was cleaned up and %s has %s frames instead of %d, so it cannot replace it; film encode "
                "--force encodes again" % (vf.name, (from_final or {}).get("frames") or "an unknown number of", expected))
        print("video: copied from the final %s (the separate stream was cleaned up)" % vf.name)
    gone = missing_subs(cfg, d)
    if gone:
        die(MISSING_SUBS % ", ".join(gone))
    ready, missing = audio_to_mux(cfg, d)
    if missing:
        text = _missing_audio_text(cfg, missing)
        if not getattr(a, "allow_missing_audio", False):
            die("audio is not ready: %s. Run film audio first (or film mux --allow-missing-audio to leave %s out)" % (
                text, "it" if len(missing) == 1 else "them"))
        print("WARNING: muxing without audio that was planned: " + text)
    has_plus = False
    try:
        has_plus = has_hdr10plus(vf) if from_final else hdr10plus_inject(cfg, d, vf)
    except (Exception, SystemExit) as e:
        print('warning: HDR10+ was not applied: %s' % e)
    if has_plus and "HDR10+" not in cfg["name"]:
        print('WARNING: video has HDR10+, but the name says only HDR10 (film.json -> name: ...HDR10+...)')
    elif not has_plus and "HDR10+" in cfg["name"] and not getattr(a, "force_name", False):
        die("the name says HDR10+ but its metadata could not be added to the video (see above); rename the film or "
            "use --force-name")
    cfg, d = load_film(str(d))      # adding HDR10+ takes minutes: use film.json as it is now
    ready, _ = audio_to_mux(cfg, d)
    out = d / (cfg["name"] + ".mkv")
    tmp = d / (cfg["name"] + ".muxing.mkv")
    changed = False

    src_path = Path(cfg["source"])
    src_title, src_meta = source_mkv_meta(src_path)
    norm_changes = normalize_subtitle_languages(cfg, d, src_meta)
    if norm_changes:
        changed = True
        print('subs languages/names updated: ' + "; ".join(
            "%s -> %s" % ((old_lang or "-") + " " + (old_name or "-"),
                          new_lang + " " + new_name) for old_lang, old_name, new_lang, new_name in norm_changes))

    # title: --title, else cfg["title"], else from the name, else the source title
    if not getattr(a, "title", None):
        a.title = cfg.get("title") or title_from_name(cfg["name"]) or src_title
    if a.title and cfg.get("title") != a.title:
        cfg["title"] = a.title
        changed = True

    args, na, ns, asked = _mux_args(cfg, d, a, vf, from_final, ready, src_meta, tmp)
    use_chapters = "--chapters" in args
    if changed or asked:
        save_film(cfg, d)
    print('content: video + %d audio + %d subs%s%s  | title: %s' % (
        na, ns, ' + chapters' if use_chapters else "",
        "" if a.title else ' (no title)', a.title or "-"))
    print("mkvmerge -> %s" % out.name)
    tmp.unlink(missing_ok=True)
    rc, merged = run_mux_progress(args)
    warned = _mux_messages(merged, "warning")
    if warned:
        print("mkvmerge warnings:\n" + warned)
    if rc > 1 or not tmp.is_file():
        tmp.unlink(missing_ok=True)
        die('mkvmerge failed (%d): %s%s' % (rc, (_mux_messages(merged, "error") or _mux_messages(merged))[-600:].strip(),
                                            "; the old final was kept" if out.is_file() else ""))
    print(_mux_messages(merged)[-600:].strip())
    frames, expected = muxed_frames(tmp), int((_read_json(d / "encode.json").get("stats") or {}).get("frames") or 0)
    if frames and expected and frames != expected:
        tmp.unlink(missing_ok=True)
        die("%s has %d frames but the encode wrote %d: the stream is not the finished encode. film encode --force encodes "
            "again" % (vf.name, frames, expected))
    try:
        apply_saved_tags(cfg, d, tmp)
    except Exception as e:
        print("warning: saved tags couldn't be applied: %s" % e)
    try:
        _retry_busy(lambda: os.replace(tmp, out))
    except OSError as e:
        die("can't replace %s (%s): close the program that has it open and run film mux again. The new file is %s" % (
            out.name, e, tmp.name))
    print('done: %s (%.2f GB)' % (out, out.stat().st_size / 1e9))
    write_mux_manifest(cfg, d, na=na, ns=ns, stream=encode.get("output") or vf.name, missing_audio=[int(e.get("track") or 0) for e in missing])
    verified = None
    if not getattr(a, "no_verify", False) and os.environ.get("FILM_NO_VERIFY") != "1":
        print('verification (final checks)...')
        verified = run_final_verify(cfg, d, out)[0] == 0
    try:
        for x in bitrate_plots(cfg, d):
            print("plot: %s" % x)
    except Exception as e:
        print("warning: bitrate plots not generated: %s" % e)
    for x in hdr_plots(cfg, d):
        print("plot: %s" % x)
    try:
        refresh_description(d)   # after the plots, which it links; a description edited by hand stays as it is
    except Exception as e:
        print("warning: the description wasn't generated: %s" % e)
    if verified:
        keep_recipe(cfg, d)
    if a.clean and verified:
        _clean_intermediates(cfg, d, ([] if from_final else [vf]) + [d / e["file"] for e in ready])
    elif a.clean:
        print("WARNING: intermediates kept: %s" % (
            "the verification was skipped" if verified is None else "the verification found errors"))
    if verified is False:
        die("the final was written, but the verification found errors (see above; film verify checks it again): %s" % out.name,
            MUX_VERIFY_FAILED)


def keep_recipe(cfg, d):
    """The release is good: its recipe goes to _work/_history. A problem there never fails the mux."""
    try:
        path = save_recipe(cfg, d)
    except Exception as exc:
        print("warning: the recipe of the release was not saved: %s" % exc)
        return
    if path:
        print("recipe: %s (stays when the film folder is deleted)" % path)


def cmd_verify(a):
    """Run the verifier on the final MKV and write final_verify.json (for the app / recheck)."""
    cfg, d = load_film(a.dir)
    out = d / (cfg["name"] + ".mkv")
    if not out.is_file():
        die("can't find the final %s" % out)
    rc, _text, data = run_final_verify(cfg, d, out)
    if rc != 0:
        die("the verification found %s errors in %s" % (data.get("errors", "some"), out.name), MUX_VERIFY_FAILED)
    keep_recipe(cfg, d)
    print('verify done: %s (%d errors, %d warnings)' % (out.name, data.get("errors", 0), data.get("warnings", 0)))


# ---------------------------------------------------------------- tags (IMDB / TMDB / TVDB)
def _tag_simple(name, value):
    return ("    <Simple>\n      <Name>%s</Name>\n      <String>%s</String>\n    </Simple>\n" % (name, value))


def _tag_block(level, body):
    return ("  <Tag>\n    <Targets>\n      <TargetTypeValue>%s</TargetTypeValue>\n    </Targets>\n%s  </Tag>\n" % (level, body))


def _norm_imdb(s):
    s = (s or "").strip()
    m = re.search(r"title/(tt\d+)", s)
    if m:
        return m.group(1)
    if re.fullmatch(r"\d+", s):
        return "tt" + s
    if re.fullmatch(r"tt\d{5,}", s):
        return s
    return ""


def _norm_tmdb(s):
    """-> (kind empty or 'movie'/'tv', number)"""
    s = (s or "").strip()
    m = re.search(r"/(tv|movie)/(\d+)", s) or re.match(r"^(tv|movie)/(\d+)$", s)
    if m:
        return m.group(1), m.group(2)
    m = re.fullmatch(r"(\d+)", s)
    if m:
        return "", m.group(1)
    return "", ""


def _norm_tvdb(s):
    s = (s or "").strip()
    m = re.search(r"movies/(\d+)", s)
    if m:
        return "movies/" + m.group(1)
    m = re.search(r"(\d+)", s)
    if m:
        return m.group(1)
    return ""


def cmd_tags(a):
    cfg = None
    if a.file:
        f = Path(a.file).resolve()
        if not f.is_file():
            die("can't find %s" % f)
    else:
        cfg, d = load_film(a.dir)
        f = d / (cfg["name"] + ".mkv")
        if not f.is_file():
            die("can't find %s (run film mux first)" % f)
    saved = (cfg or {}).get("tags") or {}

    imdb_raw = a.imdb or saved.get("imdb") or ""
    if not imdb_raw:
        imdb_raw = input('IMDb (tt... or link): ')
    imdb = _norm_imdb(imdb_raw)
    if not imdb:
        die('IMDb looks odd: %s' % imdb_raw)

    tmdb_raw = a.tmdb or saved.get("tmdb") or ""
    if not tmdb_raw:
        tmdb_raw = input('TMDb (movie/123, tv/123 or link): ')
    kind, tmdb_id = _norm_tmdb(tmdb_raw)
    if not tmdb_id:
        die('TMDb looks odd: %s' % tmdb_raw)

    if a.tvdb is not None:
        tvdb_raw = a.tvdb
    elif "tvdb" in saved:
        tvdb_raw = saved.get("tvdb") or ""
    else:
        tvdb_raw = input("TVDB (id or link, Enter = don't set): ")
    tvdb_val = _norm_tvdb(tvdb_raw)

    ep = re.search(r"(?i)S(\d{1,2})E(\d{1,3})", f.name)
    if a.type:
        is_tv = a.type.lower().startswith("tv")
    elif kind:
        is_tv = (kind == "tv")
    elif a.season or tvdb_raw or ep:
        is_tv = True
    else:
        is_tv = False
    if not kind:
        kind = "tv" if is_tv else "movie"
    tmdb_val = "%s/%s" % (kind, tmdb_id)

    if is_tv:
        body = _tag_simple("IMDB", imdb) + _tag_simple("TMDB", tmdb_val)
        if tvdb_val:
            body += _tag_simple("TVDB2", tvdb_val) if tvdb_val.startswith("movies/") else _tag_simple("TVDB", tvdb_val)
        blocks = _tag_block(70, body)
        tvdb_tag = "TVDB2" if tvdb_val.startswith("movies/") else "TVDB"
        tvdb_out = tvdb_val
        if a.season and a.parts:
            blocks += _tag_block(60, _tag_simple("PART_NUMBER", a.season) + _tag_simple("TOTAL_PARTS", a.parts))
    else:
        tvdb_tag, tvdb_out = "TVDB2", ""
        if tvdb_val:
            tvdb_out = tvdb_val if tvdb_val.startswith("movies/") else "movies/" + tvdb_val
        body = _tag_simple("IMDB", imdb) + _tag_simple("TMDB", tmdb_val)
        if tvdb_out:
            body += _tag_simple("TVDB2", tvdb_out)
        blocks = _tag_block(50, body)

    xml = ('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE Tags SYSTEM "matroskatags.dtd">\n'
           "<Tags>\n" + blocks + "</Tags>\n")
    tf = Path(os.environ.get("TEMP", ".")) / "film-tags.xml"
    tf.write_text(xml, encoding="utf-8")

    # cover / attachment: every muxed attachment is removed
    j = {}
    try:
        j = json.loads(run([paths.MKVMERGE, "-J", str(f)]).stdout or "{}")
    except Exception:
        pass
    for at in (j.get("attachments") or []):
        run([paths.MKVPROPEDIT, str(f), "--delete-attachment", str(at.get("id"))])
        print('removed attachment %s: %s' % (at.get("id"), at.get("file_name")))

    run([paths.MKVPROPEDIT, str(f), "--tags", "global:" + str(tf)], check=True)
    if a.title:
        run([paths.MKVPROPEDIT, str(f), "--edit", "info", "--set", "title=" + a.title], check=True)

    if cfg is not None:
        cfg["tags"] = {"imdb": imdb, "tmdb": tmdb_val, "tvdb": tvdb_val}
        save_film(cfg, d)

    out = run([paths.MKVEXTRACT, str(f), "tags", "-"]).stdout or ""
    ok = (imdb in out) and (tmdb_val in out) and ((not tvdb_out) or (tvdb_out in out))
    print("tags %s:" % f.name)
    print("  IMDB  : %s" % imdb)
    print("  TMDB  : %s" % tmdb_val)
    if tvdb_out:
        print("  %s : %s" % (tvdb_tag, tvdb_out))
    print("  -> %s" % ("OK" if ok else "CHECK (can't find the values in the container)"))
    if not ok:
        sys.exit(1)
    if cfg is not None:
        tags_written(cfg, d)
