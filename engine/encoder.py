"""x264/x265: command blocks, rate-control arguments, encoder process, progress and log statistics."""
from __future__ import annotations

import contextlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime
from pathlib import Path

from . import paths
from .core import (
    _fmt_size, _read_json, _read_log_window, _spawn_kwargs, atomic_write_text, die, num, progress_line,
)
from .config import MASTER_DISPLAY, X264_VBV, film_rc, film_tier, output_fps_float, same_build, tune_args, video_build_key
from .vpy import script_edited, script_hash, wants_bake


def encoder_out_frames(log):
    """Total frames from the encoder log: max M from the progress (N/M frames) or N from the summary
    ('encoded N frames')."""
    try:
        text = _read_log_window(log)
    except Exception:
        return None
    totals = []
    for line in text.splitlines():
        m = X265_PROG.match(line.strip())
        if m and m.group("total"):
            totals.append(int(m.group("total")))
    totals += [int(n) for n in re.findall(r"\bencoded\s+(\d+)\s+frames\b", text)]
    return max(totals) if totals else None


# ---------------------------------------------------------------- x265 / x264 blocks
def rc_args(crf, rc=None):
    """rc = None -> --crf; rc = ('2pass', kbps, pass_n, stats) -> --bitrate/--pass/--stats."""
    if rc and rc[0] == "2pass":
        return ["--bitrate", str(int(rc[1])), "--pass", str(rc[2]), "--stats", str(rc[3])]
    return ["--crf", num(crf)]


def is_hdr(cfg):
    """PQ/BT.2020 output (HDR10, with or without Dolby Vision)."""
    v = cfg.get("video") or {}
    return bool(v.get("hdr") or v.get("dv"))


def extra_args(extra):
    """video.x265_extra as arguments. The encoder gets them without a shell, so quotes around a value come off here."""
    out = []
    for token in shlex.split((extra or "").strip(), posix=False):
        flag, eq, value = token.partition("=") if token.startswith("-") else ("", "", token)
        if len(value) > 1 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        out.append(flag + eq + value)
    return out


def without_zones(extra):
    """x265_extra without --zones: its frame numbers are those of the film, not those of a test sample."""
    out, skip = [], False
    for arg in extra_args(extra):
        if skip:
            skip = False
        elif arg == "--zones":
            skip = True
        elif not arg.startswith("--zones="):
            out.append(arg)
    return " ".join(out)


def x265_block(cfg, crf, preset, qpfile=None, dv_rpu=None, rc=None, chromaloc=None):
    """chromaloc: the chroma siting of the clip (0 left, 2 top left); None = the usual one for HDR / SDR."""
    v = cfg["video"]
    hdr = is_hdr(cfg)
    if chromaloc is None:
        chromaloc = 2 if hdr else 0
    a = rc_args(crf, rc) + ["--preset", preset,
         "--output-depth", "10", "--profile", "main10", "--level-idc", "5.1", "--high-tier",
         "--range", "limited"]
    if hdr:
        a += ["--colorprim", "bt2020", "--transfer", "smpte2084", "--colormatrix", "bt2020nc",
              "--chromaloc", str(chromaloc)]
        # What the source does not say is left out, not made up. x265 refuses Dolby Vision 8.1 without a display.
        display = v.get("master_display") or (MASTER_DISPLAY if v.get("dv") else "")
        if display:
            a += ["--master-display", display]
        if v.get("max_cll"):
            a += ["--max-cll", v["max_cll"]]
        a += ["--hdr10", "--hdr10-opt"]
    else:
        a += ["--colorprim", "bt709", "--transfer", "bt709", "--colormatrix", "bt709",
              "--chromaloc", str(chromaloc)]
    a += ["--repeat-headers", "--hrd", "--aud",
          "--rc-lookahead", "60", "--min-keyint", "24", "--no-open-gop",
          "--no-rect", "--no-amp", "--rskip", "0", "--rd", "4", "--merange", "57", "--no-sao",
          "--no-strong-intra-smoothing", "--no-cutree", "--qcomp", "0.6", "--deblock", "-3:-3",
          "--vbv-maxrate", "160000", "--vbv-bufsize", "160000"]
    a += tune_args(cfg)  # 🔁 aq, psy, ip/pb, bf/ref from film.json -> video.tune
    if dv_rpu:
        a += ["--dolby-vision-profile", "8.1", "--dolby-vision-rpu", str(dv_rpu)]
    if qpfile:
        a += ["--qpfile", str(qpfile)]
    return a + extra_args(v.get("x265_extra"))


