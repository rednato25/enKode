"""Subtitles: discovery in subs\\, source tracks, name normalization and the subs-* commands."""
from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

from . import paths
from .core import die
from .config import _set_bool, edits_film, load_film, save_film
from .langs_data import PRETTY_LANGS, SUB_LANG_ALIASES
from .langs import (
    _split_sub_markers, _with_sub_markers, known_language_tag, language_base_code, language_label_is_bare, language_name,
    language_tag_from_label, normalize_lang, pretty_sub_name, source_language_tag,
)


def subtitle_is_english(sub):
    """True for English tracks by language tag or by a custom English name."""
    if language_base_code(sub.get("lang") or "") == "eng":
        return True
    return bool(re.match(r"^english(?:\b|$)", str(sub.get("name") or "").strip(), re.I))


def subtitle_sort_key(sub):
    """English tracks stay first; other tracks sort by displayed Name, then file."""
    return (0 if subtitle_is_english(sub) else 1,
            str(sub.get("name") or "").casefold(),
            str(sub.get("file") or "").casefold())


def _hearing_impaired(words, toks, plain):
    """The language before a closing "hi" ("en.hi", "en-hi"): there it means hearing impaired. "" when hi is Hindi.

    A word of a title ("Ve.hi") can look like a language code too, but is written with a capital."""
    last = toks[plain[-1]] if plain else ""
    if last.endswith("-hi"):
        language = last[:-3]
    elif last == "hi" and len(plain) > 1 and not words[plain[-2]].istitle():
        language = toks[plain[-2]]
    else:
        return ""
    regional = re.fullmatch(r"[a-z]{2,3}(-[a-z0-9]{2,8})+", language) and known_language_tag(language)
    return language if language in SUB_LANG_ALIASES or regional else ""


def discover_subs(d):
    """Files in subs\\ (subfolders included) -> list of tracks for mux, sorted by the displayed name."""
    sd = d / "subs"
    if not sd.is_dir():
        return []
    exts = {".srt", ".ass", ".ssa", ".vtt", ".sup"}
    out = []
    for p in sorted(sd.rglob("*")):
        if not p.is_file() or p.suffix.lower() not in exts:
            continue
        # subfolders starting with "_" hold copies/backups (e.g. _orig_timing): never muxed
        if any(part.startswith("_") for part in p.relative_to(sd).parts[:-1]):
            continue
        words = [t for t in re.split(r"[^A-Za-z0-9-]+", p.stem.replace("_", "-")) if t]
        toks = [t.lower() for t in words]
        lang = None
        # The house convention puts the language at the end, optionally followed by
        # sdh/forced markers. Do not search the whole title: "La ... .srt" must not
        # become Latin just because "la" is an ISO 639-1 code.
        markers = {"sdh", "deaf", "forced", "cc", "default", "ocr"}
        plain = [i for i, t in enumerate(toks) if t not in markers]
        candidate = toks[plain[-1]] if plain else ""
        hearing = _hearing_impaired(words, toks, plain)
        if hearing:
            candidate = hearing
        if candidate in SUB_LANG_ALIASES:
            lang = SUB_LANG_ALIASES[candidate]
        elif re.fullmatch(r"[a-z]{2,3}(?:-[a-z0-9]{2,8})+", candidate):
            # Regional BCP 47 tags such as fr-FR or de-DE are not all in the
            # compact alias table. normalize_lang knows the base language and
            # preserves the region; accept it only when the base is known.
            tag = normalize_lang(candidate)
            if known_language_tag(tag):
                lang = tag
            elif language_base_code(tag) in PRETTY_LANGS:    # fr-acc, de-forced: a language and a note
                lang = language_base_code(tag)
                toks += candidate.split("-")[1:]
        if lang is None:
            lang = "und"
        sdh = bool(hearing) or any(t in ("sdh", "deaf") or "sdh" in t for t in toks)
        forced = "forced" in toks
        nm = language_name(lang)
        if sdh:
            nm += " SDH"
        if forced:
            nm += " (Forced)"
        out.append({"file": str(p.relative_to(d)).replace("\\", "/"), "lang": lang, "name": nm,
                    "default": False, "forced": forced})
    # Mux order is the visible track order. English stays first; the rest sort by
    # displayed Name, not by language code or filename suffix (de vs en-GB).
    out.sort(key=subtitle_sort_key)
    return out


