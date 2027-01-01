"""Film state and running jobs, for the CLI (next, state, jobs) and the app (--json)."""
from __future__ import annotations

import contextlib
import io
import json
import os
import re
import shlex
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

from . import paths
from .core import _read_json, atomic_write_text, num
from .config import (
    TIER_GROUP, film_dir, film_rc, film_tier, group_names, load_film, name_group, rc_str, read_film, tune_str,
)
from .encoder import stream_in_final, x265_stats
from .encoder_defaults import new_film_tune
from .compare import compare_config_for_state, compare_history_for_state
from .probe import source_video_kbps
from .quality import sample_info, saved_recommendation
from .quick import quick_state
from .mux import final_freshness, moved_final


def _git_head_short(here):
    """Short HEAD commit of the engine repository, read from .git directly so
    `film state --json` no longer spawns a git process on every app poll."""
    hex_hash = re.compile(r"[0-9a-fA-F]{7,40}")
    try:
        git_dir = Path(here) / ".git"
        if git_dir.is_file():
            text = git_dir.read_text(encoding="utf-8", errors="replace").strip()
            m = re.match(r"gitdir:\s*(.+)", text)
            if not m:
                return ""
            target = Path(m.group(1).strip())
            git_dir = target if target.is_absolute() else (Path(here) / target)
        common = git_dir
        commondir = git_dir / "commondir"
        if commondir.is_file():
            rel = commondir.read_text(encoding="utf-8", errors="replace").strip()
            if rel:
                candidate = (git_dir / rel).resolve()
                if candidate.is_dir():
                    common = candidate
        head = (git_dir / "HEAD").read_text(encoding="utf-8", errors="replace").strip()
        if hex_hash.fullmatch(head):
            return head[:7]
        if not head.startswith("ref:"):
            return ""
        ref = head[4:].strip()
        loose = common / ref
        if loose.is_file():
            value = loose.read_text(encoding="utf-8", errors="replace").strip()
            if hex_hash.fullmatch(value):
                return value[:7]
        packed = common / "packed-refs"
        if packed.is_file():
            for line in packed.read_text(encoding="utf-8", errors="replace").splitlines():
                line = line.strip()
                if not line or line.startswith(("#", "^")):
                    continue
                parts = line.split(None, 1)
                if len(parts) == 2 and parts[1] == ref and hex_hash.fullmatch(parts[0]):
                    return parts[0][:7]
    except Exception:
        pass
    return ""


def _engine_version(here):
    """The version of an installed package, or of the app in the same checkout; None when unknown."""
    for name in ("enkode-package.json", "app/package.json"):
        try:
            return str(json.loads((here / name).read_text(encoding="utf-8"))["version"])
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return None


def _engine_info():
    """Engine information for the app: commit, features."""
    here = paths.ENGINE_DIR
    commit = _git_head_short(here)
    if not commit:          # an installed package has no git history
        try:
            commit = (here / "commit.txt").read_text(encoding="utf-8").strip()[:7]
        except OSError:
            pass
    return {"path": str(paths.ENTRY), "commit": commit, "version": _engine_version(here), "groups": TIER_GROUP,
            "features": ["shim", "state_json", "jobs_json", "audio_defaults", "audio_routing_defaults",
                         "subs_order", "state_no_jobs", "final_manifest", "verify_final", "cll_mode",
                         "tests_vmaf", "final_vmaf", "worst_frames", "lang_variants", "english_output",
                         "subs_remove_all", "subs_remove_many", "vpy_direct", "encode_reuse_only", "platform_paths",
                         "work_dir_override", "python_verify", "python_compare", "python_vpy_fallback",
                         "state_broken", "rate_set", "queue_retry", "queue_expect", "queue_json",
                         "suggest_names", "newbatch_plan", "newbatch_tags", "newbatch_language", "queue_tests_on_create", "copy_settings", "describe", "describe_meta",
                         "cleanup", "rename", "subs_check", "audio_layout", "tool_check", "test_sample", "test_progress", "queue_mux", "edge_ranges", "bitrate_plot",
                         "quick_compare", "encoder_defaults", "history", "queue_space", "worst_final", "queue_restore", "compare_align", "compare_frames"],
            "python": sys.executable}


