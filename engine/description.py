"""descriere.txt as text: facts of an encode, generated notes, the BBCode template and the parser.

The editable model, its commands and the files are in ``engine.describe``."""
from __future__ import annotations

import re
from pathlib import Path

from . import paths
from .core import _read_json
from .probe import source_video_kbps
from .vpy import bake_method
from .encoder import x265_stats
from .hdr import dovi_summary
from .charts import source_packet_kbps
from .proofs import is_proof_title

_FMT_OUT = {"ddp": "DD+", "flac": "FLAC", "aac": "AAC"}
_BBCode_TAG = re.compile(r"(\[[^\[\]\n]*\])")


def _plain_parts(text):
    """Split BBCode tags from the text; formatting never touches the tags."""
    return _BBCode_TAG.split(str(text or ""))


def format_note(text):
    """Normalize a release note without changing its meaning.

    Collapses spacing, removes spaces before punctuation and repeated punctuation, capitalizes the first
    letter (and a lower-case start after a sentence end) and adds the final full stop. Idempotent; missing
    sentence boundaries inside a long note are not guessed (a warning points to them)."""
    parts = _plain_parts(text)
    for index, part in enumerate(parts):
        if part.startswith("["):
            continue
        part = re.sub(r"\s+", " ", part)
        part = re.sub(r"\s+([,.;:!?])", r"\1", part)
        part = re.sub(r"(?<!\.)\.\.(?!\.)", ".", part)
        part = re.sub(r",{2,}", ",", part)
        part = re.sub(r";{2,}", ";", part)
        part = re.sub(r"!{2,}", "!", part)
        part = re.sub(r"\?{2,}", "?", part)
        part = re.sub(r"([,;:])(?=[A-Za-z])", r"\1 ", part)
        part = re.sub(r"([.!?])(?=[A-Z][a-z])", r"\1 ", part)
        parts[index] = part
    text = "".join(parts).strip()
    if not text:
        return ""
    # The first letter outside a BBCode tag, and the first one after a sentence end.
    parts = _plain_parts(text)
    capitalized = False
    for index, part in enumerate(parts):
        if part.startswith("["):
            continue
        if not capitalized:
            m = re.search(r"[A-Za-z]", part)
            if m:
                part = part[:m.start()] + part[m.start()].upper() + part[m.end():]
                capitalized = True
        part = re.sub(r"([.!?]\s+)([a-z])(?![a-z]*\d)",
                      lambda m: m.group(1) + m.group(2).upper(), part)
        parts[index] = part
    text = "".join(parts).strip()
    visible = "".join(part for part in _plain_parts(text) if not part.startswith("[")).strip()
    if visible and re.search(r"[A-Za-z0-9)\"']$", visible):
        text += "."
    return text


def _note_clauses(text):
    """Clauses used to tie a `Source N` to the audio/subtitle/chapter words around it."""
    for sentence in re.split(r"(?<=[.!?])\s+", str(text or "")):
        for clause in re.split(r"[;,]", sentence):
            yield clause


def note_style_warnings(text, sources):
    """[(code, message)] for visible writing problems in one note.

    Long sentences usually mean two sentences were typed without the punctuation between them (the case a
    formatter cannot safely repair). A Source N used for audio, subtitles or chapters that its provides
    line does not list is probably a wrong attribution."""
    out = []
    text = str(text or "")
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        count = len(re.findall(r"\S+", sentence))
        if count > 25:
            out.append(("note_long_sentence", "Long sentence (%d words); check for missing punctuation" % count))
            break
    categories = (
        ("Audio", r"\b(?:audio|LPCM|FLAC|DTS(?:-HD)?|TrueHD|Atmos|E?-?AC-?3|DD\+?|AAC|Opus|commentary)\b"),
        ("Subtitles", r"\b(?:subtitles?|PGS|SRT|OCR(?:-ed)?)\b"),
        ("Chapters", r"\bchapters?\b"),
    )
    seen = set()
    for clause in _note_clauses(text):
        nums = [int(n) for n in re.findall(r"\bsource\s+(\d+)\b", clause, re.I)]
        if not nums:
            continue
        used = [name for name, pattern in categories if re.search(pattern, clause, re.I)]
        if not used or (len(used) > 1 and len(set(nums)) > 1):
            continue
        for number in nums:
            if number < 1 or number > len(sources):
                continue
            provides = str(sources[number - 1].get("provides") or "").strip()
            if not provides:
                continue
            for name in used:
                listed = {"Audio": r"\baudio\b", "Subtitles": r"\bsubtitles?\b", "Chapters": r"\bchapters?\b"}[name]
                if re.search(listed, provides, re.I):
                    continue
                message = "Source %d does not list %s (only: %s)" % (number, name.lower(), provides)
                if (number, name) not in seen:
                    seen.add((number, name))
                    out.append(("note_source_category", message))
    return out


