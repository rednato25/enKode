"""The film queue (queue.txt in the work folder) and its runner.

Files, all next to queue.txt:
  queue.txt            one entry per line; see QUEUE_HEADER. Comments and '# FAILED' lines are kept by every edit.
  queue.failed.json    [{raw, reason, at, log}] for the '# FAILED' lines
  queue.pause          exists = wait before the next entry
  queue.log            what the runner did
  .queue.txt.lock      held for an instant during each edit
  queue.runner.lock    held by the runner while it lives; its text is {pid, started, raw}
"""
from __future__ import annotations

import contextlib
import json
import locale
import os
import re
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path

from . import paths
from .core import (
    LockTimeout, _read_json, _retry_busy, _spawn_kwargs, atomic_write_text, die, file_lock, final_check_reason, lock_is_held, num, trim_log,
)
from .config import film_lock, film_rc, film_tier, rc_str, read_film, save_film, strip_jsonc
from .encoder import encode_can_resume
from .state import JobScanError, running_jobs

QUEUE_TXT = paths.WORKROOT / "queue.txt"     # one film folder per line; can be edited while the queue runs
QUEUE_PAUSE = paths.WORKROOT / "queue.pause"  # exists = the queue waits after the current entry

QUEUE_HEADER = (
    "# film queue: one folder per line (name from _work or full path), top to bottom.",
    "# Edit anytime (order, add, delete); it is re-read before each movie.",
    "# A finished movie disappears from here; a failed one stays as '# FAILED ...' (skipped). # at the start = skipped.",
    "# CRF is the one from film.json (film queue add --crf N changes it); if a final .mkv already exists,",
    "# the old encode is moved to old_crfX before encoding.",
)
QUEUE_LEGACY_HEADER = ("# coada film:", "# Editezi oricand", "# CRF-ul e cel din film.json")
QUEUE_FAIL_MARK = "# FAILED "
QUEUE_LEGACY_FAIL_MARK = "# ESUAT "
QUEUE_ACTIONS = ("add", "addtest", "addmux", "list", "remove", "clear", "pause", "resume", "move", "start", "run",
                 "retry", "dismiss", "restore")
EXIT_MOVED = 3   # --expect: the position holds another folder now
EXIT_VERIFY = 3  # from film encode / film mux: the final .mkv is written, but the verifier found errors


def _now():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


# ---------------------------------------------------------------- one entry
def _queue_resolve(x):
    for dd in (Path(x), paths.WORKROOT / x, Path.cwd() / x):
        if (dd / "film.json").is_file():
            return dd.resolve()
    die("can't find film.json for %s (folder in _work or full path)" % x)


def _queue_parse(raw):
    """Return (folder path, test spec or None, error or None) for one queue line.

    Normal lines are folder paths. A queued test is the folder, a tab, then
    ``mux`` (audio and mux of a finished video) or
    ``test {json}`` with mode/value/variants (the same arguments as film test;
    value ``auto`` lets film test choose the CRFs).
    """
    where, sep, payload = str(raw).partition("\t")
    path = where.strip().strip('"').rstrip("\\/")
    if not sep:
        return path, None, None
    payload = payload.strip()
    if payload == "mux":
        return path, {"mode": "mux"}, None
    if not payload.startswith("test "):
        return path, None, "unknown queue entry suffix"
    try:
        spec = json.loads(payload[5:])
    except Exception as exc:
        return path, None, "bad queued test: %s" % exc
    if (not isinstance(spec, dict) or spec.get("mode") not in ("crf", "bitrate")
            or not str(spec.get("value") or "").strip()):
        return path, None, "bad queued test"
    variants = spec.get("variants") or []
    if not isinstance(variants, list):
        return path, None, "bad queued test variants"
    found = {"mode": spec["mode"], "value": str(spec["value"]).strip(), "variants": [str(v) for v in variants]}
    if isinstance(spec.get("chunks"), int):
        found["chunks"] = spec["chunks"]
    if spec.get("resample"):
        found["resample"] = True
    if spec.get("quick"):
        found["quick"] = True
    return path, found, None


def _queue_dir(raw):
    """Absolute folder of an entry (a bare name means a folder in _work); it may not exist."""
    path = Path(_queue_parse(raw)[0])
    return path if path.is_absolute() else paths.WORKROOT / path


def _same_dir(a, b):
    return os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))


def _same_entry(a, b):
    """The same job: the same folder (by name or path) and the same payload."""
    return a.partition("\t")[2].strip() == b.partition("\t")[2].strip() and _same_dir(_queue_dir(a), _queue_dir(b))


def _queue_names_dir(raw, folder):
    """Does the user's folder argument (name or path) mean this entry? The folder itself may be gone."""
    folder = str(folder).strip().strip('"')
    d = _queue_dir(raw)
    return _same_dir(d, paths.WORKROOT / folder) or _same_dir(d, folder)