def _job_dir_from_cmd(cmd):
    if not paths.IS_WINDOWS:
        try:
            tokens = shlex.split(cmd)
        except ValueError:
            tokens = []
        for index, token in enumerate(tokens):
            if token == "--dir" and index + 1 < len(tokens):
                return tokens[index + 1]
            if token.startswith("--dir="):
                return token.split("=", 1)[1]
    m = re.search(r"--dir(?:=|\s+)(?:\"([^\"]+)\"|'([^']+)'|(\S+))", cmd)
    if m:
        return (m.group(1) or m.group(2) or m.group(3) or "").rstrip("\"'")
    m = re.search(r"_work[\\/]+([^\\/\"'\s]+)", cmd, re.I)
    if m:
        return str(paths.WORKROOT / m.group(1))
    return ""


class JobScanError(RuntimeError):
    """The process list could not be read: what is running is unknown, which is not the same as nothing."""


def _windows_job_rows():
    ps = ("[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); "      # else a folder with \u0219 or \u021b matches no job
          "Get-CimInstance Win32_Process -Filter \"Name='python.exe' OR Name='pythonw.exe' OR Name='x265.exe' OR Name='x264.exe'\" "
          "| ForEach-Object { \"$($_.ProcessId)`t$($_.Name)`t$($_.CommandLine)\" }")
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=90)
    except (OSError, subprocess.SubprocessError) as exc:
        raise JobScanError("can't read the process list: %s" % exc)
    rows = []
    for line in (r.stdout or "").splitlines():
        parts = line.split("\t", 2)
        if len(parts) == 3 and parts[0].strip().isdigit():
            rows.append((int(parts[0]), parts[1], parts[2]))
    # This process is a python.exe too, so an empty answer means the query failed.
    own_name = Path(sys.executable).name.lower() in ("python.exe", "pythonw.exe")
    if r.returncode != 0 or (own_name and not rows):
        raise JobScanError("can't read the process list: %s" % (
            (r.stderr or "").strip()[:200] or "exit code %s, no answer" % r.returncode))
    return rows


def _proc_job_rows():
    """Linux /proc scanner: (pid, executable name, command line). No third-party deps."""
    rows = []
    proc = Path("/proc")
    if not proc.is_dir():
        raise JobScanError("can't read the process list: no /proc")
    for entry in proc.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            raw = (entry / "cmdline").read_bytes()
        except OSError:
            continue
        args = [part.decode("utf-8", "replace") for part in raw.split(b"\0") if part]
        if not args:
            continue
        try:
            comm = (entry / "comm").read_text(encoding="utf-8", errors="replace").strip()
        except OSError:
            comm = ""
        name = Path(args[0]).name or comm
        rows.append((int(entry.name), name, shlex.join(args)))
    return rows


def _ps_job_rows():
    """Fallback for POSIX systems without /proc (for example macOS)."""
    try:
        r = subprocess.run(["ps", "-axo", "pid=,comm=,args="], capture_output=True, text=True, errors="replace")
    except OSError as exc:
        raise JobScanError("can't read the process list: %s" % exc)
    if r.returncode != 0:
        raise JobScanError("can't read the process list: ps exit code %d" % r.returncode)
    rows = []
    for line in (r.stdout or "").splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) == 3 and parts[0].isdigit():
            rows.append((int(parts[0]), Path(parts[1]).name, parts[2]))
    return rows


def running_jobs_info(strict=False):
    """Running film.py actions and encoders, structured for the app and CLI.

    When the process list cannot be read: an empty list for display, or JobScanError with strict=True,
    for every decision about starting something."""
    try:
        rows = (_windows_job_rows() if paths.IS_WINDOWS else
                _proc_job_rows() if sys.platform.startswith("linux") else _ps_job_rows())
    except JobScanError:
        if strict:
            raise
        return []
    me = {os.getpid(), os.getppid()}
    jobs = []
    for pid, name, cmd in rows:
        if pid in me or "selftest" in cmd or "deploy" in cmd or "film_notify" in cmd:
            continue
        if "_tests" in cmd.lower() and "filmdev" in cmd.lower():
            continue   # the x264/x265 children of film selftest do not block the app
        nm = name.lower()
        stem = nm[:-4] if nm.endswith(".exe") else nm
        action = ""
        if stem in ("x265", "x264"):
            name = stem + ".exe" if paths.IS_WINDOWS else stem
            kind = "encoder"
        else:
            m = re.search(r"film\.py[\"']?\s+(encode|queue|audio|mux|cll|test)\b", cmd)
            if not m:
                continue
            action = m.group(1)
            kind = "film"
        jd = _job_dir_from_cmd(cmd)
        jobs.append({"pid": pid, "name": name, "kind": kind, "action": action,
                     "dir": jd, "folder": Path(jd).name if jd else "", "cmd": cmd[:300]})
    return jobs


