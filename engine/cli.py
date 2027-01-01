"""Command line: the argument parser and main(). Importing it loads the whole engine."""
from __future__ import annotations

import argparse
import contextlib
import json
import sys
import time
from datetime import datetime
from pathlib import Path

from . import paths
from .core import LAST_ERROR, LockTimeout, atomic_write_text, crash, die, lock_is_held
from .config import film_dir
from .audio import cmd_audio, cmd_audio_add, cmd_audio_defaults, cmd_audio_set
from .encoder_defaults import cmd_encoder_defaults
from .subs import cmd_subs_discover, cmd_subs_normalize, cmd_subs_remove, cmd_subs_set, cmd_subs_source
from .subsync import cmd_subs_brief, cmd_subs_check, cmd_subs_fix
from .vpy import cmd_vpy, vdetail_cli, vdump_cli
from .edges import cmd_autocrop, cmd_edges
from .hdr import cmd_cll
from .compare import cmd_compare, cmd_cropview, cmd_link_add, cmd_view
from .frames import cmd_compare_frames
from .proofs import cmd_proof_add, cmd_reupscaled
from .quality import cmd_teste, cmd_vmaf, cmd_worst
from .quick import cmd_test_or_quick
from .describe import cmd_descriere, cmd_describe, cmd_plot
from .history import cmd_history
from .mux import cmd_mux, cmd_tags, cmd_verify
from .state import JobScanError, cmd_jobs, cmd_next, cmd_state
from .jobs_queue import cmd_queue
from .cleanup import cmd_cleanup
from .rename import cmd_rename
from .toolcheck import cmd_tool_check
from .settings import COPY_FIELDS, cmd_copy_settings, cmd_set, cmd_tune
from .create import cmd_new, cmd_new_batch, cmd_suggest_names
from .interlace import cmd_deinterlace
from .workflow import cmd_check, cmd_encode, cmd_queue_space
from .selftest import cmd_deploy, cmd_selftest


def _creation_options(parser):
    """What `film new` and `film newbatch` can do after creating a film."""
    parser.add_argument("--queue-tests", default=None, metavar="CRFS|auto",
                        help='add the tests of each new film to the queue (never an encode; runner not started)')
    parser.add_argument("--copy-from", default=None, metavar="FILM",
                        help='then copy its settings from this film: tune, filters, crop, audio, subs_policy (not the CRF)')


JOBS = ("encode", "audio", "mux", "test")       # their failure is kept in last_error.json of the film
UPDATE_LOCK = ".tool-update.lock"       # held by the app while it replaces tools (app/src-tauri/src/deps.rs)


def wait_for_tool_update(timeout=1800, pause=2.0):
    """A job does not start with tools that are being replaced; an update does not start while a job runs."""
    lock, said, until = paths.ENGINE_DIR / UPDATE_LOCK, False, time.monotonic() + timeout
    while lock_is_held(lock):
        if not said:
            print("the app is updating the tools; starting when it is done...", flush=True)
            said = True
        if time.monotonic() >= until:
            die("the update of the tools does not end; close the app and start again")
        time.sleep(pause)


def _film_folder(a):
    """The film folder a command works in, or None."""
    where = getattr(a, "dir", None)
    if a.cmd == "queue" or not (where is None or isinstance(where, str)):
        return None
    d = film_dir(where)
    return d if (d / "film.json").is_file() else None


def run_command(a):
    """Run a parsed command. Every failure ends in die(), so the queue runner learns the reason."""
    d = _film_folder(a)
    kept = d / LAST_ERROR if d and a.cmd in JOBS else None
    if kept:
        with contextlib.suppress(OSError):
            kept.unlink(missing_ok=True)
    try:
        try:
            if a.cmd in JOBS + ("cll",):        # the queue starts its jobs through here too
                wait_for_tool_update()
            a.func(a)
        except (LockTimeout, JobScanError) as exc:
            die(str(exc))
        except Exception as exc:
            crash(exc, d or paths.WORKROOT, a.cmd)
    except SystemExit as stop:
        reason = getattr(stop, "reason", None)      # missing when a step that already told its own reason failed
        if kept and reason and stop.code:
            with contextlib.suppress(OSError):
                atomic_write_text(kept, json.dumps({
                    "at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"), "command": a.cmd, "code": stop.code,
                    "reason": reason}, indent=1, ensure_ascii=False) + "\n")
        raise