def _queue_test_summary(spec):
    label = ("CRF " + spec["value"]) if spec["mode"] == "crf" else (spec["value"] + " kb/s")
    variants = spec.get("variants") or []
    if spec.get("quick"):
        label = "quick comparison"
    if variants:
        names = [v.split(":", 1)[0].strip() or v.strip() for v in variants]
        label += " · variants: " + ", ".join(names)
    return label


def _queue_label(raw):
    try:
        _path, spec, _error = _queue_parse(raw)
        d = _queue_dir(raw)
        c = json.loads(strip_jsonc((d / "film.json").read_text(encoding="utf-8")))
        label = "%s  (%s, %s)" % (d.name, c.get("codec", "x265"), rc_str(film_rc(c)))
        if spec and spec["mode"] == "mux":
            label += "  [mux]"
        elif spec:
            label += "  [tests: %s]" % _queue_test_summary(spec)
        return label
    except Exception:
        return str(raw)


# ---------------------------------------------------------------- queue.txt
def _failed_raw(line):
    """The entry behind a '# FAILED ...' (or legacy '# ESUAT ...') line, else None."""
    for mark in (QUEUE_FAIL_MARK, QUEUE_LEGACY_FAIL_MARK):
        if line.startswith(mark):
            return line[len(mark):].strip()
    return None


class QueueFile:
    """queue.txt as lines: edits touch the entries, everything else (failures, the user's comments) stays."""

    def __init__(self, lines=()):
        self.lines = list(lines)

    @classmethod
    def read(cls):
        if not QUEUE_TXT.is_file():
            return cls()
        data = _retry_busy(QUEUE_TXT.read_bytes, timeout=1.0)
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = data.decode(locale.getpreferredencoding(False), errors="replace")
        lines = [ln.strip() for ln in text.splitlines()]
        return cls(ln for ln in lines if ln and ln not in QUEUE_HEADER and not ln.startswith(QUEUE_LEGACY_HEADER))

    def save(self):
        atomic_write_text(QUEUE_TXT, "".join(x + "\n" for x in list(QUEUE_HEADER) + self.lines))

    def _entry_lines(self):
        return [i for i, ln in enumerate(self.lines) if not ln.startswith("#")]

    def items(self):
        return [self.lines[i] for i in self._entry_lines()]

    def failed(self):
        return [raw for raw in map(_failed_raw, self.lines) if raw]

    def append(self, raw):
        """Add an entry at the end unless the same job already waits; True when added."""
        if any(_same_entry(raw, x) for x in self.items()):
            return False
        self.lines.append(raw)
        return True

    def pop(self, position):
        """Remove and return the entry at a 1-based position."""
        return self.lines.pop(self._entry_lines()[position - 1])

    def insert(self, position, raw):
        """Put an entry at a 1-based position among the entries."""
        entries = self._entry_lines()
        if position <= len(entries):
            self.lines.insert(entries[position - 1], raw)
        else:
            self.lines.insert(entries[-1] + 1 if entries else len(self.lines), raw)

    def discard(self, raw):
        """Remove the first entry with exactly this text; False when it is no longer there."""
        for i in self._entry_lines():
            if self.lines[i] == raw:
                del self.lines[i]
                return True
        return False

    def drop_failed(self, raw):
        self.lines = [ln for ln in self.lines if _failed_raw(ln) != raw]


def queue_lock(timeout=15.0):
    return file_lock(QUEUE_TXT.with_name(".queue.txt.lock"), timeout)


@contextlib.contextmanager
def queue_edit():
    """Read, change and save queue.txt under its lock. Nothing is saved when the body fails."""
    with queue_lock():
        q = QueueFile.read()
        before = list(q.lines)
        yield q
        if q.lines != before:
            q.save()
            _save_failures([x for x in _load_failures() if x["raw"] in q.failed()])


def queue_add(raw):
    """Append one entry (folder path, or a line from queue_test_line); False when it already waits."""
    with queue_edit() as q:
        return q.append(str(raw))


def _queue_read():
    return QueueFile.read().items()


# ---------------------------------------------------------------- failures
def _failures_path():
    return QUEUE_TXT.with_name("queue.failed.json")


def _load_failures():
    data = _read_json(_failures_path())
    return [x for x in data if isinstance(x, dict) and isinstance(x.get("raw"), str)] if isinstance(data, list) else []


def _save_failures(items):
    if items or _failures_path().is_file():
        atomic_write_text(_failures_path(), json.dumps(items, indent=1, ensure_ascii=False) + "\n")


