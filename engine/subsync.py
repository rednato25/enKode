"""Subtitle timing: film subs-check, subs-fix and subs-brief.

A text subtitle has no frame rate in it, only times. Each file is measured twice: against a reference subtitle
that is itself in time with the sound, and against the sound of the film. subs-fix repairs only what one
number describes (a constant delay, another frame rate) plus the encoding and the Romanian letters. A film cut
differently or a slow drift is measured and left to the user, with the numbers (subs-brief).

Tracks that come from the source MKV share its timeline, so they are not measured."""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from collections import Counter
from pathlib import Path

from . import paths
from .core import _file_sig, atomic_write_text, die
from .config import film_dir, fps_float, read_film
from .langs import language_base_code, language_tag_from_label, normalize_lang
from .audio import added_delay_ms, entry_source, file_audio_delays, file_start_ms, measure_delays

KNOWN_FPS = ((24000 / 1001, "23.976"), (24.0, "24"), (25.0, "25"))
ORIGINALS = "_orig_timing"     # folders starting with "_" are never muxed (subs.discover_subs)
BEFORE_AI = "_before_ai"
DISC = "_disc"
MIN_CUES = 40                  # fewer lines fit anywhere by chance
OK_OFFSET = 0.30               # seconds nobody notices
RATE = 100                     # sound envelope values per second
STATES_FIXED = ("shift", "fps")
SURE = 0.45                    # share of the lines of a part that have to start together

CODEPAGES = {"rum": "cp1250", "pol": "cp1250", "cze": "cp1250", "slo": "cp1250", "slv": "cp1250", "hun": "cp1250",
             "hrv": "cp1250", "rus": "cp1251", "ukr": "cp1251", "bul": "cp1251", "srp": "cp1251", "mac": "cp1251",
             "gre": "cp1253", "tur": "cp1254", "heb": "cp1255", "ara": "cp1256", "per": "cp1256", "lit": "cp1257",
             "lav": "cp1257", "est": "cp1257", "vie": "cp1258", "chi": "gb18030", "jpn": "cp932", "kor": "cp949",
             "tha": "cp874"}
CEDILLA = str.maketrans("\u015e\u015f\u0162\u0163", "\u0218\u0219\u021a\u021b")


# ---------------------------------------------------------------- files
_CLOCK = r"(?:\d+:)?\d{1,2}:\d{2}[,.]\d{1,3}"
_ARROW = re.compile(r"(%s)([ \t]*-->[ \t]*)(%s)" % (_CLOCK, _CLOCK))
_ASS = re.compile(r"(?m)(^Dialogue:[^,\n]*,)(\d+:\d\d:\d\d\.\d\d)(,)(\d+:\d\d:\d\d\.\d\d)")


def _seconds(clock):
    whole, frac = re.split(r"[,.]", clock)
    total = 0
    for part in whole.split(":"):
        total = total * 60 + int(part)
    return total + int(frac) / 10 ** len(frac)


def _clock(seconds, like):
    """The time written the way `like` is: same separator, same number of decimals, hours when it has them."""
    digits = len(re.split(r"[,.]", like)[1])
    units = int(round(max(0.0, seconds) * 10 ** digits))
    whole, frac = divmod(units, 10 ** digits)
    h, m, s = whole // 3600, whole // 60 % 60, whole % 60
    parts = like.split(":")
    sep = "," if "," in like else "."
    if len(parts) == 2 and not h:
        return "%02d:%02d%s%0*d" % (m, s, sep, digits, frac)
    return "%0*d:%02d:%02d%s%0*d" % (len(parts[0]) if len(parts) == 3 else 2, h, m, s, sep, digits, frac)


# Bytes that are a letter in ISO-8859-2 and a symbol (or a letter the language does not have) in CP1250
_LATIN2 = {"pol": b"\xa1\xa6\xac\xb1\xb6\xbc", "cze": b"\xa9\xae\xb9\xbb\xbe", "slo": b"\xa9\xae\xb9\xbb", "slv": b"\xa9\xae\xb9\xbe",
           "hrv": b"\xa9\xae\xb9\xbe"}


def _central_european(raw, base):
    """CP1250 or ISO-8859-2, which put s, z and t with their marks in other places. CP1250 has letters and quotes at
    0x80-0x9F, where the other one has nothing."""
    if base not in _LATIN2 or re.search(rb"[\x80-\x9f]", raw):
        return "cp1250"
    marks = b"[" + re.escape(_LATIN2[base]) + b"]"
    return "iso8859-2" if re.search(rb"[A-Za-z]" + marks + rb"|" + marks + rb"[a-z]", raw) else "cp1250"


