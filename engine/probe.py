"""Reading a source: ffprobe, Dolby Vision info, release-name parts, chapters, bitrate."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import tempfile
from fractions import Fraction
from pathlib import Path

from . import paths
from .core import atomic_write_text, die, run


def src_video_expected_bytes(cfg):
    """Approximate size of the source video ES (the bitrate from the track tag * duration).
    Used to catch a cut/incomplete full.hevc before we encode from it."""
    try:
        src = Path(cfg["source"])
        r = subprocess.run([str(paths.FFPROBE), "-v", "error", "-select_streams", "v:0", "-show_entries",
                            "stream_tags=title", "-of", "default=nw=1:nk=1", str(src)],
                           capture_output=True, text=True, timeout=60)
        m = re.search(r"(\d+)\s*kbps", r.stdout or "")
        inf = cfg.get("info") or {}
        fps = str(inf.get("fps") or "")
        fr = inf.get("frames")
        dur = None
        if fr and fps:
            a = fps.split("/")
            f = (float(a[0]) / float(a[1])) if len(a) == 2 else float(fps)
            if f > 0:
                dur = float(fr) / f
        if m and dur:
            return int(int(m.group(1)) * 1000 / 8 * dur)
    except Exception:
        pass
    return None


# ---------------------------------------------------------------- source probe
def ffprobe_json(path):
    r = run([paths.FFPROBE, "-v", "error", "-show_streams", "-show_format", "-show_chapters", "-of", "json", path])
    try:
        return json.loads(r.stdout or "{}")
    except Exception:
        die('ffprobe returned something unexpected for ' + str(path))
    return {}


def parse_fps(s):
    try:
        return Fraction(s)
    except Exception:
        return Fraction(24000, 1001)


def probe_source(src: Path):
    j = ffprobe_json(src)
    v = next((s for s in j.get("streams", []) if s.get("codec_type") == "video"), None)
    if not v:
        die("can't find video track in " + str(src))
    fps = parse_fps(v.get("r_frame_rate") or v.get("avg_frame_rate") or "24000/1001")
    interlaced = v.get("field_order") in ("tt", "bb", "tb", "bt")
    if interlaced and fps > 31:     # 1080i whose rate counts fields; some files round it (19001/317)
        fps = min((Fraction(25), Fraction(30000, 1001), Fraction(30)), key=lambda x: abs(x - fps / 2))
    frames = int(v.get("nb_frames") or 0)
    tags = {k.upper(): str(x) for k, x in (v.get("tags") or {}).items()}
    if frames <= 0:
        nf = next((tags[k] for k in tags if k.startswith("NUMBER_OF_FRAMES")), "")
        frames = int(nf) if nf.isdigit() else 0
    seconds = float((j.get("format") or {}).get("duration") or 0)
    if seconds and frames and not v.get("nb_frames") and not 1 / 3 < frames / float(fps) / seconds < 3:
        frames = 0              # a piece cut out of a film still carries the count of the whole film
    counted = frames > 0        # by whoever wrote the file; else it is worked out from the length below
    if interlaced and seconds and frames > 1.5 * seconds * fps:     # the tag can count fields too
        frames //= 2
    if frames <= 0:
        dur = 0.0
        sd = next((tags[k] for k in tags if k.startswith("DURATION")), "")
        m = re.match(r"(\d+):(\d+):([\d.]+)", sd)
        if m:
            dur = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
        if dur <= 0:
            dur = float(v.get("duration") or 0) or float((j.get("format") or {}).get("duration") or 0)
        frames = int(round(dur * float(fps)))
    dvp = None
    for sd in (v.get("side_data_list") or []):
        if "dv_profile" in sd:
            dvp = int(sd["dv_profile"])
    cll = None
    md = None
    length = next((tags[k] for k in tags if k.startswith("DURATION")), "")
    m = re.match(r"(\d+):(\d+):([\d.]+)", length)
    for sd in (v.get("side_data_list") or []):
        if "max_content" in sd and "max_average" in sd:
            cll = (int(sd["max_content"]), int(sd["max_average"]))
        if "red_x" in sd and "max_luminance" in sd:
            # ffprobe prints fractions ("13250/50000"); x265 wants 0.00002 and 0.0001 cd/m2 steps
            def step(key, scale, missing="0"):
                return round(Fraction(str(sd.get(key, missing))) * scale)
            xy = [step(c + "_" + axis, 50000) for c in ("green", "blue", "red", "white_point") for axis in "xy"]
            md = "G(%d,%d)B(%d,%d)R(%d,%d)WP(%d,%d)L(%d,%d)" % (
                *xy, step("max_luminance", 10000), step("min_luminance", 10000, "1/10000"))
    audio = [s for s in j.get("streams", []) if s.get("codec_type") == "audio"]
    subs = [s for s in j.get("streams", []) if s.get("codec_type") == "subtitle"]
    return {
        "raw": j,
        "width": int(v["width"]), "height": int(v["height"]),
        "fps": "%d/%d" % (fps.numerator, fps.denominator),
        "fps_f": float(fps), "frames": frames, "frames_counted": counted,
        "vcodec": v.get("codec_name"), "vprofile": v.get("profile"),
        "hdr10": (v.get("color_transfer") == "smpte2084"),
        "dv_profile": dvp, "cll": cll, "md": md,
        "audio": audio, "subs": subs,
        "chapters": j.get("chapters", []),
        "duration": float((j.get("format") or {}).get("duration") or 0),
        # of the video track alone, when the file says it: length_problem compares it with the frames
        "video_seconds": int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3)) if m else None,
        "sar": str(v.get("sample_aspect_ratio") or ""),
    }


def odd_pixels(sar):
    """Is this sample aspect ratio ("4:3") something else than square? Unknown and rounding count as square."""
    m = re.fullmatch(r"(\d+)[:/](\d+)", str(sar or ""))
    return bool(m and int(m.group(1)) and int(m.group(2)) and abs(int(m.group(1)) / int(m.group(2)) - 1) > 0.01)


def picture_class(width, height):
    """The resolution a release name has for a picture of this size, also when its bars are already cropped."""
    for lines, wide, high in ((2160, 2000, 1100), (1080, 1300, 730), (720, 1100, 580)):
        if width > wide or height > high:
            return lines
    return 576 if height > 480 else 480


# ---------------------------------------------------------------- DV (RPU)
def find_rpu(src: Path):
    for d in (Path(str(src) + "_temp"), src.parent / (src.stem + ".mkv_temp")):
        p = d / "HDRDVmetadata.rpu"
        if p.is_file() and p.stat().st_size > 1024:
            return p
    return None


def parse_dv_info(rpu: Path):
    r = run([paths.DOVI, "info", "-i", rpu, "-s"])
    out = r.stdout + r.stderr
    d = {}
    m = re.search(r"Profile:\s*(\d+)(?:\s*\((FEL|MEL)\))?", out)
    if m:
        d["profile"] = int(m.group(1))
        d["el"] = (m.group(2) or "").upper()
    m = re.search(r"L1\):\s*MaxCLL:\s*([\d.]+)\s*nits,\s*MaxFALL:\s*([\d.]+)", out)
    if m:
        d["l1_cll"] = float(m.group(1)); d["l1_fall"] = float(m.group(2))
    m = re.search(r"L5 offsets:\s*top=(\d+),\s*bottom=(\d+),\s*left=(\d+),\s*right=(\d+)", out)
    if m:
        d["l5"] = {"top": int(m.group(1)), "bottom": int(m.group(2)), "left": int(m.group(3)), "right": int(m.group(4))}
    elif re.search(r"L5 offsets:.*\d\.\.\d", out):      # top=0..276: another picture height in some scenes
        d["l5_varies"] = True
    m = re.search(r"Frames:\s*(\d+)", out)
    if m:
        d["frames"] = int(m.group(1))
    return d


def dv_info(src: Path, work: Path, seek: int = 600):
    rpu = find_rpu(src)
    full_rpu = bool(rpu)
    if not rpu:
        # A private folder: creation runs next to other films, and a leftover RPU of another film must never be read.
        work.mkdir(parents=True, exist_ok=True)
        tmp = Path(tempfile.mkdtemp(prefix="_probe-", dir=work))
        seg, es, rpu = tmp / "probe.mkv", tmp / "probe.hevc", tmp / "probe.rpu"
        run([paths.FFMPEG, "-v", "error", "-ss", str(int(seek)), "-t", "10", "-i", str(src), "-map", "0:v", "-c", "copy", "-y", str(seg)])
        run([paths.FFMPEG, "-v", "error", "-i", str(seg), "-c:v", "copy", "-bsf:v", "hevc_mp4toannexb", "-f", "hevc", "-y", str(es)])
        run([paths.DOVI, "extract-rpu", "-i", str(es), "-o", str(rpu)])
        d = parse_dv_info(rpu) if rpu.is_file() else None
        shutil.rmtree(tmp, ignore_errors=True)
        if d is None:
            return None
    else:
        d = parse_dv_info(rpu)
    d["_full_rpu"] = full_rpu
    return d


# ---------------------------------------------------------------- release name
EDITION_WORDS = [r"(?:\d+th\.)?Anniversary\.Edition", r"Collectors\.Edition", r"Criterion(?:\.Collection)?", r"4K\.Remaster(?:ed)?", "Remastered",
                 r"Open\.Matte", r"Extended\.(Cut|Edition)", "Extended", r"Directors\.Cut", r"Final\.Cut", r"Theatrical\.Cut",
                 "Theatrical", r"Ultimate\.(Cut|Edition)", r"Special\.Edition", "Uncut", "Unrated", "IMAX"]


def to_dot_name(s: str) -> str:
    s = re.sub(r"\[[^\]]*\]", " ", s)
    s = re.sub(r"[\u2019\u2018'\"]", "", s)
    s = s.replace("&", " and ")
    s = re.sub(r"[:;,!?()]", " ", s)
    s = re.sub(r"[\s_]+", ".", s)
    s = re.sub(r"\.{2,}", ".", s)
    return s.strip(".- ")


VIDEO_EXTENSIONS = {"mkv", "mk3d", "mp4", "m4v", "m2ts", "mts", "ts", "avi", "mov", "wmv", "webm", "mpg", "mpeg", "vob"}
# Folders that collect downloads: never the title of a series.
COLLECTION_FOLDERS = {"torrents", "torrent", "downloads", "download", "sources", "source", "mine", "videos", "video",
                      "movies", "films", "series", "tv", "remux", "remuxes", "stream", "bdmv", "work", "webdl"}

_TECH = re.compile(r"(?i)\.(2160p|1080p|1080i|720p|576p|576i|480p|480i|4K(?!\.Remaster)|UHD|Blu-?Ray|BDRemux|BDRip|REMUX|"
                   r"WEB-?DL|WEBRip|HDTV|DVD\w*|AVC|HEVC|VC-1|MPEG-?2|x264|x265|H\.?26[45]|DTS|TrueHD|DDP?\d|"
                   r"AC3|FLAC|LPCM|AAC|HDR\w*|DV|DoVi)(\.|-|$)")
_YEAR = re.compile(r"(?<=\.)(19\d\d|20\d\d)(?=\.|$)")
_SEASON = re.compile(r"(?i)(?:^|[. _-])(?:S|Season[. _-]*|Series[. _-]*)(\d{1,2})(?=$|[. _-])")
# S01E01, S01E01-E02, S01E01-02, S01.E01
_EPISODE = re.compile(r"(?i)(?:^|[. _\[(-])S(\d{1,2})[. _-]?(E\d{1,3}(?:-?E\d{1,3}|-\d{1,3})*)(?=$|[. _\])-])")
# 1x01 | Season 1 Episode 1 | Episode 1, Ep 01, ep1 | E01; an optional second number makes a double episode
_LOOSE_EPISODES = tuple(re.compile(r"(?i)(?:^|[._-])" + rx + r"(?=$|[._-])") for rx in (
    r"(?P<s>\d{1,2})x(?P<e>\d{2,3})(?:-(?:\d{1,2}x)?(?P<e2>\d{2,3}))?",
    r"(?:Season|Series)[._-]*(?P<s>\d{1,2})[._-]+Ep(?:isode)?[._-]*(?P<e>\d{1,3})(?P<e2>(?!))?",
    r"(?P<s>(?!))?Ep(?:isode)?[._-]*(?P<e>\d{1,3})(?:-(?:Ep?)?(?P<e2>\d{1,3}))?",
    r"(?P<s>(?!))?E(?P<e>\d{2,3})(?:-E?(?P<e2>\d{2,3}))?"))
# Only for files known to belong to a series: "Kill Bill Part 1" and "12.mkv" are films otherwise.
_SERIES_EPISODES = tuple(re.compile(r"(?i)" + rx) for rx in (
    r"(?:^|[._-])(?P<s>(?!))?(?:Part|Pt)[._-]*(?P<e>\d{1,2})(?P<e2>(?!))?(?=$|[._-])",
    r"^(?P<s>(?!))?(?P<e>\d{1,3})(?P<e2>(?!))?$"))


def strip_video_ext(name: str) -> str:
    stem, _dot, ext = name.rpartition(".")
    return stem if stem and ext.lower() in VIDEO_EXTENSIONS else name


def _split_year(text):
    """("Title", "1985") from "Title.1985"; the year must be the last word."""
    m = re.search(r"(?:^|\.)((?:19|20)\d\d)$", text)
    return (text[:m.start()].strip(".- "), m.group(1)) if m else (text, "")


def _series_folder(folder):
    """What the parent folder says about a series: {title, year, season}, each empty when unknown."""
    out = {"title": "", "year": "", "season": ""}
    if not folder or not Path(folder).name:
        return out
    folder = Path(folder)
    n = to_dot_name(folder.name)
    m = _TECH.search(n)
    n = n[:m.start()] if m else n
    season = _SEASON.search(n)
    if season:
        out["season"] = "S%02d" % int(season.group(1))
        after = _YEAR.search(n[season.end():])
        n = n[:season.start()].strip(".- ")
        if not n:   # "Season 2" inside the series folder
            above = _series_folder(folder.parent)
            return dict(above, season=out["season"])
        out["title"], out["year"] = _split_year(n)
        if not out["year"] and after:
            out["year"] = after.group(1)
    else:
        n = re.sub(r"(?<=\.)((?:19|20)\d\d)-(?:19|20)\d\d$", r"\1", n)   # 1975-1978: the first year
        years = list(_YEAR.finditer(n))
        out["title"] = n[:years[-1].start()].strip(".- ") if years else n
        out["year"] = years[-1].group(1) if years else ""
    if out["title"].strip("_").lower() in COLLECTION_FOLDERS:
        out.update(title="", year="")
    return out


def _find_episode(stem, series):
    """(dotted text before the tag, "S01" or "", "E01" or "E01-E02") or None when the file is not an episode."""
    m = _EPISODE.search(stem)
    if m:
        number = re.sub(r"-(?=\d)", "-E", m.group(2).upper())
        return to_dot_name(stem[:m.start()]), "S%02d" % int(m.group(1)), number
    n = to_dot_name(stem)
    tech = _TECH.search(n)
    n = n[:tech.start()] if tech else n
    for rx in _LOOSE_EPISODES + (_SERIES_EPISODES if series else ()):
        m = rx.search(n)
        if not m:
            continue
        before = n[:m.start()].strip(".- ")
        # Title, number, then the year is a film: "Star.Wars.Episode.1.The.Phantom.Menace.1999", "10x10.2018".
        if (before or rx is _LOOSE_EPISODES[0]) and not series and not _YEAR.search("." + before) and _YEAR.search(n[m.end():]):
            continue
        season = "S%02d" % int(m.group("s")) if m.group("s") else ""
        own = _SEASON.search(before)
        if own and own.end() == len(before) and not season:
            season, before = "S%02d" % int(own.group(1)), before[:own.start()].strip(".- ")
        number = "E%02d" % int(m.group("e")) + ("-E%02d" % int(m.group("e2")) if m.group("e2") else "")
        return before, season, number
    return None


def release_parts(src_name: str, folder=None, series=False):
    """The parts of a release name that come from the source's file name and, for episodes, its folder.

    Returns dotted strings, empty when unknown: title, year, edition, season ("S01"), number ("E01", "E01-E02"),
    episode (season + number) and base (title.year.episode). An episode without a season gets S01. The parent
    folder fills in what an episode's file name leaves out: title, year (when the title is the same) and season.
    series=True also reads "Part 1" and "01" as episodes; a folder with a season in its name does the same."""
    stem = strip_video_ext(src_name)
    n = to_dot_name(stem)
    m = _TECH.search(n)
    head = n[:m.start()] if m else (re.sub(r"-[A-Za-z0-9]+$", "", n) if _YEAR.search(n.rpartition("-")[0]) else n)
    title_part, rest, year = head, "", ""
    aka = re.match(r"(?i)^(.*?)\.AKA\.(.*)$", head)
    if aka:
        ys = list(_YEAR.finditer(head))
        if ys:
            year = ys[-1].group(1)
        right = aka.group(2)
        ry = re.search(r"(^|\.)(19\d\d|20\d\d)(\.|$)", right)
        if ry:
            rest = right[ry.end():].strip(".")
            right = right[:ry.start()]
        title_part = right if right else re.sub(r"\.%s$" % year, "", aka.group(1))
    else:
        ys = list(_YEAR.finditer(head))
        if ys:
            y = ys[-1]
            year = y.group(1)
            title_part = head[:y.start()].strip(".")
            rest = head[y.end():].strip(".")
    # all of them, in the order of the file name: "Remastered.Extended.Cut"; a longer one hides the word inside it
    said, editions = "." + rest + ".", []
    for e in EDITION_WORDS:
        em = re.search(r"(?i)\.(%s)(?=\.)" % e, said)
        if em:
            editions.append((em.start(), em.group(1)))
            said = said[:em.start(1)] + "#" * len(em.group(1)) + said[em.end(1):]
    edition = ".".join(word for _at, word in sorted(editions))
    # Episodes have their own identity after the series title/year. Without it every episode of a show with a
    # premiere year would propose the same name and collide.
    season = number = ""
    from_folder = _series_folder(folder)
    episode = _find_episode(stem, series or bool(from_folder["season"]))
    if episode:
        before, season, number = episode
        season = season or from_folder["season"] or "S01"
        title_part, year = _split_year(before)
        if not title_part:
            title_part, year = from_folder["title"], year or from_folder["year"]
        elif not year and title_part.lower() == from_folder["title"].lower():
            year = from_folder["year"]
    elif re.fullmatch(r"(?i)(?:Part|Pt)\.?\d{1,2}", n) and from_folder["title"]:
        title_part, year = "%s.%s" % (from_folder["title"], n), from_folder["year"]
    return {"title": title_part, "year": year, "edition": edition, "season": season, "number": number,
            "episode": season + number, "base": ".".join(x for x in (title_part, year, season + number) if x).strip(".")}


def join_release_name(parts):
    """The release name for the parts `film suggest-names` returns. Whoever edits the parts joins them the same way:

        title . year . season+episode . edition . resolution . source . hdr . audio . codec-group

    Empty parts are left out together with their dot; season and episode stick together (S01E01)."""
    tokens = [parts.get("title"), parts.get("year"), (parts.get("season") or "") + (parts.get("episode") or ""),
              parts.get("edition"), parts.get("resolution"), parts.get("source"), parts.get("hdr"), parts.get("audio"),
              parts.get("codec")]
    return ".".join(str(x) for x in tokens if x) + "-" + str(parts.get("group") or "")


def write_qpfile(chapters, fps_f, out: Path):
    """An IDR frame at every chapter. fps_f is the frame rate of the encode, not of the source."""
    return _write_qp_frames([float(ch.get("start_time") or 0) for ch in chapters or []], fps_f, out)


def _write_qp_frames(times, fps_f, out):
    frames = list(dict.fromkeys(int(round(t * fps_f)) for t in times))
    if 0 not in frames:
        frames.insert(0, 0)
    out.write_text("".join("%d I\n" % n for n in frames), encoding="ascii", newline="\n")
    return len(frames)


def chapter_times(xml: Path):
    """Start of every chapter in chapters.xml, in seconds; [] when there is none."""
    try:
        text = Path(xml).read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return []
    return [int(h) * 3600 + int(m) * 60 + float(s)
            for h, m, s in re.findall(r"<ChapterTimeStart>\s*(\d+):(\d+):([\d.]+)\s*</ChapterTimeStart>", text)]


def refresh_qpfile(d, fps_f):
    """Bring qpfile.txt to the frame rate of the encode; returns what to tell the user, or None.

    Deinterlacing can change the frame rate after the film was created, and older versions counted the fields of some
    1080i sources: the IDR frames then miss every chapter. Such a file is this one times a constant, so it is written
    again. A file edited by hand is kept."""
    path, times = Path(d) / "qpfile.txt", chapter_times(Path(d) / "chapters.xml")
    try:
        have = [int(x) for x in re.findall(r"(?m)^\s*(\d+)\s+\w", path.read_text(encoding="ascii", errors="replace"))]
    except OSError:
        return None
    want = list(dict.fromkeys([int(round(t * fps_f)) for t in times]))
    if 0 not in want:
        want.insert(0, 0)
    if not times or set(want) <= set(have):
        return None
    if len(have) == len(want) and have[-1] and max(times):
        rate = have[-1] / max(times)
        if all(abs(n - t * rate) <= 1.5 for n, t in zip(sorted(have), sorted({0.0, *times}))):
            _write_qp_frames(times, fps_f, path)
            return "qpfile.txt was made for %.3f fps: written again for %.3f fps" % (rate, fps_f)
    return "WARNING: %d of %d chapters have no IDR frame in qpfile.txt, which was edited by hand; Chapters can write it again" % (
        len(set(want) - set(have)), len(want))


def probe_chapters_count(src: Path):
    """How many chapters the source has (ffprobe), None if they cannot be read."""
    try:
        r = subprocess.run([str(paths.FFPROBE), "-v", "error", "-show_chapters", "-of", "json", str(src)],
                           capture_output=True, text=True, timeout=120)
        return len(json.loads(r.stdout or "{}").get("chapters") or [])
    except Exception:
        return None


def first_packet_pts(path, selector):
    """First packet timestamp of one stream, in seconds; None when the file/stream cannot be read."""
    try:
        r = run([paths.FFPROBE, "-v", "error", "-select_streams", selector, "-show_entries", "packet=pts_time",
                 "-read_intervals", "%+#1", "-of", "default=nw=1:nk=1", str(path)])
    except Exception:
        return None
    for line in (r.stdout or "").splitlines():
        try:
            return float(line.strip().rstrip(","))
        except ValueError:
            pass
    return None


def picture_start_ms(src):
    """When the picture of a source starts, in ms. The encode starts at zero, so whatever keeps the times of the source
    (its subtitles, its chapters) has to move by this; 0 for the few milliseconds of a B-frame delay."""
    start = int(round((first_packet_pts(src, "v:0") or 0) * 1000))
    return start if abs(start) > 50 else 0


def move_chapters(xml, ms):
    """Every time in a chapters.xml `ms` earlier, not before zero."""
    def earlier(m):
        h, mi, s = m.group(2).split(":")
        t = max(0.0, int(h) * 3600 + int(mi) * 60 + float(s) - ms / 1000)
        return "%s%02d:%02d:%012.9f%s" % (m.group(1), t // 3600, t // 60 % 60, t % 60, m.group(3))
    text = Path(xml).read_text(encoding="utf-8-sig", errors="replace")
    atomic_write_text(xml, re.sub(r"(<ChapterTime(?:Start|End)>\s*)(\d+:\d+:[\d.]+)(\s*<)", earlier, text))


def extract_chapters_xml(src: Path, d: Path):
    dst = d / "chapters.xml"
    if dst.is_file() and dst.stat().st_size > 100:
        return dst
    # StaxRip leaves the chapters in <src>_temp\*_chapters.xml
    tmp = Path(str(src) + "_temp")
    if tmp.is_dir():
        cand = sorted(tmp.glob("*_chapters.xml"))
        if cand:
            shutil.copyfile(cand[0], dst)
            return _from_picture_start(src, dst)
    r = run([paths.MKVEXTRACT, str(src), "chapters", str(dst)])
    if dst.is_file() and dst.stat().st_size > 100:
        return _from_picture_start(src, dst)
    print("   (couldn't extract chapters: %s)" % (r.stderr or "").strip()[:200])
    return None


def _from_picture_start(src, xml):
    late = picture_start_ms(src)
    if late:
        move_chapters(xml, late)
        print("   the picture of the source starts at %.3f s: the chapters were moved to match the encode" % (late / 1000))
    return xml


def source_video_kbps(path):
    """Bitrate of the source video track (kb/s): the BPS tag from the MKV, else bit_rate from ffprobe."""
    if not path or not Path(path).is_file():
        return None
    r = run([paths.FFPROBE, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=bit_rate:stream_tags",
             "-of", "json", str(path)])
    try:
        sv = (json.loads(r.stdout or "{}").get("streams") or [{}])[0]
    except ValueError:
        return None
    tags = {k.upper(): v for k, v in (sv.get("tags") or {}).items()}
    for v in (tags.get("BPS"), tags.get("BPS-ENG"), sv.get("bit_rate")):
        try:
            if v and float(v) > 0:
                return float(v) / 1000.0
        except ValueError:
            pass
    return None


def title_from_name(name):
    parts = str(name).replace("_", ".").split(".")
    for i, q in enumerate(parts):
        if re.fullmatch(r"(19|20)\d\d", q) and i > 0:
            return " ".join(parts[:i]) + " (" + q + ")"
    return ""