def _queue_finish(raw, reason=None, log_file=""):
    """Take a processed entry out of the queue; with a reason it stays as '# FAILED <entry>'."""
    with queue_edit() as q:
        q.discard(raw)
        q.drop_failed(raw)
        if reason is not None:
            q.lines.append(QUEUE_FAIL_MARK + raw)
    if reason is not None:
        with queue_lock():
            _save_failures([x for x in _load_failures() if x["raw"] != raw] + [
                {"raw": raw, "reason": reason, "at": _now(), "log": str(log_file)}])


# ---------------------------------------------------------------- who is running
def _queue_command(job):
    """The queue action in a 'film.py queue ...' command line ('run' for a runner), or None for other jobs."""
    m = re.search(r"film\.py[\"']?\s+queue\b(.*)$", job)
    if not m:
        return None
    with_value = ("--steps", "--crf", "--preset", "--limit", "--test-mode", "--test-value", "--variant", "--expect")
    skip = False
    for token in re.findall(r'"[^"]*"?|\S+', m.group(1)):
        if skip:
            skip = False
        elif token.startswith("--"):
            skip = token in with_value
        else:
            action = token.strip("\"'").lower()
            return action if action in QUEUE_ACTIONS else "run"   # film queue <folder> also runs the queue
    return "run"


def _queue_others(jobs=None):
    """Jobs that keep the CPU busy (encode/audio/mux/another runner), without the short 'film queue add/list/...'."""
    return [j for j in (running_jobs() if jobs is None else jobs) if _queue_command(j) in (None, "run")]


def _queue_runner_pid():
    """PID of a queue runner found in the process list, or None. Also sees runners from older engine versions."""
    for j in running_jobs():
        if _queue_command(j) == "run":
            return int(j.split()[0])
    return None


def runner_lock_path():
    return QUEUE_TXT.with_name("queue.runner.lock")


def _runner_note():
    data = _read_json(runner_lock_path())
    return data if isinstance(data, dict) else {}


def _queue_runner():
    """(running, pid, entry): the live runner. running is None when the process list cannot be read."""
    if lock_is_held(runner_lock_path()):
        note = _runner_note()
        return True, note.get("pid"), note.get("raw")
    try:
        pid = _queue_runner_pid()
    except JobScanError:
        return None, None, None
    return bool(pid), pid, None


def _queue_start_runner(steps):
    """Start the runner in a new window; the window closes when the queue is empty."""
    cmd = [sys.executable, str(paths.ENTRY), "queue", "run", "--auto", "--steps", steps]
    subprocess.Popen(cmd, cwd=str(paths.WORKROOT),
                     **_spawn_kwargs(getattr(subprocess, "CREATE_NEW_CONSOLE", 0), new_session=True))


def _queue_after_add(a):
    """Start the queue runner after an add unless paused / --no-start / already running."""
    if QUEUE_PAUSE.exists():
        print('queue is PAUSED: film queue resume to start it')
        return
    if a.no_start:
        print('runner was not started (--no-start): film queue')
        return
    running, pid, _entry = _queue_runner()
    if running and not lock_is_held(runner_lock_path()):
        # Found only in the process list: an older engine, or a runner that is just closing.
        time.sleep(1.5)
        running, pid, _entry = _queue_runner()
    if running:
        print('queue is already running (PID %s): the job enters when its turn comes' % (pid or "?"))
        return
    # Unknown (None) is safe too: the runner checks again and only one can hold the runner lock.
    _queue_start_runner(a.steps)
    print('queue started in a new window; it waits first for any job currently running')


# ---------------------------------------------------------------- the encode that is replaced
def archive_finished(cfg, d):
    """The film already has a final .mkv: move the old encode to old_<rc>/ so the new one does not overwrite it.
    Returns that folder, or None without a final. Call it only when the checks of the new encode have passed.

    All or nothing: when one file is in use, the ones already moved go back."""
    fin = d / (cfg["name"] + ".mkv")
    if not fin.is_file():
        return None
    old = None
    try:
        ej = json.loads((d / "encode.json").read_text(encoding="utf-8"))
        old = ("crf" + num(ej["crf"])) if ej.get("rc") == "crf" and ej.get("crf") is not None else \
              ("%dk" % int(ej["bitrate"])) if ej.get("bitrate") else None
    except Exception:
        pass
    dst = d / ("old_" + (old or datetime.now().strftime("%Y%m%d-%H%M")))
    k = 2
    while dst.exists():
        dst = dst.with_name(dst.name.split("~")[0] + "~%d" % k)
        k += 1
    dst.mkdir()
    moved = []
    try:
        for f in [fin] + [d / x for x in ("encode.json", "descriere.txt", "x264.log", "x265.log")]:
            if f.is_file():
                f.rename(dst / f.name)
                moved.append(f)
    except OSError:
        for f in moved:
            with contextlib.suppress(OSError):
                (dst / f.name).rename(f)
        with contextlib.suppress(OSError):
            dst.rmdir()
        raise
    return dst