def x264_block(cfg, crf, preset, qpfile=None, rc=None):
    vbv_max, vbv_buf = X264_VBV[film_tier(cfg)]
    a = rc_args(crf, rc) + ["--preset", preset, "--profile", "high", "--level", "4.1",
         "--merange", "32", "--no-mbtree", "--qcomp", "0.6", "--deblock", "-3:-3",
         "--no-fast-pskip", "--no-dct-decimate", "--vbv-maxrate", vbv_max,
         "--vbv-bufsize", vbv_buf, "--min-keyint", "24", "--colormatrix", "bt709", "--colorprim", "bt709",
         "--transfer", "bt709"]
    a += tune_args(cfg)  # 🔁 aq, psy, ip/pb, bf/ref from film.json -> video.tune
    a += extra_args(cfg["video"].get("x265_extra"))
    if qpfile:
        a += ["--qpfile", str(qpfile)]
    return a


# ---------------------------------------------------------------- encoder straight from the .vpy (through VSScript)
# noise lines (settings, [INFO] statistics, the last line) -> only in the log, not in the console;
# print_stats() gives the short summary. Warnings/errors stay visible.
ENC_NOISE = re.compile(r"^\s*(?:[\w-]+\s*\[(?:info|debug)\]|encoded \d+ frames)", re.I)
X265_PROG = re.compile(
    r"^(?:x26[45]\s+)?(?:\[\s*[\d.]+%\s*\]\s*)?"
    r"(?P<frames>\d+)(?:/(?P<total>\d+))?\s+Frames?\s+@\s+(?P<fps>[\d.]+)\s+FPS"
    r"\s*\|\s*(?P<kbps>[\d.]+)\s*kb/s\s*\|.*?(?P<size>[\d.]+)\s*(?P<unit>[KMG]?B)\b",
    re.I)


def x264_input(cfg):
    # Python _vdump emits Y4M (header + FRAME markers); let x264 parse it.
    return ["--demuxer", "y4m"]


def x265_input(cfg):
    # Python _vdump emits Y4M; x265 auto-detects geometry/depth/fps from it.
    return ["--y4m"]


def _supports_direct_vpy(encoder, is_x264):
    """True when this encoder build accepts VapourSynth's VSScript reader."""
    try:
        r = subprocess.run([str(encoder), "--fullhelp"], capture_output=True, text=True,
                           errors="replace", timeout=15)
    except Exception:
        return False
    out = (r.stdout or "") + (r.stderr or "")
    return ("--synth-lib" in out) if is_x264 else ("--reader-options" in out)


