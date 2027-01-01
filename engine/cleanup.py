"""film cleanup: free the space of large intermediate files of finished films.

Two steps. The plan is read-only and lists single files with size and time. Apply gets such a list back, makes a
fresh plan and deletes only files that are in both with the same size and time. There are no wildcards.

A film qualifies only when its final .mkv is verified, current and holds the video of the last encode, so that film mux
can later take the video from there (encoder.stream_in_final)."""
from __future__ import annotations

import ctypes
import json
import os
from datetime import datetime
from pathlib import Path

from . import paths
from .core import _read_json, atomic_write_text, die
from .config import film_dir, read_film
from .encoder import stream_in_final
from .mux import final_freshness, video_track
from .state import JobScanError, running_jobs_info
from .jobs_queue import QueueFile, _queue_dir, _same_dir, queue_lock

# Files the engine writes next to film.json: elementary streams and the layers of a FEL bake.
VIDEO_FILES = ("video.264", "video.hevc", "video_dv.hevc", "out.hevc", "full.hevc", "bl.hevc", "el.hevc", "el.mks",
               "full.hevc.part", "bl.hevc.part", "el.hevc.part", "el.mks.part", "video_dv.hevc.part")
MEDIA_EXT = (".mkv", ".264", ".hevc", ".y4m")
HISTORY = "cleanup.json"
HISTORY_RUNS = 50


# ---------------------------------------------------------------- plan
def _blocking_job(d, jobs):
    for j in jobs:
        if j.get("dir"):
            if _same_dir(j["dir"], d):
                return "a job is running for this film (%s, PID %s)" % (j.get("action") or j.get("name"), j.get("pid"))
        elif j.get("action") != "queue":        # the film a queue works on is still listed in queue.txt
            return "a job is running and its film is not known (%s, PID %s)" % (j.get("action") or j.get("name"), j.get("pid"))
    return ""


def _in_queue(d):
    q = QueueFile.read()
    if any(_same_dir(_queue_dir(raw), d) for raw in q.items()):
        return "the film is in the queue"
    if any(_same_dir(_queue_dir(raw), d) for raw in q.failed()):
        return "the film has a failed entry in the queue: retry or dismiss it first"
    return ""


def _why_not(cfg, d, final, jobs):
    """Why nothing may be deleted for this film, or ''. jobs: running jobs, or an error text when unknown."""
    if isinstance(jobs, str):
        return "can't tell whether a job is running: %s" % jobs
    why = _blocking_job(d, jobs) or _in_queue(d)
    if why:
        return why
    encode = _read_json(d / "encode.json")
    if not encode.get("finished") or encode.get("error"):
        return "the last encode is not finished"
    if not final.is_file():
        return "there is no final .mkv"
    if not encode.get("build_key"):     # a new mux cannot add it, so do not suggest one
        return ("encoded with an older version that did not record its settings, so it is not certain that the final holds "
                "this video; its files can only be deleted by hand")
    fresh = final_freshness(cfg, d)
    if fresh["mux_stale"] is not False:
        return "the mux is out of date: run film mux" if fresh["mux_stale"] else "no information about the last mux: run film mux"
    if not fresh["verify_present"] or fresh["verify_stale"]:
        return "the final was not verified since it last changed: run film verify"
    if not fresh["verify_ok"] or fresh["verify_errors"]:
        return "the verification found errors"
    if stream_in_final(cfg, d) != final:
        return "the final was muxed from another encode: run film mux"
    frames, expected = (video_track(final) or {}).get("frames"), int((encode.get("stats") or {}).get("frames") or 0)
    if not frames or frames != expected:
        return "the final has %s video frames, the encode %d" % (frames or "an unknown number of", expected)
    return ""


def _real(path):
    return os.path.normcase(os.path.realpath(path))