def restore_archived(folder, d):
    """Undo archive_finished for an encode that stopped before its encoder started."""
    for f in list(folder.iterdir()):
        os.replace(f, d / f.name)
    folder.rmdir()


def _encoder_started(d, since):
    """Did an encoder write its log after this time? From then on the old stream is gone."""
    for name in ("x264.log", "x265.log", "x264.pass1.log", "x265.pass1.log"):
        with contextlib.suppress(OSError):
            if (d / name).stat().st_mtime >= since - 2:
                return True
    return False

# ---------------------------------------------------------------- commands that edit the queue
def queue_test_line(d, mode, value, variants=(), chunks=None, resample=False, quick=False):
    """The queue line for `film test` on a film folder; dies on values film test would refuse."""
    if mode not in ("crf", "bitrate"):
        die('queue addtest needs --test-mode crf|bitrate and --test-value')
    value = str(value or "").strip()
    if not value:
        die('queue addtest needs --test-value (e.g. 18,19,20, auto, or 11950)')
    if mode == "crf" and value.lower() == "auto":
        value = "auto"
    else:
        try:
            nums = [float(x) for x in value.replace(",", " ").split() if x]
        except ValueError:
            die('queue addtest: --test-value must be numeric%s' % (' or auto' if mode == "crf" else ''))
        if mode == "crf" and (not nums or any(x < 0 or x > 51 for x in nums)):
            die('queue addtest: CRF values must be between 0 and 51')
        if mode == "bitrate" and (len(nums) != 1 or nums[0] < 100 or nums[0] > 100000):
            die('queue addtest: --test-mode bitrate wants one kb/s value (100-100000)')
    variants = [str(v).strip() for v in variants or [] if str(v).strip()]
    most = 6 if quick else 3
    if len(variants) > most:
        die('queue addtest: at most %d variants per test' % most)
    if any("\t" in x or "\n" in x for x in [value] + variants):
        die('queue addtest: tabs and newlines are not allowed in test arguments')
    if chunks is not None and not 5 <= chunks <= 200:
        die('queue addtest: --chunks must be between 5 and 200')
    sample = dict({"chunks": chunks} if chunks else {}, **({"resample": True} if resample else {}))
    if quick:
        sample = {"quick": True}
    return str(d) + "\ttest " + json.dumps(dict({"mode": mode, "value": value, "variants": variants}, **sample),
                                           ensure_ascii=False, separators=(",", ":"))


def _queue_add_film(x, crf=None):
    dd = _queue_resolve(x)
    if crf is not None:
        with film_lock(dd):
            cfg = read_film(dd)
            if (cfg.get("video") or {}).get("rc") == "2pass" or film_tier(cfg) == "compact":
                die("%s is Compact (2-pass): --crf doesn't apply" % dd.name)
            was = rc_str(film_rc(cfg))
            cfg.setdefault("video", {}).update(crf=float(crf), rate_set=_now())
            save_film(cfg, dd)
        print("%s: film.json %s -> CRF %s" % (dd.name, was, num(crf)))
    else:
        cfg = read_film(dd)
    if any(_same_entry(str(dd), y) for y in _queue_read()):
        return   # already waiting, or encoding right now: leave its files alone
    queue_add(dd)
    if (dd / (cfg["name"] + ".mkv")).is_file() and not encode_can_resume(cfg, dd):
        print("%s: the finished encode stays until the new one starts, then it moves to an old_ folder" % dd.name)


def _queue_add_mux(x):
    dd = _queue_resolve(x)
    cfg = read_film(dd)
    if not encode_can_resume(cfg, dd) and not (dd / (cfg["name"] + ".mkv")).is_file():
        die("%s has no finished video for the present settings: film queue add encodes it" % dd.name)
    if not any(_same_entry(str(dd), y) for y in _queue_read()):     # a waiting encode ends with the mux anyway
        queue_add(str(dd) + "\tmux")


def _queue_check_position(q, position, expect):
    """--expect: the position must still hold the folder the caller saw there."""
    if expect is None:
        return
    items = q.items()
    raw = items[position - 1] if 1 <= position <= len(items) else None
    if raw is None or not _queue_names_dir(raw, expect):
        die("the queue changed: position %d holds %s, not %s; nothing was changed" % (
            position, _queue_dir(raw).name if raw else "nothing", Path(expect).name), EXIT_MOVED)


def _queue_move(a, args):
    if len(args) != 2:
        die('use: film queue move <from> <to> (1-based positions)')
    try:
        source, target = int(args[0]), int(args[1])
    except ValueError:
        die('move positions must be numbers (1-based)')
    with queue_edit() as q:
        _queue_check_position(q, source, a.expect)
        count = len(q.items())
        if not (1 <= source <= count) or not (1 <= target <= count):
            die('invalid positions: the queue has %d movies' % count)
        q.insert(target, q.pop(source))
    print('queue: moved from %d to %d' % (source, target))


