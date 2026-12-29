"""Dirty edge lines over the whole film: where they start and stop, and what repairs each part.

One frame about every six seconds is measured. The parts are found by optimal partitioning, so a stretch of a few
minutes in the middle of a clean film is seen; an average over the film would hide it. This runs in the VapourSynth
Python and imports numpy and vapoursynth only when used."""
from __future__ import annotations

SIDES = ("top", "bottom", "left", "right")
LINES = 3              # the outer lines the original measurement needs; a dirty band may continue beyond them
DEPTH = 6              # lines measured: the ones further in tell a dirty line from a dark edge of the picture
MAX_LINES = 16         # a thick dirty band can reach this far into the picture
OK = 3.0               # accepted deviation, in percent
BLACK = 40.0           # below this there is too little left in a line to scale up: it is copied from its neighbour
BLOCKS = 12            # pieces of a line that are compared with each other
ALONG = 0.6            # share of these pieces that are off by the same amount
CLEAR = 12.0           # a smaller deviation has to last a minute and a half
BRIGHT_EDGE = 6.0      # a brighter outermost line counts even when its strength varies between scenes
PERSISTENT = 0.7       # share of frames in which that bright line is visibly above the inside
BRIGHT_FRAMES = 8      # measured frames needed for that case; dark scenes provide no measurement
WIDE_OK = 2.0          # an inner line this far from the clean picture belongs to an already dirty edge
WIDE_SPREAD = 2.7      # but its deviation has to be steady across the film, not follow the lighting of each scene
WIDE_FRAMES = 8        # a few samples cannot tell a wide band from a few dark corners of one scene
FAR_START = 24         # clean interior used to measure the width of a dirty band
FAR_COUNT = 16
DEEP = DEPTH           # a measured row: old levels, the deep levels of every line, then the along shares
SHARE = DEEP + MAX_LINES
ROW_WIDTH = SHARE + LINES
SECONDS = 6.0          # between two measured frames
MOST = 1500            # measured frames
SHORTEST = 4           # measured frames in a part
PENALTY = 220.0        # what one more part has to gain


def line_levels(np, plane, black):
    """4 x ROW_WIDTH measured levels, NaN where it is too dark.

    Levels are percentages, the median over the pixels of a line, so a face or a lamp at the edge does not count
    as a defect. The first DEPTH compare with the lines just inside; DEEP: stores the levels of as many as
    MAX_LINES against the farther interior, so a wide ringing band is not hidden by its own baseline; SHARE:
    holds the along-line shares of the outer LINES."""
    out = np.full((4, ROW_WIDTH), np.nan, np.float32)
    for i, lines in enumerate((plane, plane[::-1], plane.T, plane.T[::-1])):
        near = lines[:FAR_START + FAR_COUNT].astype(np.float32) - black
        inside = near[DEPTH:16].mean(0)
        lit = inside > black * 0.75
        if lit.sum() < lit.size * 0.25:
            continue
        ratio = np.median(near[:DEPTH, lit] / inside[lit], axis=1) * 100
        base = (ratio[LINES + 1] + ratio[LINES + 2]) / 2       # a gradient of the picture is in all lines
        if base <= 40:
            continue
        out[i, :DEPTH] = level = ratio / base * 100
        # The share of the line that is off by about the same: all of it for dirt, a piece of it for a dark corner.
        pieces = [np.median(near[:LINES, x] / inside[x], axis=1) / base * 1e4 - 100
                  for x in np.array_split(np.where(lit)[0], BLOCKS)]
        off = level[:LINES] - 100
        with np.errstate(divide="ignore", invalid="ignore"):
            part = np.array(pieces) / off
        out[i, SHARE:SHARE + LINES] = ((part > 0.5) & (part < 1.6)).mean(0)
        far = near[FAR_START:FAR_START + FAR_COUNT].mean(0)
        deep_lit = far > black * 0.75
        if deep_lit.sum() >= deep_lit.size * 0.25:
            ratios = np.median(near[:FAR_START + FAR_COUNT, deep_lit] / far[deep_lit], axis=1) * 100
            anchor = np.median(ratios[FAR_START:FAR_START + FAR_COUNT])
            if anchor > 40:
                out[i, DEEP:DEEP + MAX_LINES] = ratios[:MAX_LINES] / anchor * 100
    return out


def _smooth(np, y, k=2):
    pad = np.pad(y, ((k, k), (0, 0)), mode="edge")
    return np.median(np.stack([pad[i:len(pad) - 2 * k + i] for i in range(2 * k + 1)]), axis=0)