def audio_note_groups(cfg):
    """Audio notes from the plan (engine != skip), grouped: [(key, "AUDIO 3,4 (COMMENTARY)", "stayed untouched (...)")]."""
    groups = []   # [class, comment, [track numbers]]
    n = 0   # audio track number in the final file (skip is not muxed, so it does not count)
    for a in cfg.get("audio") or []:
        eng = a.get("engine") or a.get("fmt") or ""
        if eng == "skip":
            continue
        n += 1
        added = a.get("added_from") if isinstance(a.get("added_from"), dict) else {}
        origin = str(added.get("name") or Path(str(added.get("file") or "")).stem or "").strip()
        if eng in ("", "manual"):
            if added:
                clause = "was added from another version (%s)" % (origin or "another file")
                groups.append([clause, bool(a.get("commentary")), [n]])
            continue
        src, lab, bits = a.get("src") or "?", a.get("label") or "", int(a.get("bits") or 0)
        br = int(a.get("bitrate") or 0)
        act = (a.get("action") or "").lower()
        comm = bool(a.get("commentary"))
        if eng == "flac":
            # cmd_audio dithers exactly when the source bit depth is above 16.
            # Never inspect the free-text action for "dither": both "with dither"
            # and "no dither"/"fara dither" contain it and would turn a 16-bit
            # source into "dithered ... from 16-bit".
            dithered = bits > 16
            if src.upper() == "FLAC":
                if dithered:
                    clause = "was dithered to 16-bit from %d-bit %s %s" % (bits, src, lab)
                elif bits == 16:
                    clause = "is unmodified from the Audio source"
                elif bits > 0:
                    clause = "was converted to FLAC %s 16-bit from %d-bit FLAC %s without dither" % (lab, bits, lab)
                else:
                    clause = "was converted to FLAC %s 16-bit from FLAC %s" % (lab, lab)
            else:
                clause = "was %sto FLAC %s 16-bit from %s %s" % (
                    "converted and dithered " if dithered else "converted ",
                    lab, src, lab,
                )
        elif eng == "copy":
            if "lossy" in act:
                clause = "stayed untouched (lossy source)"
            elif bits:
                clause = "stayed untouched (%d-bit %s %s)" % (bits, src, lab)
            else:
                clause = "stayed untouched (%s %s)" % (src, lab)
        else:
            tgt = _FMT_OUT.get(a.get("fmt") or eng, (a.get("fmt") or eng).upper())
            extra = " Atmos" if "atmos" in act else ""
            dm = "downmixed and " if a.get("downmix") else ""
            clause = "was %sconverted to %s %s%s at %d kb/s from %s %s" % (dm, tgt, lab, extra, br, src, lab)
        if added:
            tail = clause[4:] if clause.startswith("was ") else clause
            clause = "was added from another version (%s) and %s" % (origin or "another file", tail)
            groups.append([clause, comm, [n]])
            continue
        for g in groups:
            if g[0] == clause and g[1] == comm:
                g[2].append(n)
                break
        else:
            groups.append([clause, comm, [n]])
    out = []
    for clause, comm, nums in groups:
        who = "AUDIO " + ",".join(str(x) for x in nums) + (" (COMMENTARY)" if comm else "")
        verb = clause
        if len(nums) > 1 and verb.startswith("is "):
            verb = "are " + verb[3:]
        out.append(("audio-" + "-".join(str(x) for x in nums), who, verb))
    return out


def audio_note_lines(cfg):
    return ["%s %s." % (who, verb) for _key, who, verb in audio_note_groups(cfg)]


def description_log_lines(log_path):
    """Encoder stats for the description [code] block.

    Keep the frame/QP stats and the final summary. Drop the standalone
    ``x264 [INFO]: kb/s:...`` / x265 equivalent: the bitrate already appears in
    the encoded summary and the VIDEO BITRATE line of the description.
    """
    lines = []
    text = log_path.read_text(encoding="utf-8", errors="replace").replace("\r", "\n")
    for line in text.splitlines():
        if any(k in line for k in ("frame I:", "frame P:", "frame B:", "consecutive B-frames", "kb/s,", "encoded ", "frame=")):
            if "..." not in line[:12] and len(line) < 300:
                lines.append(line.rstrip())
    return lines



# ---------------------------------------------------------------- facts of one encode
SIZE_NOTE = re.compile(r"(?i)^(?:EPISODE (\d+) )?(encode size|video bitrate) is (\d+)% that of source\.?$")


def _file_size(path):
    try:
        return path.stat().st_size if path.is_file() else 0
    except OSError:
        return 0


def _summary_line(lines):
    """The "encoded N frames, ... kb/s" line, which identifies one encode."""
    return next((x.strip() for x in lines if x.strip().startswith("encoded ")), "")


def _tests_source(d):
    """(kb/s, "track" | "sample" | "") that the tests stored for the source video; sample is the rate of their scenes."""
    data = _read_json(Path(d) / "tests" / "crf_points.json")
    try:
        return (float(data.get("src_kbps") or 0), str(data.get("src_from") or "")) if isinstance(data, dict) else (0.0, "")
    except (TypeError, ValueError):
        return 0.0, ""


def _saved_source_kbps(saved, d):
    """source_video_kbps of saved facts. Facts from before source_video_from can hold the rate of the test scenes, which
    the tests rounded to a whole number."""
    kbps = saved.get("source_video_kbps")
    if not kbps or saved.get("source_video_from"):
        return kbps
    where = _tests_source(d)[1]
    return None if where == "sample" or (where != "track" and float(kbps).is_integer()) else kbps


def _source_kbps(cfg, d, online, saved):
    """(kb/s of the whole source video, "track" | "packets" | "note") or (None, None)."""
    if online:
        try:
            kbps = source_video_kbps(cfg.get("source"))
        except Exception:
            kbps = None
        if kbps:
            return kbps, "track"
    else:
        kbps = _saved_source_kbps(saved, d)
        if kbps:
            return kbps, saved.get("source_video_from") or "track"
    kbps, where = _tests_source(d)
    if kbps > 0 and where == "track":
        return kbps, "track"
    kbps = source_packet_kbps(cfg, d)
    return (kbps, "packets") if kbps else (None, None)

