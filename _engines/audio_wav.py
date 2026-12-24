"""Extract an audio track from MKV as 24-bit WAV, for Audacity.

Audacity 4 does not read .mkv (it has neither the FFmpeg library installed nor a
Matroska demuxer), so the track is decoded to a WAV, which opens directly.
The WAV is PCM: same channels, same sample rate, 24-bit.

   audio-tools.bat film.mkv     -> choose the track, extract all (or a segment)
   audio-tools.bat clean        -> delete the leftover WAVs
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

FF_DIRS = [Path(__file__).resolve().parent.parent / "audio"]

# WAV files are temporary: they do not belong in the work folder.
OUT_DIR = Path(tempfile.gettempdir()) / "enkode-audio"

AUDACITY = [Path(r"C:\Program Files\Audacity 4\bin\Audacity4.exe"),
            Path(r"C:\Program Files\Audacity 4\Audacity4.exe"),
            Path(r"C:\Program Files\Audacity\Audacity.exe")]


def tool(name: str) -> str:
    for d in FF_DIRS:
        p = d / f"{name}.exe"
        if p.exists():
            return str(p)
    return name


def probe(path: Path) -> list[dict]:
    out = subprocess.run(
        [tool("ffprobe"), "-v", "error", "-select_streams", "a",
         "-show_entries",
         "stream=index,codec_name,profile,channels,channel_layout,sample_rate,bit_rate"
         ":stream_tags=language,title",
         "-of", "json", str(path)],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
    try:
        return json.loads(out.stdout).get("streams", [])
    except json.JSONDecodeError:
        return []


def duration(path: Path) -> float:
    out = subprocess.run(
        [tool("ffprobe"), "-v", "error", "-show_entries", "format=duration",
         "-of", "default=nw=1:nk=1", str(path)],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
    try:
        return float(out.stdout.strip())
    except ValueError:
        return 0.0


def hms(t: float) -> str:
    h, r = divmod(max(0.0, t), 3600)
    m, s = divmod(r, 60)
    return f"{int(h)}:{int(m):02d}:{int(s):02d}"


def parse_time(s: str) -> float:
    s = s.strip()
    if not s:
        return -1.0
    if ":" in s:
        parts = [float(x) for x in s.split(":")]
        while len(parts) < 3:
            parts.insert(0, 0.0)
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    return float(s)


def clean_mode() -> int:
    files = [f for f in sorted(OUT_DIR.glob("*")) if f.suffix.lower() in (".wav", ".dtshd")]
    if not files:
        print(f"nothing to delete in {OUT_DIR}")
        return 0
    total = 0.0
    for f in files:
        mb = f.stat().st_size / 1e6
        total += mb
        print(f"  {mb:8.0f} MB  {f.parent.name}\\{f.name}")
    print(f"\n{len(files)} files, {total / 1000:.2f} GB in {OUT_DIR}")
    if input("Delete them? [y/N] ").strip().lower() not in ("y", "da", "yes"):
        print("nothing deleted")
        return 0
    for f in files:
        try:
            f.unlink()
        except OSError as e:
            print(f"  cannot delete {f.name}: {e}")
    print("done")
    return 0


def main() -> int:
    if len(sys.argv) > 1 and sys.argv[1].strip().lower() in ("clean", "gol", "--clean"):
        return clean_mode()
    if len(sys.argv) < 2:
        print("drop an .mkv onto the .bat   |   audio-tools.bat clean  (deletes the WAVs)")
        return 1

    path = Path(sys.argv[1].strip().strip('"'))
    if not path.exists():
        print(f"does not exist: {path}")
        return 1

    streams = probe(path)
    if not streams:
        print("no audio tracks found")
        return 1

    dur = duration(path)
    print(f"\n{path.name}  ({hms(dur)})\n")
    for i, s in enumerate(streams, 1):
        tags = s.get("tags") or {}
        extra = []
        if tags.get("language"):
            extra.append(tags["language"])
        if tags.get("title"):
            extra.append(tags["title"][:50])
        br = s.get("bit_rate")
        kbps = f" {int(int(br) / 1000)} kbps" if br else ""
        print(f"  {i}. {s.get('codec_name', '?'):6s} {s.get('profile') or '':16s} "
              f"{s.get('channel_layout') or s.get('channels')} "
              f"{s.get('sample_rate')} Hz{kbps}  {' | '.join(extra)}")

    pick = input("\nWhich track (number from the list) [1]: ").strip() or "1"
    try:
        stream = streams[int(pick) - 1]
    except (ValueError, IndexError):
        print("invalid number")
        return 1

    mid = dur * 0.25
    start = parse_time(input(f"Start at (mm:ss, Enter = {hms(mid)}): "))
    if start < 0:
        start = mid

    length = input("How many seconds (Enter = 60, 'all' or 'tot' = the whole track): ").strip()
    if length.lower() in ("tot", "full", "all", "0"):
        length = ""
        left = max(0.0, dur - start)
        ch = int(stream.get("channels") or 2)
        sr = int(stream.get("sample_rate") or 48000)
        print(f"  taking all: {hms(left)}, ~{left * ch * 3 * sr / 1e9:.1f} GB WAV")
    else:
        length = f"{float(length or 60):.0f}"

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out = OUT_DIR / f"{path.stem}.a{int(pick)}.{stream.get('codec_name', 'a')}.wav"

    cmd = [tool("ffmpeg"), "-hide_banner", "-loglevel", "error", "-y"]
    if start > 0:
        cmd += ["-ss", f"{start:.3f}"]
    if length:
        cmd += ["-t", length]
    cmd += ["-i", str(path), "-map", f"0:{stream['index']}",
            "-c:a", "pcm_s24le", "-rf64", "always", str(out)]

    print(f"\ndecoding to {out} ...")
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode or not out.exists():
        print("ffmpeg failed:", (r.stderr or "")[-400:])
        return 1

    info = subprocess.run(
        [tool("ffprobe"), "-v", "error", "-show_entries",
         "stream=channels,channel_layout,sample_rate,bits_per_sample,duration",
         "-of", "default=nw=1", str(out)],
        capture_output=True, text=True, encoding="utf-8", errors="replace").stdout.strip()
    print(f"   {info.replace(chr(10), ' | ')}")
    print(f"   {out.stat().st_size / 1e6:,.0f} MB")

    exe = next((p for p in AUDACITY if p.exists()), None)
    if exe:
        subprocess.Popen([str(exe), str(out)])
        print(f"opening Audacity ({exe.name})...")
    else:
        print("open the WAV manually: Audacity > File > Import > Audio")
    print(f"\nWAV files live in {OUT_DIR} -- delete them with: audio-tools.bat clean")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