def main():
    argv = sys.argv[1:]
    if argv and argv[0] == "_vdetail":
        vdetail_cli(argv[1:])
        return
    if argv and argv[0] == "_vdump":
        vdump_cli(argv[1:])
        return
    if not argv:
        argv = ["next"]
    p = argparse.ArgumentParser(description='film.py - x264/x265 encoding from VapourSynth')
    sub = p.add_subparsers(dest="cmd", required=True)

    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--dir", default=None, help='movie folder (default: current folder)')

    n = sub.add_parser("new", parents=[common], help='new film: reads the source, writes film.json + video.vpy + qpfile')
    n.add_argument("remux")
    n.add_argument("--name", default=None)
    n.add_argument("--codec", choices=["x265", "x264"], default=None)
    n.add_argument("--crf", default=None, type=float)
    n.add_argument("--preset", default=None)
    n.add_argument("--crop", default=None, help='left,right,top,bottom (default from L5 for DV, otherwise measured automatically)')
    n.add_argument("--no-autocrop", action="store_true", help="don't measure black bars (crop 0 if not DV/--crop)")
    n.add_argument("--width", default=None, type=int)
    n.add_argument("--group", default=None, help='group in name (default: yours for the tier, from groups.json)')
    n.add_argument("--tier", choices=["compact", "transparent"], default=None,
                   help='compact = 2-pass 11950; transparent = CRF (without it, new asks)')
    n.add_argument("--bitrate", default=None, type=float, help='kb/s for compact (default 11950)')
    n.add_argument("--no-bake", action="store_true")
    n.add_argument("--no-ask", action="store_true", help="don't ask anything (use detected / arguments)")
    n.add_argument("--force", action="store_true")
    n.add_argument("--queue", action="store_true", help="after creation import source subtitles and add the film to the queue (does not start the runner)")
    n.add_argument("--no-edges", action="store_true", help="don't check edges at the end")
    n.add_argument("--imdb", default=None, help='tt... or link (saved to film.json -> tags, applied at mux)')
    n.add_argument("--tmdb", default=None, help='movie/123, tv/123 or link')
    n.add_argument("--tvdb", default=None, help='id or movies/...')
    _creation_options(n)
    n.set_defaults(func=cmd_new)

    nb = sub.add_parser("newbatch", help='new from multiple sources: one auto-named film folder per file, same settings')
    nb.add_argument("remuxes", nargs="*")
    nb.add_argument("--plan", default=None, metavar="JSON|@FILE", help='instead of files: [{"src": ..., "name": ..., "imdb": ..., "tmdb": ..., "tvdb": ...}] (only src is needed)')
    nb.add_argument("--codec", choices=["x265", "x264"], default=None)
    nb.add_argument("--crf", default=None, type=float)
    nb.add_argument("--preset", default=None)
    nb.add_argument("--crop", default=None)
    nb.add_argument("--no-autocrop", action="store_true")
    nb.add_argument("--width", default=None, type=int)
    nb.add_argument("--group", default=None)
    nb.add_argument("--tier", choices=["compact", "transparent"], default=None)
    nb.add_argument("--bitrate", default=None, type=float)
    nb.add_argument("--no-bake", action="store_true")
    nb.add_argument("--no-ask", action="store_true")
    nb.add_argument("--force", action="store_true")
    nb.add_argument("--queue", action="store_true", help="add every successful film to the queue (runner not started)")
    nb.add_argument("--no-edges", action="store_true")
    nb.add_argument("--imdb", default=None)
    nb.add_argument("--tmdb", default=None)
    nb.add_argument("--tvdb", default=None)
    _creation_options(nb)
    nb.set_defaults(func=cmd_new_batch)

    sgn = sub.add_parser("suggest-names", help='propose release names for sources (parts + name); creates nothing')
    sgn.add_argument("files", nargs="+", metavar="FILE")
    sgn.add_argument("--json", action="store_true", help="output JSON")
    sgn.add_argument("--codec", choices=["x265", "x264"], default=None)
    sgn.add_argument("--tier", choices=["compact", "transparent"], default=None)
    sgn.add_argument("--group", default=None)
    sgn.add_argument("--series", action="store_true", help='the files are episodes: read "Part 1" and "01" as E01')
    sgn.set_defaults(func=cmd_suggest_names)

    v = sub.add_parser("vpy", parents=[common], help='regenerate video.vpy from film.json')
    v.set_defaults(func=cmd_vpy)

    t = sub.add_parser("test", parents=[common], help='sample 30x250: CRFs or variants (x265 and x264)')
    t.add_argument("crfs", nargs="?", default=None, help='18,19,20 (works without --crf too), or auto: 2-3 CRFs starting '
                   'from your earlier results; it only recommends, you choose')
    t.add_argument("--crf", default=None, help='e.g. 18,19,20 (default: crf from film.json)')
    t.add_argument("--chunks", type=int, default=None,
                   help='scenes in the sample (default 30, or the sample the film has); another number cuts a new sample')
    t.add_argument("--len", type=int, default=None, help='frames per scene (default 250)')
    t.add_argument("--skip-start", type=int, default=1000)
    t.add_argument("--preset", default=None)
    t.add_argument("--tag", default=None, help="variant name: crf_<crf>_<tag>.mkv (e.g. --tag aq085)")
    t.add_argument("--variant", action="append", default=None,
                   help='one-off variant: "NAME[:key=val;key=val;extra=--flag]" (repeat for 2-3 variants)')
    t.add_argument("--tune", action="append", default=None, help='override for test only: aq-strength=1.0 pbratio=1.2 (not saved)')
    t.add_argument("--extra", default=None, help='extra x265 flags for test only (e.g. "--deblock -4:-4")')
    t.add_argument("--abr", nargs="?", const="auto", default=None,
                   help='variants at the SAME bitrate (2-pass): --abr = base bitrate at the first CRF; --abr 18000 = fixed target')
    t.add_argument("--resample", action="store_true")
    t.add_argument("--quick", action="store_true",
                   help='only compare settings: each --variant (up to 6) next to the film settings at the same bitrate, on a '
                        'minute of the hardest scenes; the CRF tests stay as they are')
    t.add_argument("--smoke", action="store_true", help="1 sample x 24 frames, ultrafast")
    t.add_argument("--no-probe", action="store_true", help='sample at equal intervals only (without the dark/bright/grain/flat probes)')
    t.add_argument("--no-metric", "--no-ssim", dest="no_metric", action="store_true", help="don't measure VMAF on variants (libvmaf from ffmpeg)")
    t.set_defaults(func=cmd_test_or_quick)

    e = sub.add_parser("encode", parents=[common], help='full encode (FEL bake if applicable)')
    e.add_argument("--measure-cll", action="store_true", help='measure CLL/FALL on the baked clip before x265 (awsmfunc) -> video.max_cll + L6')
    e.add_argument("--crf", default=None, type=float, help='CRF (forces CRF mode for this run)')
    e.add_argument("--bitrate", default=None, type=float, help='kb/s: 2-pass at this target (e.g. 11950 for Compact)')
    e.add_argument("--preset", default=None)
    e.add_argument("--limit", type=int, default=None, help='only the first N frames (quick test)')
    e.add_argument("--no-bake", action="store_true")
    e.add_argument("--keep", action="store_true", help="keep the intermediates (full/bl/el)")
    e.add_argument("--force", action="store_true",
                   help='encode again even if a finished encode with the same settings is there')
    e.add_argument("--no-mux", action="store_true", help="after encode don't run audio+mux automatically")
    e.add_argument("--reuse-only", action="store_true",
                   help="go on with audio and mux only; fail instead of encoding the video again")
    e.set_defaults(func=cmd_encode)

    au = sub.add_parser("audio", parents=[common], help='convert audio according to the plan in film.json')
    au.add_argument("--dry", action="store_true")
    au.add_argument("--no-ask", action="store_true", help="don't ask for commentary track names (keep the title from source)")
    au.set_defaults(func=cmd_audio)

    qs = sub.add_parser("queue-space", help='does the whole queue fit on the disk? Changes nothing')
    qs.add_argument("--json", action="store_true")
    qs.set_defaults(func=cmd_queue_space)

    hi = sub.add_parser("history", help='the recipes of verified releases (_work/_history), also of films whose folder is gone')
    hi.add_argument("name", nargs="?", help="print the whole recipe of this release")
    hi.add_argument("--json", action="store_true")
    hi.set_defaults(func=cmd_history)

    aus = sub.add_parser("audio-set", parents=[common],
                         help='edit an audio track in film.json (engine, bitrate, language, name, delay, done/file)')
    aus.add_argument("index", type=int, help="audio[] track index (0-based)")
    aus.add_argument("set", nargs="+", metavar="key=value",
                     help="engine=... fmt=... bitrate=... lang=... mkv_name=... default=... commentary=... done=... "
                          "delay_ms=ABSOLUTE (delay=+200/-200 is a change from the current delay)")
    aus.set_defaults(func=cmd_audio_set)

    aua = sub.add_parser("audio-add", parents=[common],
                         help='add the audio tracks of another version or cut to film.json')
    aua.add_argument("--file", action="append", required=True, metavar="FILE",
                     help='video or audio file to take the audio tracks from (repeat for more files)')
    aua.set_defaults(func=cmd_audio_add)

    m = sub.add_parser("mux", parents=[common], help='mkvmerge: video + audio + subtitles (source) + chapters')
    m.add_argument("--title", default=None)
    m.add_argument("--clean", action="store_true")
    m.add_argument("--no-ask", action="store_true", help="don't ask anything (PGS: no; missing languages: eng)")
    m.add_argument("--pgs", action=argparse.BooleanOptionalAction, default=None,
                   help='include PGS tracks from source (--pgs / --no-pgs); saved in film.json subs_policy')
    m.add_argument("--no-verify", action="store_true", help="don't run the final check after mux")
    m.add_argument("--allow-missing-audio", action="store_true",
                   help="mux even if a planned audio track was not converted (it is left out)")
    m.add_argument("--force-name", action="store_true", help="mux even if group/tier/bitrate don't match")
    m.set_defaults(func=cmd_mux)

    sbc = sub.add_parser("subs-check", parents=[common],
                         help='measure the subtitle files against the sound and a reference; changes nothing')
    sbc.add_argument("--disc", action="store_true", help='use the subtitles of the source as reference too (reads the whole file)')
    sbf = sub.add_parser("subs-fix", parents=[common],
                         help='repair a constant delay, a wrong frame rate, the encoding and Romanian letters')
    sbb = sub.add_parser("subs-brief", parents=[common], help='print the task for an AI, with the measurements')
    for parser, func in ((sbc, cmd_subs_check), (sbf, cmd_subs_fix), (sbb, cmd_subs_brief)):
        parser.add_argument("--json", action="store_true")
        parser.set_defaults(func=func)
    for parser in (sbf, sbb):
        parser.add_argument("index", type=int, nargs="+", help="subs[] track index (0-based)")

    sbn = sub.add_parser("subs-normalize", parents=[common],
                         help='normalize auto subtitle languages/names from source and files')
    sbn.set_defaults(func=cmd_subs_normalize)

    sbd = sub.add_parser("subs-discover", parents=[common],
                         help='rebuild file tracks from subs\\, keeping source tracks')
    sbd.set_defaults(func=cmd_subs_discover)

    ssrc = sub.add_parser("subs-source", parents=[common],
                          help='source subtitle tracks -> film.json subs[] (text checked, PGS unchecked)')
    ssrc.add_argument("--pgs", action="store_true", help='include PGS in the list too (unchecked)')
    ssrc.set_defaults(func=cmd_subs_source)

    sbs = sub.add_parser("subs-set", parents=[common],
                         help='edit a track in subs[] (lang, name, default, forced, file)')
    sbs.add_argument("index", type=int, help="subs[] track index (0-based)")
    sbs.add_argument("set", nargs="+", metavar="key=value",
                     help="lang=... name=... default=true|false forced=true|false file=...")
    sbs.set_defaults(func=cmd_subs_set)

    sbr = sub.add_parser("subs-remove", parents=[common],
                         help='remove subtitle tracks from film.json -> subs[] (files stay)')
    sbr.add_argument("index", nargs="*", type=int, default=[], help="subs[] track indexes (0-based), e.g. 0 2 5")
    sbr.add_argument("--all", action="store_true", help='remove every subtitle track from film.json (files stay)')
    sbr.set_defaults(func=cmd_subs_remove)

    tu = sub.add_parser("tune", parents=[common], help='settings that change per movie (aq, psy, ip/pb, bf/ref)')
    tu.add_argument("set", nargs="*", help="key=val (ex. aq-strength=0.9 bframes=8)")
    tu.add_argument("--reset", action="store_true", help='return to the house default')
    tu.set_defaults(func=cmd_tune)

    stp = sub.add_parser("set", parents=[common],
                         help='set video fields in film.json (crf, crop, preset, tune.*) and save')
    stp.add_argument("set", nargs="+", metavar="key=value",
                     help='crop=left,right,top,bottom width=... preset=... rc=crf|2pass crf=... tune.aq-strength=... subs.order=...')
    stp.add_argument("--vpy", action="store_true", help='also regenerate video.vpy after saving')
    stp.set_defaults(func=cmd_set)

    cps = sub.add_parser("copy-settings", help='copy settings from one film to others (film.json + video.vpy)')
    cps.add_argument("--from", dest="source", required=True, metavar="FILM", help='folder name in _work or path')
    cps.add_argument("--to", nargs="+", required=True, metavar="FILM")
    cps.add_argument("--fields", default=None, help='comma-separated: %s (default: all)' % ",".join(COPY_FIELDS))
    cps.add_argument("--json", action="store_true", help="output JSON")
    cps.set_defaults(func=cmd_copy_settings)

    q = sub.add_parser("queue", help='queue (queue.txt in _work): add/addtest/addmux/list/remove/move/clear/retry/dismiss/pause/resume/start; no action = run')
    q.add_argument("dirs", nargs="*", help='[add|addtest|addmux|list|remove|move|clear|retry|dismiss|pause|resume|start|run] + movie folders (name from _work or path)')
    q.add_argument("--steps", default="encode", help='encode,audio (default: encode)')
    q.add_argument("--crf", type=float, default=None, help='on add: writes CRF to film.json; on run: CRF for all')
    q.add_argument("--no-start", action="store_true", help="on add: only add, don't start the queue")
    q.add_argument("--hold", action="store_true", help='wait for Enter at the end (window started by queue add)')
    q.add_argument("--preset", default=None)
    q.add_argument("--limit", type=int, default=None)
    q.add_argument("--stop", action="store_true", help='stops at the first error')
    q.add_argument("--test-mode", choices=["crf", "bitrate"], default=None,
                   help='queue addtest: crf (list of CRFs) or bitrate (one kb/s target)')
    q.add_argument("--test-value", default=None, help='queue addtest: CRF list, auto, or bitrate kb/s')
    q.add_argument("--chunks", type=int, default=None, help='queue addtest: scenes in the sample (see film test --chunks)')
    q.add_argument("--resample", action="store_true", help='queue addtest: cut a new sample first')
    q.add_argument("--quick", action="store_true", help='queue addtest: only compare settings (see film test --quick)')
    q.add_argument("--variant", action="append", default=None,
                   help='queue addtest: variant spec NAME[:key=val;...] (repeat for up to 3)')
    q.add_argument("--expect", default=None, metavar="FOLDER",
                   help='queue remove N / move A B: refuse (exit 3) unless that position holds this folder')
    q.add_argument("--all", action="store_true", help='queue retry / dismiss: every failed entry')
    q.add_argument("--json", action="store_true", help='queue list: output JSON')
    q.add_argument("--auto", action="store_true",
                   help='queue run started by a program: exit 0 when another runner is active or nothing waits')
    q.set_defaults(func=cmd_queue)


    tc = sub.add_parser("tool-check", help='use a tool on a few seconds of generated sound or picture, for example after an update')
    tc.add_argument("tool", nargs="*", help="deew, dee_shim, truehdd, flac, x264, x265, vapoursynth, vsview, felbaker (all without it)")
    tc.add_argument("--json", action="store_true")
    tc.set_defaults(func=cmd_tool_check)

    rn = sub.add_parser("rename", parents=[common],
                        help='new release name: film.json and the final .mkv, without a new mux')
    rn.add_argument("name", nargs="?", default=None, help='without it: the name the final .mkv has now')
    rn.set_defaults(func=cmd_rename)

    ck = sub.add_parser("check", parents=[common], help='checks before encode (name, crop, bake, space, subtitles, tags)')
    ck.set_defaults(func=cmd_check)

    tz = sub.add_parser("teste", parents=[common], help='tests table (kb/s, QP I/P/B, VMAF) + QP target for encode; writes tests\\rezultate.txt and plan.txt')
    tz.set_defaults(func=cmd_teste)
    ds = sub.add_parser("descriere", parents=[common], help='writes descriere.txt (BBCode) from film.json + log: audio NOTES and auto LOGS')
    ds.add_argument("--force", action="store_true", help='replace a text edited by hand too (kept in descriere.prev.txt)')
    ds.set_defaults(func=cmd_descriere)
    dsc = sub.add_parser("describe", parents=[common],
                         help='the description as editable rows: show (--json), --save, --raw, --import; no option = print the text')
    dsc.add_argument("--json", action="store_true", help='model, text, warnings and suggestions as JSON')
    dsc.add_argument("--series", nargs="+", default=None, metavar="DIR", help='other episode folders that share this description')
    dsc.add_argument("--no-series", action="store_true", help='treat the film alone, even if it was saved as part of a series')
    dsc.add_argument("--import", dest="import_", action="store_true",
                     help='read the rows from the existing descriere.txt (writes nothing without --save)')
    dsc.add_argument("--save", nargs="?", const="", default=None, metavar="JSON|@FILE",
                     help='store the rows and write descriere.txt; without a value: the rows of --import')
    dsc.add_argument("--raw", default=None, metavar="TEXT|@FILE", help='write this text as it is (counts as edited by hand)')
    dsc.add_argument("--upload-plots", action="store_true",
                     help='upload the plots that have no slow.pics link yet, or finish an upload that stopped (nothing else uploads)')
    dsc.set_defaults(func=cmd_describe)
    pl = sub.add_parser("plot", parents=[common], help='charts of the source and the encode: bitrate over time, Dolby Vision, HDR10+')
    pl.add_argument("--source", action=argparse.BooleanOptionalAction, default=True, help='also the source graph (--no-source = encode only)')
    pl.set_defaults(func=cmd_plot)

    ac = sub.add_parser("autocrop", parents=[common], help='measure black bars on bright frames and set crop in film.json')
    ac.add_argument("--dry", action="store_true", help="show only, don't write")
    ac.add_argument("--samples", type=int, default=None)
    ac.add_argument("--src", default=None, help=argparse.SUPPRESS)
    ac.add_argument("--json", action="store_true", help=argparse.SUPPRESS)
    ac.add_argument("--ffms2", action="store_true", help=argparse.SUPPRESS)
    ac.set_defaults(func=cmd_autocrop)

    di = sub.add_parser("deinterlace", parents=[common],
                        help='measure if the source is telecined or interlaced and set TIVTC or QTGMC in film.json (film new does it too)')
    dm = di.add_mutually_exclusive_group()
    dm.add_argument("--dry", action="store_true", help="show only, don't write")
    dm.add_argument("--scan", action="store_true", help="measure and save the recommendation without changing the setting")
    dm.add_argument("--apply-saved", action="store_true", help="apply the recommendation saved by --scan (no new measurement)")
    di.add_argument("--scenes", type=int, default=None, help="how many scenes to measure (default 40; thorough 120)")
    di.add_argument("--preview", action="store_true",
                    help="open VSView on the raw source vs deinterlaced source (plus the final encode when it exists); no encode")
    di.set_defaults(func=cmd_deinterlace)

    ed = sub.add_parser("edges", parents=[common], help="dirty lines: measure the edges, add rektlvls/bbmod to film.json")
    ed.add_argument("--dry", action="store_true", help="report only, don't write to film.json")
    ed.add_argument("--samples", type=int, default=None, help='how many probe frames (default 30)')
    ed.add_argument("--clear", action="store_true", help='remove edge lines from film.json')
    ed.add_argument("--view", action="store_true", help='open VSView with Before / After (edges); works with --dry')
    ed.set_defaults(func=cmd_edges)

    vw = sub.add_parser("view", parents=[common], help='open VSView on video.vpy (check the crop)')
    vw.add_argument("script", nargs="?", default="video.vpy")
    vw.set_defaults(func=cmd_view)
    cv = sub.add_parser("cropview", parents=[common],
                        help='open VSView on the crop: full source or Before/After (preview only)')
    cv.add_argument("--source", action="store_true", help='open the uncropped source only')
    cv.add_argument("--crop", default=None, help='draft crop L,R,T,B; never saved')
    cv.add_argument("--width", type=int, default=None, help='draft target width; never saved')
    cv.add_argument("--height", type=int, default=None, help='draft target height; never saved')
    cv.add_argument("--resize", default=None, help='draft resize kernel; never saved')
    cv.set_defaults(func=cmd_cropview)

    tg = sub.add_parser("tags", parents=[common], help="IMDB/TMDB/TVDB tags in the container (mkvpropedit)")
    tg.add_argument("imdb", nargs="?", default=None, help='tt... or link (empty = from film.json or ask)')
    tg.add_argument("tmdb", nargs="?", default=None, help='movie/123, tv/123 or link')
    tg.add_argument("--tvdb", default=None)
    tg.add_argument("--title", default=None)
    tg.add_argument("--season", default=None)
    tg.add_argument("--parts", default=None)
    tg.add_argument("--type", default=None, help='tv / movie (default based on tmdb)')
    tg.add_argument("--file", default=None, help='the .mkv file (default: <name>.mkv from folder)')
    tg.set_defaults(func=cmd_tags)

    cp = sub.add_parser("compare", parents=[common], help='source + final encode + other releases in VSView')
    cp.add_argument("extra", nargs="*", help='other files: "path.mkv" or "path.mkv|Name" (e.g. another group\'s encode)')
    cp.add_argument("--names", nargs="+", default=None, help='names for the source and your release (e.g. --names Source Encode)')
    cp.add_argument("--crop", default=None)
    cp.add_argument("--tonemap", action="store_true", help=argparse.SUPPRESS)
    cp.add_argument("--baked", action="store_true", help='add the baked source (BL+EL) after the source, for DV P7 FEL')
    cp.add_argument("--no-ask", action="store_true", help='no questions: only source + yours (+ whatever you pass on the command line)')
    cp.add_argument("--no-labels", action="store_true", help='no top-left text (name, frame, frame type)')
    cp.add_argument("--no-tonemap", action="store_true", help='raw HDR instead of tonemapped (default tonemapped)')
    cp.add_argument("--update", action="store_true", help='regenerate compare.vpy without opening VSView (press Ctrl+R in the open viewer)')
    cp.add_argument("--align", action="store_true",
                    help='find the frame offset and the position of the other files from their pictures first')
    cp.set_defaults(func=cmd_compare)

    la = sub.add_parser("link-add", parents=[common], help="save a slow.pics link in film.json -> links.slowpics[]")
    la.add_argument("url")
    la.set_defaults(func=cmd_link_add)

    rp = sub.add_parser("reupscaled", parents=[common],
                        help='Reupscaled Downscale proof: compare the source with the smaller encode upscaled back to it (VSView)')
    rp.add_argument("--no-tonemap", action="store_true", help="raw HDR instead of tonemapped")
    rp.add_argument("--no-labels", action="store_true", help="no text burned into the frames")
    rp.set_defaults(func=cmd_reupscaled)

    pp = sub.add_parser("proof-add", parents=[common], help="save a slow.pics link of a separately uploaded proof")
    pp.add_argument("kind", choices=("reupscaled", "deinterlace"))
    pp.add_argument("url")
    pp.set_defaults(func=cmd_proof_add)

    vf = sub.add_parser("verify", parents=[common], help='run the final check on the final and write final_verify.json')
    vf.set_defaults(func=cmd_verify)

    vm = sub.add_parser("vmaf", parents=[common], help='VMAF on the full final movie (takes time)')
    vm.set_defaults(func=cmd_vmaf)

    cf = sub.add_parser("compare-frames", parents=[common], help='frames that are B-frames in every tab of the comparison, for VSView')
    cf.add_argument("--count", type=int, default=15)
    cf.add_argument("--json", action="store_true")
    cf.set_defaults(func=cmd_compare_frames)

    wf = sub.add_parser("worst", parents=[common], help='open the worst VMAF frames from a test in VSView')
    wf.add_argument("--final", action="store_true", help='the weakest places of the final, after film vmaf')
    wf.add_argument("--tag", default=None, help='variant from tests (default: the one with the lowest average VMAF)')
    wf.add_argument("--count", type=int, default=8, help='how many frames (default 8)')
    wf.set_defaults(func=cmd_worst)

    s = sub.add_parser("status", parents=[common], help='same as film next')
    s.set_defaults(func=cmd_next)

    cl = sub.add_parser("cll", parents=[common], help='measure MaxCLL/MaxFALL on the baked/final clip (awsmfunc); --set -> film.json + L6 RPU')
    cl.add_argument("--file", default=None, help='mkv to measure (default: bake.vpy with bl/el)')
    cl.add_argument("--set", action="store_true", help='write the values to film.json -> video.max_cll and to p81.rpu Level 6')
    cl.set_defaults(func=cmd_cll)

    nx = sub.add_parser("next", parents=[common], help='where you are and what command comes next (same: film with no arguments)')
    nx.set_defaults(func=cmd_next)
    stj = sub.add_parser("state", parents=[common], help='state of the movies (list or --dir) + active job; --json for the app')
    stj.add_argument("--json", action="store_true", help="output JSON")
    stj.add_argument("--no-jobs", action="store_true", help='no longer runs PowerShell/CIM; the app already has the job list')
    stj.set_defaults(func=cmd_state)
    cln = sub.add_parser("cleanup", help='large files of finished films that can go: a read-only plan, or --apply a list from it')
    cln.add_argument("--dir", action="append", default=None, help='movie folder; repeat for several (default: current folder)')
    cln.add_argument("--apply", default=None, metavar="JSON|@FILE",
                     help='delete exactly these files: {"films": [{"dir", "items": [{"path", "size", "mtime"}]}]}')
    cln.add_argument("--recycle", action="store_true", help='with --apply: move them to the Recycle Bin')
    cln.add_argument("--json", action="store_true", help="output JSON")
    cln.set_defaults(func=cmd_cleanup)
    jbj = sub.add_parser("jobs", help="what's running now (film.py / encoders); --json for the app")
    jbj.add_argument("--json", action="store_true", help="output JSON")
    jbj.set_defaults(func=cmd_jobs)
    adp = sub.add_parser("audio-defaults", help='audio defaults for new movies (compact / transparent)')
    adp.add_argument("--json", action="store_true", help="output JSON")
    adp.add_argument("--set-json", default=None, metavar="JSON", help='save the values and keep the rest')
    adp.set_defaults(func=cmd_audio_defaults)
    edp = sub.add_parser("encoder-defaults", help='encoder settings new Transparent movies start with, per codec')
    edp.add_argument("--json", action="store_true", help="output JSON")
    edp.add_argument("--set-json", default=None, metavar="JSON",
                     help='{"x264": {"aq-strength": 0.75}}: save these and keep the rest; {"x264": null} goes back to the built-in ones')
    edp.set_defaults(func=cmd_encoder_defaults)
    stt = sub.add_parser("selftest", help='full test on the clips in _tests/filmdev (~5 min)')
    stt.set_defaults(func=cmd_selftest)
    dp = sub.add_parser("deploy", help='_tools_dev -> _tools (only if nothing is running and selftest passes)')
    dp.add_argument("--skip-test", action="store_true")
    dp.set_defaults(func=cmd_deploy)

    # drag & drop on film.cmd: film.cmd "remux.mkv" = film.py new "remux.mkv"
    if argv and argv[0] not in sub.choices and not argv[0].startswith("-") and Path(argv[0]).is_file():
        argv = ["new"] + argv
    run_command(p.parse_args(argv))