def _file_item(root, path, kind, protected):
    """The plan entry of one file; None for anything but a plain file really inside the film folder."""
    rel = path.relative_to(root)
    if path.is_symlink() or not path.is_file():
        return None
    real = _real(path)
    if real != os.path.normcase(os.path.join(os.path.realpath(root), rel)) or real in protected:
        return None
    st = path.stat()
    return {"path": rel.as_posix(), "size": st.st_size, "kind": kind, "mtime": st.st_mtime_ns // 1_000_000}


def _candidates(d):
    """(path, kind) of the files that may be listed; each folder is read one level deep."""
    for p in sorted(d.iterdir()):
        name = p.name.lower()
        if name in VIDEO_FILES:
            yield p, "video"
        elif name.startswith("old_") and p.is_dir():
            yield from ((q, "old") for q in sorted(p.iterdir()) if q.suffix.lower() in MEDIA_EXT)
    for tests in (d / "tests", d / "tests" / "quick"):
        if tests.is_dir():
            yield from ((q, "test") for q in sorted(tests.iterdir()) if q.suffix.lower() in MEDIA_EXT)


def _film_items(cfg, d, final):
    used = [final, cfg.get("source")] + [d / e["file"] for key in ("audio", "subs") for e in cfg.get(key) or [] if e.get("file")]
    protected = {_real(p) for p in used if p}
    return [x for x in (_file_item(d, p, kind, protected) for p, kind in _candidates(d)) if x]


def _jobs_now():
    try:
        return running_jobs_info(strict=True)
    except JobScanError as exc:
        return str(exc)


def plan_film(d, jobs=None):
    """What can be deleted for one film; mtime is in milliseconds. Changes nothing."""
    d = film_dir(str(d))
    plan = {"dir": str(d), "folder": d.name, "eligible": False, "reason": "", "final": None, "items": [], "total": 0}
    try:
        cfg = read_film(d)
        final = d / (cfg["name"] + ".mkv")
        if final.is_file():
            plan["final"] = {"path": final.name, "size": final.stat().st_size}
        plan["reason"] = _why_not(cfg, d, final, _jobs_now() if jobs is None else jobs)
        if not plan["reason"]:
            plan["items"] = _film_items(cfg, d, final)
            plan["eligible"] = True
    except Exception as exc:
        plan.update(reason="film.json or the folder cannot be read: %s" % (exc or type(exc).__name__), eligible=False, items=[])
    plan["total"] = sum(x["size"] for x in plan["items"])
    return plan


# ---------------------------------------------------------------- Recycle Bin
class RecycleError(OSError):
    """The file did not go to the Recycle Bin (and was not deleted either)."""


def _bin_capacity(path):
    """Bytes the Recycle Bin of this file's drive may hold; 0 = switched off, None = unknown."""
    import winreg
    volume = ctypes.create_unicode_buffer(64)
    root = os.path.splitdrive(os.path.abspath(path))[0] + "\\"
    if not ctypes.windll.kernel32.GetVolumeNameForVolumeMountPointW(root, volume, 64):
        return None
    guid = volume.value[volume.value.find("{"):].rstrip("\\")
    key = r"Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume" + "\\" + guid
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as handle:
            if winreg.QueryValueEx(handle, "NukeOnDelete")[0]:
                return 0
            return int(winreg.QueryValueEx(handle, "MaxCapacity")[0]) * 2 ** 20
    except OSError:
        return None


def _shell_recycle(path):
    """Move one file to the Recycle Bin with SHFileOperation, without any window."""
    class FileOp(ctypes.Structure):
        _fields_ = [("hwnd", ctypes.c_void_p), ("wFunc", ctypes.c_uint), ("pFrom", ctypes.c_wchar_p),
                    ("pTo", ctypes.c_wchar_p), ("fFlags", ctypes.c_ushort), ("fAnyOperationsAborted", ctypes.c_int),
                    ("hNameMappings", ctypes.c_void_p), ("lpszProgressTitle", ctypes.c_wchar_p)]
    delete, silent, no_confirm, allow_undo, files_only, no_error_ui = 3, 0x4, 0x10, 0x40, 0x80, 0x400
    names = ctypes.create_unicode_buffer(str(path) + "\0")       # the list ends with a second NUL
    op = FileOp(None, delete, ctypes.cast(names, ctypes.c_wchar_p), None,
                silent | no_confirm | allow_undo | files_only | no_error_ui, 0, None, None)
    code = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
    if code or op.fAnyOperationsAborted:
        raise RecycleError("Windows could not move it to the Recycle Bin (code %#x)" % code)


def send_to_recycle_bin(path):
    """Move one file to the Recycle Bin or raise RecycleError; never falls back to deleting.

    The shell silently deletes a file for good when it does not fit, so the limit is checked first."""
    path = Path(path)
    if not paths.IS_WINDOWS:
        raise RecycleError("the Recycle Bin is only supported on Windows")
    size, limit = path.stat().st_size, _bin_capacity(path)
    if limit is None:
        raise RecycleError("the size limit of the Recycle Bin on %s is unknown, so the file could be deleted for good" % path.drive)
    if size > limit:
        raise RecycleError("larger than the Recycle Bin on %s allows (%.1f of %.1f GB)" % (path.drive, size / 2 ** 30, limit / 2 ** 30)
                           if limit else "the Recycle Bin is switched off on %s" % path.drive)
    _shell_recycle(path)
    if path.exists():
        raise RecycleError("the file is still there")


# ---------------------------------------------------------------- apply
def _remove(d, item, recycle):
    """Delete one planned file after a last look at it -> (status, reason)."""
    path = d / item["path"]
    now = _file_item(d, path, item["kind"], ())
    if not now or (now["size"], now["mtime"]) != (item["size"], item["mtime"]):
        return "skipped", "the file changed"
    try:
        if recycle:
            send_to_recycle_bin(path)
        else:
            os.unlink(path)
    except OSError as exc:
        return "failed", str(exc)
    return ("recycled" if recycle else "deleted"), ""


def apply_film(d, wanted, recycle=False):
    """Delete the requested files of one film that a fresh plan still lists -> {dir, folder, results, freed}."""
    results = []
    with queue_lock():          # the film cannot enter the queue meanwhile
        plan = plan_film(d)
        d = Path(plan["dir"])
        listed = {x["path"]: x for x in plan["items"]}
        for want in wanted:
            want = want if isinstance(want, dict) else {}
            path = want.get("path")
            item = listed.pop(path, None) if isinstance(path, str) else None
            if not plan["eligible"]:
                status, reason = "skipped", plan["reason"]
            elif item is None:
                status, reason = "skipped", "not in the current cleanup plan"
            elif (want.get("size"), want.get("mtime")) != (item["size"], item["mtime"]):
                status, reason = "skipped", "size or time is not the one in the plan"
            else:
                status, reason = _remove(d, item, recycle)
            results.append({"path": path, "kind": (item or {}).get("kind"), "size": (item or {}).get("size", 0),
                            "status": status, "reason": reason})
    done = [r for r in results if r["status"] in ("deleted", "recycled")]
    freed = sum(r["size"] for r in done)
    if done:
        history = _read_json(d / HISTORY)
        runs = history.get("runs") if isinstance(history, dict) else None
        runs = (runs if isinstance(runs, list) else []) + [{
            "at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"), "recycle": bool(recycle), "freed": freed,
            "items": [{k: r[k] for k in ("path", "kind", "size", "status")} for r in done]}]
        atomic_write_text(d / HISTORY, json.dumps({"schema": 1, "runs": runs[-HISTORY_RUNS:]}, indent=1, ensure_ascii=False))
    return {"dir": str(d), "folder": d.name, "results": results, "freed": freed}


