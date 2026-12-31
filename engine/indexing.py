"""How a film's source is opened. New films use FFMS2 where it is safe: it only reads the file to index it, while
BestSource decodes the whole film. The index is a file of ours, so it is made once and found again."""
from __future__ import annotations

import contextlib
import hashlib
import os
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path

from . import paths
from .core import _py_str


def index_path(source):
    """The FFMS2 index of a source; vs/comparelib.py uses the same rule."""
    base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".cache") / "enkode-index"
    key = hashlib.sha1(os.path.normcase(os.path.abspath(str(source))).encode("utf-8")).hexdigest()[:20]
    return base / (key + ".ffindex")


def suits(inf):
    """Progressive H.264 or HEVC. Interlaced film, VC-1, MPEG-2 and dual-layer Dolby Vision stay with BestSource."""
    stream = next((s for s in (inf.get("raw") or {}).get("streams", []) if s.get("codec_type") == "video"), {})
    return (paths.FFMS2.is_file() and paths.FFMSINDEX.is_file() and inf.get("vcodec") in ("h264", "hevc")
            and stream.get("field_order", "progressive") in ("progressive", "unknown") and inf.get("dv_profile") != 7)


def uses_ffms2(cfg):
    v = cfg.get("video") or {}
    return (v.get("indexer") == "ffms2" and not v.get("bake") and not (v.get("filters") or {}).get("deinterlace")
            and paths.FFMS2.is_file())


def sees_whole_film(seen, frames, counted):
    """Did FFMS2 find every frame? `counted`: the file says how many it has; else the number comes from its length."""
    return abs(seen - frames) <= (2 if counted else max(2, frames // 1000))


def adopt(source):
    """True when the source has its index. One that an older enKode or another program left next to the file is taken over:
    making it again reads the whole file, 12 minutes for a UHD disc."""
    source, index = Path(source), index_path(source)
    for found in (index, source.with_name(source.name + ".ffindex")):
        part = index.with_suffix(".%d.part" % os.getpid())
        try:
            if not found.stat().st_size or found.stat().st_mtime < source.stat().st_mtime:
                continue
            if found != index:
                index.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(found, part)
                os.replace(part, index)
            return True
        except OSError:
            part.unlink(missing_ok=True)
    return False


@contextlib.contextmanager
def meanwhile(source):
    """Make the index while something else reads the same file: the disk then gives both the same pieces once."""
    ready = not paths.FFMS2.is_file() or not paths.FFMSINDEX.is_file() or adopt(source)
    work = None if ready else threading.Thread(target=prepare, args=(source,), daemon=True)
    if work:
        work.start()
    try:
        yield
    finally:
        if work:
            work.join()


def prepare(source, report=None):
    """Make the index unless there is one newer than the source; False when that fails. report(percent)."""
    source, index = Path(source), index_path(source)
    if adopt(source):
        return True
    index.parent.mkdir(parents=True, exist_ok=True)
    part = index.with_suffix(".%d.part" % os.getpid())
    try:
        with subprocess.Popen([str(paths.FFMSINDEX), "-f", str(source), str(part)], stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace") as p:
            for line in p.stdout:      # ends its lines with a carriage return, which text mode reads as a line end
                m = re.search(r"(\d{1,3})%", line)
                if m and report:
                    report(min(100, int(m.group(1))))
        if p.returncode or not part.is_file():
            return False
        os.replace(part, index)
        for old in index.parent.glob("*.ffindex"):      # of films that are long done; one is made again in minutes
            if time.time() - old.stat().st_mtime > 180 * 86400:
                old.unlink(missing_ok=True)
        return True
    except OSError:
        return False
    finally:
        part.unlink(missing_ok=True)


def script_lines(cfg, src="SRC"):
    """VapourSynth lines that open the source of a film as `clip`."""
    if uses_ffms2(cfg):
        return ['if not hasattr(core, "ffms2"):',
                "    core.std.LoadPlugin(%s, altsearchpath=True)" % _py_str(paths.FFMS2),
                "clip = core.ffms2.Source(%s, cachefile=%s)" % (src, _py_str(index_path(cfg["source"])))]
    return ['if not hasattr(core, "bs"):',
            "    core.std.LoadPlugin(%s, altsearchpath=True)" % _py_str(paths.BESTSOURCE),
            "clip = core.bs.VideoSource(%s)" % src]


def open_clip(core, source, ffms2):
    """The source in this process."""
    if ffms2:
        if not hasattr(core, "ffms2"):
            core.std.LoadPlugin(str(paths.FFMS2), altsearchpath=True)
        return core.ffms2.Source(str(source), cachefile=str(index_path(source)))
    if not hasattr(core, "bs"):
        core.std.LoadPlugin(str(paths.BESTSOURCE), altsearchpath=True)
    return core.bs.VideoSource(str(source))