def _queue_remove(a, args):
    if a.expect is not None and (len(args) != 1 or not args[0].isdigit()):
        die('--expect goes with exactly one position: film queue remove N --expect <folder>')
    with queue_edit() as q:
        items = q.items()
        positions = set()
        for x in args:
            if x.isdigit() and (a.expect is not None or 1 <= int(x) <= len(items)):
                _queue_check_position(q, int(x), a.expect)
                positions.add(int(x))
                continue
            # by folder: the encode entry; queued tests are removed by position
            found = [i for i, y in enumerate(items, 1) if "\t" not in y and _queue_names_dir(y, x)]
            if not found:
                die("%s is not in the queue" % x)
            positions.update(found)
        for position in sorted(positions, reverse=True):
            q.pop(position)


def _queue_restore(args):
    """restore POSITION ENTRY: an entry that was just removed, back at its place. ENTRY is its line in queue.txt."""
    if len(args) != 2 or not args[0].isdigit():
        die("use: film queue restore <position> <the removed line>")
    raw = args[1].strip()
    _path, _spec, error = _queue_parse(raw)
    if error or "\n" in raw or not (_queue_dir(raw) / "film.json").is_file():
        die("this is no queue entry: %s" % raw[:200])
    with queue_edit() as q:
        if raw in q.items():
            die("it is in the queue already")
        first = 2 if _queue_runner()[0] and q.items() else 1        # the first one is being worked on
        q.insert(max(first, min(int(args[0]), len(q.items()) + 1)), raw)
    print("queue: back at its place: %s" % _queue_label(raw))


def _video_is_done(raw):
    """Would this entry go straight to audio and mux?"""
    _path, spec, error = _queue_parse(raw)
    if error or spec and spec.get("mode") != "mux":
        return False
    try:
        d = _queue_dir(raw)
        return bool(encode_can_resume(read_film(d), d))
    except (OSError, ValueError, KeyError):
        return False


def _queue_failed_action(a, args, retry):
    """retry: failed entries go back to the end of the queue, or next when only audio and mux are left: that takes
    minutes. dismiss: only the failure marker goes away."""
    if not args and not a.all:
        die('use: film queue %s <folder> or --all' % ("retry" if retry else "dismiss"))
    running = bool(_queue_runner()[0]) if retry else False
    with queue_edit() as q:
        chosen = []
        for raw in dict.fromkeys(q.failed()):
            if a.all or any(x.strip() == raw or _queue_names_dir(raw, x) for x in args):
                chosen.append(raw)
        if not chosen and not a.all:
            die('no failed entry for %s' % ", ".join(args))
        for raw in chosen:
            q.drop_failed(raw)
            if retry and _video_is_done(raw):
                q.insert(min(len(q.items()), 1 if running else 0) + 1, raw)     # the first entry is the one that runs
            elif retry:
                q.append(raw)
    for raw in chosen:
        print('queue: %s %s' % ('back in the queue:' if retry else 'failure dismissed:', _queue_label(raw)))
    if not chosen:
        print('queue: no failed entries')
    return chosen


def _queue_entry_info(raw):
    _path, spec, error = _queue_parse(raw)
    return {"raw": raw, "dir": str(_queue_dir(raw)), "kind": "encode" if "\t" not in raw else "mux" if (spec or {}).get("mode") == "mux" else "test",
            "spec": spec, "error": error}


def queue_info():
    """`film queue list --json`. running is null when the process list cannot be read; active is the entry the
    runner works on (null for a runner from an older engine)."""
    q = QueueFile.read()
    running, pid, active = _queue_runner()
    notes = {x["raw"]: x for x in _load_failures()}
    failed = []
    for raw in dict.fromkeys(q.failed()):
        info, note = _queue_entry_info(raw), notes.get(raw) or {}
        del info["error"]
        failed.append(dict(info, reason=note.get("reason") or None, at=note.get("at") or None,
                           log=note.get("log") or None))
    return {"schema": 1, "running": running, "pid": pid, "active": active, "paused": QUEUE_PAUSE.exists(),
            "items": [_queue_entry_info(raw) for raw in q.items()], "failed": failed}