def partition(np, y, penalty=PENALTY, shortest=SHORTEST):
    """Best cuts of the rows of y into parts with a constant level (exact, least squares + a penalty per part)."""
    n = len(y)
    if n < 2 * shortest:
        return [(0, n)]
    y = _smooth(np, np.clip(y, 0, 130))
    s1 = np.vstack([np.zeros(y.shape[1]), np.cumsum(y, 0)])
    s2 = np.concatenate([[0.0], np.cumsum((y * y).sum(1))])
    best = np.full(n + 1, np.inf)
    best[0], back = -penalty, np.zeros(n + 1, int)
    for end in range(shortest, n + 1):
        start = np.arange(0, end - shortest + 1)
        size = end - start
        cost = s2[end] - s2[start] - ((s1[end] - s1[start]) ** 2).sum(1) / size
        total = best[start] + cost + penalty
        i = int(np.argmin(total))
        best[end], back[end] = total[i], start[i]
    cuts, end = [], n
    while end > 0:
        cuts.append((int(back[end]), end))
        end = int(back[end])
    return cuts[::-1]


def dirty_lines(np, rows):
    """{line: level} of the lines that need a repair in a part (rows: frames x ROW_WIDTH); {-1: level} when more
    lines than the outer LINES are off, as with a black bar that is there for a few scenes only."""
    if len(rows) < SHORTEST:
        return {}
    level = np.median(rows, 0)
    spread = np.median(np.abs(rows - level), 0)
    off = np.abs(level[:DEPTH] - 100)
    worst = int(np.argmax(off[:LINES]))
    # A white edge line can be present in most scenes while its strength follows the picture:
    # additive dirt is a larger percentage over dark areas than over bright ones. The line's
    # relative spread is then high and it matches only parts of the line, although it is
    # still brighter in almost every frame. Accept that persistent sign on the outermost line.
    persistent_bright = (
        worst == 0
        and len(rows) >= BRIGHT_FRAMES
        and level[0] >= 100 + BRIGHT_EDGE
        and float((rows[:, 0] >= 100 + OK).mean()) >= PERSISTENT
    )
    # Dirt is the same in every frame and along the whole line. The picture is not, whatever its corners look like.
    if (off[worst] <= OK or level[SHARE + worst] < ALONG or spread[worst] > max(2.5, 0.12 * off[worst])
            or (off[worst] < CLEAR and len(rows) < 15)) and not persistent_bright:
        return {}
    if off[LINES] > 0.5 * off[worst]:
        return {-1: float(level[0])} if off[0] > 60 and level[SHARE] > 0.9 else {}
    bad = {k: float(level[k]) for k in range(LINES) if off[k] > OK}
    # Once the outer lines are dirty, ringing can continue for several pixels. Measure it against the clean far
    # interior instead of the lines next to the edge, which are dirty too. Only a steady deviation belongs to the
    # dirt: natural lighting near the border changes from scene to scene, so its spread is large. A normal soft
    # picture edge alone never starts this.
    if len(rows) >= WIDE_FRAMES:
        deep_rows = rows[:, DEEP:DEEP + MAX_LINES]
        deep = np.nanmedian(deep_rows, axis=0)
        deep_spread = np.nanmedian(np.abs(deep_rows - deep), axis=0)
        last = LINES - 1
        for k in range(LINES, MAX_LINES):
            off = abs(float(deep[k]) - 100) if np.isfinite(deep[k]) else 0.0
            if off > WIDE_OK and deep_spread[k] <= max(WIDE_SPREAD, 0.12 * off):
                last = k
        for k in range(LINES, last + 1):
            off = abs(float(deep[k]) - 100) if np.isfinite(deep[k]) else 0.0
            if off > WIDE_OK and deep_spread[k] <= max(WIDE_SPREAD, 0.12 * off):
                bad[k] = float(deep[k])
    return bad


def scan(np, clip, report=None, most=MOST):
    """(frame numbers, levels[frame, side, line]) of frames spread over the film."""
    fps = float(clip.fps) or 24.0
    count = max(30, min(most, int(clip.num_frames / fps / SECONDS)))
    frames = sorted({int(clip.num_frames * (i + 0.5) / count) for i in range(count)})
    black = 16 << (clip.format.bits_per_sample - 8)
    levels = []
    for i, f in enumerate(frames):
        levels.append(line_levels(np, np.asarray(clip.get_frame(f)[0]), black))
        if report and i % 10 == 9:
            report(i + 1, len(frames))
    return np.array(frames), np.array(levels)


