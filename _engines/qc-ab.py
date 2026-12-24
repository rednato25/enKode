#!/usr/bin/env python3
"""qc-ab.py - extract the same window from two files, aligned and at the same level,
join them into a single 8-channel WAV and open it in Audacity.

Usage:
  python qc-ab.py source.mkv release.mkv
  python qc-ab.py source.mkv release.mkv -ss 3600 -t 30
  python qc-ab.py source.wav audio.ec3 -ai 0 -bi 0

Options:
  -ss SEC   start point (default: 25% of the shortest file's duration)
  -t SEC    window length (default 30)
  -ai N     source audio stream index (default 0 = first audio)
  -bi N     compared file audio stream index (default 0)
  -o PATH   output file (default next to the source: <name>_AB.wav)
  --no-open do not open Audacity at the end
"""
import argparse
import array
import os
import re
import subprocess
import sys
import tempfile

TOOLS = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FFMPEG = os.environ.get("QC_FFMPEG", os.path.join(TOOLS, "audio", "ffmpeg.exe"))
FFPROBE = os.environ.get("QC_FFPROBE", os.path.join(TOOLS, "audio", "ffprobe.exe"))
SR = 48000


def run(cmd, check=True):
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if check and r.returncode:
        print("command failed:", " ".join(cmd[:6]), "...")
        print((r.stderr or "")[-500:])
        sys.exit(1)
    return r


def probe(path):
    out = run([FFPROBE, "-v", "error", "-show_entries",
               "stream=index,codec_type,codec_name,channels,channel_layout,sample_rate:format=duration",
               "-of", "default=nw=1", path]).stdout
    streams, cur = [], None
    for line in out.splitlines():
        if line.startswith("index="):
            if cur:
                streams.append(cur)
            cur = {"index": int(line.split("=")[1])}
        elif "=" in line and cur is not None:
            k, v = line.split("=", 1)
            cur[k] = v
    if cur:
        streams.append(cur)
    audio = [s for s in streams if s.get("codec_type") == "audio" or
             (s.get("codec_type") is None and s.get("codec_name") in
              ("aac", "ac3", "eac3", "dts", "truehd", "flac", "pcm_s16le", "pcm_s24le", "pcm_s32le", "opus", "mp3"))]
    return audio, out


def duration(path):
    out = run([FFPROBE, "-v", "error", "-show_entries", "format=duration",
               "-of", "default=nw=1:nk=1", path]).stdout.strip()
    try:
        return float(out)
    except ValueError:
        return 0.0


def bar(label, pct, width=24):
    pct = max(0.0, min(100.0, pct))
    iround = int(round(pct))
    last = getattr(bar, "_last", {})
    if last.get(label) == iround:
        return
    bar._last = last
    last[label] = iround
    filled = int(round(pct / 100 * width))
    line = f"\r{label:<10} [{'#' * filled}{'.' * (width - filled)}] {pct:3.0f}%"
    if sys.stdout.isatty():
        print(line, end="", flush=True)
        if iround >= 100:
            print()
    else:
        # no interactive terminal: don't spam, only every 25%
        if iround % 25 == 0 or iround >= 100:
            print(line)


def extract(src, idx, start, length, out_wav, label="extracting"):
    cmd = [FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-nostats",
           "-progress", "pipe:1",
           "-ss", f"{start:.3f}", "-t", f"{length:.3f}", "-i", src,
           "-map", f"0:a:{idx}", "-c:a", "pcm_s24le", "-rf64", "always", out_wav]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, encoding="utf-8", errors="replace", bufsize=1)
    for line in proc.stdout:
        line = line.strip()
        if line.startswith("out_time_us="):
            try:
                us = int(line.split("=", 1)[1])
            except ValueError:
                continue
            bar(label, us / 1e6 / length * 100 if length else 0)
        elif line.startswith("progress=end"):
            bar(label, 100)
    proc.wait()
    if proc.returncode:
        print("\nffmpeg failed:", (proc.stderr.read() or "")[-400:])
        sys.exit(1)


def to_raw_mono(wav, out_raw):
    run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-i", wav,
         "-map", "0:a:0", "-ac", "1", "-c:a", "pcm_s32le", "-f", "s32le", out_raw])


def load_raw(path):
    a = array.array("i")
    with open(path, "rb") as f:
        a.frombytes(f.read())
    if sys.byteorder == "big":
        a.byteswap()
    return a