def pipe_encode(encoder, vpy, xargs, out_path, log_path, limit=None, total=None, label=None,
                est_extra=0, direct=True, on_progress=None):
    """Encode vpy with an encoder; direct VSScript on capable builds, else Y4M via Python _vdump.

    on_progress(frames, total, fps) is called about once a second."""
    if direct and not paths.VSS.is_file():
        die("VapourSynth VSScript library is missing: %s; install/repair VapourSynth (pip install vapoursynth)" % paths.VSS)
    low = getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0)
    is_x264 = Path(encoder).stem.lower() == "x264"
    enc_cmd = [str(encoder)] + [str(a) for a in xargs]
    vsp_cmd = None
    if direct:
        if limit:
            enc_cmd += ["--frames", str(limit)]
        if is_x264:
            enc_cmd += ["--synth-lib", str(paths.VSS), "--output", str(out_path), str(vpy)]
        else:
            enc_cmd += ["--reader-options", "library=" + str(paths.VSS), "--output", str(out_path), "--input", str(vpy)]
    else:
        vsp_cmd = [str(paths.VSPY), str(paths.ENTRY), "_vdump", str(vpy)]
        if limit:
            vsp_cmd += ["--frames", str(limit)]
        enc_cmd += ["--output", str(out_path), "-"]
    vplog_path = Path(str(log_path).rsplit(".", 1)[0] + ".vspipe.log")
    prog_on = bool(total)
    state = {"open": False, "len": 0}
    lock = threading.Lock()
    t0 = time.time()

    def _maxw():
        try:
            return max(60, shutil.get_terminal_size((120, 30)).columns - 1)
        except Exception:
            return 119

    # progress: one source of truth. The encoder (x264/x265) reports the encoded frames and the AVERAGE
    # bitrate from the start (as in StaxRip).
    # The line is redrawn once per second, with the same fields, so the numbers do not jump.
    prog = {"frames": 0, "tot": None, "fps": None, "kbps": None, "t_draw": 0.0}

    def bar(done, fps=None, tot=None, kbps=None, force=False):
        now = time.time()
        with lock:
            prog["frames"] = done
            if tot:
                prog["tot"] = tot
            if fps:
                prog["fps"] = fps
            if kbps is not None:
                prog["kbps"] = kbps
            tt = prog["tot"] or total
            if not force and now - prog["t_draw"] < 1.0 and not (tt and done >= tt):
                return
            prog["t_draw"] = now
            fps_v, kb = prog["fps"], prog["kbps"]
        if on_progress:
            on_progress(done, tt, fps_v)
        cur = 0
        try:
            cur = out_path.stat().st_size
        except Exception:
            cur = 0
        size_txt = ""
        if cur and done and tt:
            est = cur * tt / done + (est_extra or 0)
            size_txt = "%s -> ~%s" % (_fmt_size(cur), _fmt_size(est))
        suffix = ('average %d kb/s' % round(kb)) if kb else ""
        line = progress_line(label, done, tt, fps_v, t0, suffix, size_txt, maxw=_maxw())
        with lock:
            pad = max(0, state["len"] - len(line))
            sys.stdout.write("\r" + line + " " * pad)
            sys.stdout.flush()
            state["len"] = len(line)
            state["open"] = True

    def close_bar():
        with lock:
            if state["open"]:
                sys.stdout.write("\n")
                sys.stdout.flush()
                state["open"] = False
                state["len"] = 0

    failed = False
    fatal_re = re.compile(
        r"(encoder_open\(\) failed|unrecognized option|unknown option|\[error\]:|Error:|"
        r"invalid argument|could not open|no such file or directory)", re.I)

    def _fatal(text):
        nonlocal failed
        if not direct and fatal_re.search(text):
            failed = True
        return failed

    with open(log_path, "w", encoding="utf-8", errors="replace") as logf, \
            (open(vplog_path, "w", encoding="utf-8", errors="replace") if not direct else contextlib.nullcontext()) as vplog:
        vsp = None
        if direct:
            enc = subprocess.Popen(enc_cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                   **_spawn_kwargs(low))
        else:
            vsp = subprocess.Popen(vsp_cmd, stdout=subprocess.PIPE, stderr=vplog,
                                   env=dict(os.environ, PYTHONUNBUFFERED="1"), **_spawn_kwargs(low))
            try:
                enc = subprocess.Popen(enc_cmd, stdin=vsp.stdout, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                       **_spawn_kwargs(low))
            except BaseException:
                vsp.kill()
                vsp.wait()
                raise
            vsp.stdout.close()

        def stop_encoder():
            for p in (enc, vsp):
                if p is not None and p.poll() is None:
                    p.kill()
                    p.wait()
        try:
            if not prog_on:
                while True:
                    b = os.read(enc.stdout.fileno(), 8192)
                    if not b:
                        break
                    t = b.decode("utf-8", "replace")
                    logf.write(t); logf.flush()
                    sys.stdout.write(t); sys.stdout.flush()
                    if _fatal(t):
                        break
            else:
                buf = ""
                while True:
                    b = os.read(enc.stdout.fileno(), 8192)
                    if not b:
                        break
                    t = b.decode("utf-8", "replace")
                    logf.write(t); logf.flush()
                    buf += t
                    while True:
                        mr = buf.find("\r"); mn = buf.find("\n")
                        if mr < 0 and mn < 0:
                            break
                        if mr >= 0 and (mn < 0 or mr < mn):
                            seg, buf = buf[:mr], buf[mr + 1:]
                        else:
                            seg, buf = buf[:mn], buf[mn + 1:]
                        if not seg:
                            continue
                        m = X265_PROG.match(seg.strip())
                        if m:
                            bar(int(m.group("frames")), float(m.group("fps")), kbps=float(m.group("kbps")),
                                tot=int(m.group("total")) if m.group("total") else None)
                        elif ENC_NOISE.match(seg):
                            continue
                        else:
                            close_bar()
                            sys.stdout.write(seg + "\n"); sys.stdout.flush()
                            if _fatal(seg):
                                break
                    if failed:
                        break
                if buf.strip() and not ENC_NOISE.match(buf) and not X265_PROG.match(buf.strip()):
                    close_bar()
                    sys.stdout.write(buf.strip() + "\n"); sys.stdout.flush()
                    _fatal(buf)
                close_bar()
        except KeyboardInterrupt:
            close_bar()
            stop_encoder()
            die('interrupted from keyboard')
        except BaseException:       # a full disk, a closed console: an encoder nobody reads from must not go on for hours
            stop_encoder()
            raise
        if failed:
            close_bar()
            stop_encoder()
        rc = enc.wait()
        rcv = vsp.wait() if vsp is not None else 0
    if rc != 0 or rcv != 0:
        if direct:
            print('ERROR: encoder rc=%d; see %s' % (rc, log_path))
        else:
            print('ERROR: encoder rc=%d, vpy dump rc=%d; see %s and %s' % (rc, rcv, log_path, vplog_path))
        return False
    return True