def side_parts(np, frames, levels):
    """Per side: [(first measured frame, last measured frame, {line: level}, level of every line)].

    Parts that need about the same repair get the same one, also when they are far apart."""
    out = []
    for i in range(4):
        seen = np.where(~np.isnan(levels[:, i, 0]))[0]
        rows = levels[seen, i]
        cuts = partition(np, rows[:, :LINES]) if len(rows) else []
        kinds = []          # [level, bad, frames]
        parts = [None] * len(cuts)
        for n in sorted(range(len(cuts)), key=lambda n: cuts[n][0] - cuts[n][1]):
            a, b = cuts[n]
            level, bad = np.median(rows[a:b], 0), dirty_lines(np, rows[a:b])
            for kind in kinds:
                if (bool(kind[1]) == bool(bad) and
                        (not bad or (kind[1].keys() == bad.keys()
                                     and np.abs(kind[0][:LINES] - level[:LINES]).max() < 6))):
                    break
            else:
                kind = [level, bad]
                kinds.append(kind)
            parts[n] = (a, b, kind)
        joined = []
        for a, b, kind in parts:
            if joined and joined[-1][2] is kind:
                joined[-1] = (joined[-1][0], b, kind)
            else:
                joined.append((a, b, kind))
        out.append([(int(frames[seen[a]]), int(frames[seen[b - 1]]), kind[1], kind[0]) for a, b, kind in joined])
    return out


def exact_start(np, clip, before, after, low, high):
    """The frame in low+1..high at which the edges change from the levels `before` to `after` (4 x LINES, NaN = unknown).

    Where the picture is too dark to tell, the cut between two shots decides."""
    black = 16 << (clip.format.bits_per_sample - 8)
    step = max(1, (high - low) // 400)
    numbers, cost, jump, last = [], [], [], None
    for f in range(low + 1, high + 1, step):
        plane = np.asarray(clip.get_frame(f)[0])
        now = line_levels(np, plane, black)[:, :LINES]
        a = np.nansum(np.minimum(np.abs(now - before), 25))
        b = np.nansum(np.minimum(np.abs(now - after), 25))
        small = plane[::16, ::16].astype(np.float32)
        numbers.append(f)
        cost.append(a - b)              # > 0: this frame looks like the part that follows
        jump.append(0.0 if last is None else float(np.abs(small - last).mean()))
        last = small
    # Everything from the start on should look like `after`, everything before it like `before`.
    gain = np.concatenate([np.cumsum(np.array(cost)[::-1])[::-1], [0.0]])
    top = gain.max()
    same = [i for i in range(len(numbers)) if gain[i] >= top - 12]
    if not same:
        return high + 1
    return numbers[max(same, key=lambda i: jump[i])]


def film_parts(np, clip, frames, levels):
    """[(first frame, last frame, {side: {line: level}})] of the whole film, cut where any edge changes."""
    n = clip.num_frames
    sides = side_parts(np, frames, levels)
    marks = []              # (last frame of a part, first frame of the next)
    for parts in sides:
        marks += [(a[1], b[0]) for a, b in zip(parts, parts[1:])]
    marks.sort()
    joined = []             # the edges of one shot change together: one cut for marks that overlap
    for low, high in marks:
        if joined and low <= joined[-1][1] and max(low, joined[-1][0]) < min(high, joined[-1][1]):
            joined[-1] = (max(low, joined[-1][0]), min(high, joined[-1][1]))
        else:
            joined.append((low, high))

    def at(frame):
        """The part of each side a measured frame lies in."""
        out = []
        for parts in sides:
            out.append(next((p for p in parts if p[0] <= frame <= p[1]), None) or
                       (min(parts, key=lambda p: min(abs(p[0] - frame), abs(p[1] - frame))) if parts else None))
        return out

    def level(parts):
        return np.array([p[3][:LINES] if p else np.full(LINES, np.nan) for p in parts])

    starts = [0]
    for low, high in joined:
        start = exact_start(np, clip, level(at(low)), level(at(high)), low, high)
        if start > starts[-1]:
            starts.append(start)
    out = []
    for first, last in zip(starts, [s - 1 for s in starts[1:]] + [n - 1]):
        inside = [f for f in frames if first <= f <= last]
        middle = inside[len(inside) // 2] if inside else (first + last) // 2
        bad = {SIDES[i]: p[2] for i, p in enumerate(at(middle)) if p and p[2]}
        if out and out[-1][2] == bad:
            out[-1] = (out[-1][0], last, bad)
        else:
            out.append((int(first), int(last), bad))
    return out