def find_offset(raw_a, raw_b, max_ms=200):
    """offset in samples: how many samples must be removed from the start of b
    so it overlaps a. Searches within +/- max_ms and returns (lag, correlation)."""
    try:
        import numpy as np
    except ImportError:
        return _envelope_offset(raw_a, raw_b)
    a = np.frombuffer(raw_a.tobytes(), dtype=np.int32).astype(np.float32)
    b = np.frombuffer(raw_b.tobytes(), dtype=np.int32).astype(np.float32)
    n = min(len(a), len(b))
    if n < SR:
        return 0, 0.0
    a = a[:n] - a[:n].mean()
    b = b[:n] - b[:n].mean()
    N = 1 << int(np.ceil(np.log2(2 * n)))
    cc = np.fft.irfft(np.fft.rfft(a, N) * np.conj(np.fft.rfft(b, N)), N)
    cc = np.concatenate((cc[-(n - 1):], cc[:n]))
    lags = np.arange(len(cc)) - (n - 1)
    limit = int(SR * max_ms / 1000)
    mask = np.abs(lags) <= limit
    lag = int(lags[mask][int(np.argmax(cc[mask]))])
    if lag >= 0:
        x, y = a[lag:], b[:n - lag]
    else:
        x, y = a, b[-lag:]
    k = min(len(x), len(y), SR * 5)
    if k < SR // 10:
        return lag, 0.0
    corr = float(np.corrcoef(x[:k], y[:k])[0, 1])
    return lag, corr


def _envelope_offset(raw_a, raw_b, max_ms=60):
    step = 48  # 1 ms at 48 kHz
    n = min(len(raw_a), len(raw_b)) // step
    if n < 100:
        return 0, 0.0
    env_a = [abs(sum(raw_a[i * step:(i + 1) * step])) for i in range(n)]
    env_b = [abs(sum(raw_b[i * step:(i + 1) * step])) for i in range(n)]
    ma = sum(env_a) / n or 1
    mb = sum(env_b) / n or 1
    max_lag = min(max_ms, n // 4)
    best, best_lag = -1e18, 0
    for lag in range(-max_lag, max_lag + 1):
        lo, hi = max(0, lag), min(n, n + lag)
        if hi - lo < n // 2:
            continue
        s = 0.0
        for i in range(lo, hi):
            s += (env_a[i] - ma) * (env_b[i - lag] - mb)
        if s > best:
            best, best_lag = s, lag
    return best_lag * step, 0.0


def rms_db(raw):
    n = len(raw) // 4 * 4
    if n <= 0:
        return -999.0
    s = 0.0
    cnt = 0
    for i in range(0, n, 37):
        v = raw[i] / 2 ** 31
        s += v * v
        cnt += 1
    return 10 * __import__("math").log10(max(s / cnt, 1e-20))


def to_raw(wav, out_raw):
    run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-i", wav,
         "-map", "0:a:0", "-c:a", "pcm_s32le", "-f", "s32le", out_raw])


def write_wav8(path, data, sr):
    """write a 32-bit PCM WAV with 8 channels, in matrix order."""
    import struct

    n, ch = data.shape
    payload = data.astype("<i4").tobytes()
    hdr = b"RIFF" + struct.pack("<I", 36 + len(payload)) + b"WAVE"
    hdr += b"fmt " + struct.pack("<IHHIIHH", 16, 1, ch, sr, sr * ch * 4, ch * 4, 32)
    hdr += b"data" + struct.pack("<I", len(payload))
    with open(path, "wb") as f:
        f.write(hdr)
        f.write(payload)


def decode_lowres(src, idx, out_raw, label, total):
    """decode the whole stream to 8 kHz mono, only for level analysis."""
    cmd = [FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-nostats",
           "-progress", "pipe:1", "-i", src, "-map", f"0:a:{idx}",
           "-ac", "1", "-ar", "8000", "-c:a", "pcm_s16le", "-f", "s16le", out_raw]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, encoding="utf-8", errors="replace", bufsize=1)
    for line in proc.stdout:
        line = line.strip()
        if line.startswith("out_time_us=") and total:
            try:
                bar(label, int(line.split("=", 1)[1]) / 1e6 / total * 100)
            except ValueError:
                pass
        elif line.startswith("progress=end"):
            bar(label, 100)
    proc.wait()
    if proc.returncode:
        print("\nffmpeg failed:", (proc.stderr.read() or "")[-400:])
        sys.exit(1)


