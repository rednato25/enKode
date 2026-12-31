"""Audio: track plan, per-tier defaults, conversion (film audio, audio-set, audio-defaults)."""
from __future__ import annotations

import json
import os
import re
import shutil
import sys
from pathlib import Path

from . import paths
from .core import ask, atomic_write_text, die, run, run_prog
from .config import _set_bool, edits_film, load_film, save_film, update_film
from .langs import language_base_code, language_name, normalize_lang
from .langs_data import SUB_LANG_ALIASES
from .probe import ffprobe_json, first_packet_pts as _first_packet_pts

# ---------------------------------------------------------------- audio rules (ported from rules.ps1)
LOSSY = {"ac3", "eac3", "aac", "opus", "mp2", "mp3", "vorbis"}
PCM = {"pcm_s16le", "pcm_s24le", "pcm_s32le", "pcm_s16be", "pcm_s24be", "pcm_bluray", "pcm_dvd"}


def a_tags(a):
    return a.get("tags") or {}


def ch_label(a):
    l = re.sub(r"\(.*\)", "", str(a.get("channel_layout") or "")).strip()
    m = {"mono": "1.0", "stereo": "2.0", "downmix": "2.0", "quad": "4.0", "hexagonal": "6.0", "octagonal": "8.0"}
    if l in m:
        return m[l]
    if re.match(r"^\d\.\d$", l):
        return l
    return {1: "1.0", 2: "2.0", 3: "3.0", 4: "4.0", 5: "5.0", 6: "5.1", 7: "6.1", 8: "7.1"}.get(int(a.get("channels") or 0), "? ch")


def get_objects(a):
    p = str(a.get("profile") or "")
    if a.get("codec_name") == "truehd" and "Atmos" in p:
        return "Atmos"
    if a.get("codec_name") == "dts" and "DTS:X" in p:
        return "DTS:X"
    if a.get("codec_name") == "eac3" and "Atmos" in p:
        return "Atmos"
    return ""


def get_src_name(a):
    p = str(a.get("profile") or "")
    c = str(a.get("codec_name") or "")
    if c in ("truehd", "mlp"):
        return "TrueHD Atmos" if "Atmos" in p else "TrueHD"
    if c == "dts":
        if "DTS:X" in p:
            return "DTS:X"
        if "MA" in p:
            return "DTS-HD MA"
        if "HR" in p or "HRA" in p:
            return "DTS-HD HR"
        return "DTS"
    if c == "flac":
        return "FLAC"
    if c.startswith("pcm"):
        return "LPCM"
    if c == "ac3":
        return "DD"
    if c == "eac3":
        return "DD+ Atmos" if "Atmos" in p else "DD+"
    return c.upper()


def is_lossless(a):
    if a.get("codec_name") in ("truehd", "mlp", "flac"):
        return True
    if a.get("codec_name") in PCM:
        return True
    if a.get("codec_name") == "dts" and re.search(r"MA|DTS:X", str(a.get("profile") or "")):
        return True
    return False


def is_description(a):
    """Audio for the visually impaired, which the trackers do not take."""
    return (int((a.get("disposition") or {}).get("visual_impaired") or 0) == 1 or
            bool(re.search(r"descriptive|audio description|described video|visually impaired", str(a_tags(a).get("title") or ""), re.I)))


def is_isolated(a):
    """An isolated score, or music and effects: no commentary, but no main audio either."""
    return bool(re.search(r"\bisolated\b|music\s*(?:and|&|\+)\s*effects|\bM&E\b|\bmusic[- ]only\b", str(a_tags(a).get("title") or ""), re.I))


def is_commentary(a):
    """Every secondary track: commentaries, interviews, isolated scores, audio description."""
    if int((a.get("disposition") or {}).get("comment") or 0) == 1 or is_isolated(a) or is_description(a):
        return True
    return bool(re.search(r"commentary|interview", str(a_tags(a).get("title") or ""), re.I))


def commentary_name(a):
    """Name of a commentary track: the source title without the technical suffix (' / FLAC Audio / ...'), else 'Commentary'."""
    t = str(a_tags(a).get("title") or "").split(" / ")[0].strip()
    return t or "Commentary"


def mix_title_name(a):
    """Descriptive title of the source mix (e.g. 'Original Mono Mix'); empty when the title says nothing."""
    t = str(a_tags(a).get("title") or "").split(" / ")[0].strip()
    # "DTS-HD MA 5.1 Surround" speaks of the source file and would be wrong on what is made of it
    bare = re.sub(r"(?i)\b(?:dolby|digital|plus|dts(?:[-: ]?(?:hd|x|es))?|ma|hra?|master audio|true-?hd|atmos|(?:e-?)?ac-?3|dd[p+]?|flac|l?pcm|aac|opus|"
                  r"\d\.\d(?:\.\d)?|\d+(?:\.\d+)?\s*(?:kbps|kb/s|khz|bit)|\d+-bit)(?![\w])\+?", " ", t)
    if bare != t:
        t = re.sub(r"\s+", " ", re.sub(r"[()\[\]@|,-]+(?=\s|$)|(?<=\s)[()\[\]@|,-]+", " ", bare)).strip(" -")
        if t.lower() in ("surround", "stereo", "mono", ""):
            return ""
    if t and len(t) <= 80 and re.search(r"mix|surround|stereo|mono|remix|downmix|original|upmix", t, re.I):
        return t
    return ""


def audio_display_name(a, all_aud):
    """Default name of an audio track: the source title, else Original Mix / <layout> Mix."""
    if is_commentary(a):
        return commentary_name(a)
    t = mix_title_name(a)
    if t:
        return t
    idx = next((i for i, x in enumerate(all_aud) if x is a), 0)
    if idx == primary_index(all_aud):
        return "Original Mix"
    ch = int(a.get("channels") or 0)
    label = {1: "1.0", 2: "2.0", 6: "5.1", 8: "7.1"}.get(ch)
    return ("%s Mix" % label) if label else "Alternate Mix"


def get_bits(a):
    b = 0
    try:
        b = int(a.get("bits_per_raw_sample") or 0)
    except Exception:
        b = 0
    if b == 0 and re.search(r"s32|flt|s24", str(a.get("sample_fmt") or "")):
        b = 24
    return b


# ---------------------------------------------------------------- added audio (another version or cut)

def source_index(e):
    """The audio-stream index inside the file this entry is read from (0-based)."""
    added = e.get("added_from")
    if isinstance(added, dict) and added.get("track") is not None:
        return int(added["track"])
    return int(e.get("track") or 0)


def entry_source(cfg, e):
    """(file, audio-stream index) to read for this entry: its own added file, or the film's source."""
    added = e.get("added_from")
    if isinstance(added, dict) and added.get("file"):
        return Path(str(added["file"])), source_index(e)
    return Path(str(cfg.get("source") or "")), source_index(e)


def file_audio_delays(path, count):
    """Per audio stream (0-based), how many ms after the picture's first packet it starts.

    Another version's remux may already carry its sync as a timestamp offset (for example mkvmerge
    --sync made the tracks start at 12.314 s while the video starts at 0). Transcoding normally resets
    the audio to zero, so the offset has to be kept and put back at mux. In an audio-only file the
    earliest audio stream is the reference."""
    pts = [_first_packet_pts(path, "a:%d" % i) for i in range(max(0, int(count)))]
    reference = _first_packet_pts(path, "v:0")
    if reference is None:
        reference = next((p for p in pts if p is not None), None)
    if reference is None:
        return [0] * len(pts)
    return [int(round((p - reference) * 1000)) if p is not None else 0 for p in pts]


def added_delay_ms(e):
    """Where a track starts in the final, in milliseconds after the picture: delay_ms (measured on the film's source,
    or edited), else the one measured from an added file."""
    if not isinstance(e, dict):
        return 0
    if e.get("delay_ms") is not None:
        try:
            return int(e["delay_ms"])
        except (TypeError, ValueError):
            pass
    added = e.get("added_from")
    if not isinstance(added, dict):
        return 0
    try:
        return int(added.get("delay_ms") or 0)
    except (TypeError, ValueError):
        return 0


DELAY_NOISE_MS = 50     # a start this close to the picture is codec delay or rounding, not a late track


def track_origin(e):
    """What an entry is read from: (added file or "", audio stream in it)."""
    added = e.get("added_from")
    return (_path_key(added["file"]) if isinstance(added, dict) and added.get("file") else ""), source_index(e)