def choose_default_sub(cfg, subs):
    """Leave at most one Default subtitle, and give a film without English sound its English one.

    The trackers want English on by default when neither the original nor a dub is English, and every other track off."""
    used = [s for s in subs if s.get("enabled", True)]
    chosen = [s for s in used if s.get("default")]
    keep = next((s for s in chosen if subtitle_is_english(s)), chosen[0] if chosen else None)
    spoken = [language_base_code(e.get("lang") or "") for e in cfg.get("audio") or []
              if e.get("engine") != "skip" and not e.get("commentary")]
    if keep is None and spoken and not {"eng", "mul", "und", ""} & set(spoken):
        english = [s for s in used if subtitle_is_english(s) and not s.get("forced")]
        keep = next((s for s in english if not _split_sub_markers(s.get("name"))[1]), english[0] if english else None)
    for s in subs:
        s["default"] = s is keep
    return subs


def source_mkv_meta(src):
    """(container_title, subtitle_tracks) from mkvmerge -J on the source (fast, reads only the header)."""
    try:
        r = subprocess.run([str(paths.MKVMERGE), "-J", str(src)], capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=300)
        j = json.loads(r.stdout or "{}")
    except Exception:
        return "", []
    title = str(((j.get("container") or {}).get("properties") or {}).get("title") or "")
    subs = []
    for t in j.get("tracks", []):
        if t.get("type") != "subtitles":
            continue
        p = t.get("properties") or {}
        codec = str(t.get("codec") or "")
        name = str(p.get("track_name") or "")
        iso = str(p.get("language") or "und")
        ietf = str(p.get("language_ietf") or "")
        subs.append({"id": t.get("id"), "codec": codec,
                     "lang": source_language_tag(iso, ietf, name),
                     "lang_ietf": ietf,
                     "name": name,
                     "forced": bool(p.get("forced_track")),
                     "default": bool(p.get("default_track")),
                     "pgs": "PGS" in codec.upper()})
    return title, subs


PICTURES = ("PGS", "VobSub")        # not text: left out unless the user wants them


def sub_kind(m):
    codec = str(m.get("codec") or "").lower()
    return "PGS" if m.get("pgs") else "VobSub" if "vobsub" in codec else "ASS" if "substation" in codec or codec in ("ass", "ssa") else "subrip"


def auto_src_subs(meta, include_pgs):
    """List of subs tracks (src_id) from the source: all text ones + PGS if include_pgs."""
    sel = [m for m in meta if sub_kind(m) not in PICTURES or include_pgs]
    text_pretty = {m["id"]: pretty_sub_name(m["lang"], m["name"]) for m in meta if not m["pgs"]}
    entries, used = [], set()
    for m in sel:
        pn = pretty_sub_name(m["lang"], m["name"])
        if pn in used or (m["pgs"] and pn in text_pretty.values()):
            pn = pn + (" (PGS)" if m["pgs"] else " (2)")
        while pn in used:
            pn = pn + (" (PGS)" if m["pgs"] else " (2)")
        used.add(pn)
        fl = bool(m.get("forced")) or ("forced" in (m.get("name") or "").lower())
        entries.append({"src_id": m["id"], "codec": sub_kind(m),
                        "lang": m["lang"], "name": pn, "default": False, "forced": fl, "enabled": True})
    return entries, sel