def do_scan(a, tmp):
    """check the whole film: level second by second and any drift."""
    import numpy as np

    da, db = duration(a.source), duration(a.other)
    print(f"full scan: source {da/60:.1f} min, compared {db/60:.1f} min")
    raw_a = os.path.join(tmp, "sa.raw")
    raw_b = os.path.join(tmp, "sb.raw")
    decode_lowres(a.source, a.ai, raw_a, "source", da)
    decode_lowres(a.other, a.bi, raw_b, "compared", db)

    A = np.fromfile(raw_a, dtype=np.int16).astype(np.float32)
    B = np.fromfile(raw_b, dtype=np.int16).astype(np.float32)
    sec = 8000
    na, nb = len(A) // sec, len(B) // sec
    n = min(na, nb)
    if n < 10:
        print("too short to scan"); return

    def levels(x):
        x = x[:n * sec].reshape(-1, sec) / 32768.0
        return 20 * np.log10(np.maximum(np.sqrt((x ** 2).mean(axis=1)), 1e-9))

    RA, RB = levels(A), levels(B)

    # per-second offset (before comparison)
    best_lag, best_c = 0, -2
    for lag in range(-5, 6):
        lo, hi = max(0, lag), min(n, n + lag)
        if hi - lo < n // 2:
            continue
        c = np.corrcoef(RA[lo:hi], RB[lo - lag:hi - lag])[0, 1]
        if c > best_c:
            best_lag, best_c = lag, c
    if best_lag:
        print(f"offset: {best_lag} s (compensated)")

    lo, hi = max(0, best_lag), min(n, n + best_lag)
    ra = RA[lo:hi]
    rb = RB[lo - best_lag:hi - best_lag]

    # ignore seconds that are silent in both, otherwise the log jumps up
    audible = (ra > -55) | (rb > -55)
    if audible.sum() < 60:
        print("almost the whole film is silent at -55 dBFS, nothing to compare"); return
    ra_x, rb_x = ra[audible], rb[audible]
    d = rb_x - ra_x
    med = float(np.median(d))
    dev = d - med

    print(f"\naverage level: source {ra_x.mean():.2f} dBFS, compared {rb_x.mean():.2f} dBFS")
    print(f"systematic difference: {med:+.2f} dB (encode vs source, DEE normalization)")
    print(f"typical deviation from that difference: {np.median(np.abs(dev)):.2f} dB")
    idx_max = int(np.argmax(np.abs(dev)))
    print(f"largest deviation: {abs(dev[idx_max]):.2f} dB at second {np.where(audible)[0][idx_max] + lo}s")

    w = min(300, len(d) // 4)
    if w > 30:
        d0, d1 = float(np.median(d[:w])), float(np.median(d[-w:]))
        print(f"drift: first 5 min {d0:+.2f} dB, last 5 min {d1:+.2f} dB")
        if abs(d1 - d0) > 1.0:
            print("  warning: the relative level changes over time, possible drift")

    bad = np.where(np.abs(dev) > 6)[0]
    if len(bad) == 0:
        print("\nno second with a deviation over 6 dB from the normal level.")
        print("the track is uniform throughout the film.")
    else:
        print(f"\n{len(bad)} seconds with deviation over 6 dB, first 10:")
        orig = np.where(audible)[0]
        for i in bad[:10]:
            mm, ss = divmod(int(orig[i]) + lo, 60)
            print(f"  {mm:02d}:{ss:02d}  {dev[i]:+.1f} dB")
    print("\n(a difference of one or two dB is normal: the encode is lossy and normalized)")


def main():
    ap = argparse.ArgumentParser(add_help=True)
    ap.add_argument("source", metavar="source")
    ap.add_argument("other", metavar="compared")
    ap.add_argument("-ss", type=float, default=None)
    ap.add_argument("-t", type=float, default=30.0)
    ap.add_argument("-ai", type=int, default=0)
    ap.add_argument("-bi", type=int, default=0)
    ap.add_argument("-o", default=None)
    ap.add_argument("--no-open", action="store_true")
    ap.add_argument("--scan", action="store_true", help="check the whole film, not just a window")
    ap.add_argument("--no-diff", action="store_true", help="do not add the difference track")
    a = ap.parse_args()

    for p in (a.source, a.other):
        if not os.path.exists(p):
            print("does not exist:", p); sys.exit(1)

    aud_a, _ = probe(a.source)
    aud_b, _ = probe(a.other)
    if not aud_a or not aud_b:
        print("no audio stream found in one of the files"); sys.exit(1)
    sa, sb = aud_a[a.ai], aud_b[a.bi]
    nch_a = int(sa.get("channels") or 2)
    nch_b = int(sb.get("channels") or 2)
    print(f"source   : {os.path.basename(a.source)}  a{a.ai} = {sa.get('codec_name')} {sa.get('channels')}ch")
    print(f"compared : {os.path.basename(a.other)}  a{a.bi} = {sb.get('codec_name')} {sb.get('channels')}ch")

    tmpdir = tempfile.mkdtemp(prefix="qcab_")
    if a.scan:
        do_scan(a, tmpdir)
        return

    dur = min(duration(a.source), duration(a.other))
    start = a.ss if a.ss is not None else max(0.0, dur * 0.25)
    print(f"window: {start:.1f}s .. {start + a.t:.1f}s  ({a.t:.0f} s)")

    tmp = tmpdir
    wav_a = os.path.join(tmp, "a.wav")
    wav_b = os.path.join(tmp, "b.wav")
    extract(a.source, a.ai, start, a.t, wav_a, label="source")
    extract(a.other, a.bi, start, a.t, wav_b, label="compared")
    raw_a = os.path.join(tmp, "a.raw")
    raw_b = os.path.join(tmp, "b.raw")
    to_raw_mono(wav_a, raw_a)
    to_raw_mono(wav_b, raw_b)
    ra, rb = load_raw(raw_a), load_raw(raw_b)
    bar("correlate", 0)
    lag, corr = find_offset(ra, rb)
    bar("correlate", 100)
    print(f"offset    : {lag:+d} samples ({lag / SR * 1000:+.2f} ms), correlation {corr:.3f}")

    ga = rms_db(ra[lag:]) if lag >= 0 else rms_db(ra)
    gb = rms_db(rb)
    gain = ga - gb
    print(f"level     : source {ga:.2f} dBFS, compared {gb:.2f} dBFS -> correction {gain:+.2f} dB")

    out = a.o or os.path.splitext(a.source)[0] + "_AB.wav"

    # build the 8 channels directly so it does not depend on the order
    # ffmpeg guesses for an 8-channel layout
    raw4_a = os.path.join(tmp, "a4.raw")
    raw4_b = os.path.join(tmp, "b4.raw")
    to_raw(wav_a, raw4_a)
    to_raw(wav_b, raw4_b)
    try:
        import numpy as np
    except ImportError:
        print("numpy is required to join the channels"); sys.exit(1)
    fa = np.frombuffer(open(raw4_a, "rb").read(), dtype=np.int32)
    fb = np.frombuffer(open(raw4_b, "rb").read(), dtype=np.int32)
    na = len(fa) // nch_a * nch_a
    nb = len(fb) // nch_b * nch_b
    fa = fa[:na].reshape(-1, nch_a)
    fb = fb[:nb].reshape(-1, nch_b).astype(np.float32)

    if lag < 0:
        fb = fb[-lag:]          # the compared file is behind: trim the start
    elif lag > 0:
        fb = np.vstack([np.zeros((lag, nch_b), np.float32), fb])   # the compared file is ahead: pad
    n = min(len(fa), len(fb))
    fb = fb[:n] * (10 ** (gain / 20.0))
    total = nch_a + nch_b
    mixed = np.empty((n, total), dtype=np.int32)
    mixed[:, :nch_a] = fa[:n]
    mixed[:, nch_a:] = np.clip(np.rint(fb[:n]), -2 ** 31, 2 ** 31 - 1).astype(np.int32)
    if not a.no_diff:
        # source minus compared, per channel: exactly what the codec changed
        diff = fa[:n].astype(np.float32) - fb[:n]
        mixed = np.hstack([mixed, np.clip(np.rint(diff), -2 ** 31, 2 ** 31 - 1).astype(np.int32)])
    write_wav8(out, mixed, SR)
    bar("writing", 100)
    print(f"wrote {out}")
    extra = 0 if a.no_diff else nch_a
    print(f"in Audacity you will have {nch_a + nch_b + extra} mono tracks: the first {nch_a} source, the next {nch_b} compared," + (f" the last {nch_a} difference." if extra else ""))
    print("aligned to the sample and at the same level." + (" The difference track is what the codec changed: apply Amplify to it to see it." if extra else ""))

    if not a.no_open:
        exe = None
        cands = [
            r"C:\Program Files\Audacity 4\bin\Audacity4.exe",
            r"C:\Program Files\Audacity\Audacity.exe",
            r"C:\Program Files (x86)\Audacity\Audacity.exe",
            os.path.expandvars(r"%LOCALAPPDATA%\Programs\Audacity\Audacity.exe"),
        ]
        for c in cands:
            if os.path.exists(c):
                exe = c
                break
        if not exe:
            import glob
            for pattern in (r"C:\Program Files\Audacity*\bin\Audacity*.exe",
                            r"C:\Program Files (x86)\Audacity*\bin\Audacity*.exe",
                            r"C:\Program Files\Audacity*\Audacity.exe"):
                hits = [h for h in glob.glob(pattern) if "crashpad" not in h.lower()]
                if hits:
                    exe = hits[0]
                    break
        if exe:
            subprocess.Popen([exe, out])
            print("Audacity started.")
        else:
            print("Audacity.exe not found - open the file manually.")


if __name__ == "__main__":
    main()