def tests_time(tdir):
    """When the newest test ran ("YYYY-MM-DD HH:MM:SS"), or None.

    The test logs decide; crf_points.json counts only when the logs are gone, because `film teste` rewrites
    it without running any test."""
    stamps = []
    for pattern in ("*.log", "crf_points.json"):
        for p in tdir.glob(pattern):
            try:
                stamps.append(p.stat().st_mtime)
            except OSError:
                pass
        if stamps:
            return datetime.fromtimestamp(max(stamps)).strftime("%Y-%m-%d %H:%M:%S")
    return None


def track_kbps(cfg):
    """Bitrate of the source video (kb/s), or None. Read once per file and kept in _source_kbps.json: film state runs
    often, and a source that went offline keeps its number."""
    src = str(cfg.get("source") or "")
    if not src:
        return None
    try:
        st = os.stat(src)
        sig = [st.st_size, int(st.st_mtime)]
    except OSError:
        sig = None
    global _TRACK_KBPS
    store = paths.WORKROOT / "_source_kbps.json"
    if _TRACK_KBPS is None or _TRACK_KBPS[0] != store:
        saved = _read_json(store)
        _TRACK_KBPS = (store, saved if isinstance(saved, dict) else {})
    known = _TRACK_KBPS[1]
    entry = known.get(src)
    if sig is None or (entry and entry.get("sig") == sig):
        return entry.get("kbps") if entry else None
    try:
        kbps = source_video_kbps(src)
    except Exception:
        return None
    known[src] = {"sig": sig, "kbps": round(kbps) if kbps else None}
    try:
        atomic_write_text(store, json.dumps(known, ensure_ascii=False, indent=1))
    except OSError:
        pass
    return known[src]["kbps"]


_TRACK_KBPS = None


def saved_tune(codec, tier):
    """What a new film of this kind starts with, for "changed" and Reset in the app."""
    with contextlib.redirect_stdout(io.StringIO()):     # a broken file is reported by its own command
        return new_film_tune(codec, tier)