def measure_delays(cfg):
    """[(entry, delay in ms)] for the tracks whose start was never measured. Reads the files, changes nothing.

    Every converter starts its result at zero, so a late start in the source has to be written down and put back by
    mux. Tracks with an edited delay, tracks given by hand and tracks whose file is gone are left alone."""
    groups = {}
    for e in cfg.get("audio") or []:
        origin = e.get("added_from")
        if isinstance(origin, dict):
            if "delay_ms" in origin or not origin.get("file"):
                continue
        elif e.get("delay_ms") is not None or e.get("engine") in ("skip", "manual"):
            continue
        path, index = entry_source(cfg, e)
        if path.is_file():
            groups.setdefault(_path_key(path), [path, []])[1].append((e, index))
    found = []
    for path, items in groups.values():
        delays = file_audio_delays(path, max(index for _, index in items) + 1)
        for e, index in items:
            delay = delays[index] if index < len(delays) else 0
            if not isinstance(e.get("added_from"), dict) and abs(delay) <= DELAY_NOISE_MS:
                delay = 0
            found.append((e, delay))
    return found


def fill_delays(cfg, d):
    """measure_delays, stored in cfg and in film.json (added_from.delay_ms, or delay_ms for a track of the film's
    source); True when something was measured."""
    def store(e, delay):
        (e["added_from"] if isinstance(e.get("added_from"), dict) else e)["delay_ms"] = delay

    found = measure_delays(cfg)
    for e, delay in found:
        store(e, delay)
        if delay:
            print("audio [%d]: source starts %+.3f s after the picture; the delay is kept for the mux" % (
                int(e.get("track") or 0) + 1, delay / 1000.0))

    def change(current):
        for e, delay in found:
            for cur in current.get("audio") or []:
                if cur.get("track") == e.get("track") and track_origin(cur) == track_origin(e):
                    if (cur["added_from"] if isinstance(cur.get("added_from"), dict) else cur).get("delay_ms") is None:
                        store(cur, delay)
    if found:
        update_film(d, change)
    return bool(found)


MONO_PROBES, MONO_SECONDS = 12, 8


def is_dual_mono(src, index, seconds):
    """Do both channels of a stereo track hold the same sound? Measured at 12 places; None when it cannot be told.

    The difference of the channels has to be 50 dB below their sum wherever there is sound."""
    heard = 0
    for i in range(MONO_PROBES):
        r = run([paths.FFMPEG, "-hide_banner", "-nostats", "-ss", "%.1f" % (seconds * (i + 0.5) / MONO_PROBES), "-t", str(MONO_SECONDS), "-i", str(src),
                 "-map", "0:a:%d" % index, "-af",
                 "aformat=sample_fmts=dbl,pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0-0.5*c1,astats=measure_overall=none:measure_perchannel=RMS_level",
                 "-f", "null", "-"])
        levels = [float(x) for x in re.findall(r"RMS level dB:\s*(-?inf|-?[\d.]+)", r.stderr or "")]
        if len(levels) != 2 or levels[0] < -60:
            continue        # silence, or nothing there
        if levels[1] > levels[0] - 50:
            return False
        heard += 1
    return True if heard >= 3 else None


def region_languages(src):
    """{audio track: tag} where mkvmerge knows more than ffprobe says: "pt-BR", and not only "por"."""
    try:
        tracks = json.loads(run([paths.MKVMERGE, "-J", str(src)]).stdout or "{}").get("tracks") or []
    except (OSError, ValueError):
        return {}
    tags = [str((t.get("properties") or {}).get("language_ietf") or "") for t in tracks if t.get("type") == "audio"]
    return {i: normalize_lang(tag) for i, tag in enumerate(tags) if "-" in tag}


def find_dual_mono(cfg, d):
    """Note in film.json which lossless stereo tracks are mono twice: BLU wants those as mono."""
    seconds = float((cfg.get("info") or {}).get("video_seconds") or 0) or int((cfg.get("info") or {}).get("frames") or 0) / 24
    found = []
    for e in cfg.get("audio") or []:
        if e.get("engine") != "flac" or int(e.get("channels") or 0) != 2:
            continue
        path, index = entry_source(cfg, e)
        if path.is_file() and seconds and is_dual_mono(path, index, seconds):
            found.append(e["track"])
            print("audio [%d]: both channels are the same, so it is mono in a stereo track" % (int(e["track"]) + 1))
    if found:
        update_film(d, lambda c: [e.update(dual_mono=True) for e in c.get("audio") or [] if e.get("track") in found and not e.get("added_from")])


def file_start_ms(e, path):
    """How late the first sample is inside a converted file. Only copies of older versions have such a start."""
    if e.get("engine") != "copy" or Path(path).suffix.lower() != ".mka":
        return 0
    start = int(round((_first_packet_pts(path, "a:0") or 0) * 1000))
    return start if start > DELAY_NOISE_MS else 0


def mux_sync_ms(e, path):
    """The --sync value that puts a converted file at the start of its track."""
    if e.get("delay_ms") is None and not isinstance(e.get("added_from"), dict):
        return 0        # never measured: a late start is only known by the file itself
    return added_delay_ms(e) - file_start_ms(e, path)


def stream_language(a):
    return language_base_code(a_tags(a).get("language") or "")


def primary_index(aud, original=""):
    """The main track: in the original language of the film when it is known and there, else the default of the source."""
    spoken = [i for i, a in enumerate(aud) if not is_commentary(a)]
    if original:
        spoken = [i for i in spoken if stream_language(aud[i]) == original] or spoken
    return next((i for i in spoken if int((aud[i].get("disposition") or {}).get("default") or 0) == 1), (spoken or [0])[0])


AUDIO_DEFAULTS_BUILTIN = {
    "schema": 1,
    "tiers": {
        "compact": {"main_7_1": 1280, "main_3_0_6_1": 768, "main_1_0_2_0": 256},
        "transparent": {"main_7_1": 1536, "main_3_0_6_1": 1024, "main_1_0_2_0": 384},
    },
    "main_stereo_engine": "flac",
    "main_surround_engine": "dee",
    "object_audio": "atmos",
    "commentary_aac": 160,
}

# DD+ rates the trackers name for layouts and tracks that have no setting of their own (PTP audio sheet, BLU guidelines).
NARROW_RATES = {3: 320, 4: 448}         # 2.1 / 3.0, and 3.1 / 4.0
SECONDARY_RATES = {1: 192, 2: 256}      # secondary mono, isolated score in stereo
HR_RATES = {1: 224, 2: 256}             # DTS-HD HR is lossy, so its mono and stereo never become FLAC
KEPT_SECONDARY = {"ac3", "eac3", "aac", "mp2", "mp3"}       # lossy secondary tracks that stay as they are

AUDIO_DEFAULT_LIMITS = {
    "main_7_1": (32, 1536),
    "main_3_0_6_1": (32, 1536),
    "main_1_0_2_0": (32, 1536),
    "commentary_aac": (32, 512),
}

AUDIO_CONVERSION_VALUES = {
    "main_stereo_engine": ("flac", "dee", "copy"),
    "main_surround_engine": ("dee", "flac", "copy"),
    "object_audio": ("atmos", "standard"),
}

COPY_AUDIO_TAGS = {
    "DTS-HD MA": "DTSHDMA",
    "DTS-HD HR": "DTSHDHR",
    "DTS:X": "DTSX",
    "TrueHD Atmos": "TrueHD",
    "TrueHD": "TrueHD",
    "FLAC": "FLAC",
    "LPCM": "LPCM",
}


LOSSY_AUDIO_TAGS = {"DD+": "DDP", "DD+ Atmos": "DDP"}       # the others are their own tag: DD, DTS, AAC, OPUS


def copy_audio_suffix(a):
    src = get_src_name(a)
    tag = COPY_AUDIO_TAGS.get(src) or LOSSY_AUDIO_TAGS.get(src) or re.sub(r"[^A-Za-z0-9]", "", src).upper()
    return "%s%s%s" % (tag, ch_label(a), ".Atmos" if "Atmos" in src else "")


KNOWN_AUDIO = LOSSY | PCM | {"truehd", "mlp", "flac", "dts"}


def _source_tags(src, label):
    """Name tags for a track in its source format, the engine's own first."""
    tags = [COPY_AUDIO_TAGS.get(src) or LOSSY_AUDIO_TAGS.get(src) or re.sub(r"[^A-Za-z0-9]", "", src).upper()]
    if src.startswith("DTS") and src != "DTS":
        tags.append("DTS")
    return [tag + label for tag in tags]


def planned_downmix(e):
    """The channels a track is mixed down to, or 0. deew has no 6.1, so such a track becomes 5.1 also when nobody asked."""
    given = int(float(e.get("downmix") or 0))
    six_one = e.get("engine") == "deew" and int(e.get("channels") or 0) == 7 and e.get("label") != "7.0"
    return given or (6 if six_one else 0)


def made_label(e):
    """The channels of a planned track after its conversion: "5.1" for a 7.1 with downmix 6."""
    label, channels = str(e.get("label") or ""), int(e.get("channels") or 0)
    if e.get("layout"):
        label = str(e["layout"]).split("-")[0]
    limit = min(planned_downmix(e) or 99, 6 if e.get("fmt") == "dd" else 99)
    return ch_label({"channels": min(channels, limit)}) if channels > limit or channels == 6 else label


