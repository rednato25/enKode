"""The release description as an editable model: merge, build, save, import and memory (film describe, descriere).

film.json -> ``description``:

* ``sources``: [{id, origin: remux|compare|user, name, provides, credit, edited?: [fields], hidden?}]
* ``comps``: [{id, origin: auto|user, title, url, edited?, hidden?}]
* ``notes``: {custom: [text], hidden: [key], edited: {key: text}, edited_auto: {key: generated text}, order: [key]}
* ``series``: {dirs: [folder], title?, name?}: one text shared by several films, stored in each of them
* ``facts``: numbers measured while the source was online
* ``text_hash``: hash of the last generated text; a different descriere.txt was edited by hand

Generated rows are recomputed on every build. A field listed in ``edited`` keeps the user's value, everything
else follows the film. Everything the app sends back is a row of ``film describe --json``."""
from __future__ import annotations

import copy
import difflib
import hashlib
import json
import re
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

from . import paths
from .core import atomic_write_text, die
from .config import film_dir, load_film, name_group, read_film, update_film
from .hdr import hdr_plots
from .charts import bitrate_plots
from .proofs import plots_to_upload, proof_lines, proof_rows, upload_proofs
from .compare import (
    _RELEASE, _name_key, compare_config_for_state, compare_history_for_state, compare_items, is_own_release,
    release_credit, release_group, release_name,
)
from .description import (
    NOTE_SECTIONS, SIZE_NOTE, VIDEO_SHARE_NOTE, _summary_line, episode_number, film_facts, film_head, format_note,
    generated_notes, infer_note_section, is_placeholder, known_section, load_template, note_key, note_section, note_style_warnings,
    description_frame, parse_description, render_description, resolution_tail, template_credits,
)

SOURCE_FIELDS = ("name", "provides", "credit")
COMP_FIELDS = ("title", "url")
REMUX_PROVIDES = "Video, audio, subtitles and chapters"
MEMORY_LIMIT = 50


# ---------------------------------------------------------------- what was compared
def _links(cfg):
    links = cfg.get("links")
    urls = links.get("slowpics") if isinstance(links, dict) else None
    return list(dict.fromkeys(str(u).strip() for u in urls if u)) if isinstance(urls, list) else []


def link_meta(cfg):
    """{url: (labels, baked)} of the links whose comparison was stored by link-add."""
    links = cfg.get("links")
    meta = links.get("slowpics_meta") if isinstance(links, dict) else None
    return {url: (_strings(m.get("labels")), bool(m.get("baked"))) for url, m in meta.items()
            if isinstance(m, dict) and isinstance(m.get("labels"), list)} if isinstance(meta, dict) else {}


def used_comparison(cfg, d):
    """(comparison config or None, True when the plain comparison was made last).

    The list is emptied to compare only source and encode. For links without meta: when that was done after a
    comparison with other releases, and both were uploaded, the other releases are in the history."""
    config = compare_config_for_state(cfg, d)
    urls, meta = _links(cfg), link_meta(cfg)
    if config and not config["extra"] and not config["baked"] and len(urls) > 1 and any(u not in meta for u in urls):
        earlier = next((h for h in compare_history_for_state(cfg, d) if h["extra"] or h["baked"]), None)
        if earlier:
            return earlier, True
    return config, False


def compare_releases(cfg, d):
    """(baked, [{name, label}]) of the comparison list, or None when the film was never compared."""
    config = used_comparison(cfg, d)[0]
    return (config["baked"], compare_items(config)) if config else None


def compared_releases(cfg, d):
    """Releases to credit: the comparison list plus the releases in uploaded comparisons that left the list."""
    items = list((compare_releases(cfg, d) or (False, []))[1])
    history = [compare_items(h) for h in compare_history_for_state(cfg, d)]
    for labels, _baked in link_meta(cfg).values():
        items += next((found for found in history if [x["label"] for x in found] == labels), [])
    return items


# ---------------------------------------------------------------- the films behind one text
@dataclass
class Film:
    d: Path
    cfg: dict
    episode: int | None
    facts: dict = field(default_factory=dict)
    text: str | None = None      # current descriere.txt


@dataclass
class Release:
    films: list
    main: Film                   # the film of --dir
    series: bool
    desc: dict                   # saved model (shared by the films of a series)
    missing: list = field(default_factory=list)


def _read_text(path):
    """A description as text with \\n line ends, or None. Both kinds of line ends are found on disk."""
    try:
        return path.read_text(encoding="utf-8-sig", errors="replace").replace("\r\n", "\n")
    except OSError:
        return None


def _saved(cfg):
    desc = cfg.get("description")
    return desc if isinstance(desc, dict) else {}


def _find_dir(value, main):
    """A film folder given as a path, or as a folder name next to the main film or in the work folder."""
    for candidate in (Path(value), main.parent / value, paths.WORKROOT / value):
        if (film_dir(candidate) / "film.json").is_file():
            return film_dir(candidate)
    return None


def load_release(dirarg, series=None, single=False):
    """The film of --dir, or the whole series when --series or the saved model says so."""
    cfg, d = load_film(dirarg)
    desc = copy.deepcopy(_saved(cfg))
    saved_series = desc.get("series") if isinstance(desc.get("series"), dict) else None
    if single:
        desc.pop("series", None)
        saved_series = None
    wanted = list(series or []) or [str(x) for x in (saved_series or {}).get("dirs") or []]
    dirs, missing = [d], []
    for value in wanted:
        found = _find_dir(value, d)
        if found is None:
            if series:
                die("can't find film.json in %s" % value)
            missing.append(value)
        elif found not in dirs:
            dirs.append(found)
    if series and not saved_series:
        # the shared model may have been started from another episode
        for other in dirs[1:]:
            other_desc = _saved(read_film(other))
            if isinstance(other_desc.get("series"), dict) and not (desc.get("sources") or desc.get("comps") or desc.get("notes")):
                desc = dict(copy.deepcopy(other_desc), facts=desc.get("facts") or {})
                break
    is_series = len(dirs) > 1 or bool(saved_series)
    films = [Film(d=x, cfg=cfg if x == d else read_film(x), episode=None) for x in dirs]
    if is_series:
        numbers = [episode_number(f.cfg.get("name") or f.d.name) for f in films]
        if None in numbers or len(set(numbers)) != len(numbers):
            numbers = list(range(1, len(films) + 1))
        for film, number in zip(films, numbers):
            film.episode = number
    main = films[0]
    films.sort(key=lambda f: f.episode or 0)
    for film in films:
        film.text = _read_text(film.d / "descriere.txt")
        film.facts = film_facts(film.cfg, film.d, _saved(film.cfg).get("facts"), film.text or "")
    return Release(films=films, main=main, series=is_series, desc=desc, missing=missing)