def film_facts(cfg, d, saved=None, text=""):
    """Bitrate, log lines and size of an encode, read from the files in the film folder.

    What cannot be read now (source on an offline drive, log deleted) comes from ``saved``, the
    ``description.facts`` of film.json, or from ``text``, the current descriere.txt, when that text is
    about the same encode. ``keep`` is what to store as facts for the next time."""
    saved = saved if isinstance(saved, dict) else {}
    if saved.get("source") != cfg.get("source"):
        saved = {k: v for k, v in saved.items() if k in ("log", "kbps")}
    codec = cfg.get("codec", "x265")
    stats = None
    for log in (d / "x265.log", d / "x264.log"):
        stats = x265_stats(log) if log.is_file() else None
        if stats:
            break
    kbps = (stats or {}).get("kbps")
    lines = []
    for log in (d / ("%s.log" % codec), d / "x265.log", d / "x264.log"):
        if log.is_file():
            lines = description_log_lines(log)
            if lines:
                break
    live = bool(lines)
    keep = {"source": cfg.get("source") or ""}

    old = parse_description(text) if text else None
    episode = episode_number(cfg.get("name") or d.name)
    block = None
    if old:
        block = next((b for b in old["logs"] if b["episode"] in (None, episode)), None)
    if not live:
        lines = list(saved.get("log") or (block or {}).get("lines") or [])
        if not kbps:
            m = re.search(r"([\d.]+) kb/s", _summary_line(lines))
            kbps = saved.get("kbps") or (float(m.group(1)) if m else None)
        if lines:
            keep["log"] = lines
        if kbps:
            keep["kbps"] = kbps

    final_bytes = _file_size(d / (str(cfg.get("name") or d.name) + ".mkv"))
    source = Path(cfg.get("source") or "")
    source_bytes = _file_size(source) if cfg.get("source") else 0
    online = bool(source_bytes)
    source_kbps, source_from = _source_kbps(cfg, d, online, saved) if kbps else (None, None)
    if not online:
        source_bytes = saved.get("source_bytes") or 0
        same_encode = block and _summary_line(block["lines"]) and _summary_line(block["lines"]) == _summary_line(lines)
        if same_encode and not source_bytes and not source_kbps:
            for note in old["notes"]:
                m = SIZE_NOTE.match(note["text"])
                if not m or int(m.group(3)) <= 0 or m.group(1) not in (None, str(episode)):
                    continue
                share = int(m.group(3)) / 100.0
                if m.group(2).lower() == "encode size" and final_bytes:
                    source_bytes = round(final_bytes / share)
                elif m.group(2).lower() == "video bitrate" and kbps:
                    source_kbps, source_from = round(kbps / share, 2), "note"
                break
    size = None
    if final_bytes and source_bytes:
        size = {"kind": "encode size", "percent": round(100.0 * final_bytes / source_bytes)}
    elif kbps and source_kbps:
        size = {"kind": "video bitrate", "percent": round(100.0 * kbps / source_kbps)}
    if source_bytes:
        keep["source_bytes"] = source_bytes
    video_percent = round(100.0 * kbps / source_kbps) if kbps and source_kbps else None
    if source_kbps:
        keep.update(source_video_kbps=source_kbps, source_video_from=source_from)
    dovi = None
    if codec == "x265" and (cfg.get("video") or {}).get("dv"):
        try:
            dovi = dovi_summary(cfg, d)
        except Exception:
            dovi = None
    return {"kbps": kbps, "log": lines, "log_live": live, "codec": codec, "size": size, "video_percent": video_percent,
            "source_unmeasured": bool(kbps) and not source_kbps and _tests_source(d)[1] == "sample",
            "source_online": online, "final": bool(final_bytes), "dovi": dovi,
            "keep": keep if len(keep) > 1 else {}}


def episode_number(name):
    for pattern in (r"S\d{1,2}E(\d{1,3})", r"(?<!\d)\d{1,2}x(\d{2,3})(?!\d)", r"(?<![a-z0-9])e(\d{1,3})(?!\d)",
                    r"(?<![a-z0-9])ep(?:isode)?[ ._-]*(\d{1,3})(?!\d)"):
        m = re.search(pattern, str(name), re.I)
        if m:
            return int(m.group(1))
    return None


# ---------------------------------------------------------------- generated notes
# The reading order of the notes: (section, label in the text, color). Keep in sync with app/src/lib/description.ts.
NOTE_TOPICS = (
    ("tools", "TOOLS", "#95a5a6"), ("video", "VIDEO", "#e74c3c"), ("audio", "AUDIO", "#1abc9c"),
    ("commentary", "COMMENTARY", "#3498db"), ("subtitles", "SUBS", "#f1c40f"), ("chapters", "CHAPTERS", "#9b59b6"),
    ("other", "OTHER", "#B4C0CC"),
)
# The reason of a repack is a note too, shown above everything else.
NOTE_SECTIONS = ("repack",) + tuple(section for section, _label, _color in NOTE_TOPICS)
_VIDEO_NOTE_KEYS = {
    "size", "video-share", "deinterlace", "crop", "resize", "filters-pre", "filters-post",
    "dv", "hdr10", "hdr10plus", "dirty", "hdr",
}


def note_section(key, text=""):
    """The section of a generated note."""
    key = str(key or "")
    if key.startswith("audio-"):
        return "commentary" if "(COMMENTARY)" in text else "audio"
    base = re.sub(r"-(?:ep-.*|e\d+)$", "", key)
    return "video" if base in _VIDEO_NOTE_KEYS else "chapters" if base in ("chapters", "qpfile") else "other"


_REPACK_NOTE = re.compile(r"(?i)^\s*(?:repack|proper)\d*\b(?:\s+reason)?\s*[:–—-]*\s*")
_TOOL_NAMES = re.compile(r"(?i)\b(?:eac3to|dgdemux|dgindex\w*|makemkv|mkvtoolnix|bdinfo|bitrate viewer|ffsubsync|subtitle edit|supmover|staxrip|vapoursynth)\b")
_OWN_NOTES = (
    ("subtitles", re.compile(r"(?i)\b(?:subtitles?|subs?|subtitr\w*|ocr(?:-ed)?|pgs|srt|sdh|forced)\b")),
    ("commentary", re.compile(r"(?i)\bcommentar(?:y|ies)\b")),
    ("audio", re.compile(
        r"(?i)\b(?:audio|dts(?:-hd)?|truehd|atmos|lpcm|flac|aac|dd\+|e-?ac-?3|opus|downmix\w*|"
        r"dither\w*|mix(?:es|ed)?|soundtrack|tracks?)\b")),
    ("video", re.compile(
        r"(?i)\b(?:crop(?:ped|ping)?|resiz(?:e|ed|ing)|deinterlac\w*|qtgmc|tivtc|dirty lines?|dolby vision|"
        r"hdr(?:10\+?)?|video bitrate|(?:deband|denois|sharpen|grain|filter)\w*)\b")),
    ("chapters", re.compile(r"(?i)\bchapters?\b")),
)


def infer_note_section(text):
    """Section for an own note without one. Only a note that clearly belongs to one topic is filed there; a combined or
    general sentence goes to OTHER rather than under a misleading label."""
    text = str(text or "")
    if _REPACK_NOTE.match(text):
        return "repack"
    hits = [section for section, pattern in _OWN_NOTES if pattern.search(text)]
    tools = {name.lower() for name in _TOOL_NAMES.findall(text)}
    if len(tools) > 1 or tools and not hits:        # a list of tools says what each was for
        return "tools"
    if set(hits) == {"commentary", "audio"}:        # "The commentary track is ..."
        return "commentary"
    return hits[0] if len(hits) == 1 else "other"


_FILTER_EFFECTS = (
    ("debanding", re.compile(r"\b(?:deband\w*|f3kdb\w*|gradfun\w*|vsdeband)\b", re.I)),
    ("denoising", re.compile(
        r"\b(?:denois\w*|nlmeans\w*|hqdn3d|fft3d\w*|bm3d\w*|knlmeans\w*|smdegrain|mdegrain\w*|temporaldenoise|"
        r"removegrain|cnr2|dfttest)\b", re.I)),
    ("grain", re.compile(r"\b(?:addgrain\w*|grainfactory\w*|grain|noise)\b", re.I)),
    ("sharpening", re.compile(r"\b(?:sharpen\w*|unsharp\w*|awarpsharp2?|lsfmod|cas)\b", re.I)),
)


