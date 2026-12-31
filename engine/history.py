"""The recipe of every verified release: _work/_history/<name>.json, which stays when the film folder is deleted.

It holds what is needed to make the same encode again, and to see later how it was made: film.json, encode.json, the
CRF points, the scripts, the versions of the tools, the tracks of the final and the description. No media."""
from __future__ import annotations

import json
import re
from datetime import datetime
from pathlib import Path

from . import paths
from .core import _read_json, _read_log_window, atomic_write_text, die, run
from .config import film_tier, name_group
from .encoder import encoder_version

FOLDER = "_history"
SCHEMA = 1
SCRIPTS = ("video.vpy", "bake.vpy", "qpfile.txt", "chapters.xml")


def history_dir():
    return paths.WORKROOT / FOLDER


def recipe_path(name):
    return history_dir() / (str(name) + ".json")


def _text(path):
    try:
        return Path(path).read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return None


def _version(program):
    """The first line of --version that has a number in it, "" when it does not run."""
    try:
        r = run([program, "--version"])
    except Exception:
        return ""
    lines = [" ".join(x.split()) for x in ((r.stdout or "") + "\n" + (r.stderr or "")).splitlines()]
    return next((x[:120] for x in lines if re.search(r"\d", x)), "")


def tool_versions(cfg, d):
    """{tool: version} of what this film was made with. The encoder comes from its log, so it is the one that ran."""
    codec, v, audio = cfg.get("codec", "x265"), cfg.get("video") or {}, cfg.get("audio") or []
    log = d / (codec + ".log")
    out = {codec: encoder_version(_read_log_window(log)) if log.is_file() else ""}
    used = {"mkvmerge": (True, paths.MKVMERGE), "dovi_tool": (v.get("dv"), paths.DOVI), "hdr10plus_tool": ((cfg.get("info") or {}).get("hdr10plus"), paths.HDR10P),
            "flac": (any(e.get("engine") == "flac" for e in audio), paths.FLAC), "deew": (any(e.get("engine") == "deew" for e in audio), paths.DEEW),
            "dee_shim": (any(e.get("engine") == "shim" for e in audio), paths.DEE_SHIM)}
    out.update({name: _version(program) for name, (needed, program) in used.items() if needed})
    return {k: x for k, x in out.items() if x}


def _tracks(final):
    """The tracks of the final as mkvmerge sees them, without the binary fields."""
    try:
        found = json.loads(run([paths.MKVMERGE, "-J", str(final)]).stdout or "{}").get("tracks") or []
    except ValueError:
        return []
    return [{"type": t.get("type"), "codec": t.get("codec"),
             "properties": {k: x for k, x in (t.get("properties") or {}).items() if not k.startswith("codec_private") and k != "uid"}} for t in found]


def save_recipe(cfg, d):
    """Write the recipe of a verified final; the path, or None for a film outside the work folder."""
    d = Path(d).resolve()
    final = d / (cfg["name"] + ".mkv")
    if d.parent != Path(paths.WORKROOT).resolve() or d.name.startswith("_") or not final.is_file():
        return None
    path, source = recipe_path(cfg["name"]), Path(str(cfg.get("source") or ""))
    before = _read_json(path) or {}
    known = before.get("source") or {}
    size = source.stat().st_size if source.is_file() else known.get("size") if known.get("name") == source.name else None
    data = {
        "schema": SCHEMA, "name": cfg["name"], "saved_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "created_at": before.get("created_at") or datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "source": {"name": source.name, "size": size, "info": cfg.get("info") or {}},
        "final": {"size": final.stat().st_size, "tracks": _tracks(final)},
        "tools": tool_versions(cfg, d),
        "film": cfg,
        "encode": _read_json(d / "encode.json"),
        "tests": {"points": _read_json(d / "tests" / "crf_points.json"), "settings": _read_json(d / "tests" / "settings.json")},
        "files": {name: text for name in SCRIPTS if (text := _text(d / name)) is not None},
        "description": _text(d / "descriere.txt"),
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(path, json.dumps(data, indent=1, ensure_ascii=False) + "\n")
    return path


def read_recipe(name):
    """The recipe of a release by its name or its file; ValueError when there is none."""
    for path in (recipe_path(name), Path(name)):
        if path.suffix == ".json" and path.is_file() and path.name != "film.json":
            data = _read_json(path)
            if isinstance(data, dict) and isinstance(data.get("film"), dict) and data["film"].get("video"):
                return data
            raise ValueError("%s is no recipe of a release" % path.name)
    raise ValueError("no release called %s in %s" % (name, history_dir()))


def recipes():
    """One row for every release, newest first; an unreadable file is left out."""
    rows = []
    for path in history_dir().glob("*.json") if history_dir().is_dir() else []:
        try:
            r = read_recipe(path)
        except ValueError:
            continue
        film, encode = r["film"], r.get("encode") or {}
        rows.append({"name": r["name"], "file": str(path), "saved_at": r.get("saved_at"), "codec": film.get("codec"), "tier": film_tier(film),
                     "group": name_group(r["name"])[0], "crf": encode.get("crf"), "bitrate": encode.get("bitrate"),
                     "kbps": (encode.get("stats") or {}).get("kbps"), "size": (r.get("final") or {}).get("size"),
                     "folder": (paths.WORKROOT / r["name"] / "film.json").is_file()})
    return sorted(rows, key=lambda x: x["saved_at"] or "", reverse=True)


def cmd_history(a):
    if a.name:
        try:
            data = read_recipe(a.name)
        except ValueError as exc:
            die(str(exc))
        print(json.dumps(data, indent=1, ensure_ascii=False))
        return
    rows = recipes()
    if a.json:
        print(json.dumps(rows, ensure_ascii=False))
        return
    for r in rows:
        print("%s  %s  %s%s" % (r["saved_at"], r["name"], "CRF %g" % r["crf"] if r["crf"] else "%s kb/s" % r["bitrate"],
                                "" if r["folder"] else "  (folder deleted)"))
    if not rows:
        print("no release yet: a film is kept here when its final passes the verification")