def build_film_state(cfg, d):
    """Film state from the files in the folder (same logic as film next), as a dict."""
    v = cfg["video"]
    codec, tier = cfg.get("codec", "x265"), film_tier(cfg)
    rcs = film_rc(cfg)
    name = cfg["name"]
    tdir = d / "tests"
    # a test that failed or still runs has a log too, but no result
    logs = [p for p in sorted(tdir.glob("crf_*.log")) if x265_stats(p)] if tdir.is_dir() else []
    vids = [p for p in (d / "video_dv.hevc", d / "video.hevc", d / "video.264") if p.is_file()]
    held = None if vids else stream_in_final(cfg, d)     # film cleanup removed the stream, the final still has it
    final = d / (name + ".mkv")
    moved = moved_final(cfg, d)
    compare_done = (d / "compare.vpy").is_file() or bool(cfg.get("compare"))
    desc_done = (d / "descriere.txt").is_file()
    aud = cfg.get("audio") or []
    aud_need = [e for e in aud if e.get("engine") not in ("skip", "manual")]
    aud_done = sum(1 for e in aud_need if e.get("done"))
    st = _read_json(d / "encode.json")
    st = st if isinstance(st, dict) else {}
    running = bool(st.get("started") and not st.get("finished"))
    for _lg in (d / "x265.log", d / "x264.log"):
        if _lg.is_file() and time.time() - _lg.stat().st_mtime < 600 and not x265_stats(_lg):
            running = True
            st.setdefault("started", '? (log updated at %s)' % datetime.fromtimestamp(_lg.stat().st_mtime).strftime("%H:%M"))
    # the stream of an encode that runs, was interrupted, or was refused for its frame count is there but not usable
    video_ready = (bool(vids) and not running and not st.get("error")) or bool(held)
    later = bool(logs) or video_ready or final.is_file() or running
    edges_done = ((d / "edges.txt").is_file() or (d / "margini.txt").is_file()
                  or bool((v.get("filters") or {}).get("edges")) or later)
    enc_done = video_ready or final.is_file() or running
    test_suffix = ('  - optional for 2-pass' if rcs[0] == "2pass" else
                   ('  - skipped, encode is done' if enc_done and not logs else ""))
    rows = [
        {"key": "new", "done": True, "label": "new (film.json, video.vpy, qpfile)"},
        {"key": "edges", "done": edges_done, "label": "edges (dirty lines)"},
        {"key": "test", "done": bool(logs) or rcs[0] == "2pass" or enc_done,
         "label": "test (%d logs in tests\\)%s" % (len(logs), test_suffix)},
        {"key": "encode", "done": video_ready or final.is_file(),
         "label": "encode%s" % (('  (started %s, not finished yet?)' % st.get("started")) if running else "")},
        {"key": "audio", "done": bool(aud_need) and aud_done == len(aud_need),
         "label": 'audio (%d/%d tracks)' % (aud_done, len(aud_need))},
        {"key": "mux", "done": final.is_file(), "label": "mux -> %s.mkv" % name},
        {"key": "tags", "done": bool(cfg.get("tags")), "label": "tags (IMDb/TMDb)"},
        {"key": "compare", "done": compare_done, "label": "compare (compare.vpy)"},
        {"key": "descriere", "done": desc_done, "label": 'description (descriere.txt)'},
    ]
    warnings = []
    if "-" in name and name_group(name)[0] not in TIER_GROUP:
        warnings.append('group in name (%s) is not %s - rename the release before upload'
                        % (name.rsplit("-", 1)[-1], group_names()))
    if not edges_done:
        nxt, nkey = "film edges", "edges"
    elif not logs and rcs[0] == "crf" and not enc_done:
        c = float(v.get("crf") or 19)
        nxt, nkey = "film test %s,%s,%s" % (num(c - 1), num(c), num(c + 1)), "test"
    elif not video_ready and not final.is_file():
        if running:
            nxt, nkey = ('(encode seems started at %s; wait for it or check the process)' % st.get("started")), "encode_running"
        elif rcs[0] == "crf":
            est = saved_recommendation(d)       # the one the app shows
            hint = ('   (starting point of the tests: %s; compare via %s)' % (
                num(est), "tests\\compare.bat" if paths.IS_WINDOWS else "film view tests/compare_files.vpy")) if est else ""
            nxt, nkey = "film encode --crf %s%s" % (num(v.get("crf") or 19), hint), "encode"
        else:
            nxt, nkey = "film encode   (2-pass %d kb/s)" % rcs[1], "encode"
    elif aud_need and aud_done < len(aud_need):
        nxt, nkey = "film audio", "audio"
    elif not final.is_file():
        nxt, nkey = "film mux", "mux"
    elif not cfg.get("tags"):
        nxt, nkey = "film tags tt... movie/...", "tags"
    elif not compare_done:
        nxt, nkey = 'film compare   (then comps, description, upload)', "compare"
    elif not desc_done:
        nxt, nkey = "film descriere", "descriere"
    else:
        nxt, nkey = "", "done"
    return {
        "dir": str(d), "folder": d.name, "name": name, "codec": codec, "tier": tier,
        "rc": rcs[0], "crf": float(rcs[1]) if rcs[0] == "crf" else (v.get("crf") or None),
        "bitrate": int(rcs[1]) if rcs[0] == "2pass" else (v.get("bitrate") or None),
        "rate_set": v.get("rate_set") or None,
        "rc_label": rc_str(rcs), "preset": v.get("preset"), "bake": bool(v.get("bake")),
        "hdr": bool(v.get("hdr")), "dv": bool(v.get("dv")),
        "width": v.get("width"), "height": v.get("height"), "crop": v.get("crop"),
        "info": {k: (cfg.get("info") or {}).get(k) for k in ("width", "height", "fps", "frames")},
        "created": cfg.get("created"),
        "audio": {"total": len(aud), "needed": len(aud_need), "done": aud_done},
        "tests": {"logs": [p.name for p in logs],
                  "vmaf": [p.name for p in sorted(tdir.glob("*.vmaf.json"))],
                  "has_results": (tdir / "rezultate.txt").is_file(),
                  "at": tests_time(tdir), "sample": sample_info(tdir), "quick": quick_state(cfg, tdir)},
        "source_kbps": track_kbps(cfg),
        "default_tune": saved_tune(codec, tier),
        "encode": {"running": running, "started": st.get("started"), "finished": st.get("finished"),
                   "stats": st.get("stats"), "video_ready": video_ready, "video_in_final": bool(held),
                   "error": st.get("error"), "final": final.is_file()},
        "checklist": {r["key"]: r["done"] for r in rows},
        "rows": rows, "next": nxt, "next_key": nkey, "warnings": warnings,
        "final_freshness": final_freshness(cfg, d),
        "moved_final": moved.name if moved else None,
        "compare": compare_config_for_state(cfg, d),
        "compare_history": compare_history_for_state(cfg, d),
        "updated_ts": int((d / "film.json").stat().st_mtime),
    }