# ---------------------------------------------------------------- generated rows
def _as_season(name):
    return re.sub(r"(?i)(?<![a-z0-9])(S\d{1,2})E\d{1,3}(?:-?E\d{1,3})*", lambda m: m.group(1).upper(), name)


def is_own_file(release, name):
    """True for a release the user made: by its group, or a file of the work folder in a comparison."""
    return is_own_release(name) or _name_key(name) in {
        _name_key(x["name"]) for f in release.films for x in compared_releases(f.cfg, f.d) if x["own"]}


def _parent_name(path):
    """Name of the folder a file is in, or "" for a file in the root of a drive."""
    parts = re.split(r"[\\/]+", str(path or ""))
    return parts[-2] if len(parts) > 2 else ""


def auto_sources(release):
    rows, seen = [], set()

    def add(row_id, origin, name, provides):
        if name and _name_key(name) not in seen:
            seen.add(_name_key(name))
            rows.append({"id": row_id, "origin": origin, "auto": {
                "name": name, "provides": provides, "credit": release_credit(name)}})

    remuxes = [release_name(f.cfg.get("source")) for f in release.films]
    if release.series:
        folders = {_parent_name(f.cfg.get("source")) for f in release.films}
        if len(folders) == 1 and "" not in folders and not any(_RELEASE.search(name) for name in remuxes):
            remuxes = [folders.pop()]          # "Show name/ep1.mkv": the folder says more than ep1
        remuxes = [_as_season(name) for name in remuxes]
    for name in dict.fromkeys(remuxes):
        add("remux" if not rows else "remux-%d" % (len(rows) + 1), "remux", name, REMUX_PROVIDES)
    for film in release.films:
        for item in compared_releases(film.cfg, film.d):
            if item["own"]:
                continue
            name = _as_season(item["name"]) if release.series else item["name"]
            add("compare-" + hashlib.sha1(_name_key(name).encode("utf-8")).hexdigest()[:8], "compare", name, "Comparisons")
    return rows


PLAIN_COMPARISON = "Source vs Encode"


def comparison_title(labels, baked):
    if not labels and not baked:
        return PLAIN_COMPARISON
    return " vs ".join(["Source", *(["Source Baked"] if baked else []), "Encode", *labels])


def _old_encode_title(title):
    """`Source vs My Encode vs …` was the old generated wording; keep saved rows on today's default."""
    return re.sub(r"\bmy encode\b", "Encode", str(title or ""), flags=re.I)


def film_comparisons(cfg, d):
    """[(title, url)] of the captured slow.pics links in capture order, then the comparisons without a link.

    link-add stores what was compared. Older links go by position: the first is source and encode, the next
    one has the comparison list; the other way round when the plain comparison was made last."""
    urls, meta = _links(cfg), link_meta(cfg)
    baked, items = compare_releases(cfg, d) or (False, [])
    expected = list(dict.fromkeys([PLAIN_COMPARISON, comparison_title([x["label"] for x in items], baked)]))
    titles = {url: comparison_title(*meta[url]) for url in urls if url in meta}
    left = [t for t in expected if t not in titles.values()] or expected[-1:]
    older = [url for url in urls if url not in titles]
    if used_comparison(cfg, d)[1] and len(left) > 1:
        older = older[-1:] + older[:-1]
    titles.update({url: left[min(n, len(left) - 1)] for n, url in enumerate(older)})
    out = [(titles[url], url) for url in urls]
    has_plain = PLAIN_COMPARISON in titles.values()
    has_other = any(t != PLAIN_COMPARISON for t in titles.values())
    return out + [(t, "") for t in expected if not (has_plain if t == PLAIN_COMPARISON else has_other)]


def auto_comps(release):
    """A row per comparison, the plain one first, then the proofs. comp-N is the Nth captured link, also after the rows move."""
    rows = []
    for film in release.films:
        found = [("comp-%d" % n, title, url) for n, (title, url) in enumerate(film_comparisons(film.cfg, film.d), 1)]
        for row_id, title, url in sorted(found, key=lambda x: x[1] != PLAIN_COMPARISON):
            if release.series:
                row_id, title = "e%02d-%s" % (film.episode, row_id), "%s Episode %d" % (title, film.episode)
            rows.append({"id": row_id, "origin": "auto", "auto": {"title": title, "url": url}})
    return rows + [{"id": row_id, "origin": "auto", "auto": {"title": title, "url": url}} for row_id, title, url in proof_rows(release)]


def is_proof_row(row_id):
    return bool(re.match(r"(?:e\d+-)?proof-", str(row_id)))


def auto_notes(release):
    return generated_notes([(f.cfg, f.d, f.facts, f.episode) for f in release.films])


# ---------------------------------------------------------------- merge: generated rows + the user's edits
def _strings(value):
    return [str(x) for x in value if isinstance(x, (str, int))] if isinstance(value, list) else []


def merge_rows(saved, autos, fields):
    """Rows in the saved order. Generated rows that are new go to the end, so "Source 2" in a note stays right."""
    by_id = {row["id"]: row for row in autos}
    out = []
    for row in saved if isinstance(saved, list) else []:
        if not isinstance(row, dict) or not row.get("id") or any(r["id"] == row["id"] for r in out):
            continue
        auto = by_id.get(row["id"])
        edited = [f for f in _strings(row.get("edited")) if f in fields]
        user = row.get("origin") == "user"
        if auto is None and not user and not edited:
            continue                           # e.g. removed from the comparison list
        values = {f: str(row.get(f) or "") if auto is None or f in edited else auto["auto"][f] for f in fields}
        out.append({"id": row["id"], "origin": "user" if user else (auto or row).get("origin", "auto"),
                    "auto": auto["auto"] if auto else None, **values,
                    "edited": [] if user else edited, "hidden": bool(row.get("hidden"))})
    known = {row["id"] for row in out}
    out += [{"id": row["id"], "origin": row["origin"], "auto": row["auto"], **row["auto"], "edited": [], "hidden": False}
            for row in autos if row["id"] not in known]
    return out


