# Find the frame offset between the source and another group's encode (e.g. an extra studio logo).
# Compares average brightness frame by frame (scene cuts give the "fingerprint") at two points in the film.
# Outputs one line: OFFSET <n> <confidence 0-1>   (n > 0: the other has n extra frames at the start)
# Usage: python offset_find.py <source> <other> [search +-N frames, default 1500]
import sys
import json
from pathlib import Path
import numpy as np
import vapoursynth as vs


def _tool_override(key, default):
    try:
        data = json.loads((Path(__file__).resolve().parents[1] / "tool_paths.json").read_text(encoding="utf-8"))
        value = data.get(key) if isinstance(data, dict) else None
        if isinstance(value, str) and value.strip():
            return value
    except Exception:
        pass
    return default


BESTSOURCE = _tool_override("bestsource", str(Path(__file__).resolve().parents[1] / "vsplugins" / (
    "bestsource.dll" if sys.platform == "win32" else "libbestsource.so")))

core = vs.core
# BestSource (main() opens with core.bs.VideoSource); the configured VapourSynth Python autoloads it
if not hasattr(core, "bs"):
    core.std.LoadPlugin(BESTSOURCE, altsearchpath=True)


def series(c, start, n):
    start = max(0, min(start, c.num_frames - 1))
    n = max(1, min(n, c.num_frames - start))
    s = core.resize.Bilinear(c[start:start + n], 64, 36, format=vs.GRAYS)
    s = core.std.PlaneStats(s)
    return np.array([f.props["PlaneStatsAverage"] for f in s.frames()], dtype=np.float64)


def best_lag(a, b):
    """a = window from the source (long), b = chunk from the other (short); returns (position in a, correlation, second best)."""
    b = (b - b.mean()) / (b.std() + 1e-9)
    n = len(b)
    sc = np.full(len(a) - n + 1, -1.0)
    for i in range(len(sc)):
        w = a[i:i + n]
        sd = w.std()
        if sd > 1e-6:
            sc[i] = float(np.dot((w - w.mean()) / sd, b) / n)
    i = int(np.argmax(sc))
    rest = np.concatenate([sc[:max(0, i - 5)], sc[i + 6:]])
    return i, float(sc[i]), float(rest.max()) if len(rest) else -1.0


def main():
    src, oth = sys.argv[1], sys.argv[2]
    rng = int(sys.argv[3]) if len(sys.argv) > 3 else 1500
    a = core.bs.VideoSource(src, threads=8)
    b = core.bs.VideoSource(oth, threads=8)
    n = 480
    res = []
    for frac, r in ((0.30, rng), (0.70, None)):
        o0 = int(b.num_frames * frac)
        bs = series(b, o0, n)
        if r is None:   # second point: search only near the offset found
            guess = res[0][0]
            r = 48
            s0 = o0 - guess - r
        else:
            s0 = o0 - r
        s0c = max(0, s0)
        aw = series(a, s0c, n + 2 * r - (s0c - s0))
        i, cor, second = best_lag(aw, bs)
        off = o0 - (s0c + i)
        res.append((off, cor, second))
        print("point %.0f%%: offset %+d, correlation %.3f (next %.3f)" % (frac * 100, off, cor, second), file=sys.stderr, flush=True)
    (o1, c1, s1), (o2, c2, s2) = res
    conf = min(c1, c2) if o1 == o2 else 0.0
    if conf and (c1 - s1) < 0.05:
        conf *= 0.5
    print("OFFSET %d %.3f" % (o1, conf), flush=True)


if __name__ == "__main__":
    main()