def _queue_list(a):
    info = queue_info()
    if a.json:
        print(json.dumps(info, ensure_ascii=False, indent=1))
        return
    print('queue (%s)%s:' % (QUEUE_TXT, ' - running, PID %s' % (info["pid"] or "?") if info["running"] else
                             ' - the process list could not be read' if info["running"] is None else
                             ' - stopped (film queue starts it)'))
    for i, x in enumerate(info["items"], 1):
        print("  %d. %s" % (i, _queue_label(x["raw"])))
    if not info["items"]:
        print('  (empty)  ->  film queue add   (from the movie folder; --crf N changes it in film.json)')
    for x in info["failed"]:
        print("  FAILED  %s%s" % (_queue_label(x["raw"]), ": " + x["reason"] if x["reason"] else ""))
    if info["failed"]:
        print('  (film queue retry <folder> puts it back, film queue dismiss <folder> removes it)')
    if info["paused"]:
        print('  PAUSE active (film queue resume)')


def _queue_steps(a):
    steps = [x.strip().lower() for x in (a.steps or "encode").split(",") if x.strip()]
    bad = [x for x in steps if x not in ("encode", "audio")]
    if bad:
        die('unknown step in --steps: %s (only encode, audio)' % ", ".join(bad))
    return steps


def cmd_queue(a):
    for name in ("expect", "all", "json", "auto"):
        if not hasattr(a, name):
            setattr(a, name, None if name == "expect" else False)
    args = [str(x) for x in a.dirs or []]
    act = args[0].lower() if args and args[0].lower() in QUEUE_ACTIONS else None
    if act:
        args = args[1:]
    if act == "list":
        _queue_list(a)
    elif act == "move":
        _queue_move(a, args)
        _queue_list(a)
    elif act == "remove":
        _queue_remove(a, args)
        _queue_list(a)
    elif act == "clear":
        with queue_edit() as q:
            q.lines = [ln for ln in q.lines if ln.startswith("#")]
        print('queue cleared')
    elif act == "restore":
        _queue_restore(args)
        _queue_list(a)
    elif act in ("retry", "dismiss"):
        if _queue_failed_action(a, args, act == "retry") and act == "retry":
            _queue_after_add(a)
        _queue_list(a)
    elif act == "pause":
        QUEUE_PAUSE.write_text(datetime.now().isoformat(), encoding="utf-8")
        print('pause: the running movie finishes, then the queue waits (film queue resume)')
    elif act == "resume":
        QUEUE_PAUSE.unlink(missing_ok=True)
        print('pause cleared: queue continues')
    elif act == "start":
        _queue_steps(a)
        if not _queue_read():
            die('queue is empty')
        running, pid, _entry = _queue_runner()
        if running:
            die('queue is already running (PID %s)' % (pid or "?"))
        _queue_start_runner(a.steps or "encode")
        print('queue started in a new window (--steps %s)' % (a.steps or "encode"))
        if QUEUE_PAUSE.exists():
            print('queue is PAUSED: film queue resume to start it')
    elif act in ("add", "addtest", "addmux"):
        _queue_add(a, args or ["."], act)
    else:
        _queue_run(a, args)


def _queue_add(a, args, act):
    """Add every folder it can; exit 1 when none was added, 2 when only some were."""
    if act == "addtest":   # wrong test arguments are wrong for every folder
        queue_test_line("", getattr(a, "test_mode", None), getattr(a, "test_value", None), getattr(a, "variant", None),
                        quick=getattr(a, "quick", False))
    failed = 0
    for x in args:
        try:
            if act == "add":
                _queue_add_film(x, a.crf)
            elif act == "addmux":
                _queue_add_mux(x)
            else:
                queue_add(queue_test_line(_queue_resolve(x), a.test_mode, a.test_value, a.variant,
                                  getattr(a, "chunks", None), getattr(a, "resample", False), getattr(a, "quick", False)))
        except SystemExit:
            failed += 1
        except LockTimeout:
            raise
        except Exception as exc:
            failed += 1
            print('ERROR: %s was not added: %s' % (x, exc))
    if failed < len(args):
        _queue_after_add(a)
        _queue_list(a)
    if failed:
        sys.exit(2 if failed < len(args) else 1)


# ---------------------------------------------------------------- runner
def _queue_already_running(a, pid, added):
    """Another runner is active. Not an error when a program started this one, or when films were just added."""
    print("queue is already running (PID %s); %s" % (
        pid or "?", "the added films enter when their turn comes" if added else "film queue list shows what's next"))
    sys.exit(0 if added or a.auto or not sys.stdin or not sys.stdin.isatty() else 1)