def decode(raw, lang=""):
    """(text, codec). UTF-8 or UTF-16 when it is that, else the old codepage of the language."""
    for bom, codec in ((b"\xef\xbb\xbf", "utf-8-sig"), (b"\xff\xfe", "utf-16"), (b"\xfe\xff", "utf-16")):
        if raw.startswith(bom):
            return raw.decode(codec), codec
    try:
        return raw.decode("utf-8"), "utf-8"
    except UnicodeDecodeError:
        codec = "big5" if normalize_lang(lang) == "zh-Hant" else CODEPAGES.get(language_base_code(lang), "cp1252")
        if codec == "cp1250":
            codec = _central_european(raw, language_base_code(lang))
        return raw.decode(codec), codec


class Subtitle:
    """One subtitle file: its cue times, and how to write it again with other times."""

    def __init__(self, path, lang=""):
        self.path, self.lang = Path(path), lang
        self.raw = self.path.read_bytes()
        self.kind = self.path.suffix.lower().lstrip(".")
        self.codec, self.text = "", ""
        if self.kind == "sup":
            self.cues = _sup_cues(self.raw)
        else:
            self.text, self.codec = decode(self.raw, lang)
            self.rule = _ASS if self.kind in ("ass", "ssa") else _ARROW
            first, last = (2, 4) if self.rule is _ASS else (1, 3)
            self.cues = [(_seconds(m.group(first)), _seconds(m.group(last))) for m in self.rule.finditer(self.text)]
        self.starts = sorted(a for a, _b in self.cues)

    def retimed(self, move):
        """The bytes of this file with every time passed through move(seconds)."""
        if self.kind == "sup":
            return _sup_retimed(self.raw, move)

        def change(m):
            g = list(m.groups())
            at = (1, 3) if self.rule is _ASS else (0, 2)
            for i in at:
                g[i] = _clock(move(_seconds(g[i])), g[i])
            return "".join(g)
        return self.rule.sub(change, self.text).encode("utf-8")

    def lines(self):
        """The spoken text of each cue, without times, numbers and markup of the container."""
        if self.kind == "sup":
            return []
        if self.rule is _ASS:
            found = re.findall(r"(?m)^Dialogue:(?:[^,\n]*,){9}(.*)$", self.text)
        else:
            blocks = re.split(r"\n[ \t]*\n", self.text.replace("\r\n", "\n"))
            found = [_ARROW.split(b, maxsplit=1)[-1].split("\n", 1)[-1] for b in blocks if _ARROW.search(b)]
        return [" ".join(x.translate(CEDILLA).split()) for x in found]


def _sup_segments(raw):
    at = 0
    while at + 13 <= len(raw) and raw[at:at + 2] == b"PG":
        size = int.from_bytes(raw[at + 11:at + 13], "big")
        yield at, raw[at + 10], raw[at + 13:at + 13 + size]
        at += 13 + size


def _sup_cues(raw):
    """PGS needs no OCR here: a composition with objects shows a picture, one without clears it."""
    cues, shown = [], None
    for at, kind, body in _sup_segments(raw):
        if kind != 0x16 or len(body) < 11:
            continue
        t = int.from_bytes(raw[at + 2:at + 6], "big") / 90000
        if body[10] and (shown is None or body[7] & 0x80):
            if shown is not None:
                cues.append((shown, t))
            shown = t
        elif not body[10] and shown is not None:
            cues.append((shown, t))
            shown = None
    return cues


def forced_lines(raw):
    """(lines that a player shows also with subtitles off, all lines) of a PGS track.

    A disc can mark single lines of a full track so; a track of its own is then missing from the release."""
    forced = shown = 0
    for _at, kind, body in _sup_segments(raw):
        if kind != 0x16 or len(body) < 11 or not body[10] or not body[7] & 0x80:
            continue
        shown += 1
        at = 11
        for _object in range(body[10]):
            if at + 8 > len(body):
                break
            if body[at + 3] & 0x40:
                forced += 1
                break
            at += 16 if body[at + 3] & 0x80 else 8      # cropped: four more values
    return forced, shown


