"""film rename: give a release another name without a new mux.

Renames the final .mkv (also when it was already renamed outside enKode), film.json and every record that
identifies the final by name. The film folder keeps its name: nothing depends on it."""
from __future__ import annotations

import contextlib
import json
import os
import re
from pathlib import Path

from . import paths
from .core import _read_json, _retry_busy, atomic_write_text, die
from .config import film_dir, film_lock, film_tier, group_fits, name_group, read_film, save_film
from .mux import MUX_KEY_VERSION, moved_final, mux_build_key, mux_is_current
from .describe import refresh_description
from .cleanup import _blocking_job, _in_queue, _jobs_now


def clean_name(text):
    """The release name in what the user typed, without .mkv; dies when Windows cannot store it."""
    name = re.sub(r"(?i)\.mkv$", "", str(text).strip().strip('"')).strip()
    if not name or re.search(r'[\\/:*?"<>|\x00-\x1f]', name) or name.endswith(".") or len(name) > 200:
        die('not a valid release name: %s' % (text or "(empty)"))
    return name


def _file_moves(d, current, new):
    """(from, to) for the final .mkv and the files named after it (index files)."""
    if current is None:
        return []
    return [(p, d / (new + ".mkv" + p.name[len(current.name):])) for p in sorted(d.iterdir())
            if p.is_file() and (p == current or p.name.startswith(current.name + "."))]


def _move_all(moves):
    """All or nothing: when one file is in use, the ones already renamed go back."""
    done = []
    try:
        for src, dst in moves:
            _retry_busy(lambda: os.rename(src, dst))
            done.append((src, dst))
    except OSError:
        _move_back(done)
        raise


def _move_back(done):
    for src, dst in reversed(done):
        with contextlib.suppress(OSError):
            os.rename(dst, src)


def _rename_in_lists(old, new):
    """The rows of the release in _releases.csv and _tracker.json. A name that is already there is left alone."""
    csv = paths.WORKROOT / "_releases.csv"
    if csv.is_file():
        raw = csv.read_bytes().decode("utf-8")
        lines = raw.splitlines(keepends=True)
        names = [ln.lstrip("\ufeff").split(",", 1)[0] for ln in lines]
        if old in names and new not in names:
            at = names.index(old)
            lines[at] = lines[at].replace(old, new, 1)
            atomic_write_text(csv, "".join(lines), newline="")
    tracker = paths.WORKROOT / "_tracker.json"
    data = _read_json(tracker)
    entries = data.get("entries") if isinstance(data, dict) else None
    if isinstance(entries, list) and not any(isinstance(e, dict) and e.get("id") == new for e in entries):
        mine = [e for e in entries if isinstance(e, dict) and e.get("id") == old]
        for e in mine:
            e.update(id=new, name=new)
        if mine:
            atomic_write_text(tracker, json.dumps(data, indent=2, ensure_ascii=False))


def rename_film(d, name=None):
    """Rename the release; without a name, take the one the final .mkv was given outside enKode."""
    with film_lock(d):
        cfg = read_film(d)
        old = cfg["name"]
        final = d / (old + ".mkv")
        current = final if final.is_file() else moved_final(cfg, d)
        if name is None:
            if current is None or current == final:
                die('no final .mkv with another name in %s; give the new name' % d)
            name = current.stem
        new = clean_name(name)
        if new == old and current in (None, final):
            print('the release already has this name: %s' % new)
            return new
        moves = [(a, b) for a, b in _file_moves(d, current, new) if a != b]
        for src, dst in moves:
            if dst.exists() and not os.path.samefile(src, dst):
                die('%s already exists' % dst.name)

        mux = _read_json(d / "mux.json")
        same_mux = bool(mux.get("key")) and mux_is_current(cfg, d, mux)
        try:
            _move_all(moves)
        except OSError as exc:
            die('the final .mkv cannot be renamed, probably because another program has it open: %s' % exc)
        try:
            cfg["name"] = new
            save_film(cfg, d)
        except Exception:
            _move_back(moves)
            raise
        if mux:
            mux["final"] = new + ".mkv"
            if same_mux:            # only the name changed, so the final is still up to date
                mux.update(key=mux_build_key(cfg, d), key_version=MUX_KEY_VERSION,
                           key_without_tags=mux_build_key(dict(cfg, tags={}), d))
            atomic_write_text(d / "mux.json", json.dumps(mux, indent=2, ensure_ascii=False))

    script = d / "compare.vpy"
    if current is not None and script.is_file():
        text = script.read_text(encoding="utf-8")
        for before in {old + ".mkv", current.name}:
            text = text.replace(before, new + ".mkv")
        atomic_write_text(script, text)
    if Path(d).parent.resolve() == Path(paths.WORKROOT).resolve():
        _rename_in_lists(old, new)
    if (d / "descriere.txt").is_file():
        try:
            refresh_description(d)
        except (Exception, SystemExit) as exc:
            print('warning: the description was not rebuilt: %s' % exc)
    group, tier = name_group(new)[0], film_tier(cfg)
    if not group_fits(group, tier):
        print('warning: the group in the name (%s) does not fit the tier %s; film mux will refuse it' % (group or "none", tier))
    print('renamed: %s -> %s' % (old, new))
    return new


def cmd_rename(a):
    d = film_dir(a.dir)
    if not (d / "film.json").is_file():
        die("can't find film.json in %s" % d)
    jobs = _jobs_now()
    why = ("can't tell whether a job is running: %s" % jobs) if isinstance(jobs, str) else _blocking_job(d, jobs) or _in_queue(d)
    if why:
        die('not renamed: %s' % why)
    rename_film(d, a.name)