def _filter_stage_note(stage, lines):
    """One note for video.filters.pre / post from the function names used in its VapourSynth lines."""
    code = [str(line).strip() for line in (lines or []) if str(line).strip() and not str(line).lstrip().startswith("#")]
    if not code:
        return None
    effects, other = [], False
    for effect, pattern in _FILTER_EFFECTS:
        if any(pattern.search(line) for line in code):
            effects.append(effect)
    for line in code:
        if not any(pattern.search(line) for _effect, pattern in _FILTER_EFFECTS):
            other = True
    where = "before cropping and resizing" if stage == "pre" else "after resizing"
    if not effects:
        return ("filters-" + stage, "Custom VapourSynth filters applied %s." % where)
    if len(effects) == 1:
        what = effects[0]
    else:
        what = ", ".join(effects[:-1]) + " and " + effects[-1]
    if other:
        what += ", plus other adjustments" if len(effects) == 1 else " and other adjustments"
    return ("filters-" + stage, "Custom filters %s: %s." % (where, what))


def _geometry_notes(v, info):
    """Crop and resize as the script really applies them; nothing when the picture keeps its size."""
    out = []
    try:
        iw, ih = int(info.get("width") or 0), int(info.get("height") or 0)
    except (TypeError, ValueError):
        iw = ih = 0
    if iw <= 0 or ih <= 0:
        return out
    crop = list(v.get("crop") or [])
    if len(crop) < 4:
        crop = [0, 0, 0, 0]
    try:
        cl, cr, ct, cb = [int(x or 0) for x in crop[:4]]
    except (TypeError, ValueError):
        cl = cr = ct = cb = 0
    aw, ah = iw - cl - cr, ih - ct - cb
    if aw <= 0 or ah <= 0:
        return out
    if cl or cr or ct or cb:
        sides = []
        if cl or cr:
            sides.append("%d px from left and right" % cl if cl == cr else "%d px left, %d px right" % (cl, cr))
        if ct or cb:
            sides.append("%d px from top and bottom" % ct if ct == cb else "%d px top, %d px bottom" % (ct, cb))
        out.append(("crop", "Cropped %s (%dx%d active picture)." % (" and ".join(sides), aw, ah)))
    try:
        ow, oh = int(v.get("width") or 0), int(v.get("height") or 0)
    except (TypeError, ValueError):
        ow = oh = 0
    if ow > 0 and oh > 0 and (ow != aw or oh != ah):
        how = " with %s" % (v.get("resize") or "Spline36")
        dither = str(v.get("dither") or "error_diffusion").lower()
        if dither != "none":
            how += " and %s dither" % dither.replace("_", " ")
        out.append(("resize", "Resized from %dx%d to %dx%d%s." % (aw, ah, ow, oh, how)))
    return out


def _deinterlace_note(cfg):
    v = cfg.get("video") or {}
    raw = (v.get("filters") or {}).get("deinterlace")
    if not raw or (v.get("bake") and cfg.get("codec", "x265") == "x265"):
        return None
    d = dict(raw) if isinstance(raw, dict) else {"method": raw}
    method = str(d.get("method") or "qtgmc").lower()
    order = "TFF" if d.get("tff", True) else "BFF"
    if method == "tivtc":
        if d.get("decimate", True):
            return ("deinterlace", "Inverse telecine with TIVTC (%s): fields matched and duplicate frames removed." % order)
        return ("deinterlace", "Field matching with TIVTC (%s), without decimation." % order)
    if method == "qtgmc":
        preset = str(d.get("preset") or "Slower")
        full = str(d.get("fpsdivisor", 2)) == "1"
        return ("deinterlace", "Deinterlaced with QTGMC (%s preset, %s%s)." % (
            preset, order, ", full frame rate" if full else ""))
    return ("deinterlace", "Deinterlaced (%s, %s)." % (method, order))


def _dovi_baked(cfg, d):
    """True when the last finished encode used the BL+EL bake path.

    encode.json is what really ran: `video_dv.hevc` is the baked stream after its RPU was injected, while a
    normal encode (including a P7 FEL film encoded with --no-bake) writes `video.hevc`. Older films without
    that state fall back to video.bake."""
    state = _read_json(Path(d) / "encode.json")
    if isinstance(state, dict) and state.get("finished") and state.get("output"):
        return state.get("output") == "video_dv.hevc"
    return bool((cfg.get("video") or {}).get("bake"))


def _dovi_source_note(cfg, d, info):
    """What the source's Dolby Vision layer means for baking: FEL needs it, MEL and single-layer sources don't."""
    try:
        profile = int(info.get("dv_profile"))
    except (TypeError, ValueError):
        return ""
    if profile == 7:
        baked = _dovi_baked(cfg, d)
        el = str(info.get("dv_el") or "").upper()
        if baked:
            method = "vs-nlq" if bake_method(cfg) == "map" else "FelBaker"
            if el in ("FEL", "MEL"):
                return " The source is profile 7 %s and the EL was baked in with %s." % (el, method)
            return " The source is profile 7 and the EL was baked in with %s." % method
        if el == "MEL":
            return " The source is profile 7 MEL; the EL is minimal, so no bake is required."
        if el == "FEL":
            return " The source is profile 7 FEL; the EL was not baked in (only the base layer was encoded)."
        return " The source is profile 7; the EL was not baked in."
    if profile in (5, 8):
        return " The source is single-layer profile %d; no EL bake is required." % profile
    return ""