def audio_name_tags(track):
    """The audio tags a release name may have for a track; [] when nothing is known about it.

    track is an audio entry of film.json (what the engine will make of it) or a stream from ffprobe."""
    if track.get("codec_name"):
        if track["codec_name"] not in KNOWN_AUDIO:
            return []
        by_count = ch_label({"channels": track.get("channels")})
        return list(dict.fromkeys(_source_tags(get_src_name(track), ch_label(track)) + _source_tags(get_src_name(track), by_count)))
    engine, label = track.get("engine"), str(track.get("label") or "")
    if engine == "copy":
        return _source_tags(str(track.get("src") or ""), label) if track.get("src") else []
    if engine == "flac":
        return ["FLAC" + made_label(track)]
    base = {"ddp": "DDP", "ddp-atmos": "DDP", "dd": "DD", "aac": "AAC"}.get(track.get("fmt"))
    if engine not in ("deew", "shim") or not base:
        return []
    return [base + made_label(track)]


def main_track(tracks):
    """The track a release name speaks of: the default one that is no commentary, else the first; None without any.

    tracks: audio entries of film.json or ffprobe streams."""
    tracks = [t for t in tracks or [] if t.get("engine") != "skip"]

    def flag(t, name):
        return bool(t.get(name)) or str((t.get("disposition") or {}).get(name) or "0") == "1"
    return next((t for t in tracks if flag(t, "default") and not t.get("commentary") and not flag(t, "comment")),
                tracks[0] if tracks else None)


def name_audio_problem(name, track):
    """What is wrong with the audio tag of a release name, in the words of the final verifier, or None.

    track: the main track (main_track), as an audio entry of film.json before the encode, or as an ffprobe
    stream (codec_name, profile, channels, channel_layout) of the finished file."""
    track = track or {}
    tags, codec = audio_name_tags(track), str(track.get("codec_name") or "")
    if not tags:
        return None
    said = re.sub(r"dts-hd[. ]?(ma|hr)[. ]?", r"dtshd\1", str(name).lower())
    if not any(tag.lower() in said for tag in tags):
        return "name does not state audio (%s); expected something like %s" % (
            codec + " from stream" if codec else "%s planned" % (track.get("fmt") or track.get("src")), tags[0])
    if not re.search(r"(?<![a-z])atmos(?![a-z])", said):
        return None
    if codec:
        has = "atmos" in str(track.get("profile") or "").lower()
        return None if has else "name says Atmos, %s profile does not have Atmos" % {"eac3": "E-AC3"}.get(codec, codec.upper())
    has = track.get("fmt") == "ddp-atmos" if track.get("engine") != "copy" else "Atmos" in str(track.get("src") or "")
    return None if has else "name says Atmos, the planned track does not have Atmos"


def audio_defaults_path():
    override = os.environ.get("FILM_AUDIO_DEFAULTS")
    if override:
        return Path(override)
    return paths.TOOLS / "audio_defaults.json"


def _audio_defaults_copy():
    return json.loads(json.dumps(AUDIO_DEFAULTS_BUILTIN))


def _audio_default_bitrate(value, field):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("%s must be a whole number" % field)
    if isinstance(value, float) and not value.is_integer():
        raise ValueError("%s must be a whole number" % field)
    value = int(value)
    lo, hi = AUDIO_DEFAULT_LIMITS[field]
    if not lo <= value <= hi:
        raise ValueError("%s=%d is outside %d-%d" % (field, value, lo, hi))
    return value


def merge_audio_defaults(data):
    if not isinstance(data, dict):
        raise ValueError("audio defaults must be a JSON object")
    schema = data.get("schema", 1)
    if schema != 1:
        raise ValueError("unsupported audio defaults schema: %s" % schema)
    out = _audio_defaults_copy()
    tiers = data.get("tiers", {})
    if not isinstance(tiers, dict):
        raise ValueError("tiers must be a JSON object")
    for tier in ("compact", "transparent"):
        raw = tiers.get(tier, {})
        if not isinstance(raw, dict):
            raise ValueError("tiers.%s must be a JSON object" % tier)
        for field in ("main_7_1", "main_3_0_6_1", "main_1_0_2_0"):
            if field not in raw:
                continue
            value = _audio_default_bitrate(raw[field], field)
            out["tiers"][tier][field] = value
    for field, choices in AUDIO_CONVERSION_VALUES.items():
        if field not in data:
            continue
        value = str(data[field] or "").strip().lower()
        if value not in choices:
            raise ValueError("%s=%r is not one of: %s" % (field, data[field], ", ".join(choices)))
        out[field] = value
    if "commentary_aac" in data:
        out["commentary_aac"] = _audio_default_bitrate(data["commentary_aac"], "commentary_aac")
    return out


def load_audio_defaults(strict=False):
    path = audio_defaults_path()
    if not path.is_file():
        return _audio_defaults_copy()
    try:
        return merge_audio_defaults(json.loads(path.read_text(encoding="utf-8")))
    except Exception as exc:
        if strict:
            raise ValueError("%s: %s" % (path, exc))
        print('WARNING: %s invalid (%s); using default audio values.' % (path, exc))
        return _audio_defaults_copy()


def save_audio_defaults(data):
    resolved = merge_audio_defaults(data)
    path = audio_defaults_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(path, json.dumps(resolved, indent=2, ensure_ascii=False) + "\n")
    return resolved


def audio_defaults_payload(strict=True):
    path = audio_defaults_path()
    values = load_audio_defaults(strict=strict)
    return {
        "schema": 1,
        "path": str(path),
        "source": "file" if path.is_file() else "defaults",
        "tiers": values["tiers"],
        "main_stereo_engine": values["main_stereo_engine"],
        "main_surround_engine": values["main_surround_engine"],
        "object_audio": values["object_audio"],
        "commentary_aac": values["commentary_aac"],
    }


def cmd_audio_defaults(a):
    try:
        if a.set_json is not None:
            save_audio_defaults(json.loads(a.set_json))
        payload = audio_defaults_payload(strict=True)
    except Exception as exc:
        die("audio-defaults: %s" % exc)
    if a.json:
        print(json.dumps(payload, indent=2, ensure_ascii=False))
        return
    print("audio defaults: %s" % payload["path"])
    print("compact: 7.1 %d, 3.0-6.1 %d, 1.0-2.0 DEE %d" % (
        payload["tiers"]["compact"]["main_7_1"], payload["tiers"]["compact"]["main_3_0_6_1"],
        payload["tiers"]["compact"]["main_1_0_2_0"]))
    print("transparent: 7.1 %d, 3.0-6.1 %d, 1.0-2.0 DEE %d" % (
        payload["tiers"]["transparent"]["main_7_1"], payload["tiers"]["transparent"]["main_3_0_6_1"],
        payload["tiers"]["transparent"]["main_1_0_2_0"]))
    print("Main 1.0/2.0: %s | Main >2.0: %s | Atmos/DTS:X: %s" % (
        payload["main_stereo_engine"], payload["main_surround_engine"], payload["object_audio"]))
    print("Commentary AAC: %d" % payload["commentary_aac"])


def is_truehd_core(a, all_aud):
    """Is this AC-3 the compatibility track of the TrueHD before it? Another mix or a commentary in the same language is
    not: it has other channels, stands elsewhere or has a title of its own."""
    title = str(a_tags(a).get("title") or "")
    at = next((i for i, x in enumerate(all_aud) if x is a), 0)
    truehd = all_aud[at - 1] if at else {}
    if truehd.get("codec_name") != "truehd" or a_tags(truehd).get("language") != a_tags(a).get("language"):
        return bool(re.search(r"\b(?:compatib\w*|core)\b", title, re.I)) and any(x.get("codec_name") == "truehd" for x in all_aud)
    if re.search(r"\b(?:compatib\w*|core)\b", title, re.I):
        return True
    return int(a.get("channels") or 0) == min(6, int(truehd.get("channels") or 0)) and not re.search(
        r"original|theatrical|mono|remix|alternate", title, re.I)