def encode_rc(cfg, vpy, out, log, crf, preset, rcs, qpfile=None, dv_rpu=None, limit=None, total=None,
              label=None, est_extra=0, codec=None, chromaloc=None, on_progress=None):
    """Run the encode for rc: ('crf', x) = one pass; ('2pass', kbps) = pass 1 (no output) + pass 2.
    The final log (pass 2) is `log`; pass 1 writes <log>.pass1.log. Return True/False."""
    codec = codec or cfg.get("codec", "x265")
    enc = paths.X264 if codec == "x264" else paths.X265
    direct = paths.VSS.is_file() and (paths.IS_WINDOWS or _supports_direct_vpy(enc, codec == "x264"))

    def args_for(rc):
        if codec == "x264":
            raw = [] if direct else x264_input(cfg)
            return raw + x264_block(cfg, crf, preset, qpfile=qpfile, rc=rc)
        raw = [] if direct else x265_input(cfg)
        return raw + x265_block(cfg, crf, preset, qpfile=qpfile, dv_rpu=dv_rpu, rc=rc, chromaloc=chromaloc)

    if rcs[0] != "2pass":
        return pipe_encode(enc, vpy, args_for(None), out, log, limit=limit, total=total, label=label,
                           est_extra=est_extra, direct=direct, on_progress=on_progress)

    def part(before):
        """Progress over both passes together."""
        return on_progress and (lambda done, tot, fps: on_progress(done + before * (tot or 0), 2 * (tot or 0), fps))
    stats = Path(str(out) + ".stats")
    log1 = Path(str(log).rsplit(".", 1)[0] + ".pass1.log")
    if not pipe_encode(enc, vpy, args_for(("2pass", rcs[1], 1, stats)), Path(os.devnull), log1, limit=limit,
                       total=total, label=(label or "encode") + " pass 1", direct=direct, on_progress=part(0)):
        return False
    ok = pipe_encode(enc, vpy, args_for(("2pass", rcs[1], 2, stats)), out, log, limit=limit, total=total,
                     label=(label or "encode") + " pass 2", est_extra=est_extra, direct=direct, on_progress=part(1))
    if ok:
        for p in stats.parent.glob(stats.name + "*"):   # .stats, .stats.cutree / .mbtree / .temp
            p.unlink(missing_ok=True)
    return ok


def write_encode_state(d, **kw):
    """encode.json: what actually ran. The verifier, film state and the resume check read it before film.json,
    so a CRF given on the command line counts.

    rc, crf, bitrate, preset, tune, extra, limit, started; and once the encoder is done: finished, stats,
    build_key, script_key, frames (measured on the clip), encoded (the encoder's file), output (the stream to
    mux; None while a bake still waits for its RPU) and error (why the stream cannot be used)."""
    p = d / "encode.json"
    st = _read_json(p)
    if not isinstance(st, dict):
        st = {}
    st.update(kw)
    atomic_write_text(p, json.dumps(st, indent=2, ensure_ascii=False))


def now_text():
    return datetime.now().strftime("%Y-%m-%d %H:%M")