def merge_src_subs(meta, include_pgs, old):
    """Source tracks as subs[] entries (text enabled, PGS disabled); keeps the edits by src_id."""
    old_src = {x.get("src_id"): x for x in (old or []) if x.get("src_id") is not None}
    text_pretty = {m["id"]: pretty_sub_name(m["lang"], m["name"]) for m in meta if not m["pgs"]}
    out, used = [], set()
    for m in meta:
        if m["pgs"] and not include_pgs:
            continue
        o = old_src.get(m["id"])
        if o:
            e = dict(o)
            e["codec"] = sub_kind(m)
            auto_name = not o.get("name") or language_label_is_bare(o.get("lang"), o.get("name"))
            if auto_name:
                e["lang"] = m["lang"]
                pn = pretty_sub_name(m["lang"], m["name"])
                if pn in used or (m["pgs"] and pn in text_pretty.values()):
                    pn = pn + (" (PGS)" if m["pgs"] else " (2)")
                while pn in used:
                    pn = pn + (" (PGS)" if m["pgs"] else " (2)")
                e["name"] = pn
            else:
                e.setdefault("lang", m["lang"])
            e.setdefault("default", False)
            e.setdefault("forced", bool(m.get("forced")) or ("forced" in (m.get("name") or "").lower()))
            e.setdefault("enabled", sub_kind(m) not in PICTURES)
        else:
            pn = pretty_sub_name(m["lang"], m["name"])
            if pn in used or (m["pgs"] and pn in text_pretty.values()):
                pn = pn + (" (PGS)" if m["pgs"] else " (2)")
            while pn in used:
                pn = pn + (" (PGS)" if m["pgs"] else " (2)")
            e = {"src_id": m["id"], "codec": sub_kind(m), "lang": m["lang"],
                 "name": pn, "default": False,
                 "forced": bool(m.get("forced")) or ("forced" in (m.get("name") or "").lower()),
                 "enabled": sub_kind(m) not in PICTURES}
        used.add(e.get("name", ""))
        out.append(e)
    return out


def language_update_allowed(current, target):
    """Only refine a generic code to a more specific one of the same language.
    A user choice of another language or of a different variant is kept."""
    cur = normalize_lang(current)
    tgt = normalize_lang(target)
    if not cur or cur in ("und",):
        return True
    if not tgt or tgt in ("und",):
        return False
    if language_base_code(cur) != language_base_code(tgt):
        return False
    if "-" in cur:
        return cur == tgt
    return True


def normalize_subtitle_languages(cfg, d, src_meta=None):
    """Update lang/name for the auto tracks (source/file), keeping custom names.
    Does not change enabled/default/forced/file/src_id. Return the list of changes."""
    subs = cfg.get("subs") or []
    if not subs:
        return []
    source_by_id = {m["id"]: m for m in (src_meta or [])}
    files = {}
    try:
        files = {x["file"].replace("\\\\", "/"): x for x in discover_subs(d)}
    except Exception:
        files = {}
    changes = []
    for s in subs:
        old_lang = s.get("lang", "")
        old_name = s.get("name", "")
        auto = not old_name or language_label_is_bare(old_lang, old_name)
        if not auto:
            continue
        target_lang = None
        target_name = None
        if s.get("src_id") is not None:
            m = source_by_id.get(s["src_id"])
            if not m:
                continue
            target_lang = m["lang"]
            target_name = pretty_sub_name(target_lang, m["name"])
        else:
            file_name = str(s.get("file") or "").replace("\\\\", "/")
            entry = files.get(file_name)
            if not entry:
                continue
            target_lang = entry["lang"]
            target_name = entry["name"]
            # A source/name still carrying a region/script may be more specific than the filename.
            label = language_tag_from_label(old_name)
            if (label and "-" not in target_lang
                    and language_base_code(label) == language_base_code(target_lang)):
                target_lang = label
                target_name = pretty_sub_name(label, target_name)
        if target_lang in (None, "", "und"):
            continue
        if not language_update_allowed(old_lang, target_lang):
            continue
        _core, old_sdh, old_pgs, old_forced = _split_sub_markers(old_name)
        t_core, t_sdh, t_pgs, t_forced = _split_sub_markers(target_name)
        target_name = _with_sub_markers(t_core, old_sdh or t_sdh,
                                        old_pgs or t_pgs, old_forced or t_forced)
        if s.get("lang") == target_lang and s.get("name") == target_name:
            continue
        changes.append((old_lang, old_name, target_lang, target_name))
        s["lang"] = target_lang
        s["name"] = target_name
    dedupe_sub_names(subs)
    return changes


