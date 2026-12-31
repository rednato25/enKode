"""film tool-check: does a tool still do its job after an update?

A version number only says that a program starts. These checks use each tool the way an encode does, on a few
seconds of generated sound or picture, so an incompatible update shows at once and not hours into a film."""
from __future__ import annotations

import contextlib
import io
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from . import paths
from .core import run
from .config import default_tune
from .audio import TrackError, _convert_track, tool_problems
from .encoder import encode_rc, x265_stats
from .hdr import fit_active_area

FRAMES = 48


def _said(r):
    lines = [x for x in ((r.stderr or "") + "\n" + (r.stdout or "")).splitlines() if x.strip()]
    return lines[-1].strip()[:300] if lines else "exit code %d" % r.returncode


def _sound(tmp, layout, channels):
    """Three seconds of tones, one per channel, 24-bit FLAC in MKV."""
    src = tmp / ("in%d.mkv" % channels)
    tones = "|".join("0.2*sin(2*PI*%d*t)" % (300 + 100 * i) for i in range(channels))
    r = run([paths.FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "aevalsrc=%s:s=48000:d=3:c=%s" % (tones, layout),
             "-c:a", "flac", "-sample_fmt", "s32", src])
    if r.returncode:
        raise RuntimeError("ffmpeg: " + _said(r))
    return src


def _convert(tmp, layout, channels, **entry):
    if entry["engine"] in ("deew", "shim") and not paths.DEE_DDP_ENC.is_file():
        raise RuntimeError("DEE is not in %s" % paths.DEE_DDP_ENC.parent)
    e = dict({"track": 0, "channels": channels, "bits": 24, "extra": []}, **entry)
    try:
        with contextlib.redirect_stdout(io.StringIO()) as said:
            _convert_track(e, str(_sound(tmp, layout, channels)), tmp)
    except TrackError as exc:
        tail = [x.strip() for x in said.getvalue().splitlines() if "error" in x.lower()]
        raise RuntimeError("%s%s" % (exc, ": " + tail[-1][:200] if tail else "")) from exc


def _script(tmp):
    vpy = tmp / "clip.vpy"
    vpy.write_text("import vapoursynth as vs\ncore = vs.core\n"
                   "clip = core.std.BlankClip(width=640, height=360, format=vs.YUV420P%s, length=%d, fpsnum=24, fpsden=1)\n"
                   "clip.set_output()\n" % ("{bits}", FRAMES), encoding="utf-8")
    return vpy


def _encode(tmp, codec):
    vpy = _script(tmp)
    vpy.write_text(vpy.read_text(encoding="utf-8").replace("{bits}", "8" if codec == "x264" else "10"), encoding="utf-8")
    cfg = {"name": "check", "codec": codec, "tier": "transparent", "source": "", "info": {"fps": "24/1", "frames": FRAMES},
           "video": {"crf": 20, "preset": "veryfast", "w": 640, "h": 360, "tune": default_tune(codec, "transparent")}}
    log = tmp / (codec + ".log")
    said = io.StringIO()
    with contextlib.redirect_stdout(said):
        ok = encode_rc(cfg, vpy, tmp / ("out." + ("264" if codec == "x264" else "hevc")), log, 20, "veryfast", ("crf", 20),
                       codec=codec)
    frames = int((x265_stats(log) or {}).get("frames") or 0)
    if not ok or frames != FRAMES:
        tail = [x.strip() for x in log.read_text(encoding="utf-8", errors="replace").splitlines() if "error" in x.lower()]
        raise RuntimeError(tail[-1][:300] if tail else "it wrote %d of %d frames" % (frames, FRAMES))