def merge_notes(saved, autos):
    saved = saved if isinstance(saved, dict) else {}
    edited = {k: format_note(v) for k, v in (saved.get("edited") or {}).items()} \
        if isinstance(saved.get("edited"), dict) else {}
    hidden = set(_strings(saved.get("hidden")))
    saved_sections = _strings(saved.get("custom_sections"))
    rows = {}
    for key, text in autos:
        auto = format_note(text)
        value = edited.get(key) or auto
        rows[key] = {"key": key, "origin": "auto", "auto": auto, "text": value,
                     "edited": bool(edited.get(key)) and value != auto, "hidden": key in hidden,
                     "section": note_section(key)}
    for key, text in edited.items():
        if key not in rows and text:           # the film no longer generates it; the user's text stays
            rows[key] = {"key": key, "origin": "auto", "auto": None, "text": text, "edited": True,
                         "hidden": key in hidden, "section": note_section(key)}
    video_share = {key for key, _text in autos if key.startswith("video-share")}
    own = 0
    for position, text in enumerate(_strings(saved.get("custom"))):
        # A note added by hand before the automatic source-video bitrate existed is replaced by the generated one.
        if note_key(format_note(text)) in video_share:
            continue
        own += 1
        key = "custom-%d" % own
        section = known_section(saved_sections[position] if position < len(saved_sections) else "") or infer_note_section(text)
        rows[key] = {"key": key, "origin": "custom", "auto": None, "text": format_note(text),
                     "edited": False, "hidden": key in hidden, "section": section}
    # The sections always follow each other in the same order; the saved order counts inside a section.
    rank = {section: n for n, section in enumerate(NOTE_SECTIONS)}
    default = sorted(rows, key=lambda key: rank[rows[key]["section"]])
    order = [k for k in dict.fromkeys(_strings(saved.get("order"))) if k in rows]
    if not order:
        return [rows[k] for k in default]
    for n, key in enumerate(default):          # new keys go right after the note they normally follow
        if key not in order:
            before = next((k for k in reversed(default[:n]) if k in order), None)
            order.insert(order.index(before) + 1 if before else 0, key)
    order.sort(key=lambda key: rank[rows[key]["section"]])
    return [rows[k] for k in order]


def series_names(release):
    """Generated (title, release name) of a season pack."""
    names = [f.cfg.get("name") or f.d.name for f in release.films]
    first = names[0]
    m = re.search(r"(?i)(?<![a-z0-9])S(\d{1,2})(?:E\d|(?![a-z0-9]))", first) or re.search(r"(?i)(?<!\d)(\d{1,2})x\d{2,3}(?!\d)", first)
    season = "S%02d" % (int(m.group(1)) if m else 1)
    titles = {re.sub(r"\s*\(\d{4}\)\s*$", "", f.cfg.get("title") or "").strip() for f in release.films}
    title = titles.pop() if len(titles) == 1 else ""
    years = {y for text in [f.cfg.get("title") or "" for f in release.films] for y in re.findall(r"\((\d{4})\)\s*$", text)}
    head = re.split(r"(?i)\.?(?<![a-z0-9])(?:S\d{1,2}(?:E\d|(?![a-z0-9]))|\d{1,2}x\d{2,3}(?!\d)|e\d{1,3}(?!\d)"
                    r"|ep(?:isode)?[ ._-]*\d|\d{3,4}[pi](?![a-z0-9]))", first)[0]
    m = re.match(r"^(.*?)\.((?:19|20)\d\d)$", head)
    if m:
        head = m.group(1)
        years.add(m.group(2))
    if not title:
        title = head.replace(".", " ").strip()
    if not title:                              # ep1.mkv, ep2.mkv: the folder of the sources has the title
        title = _parent_name(release.films[0].cfg.get("source"))
    title = re.sub(r"(?i)[\s._-]+S\d{1,2}$", "", title)
    year = years.pop() if len(years) == 1 else ""
    if re.search(r"(?i)(?<![a-z0-9])S\d{1,2}E\d", first):
        name = _as_season(first)
    else:
        name = ".".join(x for x in (re.sub(r"[^\w]+", ".", title).strip("."), year, season,
                                    resolution_tail(first).replace(" ", ".")) if x)
    return " ".join(x for x in (title, season, "(%s)" % year if year else "") if x), name


def build_model(release):
    """The merged model: what `film describe --json` shows and `--save` accepts."""
    desc = release.desc
    sources = [r for r in desc.get("sources") or [] if isinstance(r, dict)
               and not (r.get("origin") == "compare" and is_own_file(release, r.get("name") or ""))]
    comps = merge_rows(desc.get("comps"), auto_comps(release), COMP_FIELDS)
    for row in comps:
        row["title"] = _old_encode_title(row["title"])
    model = {"sources": merge_rows(sources, auto_sources(release), SOURCE_FIELDS),
             "comps": comps,
             "notes": merge_notes(desc.get("notes"), auto_notes(release)), "series": None}
    if release.series:
        saved = desc.get("series") if isinstance(desc.get("series"), dict) else {}
        title, name = series_names(release)
        model["series"] = {"dirs": [str(f.d) for f in release.films], "auto": {"title": title, "name": name},
                           "title": str(saved.get("title") or title), "name": str(saved.get("name") or name),
                           "edited": [k for k in ("title", "name") if saved.get(k)]}
    return model


def shown(model):
    """(sources, comps, notes) that go into the text: not hidden, complete, without leftover placeholders."""
    return ([r for r in model["sources"] if not r["hidden"] and r["name"] and not any(is_placeholder(r[f]) for f in SOURCE_FIELDS)],
            [r for r in model["comps"] if not r["hidden"] and r["url"] and r["title"] and not any(is_placeholder(r[f]) for f in COMP_FIELDS)],
            [r for r in model["notes"] if not r["hidden"] and r["text"] and not is_placeholder(r["text"])])


def text_parts(release, model):
    """(head, logs, dovi): the parts of the text that the form does not change."""
    first = release.films[0]
    head = film_head(first.cfg, first.d, first.facts)
    if release.series:
        m = re.match(r"^(.*?)\s*(?:\((\d{4})\))?$", model["series"]["title"])
        rates = sorted({int(f.facts["kbps"]) for f in release.films if f.facts["kbps"]})
        head.update(title=m.group(1), year=m.group(2) or "", basename_no_ext=model["series"]["name"],
                    tail=resolution_tail(model["series"]["name"]),
                    video_bitrate="-".join(str(x) for x in dict.fromkeys((rates[0], rates[-1]))) if rates else "")
    logs = [(f.facts["codec"], f.episode, f.facts["log"]) for f in release.films if f.facts["log"]]
    dovi = [(f.episode, f.facts["dovi"]) for f in release.films if f.facts.get("dovi")]
    return head, logs, dovi


def build_text(release, model):
    head, logs, dovi = text_parts(release, model)
    sources, comps, notes = shown(model)
    grouped = {section: [r["text"] for r in notes if r.get("section") == section] for section in NOTE_SECTIONS}
    return render_description(load_template(), head, sources, comps, grouped, logs, dovi=dovi)


# ---------------------------------------------------------------- current text against the film
def text_hash(text):
    return hashlib.sha1(text.encode("utf-8")).hexdigest()