def audio_plan(a, all_aud, tier="transparent", defaults=None):
    """Recommended plan for one audio track (ported from rules.ps1 Get-AudioPlan)."""
    if tier not in ("compact", "transparent"):
        tier = "transparent"
    if defaults is None:
        defaults = load_audio_defaults()
    ch = int(a.get("channels") or 0)
    label = ch_label(a)
    lang = a_tags(a).get("language") or "und"
    src = get_src_name(a)
    objects = get_objects(a)
    codec = str(a.get("codec_name") or "")
    wide_br = defaults["tiers"][tier]["main_7_1"]
    surround_br = defaults["tiers"][tier]["main_3_0_6_1"]
    stereo_br = defaults["tiers"][tier].get(
        "main_1_0_2_0", AUDIO_DEFAULTS_BUILTIN["tiers"][tier]["main_1_0_2_0"])
    main_stereo_engine = defaults.get("main_stereo_engine", "flac")
    main_surround_engine = defaults.get("main_surround_engine", "dee")
    object_audio_mode = defaults.get("object_audio", "atmos")
    commentary_br = defaults["commentary_aac"]

    def plan(action, engine, fmt="", bitrate=0, extra=None, downmix="", suffix="", mkv_name="", desc=""):
        return {"action": action, "engine": engine, "fmt": fmt, "bitrate": bitrate,
                "extra": extra or [], "downmix": downmix, "suffix": suffix,
                "mkv_name": mkv_name, "desc": desc}

    lossy = codec in LOSSY or (codec == "dts" and src == "DTS")
    if is_description(a):
        return plan("Audio description: the trackers do not take it", "skip")
    if is_commentary(a):
        name, what = commentary_name(a), "isolated score" if is_isolated(a) else "commentary"
        if lossy and (ch > 2 or codec in KEPT_SECONDARY):
            return plan("Lossy %s: copy" % what, "copy", mkv_name=name, desc="%s / %s %s / %s" % (lang, src, label, what))
        if ch <= 2:
            if ch == 2 and not is_isolated(a):
                return plan("Commentary stereo: AAC 2.0 %d" % commentary_br, "deew", "aac", commentary_br,
                            mkv_name=name, desc="%s / AAC 2.0 / commentary" % lang)
            rate = SECONDARY_RATES[max(1, ch)]
            return plan("%s: DD+ %s %d" % (what.capitalize(), label, rate), "deew", "ddp", rate,
                        mkv_name=name, desc="%s / DD+ %s / %s" % (lang, label, what))
        # more than stereo is treated like main audio, below

    if codec == "ac3" and is_truehd_core(a, all_aud):
        if main_surround_engine == "copy" and ch > 2:
            return plan("Core of the TrueHD track, which needs it: copy", "copy", suffix=copy_audio_suffix(a),
                        mkv_name="Compatibility Track", desc="%s / %s %s / compatibility track" % (lang, src, label))
        return plan('Compatibility track for TrueHD (%s): remove it' % lang, "skip")

    if lossy:
        name = audio_display_name(a, all_aud)
        return plan("Lossy: copy", "copy", suffix=copy_audio_suffix(a),
                    mkv_name=name, desc="%s / %s %s / %s" % (lang, src, label, name))

    # DTS-HD HR is lossy but follows the configured main-audio conversion.
    # DTS:X and TrueHD Atmos follow the same channel-group conversion first;
    # object audio is preserved only when that group stays on DEE.
    if is_lossless(a) or src == "DTS-HD HR":
        name = audio_display_name(a, all_aud)
        if ch <= 2:
            if src == "DTS-HD HR" and main_stereo_engine != "copy":
                rate = HR_RATES[max(1, ch)]
                return plan("DD+ %s %d (DTS-HD HR is lossy)" % (label, rate), "deew", "ddp", rate, suffix="DDP%s" % label, mkv_name=name,
                            desc="%s / DD+ %s / %s (from %s %s)" % (lang, label, name, src, label))
            if main_stereo_engine == "copy":
                return plan("Main: copy (%s)" % src, "copy", suffix=copy_audio_suffix(a),
                            mkv_name=name,
                            desc="%s / %s %s / %s" % (lang, src, label, name))
            if main_stereo_engine == "dee":
                return plan("DD+ %s %d (DEE 1.0/2.0)" % (label, stereo_br), "deew", "ddp", stereo_br,
                            suffix="DDP%s" % label, mkv_name=name,
                            desc="%s / DD+ %s / %s (from %s %s)" % (lang, label, name, src, label))
            bits = get_bits(a)
            dither = 'FLAC 16-bit with dither (source is 24-bit)' if bits > 16 else 'FLAC 16-bit, no dither (source is 16-bit)'
            return plan(dither, "flac", "flac", 0, suffix="FLAC%s" % label, mkv_name=name,
                        desc="%s / FLAC %s / %s (from %s %s)" % (lang, label, name, src, label))
        from_txt = "%s %s" % (src, label)
        if main_surround_engine == "copy":
            return plan("Main: copy (%s)" % src, "copy", suffix=copy_audio_suffix(a),
                        mkv_name=name,
                        desc="%s / %s %s / %s" % (lang, src, label, name))
        if main_surround_engine == "flac" and ch <= 8:
            bits = get_bits(a)
            dither = 'with dither (source is 24-bit)' if bits > 16 else 'no dither (source is 16-bit)'
            action = "FLAC %s 16-bit %s" % (label, dither)
            if objects:
                action += ' · no Atmos/DTS:X'
            return plan(action, "flac", "flac", 0, suffix="FLAC%s" % label, mkv_name=name,
                        desc="%s / FLAC %s / %s (from %s)" % (lang, label, name, from_txt))
        object_audio = objects in ("Atmos", "DTS:X") and object_audio_mode == "atmos"
        if ch >= 8:
            if object_audio:
                return plan("DD+ 7.1 Atmos %d (bluray)" % wide_br, "deew", "ddp-atmos", wide_br,
                            suffix="DDP7.1.Atmos",
                            mkv_name=name,
                            desc="%s / DD+ 7.1 Atmos / %s (from %s)" % (lang, name, from_txt))
            return plan("DD+ 7.1 %d (bluray)" % wide_br, "deew", "ddp", wide_br,
                        suffix="DDP7.1", mkv_name=name,
                        desc="%s / DD+ 7.1 / %s (from %s)" % (lang, name, from_txt))
        if ch == 7 and label == "7.0":
            return plan("DD+ 7.0 %d (bluray)" % wide_br, "deew", "ddp", wide_br,
                        suffix="DDP7.0", mkv_name=name,
                        desc="%s / DD+ 7.0 / %s (from %s)" % (lang, name, from_txt))
        if ch == 7:         # the trackers know no DD+ 6.1: the back centre goes into both surrounds, as in Surround EX
            return plan("DD+ 5.1 %d (from 6.1)" % surround_br, "deew", "ddp", surround_br, downmix="6",
                        suffix="DDP5.1", mkv_name=name,
                        desc="%s / DD+ 5.1 / %s (from %s)" % (lang, name, from_txt))
        if ch >= 5:
            out_label = label if ch == 5 else "5.1"
            if object_audio and ch == 6:
                return plan("DD+ 5.1 Atmos %d" % surround_br, "deew", "ddp-atmos", surround_br,
                            suffix="DDP5.1.Atmos",
                            mkv_name=name,
                            desc="%s / DD+ 5.1 Atmos / %s (from %s)" % (lang, name, from_txt))
            return plan("DD+ %s %d" % (out_label, surround_br), "deew", "ddp", surround_br,
                        suffix="DDP%s" % out_label, mkv_name=name,
                        desc="%s / DD+ %s / %s (from %s)" % (lang, out_label, name, from_txt))
        br = min(surround_br, NARROW_RATES[ch])
        return plan("DD+ %s %d (dee_shim, native layout)" % (label, br), "shim", "ddp", br,
                    suffix="DDP%s" % label, mkv_name=name,
                    desc="%s / DD+ %s / %s (from %s)" % (lang, label, name, from_txt))

    return plan('Unknown codec (%s), check manually' % codec, "manual")


def build_audio_entries(aud, tier="transparent", defaults=None, original=""):
    """(entries, index of the main one), which is always the first. original: the language of the film, any code."""
    if defaults is None:
        defaults = load_audio_defaults()
    pi = primary_index(aud, language_base_code(original))
    if original:        # a dub that the source has as default is not the main track
        aud = [dict(a, disposition=dict(a.get("disposition") or {}, default=int(i == pi))) for i, a in enumerate(aud)]
    entries = []
    for i, s in enumerate(aud):
        pl = audio_plan(s, aud, tier, defaults)
        e = {
            "track": i,
            "stream": s.get("index"),
            "lang": a_tags(s).get("language") or "und",
            "title": a_tags(s).get("title") or "",
            "src": get_src_name(s),
            "label": ch_label(s),
            "channels": s.get("channels"),
            "commentary": is_commentary(s),
            "default": (i == pi),
            "bits": get_bits(s),
        }
        e.update(pl)
        entries.append(e)
    if entries:
        entries.insert(0, entries.pop(pi))
    return entries, 0


def name_tags_by_language(aud, tier, defaults):
    """{"fr": "FLAC1.0", "en": "DDP5.1"}: the audio tag of the release name for each language that can be the original.
    The codes are the two-letter ones TMDb uses."""
    out = {}
    for code, lang in list(SUB_LANG_ALIASES.items()) + [("cn", "chi")]:
        base = language_base_code(lang)
        if len(code) == 2 and any(stream_language(a) == base for a in aud if not is_commentary(a)):
            entries, _ = build_audio_entries(aud, tier, defaults, base)
            out[code] = entries[0]["suffix"]
    return out