def video_notes(cfg, d):
    """[(key, text)] for everything except size and audio."""
    v = cfg.get("video") or {}
    notes = [("chapters", "Chapters included from source.")] if cfg.get("chapters", True) else []
    if (d / "qpfile.txt").is_file():
        notes.append(("qpfile", "Set IDR frames on chapters with QP file."))
    info = cfg.get("info") or {}
    deinterlace = _deinterlace_note(cfg)
    if deinterlace:
        notes.append(deinterlace)
    notes.extend(_geometry_notes(v, info))
    filters = v.get("filters") or {}
    for stage in ("pre", "post"):
        note = _filter_stage_note(stage, filters.get(stage))
        if note:
            notes.append(note)
    if v.get("dv"):
        source = _dovi_source_note(cfg, d, info)
        notes.append(("dv", "Dolby Vision profile 8.1 falling back to HDR10 on non compliant devices.%s" % source))
    if v.get("hdr") and not v.get("dv"):
        notes.append(("hdr10", "HDR10 (PQ, BT.2020) kept from the source."))
    if info.get("hdr10plus") and cfg.get("codec", "x265") == "x265" and (v.get("hdr") or v.get("dv")):
        notes.append(("hdr10plus", "HDR10+ dynamic metadata from the source is kept."))
    # dirty lines only when film.json has some (film edges)
    edges = " ".join((filters.get("edges") or []) + [x for r in filters.get("edge_ranges") or [] for x in r["lines"]])
    if filters.get("dirty_top") or filters.get("dirty_bottom") or edges:
        tools = [t for t in ("rektlvls", "bbmod") if t in edges]
        notes.append(("dirty", "Dirty lines fixed%s." % ((" with " + " and ".join(tools)) if tools else "")))
    if v.get("hdr") and v.get("max_cll") and v.get("max_cll_from") in ("masurat", "measured"):
        notes.append(("hdr", "HDR10 metadata (MaxCLL/MaxFALL) were measured on the encoded image with "
                             "measure_hdr10_content_light_level from awsmfunc (%s nits)." % str(v["max_cll"]).replace(",", "/")))
    return notes


def generated_notes(films):
    """Generated notes [(key, text)] of one film, or of a series.

    films: [(cfg, folder, facts, episode or None)]; episode is None for a single film. In a series a note
    that is the same for every episode is printed once."""
    series = films[0][3] is not None
    count = len(films)

    def collapse(per_film):
        """[(key, value)] per film -> [(key, value, [episodes])], in order of first appearance."""
        out = {}
        for (_cfg, _d, _facts, episode), notes in zip(films, per_film):
            for key, value in notes:
                out.setdefault((key, value), []).append(episode)
        return [(key, value, eps) for (key, value), eps in out.items()]

    def listed(eps):
        return "episode%s %s" % ("s" if len(eps) > 1 else "", ", ".join(str(e) for e in eps))

    def key_for(key, eps):
        return key if len(eps) == count else "%s-ep-%s" % (key, "-".join(str(e) for e in eps))

    out = []
    for key, text, eps in collapse([video_notes(cfg, d) for cfg, d, _facts, _ep in films]):
        if len(eps) < count:
            text = "%s (%s)." % (text.rstrip("."), listed(eps))
        out.append((key_for(key, eps), text))
    names = ("chapters", "qpfile", "deinterlace", "crop", "resize", "filters-pre", "filters-post",
             "dv", "hdr10", "hdr10plus", "dirty", "hdr")
    out.sort(key=lambda note: names.index(note[0].split("-ep-")[0]))
    for _cfg, _d, facts, episode in films:
        share = facts.get("video_percent")
        if share is not None:
            # Only the encoder's video bitrate: audio, subtitles and the container would be another number.
            if series:
                out.append(("video-share-e%02d" % episode,
                            "EPISODE %d encoded video bitrate is %d%% of the source video bitrate." % (episode, share)))
            else:
                out.append(("video-share", "Encoded video bitrate is %d%% of the source video bitrate." % share))
    groups = [[(key, (who, verb)) for key, who, verb in audio_note_groups(cfg)] for cfg, _d, _facts, _ep in films]
    for key, (who, verb), eps in collapse(groups):
        if series:
            who += " for all episodes" if len(eps) == count else " for " + listed(eps)
        out.append((key_for(key, eps), "%s %s." % (who, verb)))
    return out


NOTE_KEYS = (
    ("chapters", re.compile(r"(?i)^chapters included from ")),
    ("qpfile", re.compile(r"(?i)^set IDR frames ")),
    ("deinterlace", re.compile(r"(?i)^(?:inverse telecine|field matching|deinterlaced?)\b")),
    ("crop", re.compile(r"(?i)^cropped ")),
    ("resize", re.compile(r"(?i)^resized from ")),
    ("filters-pre", re.compile(r"(?i)^custom (?:vapoursynth )?filters (?:applied )?before (?:cropping and )?resizing")),
    ("filters-post", re.compile(r"(?i)^custom (?:vapoursynth )?filters (?:applied )?after resizing")),
    ("dv", re.compile(r"(?i)^dolby vision profile ")),
    ("hdr10", re.compile(r"(?i)^HDR10 \(PQ")),
    ("hdr10plus", re.compile(r"(?i)^HDR10\+ dynamic metadata")),
    ("dirty", re.compile(r"(?i)^dirty lines ")),
    ("hdr", re.compile(r"(?i)^HDR10 (?:metadata|MaxCLL)")),
)

VIDEO_SHARE_NOTE = re.compile(
    r"(?i)^(?:EPISODE (\d+) )?encoded video bitrate is (\d+)% of the source video bitrate\.?$")


def note_key(text):
    """Key of the generated note that a line of text corresponds to, or None for the user's own notes."""
    m = SIZE_NOTE.match(text)
    if m:
        return "size-e%02d" % int(m.group(1)) if m.group(1) else "size"
    m = VIDEO_SHARE_NOTE.match(text)
    if m:
        return "video-share-e%02d" % int(m.group(1)) if m.group(1) else "video-share"
    m = re.match(r"^AUDIO (\d+(?:\s*,\s*\d+)*)\b(?: \(COMMENTARY\))?(?: for (all episodes|episodes? [\d, ]+?))?"
                 r" (?:is|are|was|were|stayed) ", text)
    if m:
        key = "audio-" + "-".join(re.findall(r"\d+", m.group(1)))
        eps = re.findall(r"\d+", m.group(2) or "")
        return key + ("-ep-" + "-".join(eps) if eps else "")
    base = next((key for key, pattern in NOTE_KEYS if pattern.match(text)), None)
    m = re.search(r" \(episodes? ([\d, ]+)\)\.?$", text) if base else None
    return base + ("-ep-" + "-".join(re.findall(r"\d+", m.group(1))) if m else "") if base else None