def film_edited(film, text):
    """True when descriere.txt is not what the engine generated. Films from before text_hash: when it is not
    exactly today's build."""
    if film.text is None:
        return False
    saved = _saved(film.cfg).get("text_hash")
    return text_hash(film.text) != saved if saved else film.text != text


def edited_by_hand(release, text):
    return any(film_edited(film, text) for film in release.films)


def stale_changes(release):
    """Numbers in the current text that no longer match the encode: [{what, episode, old, new}]."""
    text = release.main.text
    if not text:
        return []
    parsed = parse_description(text)
    several = len(parsed["logs"]) > 1 or any(b["episode"] for b in parsed["logs"])
    out = []

    def change(what, film, old, new):
        out.append({"what": what, "episode": film.episode, "old": old, "new": new})

    if not several and not release.series:
        film = release.main
        rate = str(int(float(film.facts["kbps"]) + 0.5)) if film.facts["kbps"] else ""
        if parsed["bitrate"] and rate and film.facts["log_live"] and parsed["bitrate"] != rate:
            change("bitrate", film, parsed["bitrate"] + " kbps", rate + " kbps")
    for film in release.films if several and release.series else [release.main]:
        number = film.episode or episode_number(film.cfg.get("name") or film.d.name)
        block = next((b for b in parsed["logs"] if b["episode"] == (number if several else None)), None)
        if block and film.facts["log_live"]:
            old, new = _summary_line(block["lines"]), _summary_line(film.facts["log"])
            if old and new and old != new:
                change("log", film, old, new)
        for note in parsed["notes"]:
            m = VIDEO_SHARE_NOTE.match(note["text"])
            share = film.facts.get("video_percent")
            if m and m.group(1) == (str(number) if several else None) and share is not None \
                    and int(m.group(2)) != share:
                change("video bitrate", film, m.group(2) + "%", "%d%%" % share)
    return out


_TITLE_WORDS = {"source", "encode", "my encode", "source baked", "source (baked)", "baked source"}


def description_warnings(release, model):
    out = []

    def warn(code, message, section="", row_id="", suggestion=""):
        out.append({"code": code, "message": message, "section": section, "id": row_id, "suggestion": suggestion})

    for value in release.missing:
        warn("series_missing", "Episode folder not found: %s" % value, "series")
    text = release.main.text or ""
    leftovers = [n for n, line in enumerate(text.split("\n"), 1) if is_placeholder(line)]
    if leftovers:
        warn("placeholder", "descriere.txt still has placeholder text on line %s" % ", ".join(map(str, leftovers)), "text")
    if not release.series and text and len(parse_description(text)["logs"]) > 1:
        warn("series_text", "descriere.txt covers several episodes; open them together as a series", "text")

    sources = [r for r in model["sources"] if not r["hidden"]]
    for row in sources:
        if any(is_placeholder(row[f]) for f in SOURCE_FIELDS):
            warn("placeholder", "Placeholder left in source %s" % (row["name"] or row["id"]), "sources", row["id"])
        elif not row["name"]:
            warn("source_no_name", "A source has no name and is left out", "sources", row["id"])
        elif not row["credit"] and not is_own_release(row["name"]):
            warn("source_no_credit", "No credit for %s" % row["name"], "sources", row["id"], release_credit(row["name"]))
        if re.search(r"[\\/]", row["name"]):
            warn("source_path", "The source name is a file path: %s" % row["name"], "sources", row["id"], release_name(row["name"]))

    comps = [r for r in model["comps"] if not r["hidden"]]
    if not comps:
        warn("link_missing", "No comparison link", "comps")
    lists = [compare_releases(f.cfg, f.d) for f in release.films]
    labels = {x[key].casefold() for found in lists if found for x in found[1] for key in ("label", "name")}
    labels |= {release_group(x["name"]).casefold() for found in lists if found for x in found[1]}
    labels |= {x.casefold() for f in release.films for found, _baked in link_meta(f.cfg).values() for x in found}
    labels |= {re.sub(r"\s*\(.*?\)$", "", x) for x in labels}
    labels |= {name_group(f.cfg.get("name") or f.d.name)[0].casefold() for f in release.films}
    urls = {}
    for row in comps:
        if any(is_placeholder(row[f]) for f in COMP_FIELDS):
            warn("placeholder", "Placeholder left in comparison %s" % row["title"], "comps", row["id"])
            continue
        if not row["title"]:
            warn("comp_no_title", "A comparison has no title and is left out", "comps", row["id"])
        if not row["url"]:
            warn("link_missing", "No link for %s" % (row["title"] or "a comparison"), "comps", row["id"])
        elif row["url"].rstrip("/") in urls:
            warn("link_duplicate", "%s has the same link as %s" % (row["title"], urls[row["url"].rstrip("/")]), "comps", row["id"])
        else:
            urls[row["url"].rstrip("/")] = row["title"]
        if is_proof_row(row["id"]):
            continue
        words = re.split(r"\s+vs\.?\s+", re.sub(r"(?i)\s+Episode \d+$", "", row["title"]), flags=re.I)
        unknown = [w for w in words if w and w.casefold() not in _TITLE_WORDS | labels]
        if unknown and any(found is not None for found in lists):
            warn("comp_label_unknown", "%s is not in the comparison list" % ", ".join(unknown), "comps", row["id"])
    titles = [r["title"] for r in comps if r["url"]]
    for row in comps:
        if row["url"] and row["origin"] == "auto" and "title" not in row["edited"] and titles.count(row["title"]) > 1:
            warn("comp_title_repeated", "Two links have the title %s; rename or hide one" % row["title"], "comps", row["id"])

    if any(f.facts["source_unmeasured"] for f in release.films):
        warn("source_bitrate_unknown", "The bitrate of the source video was not measured on the whole file, so its note is "
             "left out. Build charts (film plot) measures it", "notes")
    edited_auto = (release.desc.get("notes") or {}).get("edited_auto") if isinstance(release.desc.get("notes"), dict) else None
    visible_sources = shown(model)[0]
    visible = len(visible_sources)
    for row in model["notes"]:
        if row["hidden"]:
            continue
        if is_placeholder(row["text"]):
            warn("placeholder", "Placeholder left in note: %s" % row["text"], "notes", row["key"])
        was = (edited_auto or {}).get(row["key"])
        if row["edited"] and was and was != row["auto"]:
            warn("note_outdated", "The film changed since this note was edited; generated now: %s" % (row["auto"] or "nothing"),
                 "notes", row["key"])
        for number in re.findall(r"(?i)\bsource (\d+)\b", row["text"]):
            if int(number) > visible:
                warn("note_source_number", "A note mentions Source %s, but there are %d sources" % (number, visible), "notes", row["key"])
        for code, message in note_style_warnings(row["text"], visible_sources):
            warn(code, message, "notes", row["key"])
    return out


