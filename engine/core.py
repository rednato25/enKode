"""Shared helpers: die and crash, running processes, progress lines, number formatting, atomic writes and file locks."""
from __future__ import annotations

import contextlib
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import traceback
from datetime import datetime
from pathlib import Path

from . import paths

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


CRASH_LOG = "film_error.log"        # traceback of the last command that crashed; in the film folder or the work folder
LAST_ERROR = "last_error.json"      # why the last encode, audio, mux or test of a film failed


def die(msg: str, code: int = 1):
    print('ERROR: ' + msg)
    # The queue runner sets FILM_ERROR_FILE for its jobs, so a failed entry can say why it failed.
    report = os.environ.get("FILM_ERROR_FILE")
    if report:
        try:
            Path(report).write_text(" ".join(str(msg).split()), encoding="utf-8")
        except OSError:
            pass
    stop = SystemExit(code)
    stop.reason = str(msg)
    raise stop


def crash(exc, folder, command=""):
    """die() for an error nobody expected: the traceback goes to film_error.log in the folder, the reason is one line."""
    said = " ".join(("%s: %s" % (type(exc).__name__, exc)).split())
    log = Path(folder) / CRASH_LOG
    try:
        log.write_text("%s  film %s\n\n%s" % (
            datetime.now().strftime("%Y-%m-%d %H:%M:%S"), command, "".join(traceback.format_exception(exc))), encoding="utf-8")
        said += " (details in %s)" % log
    except OSError:
        traceback.print_exception(exc)
    die(said)


# ---------------------------------------------------------------- atomic writes
def _retry_busy(action, timeout=3.0):
    """Run action(), retrying PermissionError for a moment: on Windows a file that another program
    is reading right now cannot be replaced or removed."""
    deadline = time.monotonic() + timeout
    delay = 0.01
    while True:
        try:
            return action()
        except PermissionError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(delay)
            delay = min(0.2, delay * 2)


def atomic_write_text(path, text, encoding="utf-8", newline=None):
    """Path.write_text that never leaves a half-written file: readers see the old or the new content.

    Writes a temp file in the same folder, flushes it to disk, then replaces the target. On any error the
    old file stays and the temp file is removed."""
    path = Path(path)
    if path.is_symlink():
        path = path.resolve()
    tmp = path.with_name(".%s.%d-%d.tmp" % (path.name, os.getpid(), threading.get_ident()))
    try:
        with open(tmp, "w", encoding=encoding, newline=newline) as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        _retry_busy(lambda: os.replace(tmp, path))
    except BaseException:
        with contextlib.suppress(OSError):
            tmp.unlink()
        raise


def read_text_shared(path, encoding="utf-8"):
    """read_text that waits out the instant in which another process replaces the file."""
    return _retry_busy(lambda: Path(path).read_text(encoding=encoding), timeout=1.0)


# ---------------------------------------------------------------- locks between processes
class LockTimeout(TimeoutError):
    """Another process kept a lock for too long."""


_LOCK_BYTE = 1 << 30            # far past the content, so the text in a lock file stays readable on Windows
_held_locks = threading.local()  # {key: [handle, depth]} of this thread: nested use must not block itself


def _lock_handle(handle, lock=True):
    """Take (or release) the OS lock without waiting; OSError when someone else has it."""
    if os.name == "nt":
        import msvcrt
        handle.seek(_LOCK_BYTE)
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK if lock else msvcrt.LK_UNLCK, 1)
        handle.seek(0)
    else:
        import fcntl
        fcntl.flock(handle.fileno(), (fcntl.LOCK_EX | fcntl.LOCK_NB) if lock else fcntl.LOCK_UN)


def _open_locked(path):
    """Open and lock path; None when it is busy or was just removed by its previous owner."""
    try:
        handle = open(path, "a+b")
    except PermissionError:
        return None
    try:
        _lock_handle(handle)
        if os.name != "nt" and os.fstat(handle.fileno()).st_ino != os.stat(path).st_ino:
            raise OSError("lock file was replaced")
        return handle
    except OSError:
        handle.close()
        return None