def _forced_in_full_tracks(cfg, d):
    """[{track, lang, lines, of}] of the extracted PGS tracks of the source that mix forced lines with the others."""
    from .subs import source_mkv_meta
    out = []
    for m in source_mkv_meta(cfg.get("source"))[1]:
        p = d / "subs" / DISC / ("%02d.sup" % m["id"])
        if m["pgs"] and p.is_file():
            forced, shown = forced_lines(p.read_bytes())
            if 0 < forced < shown:
                out.append({"track": m["id"], "lang": m["lang"], "lines": forced, "of": shown})
    return out


def _sup_retimed(raw, move):
    out = bytearray(raw)
    for at, _kind, _body in _sup_segments(raw):
        for i in (at + 2, at + 6):      # shown at, decoded at (often 0 = not set)
            ticks = int.from_bytes(raw[i:i + 4], "big")
            if ticks or i == at + 2:
                out[i:i + 4] = min(0xFFFFFFFF, int(round(max(0.0, move(ticks / 90000)) * 90000))).to_bytes(4, "big")
    return bytes(out)


# ---------------------------------------------------------------- sound
def _track_start(cfg, e):
    """Where a track starts in the final, in ms; measured now, without saving it, when mux has not done so yet."""
    found = measure_delays(dict(cfg, audio=[e]))
    if found:
        return found[0][1]
    if e.get("delay_ms") is None and not isinstance(e.get("added_from"), dict) and e.get("file"):
        return file_start_ms(e, Path(e["file"]))
    return added_delay_ms(e)


def sound_file(cfg, d):
    """(file, audio track in it, ms after the picture at which it starts) with the main sound.

    The converted track is small and near; then the final and the source. An added track that was never converted is
    read from its own file: the film's source has another track at that number, or none."""
    entries = [e for e in cfg.get("audio") or [] if e.get("engine") != "skip" and not e.get("commentary")]
    main = next((e for e in entries if e.get("default")), entries[0] if entries else None)
    if main and main.get("file") and (d / main["file"]).is_file():
        return d / main["file"], 0, _track_start(cfg, dict(main, file=str(d / main["file"])))
    source, track = entry_source(cfg, main or {})
    final = d / (cfg.get("name", "") + ".mkv")
    new = bool(main) and isinstance(main.get("added_from"), dict) and not main.get("done") and source.is_file()
    if final.is_file() and not new:
        return final, 0, file_audio_delays(final, 1)[0]
    return (source, track, _track_start(cfg, dict(main or {}, file=None))) if source.is_file() else (None, 0, 0)