# ---------------------------------------------------------------- memory: what other films used
def description_memory(release):
    """Names, provides texts, credits and own notes from the other films: most used first, then most recent."""
    found = {"names": {}, "provides": {}, "credits": {}, "notes": {}}

    def add(kind, value, when, **extra):
        value = " ".join(str(value or "").split())
        if not value or is_placeholder(value) or (kind == "names" and is_own_release(value)) \
                or (kind == "credits" and is_own_release("-" + value)):
            return
        item = found[kind].setdefault(value.casefold(), {"value": value, "count": 0, "last": 0})
        item["count"] += 1
        if when >= item["last"]:
            item.update(value=value, last=when, **extra)

    here = {f.d for f in release.films}
    folders = sorted(paths.WORKROOT.glob("*/film.json")) if paths.WORKROOT.is_dir() else []
    seen = set()
    for path in folders:
        d = path.parent.resolve()
        if d in here:
            continue
        try:
            cfg = read_film(d)
            when = path.stat().st_mtime
        except (OSError, ValueError):
            continue
        desc, text = _saved(cfg), _read_text(d / "descriere.txt")
        if desc.get("sources") or desc.get("comps") or desc.get("notes"):
            mark = json.dumps([desc.get("sources"), desc.get("notes")], sort_keys=True)
            rows = [r for r in desc.get("sources") or [] if isinstance(r, dict) and not r.get("hidden")]
            names = [r for r in rows if r.get("origin") == "user"]
            notes = _strings((desc.get("notes") or {}).get("custom")) if isinstance(desc.get("notes"), dict) else []
        elif text:
            mark = text
            parsed = parse_description(text)
            generated = {_name_key(release_name(cfg.get("source")))}
            generated |= {_name_key(x["name"]) for x in compared_releases(cfg, d)}
            rows = [r for r in parsed["sources"] if not is_placeholder(r["name"])]
            names = [r for r in rows if _name_key(r["name"]) not in generated]
            notes = [n["text"] for n in parsed["notes"] if not note_key(n["text"])]
            when = (d / "descriere.txt").stat().st_mtime
        else:
            continue
        if mark in seen:                       # the episodes of a series share one description
            continue
        seen.add(mark)
        for row in names:
            name = str(row.get("name") or "")
            add("names", release_name(name) if re.search(r"[\\/]", name) else name, when, provides=row.get("provides") or "",
                credit="" if is_placeholder(row.get("credit")) else row.get("credit") or "")
        for row in rows:
            add("provides", row.get("provides"), when)
            for credit in str(row.get("credit") or "").split(","):
                add("credits", credit, when)
        for note in notes:
            add("notes", note, when)
    out = {}
    for kind, items in found.items():
        rows = sorted(items.values(), key=lambda x: (-x["count"], -x["last"]))[:MEMORY_LIMIT]
        out[kind] = [dict(x, last=time.strftime("%Y-%m-%d", time.localtime(x["last"]))) for x in rows]
    known = {x["value"].casefold() for x in out["credits"]}
    out["credits"] += [{"value": name, "count": 0, "last": ""} for name in template_credits(load_template())
                       if name.casefold() not in known]
    return out


# ---------------------------------------------------------------- saving rows
def _clean(row, name, what):
    """A text field of a row: one line without a leftover placeholder; None when the row does not have it."""
    value = row.get(name)
    if value is None:
        return None
    if not isinstance(value, str):
        die("%s: %s must be text" % (what, name))
    value = " ".join(value.split())
    if name == "url" and value and not is_placeholder(value) and not re.fullmatch(r"https?://[^\s\[\]]+", value):
        die("%s: not a link: %s" % (what, value))
    return "" if is_placeholder(value) else value


def _payload_rows(payload, name):
    rows = payload.get(name)
    if rows is None:
        return None
    if not isinstance(rows, list) or not all(isinstance(r, dict) for r in rows):
        die("%s must be a list of rows" % name)
    return rows


def _stored_row(row):
    out = {"id": row["id"], "origin": row["origin"]}
    out.update({k: v for k, v in row.items() if k not in ("id", "origin", "auto", "edited", "hidden")})
    if row["edited"]:
        out["edited"] = row["edited"]
    if row["hidden"]:
        out["hidden"] = True
    return out


def save_rows(rows, current, fields, what):
    """Rows from the app -> rows for film.json.

    A field differs from the generated value -> edited. The `auto` that came with the row tells an edit from
    a value that was generated when the app read it and has changed since. A generated row that is missing from
    the list stays as it was (use hidden to leave it out); a user row that is missing was deleted."""
    by_id = {row["id"]: row for row in current}
    out, used = [], set()
    for row in rows:
        row_id = str(row.get("id") or "")
        if row_id and row_id in used:
            die("%s: the id %s appears twice" % (what, row_id))
        base = by_id.get(row_id)
        given = {f: _clean(row, f, what) for f in fields}
        sent = row.get("auto") if isinstance(row.get("auto"), dict) else {}
        hidden = row.get("hidden", base["hidden"] if base else False)
        if not isinstance(hidden, bool):
            die("%s: hidden must be true or false" % what)
        if base and base["origin"] != "user":
            values, edited = {}, []
            for f in fields:
                auto = base["auto"][f] if base["auto"] else None
                value = base[f] if given[f] is None or is_placeholder(row.get(f)) else given[f]
                if auto is not None and given[f] is not None and f in sent and sent[f] == value and f not in base["edited"]:
                    value = auto
                values[f] = value
                if value != auto and (auto is not None or f in base["edited"] or value != base[f]):
                    edited.append(f)
            new = {"id": row_id, "origin": base["origin"], **values, "edited": edited}
        else:
            values = {f: given[f] if given[f] is not None else (base or {}).get(f, "") for f in fields}
            if not any(values.values()):
                continue
            if not base and row_id and sent and all(sent.get(f) == values[f] for f in fields):
                continue                       # a generated row that no longer exists and was not edited
            if not base:
                taken = {n for x in [*by_id, *used, *(str(r.get("id") or "") for r in rows)]
                         for n in re.findall(r"^user-(\d+)$", x)}
                if not re.fullmatch(r"user-\d+", row_id):
                    row_id = "user-%d" % (max(map(int, taken), default=0) + 1)
            new = {"id": row_id, "origin": "user", **values, "edited": []}
        used.add(row_id)
        out.append(_stored_row(dict(new, hidden=hidden)))
    out += [_stored_row(row) for row in current
            if row["id"] not in used and row["origin"] != "user" and (row["edited"] or row["hidden"])]
    return out