def cmd_next(a):
    """Film state + the next command, from the files in the folder (not from memory)."""
    d = Path(a.dir).resolve() if a.dir else Path.cwd()
    if not (d / "film.json").is_file():
        print('Not a movie folder (film.json missing): %s' % d)
        print('next: film new %s' % ('"<remux>.mkv"   (or drag the remux onto film.cmd)'
                                      if paths.IS_WINDOWS else '"/path/to/<remux>.mkv"'))
        return
    cfg, d = load_film(str(d))
    st = build_film_state(cfg, d)
    print("%s" % st["name"])
    print("  %s, tier %s, %s, bake=%s, tune %s" % (st["codec"], st["tier"], st["rc_label"],
                                                  st["bake"], tune_str(cfg)))
    for r in st["rows"]:
        print("  [%s] %s" % ("x" if r["done"] else " ", r["label"]))
    for w in st["warnings"]:
        print('  WARNING: %s' % w)
    print('next: %s' % st["next"])


def cmd_state(a):
    """Every film in the work folder (or one with --dir): checklist, next step and active job; --json for the app.

    A film that cannot be read goes to `broken` and never hides the others."""
    jobs = [] if getattr(a, "no_jobs", False) else running_jobs_info()
    if a.dir:
        d = film_dir(a.dir)
        if not (d / "film.json").is_file():
            load_film(a.dir)   # exits with the usual message
        dirs = [d]
    else:
        def changed(p):
            try:
                return (p / "film.json").stat().st_mtime
            except OSError:
                return 0
        dirs = sorted([p for p in paths.WORKROOT.iterdir() if p.is_dir() and (p / "film.json").is_file()],
                      key=changed, reverse=True) if paths.WORKROOT.is_dir() else []
    films, broken = [], []
    for d in dirs:
        try:
            st = build_film_state(read_film(d), d)
        except Exception as exc:
            error = "film.json has no %s" % exc if isinstance(exc, KeyError) else str(exc) or type(exc).__name__
            broken.append({"dir": str(d), "folder": d.name, "error": error})
            continue
        cands = [j for j in jobs if j.get("dir") and Path(j["dir"]).resolve() == d.resolve()]
        st["job"] = next((j for j in cands if j.get("kind") == "film"), cands[0] if cands else None)
        films.append(st)
    if a.json:
        print(json.dumps({"schema": 1, "engine": _engine_info(), "running": jobs, "films": films,
                          "broken": broken},
                         ensure_ascii=False, indent=1))
        return
    for st in films:
        done = ",".join(k for k, ok in st["checklist"].items() if ok) or "-"
        print('%s  %s %s %s | %s | next: %s' % (st["name"], st["codec"], st["tier"],
                                                   st["rc_label"], done, st["next"]))
    for item in broken:
        print('BROKEN  %s: %s' % (item["folder"], item["error"]))


def cmd_jobs(a):
    jobs = running_jobs_info()
    if a.json:
        print(json.dumps({"schema": 1, "jobs": jobs}, ensure_ascii=False, indent=1))
        return
    if not jobs:
        print('nothing is running')
        return
    for j in jobs:
        print("%d %s %s%s%s" % (j["pid"], j["name"], j["kind"], ("/" + j["action"]) if j["action"] else "",
                                (" | " + j["folder"]) if j["folder"] else ""))


def running_jobs():
    """Encodes, queues and encoders running now, without this process. JobScanError when that is unknown."""
    return ["%d %s %s" % (j["pid"], j["name"], j["cmd"][:240]) for j in running_jobs_info(strict=True)]