TRUEHDD_NEEDED = (0, 8, 0)      # deew 5.9 and later stop with an older truehdd


def tool_problems(cfg):
    """Atmos goes through a tool that is updated apart from deew: say it before the encode, not hours later."""
    sources = {e.get("src") for e in cfg.get("audio") or [] if e.get("fmt") == "ddp-atmos" and e.get("engine") == "deew" and not e.get("done")}
    harletty = Path(paths.DEEW).with_name("harletty.exe" if paths.IS_WINDOWS else "harletty")
    if "DTS:X" in sources and not harletty.is_file():
        return ["DTS:X to DD+ Atmos needs harletty next to deew (%s). Without it choose DD+" % harletty]
    if "TrueHD Atmos" not in sources:
        return []
    tool = Path(paths.DEEW).with_name("truehdd.exe" if paths.IS_WINDOWS else "truehdd")
    try:
        found = re.search(r"truehdd (\d+)\.(\d+)\.(\d+)", run([tool, "--version"]).stdout or "")
    except OSError:
        found = None
    if found and tuple(int(x) for x in found.groups()) >= TRUEHDD_NEEDED:
        return []
    return ["TrueHD Atmos needs truehdd 0.8.0 or newer next to deew (%s): update it in Settings > Dependencies" % (
        "found %s" % ".".join(found.groups()) if found else "not found")]


def dee_problems(cfg):
    """DD+, DD and AAC need the user's own copy of DEE: say it before the encode, with the place it belongs."""
    todo = [e for e in cfg.get("audio") or [] if e.get("engine") in ("deew", "shim") and not e.get("done")]
    if not todo or paths.DEE_DDP_ENC.is_file():
        return []
    return ["%s needs DEE (Dolby Encoding Engine 6.7%s), which is not in %s. Put its folder there, choose it in Settings > "
            "Dependencies, or use FLAC or Copy" % (", ".join("audio track %d" % (e["track"] + 1) for e in todo),
                                                   "" if paths.IS_WINDOWS else " for Linux", paths.DEE_DDP_ENC.parent)]


def layout_problems(cfg):
    """Tracks for dee_shim whose channel arrangement nobody knows yet: ask before the encode, not after it."""
    out = []
    for e in cfg.get("audio") or []:
        if e.get("engine") == "shim" and not e.get("done"):
            src, ti = entry_source(cfg, e)
            if not src.is_file():
                continue
            try:
                _shim_layout(src, ti, e.get("channels"), e.get("layout") or "")
            except TrackError as exc:
                out.append("audio track %d: %s" % (e["track"] + 1, exc))
    return out


def tracker_problems(cfg):
    """(errors, warnings) about planned audio the trackers refuse (PTP, BLU and LST rules for 1080p encodes)."""
    errs, warns = [], []
    for e in cfg.get("audio") or []:
        if e.get("engine") in ("skip", "manual"):
            continue
        who, src, fmt = "audio track %d" % (int(e.get("track") or 0) + 1), str(e.get("src") or ""), e.get("fmt") or ""
        channels = min(int(e.get("channels") or 0), planned_downmix(e) or 99)
        copied, flac = e.get("engine") == "copy", e.get("engine") == "flac"
        lossless = flac or copied and src in ("DTS-HD MA", "DTS:X", "TrueHD", "TrueHD Atmos", "FLAC", "LPCM")
        if e.get("engine") == "deew" and fmt == "aac" and int(e.get("channels") or 0) == 1 and not e.get("done"):
            errs.append("%s is mono and AAC from DEE is always stereo: choose DD+ or Copy source" % who)
        if copied and src == "LPCM":
            errs.append("%s stays LPCM, which no tracker takes: choose FLAC (mono, stereo) or DD+" % who)
        elif lossless and channels > 2:
            warns.append("%s stays lossless with %d channels: at 1080p the trackers want a lossy codec (DD+)" % (who, channels))
        elif lossless and e.get("commentary"):
            warns.append("%s is a lossless secondary track: the trackers want a lossy codec for it" % who)
        elif copied and lossless and src != "FLAC":
            warns.append("%s stays %s: mono and stereo should be FLAC" % (who, src))
        elif copied and src == "FLAC" and int(e.get("bits") or 0) > 16:
            warns.append("%s stays %d-bit FLAC: the trackers want 16-bit" % (who, int(e["bits"])))
        if copied and src in ("OPUS", "VORBIS"):
            warns.append("%s is %s, which BLU does not take" % (who, src.capitalize()))
        elif flac and e.get("dual_mono") and planned_downmix(e) != 1:
            warns.append("%s is mono in a stereo track: BLU wants it as FLAC 1.0. Set Downmix to 1 under Details on the Audio page, "
                         "and FLAC1.0 in the name" % who)
        elif copied and src == "DTS-HD HR":
            warns.append("%s stays DTS-HD HR: it should become DD+" % who)
        if src in ("TrueHD Atmos", "DTS:X") and not copied and fmt != "ddp-atmos" and not e.get("commentary"):
            warns.append("%s loses its %s objects: choose DD+ Atmos to keep them" % (who, "DTS:X" if src == "DTS:X" else "Atmos"))
        if e.get("bitrate") and fmt == "ddp" and e.get("engine") == "deew" and channels >= 8 and int(e["bitrate"]) > 1536:
            warns.append("%s: DD+ 7.1 above 1536 kb/s is more than PTP allows" % who)
    mains = [e for e in cfg.get("audio") or [] if e.get("engine") != "skip" and not e.get("commentary")]
    if len([e for e in mains if e.get("default")]) > 1:
        errs.append("more than one audio track is Default: leave only the main one")
    return errs, warns


def extra_dubs(entries):
    """Tracks beyond the usual set: the original language (any number of mixes), one English dub, commentaries.

    The original is the language of the default track. Unknown and no-language tracks are not judged."""
    kept = [e for e in entries or [] if e.get("engine") != "skip" and not e.get("commentary")]
    if not kept:
        return []
    main = next((e for e in kept if e.get("default")), kept[0])
    original = language_base_code(main.get("lang") or "")
    if original in ("", "und", "zxx", "mis"):
        return []
    extra, dubs = [], 0
    for e in kept:
        lang = language_base_code(e.get("lang") or "")
        if lang in ("", "und", "zxx", "mis", original):
            continue
        dubs += lang == "eng"
        if lang != "eng" or dubs > 1:
            extra.append(e)
    return extra


# ---------------------------------------------------------------- audio
SHIM_LAYOUTS = {"4.0": "4.0", "quad": "4.0-quad", "quad(side)": "4.0-quad", "3.1": "3.1",
                "3.0": "3.0", "3.0(back)": "3.0-back", "2.1": "2.1", "6.1": "6.1", "6.1(back)": "6.1"}
SHIM_CHANNELS = {"2.1": 3, "3.0": 3, "3.0-back": 3, "3.1": 4, "4.0": 4, "4.0-quad": 4, "6.1": 7}
SHIM_DD_RATES = (224, 256, 320, 384, 448, 512, 576, 640)


def _shim_layout(src, track, channels, chosen=""):
    """(--layout for dee_shim, the source's own layout name): from the source, or what the user chose.

    Three or four channels can be arranged in several ways. A guess would put a surround in the centre without
    any message, so an unknown arrangement stops here."""
    raw, ch = "", int(channels or 0)
    try:
        r = run([paths.FFPROBE, "-v", "error", "-select_streams", "a:%d" % track, "-show_entries",
                 "stream=channels,channel_layout", "-of", "json", str(src)])
        st = (json.loads(r.stdout or "{}").get("streams") or [{}])[0]
        ch = int(st.get("channels") or ch)
        raw = str(st.get("channel_layout") or "").strip()
    except Exception:
        pass
    if chosen:
        if SHIM_CHANNELS.get(chosen) != ch:
            raise TrackError("the layout %s does not have the %d channels of the source" % (chosen, ch))
        return chosen, raw
    layout = SHIM_LAYOUTS.get(raw)
    if not layout:
        raise TrackError("the source does not say how its %d channels are arranged%s: choose the layout under Details "
                         "on the Audio page (film audio-set N layout=%s)" % (
                             ch, " (%s)" % raw if raw else "", "|".join(k for k, n in SHIM_CHANNELS.items() if n == ch)))
    return layout, raw


def _packet_end(path):
    """End of the last audio packet, in seconds. ffprobe only guesses the duration of raw ADTS from the bitrate."""
    r = run([paths.FFPROBE, "-v", "error", "-select_streams", "a:0", "-show_entries", "packet=pts_time,duration_time",
             "-of", "csv=p=0", str(path)])
    end = 0.0
    for line in (r.stdout or "").splitlines():
        parts = line.strip().split(",")
        if len(parts) < 2:
            continue
        try:
            end = max(end, float(parts[0]) + float(parts[1]))
        except ValueError:
            continue
    return end