def encoder_version(text):
    """The build in an encoder log or in --version: "4.3+22+73" (x265), "3223+44" (x264); "" when it is not there."""
    m = re.search(r"HEVC encoder version (\d[\d.+]*)|\bcore \d+ r(\d[\d+]*)|\bx264 0\.\d+\.(\d[\d+]*)", text or "")
    return next((x.rstrip(".+") for x in m.groups() if x), "") if m else ""


def finish_encode(cfg, d, out, log, expected=0, output=True):
    """Record a finished encoder run in encode.json; returns its statistics.

    The frame count must be the one measured on the clip. If it is not, the stream stays on disk, the reason
    goes into encode.json and the command fails. output=False: a bake that still needs its RPU."""
    st = x265_stats(log)
    got = int(st["frames"]) if st else 0
    error = None
    if expected and got != expected:
        error = "the encoder wrote %s frames, the clip has %d" % (got or "an unknown number of", expected)
    write_encode_state(d, finished=now_text(), stats=st, encoder=encoder_version(_read_log_window(log)), build_key=video_build_key(cfg), frames=got or None,
                       encoded=out.name, output=out.name if output and not error else None, error=error)
    if error:
        die("%s: not adding metadata and not muxing. %s was kept; see %s. film encode --force encodes again" % (
            error, out.name, log.name))
    return st


ENCODE_STREAMS = {"x264": ("video.264",), "x265": ("video_dv.hevc", "video.hevc")}


def _expected_bytes(st, fps):
    """Size of an encode by its own statistics."""
    return float(st["stats"]["kbps"]) * 1000 / 8 * st["stats"]["frames"] / fps


def stream_in_final(cfg, d):
    """The final .mkv when it holds the video of the current encode.json, else None.

    film cleanup deletes the elementary stream of such a film; mux, encode and state then use this file. mux.json
    says which encode was muxed. Cheap: film mux still counts the frames before it replaces anything."""
    st, mux = _read_json(d / "encode.json"), _read_json(d / "mux.json")
    name, stats = mux.get("final"), st.get("stats") or {}
    if not st.get("finished") or st.get("error") or st.get("limit") or not stats.get("frames"):
        return None
    if not st.get("build_key") or mux.get("encode_key") != st["build_key"]:
        return None
    # build_key does not cover --crf, so the encode is identified by its end time too
    muxed = mux.get("encode_finished")
    if (muxed != st["finished"]) if muxed else (str(mux.get("at") or "")[:16] < st["finished"]):
        return None
    if not isinstance(name, str) or not name.lower().endswith(".mkv") or Path(name).name != name:
        return None
    path = d / name
    try:
        return path if path.stat().st_size >= 0.95 * _expected_bytes(st, output_fps_float(cfg)) else None
    except (OSError, KeyError, TypeError, ValueError, ZeroDivisionError):
        return None


def encoded_stream(cfg, d):
    """The video stream to mux: the one the last encode recorded, else the final .mkv that holds it, else the newest
    stream (older films)."""
    st = _read_json(d / "encode.json")
    if st.get("error"):
        die("the last video encode is not usable (%s); film encode --force encodes again" % st["error"])
    if st.get("started") and not st.get("finished"):
        die("the last video encode (started %s) did not finish; run film encode" % st["started"])
    if st.get("finished") and "output" in st and not st["output"]:
        die("the encode is done but its Dolby Vision RPU was not added yet; run film encode to continue from there")
    names = ENCODE_STREAMS.get(cfg.get("codec", "x265"), ENCODE_STREAMS["x265"])
    if st.get("output") and (d / st["output"]).is_file() and st["output"] in names:
        return d / st["output"]
    held = stream_in_final(cfg, d)
    if held:
        return held
    found = [d / n for n in names if (d / n).is_file()]
    if not found:
        die("can't find the video stream (%s) in %s; run film encode" % (" / ".join(names), d))
    return max(found, key=lambda q: q.stat().st_mtime)


