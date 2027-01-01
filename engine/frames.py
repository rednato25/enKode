"""Frames for a comparison that are B-frames in every tab, without decoding anything.

VSView looks for them by decoding every tab at a random frame until one fits; with six files that is seconds for each. The
index FFMS2 made of a file has its frames in the order they are shown, with the place of each in the file, which is the
order they are decoded in. A frame that is decoded after one that is shown later is a B-frame; a P or I frame never is."""
from __future__ import annotations

import json
import random
import struct
import zlib
from pathlib import Path

from . import indexing, paths
from .compare import compare_config_for_state
from .config import deinterlace, load_film
from .core import die

COUNT_AT, FRAMES_AT = 0x61, 0x69        # of an index of FFMS2 5 with the video as the first track
FRAME = struct.Struct("<qbqbq8x")       # time, key frame, place in the file, hidden, position; all but the flags as steps


def b_frames(index):
    """One byte for every frame of an index: 1 for a B-frame. None when the file is not laid out as expected."""
    try:
        data = zlib.decompressobj().decompress(Path(index).read_bytes())
        count = struct.unpack_from("<Q", data, COUNT_AT)[0]
        if not data.startswith(b"s\x08\x92S") or not 0 < count <= (len(data) - FRAMES_AT) // FRAME.size:
            return None
        places, time, place = [], 0, 0
        for step, key, further, hidden, _position in FRAME.iter_unpack(data[FRAMES_AT:FRAMES_AT + count * FRAME.size]):
            if key not in (0, 1) or hidden or step < 0:
                return None
            place += further
            places.append(place)
    except (OSError, zlib.error, struct.error):
        return None
    if min(places) < 0 or len(set(places)) != count:
        return None
    out, first = bytearray(count), places[-1]
    for n in range(count - 1, -1, -1):
        out[n] = places[n] > first
        first = min(first, places[n])
    return out


def _frame_in(offset, points, n):
    """The frame of a file that its tab shows at n."""
    for frame, seen in reversed(points):
        if n >= frame:
            return n - frame + seen + offset
    return n + offset


def shared_b_frames(tabs, count, rng=random):
    """`count` frames spread over the film that are B-frames in every tab; tabs: [(b_frames, offset, sync points)]."""
    length = len(tabs[0][0])
    first, last = int(length * 0.04), int(length * 0.93)        # without the logos and the end credits
    found, part = [], (last - first) / count
    for i in range(count):
        low, high = int(first + i * part), int(first + (i + 1) * part)
        tries = list(range(low, max(high, low + 1)))
        rng.shuffle(tries)
        for n in tries:
            if all(0 <= (k := _frame_in(offset, points, n)) < len(kinds) and kinds[k] for kinds, offset, points in tabs):
                found.append(n)
                break
    return found


def comparison_tabs(cfg, d):
    """([(b_frames, offset, points)], [what is left out and why]) of the comparison of this film."""
    import compare_tool
    config = compare_config_for_state(cfg, d) or {}
    final = d / (cfg["name"] + ".mkv")
    inputs = [] if deinterlace(cfg) else [compare_tool.InputSpec(cfg["source"])]
    inputs += [compare_tool.InputSpec(str(final))] + [compare_tool.parse_input_arg(x) for x in config.get("extra") or []]
    tabs, out, rate = [], [], None
    for spec in inputs:
        path, kinds, why = Path(spec.path_text), None, ""
        if not path.is_file():
            why = "the file is not there"
        elif any(len(move) == 2 for move in spec.moves):
            why = "its sync points are looked for in the pictures; Align automatically makes them exact"
        elif not indexing.adopt(path) or (kinds := b_frames(indexing.index_path(path))) is None:
            why = "it has no frame index yet; open the comparison once"
        else:
            fps = compare_tool.parse_fps(compare_tool.probe_media(path, paths.FFPROBE)[2])
            rate = rate or fps
            if fps != rate:
                why = "it has another frame rate"
        if why:
            out.append("%s: %s" % (spec.label or path.name, why))
        else:
            tabs.append((kinds, spec.offset, [tuple(move[:2]) for move in sorted(spec.moves)]))
    return tabs, out


def cmd_compare_frames(a):
    """Print frames for VSView -> Add multiple frames."""
    cfg, d = load_film(a.dir)
    tabs, out = comparison_tabs(cfg, d)
    if not tabs:
        die("no file of the comparison can be read: %s" % "; ".join(out))
    frames = shared_b_frames(tabs, max(1, min(200, a.count)))
    if a.json:
        print(json.dumps({"frames": frames, "files": len(tabs), "left_out": out}, ensure_ascii=False))
        return
    print(frames)
    for line in out:
        print("not checked: %s" % line)