def _probe_media(path, stream_sel=None):
    """(first audio stream: codec_name/channels, length in seconds) of a file."""
    cmd = [paths.FFPROBE, "-v", "error"]
    if stream_sel:
        cmd += ["-select_streams", stream_sel]
    cmd += ["-show_entries", "stream=codec_name,profile,channels,channel_layout,bit_rate:format=duration,format_name,start_time",
            "-of", "json", str(path)]
    r = run(cmd)
    try:
        j = json.loads(r.stdout or "{}")
    except Exception:
        j = {}
    st = (j.get("streams") or [{}])[0]
    fmt = j.get("format") or {}
    try:
        dur = float(fmt.get("duration") or 0)
    except (TypeError, ValueError):
        dur = 0.0
    if dur and "aac" in str(fmt.get("format_name") or "").split(","):
        # A 128 kb/s AAC has been reported as 5327.7 s by ffprobe while its packets last 5482.8 s.
        dur = _packet_end(path) or dur
    elif "matroska" in str(fmt.get("format_name") or ""):       # there it is the end of the last packet
        dur = max(0.0, dur - max(0.0, _seconds(fmt.get("start_time"))))
    return st, dur


def _source_track(src, index):
    """(stream info, length in seconds) of one audio track of the source; a late start does not count.

    The DURATION tag is the length when mkvmerge wrote it and the end of the track when FFmpeg did. The duration of a
    stream counts from its start_time (an m2ts from a Blu-ray playlist starts all its tracks at 600 s and still lasts
    9437.5 s), but ffprobe stops looking after a few seconds and reports a wrong start_time for a later track, so the
    first packet decides."""
    r = run([paths.FFPROBE, "-v", "error", "-select_streams", "a:%d" % index, "-show_entries",
             "stream=codec_name,channels,channel_layout,start_time,duration:stream_tags:format=duration:format_tags=encoder",
             "-of", "json", str(src)])
    try:
        j = json.loads(r.stdout or "{}")
    except ValueError:
        j = {}
    st, fmt = (j.get("streams") or [{}])[0], j.get("format") or {}
    said = _seconds(st.get("start_time"))
    first = _first_packet_pts(src, "a:%d" % index)
    first = max(0.0, said if first is None else first)
    tags = {k.upper(): str(v) for k, v in (st.get("tags") or {}).items()}
    m = re.match(r"(\d+):(\d+):([\d.]+)", tags.get("DURATION") or tags.get("DURATION-ENG") or "")
    if m:
        seconds = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
        writer = " ".join(str(v) for v in (fmt.get("tags") or {}).values())
        return st, seconds if "libebml" in writer else max(0.0, seconds - first)
    length = _seconds(st.get("duration"))
    if length:
        return st, max(0.0, length - max(0.0, first - said))
    return st, max(0.0, _seconds(fmt.get("duration")) - first)


def _seconds(value):
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


class TrackError(RuntimeError):
    """One audio track could not be converted."""


def _tool(label, cmd):
    rc = run_prog(label, cmd, check=False)
    if rc:
        raise TrackError("%s failed (exit code %d)" % (label, rc))


# ffmpeg writes a WAV as one piece: a hole in the timestamps (a join of the disc) must become silence, or everything after
# it plays too early. Without a hole the samples stay bit for bit the same.
KEEP_TIME = "aresample=async=1:min_hard_comp=0.02"
FRAME_SECONDS = {"truehd": 1 / 1200, "ac3": 1536 / 48000, "dts": 512 / 48000}       # at 48 kHz and its multiples
HOLE = 0.05


def holes(src, index):
    """Seconds missing inside an audio track, by the statistics mkvmerge wrote: how long it lasts against how many frames it
    has. 0 when there is no hole or nothing to tell it by."""
    r = run([paths.FFPROBE, "-v", "error", "-select_streams", "a:%d" % index, "-show_entries",
             "stream=codec_name,sample_rate:stream_tags", "-of", "json", str(src)])
    try:
        st = json.loads(r.stdout or "{}")["streams"][0]
        tags = {k.upper(): str(v) for k, v in (st.get("tags") or {}).items()}
        frame, rate = FRAME_SECONDS[st["codec_name"]], int(st["sample_rate"])
        count = int(next(v for k, v in tags.items() if k.startswith("NUMBER_OF_FRAMES")))
        h, m, sec = next(v for k, v in tags.items() if k.startswith("DURATION")).split(":")
    except (ValueError, KeyError, IndexError, StopIteration, TypeError):
        return 0.0
    if rate % 48000 or not any(k.startswith("_STATISTICS_WRITING_APP") and "mkvmerge" in v for k, v in tags.items()):
        return 0.0
    missing = int(h) * 3600 + int(m) * 60 + float(sec) - count * frame
    return missing if missing > HOLE else 0.0


def _surround_ex(src, index):
    """The filter that folds the back centre of a 6.1 track into both surrounds, 3 dB lower."""
    r = run([paths.FFPROBE, "-v", "error", "-select_streams", "a:%d" % index, "-show_entries", "stream=channel_layout", "-of",
             "default=nw=1:nk=1", str(src)])
    sides = {"6.1": ("SL", "SR"), "6.1(back)": ("BL", "BR")}.get((r.stdout or "").strip())
    if not sides:
        raise TrackError("the source does not say how its 7 channels are arranged, so they cannot become 5.1")
    return ",pan=5.1(side)|FL=FL|FR=FR|FC=FC|LFE=LFE|SL=%s+0.707*BC|SR=%s+0.707*BC" % sides


def _deew_mode(e, channels, downmix):
    """The deew options that go with format and channels. They are worked out here and not saved with the plan, so a track
    whose format was changed by hand gets the right ones: without them 7.1 Atmos would come out as 5.1."""
    extra = [str(x) for x in e.get("extra") or []]
    for flag in ("--ddp-mode", "--ddp-atmos-mode"):
        if flag in extra:
            del extra[extra.index(flag):extra.index(flag) + 2]
    wide = channels >= 7 and (not downmix or downmix >= 7)
    if e.get("fmt") == "ddp-atmos":
        return ["--ddp-atmos-mode", "bluray" if wide else "streaming"] + extra
    return (["--ddp-mode", "bluray"] if e.get("fmt") == "ddp" and wide else []) + extra


def _track_commands(e, src, tmp):
    """(description, [(label, command)...], output file or None = whatever appears in tmp) for a track."""
    slot, ti, eng = int(e["track"]), source_index(e), e.get("engine")
    base = "%02d" % (slot + 1)
    if eng == "copy":
        out = tmp / (base + ".mka")
        return "copy " + out.name, [("copy", [
            paths.FFMPEG, "-v", "error", "-y", "-i", src, "-map", "0:a:%d" % ti, "-c", "copy", "-map_metadata", "-1",
            "-map_chapters", "-1", "-avoid_negative_ts", "make_zero", out])], out
    if eng == "flac":
        wav, out = tmp / (base + ".wav"), tmp / (base + ".flac")
        mono = int(e.get("channels") or 0) == 2 and planned_downmix(e) == 1      # of two equal channels: the same samples
        cmd = [paths.FFMPEG, "-hide_banner", "-loglevel", "error", "-stats", "-y", "-i", src, "-map", "0:a:%d" % ti,
               "-map_metadata", "-1", "-af",
               KEEP_TIME + (",pan=mono|c0=0.5*c0+0.5*c1" if mono else "") + ((",aresample=" if mono else ":") + "osf=s16:dither_method=triangular" if (e.get("bits") or 0) > 16 else "")]
        # a WAV header ends at 4 GiB (1.5 hours of 7.1 at 48 kHz); flac reads RF64
        cmd += ["-c:a", "pcm_s16le", "-fflags", "+bitexact", "-rf64", "auto", wav]
        return "FLAC 16 " + out.name, [("ffmpeg -> wav 16", cmd),
                                       ("flac -8", [paths.FLAC, "-8", "-V", "-f", "-o", out, wav])], out
    if eng == "deew":
        channels, downmix = int(e.get("channels") or 0), planned_downmix(e)
        steps, read, stream, before = [], src, ti, _surround_ex(src, ti) if channels == 7 and downmix == 6 else ""
        if (before or holes(src, ti)) and e.get("fmt") != "ddp-atmos":
            # deew decodes without looking at the timestamps, and has no 6.1: it gets a WAV that is right already
            read, stream = tmp / (base + ".rf64.wav"), 0
            steps.append(("wav 24-bit", [paths.FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-map", "0:a:%d" % ti,
                                         "-af", KEEP_TIME + before, "-c:a", "pcm_s24le", "-rf64", "auto", read]))
            channels, downmix = (6, 0) if before else (channels, downmix)
        cmd = [paths.DEEW, "-np", "-f", e["fmt"], "-b", str(e["bitrate"])] + _deew_mode(e, channels, downmix)
        if downmix:
            cmd += ["-dm", str(downmix)]
        cmd += ["-o", tmp, "-on", base, "-ti", str(stream), "-i", read]
        label = "deew %s %d" % (e["fmt"], e["bitrate"])
        return label, steps + [(label, cmd)], None
    if eng == "shim":
        # 3.0 / 4.0: deew has no such layouts. 24-bit RF64 WAV -> dee_shim (DEE) -> .ec3 (DD+) or .ac3 (DD)
        want_dd = e.get("fmt") == "dd"
        mode, ext = ("dd", "ac3") if want_dd else ("ddp", "ec3")
        channels = int(e.get("channels") or 0)
        bitrate = int(e.get("bitrate") or 0)
        if bitrate <= 0:
            bitrate = 224 if want_dd else (1024 if channels >= 4 else 768)
        if want_dd and bitrate not in SHIM_DD_RATES:
            raise TrackError('dee_shim: DD accepts only %s kbps (requested %d)' % (
                ", ".join(str(x) for x in SHIM_DD_RATES), bitrate))
        layout, raw = _shim_layout(src, ti, channels, e.get("layout") or "")
        extended = layout == "6.1"      # AC-3 core plus E-AC-3, like 7.1 from deew
        if extended and want_dd:
            raise TrackError("DD has no 6.1; choose DD+")
        # ffmpeg writes 6.1 with the back centre before the sides (Microsoft order), 6.1(back) after them
        order = "--microsoft-order" if extended and raw != "6.1(back)" else "--unpadded"
        profile = "bluray" if extended else mode
        wav, out = tmp / (base + ".rf64.wav"), tmp / (base + "." + ext)
        # same settings as deew: no normalisation (+2 dB), no DRC, the 256 sample delay removed
        label = "dee_shim %s %s %d" % (mode, layout, bitrate)
        return label, [
            ("wav 24-bit RF64", [paths.FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-map",
                                 "0:a:%d" % ti, "-af", KEEP_TIME, "-c:a", "pcm_s24le", "-ar", "48000", "-rf64", "always", wav]),
            (label, [paths.DEE_SHIM, "ddp_encoder", "--binary", paths.DEE_DDP_ENC, "--layout", layout, order,
                     "--bitrate", str(bitrate), "--", "-e", "%s:drc_profile=none" % profile, "--loudness-management",
                     "measure_only", "--start", "0.005333", "--overwrite", "1", "--input-format", "wav", "-i", wav,
                     "-o", out])], out
    raise TrackError("unknown engine: %s" % eng)