def save_notes(rows, current):
    """Same rules as save_rows. `edited_auto` keeps the generated text an edit was made on, to notice later
    that the film changed under it."""
    by_key = {row["key"]: row for row in current}
    out = {"custom": [], "custom_sections": [], "hidden": [], "edited": {}, "edited_auto": {}, "order": []}
    sent = set()
    for row in rows:
        key = str(row.get("key") or "")
        if key in sent:
            die("notes: the key %s appears twice" % key)
        if key:
            sent.add(key)
        base = by_key.get(key)
        if row.get("text") is not None and not isinstance(row["text"], str):
            die("notes: text must be text")
        text = " ".join((row.get("text") if row.get("text") is not None else (base or {}).get("text") or "").split())
        text = re.sub(r"^\[\*\]\s*", "", text)
        text = format_note(text)
        hidden = row.get("hidden", base["hidden"] if base else False)
        if not isinstance(hidden, bool):
            die("notes: hidden must be true or false")
        section = known_section(row.get("section") or "other")
        if not section:
            die("notes: section must be one of %s" % ", ".join(NOTE_SECTIONS))
        if base and base["origin"] == "auto":
            unchanged = text == base["auto"] or (row.get("auto") == text and not base["edited"])
            if not text or is_placeholder(text):
                hidden = hidden or not text
            elif not unchanged:
                out["edited"][key] = text
                was = (base.get("edited_auto") if base["edited"] and text == base["text"] else None) or base["auto"]
                if was:
                    out["edited_auto"][key] = was
        else:
            if not text or (key and not key.startswith("custom") and row.get("auto") == text):
                continue
            out["custom"].append(text)
            key = "custom-%d" % len(out["custom"])
            out["custom_sections"].append(section)
        if hidden:
            out["hidden"].append(key)
        if not hidden or key.startswith("custom-"):
            out["order"].append(key)           # a hidden generated note comes back at its usual place
    for row in current:                        # generated notes the app did not send stay as they were
        if row["origin"] == "auto" and row["key"] not in sent:
            if row["hidden"]:
                out["hidden"].append(row["key"])
            if row["edited"]:
                out["edited"][row["key"]] = row["text"]
                if row.get("edited_auto") or row["auto"]:
                    out["edited_auto"][row["key"]] = row.get("edited_auto") or row["auto"]
    # With no own rows the generated order is the section order. Own rows keep an explicit order so
    # the form can place them among generated rows inside a section.
    ref = [r["key"] for r in sorted((r for r in current if r["origin"] == "auto"), key=lambda r: NOTE_SECTIONS.index(r["section"]))]
    if not out["custom"] and out["order"] == [k for k in ref if k in out["order"]]:
        out["order"] = []
    if not out["custom_sections"]:
        out.pop("custom_sections", None)
    return {k: v for k, v in out.items() if v}


def apply_payload(release, payload):
    """Validate what the app sent and return the new saved model (without hash and facts)."""
    if isinstance(payload, dict) and isinstance(payload.get("model"), dict):
        payload = payload["model"]
    if not isinstance(payload, dict):
        die("the description must be a JSON object with sources, comps and notes")
    model = build_model(release)
    desc = {k: copy.deepcopy(v) for k, v in release.desc.items() if k in ("sources", "comps", "notes")}
    for name, fields in (("sources", SOURCE_FIELDS), ("comps", COMP_FIELDS)):
        rows = _payload_rows(payload, name)
        if rows is not None:
            desc[name] = save_rows(rows, model[name], fields, name)
    notes = _payload_rows(payload, "notes")
    if notes is not None:
        was = (release.desc.get("notes") or {}).get("edited_auto") if isinstance(release.desc.get("notes"), dict) else None
        generated = dict(auto_notes(release))
        ordered = {key: n for n, key in enumerate(generated)}
        current = sorted((dict(r, edited_auto=(was or {}).get(r["key"])) for r in model["notes"]),
                         key=lambda r: ordered.get(r["key"], len(ordered)))
        desc["notes"] = save_notes(notes, current)
    if release.series:
        sent = payload.get("series") if isinstance(payload.get("series"), dict) else {}
        auto = model["series"]["auto"]
        desc["series"] = {"dirs": []}
        for key in ("title", "name"):
            value = _clean(sent, key, "series")
            value = model["series"][key] if value is None else value
            if key == "name":
                value = re.sub(r"[^\w.@+-]+", ".", value).strip(".")
            if value and value != auto[key]:
                desc["series"][key] = value
    return {k: v for k, v in desc.items() if v}


# ---------------------------------------------------------------- writing
def _dir_names(release, film):
    return [f.d.name if f.d.parent == film.d.parent else str(f.d) for f in release.films]


def write_description(release, text, generated=None, model=None):
    """Write descriere.txt (and descriere.prev.txt when the text changed) and the model in every film of the release.

    generated: the generated text when `text` was typed by hand. Returns True when an old text was replaced."""
    if model is None and release.series:       # every episode carries the shared model
        model = {k: v for k, v in release.desc.items() if k in ("sources", "comps", "notes", "series")}
    replaced = False
    for film in release.films:
        out = film.d / "descriere.txt"
        if film.text is not None and film.text != text:
            shutil.copyfile(out, film.d / "descriere.prev.txt")
            replaced = True
        if film.text != text:
            atomic_write_text(out, text, newline="\n")

        def change(cfg, film=film):
            desc = dict(_saved(cfg)) if model is None else dict(model)
            if release.series:
                desc["series"] = dict(desc.get("series") or {}, dirs=_dir_names(release, film))
            elif model is not None:
                desc.pop("series", None)
            desc.pop("facts", None)
            if film.facts["keep"]:
                desc["facts"] = film.facts["keep"]
            desc["text_hash"] = text_hash(text if generated is None else generated)
            if desc == cfg.get("description"):
                return False
            cfg["description"] = desc
            return True
        film.cfg = update_film(film.d, change)
        film.text = text
    release.desc = copy.deepcopy(_saved(release.main.cfg))
    return replaced


def leave_series(d):
    """A film that gets its own description leaves the list of the other episodes."""
    cfg = read_film(d)
    series = _saved(cfg).get("series")
    for value in series.get("dirs") or [] if isinstance(series, dict) else []:
        other = _find_dir(value, d)
        if other is None or other == d:
            continue

        def change(cfg, other=other):
            mine = _saved(cfg).get("series")
            if not isinstance(mine, dict):
                return False
            mine["dirs"] = [x for x in mine.get("dirs") or [] if _find_dir(x, other) != d]
            if len(mine["dirs"]) < 2:
                del cfg["description"]["series"]
            return True
        update_film(other, change)