def _queue_run(a, args):
    steps = _queue_steps(a)
    for x in args:   # folders given on the command line go behind the ones already waiting
        queue_add(_queue_resolve(x))
    if not _queue_read():
        if a.auto:
            print('queue is empty')
            return
        die('queue is empty: film queue add <folder> ...  (or film queue <folder> ...)')
    qlog = QUEUE_TXT.with_name("queue.log")

    def log(msg):
        line = "[%s] %s" % (_now(), msg)
        print(line, flush=True)
        try:
            with open(qlog, "a", encoding="utf-8") as f:
                f.write(line + "\n")
        except Exception:
            pass

    with contextlib.ExitStack() as stack:
        try:
            # 3 s, because `film queue list` holds the lock for an instant when it looks
            handle = stack.enter_context(file_lock(runner_lock_path(), timeout=3))
        except LockTimeout:
            _queue_already_running(a, _runner_note().get("pid"), args)
        trim_log(qlog)

        def note(raw=None):
            handle.seek(0)
            handle.truncate()
            handle.write(json.dumps({"pid": os.getpid(), "started": started, "raw": raw}).encode("utf-8"))
            handle.flush()

        started = _now()
        note()
        rp = _until_known(_queue_runner_pid, log)
        if rp:
            _queue_already_running(a, rp, args)
        log('QUEUE start: %d movies in %s, steps: %s' % (len(_queue_read()), QUEUE_TXT.name, ",".join(steps)))
        try:
            results = _queue_loop(a, steps, log, note, stack.close, qlog)
        except Exception as exc:
            log('ERROR: the queue stopped: %s: %s' % (type(exc).__name__, exc))     # its window closes with it
            raise
    log('QUEUE done:')
    for name, ok, dt in results:
        log("  [%s] %s  (%.1f min)" % ("OK" if ok else "FAIL", name, dt / 60))
    if getattr(a, "hold", False):
        try:
            input('\nEnter to close the window (history is in %s)' % qlog)
        except EOFError:
            pass
    if any(not ok for _, ok, _ in results):
        sys.exit(1)


def _until_known(query, log):
    """Ask the process list until it answers: a failed query must not look like 'nothing is running'."""
    said = False
    while True:
        try:
            return query()
        except JobScanError as exc:
            if not said:
                log("waiting: %s; trying again every 30 s" % exc)
                said = True
            time.sleep(30)


def _queue_loop(a, steps, log, note, release, qlog):
    results = []
    unread = False
    while True:
        busy, said = _until_known(_queue_others, log), False
        while busy:
            if not said:
                log('waiting: already running %s' % busy[0][:120])
                said = True
            time.sleep(30)
            busy = _until_known(_queue_others, log)
        if said:
            log('free, continuing')
        try:
            with queue_lock():
                items = _queue_read()
                if not items:
                    # Nothing waits any more: a pause meant for "after the current film" has expired. Left alone it
                    # would hold films added later. The runner lock goes away inside the queue lock, so an add either
                    # is seen here or sees that no runner is left and starts one.
                    if QUEUE_PAUSE.exists():
                        QUEUE_PAUSE.unlink(missing_ok=True)
                        log('queue empty: pause cleared (nothing left to wait for)')
                    release()
                    return results
            unread = False
        except OSError as exc:      # LockTimeout too: another program has the file for a moment
            if not unread:
                log("waiting: can't read %s (%s); trying again every 15 s" % (QUEUE_TXT.name, exc))
                unread = True
            time.sleep(15)
            continue
        if QUEUE_PAUSE.exists():
            log('PAUSED (film queue resume to continue)')
            while QUEUE_PAUSE.exists():
                time.sleep(10)
            log('continuing')
            continue   # the list may have changed meanwhile
        raw = items[0]
        note(raw)
        log('[%d remaining] %s' % (len(items), _queue_label(raw)))
        t0 = time.time()
        try:
            name, reason = _queue_entry(a, steps, raw, log)
        except Exception as exc:
            name, reason = _queue_dir(raw).name, str(exc) or type(exc).__name__
            log('ERROR: %s' % reason)
        dt = time.time() - t0
        note()
        results.append((name, reason is None, dt))
        log("  %s: %s in %.1f min" % (_queue_dir(raw).name, 'DONE' if reason is None else 'FAILED', dt / 60))
        for attempt in range(20):
            try:
                _queue_finish(raw, reason, _newest_log(_queue_dir(raw), t0) or qlog)
                break
            except OSError as exc:
                error = exc
                time.sleep(15)
        else:
            log("ERROR: can't update queue.txt (%s); stopping, so nothing is encoded twice" % error)
            results.append(("queue.txt", False, 0.0))
            return results
        if reason is not None and a.stop:
            return results


def _newest_log(d, since):
    """The encoder log this entry wrote, for the failure note."""
    found = []
    for p in list(d.glob("*.log")) + list(d.glob("tests/*.log")):
        with contextlib.suppress(OSError):
            if p.stat().st_mtime >= since - 2:
                found.append((p.stat().st_mtime, p))
    return max(found)[1] if found else None