FMT_CODEC = {"ddp": "eac3", "ddp-atmos": "eac3", "dd": "ac3", "aac": "aac", "flac": "flac"}


def _check_track(e, src, out):
    """The converted file must have the planned codec and channels, and the length of the source track."""
    st, seconds = _probe_media(out)
    source, expected = _source_track(src, source_index(e))
    codec = source.get("codec_name") if e.get("engine") == "copy" else FMT_CODEC.get(e.get("fmt") or "")
    if not st.get("codec_name") or (codec and st["codec_name"] != codec):
        raise TrackError("the result is %s instead of %s" % (st.get("codec_name") or "unreadable", codec))
    if e.get("fmt") == "ddp-atmos" and "Atmos" not in str(st.get("profile") or ""):
        raise TrackError("the result has no Atmos")
    channels = int(source.get("channels") or e.get("channels") or 0)
    if planned_downmix(e):
        channels = min(channels or 99, planned_downmix(e))
    got = int(st.get("channels") or 0)
    # a 5.0 source may come back as 5.1; a 7.1 E-AC-3 may be reported by its 5.1 core
    if channels and got and (channels, got) in ((5, 6), (8, 6)):
        print("   note: %d channels planned, ffprobe reports %d" % (channels, got))
    elif channels and got != channels:
        raise TrackError("the result has %d channels instead of %d" % (got, channels))
    slack = min(2.0, max(1.0, expected * 0.1))
    if expected and seconds and abs(seconds - expected) > slack:
        raise TrackError("the result lasts %.1f s, the source track %.1f s" % (seconds, expected))


def _convert_track(e, src, adir):
    """Convert one track in its own temporary folder; the old file is replaced only by a checked result."""
    tmp = adir / ("_tmp%02d" % (e["track"] + 1))
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    try:
        _what, commands, out = _track_commands(e, src, tmp)
        for label, cmd in commands:
            _tool(label, cmd)
        found = [out] if out is not None else [p for p in tmp.iterdir() if p.is_file() and p.suffix.lower() != ".wav"]
        if len(found) != 1 or not found[0].is_file() or not found[0].stat().st_size:
            raise TrackError("expected one output file, found %s" % (
                ", ".join(p.name for p in found if p.is_file()) or "none"))
        _check_track(e, src, found[0])
        final = adir / found[0].name
        os.replace(found[0], final)
        return final
    except OSError as exc:
        raise TrackError(str(exc)) from exc
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


CONVERSION_KEYS = ("engine", "fmt", "bitrate", "downmix", "extra", "layout")


def _save_track(d, e, source=None, **values):
    """Store a finished track in film.json as it is now. False when its settings or its origin changed meanwhile.

    A slot number is used again after its track was removed, so the slot alone does not say which track it is."""
    saved = []

    def change(cfg):
        for cur in cfg.get("audio") or []:
            if cur.get("track") == e["track"]:
                if any((cur.get(k) or None) != (e.get(k) or None) for k in CONVERSION_KEYS) or track_origin(cur) != track_origin(e):
                    return False
                if source is not None and _path_key(entry_source(cfg, cur)[0]) != _path_key(source):
                    return False
                cur.update(values)
                saved.append(cur)
                return None
        return False
    update_film(d, change)
    return bool(saved)


def _ask_commentary_names(cfg, d):
    asked = False
    for e in cfg["audio"]:
        if not e.get("commentary") or not e.get("mkv_name"):
            continue
        if e.get("done") and e.get("file") and (d / e["file"]).is_file():
            continue
        if not asked:
            print('commentary track names (Enter = name from source; you can type another):')
            asked = True
        name = ask('  [%d] commentary' % (e["track"] + 1), e["mkv_name"])
        if name != e["mkv_name"]:
            e["mkv_name"] = name
            _save_track(d, e, mkv_name=name)


def cmd_audio(a):
    """Convert the audio tracks as planned. Each one is saved when it is ready; any failure is the exit code."""
    cfg, d = load_film(a.dir)
    fill_delays(cfg, d)
    adir = d / "audio"
    adir.mkdir(exist_ok=True)
    if not a.dry and not getattr(a, "no_ask", False) and (sys.stdin.isatty() or os.environ.get("FILM_ASK") == "1"):
        _ask_commentary_names(cfg, d)
    failed = []
    for e in cfg.get("audio") or []:
        tag = "[%d] %s %s %s" % (e["track"] + 1, e.get("src"), e.get("label"), e.get("lang"))
        if e.get("done") and e.get("file") and (d / e["file"]).is_file():
            print(tag, '-> already done:', e["file"])
            continue
        if e.get("engine") == "skip":
            print(tag, "-> skip:", e.get("action", ""))
            continue
        if e.get("engine") == "manual":
            print(tag, "-> MANUAL:", e.get("action", ""))
            continue
        source, _ti = entry_source(cfg, e)
        if e.get("added_from") and not source.is_file():
            message = "the file it was added from is missing: %s" % source
            print(tag, "-> ERROR:", message)
            failed.append("%s: %s" % (tag, message))
            continue
        try:
            what, commands, _out = _track_commands(e, source, adir)
            print(tag, "->", what, flush=True)
            if a.dry:
                for _label, cmd in commands:
                    print("   ", " ".join(str(c) for c in cmd))
                continue
            out = _convert_track(e, source, adir)
        except TrackError as exc:
            print("   ERROR: %s" % exc)
            failed.append("%s: %s" % (tag, exc))
            continue
        e.update(file="audio/" + out.name, done=True)
        if _save_track(d, e, source, file=e["file"], done=True):
            print("   -> %s" % out.name)
        else:
            e["done"] = False
            failed.append("%s: its settings changed during the conversion; run film audio again" % tag)
    print('audio done: %d/%d tracks' % (sum(1 for e in cfg["audio"] if e.get("done")), len(cfg["audio"])))
    if failed:
        die("audio failed for %d track%s: %s" % (len(failed), "" if len(failed) == 1 else "s", "; ".join(failed)))


def _path_key(path):
    return os.path.normcase(os.path.abspath(str(path)))