@contextlib.contextmanager
def file_lock(path, timeout=15.0):
    """Hold an exclusive lock between processes on a lock file; yields its open binary handle.

    The OS drops the lock when the process dies, so a leftover file never blocks anybody. The file is
    removed on release. Nested use in the same thread is allowed. LockTimeout after `timeout` seconds."""
    path = Path(path)
    key = os.path.normcase(os.path.abspath(path))
    held = _held_locks.__dict__.setdefault("locks", {})
    if key in held:
        held[key][1] += 1
        try:
            yield held[key][0]
        finally:
            held[key][1] -= 1
        return
    deadline = time.monotonic() + timeout
    while True:
        handle = _open_locked(path)
        if handle:
            break
        if time.monotonic() >= deadline:
            raise LockTimeout("%s is in use by another enKode command; try again in a moment" % path.name)
        time.sleep(0.03)
    held[key] = [handle, 1]
    try:
        yield handle
    finally:
        del held[key]
        with contextlib.suppress(OSError):
            if os.name != "nt":
                os.unlink(path)     # while still locked: waiting processes notice and reopen
            _lock_handle(handle, lock=False)
        handle.close()
        if os.name == "nt":
            with contextlib.suppress(OSError):
                os.unlink(path)     # fails while another process has it open, which is what we want


def lock_is_held(path):
    """True while any process holds file_lock(path)."""
    if not Path(path).is_file():
        return False
    try:
        handle = open(path, "r+b")
    except FileNotFoundError:
        return False
    except PermissionError:
        return True
    with handle:
        try:
            _lock_handle(handle)
            _lock_handle(handle, lock=False)
            return False
        except OSError:
            return True


def _py_str(value):
    """Python string literal for generated .vpy files (safe for POSIX paths)."""
    return json.dumps(str(value))


def _spawn_kwargs(windows_flags=0, new_session=False):
    """Popen options for Windows priority/console flags and POSIX session detach."""
    if paths.IS_WINDOWS:
        return {"creationflags": windows_flags}
    if new_session:
        return {"start_new_session": True}
    return {}


def lower_priority():
    """Run this process and the children it starts below normal priority, so the desktop and an encode go first."""
    try:
        if os.name == "nt":
            import ctypes
            kernel = ctypes.WinDLL("kernel32")
            kernel.GetCurrentProcess.restype = ctypes.c_void_p
            kernel.GetPriorityClass.argtypes = [ctypes.c_void_p]
            kernel.SetPriorityClass.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
            this = kernel.GetCurrentProcess()
            if kernel.GetPriorityClass(this) != subprocess.IDLE_PRIORITY_CLASS:   # already lower: keep it
                kernel.SetPriorityClass(this, subprocess.BELOW_NORMAL_PRIORITY_CLASS)
        else:
            os.nice(5)
    except (OSError, AttributeError):
        pass


def run(cmd, capture=True, check=False):
    cmd = [str(c) for c in cmd]
    if capture:
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    else:
        r = subprocess.run(cmd)
    if check and r.returncode != 0:
        die('command failed (%d): %s' % (r.returncode, " ".join(cmd[:3])))
    return r


def run_prog(label, cmd, check=True):
    """Run a command and show the elapsed time live on one line that is rewritten."""
    import tempfile
    cmd = [str(c) for c in cmd]
    t0 = time.time()
    errf = tempfile.TemporaryFile()
    p = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=errf)
    try:
        while p.poll() is None:
            sys.stdout.write('\r   %s  elapsed %s   ' % (label, _fmt_eta(time.time() - t0)))
            sys.stdout.flush()
            time.sleep(0.5)
    except KeyboardInterrupt:
        p.kill()
        die('interrupted from keyboard')
    rc = p.wait()
    sys.stdout.write("\r" + " " * 90 + "\r")
    sys.stdout.flush()
    if rc != 0:
        errf.seek(0)
        msg = errf.read().decode("utf-8", "replace").strip()
        if msg:
            print(msg[-800:])
        if check:
            die('command failed (%d): %s' % (rc, " ".join(cmd[:3])))
    errf.close()
    return rc


def run_prog_files(label, cmd, paths, total_bytes, check=True):
    """Run a command with progress on one line: percent + size written + elapsed/remaining,
    computed from the size of the output files (paths) against total_bytes."""
    import tempfile
    cmd = [str(c) for c in cmd]
    t0 = time.time()
    errf = tempfile.TemporaryFile()
    p = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=errf)

    def cur():
        tot = 0
        for q in paths:
            try:
                tot += Path(q).stat().st_size
            except Exception:
                pass
        return tot

    n = 16
    w = 104
    try:
        while p.poll() is None:
            c = cur()
            frac = min(1.0, c / total_bytes) if total_bytes else 0.0
            k = int(frac * n)
            bar = "#" * k + "-" * (n - k)
            el = time.time() - t0
            eta = el * (1 - frac) / frac if frac > 0.005 else 0
            sys.stdout.write('\r %s [%s] %5.1f%%  written %s  elapsed %s  remaining %s   ' % (
                label, bar, frac * 100, _fmt_size(c), _fmt_eta(el), _fmt_eta(eta)))
            sys.stdout.flush()
            time.sleep(0.5)
    except KeyboardInterrupt:
        p.kill()
        sys.stdout.write("\n")
        sys.stdout.flush()
        die('interrupted from keyboard (partial file left behind; it is deleted automatically on the next film encode)')
    rc = p.wait()
    sys.stdout.write("\r" + " " * w + "\r")
    sys.stdout.flush()
    if rc != 0:
        errf.seek(0)
        msg = errf.read().decode("utf-8", "replace").strip()
        if msg:
            print(msg[-800:])
        if check:
            die('command failed (%d): %s' % (rc, " ".join(cmd[:3])))
    errf.close()
    return rc