def _read_request(text):
    """[(film folder, items)] from the --apply argument: the plan itself, or only the chosen items of it."""
    try:
        if text.startswith("@"):
            text = Path(text[1:]).read_text(encoding="utf-8-sig")
        films = json.loads(text)["films"]
        request = [(f["dir"], f["items"]) for f in films]
    except (OSError, ValueError, KeyError, TypeError) as exc:
        die('cleanup --apply wants {"films": [{"dir": ..., "items": [{"path", "size", "mtime"}]}]} or @file: %s' % (
            exc or type(exc).__name__))
    for folder, items in request:
        if not isinstance(folder, str) or not os.path.isabs(folder) or not isinstance(items, list):
            die("cleanup --apply: every film needs an absolute dir and a list of items")
    return request


def cmd_cleanup(a):
    """Plan (default) or delete (--apply) the large intermediates of finished films."""
    if a.apply is not None:
        films = [apply_film(folder, items, recycle=a.recycle) for folder, items in _read_request(a.apply)]
        data = {"schema": 1, "recycle": bool(a.recycle), "films": films, "freed": sum(f["freed"] for f in films)}
    else:
        jobs = _jobs_now()
        films = [plan_film(folder, jobs) for folder in (a.dir or [os.getcwd()])]
        data = {"schema": 1, "films": films, "total": sum(f["total"] for f in films)}
    if a.json:
        print(json.dumps(data, ensure_ascii=False, indent=1))
        return
    for f in films:
        print(f["folder"])
        if a.apply is None and not f["eligible"]:
            print("  nothing to clean: %s" % f["reason"])
        for x in f.get("results") or f.get("items") or []:
            print("  %-8s %9.2f GB  %s%s" % (x.get("status") or x["kind"], x["size"] / 1e9, x["path"],
                                             ("  (%s)" % x["reason"]) if x.get("reason") else ""))
    print("%s: %.2f GB" % ("freed" if a.apply is not None else "can be freed", data.get("freed", data.get("total")) / 1e9))