def dedupe_sub_names(subs):
    """Disambiguate only the subtitle tracks enabled for the mux.

    A disabled PGS twin must not add "(2)" to the SRT track that is actually
    included. Among enabled tracks text keeps the plain name, a PGS twin gets
    "(PGS)", and any further duplicates get numbered suffixes.
    """
    enabled = [s for s in subs if s.get("enabled", True)]
    ordered = [s for s in enabled if s.get("codec") != "PGS"] + [
        s for s in enabled if s.get("codec") == "PGS"
    ]
    used = set()
    for s in ordered:
        name = (s.get("name") or "").strip()
        if not name:
            used.add(name)
            continue
        if name in used:
            if s.get("codec") == "PGS":
                candidate = name + " (PGS)"
                number = 2
                while candidate in used:
                    candidate = "%s (PGS) %d" % (name, number)
                    number += 1
            else:
                number = 2
                candidate = "%s (%d)" % (name, number)
                while candidate in used:
                    number += 1
                    candidate = "%s (%d)" % (name, number)
            s["name"] = candidate
            name = candidate
        used.add(name)


@edits_film
def cmd_subs_source(a):
    """Subtitle tracks from the source -> film.json subs[]: text enabled, PGS disabled (--pgs includes them)."""
    cfg, d = load_film(a.dir)
    src = Path(cfg.get("source") or "")
    if not src.is_file():
        die("source doesn't exist: %s" % src)
    _title, meta = source_mkv_meta(src)
    if not meta:
        print('source has no subtitle tracks')
        return
    old = cfg.get("subs") or []
    files_old = [x for x in old if not x.get("src_id")]
    src_new = merge_src_subs(meta, bool(getattr(a, "pgs", False)), old)
    cfg.pop("subs_removed", None)
    cfg["subs"] = src_new + files_old
    cfg["subs"].sort(key=subtitle_sort_key)
    choose_default_sub(cfg, cfg["subs"])
    save_film(cfg, d)
    print('source subs: %d text + %d PGS (%d checked)%s' % (
        sum(1 for x in src_new if x.get("codec") != "PGS"), sum(1 for x in src_new if x.get("codec") == "PGS"),
        sum(1 for x in src_new if x.get("enabled", True)),
        "" if getattr(a, "pgs", False) else ' — PGS are not listed (film subs-source --pgs for them)'))
    for i, x in enumerate(cfg["subs"]):
        print("  %d. [%s] %s %s%s  %s" % (i, "x" if x.get("enabled", True) else " ",
              x.get("lang", "und"), "PGS" if x.get("codec") == "PGS" else "text",
              " (default)" if x.get("default") else "", x.get("name", "")))


@edits_film
def cmd_subs_normalize(a):
    """Normalize the auto subtitle languages/names from the source and the file names."""
    cfg, d = load_film(a.dir)
    src = Path(cfg.get("source") or "")
    src_meta = source_mkv_meta(src)[1] if src.is_file() else []
    changes = normalize_subtitle_languages(cfg, d, src_meta)
    if changes:
        save_film(cfg, d)
    print('subs normalize: %d changes' % len(changes))
    for old_lang, old_name, new_lang, new_name in changes:
        print("  %s %s -> %s %s" % (old_lang or "-", old_name or "-", new_lang, new_name))
    for s in cfg.get("subs") or []:
        print("  %2d. %-9s %s" % ((cfg.get("subs") or []).index(s), s.get("lang", "und"), s.get("name", "")))


@edits_film
def cmd_subs_discover(a):
    """Rebuild the file tracks from subs\\, keeping the source tracks (src_id)."""
    cfg, d = load_film(a.dir)
    old = cfg.get("subs") or []
    keep = [x for x in old if x.get("src_id")]
    files = discover_subs(d)
    origins = {x.get("file"): x["origin"] for x in old if x.get("origin")}
    for x in files:         # where a file is from does not change when the folder is read again
        if x["file"] in origins:
            x["origin"] = origins[x["file"]]
    cfg.pop("subs_removed", None)
    cfg["subs"] = keep + files
    cfg["subs"].sort(key=subtitle_sort_key)
    choose_default_sub(cfg, cfg["subs"])
    save_film(cfg, d)
    print('subs: %d from source + %d from subs\\' % (len(keep), len(files)))
    for i, s in enumerate(cfg["subs"]):
        print("  %d. %s [%s] %s%s" % (
            i, s.get("file") or ("src_id %s" % s.get("src_id")), s.get("lang", "und"),
            s.get("name", ""), " (default)" if s.get("default") else ""))
    print('film mux --no-ask includes them; edit with film subs-set INDEX key=value')