def _queue_entry(a, steps, raw, log):
    """Run one entry; returns (name for the summary, reason it failed or None)."""
    _path, spec, error = _queue_parse(raw)
    dd = _queue_dir(raw)
    if error:
        log('ERROR: %s (%s)' % (dd, error))
        return dd.name, error
    if not (dd / "film.json").is_file():
        reason = "film.json is missing" if dd.is_dir() else "the film folder is missing"
        log('ERROR: %s: %s' % (dd, reason))
        return dd.name, reason
    try:
        cfg = read_film(dd)
    except ValueError as exc:
        log('ERROR: %s: film.json cannot be read: %s' % (dd.name, exc))
        return dd.name, "film.json cannot be read: %s" % exc
    name = cfg.get("name", dd.name)

    if spec is not None and spec["mode"] == "mux":
        # Without a final, film encode goes on from the finished video: audio first, then the mux.
        if not (dd / (name + ".mkv")).is_file():
            if not encode_can_resume(cfg, dd):
                return name, "the video is not encoded with the present settings; add the encode to the queue"
            return name, _queue_child("encode", ["encode", "--dir", str(dd), "--reuse-only"], dd, log)
        return name, _queue_child("mux", ["mux", "--dir", str(dd), "--no-ask"], dd, log)

    if spec is not None:
        cmd = ["test", "--dir", str(dd)] + (["--abr", spec["value"]] if spec["mode"] == "bitrate" else [spec["value"]])
        for variant in spec["variants"]:
            cmd += ["--variant", variant]
        if spec.get("chunks"):
            cmd += ["--chunks", str(spec["chunks"])]
        if spec.get("resample"):
            cmd.append("--resample")
        if spec.get("quick"):
            cmd.append("--quick")
        log('  tests: %s' % _queue_test_summary(spec))
        return name + " [tests]", _queue_child("test", cmd, dd, log)

    arch = None
    if "encode" in steps:
        if encode_can_resume(cfg, dd, crf=a.crf, preset=a.preset):
            log('  the video is already encoded with these settings: continuing with audio and mux')
        elif (dd / (name + ".mkv")).is_file() and not getattr(a, "limit", None):      # a test touches nothing
            # film encode makes the same checks, but by then the old final would be gone from the folder.
            reason = None if os.environ.get("FILM_SKIP_CHECK") == "1" else _queue_check(dd, log)
            if reason:
                return name, reason
            arch = archive_finished(cfg, dd)
            log('  already had a final .mkv: old encode moved to %s' % arch.name)
    started = time.time()
    for step in steps:
        cmd = [step, "--dir", str(dd)]
        if step == "encode":
            if a.crf is not None:
                cmd += ["--crf", str(a.crf)]
            if a.preset:
                cmd += ["--preset", a.preset]
            if getattr(a, "limit", None):
                cmd += ["--limit", str(a.limit)]
        reason = _queue_child(step, cmd, dd, log)
        if reason:
            if step == "encode" and arch and not _encoder_started(dd, started):
                try:
                    restore_archived(arch, dd)
                    log('  nothing was encoded: the old encode was put back')
                except OSError as exc:
                    log('  nothing was encoded, but the old encode could not be put back from %s: %s' % (arch.name, exc))
            return name, reason
    return name, None


def _queue_check(dd, log):
    """Run film check, which also counts the disk space; None when the film can be encoded, else why not."""
    r = subprocess.run([sys.executable, str(paths.ENTRY), "check", "--dir", str(dd)], stdout=subprocess.PIPE,
                       text=True, encoding="utf-8", errors="replace")
    said = (r.stdout or "").strip()
    if said:
        print(said, flush=True)
    if r.returncode == 0:
        return None
    errors = [line[7:].strip() for line in said.splitlines() if line.startswith("ERROR: ")]
    reason = "film check: %s" % ("; ".join(errors)[:300] or "exit code %d" % r.returncode)
    log('ERROR: %s: %s' % (dd.name, reason))
    return reason


def _queue_child(step, args, dd, log):
    """Run film.py <args>; None when it worked, else a short reason (what the command itself reported, if anything)."""
    fd, report = tempfile.mkstemp(prefix="enkode-error-", suffix=".txt")
    os.close(fd)
    try:
        r = subprocess.run([sys.executable, str(paths.ENTRY)] + args, env=dict(os.environ, FILM_ERROR_FILE=report))
        if r.returncode == 0:
            return None
        if r.returncode == EXIT_VERIFY and step in ("encode", "mux"):
            reason = final_check_reason(dd)
            log('ERROR: %s rc=%d in %s: %s (the final .mkv is written)' % (step, r.returncode, dd.name, reason))
            return reason
        log('ERROR: %s rc=%d in %s (see the log in the folder)' % (step, r.returncode, dd.name))
        with contextlib.suppress(OSError):
            said = " ".join(Path(report).read_text(encoding="utf-8", errors="replace").split())
            if said:
                return "%s failed: %s" % (step, said[:300])
        return "%s failed (exit code %d)" % (step, r.returncode)
    finally:
        with contextlib.suppress(OSError):
            os.unlink(report)