# ---------------------------------------------------------------- template
LOG_BLOCK = "[b][color=#e74c3c]x264 LOGS[/color][/b]\n[spoiler][code]\n\n[/code][/spoiler]"
DEFAULT_TEMPLATE = """[center][size=22][b][color=#6aaccf]{{ title }}{% if year %} ({{ year }}){% endif %}[/color][/b][/size]
[color=#B4C0CC]{{ specs }}[/color]
[color=#6aaccf]────────────────────────[/color][/center]

{% if repack %}
[center][b][color=#f1c40f]█ REPACK REASON - {{ repack }} █[/color][/b][/center]
{% endif %}

[quote][b][color=#6aaccf]FILE NAME:[/color][/b] {{ basename_no_ext }} // [b][color=#6aaccf]BITRATE:[/color][/b] {{ video_bitrate }} kbps[/quote]

{% if sources %}
[size=18][b][color=#6aaccf]█ SOURCES USED[/color][/b][/size]
{{ sources }}
{% endif %}

{% if notes_by_topic %}
[size=18][b][color=#6aaccf]█ RELEASE NOTES[/color][/b][/size]
{{ notes_by_topic }}
{% endif %}

{% if comps %}
[size=18][b][color=#6aaccf]█ COMPARISONS[/color][/b][/size]
{{ comps }}
{% endif %}

{% if logs %}
[size=18][b][color=#6aaccf]█ TECHNICAL LOGS[/color][/b][/size]
{{ logs }}
{% endif %}

[center][color=#e74c3c]▼[/color] Thank you all for the sources. Enjoy! [color=#e74c3c]▼[/color][/center]
"""

# A field that is only XXX, or text with XXXXX / SLOWPICSLINK: left over from the old template.
_PLACEHOLDER_FIELD = re.compile(r"^\s*X{3,}\s*!?\s*$")
_PLACEHOLDER_TEXT = re.compile(r"X{5,}|SLOWPICSLINK|thanks XXX\b")


def is_placeholder(value):
    return bool(_PLACEHOLDER_FIELD.match(value or "") or _PLACEHOLDER_TEXT.search(value or ""))


def load_template():
    for folder in (paths.TOOLS, paths.ENGINE_DIR):
        for name in ("description_template.local.txt", "description_template.txt", "descriere_template.txt"):   # yours first; the last is the old name
            path = folder / name
            if path.is_file():
                return path.read_text(encoding="utf-8-sig", errors="replace")
    return DEFAULT_TEMPLATE


def template_credits(template):
    """People the template suggests: the comment {# suggest credits: a, b #}, or the names of old literal rows."""
    found = re.findall(r"\{#\s*suggest credits:\s*(.*?)\s*#\}", template)
    for line in template.splitlines():
        row = parse_source_line(line)
        if row:
            found.append(row["credit"])
    names = [name.strip() for text in found for name in text.split(",")]
    return list(dict.fromkeys(name for name in names if name and not is_placeholder(name)))


def upgrade_template(t):
    """(template with block placeholders, log block): a template with the old literal blocks (Source 1: XXXXX,
    SLOWPICSLINK, a sample [list] and [code]) becomes the current form; everything around them stays."""
    log_block = LOG_BLOCK
    if not re.search(r"\{\{\s*sources\s*\}\}", t):
        rows = r"(?:^[^\n]*\[b\]Source \d+:[^\n]*(?:\n|\Z))+"

        def sources(m):
            lead = re.match(r"(?:\[(?:quote|size)[^\]]*\])*", m.group(0)).group(0)
            tail = re.search(r"(?:\[/(?:size|quote)\])*\s*\Z", m.group(0)).group(0).strip()
            return lead + "{{ sources }}" + tail + "\n"
        t = re.sub(rows, sources, t, count=1, flags=re.M)
        t = re.sub(r"\[quote\](?:(?!\[/?quote\]).)*\{\{ sources \}\}.*?\[/quote\]",
                   lambda m: "{% if sources %}" + m.group(0) + "{% endif %}", t, count=1, flags=re.S)
    if not re.search(r"\{\{\s*comps\s*\}\}", t):
        t = re.sub(r"(^[^\n]*COMPS[^\n]*\n)?(?:^[^\n]*SLOWPICSLINK[^\n]*(?:\n|\Z))+",
                   lambda m: "{% if comps %}\n" + (m.group(1) or "") + "{{ comps }}\n{% endif %}\n", t, count=1, flags=re.M)
    if not re.search(r"\{\{\s*notes(?:_by_topic)?\s*\}\}", t):
        t = re.sub(r"(^[^\n]*NOTES[^\n]*\n)?\[list\].*?\[/list\]",
                   lambda m: "{% if notes %}" + (m.group(1) or "") + "[list]\n{{ notes }}\n\n[/list]{% endif %}",
                   t, count=1, flags=re.S | re.M)
    if not re.search(r"\{\{\s*logs\s*\}\}", t):
        m = re.search(r"(?:^[^\n]*LOGS[^\n]*\n)?(?:\[spoiler[^\]]*\]\s*)?\[code\].*?\[/code\](?:\s*\[/spoiler\])?", t, re.S | re.M)
        if m:
            log_block = m.group(0)
            t = t[:m.start()] + "{{ logs }}" + t[m.end():]
    t = "".join(line for line in t.splitlines(True) if not is_placeholder(line))
    return t, log_block


def source_line(number, row):
    return "[b]Source %d:[/b] [color=#B4C0CC]%s[/color]%s%s" % (
        number, row["name"], " • %s" % row["provides"] if row["provides"] else "",
        " • thanks %s!" % row["credit"].rstrip("!") if row["credit"] else "")


def comp_line(row):
    return "[color=#e74c3c]▼[/color] [url=%s]%s[/url] [color=#e74c3c]▼[/color]" % (row["url"], row["title"])


def log_text(block, codec, episode, lines):
    if episode is not None:
        block = re.sub(r"(x26[45])(\s+LOGS)", lambda m: "%s EP %02d%s" % (m.group(1), episode, m.group(2)), block)
    block = re.sub(r"(?:x26[45]|\{\{\s*codec\s*\}\})(?=(?: EP \d+)?\s+LOGS)", codec, block)
    return re.sub(r"\[code\].*?\[/code\]", lambda m: "[code]\n" + "\n".join(lines) + "\n[/code]", block, flags=re.S)


def dovi_log_text(episode, summary):
    """The `dovi_tool info -s` report of the RPU in the final, as its own spoiler."""
    lines = [str(x) for x in (summary or {}).get("lines") or []]
    if not lines:
        return ""
    if summary.get("rpu_md5"):
        lines += ["", "RPU MD5: %s" % summary["rpu_md5"]]
    title = "dovi_tool summary" + (" EP %02d" % episode if episode is not None else "")
    return "[b][color=#e74c3c]%s[/color][/b]\n[spoiler][code]\n%s\n[/code][/spoiler]" % (title, "\n".join(lines))


