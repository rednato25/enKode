"""Where another release lies against the source: which frame, and where on the screen.

Run by compare_tool.py --align with the Python that has VapourSynth:
    python align_find.py SCRIPT JOBS
SCRIPT is a comparison without names and offsets; JOBS is a JSON list of {"index", "offset", "time"}. For every job one
line `FOUND {json}`: offset, points [[frame, seen]], move [dx, dy, wider, higher] in pixels of the comparison, a remark,
and what went wrong.
"""
import json
import runpy
import sys

import numpy as np
import vapoursynth as vs

core = vs.core
PLACES = [0.05 + 0.08 * i for i in range(12)]
RUN = 72            # frames compared at once: long enough to have a cut or some motion in it
SURE = 0.90
FAR = 20            # px: beyond this one position for the whole film helps nobody
CLEARLY = 0.004     # one frame off in a stretch with a cut costs about twice this; in a slow shot next to nothing


class Pictures:
    """Small normalized pictures of a clip, read once."""

    def __init__(self, clip):
        self.clip = clip
        self.small = core.resize.Bilinear(clip, 96, 54, format=vs.GRAYS)
        self.kept = {}

    def get(self, first, last):
        first, last = max(0, first), min(self.clip.num_frames, last)
        todo = [n for n in range(first, last) if n not in self.kept]
        while todo:
            end = 1
            while end < len(todo) and todo[end] == todo[end - 1] + 1:
                end += 1
            part = self.small[todo[0]:todo[end - 1] + 1]
            for n, frame in zip(todo[:end], part.frames(close=True)):
                a = np.array(frame[0], dtype=np.float32).ravel()
                a -= a.mean()
                size = float(np.linalg.norm(a))
                self.kept[n] = a / size if size > 0.5 else a * 0      # a black frame looks like nothing
            todo = todo[end:]
        return first, np.stack([self.kept[n] for n in range(first, last)]) if last > first else np.zeros((0, 96 * 54), np.float32)


def lively(ref, start):
    """The stretch of RUN frames near `start` in which the most happens."""
    first, a = ref.get(start, start + 7 * RUN)
    if len(a) < RUN:
        return None
    change = np.r_[0, 1 - np.sum(a[1:] * a[:-1], axis=1)]
    total = np.convolve(change, np.ones(RUN), "valid")
    return first + int(np.argmax(total))


def scores(ref, other, at, lags):
    """How well the frames of `other` at each lag fit RUN frames of `ref` from `at` on."""
    _first, a = ref.get(at, at + RUN)
    low, b = other.get(at + lags[0], at + lags[-1] + RUN)
    out = np.full(len(lags), -1.0)
    if len(a) < RUN:
        return out
    for i, lag in enumerate(lags):
        s = at + lag - low
        if s >= 0 and s + RUN <= len(b):
            out[i] = float(np.sum(a * b[s:s + RUN])) / RUN
    return out


def find_lag(ref, other, at, guess, widths):
    best = (None, 0.0)
    for width in widths:
        lags = range(guess - width, guess + width + 1)
        got = scores(ref, other, at, lags)
        i = int(np.argmax(got))
        if best[0] is not None and got[i] < best[1]:
            continue
        best = (lags[i], float(got[i]))
        away = np.r_[got[:max(0, i - 24)], got[i + 25:]]
        ahead = got[i] - away.max() if len(away) else 1
        # another scan of the film has other colours and another framing, so it never fits as well
        if (got[i] > SURE and ahead > 0.03 or got[i] > 0.65 and ahead > 0.15) and 0 < i < len(got) - 1:
            return best[0], best[1], True
    return best[0], best[1], False