def refresh_description(d):
    """After a mux and its plots: rebuild descriere.txt, unless the user edited it by hand. Prints one line, uploads nothing."""
    release = load_release(str(d))
    model = build_model(release)
    text = build_text(release, model)
    if edited_by_hand(release, text):
        print("description: edited by hand, left as it is (film describe --json shows what changed)")
        return False
    if release.series:
        write_description(release, text)
    else:
        saved = apply_payload(release, {"notes": model["notes"]})
        write_description(release, text, model={k: v for k, v in saved.items() if k in ("sources", "comps", "notes") and v})
    print("description: %s" % (release.main.d / "descriere.txt"))
    return True


# ---------------------------------------------------------------- import
def import_payload(release, text):
    """(rows for apply_payload, report) from an existing description. Placeholder rows are dropped, so the
    generated value takes their place."""
    parsed = parse_description(text)
    model = build_model(Release(films=release.films, main=release.main, series=release.series,
                                desc={k: v for k, v in release.desc.items() if k == "series"}))
    report = {"unparsed": parsed["unparsed"], "placeholders": [], "refreshed": []}

    def leftover(row):
        report["placeholders"].append({"line": row["line"], "text": row["raw"]})

    def fields(row, names):
        return {f: row[f] for f in names if not is_placeholder(row[f])}

    # sources: by name; the first row is the remux even when its name was typed differently
    autos = {r["id"]: r for r in model["sources"]}
    matched = {}
    for row in parsed["sources"]:
        hit = next((i for i, a in autos.items() if i not in matched.values() and _name_key(a["name"]) == _name_key(row["name"])), None)
        if hit:
            matched[row["line"]] = hit
    first = parsed["sources"][0] if parsed["sources"] else None
    if first and first["line"] not in matched and "remux" in autos and "remux" not in matched.values() \
            and (is_placeholder(first["name"]) or "video" in first["provides"].lower()):
        matched[first["line"]] = "remux"
    sources, dropped = [], False
    for row in parsed["sources"]:
        if any(is_placeholder(row[f]) for f in SOURCE_FIELDS):
            leftover(row)
        row_id = matched.get(row["line"])
        if row_id:
            sources.append({"id": row_id, **fields(row, SOURCE_FIELDS)})
        elif is_placeholder(row["name"]):
            dropped = True
        elif is_own_file(release, row["name"]):
            continue                           # listed by an older version; never a source
        else:
            given = fields(row, SOURCE_FIELDS)
            sources.append(dict(given, credit=given.get("credit", release_credit(row["name"]))))
    if not dropped:
        sources += [{"id": i, "hidden": True} for i in autos if i not in matched.values()]

    # comparisons: by link, by title, then by position
    autos = {r["id"]: r for r in model["comps"]}
    matched, dropped = {}, False
    # a proof of plots that were replaced since is not taken over
    parsed["comps"] += [row for row in parsed["proofs"] if any(a["url"] == row["url"] for i, a in autos.items() if is_proof_row(i))]
    for test in (lambda a, r: a["url"] and a["url"] == r["url"], lambda a, r: a["title"] == r["title"]):
        for n, row in enumerate(parsed["comps"]):
            hit = next((i for i, a in autos.items() if n not in matched and i not in matched.values() and test(a, row)), None)
            if hit:
                matched[n] = hit
    ids = [i for i in autos if not is_proof_row(i)]
    for n in range(len(parsed["comps"])):
        if n not in matched and n < len(ids) and ids[n] not in matched.values():
            matched[n] = ids[n]
    comps = []
    for n, row in enumerate(parsed["comps"]):
        if any(is_placeholder(row[f]) for f in COMP_FIELDS):
            leftover(row)
            dropped = True
        given = fields(row, COMP_FIELDS)
        if n in matched:
            comps.append({"id": matched[n], **given})
        elif given.get("url"):
            comps.append(given)
    if not dropped:
        comps += [{"id": i, "hidden": True} for i in ids if i not in matched.values()]

    # notes: generated ones by their wording, the rest are the user's
    autos = {r["key"]: r for r in model["notes"]}
    notes, seen = [], set()
    for row in parsed["notes"]:
        key = note_key(row["text"])
        if key == "size" and release.series and len(release.films) == 1:
            key = "size-e%02d" % release.films[0].episode
        if is_placeholder(row["text"]):
            report["placeholders"].append({"line": row["line"], "text": row["text"]})
        elif key in autos and key not in seen:
            seen.add(key)
            given = {"key": key, "text": row["text"]}
            if SIZE_NOTE.match(row["text"]) and autos[key]["auto"] is not None:   # a measured number follows the film
                if row["text"].rstrip(".") != autos[key]["auto"].rstrip("."):
                    report["refreshed"].append({"what": "size", "old": row["text"], "new": autos[key]["auto"]})
                given["text"] = autos[key]["auto"]
            elif VIDEO_SHARE_NOTE.match(row["text"]):   # a measured number follows the film
                if row["text"].rstrip(".") != autos[key]["auto"].rstrip("."):
                    report["refreshed"].append({"what": "video bitrate", "old": row["text"], "new": autos[key]["auto"]})
                given["text"] = autos[key]["auto"]
            notes.append(given)
        elif key and key.startswith("size") and SIZE_NOTE.match(row["text"]):
            continue                           # old whole-file note, replaced by the source-video bitrate note
        else:
            notes.append({"text": row["text"],
                          "section": row.get("section") or infer_note_section(row["text"])})
    notes += [{"key": k, "hidden": True} for k in autos if k not in seen]
    report["counts"] = {"sources": len(parsed["sources"]), "comps": len(parsed["comps"]),
                        "notes": len(parsed["notes"]), "logs": len(parsed["logs"])}
    return {"sources": sources, "comps": comps, "notes": notes}, report


def _normal_lines(text):
    """Lines without the differences a rebuild may make: blank lines, trailing spaces, a missing [*]."""
    return [re.sub(r"^\[\*\]\s*", "", line.strip()) for line in text.split("\n") if line.strip()]


def import_description(release):
    """Replace the release's model with the one read from descriere.txt (in memory). Returns the report."""
    text = release.main.text
    if text is None:
        die("no descriere.txt in %s" % release.main.d)
    payload, report = import_payload(release, text)
    release.desc = {k: v for k, v in release.desc.items() if k in ("series", "facts", "text_hash")}
    release.desc.update(apply_payload(release, payload))
    rebuilt = build_text(release, build_model(release))
    report["differences"] = [line for line in difflib.unified_diff(_normal_lines(text), _normal_lines(rebuilt), lineterm="", n=0)
                             if not line.startswith(("---", "+++", "@@"))]
    return report