ROW_BLOCKS = ("sources", "comps", "notes", "notes_by_topic", "repack")


def _fill(t, values, names):
    """Resolve {% if name %} and {{ name }} for the names for which names(name) is true."""
    t = re.sub(r"\{%\s*if (\w+)\s*%\}(.*?)\{%\s*endif\s*%\}",
               lambda m: m.group(0) if not names(m.group(1)) else m.group(2) if values.get(m.group(1)) else "", t, flags=re.S)
    return re.sub(r"\{\{\s*(\w+)[^}]*\}\}",
                  lambda m: str(values.get(m.group(1)) or "") if names(m.group(1)) else m.group(0), t)


def description_frame(template, head, logs, dovi=()):
    """The template with everything filled in that the form cannot change. What is left are the ROW_BLOCKS; the app fills
    them the same way (fillFrame in descriptionText.ts), so its preview needs no copy of the layout."""
    t, log_block = upgrade_template(template.replace("\r\n", "\n"))
    values = dict(head, specs=specs_line(head.get("tail") or ""))
    blocks = [log_text(log_block, *log) for log in logs]
    blocks += [dovi_log_text(episode, summary) for episode, summary in dovi]
    values["logs"] = "\n\n".join(block for block in blocks if block)
    t = re.sub(r"\{#.*?#\}[ \t]*\n?", "", t, flags=re.S)
    t = re.sub(r"\{%\s*set [^%]*%\}", "", t)
    if not values.get("video_bitrate"):
        code = r"(?:\[/?[^\]\n]*\])*"
        t = re.sub(r"[ \t]*(?://)?[ \t]*%sBITRATE:%s[ \t]*\{\{\s*video_bitrate[^}]*\}\}(?:[ \t]*kbps)?" % (code, code), "", t)
    t = re.sub(r"(?m)^[ \t]*(\{%[^%]*%\})[ \t]*\n", r"\1", t)     # a tag alone on its line leaves no line
    return _fill(t, values, lambda name: name not in ROW_BLOCKS)


def note_blocks(notes):
    """{notes, notes_by_topic, repack} from {section: [text]} or a flat list of texts."""
    if not isinstance(notes, dict):
        notes = {"other": list(notes or [])}
    rows = {section: "\n".join("[*]" + text for text in notes.get(section) or []) for section in NOTE_SECTIONS}
    return {
        "notes": "\n".join(rows[section] for section in NOTE_SECTIONS if rows[section]),
        "notes_by_topic": "\n".join("[b][color=%s]// %s //[/color][/b]\n[list]\n%s\n[/list]" % (color, label, rows[section])
                                    for section, label, color in NOTE_TOPICS if rows[section]),
        "repack": " ".join(_REPACK_NOTE.sub("", text) for text in notes.get("repack") or []).rstrip("."),
    }


def render_description(template, head, sources, comps, notes, logs, dovi=(), extra_comps=()):
    """Fill the template. head: title, year, tail, basename_no_ext, video_bitrate, ...; the rest are rows of the
    model that are shown. An empty section disappears together with its heading."""
    values = dict(note_blocks(notes), sources="\n".join(source_line(n, row) for n, row in enumerate(sources, 1)),
                  comps="\n".join([comp_line(row) for row in comps] + list(extra_comps)))
    # one pass, so nothing the user typed is read as a template
    t = _fill(description_frame(template, head, logs, dovi), values, lambda name: True)
    t = re.sub(r"[ \t]+\n", "\n", t)
    t = re.sub(r"\n{3,}", "\n\n", t)
    return t.strip() + "\n"


def specs_line(tail):
    """"1080p REPACK UHD BluRay DV HDR10 DDP7.1 Atmos x265-GRP" -> "REPACK • 1080p • UHD BluRay • DV HDR10 • DDP7.1 Atmos • x265-GRP"."""
    words = tail.split()
    again = [w for w in words if re.fullmatch(r"(?i)(?:repack|proper)\d*", w)]
    words = [w for w in words if w not in again]
    start = next((n for n, w in enumerate(words) if re.fullmatch(r"\d{3,4}[pi]", w)), 0)
    out = again + ([" ".join(words[:start])] if start else [])       # an edition is one part, whatever its words
    for before, word in zip([""] + words[start:], words[start:]):
        joined = (before == "UHD" or word == "Atmos" or (before == "DV" and word.startswith("HDR")))
        if joined and out:
            out[-1] += " " + word
        else:
            out.append(word)
    return " • ".join(out)


def resolution_tail(name):
    """"1080p BluRay FLAC2.0 x264-Clear" from a release name: everything from the resolution on."""
    parts = name.split(".")
    start = next((k for k, part in enumerate(parts) if re.match(r"^\d{3,4}[pi]$", part)), 2)
    return tail_text(parts[start:])


def tail_text(parts):
    return re.sub(r"\b(FLAC|AAC|DDP|EAC3|DTS|TrueHD|LPCM|Opus|DD)(\d) (\d)\b", r"\1\2.\3", " ".join(parts))


def film_head(cfg, d, facts):
    """Values for the title and file name lines of one film."""
    v = cfg.get("video") or {}
    name = cfg.get("name", d.name)
    title = cfg.get("title") or name.split(".")[0]
    m = re.search(r"\((\d{4})\)\s*$", title)
    year = m.group(1) if m else ""
    parts = name.split(".")
    if year and year in parts:
        tail = tail_text(parts[parts.index(year) + 1:])
    else:
        tail = resolution_tail(name)
    return {
        "title": re.sub(r"\s*\(\d{4}\)\s*$", "", title).strip(), "year": year, "tail": tail,
        "basename_no_ext": re.sub(r"[^A-Za-z0-9_.-]+", ".", name),
        "video_bitrate": str(int(float(facts["kbps"]) + 0.5)) if facts["kbps"] else "",
        "source": cfg.get("source_label") or ("UHD BluRay" if "uhd" in name.lower() else "BluRay"),
        "resolution": "%dp" % int(1080 if (v.get("height") or 1080) >= 900 else v.get("height") or 1080),
        "codec": cfg.get("codec", "x265"),
        "group": name.rsplit("-", 1)[-1] if "-" in name else "",
        "audio": next((a.get("suffix") for a in (cfg.get("audio") or [])
                       if not a.get("commentary") and a.get("suffix")), ""),
    }