def _python(code):
    r = subprocess.run([str(paths.VSPY), "-c", code], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
    if r.returncode:
        raise RuntimeError(_said(r))


def _vapoursynth(tmp):
    vpy = _script(tmp)
    vpy.write_text(vpy.read_text(encoding="utf-8").replace("{bits}", "10"), encoding="utf-8")
    r = subprocess.run([str(paths.VSPY), str(paths.ENTRY), "_vdump", str(vpy), "--info"], capture_output=True, text=True,
                       encoding="utf-8", errors="replace", timeout=120)
    if r.returncode or '"frames"' not in r.stdout and "%d" % FRAMES not in r.stdout:
        raise RuntimeError(_said(r))


def _source_filter(tmp):
    _python("import vapoursynth as vs\nassert hasattr(vs.core, 'bs'), 'BestSource is not loaded'")


def _ffms2(tmp):
    """Index a clip and read it back, as for the source of a film."""
    from . import indexing
    src = tmp / "clip.mkv"
    r = run([paths.FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=640x360:d=2:r=24", "-c:v", "libx264", src])
    if r.returncode:
        raise RuntimeError("ffmpeg: " + _said(r))
    index = indexing.index_path(src)
    try:
        if not indexing.prepare(src):
            raise RuntimeError("ffmsindex made no index")
        _python("import vapoursynth as vs\nvs.core.std.LoadPlugin(%r)\nc = vs.core.ffms2.Source(%r, cachefile=%r)\n"
                "assert c.num_frames == 48, c.num_frames\nc.get_frame(47)" % (str(paths.FFMS2), str(src), str(index)))
    finally:
        index.unlink(missing_ok=True)


def _mkvtoolnix(tmp):
    srt = tmp / "a.srt"
    srt.write_text("1\n00:00:01,000 --> 00:00:02,000\nx\n", encoding="utf-8")
    for command in ([paths.MKVMERGE, "-q", "-o", tmp / "a.mks", "--language", "0:eng", srt],
                    [paths.MKVPROPEDIT, "-q", tmp / "a.mks", "--edit", "info", "--set", "title=x"],
                    [paths.MKVEXTRACT, "-q", tmp / "a.mks", "tracks", "0:%s" % (tmp / "b.srt")]):
        r = run(command)
        if r.returncode:
            raise RuntimeError(_said(r))


def _script_helpers(tmp):
    """What generated scripts import: light levels and borders."""
    _python("import awsmfunc\nfrom rekt import rektlvls")


def _felbaker(tmp):
    _python("import vapoursynth as vs\nvs.core.std.LoadPlugin(%r)" % str(paths.FEL))


def _truehdd(tmp):
    problems = tool_problems({"audio": [{"engine": "deew", "fmt": "ddp-atmos", "src": "TrueHD Atmos"}]})
    if problems:
        raise RuntimeError(problems[0])


def _hevc(tmp):
    """Two seconds of HDR10 to put metadata into."""
    out = tmp / "clip.hevc"
    r = run([paths.FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=24", "-frames:v", str(FRAMES), "-pix_fmt", "yuv420p10le",
             "-strict", "-1", tmp / "clip.y4m"])
    if not r.returncode:
        r = run([paths.X265, "--y4m", tmp / "clip.y4m", "--preset", "ultrafast", "--output-depth", "10", "--repeat-headers", "-o", out])
    if r.returncode or not out.is_file():
        raise RuntimeError(_said(r))
    return out


def _steps(*commands):
    for command in commands:
        r = run(command)
        if r.returncode:
            raise RuntimeError("%s: %s" % (command[1], _said(r)))


def _dovi(tmp):
    """The way of the metadata in an encode: active area, into the stream, out again, one for every frame."""
    clip, rpu, made, back = _hevc(tmp), tmp / "a.rpu", tmp / "dv.hevc", tmp / "back.rpu"
    (tmp / "generate.json").write_text(json.dumps({"cm_version": "V29", "length": FRAMES, "level6": {
        "max_display_mastering_luminance": 1000, "min_display_mastering_luminance": 1, "max_content_light_level": 500,
        "max_frame_average_light_level": 60}}))
    (tmp / "bars.json").write_text(json.dumps({"active_area": {
        "presets": [{"id": 0, "left": 0, "right": 0, "top": 40, "bottom": 40}], "edits": {"all": 0}}}))
    _steps([paths.DOVI, "generate", "-j", tmp / "generate.json", "-o", tmp / "g.rpu"],
           [paths.DOVI, "editor", "-i", tmp / "g.rpu", "-j", tmp / "bars.json", "-o", rpu])
    fit_active_area({"video": {"crop": [0, 0, 0, 0], "width": 320, "height": 180}, "info": {"width": 640, "height": 360}}, rpu)
    _steps([paths.DOVI, "inject-rpu", "-i", clip, "--rpu-in", rpu, "-o", made], [paths.DOVI, "extract-rpu", made, "-o", back])
    said = run([paths.DOVI, "info", "-i", back, "-s"]).stdout or ""
    for wanted in ("Frames: %d" % FRAMES, "Profile: 8", "top=20, bottom=20"):
        if wanted not in said:
            raise RuntimeError("the metadata came back without '%s'" % wanted)


def _hdr10plus(tmp):
    """HDR10+ into a stream and out again."""
    clip, made, back = _hevc(tmp), tmp / "plus.hevc", tmp / "back.json"
    frame = {"BezierCurveData": {"Anchors": [102, 205, 307, 410, 512, 614, 717, 819, 922], "KneePointX": 0, "KneePointY": 0},
             "LuminanceParameters": {"AverageRGB": 100, "LuminanceDistributions": {
                 "DistributionIndex": [1, 5, 10, 25, 50, 75, 90, 95, 99], "DistributionValues": [1, 2, 3, 4, 5, 6, 7, 8, 9]},
                 "MaxScl": [1000, 1000, 1000]},
             "NumberOfWindows": 1, "TargetedSystemDisplayMaximumLuminance": 400, "SceneId": 0}
    (tmp / "plus.json").write_text(json.dumps({
        "JSONInfo": {"HDR10plusProfile": "B", "Version": "1.0"},
        "SceneInfo": [dict(frame, SceneFrameIndex=i, SequenceFrameIndex=i) for i in range(FRAMES)],
        "SceneInfoSummary": {"SceneFirstFrameIndex": [0], "SceneFrameNumbers": [FRAMES]}, "ToolInfo": {"Tool": "enKode", "Version": "1"}}))
    _steps([paths.HDR10P, "inject", "-i", clip, "-j", tmp / "plus.json", "-o", made], [paths.HDR10P, "extract", made, "-o", back])
    frames = len(json.loads(back.read_text(encoding="utf-8")).get("SceneInfo") or [])
    if frames != FRAMES:
        raise RuntimeError("the metadata came back for %d of %d frames" % (frames, FRAMES))


CHECKS = {
    "dovi": (("Dolby Vision", _dovi),),
    "hdr10plus": (("HDR10+", _hdr10plus),),
    "deew": (("DD+ 5.1", lambda t: _convert(t, "5.1(side)", 6, engine="deew", fmt="ddp", bitrate=1024)),
             ("AAC 2.0", lambda t: _convert(t, "stereo", 2, engine="deew", fmt="aac", bitrate=128)),
             ("truehdd fits", _truehdd)),
    "dee_shim": (("DD+ 4.0", lambda t: _convert(t, "4.0", 4, engine="shim", fmt="ddp", bitrate=1024)),),
    "truehdd": (("version", _truehdd),),
    "flac": (("FLAC 2.0", lambda t: _convert(t, "stereo", 2, engine="flac", fmt="flac", bitrate=0)),),
    "x264": (("encode", lambda t: _encode(t, "x264")),),
    "x265": (("encode", lambda t: _encode(t, "x265")),),
    "vapoursynth": (("script", _vapoursynth), ("source filter", _source_filter), ("helpers", _script_helpers), ("x264 reads it", lambda t: _encode(t, "x264"))),
    "vsview": (("script", _vapoursynth), ("source filter", _source_filter)),
    "ffms2": (("index", _ffms2),),
    "mkvtoolnix": (("mux", _mkvtoolnix),),
    "felbaker": (("loads", _felbaker),),
}


def check_tool(name):
    """{id, ok, tests: [{name, ok, error}]}. A tool without a check here is ok with no tests."""
    tests = []
    for label, test in CHECKS.get(name, ()):
        tmp = Path(tempfile.mkdtemp(prefix="enkode-toolcheck-"))
        error = ""
        try:
            test(tmp)
        except SystemExit as exc:
            error = "stopped with %s" % exc.code
        except (Exception, subprocess.TimeoutExpired) as exc:
            error = str(exc) or type(exc).__name__
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        tests.append({"name": label, "ok": not error, "error": error})
        if error:
            break
    return {"id": name, "ok": all(x["ok"] for x in tests), "tests": tests}


def cmd_tool_check(a):
    names = a.tool or list(CHECKS)
    results = []
    for name in names:
        with contextlib.redirect_stdout(io.StringIO()):
            results.append(check_tool(name))
    if a.json:
        print(json.dumps(results, ensure_ascii=False))
        return
    for r in results:
        print("%-12s %s" % (r["id"], "ok (%s)" % ", ".join(x["name"] for x in r["tests"]) if r["ok"] else
                            "FAILED: %s: %s" % (r["tests"][-1]["name"], r["tests"][-1]["error"])))
    if not all(r["ok"] for r in results):
        sys.exit(1)