def encode_can_resume(cfg, d, crf=None, bitrate=None, preset=None, no_bake=False):
    """The finished video encode that `film encode` can reuse, or None when it has to encode.

    -> {"stage": "done" (go on with audio and mux) or "inject" (a bake that only misses its RPU),
        "file": Path, "frames": int, "finished": str}
    It is reused only if film.json still asks for the same encode (build_key, rate control, preset, bake) and
    the stream is there, complete by frame count and size. The optional arguments are the command line ones."""
    st = _read_json(d / "encode.json")
    stats = st.get("stats") or {}
    if not st.get("finished") or st.get("error") or st.get("limit") or not stats.get("frames"):
        return None
    if not st.get("build_key") or not same_build(st["build_key"], cfg):
        return None
    try:
        rc = film_rc(cfg, crf=crf, bitrate=bitrate)
        if st.get("rc") != rc[0] or float(st.get("crf" if rc[0] == "crf" else "bitrate") or 0) != float(rc[1]):
            return None
        if st.get("preset") != (preset or cfg["video"]["preset"]):
            return None
        frames = int(st.get("frames") or (cfg.get("info") or {}).get("frames") or 0)
        if frames and int(stats["frames"]) != frames:
            return None
        bake = wants_bake(cfg) and not no_bake
        name = "video.264" if cfg.get("codec", "x265") == "x264" else ("video_dv.hevc" if bake else "video.hevc")
        stage = "done"
        if bake and "output" in st and not st["output"]:
            stage, name = "inject", st.get("encoded") or "out.hevc"
        elif st.get("output") and st["output"] != name:
            return None
        path = d / name
        if stage == "done" and not path.is_file():
            path = stream_in_final(cfg, d) or path       # film cleanup removed the stream
        if path.stat().st_size < 0.95 * _expected_bytes(st, output_fps_float(cfg)):   # added metadata only makes it bigger
            return None
        script = d / ("bake.vpy" if bake else "video.vpy")
        if st.get("script_key") and script_edited(script) and script_hash(
                script.read_text(encoding="utf-8", errors="replace")) != st["script_key"]:
            return None
    except (OSError, KeyError, TypeError, ValueError, ZeroDivisionError):
        return None
    return {"stage": stage, "file": path, "frames": int(stats["frames"]), "finished": st["finished"]}


def x265_stats(log_path: Path):
    """Final statistics from x265.log OR x264.log (the name stays for compatibility)."""
    try:
        t = _read_log_window(log_path)
    except Exception:
        return None
    m = re.search(r"encoded (\d+) frames in [\d.]+s \(([\d.]+) fps\), ([\d.]+) kb/s, Avg QP:([\d.]+)", t)
    if m:
        d = {"frames": int(m.group(1)), "fps": float(m.group(2)), "kbps": float(m.group(3)), "avg_qp": float(m.group(4))}
    else:
        m = re.search(r"encoded (\d+) frames, ([\d.]+) fps, ([\d.]+) kb/s", t)   # x264
        if not m:
            return None
        d = {"frames": int(m.group(1)), "fps": float(m.group(2)), "kbps": float(m.group(3))}
    # x265: 'frame B:   1234, Avg QP:20.10'; x264: 'frame B:58000 Avg QP:21.02  size: ...'
    types = dict((k, (int(n.replace(",", "")), float(q))) for k, n, q in
                 re.findall(r"frame ([IPB]):\s*([\d,]+),?\s+Avg QP:\s*([\d.]+)", t))
    if "B" in types:
        d["b_qp"] = types["B"][1]
    # rate control: x264 'rc=crf' / 'rc=2pass' | x265 'Rate Control ...: CRF-19.0' / 'ABR-9000 kbps'
    d["rc"] = "2pass" if re.search(r"\brc=(?:2pass|abr)\b|ABR-\d", t) else ("crf" if re.search(r"\brc=crf\b|CRF-\d", t) else None)
    if "avg_qp" not in d and types:
        tot = sum(n for n, _ in types.values())
        if tot:
            d["avg_qp"] = sum(n * q for n, q in types.values()) / tot
    return d


def print_stats(st):
    if not st:
        print('   (log has no final x265 line)')
        return
    line = '   %d frames, %.2f fps, %.0f kb/s' % (st["frames"], st["fps"], st["kbps"])
    if st.get("avg_qp") is not None:
        line += ", Avg QP %.2f" % st["avg_qp"]
    if "b_qp" in st:
        line += ' | B QP %.2f, ratio %.2f' % (st["b_qp"], (st["kbps"] / 1000.0) / st["b_qp"])
    print(line)