def _read_log_window(path, head_bytes=128 * 1024, tail_bytes=512 * 1024):
    """Head plus tail of a log: settings printed at the start (rc/CRF) and the
    statistics printed at the end, without reading a multi-megabyte encoder log
    in full on every state poll."""
    with open(path, "rb") as handle:
        handle.seek(0, os.SEEK_END)
        size = handle.tell()
        handle.seek(0)
        head = handle.read(min(size, head_bytes))
        start = max(0, size - tail_bytes)
        handle.seek(start)
        tail = handle.read(size - start)
    return head.decode("utf-8", errors="replace") + "\n" + tail.decode("utf-8", errors="replace")


def num(x) -> str:
    return ("%g" % float(x))


def _fmt_eta(sec):
    sec = int(max(0, sec))
    if sec >= 3600:
        return "%d:%02d:%02d" % (sec // 3600, (sec % 3600) // 60, sec % 60)
    return "%d:%02d" % (sec // 60, sec % 60)


def _fmt_size(n):
    n = float(n)
    for u in ("B", "KB", "MB", "GB", "TB"):
        if n < 1024 or u == "TB":
            return ("%.0f %s" % (n, u)) if u == "B" else ("%.1f %s" % (n, u))
        n /= 1024.0


def progress_line(label, done, total, fps=None, t0=None, suffix="", size_txt="", maxw=0):
    pct = (100.0 * done / total) if total else 0.0
    bw = 16
    filled = min(bw, max(0, int(round(pct / 100.0 * bw))))
    head = []
    if label:
        head.append(str(label))
    head.append("[" + "#" * filled + "-" * (bw - filled) + "]")
    if total:
        head.append("%d/%d" % (done, total))
    head.append("%.1f%%" % pct)
    tail = []
    if fps:
        tail.append(("fps", "%.2f fps" % fps))
    if t0 and done and total:
        el = time.time() - t0
        rate = done / el if el > 0 else (fps or 0)
        eta = (total - done) / rate if rate > 0 else 0
        tail.append(('elapsed', 'elapsed ' + _fmt_eta(el)))
        tail.append(('remaining', 'remaining ' + _fmt_eta(eta)))
    if suffix:
        tail.append(("suffix", suffix))
    if size_txt:
        tail.append(("size", size_txt))

    def render(keep):
        return " " + " ".join(head) + "".join(" | " + x for k, x in tail if k in keep)

    keys = [k for k, _ in tail]
    line = render(set(keys))
    if maxw and len(line) >= maxw:
        for drop in (('elapsed',), ('elapsed', "fps"), ('elapsed', "fps", "size"), ('elapsed', "fps", "size", "suffix")):
            keep = set(keys) - set(drop)
            line = render(keep)
            if len(line) < maxw:
                break
        if len(line) >= maxw:
            line = line[:max(10, maxw - 1)]
    return line


def _file_sig(path):
    try:
        st = Path(path).stat()
        return [st.st_size, st.st_mtime_ns]
    except OSError:
        return None


def _read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return {}


def final_check_reason(d):
    """The first errors of the last final verification of a film, in one line."""
    data = _read_json(Path(d) / "final_verify.json")
    output = data.get("output") if isinstance(data, dict) else None
    errors = []
    for line in str(output or "").splitlines():
        m = re.match(r"^\s*(?:ERROR|EROARE)\b[\s:;-]*(.*)$", line, re.I)
        if m and m.group(1).strip():
            errors.append(m.group(1).strip().rstrip("."))
    if errors:
        more = " (+%d more)" % (len(errors) - 2) if len(errors) > 2 else ""
        return "final check failed: %s%s" % ("; ".join(errors[:2]), more)
    count = data.get("errors") if isinstance(data, dict) else None
    if isinstance(count, int) and count > 0:
        return "final check failed with %d error%s" % (count, "" if count == 1 else "s")
    return "the final .mkv is written, but the final check found errors"


def ask(prompt, default):
    if not sys.stdin.isatty() and os.environ.get("FILM_ASK") != "1":
        return str(default)
    try:
        r = input(("%s [%s]: " % (prompt, default)) if str(default) != "" else ("%s: " % prompt)).strip()
    except EOFError:
        return str(default)
    return r if r else str(default)


def note_prepare(d, kind, line, percent, seconds_left):
    """Tell the app how far a step before the encoder is: prepare.json (now) and prepare.log (one line per step)."""
    log = Path(d) / "prepare.log"
    line = line.strip()
    label = line.split(" [")[0]
    with contextlib.suppress(OSError):
        before = log.read_text(encoding="utf-8").splitlines() if log.is_file() else []
        atomic_write_text(log, "\n".join([x for x in before if x.split(" [")[0] != label] + [line]) + "\n")
        atomic_write_text(Path(d) / "prepare.json", json.dumps({"kind": kind, "percent": percent, "seconds_left": seconds_left}))


class PrepareStep:
    """One step before the encoder, for note_prepare. update(done, total) can be called as often as it likes."""

    def __init__(self, d, kind, label):
        self.d, self.kind, self.label, self.t0, self.last = Path(d), kind, label, time.time(), 0.0

    def __enter__(self):
        return self

    def update(self, done, total, fps=None):
        now = time.time()
        if not total or now - self.last < 1:
            return
        self.last = now
        percent, spent = min(99.9, round(100 * done / total, 1)), now - self.t0
        left = round(spent * (100 - percent) / percent) if percent and spent > 5 else None
        note_prepare(self.d, self.kind, progress_line(self.label, done, total, fps, self.t0), percent, left)

    def __exit__(self, kind, *_exc):
        if kind is None and self.last:
            note_prepare(self.d, self.kind, progress_line(self.label, 1, 1, t0=self.t0), 100, 0)
        with contextlib.suppress(OSError):
            (self.d / "prepare.json").unlink(missing_ok=True)


def _run_wait(label, cmd, logpath, on_progress=None):
    """Run a process with its output in a file, showing the elapsed time on one line."""
    logf = open(logpath, "w", encoding="utf-8", errors="replace")
    t0 = time.time()
    # PYTHONUNBUFFERED: otherwise the VS python writes the log in blocks and the bar would jump
    pp = subprocess.Popen([str(x) for x in cmd], stdout=logf, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                          env=dict(os.environ, PYTHONUNBUFFERED="1"))
    try:
        while pp.poll() is None:
            # awsmfunc writes "Frame: 3419/162737 (25.52 fps)" to the log -> bar with percent and time left
            m = None
            try:
                with open(logpath, "rb") as fh:
                    fh.seek(0, 2)
                    fh.seek(max(0, fh.tell() - 400))
                    m = list(re.finditer(rb"Frame: (\d+)/(\d+)(?: \(([\d.]+) fps\))?", fh.read()))
            except OSError:
                pass
            if m:
                g = m[-1]
                if on_progress:
                    on_progress(int(g.group(1)), int(g.group(2)), float(g.group(3)) if g.group(3) else None)
                w = shutil.get_terminal_size((120, 20)).columns
                line = progress_line(label, int(g.group(1)), int(g.group(2)), float(g.group(3)) if g.group(3) else None, t0, maxw=min(116, w - 1))
                sys.stdout.write("\r" + line.ljust(min(116, w - 1)))
            else:
                sys.stdout.write('\r   %s   elapsed %s   ' % (label, _fmt_eta(time.time() - t0)))
            sys.stdout.flush()
            time.sleep(1)
    except KeyboardInterrupt:
        pp.kill()
        sys.stdout.write("\n")
        logf.close()
        die('interrupted from keyboard')
    rc = pp.wait()
    logf.close()
    sys.stdout.write("\r" + " " * 80 + "\r")
    sys.stdout.flush()
    return rc


def _vsview_open(script):
    """Open VSView detached (without inheriting stdout/stderr: otherwise a piped command waits for VSView)."""
    exe = str(paths.VSVIEW) if paths.VSVIEW.is_file() else (shutil.which("vsview") or "vsview")
    print("vsview %s" % script)
    subprocess.Popen([exe, "--file-log", str(script)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, close_fds=True,
                     # no window: vsview.exe is a console program, and a detached one opens a black window
                     **_spawn_kwargs(0x08000000 | 0x00000200, new_session=True))