def _apply_subs_field(s, key, value, index):
    if key == "file":
        if s.get("src_id"):
            die('track %d comes from source (src_id) and has no file' % index)
        s["file"] = value
        return "file=%s" % value
    if key == "lang":
        if not value:
            die("lang can't be empty")
        new_lang = normalize_lang(value)
        old_lang = s.get("lang", "")
        old_name = s.get("name", "")
        s["lang"] = new_lang
        if not old_name or language_label_is_bare(old_lang, old_name):
            _core, _sdh, _pgs, _forced = _split_sub_markers(old_name)
            s["name"] = _with_sub_markers(language_name(new_lang), _sdh, _pgs, _forced)
        return "lang=%s" % new_lang
    if key == "name":
        s["name"] = value
        return "name=%s" % value
    if key == "origin":         # only for the user; the app reads it from the file name when it is missing
        s.pop("origin", None)
        if value:
            s["origin"] = value
        return "origin=%s" % value
    if key in ("default", "forced", "enabled"):
        flag = _set_bool(value, key)
        s[key] = flag
        return "%s=%s" % (key, "true" if flag else "false")
    die('unknown subs key: %s (file, lang, name, origin, default, forced, enabled)' % key)


@edits_film
def cmd_subs_set(a):
    """Edit one track in subs[] (lang, name, default, forced; file only for files)."""
    cfg, d = load_film(a.dir)
    subs = cfg.get("subs") or []
    if not subs:
        die('no subs[]; run film subs-discover')
    if a.index < 0 or a.index >= len(subs):
        die('subs index %d invalid (0..%d)' % (a.index, len(subs) - 1))
    s = subs[a.index]
    changed = []
    for kv in a.set:
        if "=" not in kv:
            die("write key=value (e.g. lang=eng name='English' default=true)")
        key, value = kv.split("=", 1)
        changed.append(_apply_subs_field(s, key.strip(), value.strip(), a.index))
    save_film(cfg, d)
    print('subs[%d] updated: %s' % (a.index, ", ".join(changed)))
    print('run film mux --no-ask after editing')


@edits_film
def cmd_subs_remove(a):
    """Remove the given tracks from film.json -> subs[]. The files on disk stay."""
    cfg, d = load_film(a.dir)
    subs = cfg.get("subs") or []
    if getattr(a, "all", False):
        if a.index:
            die('subs-remove: give either a track index or --all, not both')
        if not subs:
            print('subs: no tracks to remove')
            return
        removed_count = len(subs)
        cfg["subs"] = []
        cfg["subs_removed"] = True      # an empty list alone means: discover them at mux
        save_film(cfg, d)
        print('subs deleted: %d tracks (files stay on disk)' % removed_count)
        print('run film mux --no-ask to remove the tracks from the final')
        return
    if not a.index:
        die('subs-remove: give one or more track indexes or --all')
    indexes = sorted(set(a.index))
    invalid = [index for index in indexes if index < 0 or index >= len(subs)]
    if invalid:
        die('subs index %s invalid (0..%d)' % (", ".join(str(index) for index in invalid), len(subs) - 1))
    removed = [subs[index] for index in indexes]
    remove_set = set(indexes)
    cfg["subs"] = [item for index, item in enumerate(subs) if index not in remove_set]
    if not cfg["subs"]:
        cfg["subs_removed"] = True
    save_film(cfg, d)
    labels = [item.get("name") or item.get("file") or (
        "source #%s" % item.get("src_id") if item.get("src_id") is not None else 'track') for item in removed]
    if len(labels) == 1:
        print('subs deleted: %s (%d tracks left)' % (labels[0], len(cfg["subs"])))
    else:
        print('subs deleted: %d tracks (%s) (%d tracks left)' % (
            len(labels), ", ".join(labels), len(cfg["subs"])))
    print('run film mux --no-ask to remove the tracks from the final')