# ---------------------------------------------------------------- commands
def describe_json(release, report=None):
    model = build_model(release)
    text = build_text(release, model)
    changes = stale_changes(release)
    out = {
        "schema": 1, "dir": str(release.main.d), "name": release.main.cfg.get("name") or release.main.d.name,
        "has_model": any(release.desc.get(k) for k in ("sources", "comps", "notes")),
        "films": [{"dir": str(f.d), "name": f.cfg.get("name") or f.d.name, "episode": f.episode,
                   "bitrate": int(f.facts["kbps"]) if f.facts["kbps"] else None,
                   "size_percent": f.facts["size"]["percent"] if f.facts["size"] else None,
                   "final": f.facts["final"], "source_online": f.facts["source_online"],
                   "log": bool(f.facts["log"])} for f in release.films],
        "model": model, "text": text, "current": release.main.text,
        "frame": description_frame(load_template(), *text_parts(release, model)), "proofs": [],
        "proof_links": proof_lines(release),      # rows of the model; before 0.13.5 the app added `proofs` below them
        "edited_by_hand": edited_by_hand(release, text), "stale": bool(changes), "changes": changes,
        "warnings": description_warnings(release, model), "memory": description_memory(release),
        "plots_to_upload": [dict({"dir": str(f.d)}, **x) for f in release.films for x in plots_to_upload(f.cfg, f.d)],
    }
    if report is not None:
        out["import"] = report
    return out


def _argument_text(value):
    """The value itself, or the content of the file for @file."""
    if not value.startswith("@"):
        return value
    text = _read_text(Path(value[1:]))
    if text is None:
        die("can't read %s" % value[1:])
    return text


def upload_plots(release):
    """Upload the plots without a link and put the new links in descriere.txt, unless the user edited it or its numbers
    wait for an update. Returns the problems."""
    text = build_text(release, build_model(release))
    follows = release.main.text is not None and not edited_by_hand(release, text) and not stale_changes(release)
    errors = upload_proofs(release)
    if follows:
        write_description(release, build_text(release, build_model(release)))
    return errors


def cmd_describe(a):
    if a.raw is not None and (a.save is not None or a.import_):
        die("--raw can't be combined with --save or --import")
    if a.series and a.no_series:
        die("--series and --no-series exclude each other")
    if a.upload_plots and (a.raw is not None or a.save is not None or a.import_):
        die("--upload-plots can't be combined with --raw, --save or --import")
    release = load_release(a.dir, series=a.series, single=a.no_series)
    upload_errors = upload_plots(release) if a.upload_plots else []
    report = import_description(release) if a.import_ else None
    if a.raw is not None:
        text = _argument_text(a.raw).replace("\r\n", "\n")
        if not text.strip():
            die("the description is empty")
        generated = build_text(release, build_model(release))
        if a.no_series:
            leave_series(release.main.d)
        write_description(release, text if text.endswith("\n") else text + "\n", generated=generated)
    elif a.save is not None:
        if a.save == "" and not a.import_:
            die("--save wants JSON or @file (without a value only together with --import)")
        if a.save == "" and report["unparsed"]:
            die("lines the model can't hold: %s. Save rows with --save @file, or keep the text with --raw"
                % "; ".join("%d: %s" % (x["line"], x["text"]) for x in report["unparsed"]))
        if a.save:
            try:
                payload = json.loads(_argument_text(a.save))
            except ValueError as exc:
                die("--save: not valid JSON: %s" % exc)
            release.desc.update(apply_payload(release, payload))
        model = {k: v for k, v in release.desc.items() if k in ("sources", "comps", "notes", "series") and v}
        text = build_text(release, build_model(release))
        if a.no_series:
            leave_series(release.main.d)
        write_description(release, text, model=model)
    if a.json:
        answer = describe_json(release, report)
        if a.upload_plots:
            answer["proof_upload_errors"] = upload_errors
        print(json.dumps(answer, ensure_ascii=False, indent=1))
    elif a.upload_plots:
        for line in proof_lines(release):
            print(line)
        if upload_errors:
            die("plots not uploaded: %s. The same command goes on from there" % "; ".join(upload_errors))
    elif a.raw is not None or a.save is not None:
        for film in release.films:
            print("description: %s" % (film.d / "descriere.txt"))
    else:
        print(build_text(release, build_model(release)), end="")
        for x in (report or {}).get("unparsed", []):
            print("not understood, line %d: %s" % (x["line"], x["text"]))


def cmd_descriere(a):
    """Build descriere.txt from the model (film descriere). Exit code 4: hand-edited text and no --force."""
    release = load_release(a.dir)
    model = build_model(release)
    text = build_text(release, model)
    if edited_by_hand(release, text) and not a.force:
        die("descriere.txt was edited by hand and stays as it is; --force replaces it "
            "(film describe --import reads it into the model)", 4)
    plots = hdr_plots(release.main.cfg, release.main.d)
    model = build_model(release)
    text = build_text(release, model)
    if release.series:
        changed = write_description(release, text)
    else:
        saved = apply_payload(release, {"notes": model["notes"]})
        changed = write_description(release, text, model={k: v for k, v in saved.items() if k in ("sources", "comps", "notes") and v})
    if changed:
        print("old description kept in descriere.prev.txt")
    print("description: %s (%d lines)" % (release.main.d / "descriere.txt", text.count("\n") + 1))
    for warning in description_warnings(release, model):
        print("  check: %s" % warning["message"])
    for x in plots:
        print("plot: %s (%d KB)" % (x, x.stat().st_size // 1024))
    _say_upload(release.main.cfg, release.main.d)


def _say_upload(cfg, d):
    if plots_to_upload(cfg, d):
        print("not on slow.pics yet; film describe --upload-plots uploads them and adds their links to the description")


def cmd_plot(a):
    """film plot: the bitrate of source and encode, and the charts of Dolby Vision and HDR10+ where there are any."""
    try:
        import PIL  # noqa: F401
    except ImportError:         # Pillow comes with VSView, in the VapourSynth Python
        if Path(sys.executable).resolve() != Path(paths.VSPY).resolve() and paths.VSPY.is_file():
            sys.exit(subprocess.run([str(paths.VSPY), str(paths.ENTRY)] + sys.argv[1:]).returncode)
    cfg, d = load_film(a.dir)
    source = getattr(a, "source", True)
    out = bitrate_plots(cfg, d, source)
    video = cfg.get("video") or {}
    if video.get("dv") or video.get("hdr") or video.get("hdr10plus"):
        out += hdr_plots(cfg, d, source=source)
    for x in out:
        print("plot: %s (%d KB)" % (x, x.stat().st_size // 1024 if x.is_file() else 0))
    _say_upload(cfg, d)
    if (d / "descriere.txt").is_file():
        refresh_description(d)          # the measured source bitrate is in it