# ---------------------------------------------------------------- reading a description back
_SOURCE_HEAD = r"^\s*(?:\[\*\])?\s*\[b\]\s*Source (\d+):\s*\[/b\]\s*(?:\[color=[^\]]*\](.*?)\[/color\]|(.*?))"
_SOURCE = re.compile(_SOURCE_HEAD + r"\s*(?:•(?!\s*thanks\s)\s*(.*?))?\s*(?:•\s*thanks\s+(.*?)[\s!]*)?$")
_SOURCE_BEFORE_0_10 = re.compile(_SOURCE_HEAD + r"\s*(?:\((.*)\))?\s*(?:[-–—]\s*thanks\s+(.*?)[\s!]*)?$")


def parse_source_line(line):
    line = re.sub(r"^\s*(?:\[(?:quote|size)[^\]]*\])+", "", line)
    line = re.sub(r"(?:\[/(?:quote|size)\]\s*)+$", "", line).strip()
    m = _SOURCE_BEFORE_0_10.match(line)
    if not m or "•" in line:
        m = _SOURCE.match(line) or m
    if not m:
        return None
    provides = (m.group(4) or "").strip()
    while provides.endswith(")") and provides.count(")") > provides.count("("):
        provides = provides[:-1].strip()      # "(Subtitles))" typed by hand
    return {"number": int(m.group(1)), "name": (m.group(2) or m.group(3) or "").strip(),
            "provides": provides, "credit": (m.group(5) or "").strip()}


def _plain(line):
    return re.sub(r"\[/?[^\]\n]*\]", "", line).strip()


def _static_lines():
    """Fixed lines of the template (thanks footer and so on): known text, not something to report."""
    lines = set()
    for template in (load_template(), DEFAULT_TEMPLATE):
        for line in upgrade_template(template)[0].splitlines():
            if "{{" not in line and "{%" not in line:
                lines.add(line.strip())
    return lines


_TOPIC_NAMES = {**{label: section for section, label, _color in NOTE_TOPICS}, "SUBTITLES": "subtitles", "SUBTITRARI": "subtitles"}


def parse_description(text):
    """Rows of an existing descriere.txt. Lines it does not understand go to ``unparsed`` as {line, text}."""
    out = {"title": "", "file_name": "", "bitrate": "", "sources": [], "comps": [], "notes": [], "logs": [],
           "dovi": [], "proofs": [], "unparsed": []}
    static = _static_lines()
    section, group, block, code = "", "other", None, False
    for number, raw in enumerate(text.replace("\r\n", "\n").split("\n"), 1):
        line = raw.strip()
        if code:
            before, closed, after = line.partition("[/code]")
            if before.strip():
                block["lines"].append(before.rstrip())
            if closed:
                code = False
                if _plain(after):
                    out["unparsed"].append({"line": number, "text": after.strip()})
            continue
        if not line:
            continue
        plain = _plain(line)
        m = re.match(r"(?i)^x26[45](?: EP\.? ?(\d+))? LOGS:?$", plain)
        if m:
            section = "logs"
            block = {"codec": plain[:4].lower(), "episode": int(m.group(1)) if m.group(1) else None, "lines": []}
            out["logs"].append(block)
            continue
        m = re.match(r"(?i)^dovi_tool summary(?: EP\.? ?(\d+))?$", plain)
        if m:
            section = "dovi"
            block = {"episode": int(m.group(1)) if m.group(1) else None, "lines": []}
            out["dovi"].append(block)
            continue
        m = re.match(r"^█\s*REPACK REASON\s*-\s*(.*?)\s*█$", plain)
        if m:
            out["notes"].append({"text": m.group(1), "line": number, "marked": True, "section": "repack"})
            continue
        m = re.match(r"^[^\w]*(COMPS|COMPARISONS|RELEASE NOTES|NOTES|PROOFS|%s|OTHER NOTES)[\s:/]*$" % "|".join(_TOPIC_NAMES),
                     plain, re.I)
        if m and not (section == "proofs" and m.group(1).upper() == "COMPARISONS"):
            name = m.group(1).upper()
            section = "comps" if name in ("COMPS", "COMPARISONS") else "proofs" if name == "PROOFS" else "notes"
            # an unordered list from before the topics: each own note is filed by its text
            group = "" if name in ("NOTES", "RELEASE NOTES") else _TOPIC_NAMES.get(name, "other")
            continue
        if "[code]" in line and section in ("logs", "dovi") and block is not None:
            rest = line.partition("[code]")[2]
            code = "[/code]" not in rest
            if rest.partition("[/code]")[0].strip():
                block["lines"].append(rest.partition("[/code]")[0].rstrip())
            continue
        if line == "[/list]":
            section = ""
            group = "other"
            continue
        source = parse_source_line(line)
        if source:
            out["sources"].append(dict(source, line=number, raw=line))
            continue
        links = re.findall(r"\[url=([^\]]*)\](.*?)\[/url\]", line)
        if section == "comps" and links:
            for u, t in links:
                key = "proofs" if is_proof_title(t) else "comps"
                out[key].append({"url": u.strip(), "title": t.strip(), "line": number, "raw": line})
            continue
        if section == "proofs":
            if links:
                out["proofs"] += [{"url": u.strip(), "title": t.strip(), "line": number, "raw": line} for u, t in links]
                continue
            if re.match(r"(?i)^(?:comparisons|plots)\s*:", plain):
                continue
            section = ""
        if section == "notes":
            note = re.sub(r"^(?:\[list\])?\s*(?:\[\*\])?\s*", "", line)
            closed = note.endswith("[/list]")
            note = note[:-7].strip() if closed else note
            if note:
                out["notes"].append({"text": note, "line": number, "marked": "[*]" in line, "section": group})
            if closed:
                section = ""
                group = "other"
            continue
        if "FILE NAME:" in plain:
            m = re.match(r"FILE NAME:\s*(.*?)\s*(?://\s*BITRATE:\s*(\S*)\s*(?:kbps)?\s*)?$", plain)
            if m:
                out["file_name"], out["bitrate"] = m.group(1), m.group(2) or ""
                continue
        if not out["title"] and not section and line.startswith("[center]") and line not in static:
            out["title"] = plain
            continue
        if out["title"] and not out["file_name"] and not section and " • " in plain:
            continue                                   # the line with the specs
        if not plain or line in static:
            continue
        out["unparsed"].append({"line": number, "text": line})
    return out