def _join_audio(cfg, entries):
    """Append added tracks to film.json as it is now -> the ones that were not there yet, with their slot."""
    audio = cfg.setdefault("audio", [])
    slot = max([int(x.get("track") or 0) for x in audio], default=-1) + 1
    seen = {track_origin(x) for x in audio if isinstance(x.get("added_from"), dict)}
    joined = []
    for e in entries:
        if track_origin(e) in seen:
            print("already added: %s audio track %d (%s %s)" % (
                e["added_from"]["file"], e["added_from"]["track"] + 1, e.get("src"), e.get("label")))
            continue
        seen.add(track_origin(e))
        joined.append(dict(e, track=slot + len(joined), default=False))
    if all(isinstance(x.get("added_from"), dict) for x in audio) and not any(x.get("default") for x in audio):
        main = next((e for e in joined if not e.get("commentary") and e.get("engine") != "skip"), None)
        if main:                # the film's source has no audio of its own
            main["default"] = True
    audio.extend(joined)
    return joined


def cmd_audio_add(a):
    """Add the audio tracks of another version or cut; they are read from that file, not from the source."""
    cfg, d = load_film(a.dir)
    tier = cfg.get("tier") if cfg.get("tier") in ("compact", "transparent") else "transparent"
    defaults = load_audio_defaults()
    main_key = _path_key(cfg.get("source") or "")
    requested = getattr(a, "file", None) or []
    if isinstance(requested, (str, bytes)):
        requested = [requested]
    found = []
    for raw in requested:
        path = Path(raw).expanduser()
        if not path.is_file():
            die("can't find the audio source file: %s" % path)
        path = path.resolve()
        if _path_key(path) == main_key:
            print('%s is already the film source; its audio tracks are already listed.' % path)
            continue
        streams = [s for s in ffprobe_json(path).get("streams", []) if s.get("codec_type") == "audio"]
        if not streams:
            die("no audio tracks in %s" % path)
        delays = file_audio_delays(path, len(streams))
        entries, _primary = build_audio_entries(streams, tier, defaults)
        entries.sort(key=lambda e: e["track"])
        for i, e in enumerate(entries):
            if e.get("mkv_name") == "Original Mix":
                # This is another version's main mix, not the film source's original mix.
                name = "%s Mix" % e["label"] if e.get("label") not in (None, "", "?") else "Alternate Mix"
                e["desc"] = (e.get("desc") or "").replace("Original Mix", name)
                e["mkv_name"] = name
            e["added_from"] = {"file": str(path), "track": i, "name": path.stem, "delay_ms": delays[i]}
            found.append(e)
    planned = []

    def join(current):          # reading the files took a while: join film.json as it is now
        planned.extend(_join_audio(current, found))
        return bool(planned)
    if found:
        update_film(d, join)
    if not planned:
        print("no audio tracks added")
        return
    print("added %d audio track%s to film.json:" % (len(planned), "" if len(planned) == 1 else "s"))
    for e in planned:
        origin = e["added_from"]
        delay = " — delay %+.3f s" % (origin["delay_ms"] / 1000.0) if origin.get("delay_ms") else ""
        print("  [%d] %s %s %s (%s), from %s audio stream %d%s" % (
            e["track"] + 1, e.get("src"), e.get("label"), e.get("lang"), e.get("mkv_name"),
            origin["name"], int(origin["track"]) + 1, delay))
    print("set Leave out for the ones not needed, then run film audio")


def remove_added_audio(cfg, d, index):
    """Remove one added track from film.json and its generated file under audio/; return (entry, removed path)."""
    audio = cfg.get("audio") or []
    entry = audio[index]
    if not isinstance(entry.get("added_from"), dict):
        die("audio[%d] comes from the film source; set its Output to Leave out instead of removing it" % index)
    audio.pop(index)
    removed = None
    relative = entry.get("file") or ""
    if relative:
        folder = (Path(d) / "audio").resolve()
        path = (Path(d) / relative).resolve()
        if path.parent == folder and path.is_file() and not any(
            other.get("file") and (Path(d) / other["file"]).resolve() == path for other in audio
        ):
            try:
                path.unlink()
                removed = relative
            except OSError as exc:
                print("warning: the row was removed but %s could not be deleted: %s" % (relative, exc))
    return entry, removed


def measure_before_nudge(cfg, d, pairs):
    """delay=+200 counts from the current delay, so a track that was never measured is measured first."""
    if any(re.match(r"(?:audio\.\d+\.)?delay\s*=\s*[+-]", x) for x in pairs):
        fill_delays(cfg, d)


AUDIO_ENGINES = ("copy", "flac", "deew", "skip", "manual", "shim")


def _apply_audio_field(e, key, value):
    """Apply one field to an audio track; return (line, invalidates_output)."""
    if key == "engine":
        if value not in AUDIO_ENGINES:
            die('unknown engine: %s (have: %s)' % (value, ", ".join(AUDIO_ENGINES)))
        invalidate = e.get("engine") != value
        e["engine"] = value
        return "engine=%s" % value, invalidate
    if key == "fmt":
        invalidate = value != (e.get("fmt") or "")
        e["fmt"] = value
        return "fmt=%s" % value, invalidate
    if key == "bitrate":
        try:
            bitrate = int(float(value))
        except ValueError:
            die('bitrate wants an integer')
        if bitrate < 0:
            die('bitrate wants >= 0')
        invalidate = int(e.get("bitrate") or 0) != bitrate
        e["bitrate"] = bitrate
        return "bitrate=%d" % bitrate, invalidate
    if key == "downmix":
        invalidate = value != (e.get("downmix") or "")
        e["downmix"] = value
        return "downmix=%s" % (value or 'empty'), invalidate
    if key == "layout":
        if value and value not in SHIM_CHANNELS:
            die('unknown layout: %s (have: %s)' % (value, ", ".join(SHIM_CHANNELS)))
        invalidate = value != (e.get("layout") or "")
        e["layout"] = value
        return "layout=%s" % (value or 'from the source'), invalidate
    if key in ("delay", "delay_ms"):
        current = added_delay_ms(e)
        relative = key == "delay" and value[:1] in ("+", "-")
        try:
            number = int(value)
        except ValueError:
            die("delay wants whole milliseconds, e.g. delay_ms=12574 or delay=+200")
        new_delay = current + number if relative else number
        e["delay_ms"] = new_delay
        return "delay_ms=%d%s" % (new_delay, (" (%+d ms)" % number) if relative else ""), False
    if key == "mkv_name":
        e["mkv_name"] = value
        return "mkv_name=%s" % value, False
    if key == "desc":
        e["desc"] = value
        return "desc=%s" % (value or 'empty'), False
    if key == "action":
        e["action"] = value
        return "action=%s" % value, False
    if key == "lang":
        if not value:
            die("lang can't be empty")
        e["lang"] = value
        return "lang=%s" % value, False
    if key in ("default", "commentary", "done"):
        flag = _set_bool(value, key)
        e[key] = flag
        return "%s=%s" % (key, "true" if flag else "false"), False
    if key == "file":
        e["file"] = value
        return "file=%s" % (value or 'empty'), False
    die('unknown audio key: %s (engine, fmt, bitrate, downmix, mkv_name, desc, action, lang, default, commentary, done, file, delay_ms)' % key)


def _validate_audio_entry(e):
    if e.get("engine") == "deew":
        if e.get("fmt") == "aac" and int(e.get("channels") or 0) == 1:
            die("AAC from DEE is always stereo; for a mono track choose DD+ or Copy source")
        if not e.get("fmt"):
            die('engine=deew requires fmt (e.g. fmt=ddp)')
        if int(e.get("bitrate") or 0) <= 0:
            die('engine=deew requires bitrate > 0')
    if e.get("engine") == "shim":
        if e.get("fmt") not in ("dd", "ddp"):
            die('engine=shim requires fmt=dd or ddp')
        if int(e.get("bitrate") or 0) <= 0:
            die('engine=shim requires bitrate > 0')


@edits_film
def cmd_audio_set(a):
    """Edit one audio track in film.json (does not start the audio step)."""
    cfg, d = load_film(a.dir)
    audio = cfg.get("audio") or []
    if a.index < 0 or a.index >= len(audio):
        die('audio index %d invalid (track 0..%d)' % (a.index, len(audio) - 1))
    measure_before_nudge(cfg, d, a.set)
    e = audio[a.index]
    changed = []
    invalidate = False
    for kv in a.set:
        if "=" not in kv:
            die('write key=value (e.g. lang=eng bitrate=640 default=false)')
        key, value = kv.split("=", 1)
        line, inv = _apply_audio_field(e, key.strip(), value.strip())
        changed.append(line)
        invalidate = invalidate or inv
    _validate_audio_entry(e)
    if invalidate:
        e["done"] = False
        e["file"] = ""
    save_film(cfg, d)
    print('audio[%d] track %s updated:' % (a.index, e.get("track", a.index)))
    for line in changed:
        print("  " + line)
    if invalidate:
        print('WARNING: engine/fmt/bitrate/downmix changed -> done=false, file=empty; run film audio --no-ask')
    else:
        print('run film mux --no-ask after the track is done')