def sound_level(path, track, start_ms=0):
    """Running sum of the speech level, RATE per second from the first picture, against its own surroundings. Kept in the
    temp folder. The decoder gives the samples from the first one on; start_ms puts them where the film has them."""
    import numpy as np
    store = Path(tempfile.gettempdir()) / "enkode-sound"
    store.mkdir(exist_ok=True)
    kept = store / (hashlib.sha1(("3|%s|%s|%s|%s" % (path, track, start_ms, _file_sig(path))).encode()).hexdigest() + ".npy")
    if kept.is_file():
        try:
            return np.load(kept)
        except (OSError, ValueError):
            pass
    p = subprocess.run([str(paths.FFMPEG), "-v", "error", "-i", str(path), "-map", "0:a:%d" % track, "-af",
                        "aresample=async=1,highpass=f=200,lowpass=f=3400", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"],
                       capture_output=True)
    x = np.frombuffer(p.stdout[:len(p.stdout) // 2 * 2], dtype="<i2").astype(np.float32)
    shift = start_ms * 8        # samples
    x = np.r_[np.zeros(shift, np.float32), x] if shift > 0 else x[-shift:]
    step = 8000 // RATE
    n = len(x) // step
    if n < 60 * RATE:
        return None
    level = np.sqrt((x[:n * step].reshape(n, step) ** 2).mean(1) + 1)
    level = np.log(np.convolve(level, np.ones(9) / 9, "same") + 1e-6)
    around = 30 * RATE + 1
    base = np.convolve(np.pad(level, around // 2, "edge"), np.ones(around) / around, "valid")[:n]
    total = np.cumsum(np.r_[0.0, np.clip(level - base, -1.5, 1.5)])
    for old in sorted(store.glob("*.npy"), key=lambda q: q.stat().st_mtime)[:-20]:
        old.unlink(missing_ok=True)
    np.save(kept, total)
    return total


def sound_fit(level, starts, span=3.0, step=0.05):
    """(seconds to add, score): where speech starts with the lines. A good film gives 0.5 to 1.3, noise about 0.1."""
    import numpy as np
    t, n = np.asarray(starts, dtype=float), len(level) - 1
    best = (0.0, -9.0)
    for s in np.arange(-span, span + step / 2, step):
        i = ((t + s) * RATE).astype(int)

        def mean(a, b):
            return (level[np.clip(i + b, 0, n)] - level[np.clip(i + a, 0, n)]) / (b - a)
        score = float((mean(0, 50) - mean(-50, 0)).mean())
        if score > best[1]:
            best = (round(float(s), 2), score)
    return best


def in_time(level, starts, lead=0.0):
    """(is it in time with the sound from start to end, score, seconds to add).

    lead: what the reference of this film measures. Lines are often shown a moment before the voice, the same in
    every language, so that is not a delay."""
    if level is None or len(starts) < MIN_CUES:
        return False, 0.0, 0.0
    off, score = sound_fit(level, starts)
    parts = 4 if len(starts) >= 200 else 2
    q = len(starts) // parts
    each = [sound_fit(level, starts[i * q:(i + 1) * q])[0] for i in range(parts)]
    fits = score >= 0.35 and abs(off - lead) <= OK_OFFSET and max(abs(x - lead) for x in each) <= 0.4
    return fits, score, off


# ---------------------------------------------------------------- one file against a reference
def _histogram(ref, t, low, high):
    """(seconds to add, share of lines that then start with a reference line)."""
    import numpy as np
    d = (ref[None, :] - t[:, None]).ravel()
    d = d[(d >= low) & (d <= high)]
    if not len(d):
        return 0.0, 0.0
    counts, edges = np.histogram(d, bins=max(1, int(round((high - low) / 0.02))), range=(low, high))
    near = np.convolve(counts, np.ones(11), "same")
    i = int(near.argmax())
    at = (edges[i] + edges[i + 1]) / 2
    return float(np.median(d[abs(d - at) < 0.15])), float(near[i]) / len(t)


def ratios():
    """Factors from the times in a file to the times of the film: 1, and one frame rate played as another."""
    out = [1.0]
    for a, _n in KNOWN_FPS:
        for b, _m in KNOWN_FPS:
            if a != b:
                out.append(a / b)
    return out


def measure(ref, starts, level=None, lead=0.0):
    """How `starts` lies on `ref`: {ratio, offset, score, next, windows: [[film second, seconds to add, share]]}.

    Where a translation splits its lines differently few of them start together; there the sound decides whether
    the offset is right."""
    import numpy as np
    ref, t = np.asarray(ref, dtype=float), np.asarray(starts, dtype=float)
    found = sorted(((_histogram(ref, t * r, -300, 300), r) for r in ratios()), key=lambda x: -x[0][1])
    (offset, score), ratio = found[0]
    size = max(25, min(60, len(t) // 12))
    windows = []
    for i in range(0, max(1, len(t) - size // 2), size // 2):
        part = t[i:i + size] * ratio
        off, share = _histogram(ref, part, offset - 20, offset + 20)
        if share < SURE and level is not None and share >= 0.15:
            own, heard = sound_fit(level, part + off, 0.6)
            if heard >= 0.5 and abs(own - lead) <= OK_OFFSET:
                share = SURE
        windows.append([float(part.mean() + off), off, share])
    return {"ratio": ratio, "offset": offset, "score": score, "next": found[1][0][1], "windows": windows}


def measure_sound(level, starts):
    """measure() without a reference subtitle: the sound alone, up to two minutes off."""
    import numpy as np
    t = np.asarray(starts, dtype=float)
    found = sorted(((sound_fit(level, t * r, 120, 0.1)[::-1], r) for r in ratios()), reverse=True)
    (score, offset), ratio = found[0]
    size = max(40, min(150, len(t) // 6))
    windows = []
    for i in range(0, max(1, len(t) - size // 2), size):
        part = t[i:i + size] * ratio + offset
        off, own = sound_fit(level, part)
        windows.append([float(part.mean() + off), offset + off, 1.0 if own >= 0.35 else 0.0])
    # A wrong offset still scores about 0.1 to 0.2 on speech.
    return {"ratio": ratio, "offset": offset, "score": score, "next": max(0.25, found[1][0][0]), "windows": windows}


def judge(m):
    """(state, seconds to add, clear windows) from measure(). `unsure` when too few parts of the film agree."""
    import numpy as np
    sure = [w for w in m["windows"] if w[2] >= SURE]
    if m["score"] < 1.6 * m["next"] and len(sure) < 0.5 * len(m["windows"]) or len(sure) < max(2, 0.3 * len(m["windows"])):
        return "unsure", 0.0, sure
    off = np.array([w[1] for w in sure])
    if len(off) >= 5:       # one odd window between equal ones is chance
        off = np.array([np.median(off[max(0, i - 1):i + 2]) for i in range(len(off))])
    middle, spread = float(np.median(off)), float(off.max() - off.min())
    other_rate = abs(m["ratio"] - 1) > 1e-6
    if spread <= 0.45:
        if other_rate:
            return "fps", middle, sure
        return ("ok" if abs(middle) <= OK_OFFSET else "shift"), middle, sure
    if not other_rate and np.abs(off).max() <= OK_OFFSET + 0.05:
        return "ok", middle, sure
    # A cut is a step between two steady parts; loose timing goes up and down.
    for i in range(2, len(off) - 1):
        before, after = off[max(0, i - 4):i], off[i:i + 4]
        if abs(np.median(after) - np.median(before)) >= 0.6 and max(np.ptp(before), np.ptp(after)) <= 0.45:
            return "cut", middle, sure
    return "uneven", middle, sure


# ---------------------------------------------------------------- the check
def _at(seconds):
    s = int(max(0, seconds))
    return "%d:%02d:%02d" % (s // 3600, s // 60 % 60, s % 60)


def _delay(add):
    """Seconds to add -> what the viewer sees."""
    return "%.1f s %s" % (abs(add), "early" if add > 0 else "late")


def _summary(state, m, middle, sure, film_fps):
    if state == "ok":
        return "In time"
    if state == "shift":
        return "Everything is %s" % _delay(middle)
    if state == "fps":
        rate = m["ratio"] * film_fps
        name = min(KNOWN_FPS, key=lambda k: abs(k[0] - rate))
        text = "Made for %s fps" % (name[1] if abs(name[0] - rate) < 0.01 else "%.3f" % rate)
        return text + (", and %s after that" % _delay(middle) if abs(middle) > OK_OFFSET else "")
    if state in ("cut", "uneven"):
        worst = max(sure, key=lambda w: abs(w[1]))
        if state == "cut":
            parts = [[sure[0]]]
            for w in sure[1:]:
                if abs(w[1] - sorted(x[1] for x in parts[-1])[len(parts[-1]) // 2]) >= 0.6:
                    parts.append([])
                parts[-1].append(w)
            said = []
            for i, part in enumerate(parts[:4]):
                off = sorted(x[1] for x in part)[len(part) // 2]
                until = "to the end" if i == len(parts) - 1 else "until about %s" % _at((part[-1][0] + parts[i + 1][0][0]) / 2)
                said.append("%s %s" % ("in time" if abs(off) <= OK_OFFSET else _delay(off), until))
            return "Another cut: %s" % ", ".join(said)
        return "Uneven: up to %s, around %s" % (_delay(worst[1]), _at(worst[0]))
    return "Could not be measured: check it by eye"


def _entry_name(s):
    return s.get("name") or s.get("file") or "track"


def _text_change(d, s, sub):
    """What changed in the words since the copy made for the AI; None without a copy."""
    before = d / "subs" / BEFORE_AI / Path(s["file"]).name
    if not before.is_file() or sub.kind == "sup" or before.read_bytes() == sub.raw:
        return None
    old, new = Subtitle(before, s.get("lang")).lines(), sub.lines()
    gone, added = list((Counter(old) - Counter(new)).elements()), list((Counter(new) - Counter(old)).elements())
    return {"changed": max(len(gone), len(added)), "before": gone[:3], "after": added[:3]}


def _issues(s, sub):
    out = []
    if sub.kind != "sup":
        if not sub.codec.startswith("utf"):
            out.append({"key": "encoding", "text": "Not UTF-8 (%s)" % sub.codec})
        if "\ufffd" in sub.text:
            out.append({"key": "broken", "text": "%d letters are lost" % sub.text.count("\ufffd")})
        if language_base_code(s.get("lang") or "") == "rum":
            n = len(re.findall("[\u015e\u015f\u0162\u0163]", sub.text))
            if n:
                out.append({"key": "cedilla", "text": "%d \u015f/\u0163 instead of \u0219/\u021b" % n})
    return out


def language_code_problems(subs):
    """[(index, code, better code)] where the name says more, or something else, than the language code."""
    out = []
    for i, s in enumerate(subs or []):
        said = language_tag_from_label(s.get("name") or "")
        have = normalize_lang(s.get("lang") or "")
        if said and said != have and ("-" in said or language_base_code(said) != language_base_code(have)):
            out.append((i, s.get("lang") or "", said))
    return out


def _disc_references(cfg, d):
    """The subtitle tracks of the source, extracted once to subs\\_disc. Reads the whole file: minutes on a hard disk."""
    from .subs import source_mkv_meta
    source, folder = Path(cfg.get("source") or ""), d / "subs" / DISC
    if not source.is_file():
        return []
    wanted = [(m["id"], folder / ("%02d.%s" % (m["id"], "sup" if m["pgs"] else "srt")))
              for m in source_mkv_meta(source)[1] if m["pgs"] or "SubRip" in m["codec"]]
    if not wanted:
        return []
    # A stopped or crashed extraction can leave partial files behind. Only the
    # marker written after mkvmerge succeeded makes the cache usable; otherwise
    # the files are thrown away and extracted again.
    complete = folder / ".complete"
    if not (complete.is_file() and all(p.is_file() for _i, p in wanted)):
        folder.mkdir(parents=True, exist_ok=True)
        complete.unlink(missing_ok=True)
        for _i, p in wanted:
            p.unlink(missing_ok=True)
        r = subprocess.run([str(paths.MKVEXTRACT), str(source), "tracks"] + ["%d:%s" % (i, p) for i, p in wanted],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode > 1:
            for _i, p in wanted:
                p.unlink(missing_ok=True)
            die("the subtitles of the source could not be read: %s" % (r.stdout or r.stderr or "").strip()[-200:])
        complete.write_text("mkvmerge extracted every track\n", encoding="utf-8")
    found = []
    for i, p in wanted:
        sub = Subtitle(p)
        if len(sub.starts) >= MIN_CUES:
            found.append(({"name": "disc track %d" % i, "file": None}, sub))
    return found


def _film_fps(cfg):
    try:
        return fps_float(cfg) or 24000 / 1001
    except (TypeError, ValueError, ZeroDivisionError):
        return 24000 / 1001


def check_film(cfg, d, disc=False, only=None):
    """The report of film subs-check. Reads files, changes nothing (disc=True keeps extracted tracks in subs\\_disc)."""
    subs = cfg.get("subs") or []
    report = {"schema": 1, "fps": round(_film_fps(cfg), 3), "sound": None, "reference": None, "tracks": [], "forced": [],
              "codes": [{"index": i, "lang": a, "better": b} for i, a, b in language_code_problems(subs)]}
    loaded = []
    for i, s in enumerate(subs):
        if s.get("src_id") is not None or not s.get("file"):
            continue
        row = {"index": i, "file": s["file"], "name": _entry_name(s), "state": "unreadable", "summary": "", "cues": 0,
               "windows": [], "confirmed": False, "issues": [], "text": None, "fixable": False}
        path = d / s["file"]
        try:
            sub = Subtitle(path, s.get("lang") or "")
        except FileNotFoundError:
            row["summary"] = "The file is missing"
        except (OSError, UnicodeDecodeError, LookupError) as exc:
            row["summary"] = "The file cannot be read: %s" % (exc.__class__.__name__ if isinstance(exc, UnicodeDecodeError) else exc)
        else:
            row.update(cues=len(sub.cues), issues=_issues(s, sub), text=_text_change(d, s, sub))
            loaded.append((row, s, sub))
        report["tracks"].append(row)
    sound, track, start_ms = sound_file(cfg, d) if loaded else (None, 0, 0)
    level = sound_level(sound, track, start_ms) if sound else None
    report["sound"] = sound.name if level is not None else None

    # The reference: the disc's own tracks first, else the file that follows the sound best.
    known = [(0, s, sub) for s, sub in (_disc_references(cfg, d) if disc else [])]
    known += [(1, s, sub) for _row, s, sub in loaded if not s.get("forced")]
    best = None
    for rank, s, sub in known:
        fits, score, off = in_time(level, sub.starts)
        if fits and (best is None or (rank, -score) < (best[0], -best[1])):
            best = (rank, score, off, s, sub)
    lead = best[2] if best else 0.0
    if best:
        report["reference"] = {"name": _entry_name(best[3]), "file": best[3].get("file"), "disc": best[0] == 0}
    if disc:
        report["forced"] = _forced_in_full_tracks(cfg, d)
    for row, s, sub in loaded:
        if only is not None and row["index"] not in only:
            continue
        _measure_track(row, s, sub, best, level, lead, _film_fps(cfg))
    return report


def _measure_track(row, s, sub, best, level, lead, film_fps):
    if s.get("forced") or len(sub.starts) < MIN_CUES:
        row.update(state="few", summary="Too few lines to measure: check it by eye")
    elif best and sub is best[4]:
        row.update(state="ok", summary="In time (the other files are measured against this one)", confirmed=True)
    else:
        m = measure(best[4].starts, sub.starts, level, lead) if best else measure_sound(level, sub.starts) if level is not None else None
        state, middle, sure = judge(m) if m else ("unsure", 0.0, [])
        if best and level is not None and m["score"] < 2.2 * m["next"]:
            # Few lines start with the reference: the wrong frame rate could look as good. The sound decides.
            heard = measure_sound(level, [t + lead for t in sub.starts])
            agree = abs(heard["ratio"] - m["ratio"]) < 1e-6
            if not agree or state == "unsure":
                again = judge(heard)
                if again[0] != "unsure":
                    m, (state, middle, sure) = heard, again
                elif not agree:
                    state = "unsure"
        if state in ("unsure", "ok", "uneven"):
            fits = in_time(level, sub.starts, lead)[0]
            few_late = sum(abs(w[1]) > OK_OFFSET + 0.05 for w in sure) < 0.1 * len(sure) and max((abs(w[1]) for w in sure), default=0) < 1
            if fits and (state == "unsure" or state == "uneven" and few_late):
                state = "ok"
            row["confirmed"] = fits
        elif level is not None:
            moved = [t * m["ratio"] + middle for t in sub.starts]
            row["confirmed"] = in_time(level, moved, lead)[0] if state in STATES_FIXED else True
        row.update(state=state, summary=_summary(state, m, middle, sure, film_fps),
                   windows=[[round(w[0]), round(w[1], 2)] for w in sure] if state not in ("ok", "unsure") else [])
        if state in STATES_FIXED:
            row.update(ratio=m["ratio"], offset=round(middle, 3))
            if not row["confirmed"]:
                row["summary"] += ". The sound does not confirm it"
    # The sound has to agree before anything is moved.
    row["fixable"] = (row["state"] in STATES_FIXED and row["confirmed"]) or any(
        x["key"] in ("encoding", "cedilla") for x in row["issues"])


# ---------------------------------------------------------------- repair
def _keep_original(d, path):
    folder = d / "subs" / ORIGINALS
    folder.mkdir(parents=True, exist_ok=True)
    kept, n = folder / path.name, 2
    while kept.exists():
        if kept.read_bytes() == path.read_bytes():
            return kept
        kept, n = folder / ("%s.%d%s" % (path.stem, n, path.suffix)), n + 1
    shutil.copy2(path, kept)
    return kept


def _write(path, data):
    tmp = path.with_name(".%s.tmp" % path.name)
    tmp.write_bytes(data)
    os.replace(tmp, path)


def fix_film(cfg, d, indexes):
    """Repair what is certain; each file is measured again and put back when it did not get better."""
    report, subs, done = check_film(cfg, d), cfg.get("subs") or [], []
    for row in report["tracks"]:
        if row["index"] not in indexes:
            continue
        if not row["fixable"]:
            done.append({"index": row["index"], "ok": False, "text": "Not repaired: %s" % (row["summary"] or "nothing certain to repair")})
            continue
        s, path = subs[row["index"]], d / row["file"]
        sub, said = Subtitle(path, s.get("lang") or ""), []
        moved = row["state"] in STATES_FIXED and row["confirmed"]
        ratio, offset = (row["ratio"], row["offset"]) if moved else (1.0, 0.0)
        if any(x["key"] == "cedilla" for x in row["issues"]):
            sub.text = sub.text.translate(CEDILLA)
            said.append("\u0219/\u021b")
        if any(x["key"] == "encoding" for x in row["issues"]):
            said.append("UTF-8")
        if moved:
            said.insert(0, "frame rate" if row["state"] == "fps" else "delay")
        original = sub.raw
        data = sub.retimed(lambda t: t * ratio + offset) if moved or sub.kind == "sup" else sub.text.encode("utf-8")
        kept = _keep_original(d, path)
        _write(path, data)
        after = next(x for x in check_film(cfg, d, only=[row["index"]])["tracks"] if x["index"] == row["index"])
        if moved and after["state"] != "ok":
            _write(path, original)
            done.append({"index": row["index"], "ok": False, "text": "Put back: after the repair it was still not in time (%s)" % after["summary"]})
            continue
        done.append({"index": row["index"], "ok": True, "text": "Repaired: %s" % ", ".join(said), "original": str(kept)})
    return done


# ---------------------------------------------------------------- for the AI
BRIEF = """Synchronise these subtitle files with the film. Change ONLY the times.

Film: {name}
Length {length}, {fps} fps
{reference}
Rules
- Do not translate, rewrite, correct, merge, split, add or remove any line.
- Keep the file names and formats, UTF-8, and the tags inside the lines. Romanian uses \u0219 \u021b (comma), not \u015f \u0163.
- Lines must stay in order and must not overlap; no time may be negative.
- The numbers below were measured by enKode: film time -> seconds to add there. They are exact to about 0.1 s.
  Between two points the change is gradual, except at a cut, where it is a step: find the exact line of the step by
  comparing the scenes with the reference.
- Overwrite each file in place. A copy of the original is in subs\\{before}.
- At the end give, per file, what you changed and where you are not sure.

Files
{files}"""


def brief(cfg, d, indexes):
    """The task for an AI agent, with the measurements. Keeps a copy of each file, for the word check afterwards."""
    report = check_film(cfg, d)
    info, folder, rows = cfg.get("info") or {}, d / "subs" / BEFORE_AI, []
    for row in report["tracks"]:
        path = d / row["file"]
        if row["index"] not in indexes or not path.is_file():
            continue
        folder.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, folder / path.name)
        text = "%s\n  %s, %d lines. %s." % (path, row["name"], row["cues"], row["summary"])
        for issue in row["issues"]:
            text += " %s." % issue["text"]
        if row["windows"]:
            text += "\n  " + "  ".join("%s %+.2f" % (_at(t), off) for t, off in row["windows"])
        rows.append(text)
    if not rows:
        die("no subtitle files chosen")
    ref = report["reference"]
    return BRIEF.format(
        name=cfg.get("name", d.name), length=_at(float(info.get("frames") or 0) / _film_fps(cfg)), fps=report["fps"], before=BEFORE_AI,
        reference="Reference, already in time with the sound: %s\n" % (d / ref["file"]) if ref and ref["file"] else "",
        files="\n\n".join(rows))


# ---------------------------------------------------------------- commands
def _film(a):
    d = film_dir(a.dir)
    if not (d / "film.json").is_file():
        die("can't find film.json in %s" % d)
    return read_film(d), d


def cmd_subs_check(a):
    """Measure the subtitle files of a film; changes none of them."""
    cfg, d = _film(a)
    report = check_film(cfg, d, disc=a.disc)
    if a.json:
        print(json.dumps(report, ensure_ascii=False))
        return
    ref = report["reference"]
    print("sound: %s, reference: %s" % (report["sound"] or "none", ref["name"] if ref else "none"))
    for row in report["tracks"]:
        print("  %2d. %-28s %-10s %s%s" % (row["index"], row["name"][:28], row["state"], row["summary"],
                                          "".join("; " + x["text"] for x in row["issues"])))
        if row["text"] and row["text"]["changed"]:
            print("      words changed since the copy for the AI: %d lines" % row["text"]["changed"])
    for x in report["forced"]:
        print("  source track %d (%s) has %d forced lines among its %d: they need a forced track of their own" % (
            x["track"], x["lang"], x["lines"], x["of"]))
    for x in report["codes"]:
        print("  language of track %d: %s, its name says %s" % (x["index"], x["lang"], x["better"]))


def cmd_subs_fix(a):
    cfg, d = _film(a)
    done = fix_film(cfg, d, set(a.index))
    if a.json:
        print(json.dumps(done, ensure_ascii=False))
        return
    for x in done:
        print("  %2d. %s" % (x["index"], x["text"]))


def cmd_subs_brief(a):
    cfg, d = _film(a)
    text = brief(cfg, d, set(a.index))
    print(json.dumps({"text": text}, ensure_ascii=False) if a.json else text)