def changes(ref, other, low, one, high, two):
    """[(frame, lag)] where the lag goes from `one` at `low` to `two` at `high`, in more than one step if need be."""
    first, last = min(one, two), max(one, two)

    def best(at):
        got = scores(ref, other, at, range(first, last + 1))
        i = int(np.argmax(got))
        return got, i, got[i] > max(got[one - first], got[two - first]) + CLEARLY

    while high - low > 12:
        mid = (low + high) // 2
        got, i, between = best(mid)
        # Frames on both sides of a cut fit something in between too; a real step is still there a second away.
        if between and any(best(at)[1:] == (i, True) for at in (mid - RUN // 2, mid + RUN // 2) if low < at < high):
            return changes(ref, other, low, one, mid, first + i) + changes(ref, other, mid, first + i, high, two)
        if got[two - first] >= got[one - first]:
            high = mid
        else:
            low = mid
    # Now frame by frame: the old lag fits better before the cut and the new one behind it.
    start, a = ref.get(high - 2 * RUN, high + 2 * RUN)
    better = np.zeros(len(a))
    for lag, sign in ((two, 1), (one, -1)):
        first_b, b = other.get(start + lag, start + lag + len(a))
        shift = first_b - (start + lag)
        better[shift:shift + len(b)] += sign * np.sum(a[shift:shift + len(b)] * b, axis=1)
    behind = np.r_[np.cumsum(better[::-1])[::-1], 0] - np.r_[0, np.cumsum(better)]
    # where nothing moves every frame is as good; the last one is surely behind the cut
    return [(start + int(np.flatnonzero(behind >= behind.max() - 0.01)[-1]), two)]


def find_time(ref, other, guess):
    """(offset, sync points, score, problem)."""
    total = ref.clip.num_frames
    found, last = [], guess
    for place in PLACES:
        at = lively(ref, int(total * place))
        if at is None:
            continue
        lag, score, sure = find_lag(ref, other, at, last, (40, 300, 1500, 4000) if not found else (6, 40, 300, 1500))
        print("  frame %d: %s" % (at, "%+d (%.3f)" % (lag, score) if sure else "nothing certain (%.3f)" % score), flush=True)
        if sure:
            found.append((at, lag, score))
            last = lag
    if len(found) < 2:
        return guess, [], 0.0, "no matching pictures found; set the frames by hand"
    # A slow shot fits a few frames earlier or later as well: there the lag of the rest of the film counts. Near the end
    # that lag may be beyond the file, and what fits instead says nothing.
    lags = [lag for _at, lag, _score in found]
    for i, (at, lag, score) in enumerate(found):
        for usual in sorted(set(lags), key=lags.count, reverse=True):
            if lags.count(usual) <= lags.count(lag):
                break
            if at + usual + RUN > other.clip.num_frames:
                found[i] = None
                break
            if at + usual >= 0 and score - scores(ref, other, at, range(usual, usual + 1))[0] < CLEARLY:
                found[i] = (at, usual, score)
                break
    found = [item for item in found if item]
    points = []
    for (a, one, _s), (b, two, _t) in zip(found, found[1:]):
        if one == two:
            continue
        points += changes(ref, other, a, one, b, two)
    offset = found[0][1]
    return offset, [[frame, frame + lag - offset] for frame, lag in points], min(s for _a, _l, s in found), ""


def grey(clip, n):
    return np.array(clip.get_frame(n)[0], dtype=np.float32)


def correlate(pairs):
    """The move (x, y) of the second picture that puts it on the first one, and how clear the peak is."""
    total = None
    for a, b in pairs:
        h, w = a.shape
        window = np.outer(np.hanning(h), np.hanning(w)).astype(np.float32)
        fa, fb = np.fft.rfft2((a - a.mean()) * window), np.fft.rfft2((b - b.mean()) * window)
        cross = fa * np.conj(fb)
        cross /= np.abs(cross) + 1e-6 * float(np.abs(cross).max()) + 1e-12
        total = cross if total is None else total + cross
    y, x = np.fft.fftfreq(h)[:, None], np.fft.rfftfreq(w)[None, :]
    # grain and compression differ between releases, so the fine detail counts less
    got = np.fft.irfft2(total * np.exp(-(x * x + y * y) / (2 * 0.12 ** 2)), s=(h, w))
    py, px = np.unravel_index(int(np.argmax(got)), got.shape)
    peak = float(got[py, px])

    def fine(line, p):
        l, m, r = line[p - 1], line[p], line[(p + 1) % len(line)]
        d = l - 2 * m + r
        return p + (0.5 * (l - r) / d if abs(d) > 1e-12 else 0)

    dy, dx = fine(got[:, px], py), fine(got[py, :], px)
    return (dx - w if dx > w / 2 else dx), (dy - h if dy > h / 2 else dy), peak / (float(got.std()) + 1e-12)


def fit(where, moved):
    """moved = a + b * where, without the odd ones out."""
    keep = np.ones(len(where), bool)
    for _ in range(3):
        if keep.sum() < 4:
            return None
        b, a = np.polyfit(where[keep], moved[keep], 1) if np.ptp(where[keep]) else (0.0, float(np.median(moved[keep])))
        off = np.abs(moved - (a + b * where))
        limit = max(0.5, 3 * float(np.median(off[keep])))
        keep = off <= limit
    return float(a), float(b), float(np.sqrt(np.mean(off[keep] ** 2))), int(keep.sum())


def find_place(ref, other, frames, again):
    """[dx, dy, wider, higher], what is left over, or None."""
    full = [core.resize.Bilinear(c, format=vs.GRAYS) for c in (ref, other)]
    w, h = ref.width, ref.height
    quarter = [core.resize.Bilinear(c, w // 4 // 2 * 2, h // 4 // 2 * 2, format=vs.GRAYS) for c in (ref, other)]
    x4, y4, clear = correlate([(grey(quarter[0], n), grey(quarter[1], n)) for n in frames])
    if clear < 12:
        return None, "the pictures do not match"
    cx, cy = round(x4 * 4), round(y4 * 4)
    size = 256 if min(w, h) >= 640 else 128
    pictures = [(grey(full[0], n), grey(full[1], n)) for n in frames]
    spots = []
    for ty in np.linspace(max(0, cy), h - size + min(0, cy), 4).astype(int):
        for tx in np.linspace(max(0, cx), w - size + min(0, cx), 6).astype(int):
            dx, dy, clear = correlate([(a[ty:ty + size, tx:tx + size], b[ty - cy:ty - cy + size, tx - cx:tx - cx + size]) for a, b in pictures])
            if clear > 9 and abs(dx) < size / 4 and abs(dy) < size / 4:
                spots.append((tx + size / 2 - w / 2, ty + size / 2 - h / 2, dx + cx, dy + cy))
    if len(spots) < 8:
        return None, "too little detail to measure the position"
    px, py, dx, dy = np.array(spots).T
    across, down = fit(px, dx), fit(py, dy)
    if not across or not down:
        return None, "the position differs from place to place"
    move = [across[0], down[0], across[1] * w, down[1] * h]
    if again:
        return {"move": move[:2] + [0.0, 0.0] if again == "moved" else move}, ""
    # Another scan is framed shot by shot: how far are the single frames from what they have in common?
    alone = [correlate([(grey(quarter[0], n), grey(quarter[1], n))]) for n in frames]
    off = [max(abs(x * 4 - move[0]), abs(y * 4 - move[1])) for x, y, clear in alone if clear > 9]
    apart = float(np.percentile(off, 80)) if len(off) > 3 else 0.0
    if apart > FAR:
        return {"move": None, "remark": "another scan, framed differently from shot to shot (by about %d px): only the frames are aligned" % round(apart)}, ""
    if apart > 2.5 and max(abs(move[2]), abs(move[3])) <= apart:
        # Smaller than what the shots differ by: it would only soften the other release, which is what is being judged.
        move[2:] = [0.0, 0.0]
    remark = "another scan, about %d px off in some shots" % round(apart) if apart > 2.5 else ""
    return {"move": move, "remark": remark}, ""


def main():
    space = runpy.run_path(sys.argv[1])
    clips, jobs = space["_whole"], json.loads(sys.argv[2])
    ref = Pictures(clips[0])
    for job in jobs:
        clip = clips[job["index"]]
        out = {"index": job["index"], "offset": job["offset"], "points": [], "move": None, "problem": ""}
        parts = [(0, 0)]
        if job["time"]:
            offset, points, score, out["problem"] = find_time(ref, Pictures(clip), job["offset"])
            out.update(offset=offset, points=points, score=round(score, 3))
            parts = [(0, offset)] + [(frame, seen - frame + offset) for frame, seen in points]
        if not out["problem"]:
            total, frames, moved = clips[0].num_frames, [], []
            for place in (0.06, 0.14, 0.22, 0.3, 0.38, 0.46, 0.54, 0.62, 0.7, 0.78, 0.86, 0.94):
                first, a = ref.get(int(total * place), int(total * place) + 1)
                lag = [lag for start, lag in parts if start <= first][-1]
                if len(a) and a.any() and 0 <= first + lag < clip.num_frames:
                    frames.append(first)
                    moved.append(first + lag)
            if frames:
                pair = [core.std.Splice([clips[0][n] for n in frames]), core.std.Splice([clip[n] for n in moved])]
                place, out["problem"] = find_place(*pair, range(len(frames)), job.get("again"))
                if place:
                    out.update(place)
        print("FOUND " + json.dumps(out), flush=True)


if __name__ == "__main__":
    main()
