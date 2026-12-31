"""film selftest and film deploy."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

from . import paths
from .core import die, run
from .config import COMPACT_KBPS, film_rc, film_tune, save_film, strip_jsonc
from .langs_data import SUB_LANG_ALIASES
from .langs import language_base_code, language_label_is_bare, normalize_lang, pretty_sub_name, source_language_tag
from .audio import AUDIO_DEFAULTS_BUILTIN, _deew_mode, audio_plan, merge_audio_defaults
from .subs import dedupe_sub_names, normalize_subtitle_languages, source_mkv_meta
from .vpy import build_vpy
from .encoder import X265_PROG, encoder_out_frames, x265_stats
from .hdr import has_hdr10plus
from .quality import PLAN_TESTE
from .description import audio_note_lines, description_log_lines
from .state import _engine_info, running_jobs
from .jobs_queue import _queue_parse, _queue_test_summary

# ---------------------------------------------------------------- selftest / deploy
SELFTEST_DIR = paths.TEMPROOT / "filmdev"


# film selftest: opens compare_files.vpy without VSView and checks source vs tests on the same frame
SELFTEST_ALIGN = r"""
import sys, types, runpy
import numpy as np
outs = {}
m = types.ModuleType("vsview")
m.set_output = lambda c, n=None, **k: outs.__setitem__(n, c)
sys.modules["vsview"] = m
runpy.run_path(sys.argv[1], run_name="__vapoursynth__")
ks = list(outs)
src = outs[ks[0]]
nf = min(c.num_frames for c in outs.values())
g = lambda c, n: np.asarray(c.get_frame(n)[1]).astype(np.float32)
worst = 0.0
for n in sorted({0, nf // 4, nf // 2 - 1, nf // 2, nf // 2 + 1, nf - 1}):
    for k in ks[1:]:
        worst = max(worst, float(np.abs(g(src, n) - g(outs[k], n)).mean()))
print("ALIGN outs=%d frames={%s} fps=%d worst=%.2f" % (len(ks), ",".join(sorted({str(c.num_frames) for c in outs.values()})),
      len({(c.fps_num, c.fps_den) for c in outs.values()}), worst))
"""


def cmd_selftest(a):
    """The full test on two short clips (D:/films/_tests/filmdev): x264 Compact 2-pass and x265 FEL bake
    with CLL measurement, up to the .mkv. ~5 min, lowest priority, no notifications and no final verifier."""
    if paths.IS_WINDOWS:
        import ctypes
        ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x40)
    else:
        os.nice(19)
    base = SELFTEST_DIR
    sdr, uhd = base / "sdr.mkv", base / "uhd.mkv"
    if not sdr.is_file() or not uhd.is_file():
        die('test clips %s and %s are missing (75 s from a 1080p remux, 40 s from a UHD DV P7 FEL remux)' % (sdr, uhd))
    selftest_audio = base / "audio_defaults.json"
    selftest_audio.write_text(json.dumps(AUDIO_DEFAULTS_BUILTIN, indent=2) + "\n", encoding="utf-8")
    env = dict(os.environ, FILM_NOTIFY="0", FILM_NO_VERIFY="1",
               FILM_AUDIO_DEFAULTS=str(selftest_audio))
    me = [sys.executable, str(paths.ENTRY)]
    res = []
    t0 = time.time()

    def step(label, args, expect_ok=True):
        r = subprocess.run(me + args, env=env, capture_output=True, text=True, errors="replace")
        ok = (r.returncode == 0) == expect_ok
        res.append((ok, label))
        print("  [%s] %s" % ("ok" if ok else 'FAILED', label))
        if not ok:
            print("\n".join((r.stdout + r.stderr).strip().splitlines()[-12:]))
        return ok

    def check(label, cond):
        res.append((bool(cond), label))
        print("  [%s] %s" % ("ok" if cond else 'FAILED', label))

    def fresh(nm):
        p = base / nm
        shutil.rmtree(p, ignore_errors=True)
        if p.exists():
            p = base / ("%s_%d" % (nm, int(time.time())))
        return p

    acr = subprocess.run(me + ["autocrop", "--src", str(sdr), "--json", "--samples", "12"],
                         env=env, capture_output=True, text=True, errors="replace")
    acr_out = acr.stdout or ""
    check("autocrop: streamed progress lines and AUTOCROP JSON both survive",
          acr.returncode == 0
          and "Crop: indexing source [" in acr_out
          and "Crop: measuring black bars [" in acr_out
          and "AUTOCROP {" in acr_out)

    def plan_for(codec, profile, channels, layout, title="Main", tier="transparent", defaults=None):
        track = {
            "codec_name": codec, "profile": profile, "channels": channels,
            "channel_layout": layout, "tags": {"language": "eng", "title": title},
            "disposition": {"default": 1}, "index": 1, "bits_per_raw_sample": 24,
        }
        return audio_plan(track, [track], tier, defaults if defaults is not None else AUDIO_DEFAULTS_BUILTIN)

    def mode(plan):
        """The deew options that go with a plan; they are worked out when the track is converted."""
        return _deew_mode(plan, 8 if "7.1" in plan["suffix"] else 6, 0)

    def custom_defaults(**overrides):
        values = json.loads(json.dumps(AUDIO_DEFAULTS_BUILTIN))
        values.update(overrides)
        return values

    p71c = plan_for("dts", "DTS-HD MA", 8, "7.1", tier="compact")
    p71z = plan_for("dts", "DTS-HD MA", 8, "7.1")
    patmc = plan_for("truehd", "Dolby TrueHD + Atmos", 8, "7.1", tier="compact")
    p51c = plan_for("dts", "DTS-HD MA", 6, "5.1", tier="compact")
    p51z = plan_for("dts", "DTS-HD MA", 6, "5.1")
    p30c = plan_for("flac", "", 3, "3.0", tier="compact")
    p30z = plan_for("flac", "", 3, "3.0")
    p40c = plan_for("flac", "", 4, "4.0", tier="compact")
    p61z = plan_for("dts", "DTS-HD MA", 7, "6.1")
    p20z = plan_for("flac", "", 2, "stereo")
    pcom2 = plan_for("ac3", "", 2, "stereo", "Commentary")
    pcom1 = plan_for("ac3", "", 1, "mono", "Commentary")
    pcom5 = plan_for("ac3", "", 6, "5.1", "Commentary")
    pcomflac = plan_for("flac", "", 2, "stereo", "Commentary")
    pmain5copy = plan_for("ac3", "", 6, "5.1")
    pdx71 = plan_for("dts", "DTS:X", 8, "7.1")
    pdx51 = plan_for("dts", "DTS:X", 6, "5.1")
    phr71 = plan_for("dts", "DTS-HD HR", 8, "7.1")
    phr51 = plan_for("dts", "DTS-HD HR", 6, "5.1", tier="compact")
    phr20 = plan_for("dts", "DTS-HD HR", 2, "stereo")
    pcomhr = plan_for("dts", "DTS-HD HR", 2, "stereo", "Commentary")
    p20dee = plan_for("flac", "", 2, "stereo", defaults=custom_defaults(main_stereo_engine="dee"))
    p71flac = plan_for("dts", "DTS-HD MA", 8, "7.1",
                       defaults=custom_defaults(main_surround_engine="flac"))
    patmflac = plan_for("truehd", "Dolby TrueHD + Atmos", 8, "7.1",
                        defaults=custom_defaults(main_surround_engine="flac"))
    patmstd = plan_for("truehd", "Dolby TrueHD + Atmos", 8, "7.1",
                       defaults=custom_defaults(object_audio="standard"))
    p20copy = plan_for("flac", "", 2, "stereo",
                       defaults=custom_defaults(main_stereo_engine="copy"))
    p71copy = plan_for("dts", "DTS-HD MA", 8, "7.1",
                       defaults=custom_defaults(main_surround_engine="copy"))
    check("audio plan tier: 7.1 compact 1280, Clear 1536, Atmos compact 1280",
          p71c["bitrate"] == 1280 and p71z["bitrate"] == 1536 and patmc["bitrate"] == 1280
          and p71c["engine"] == "deew" and p71z["engine"] == "deew")
    check("audio plan tier: 5.1 compact 768, Clear 1024; 3.0 320, 4.0 448; 6.1 becomes 5.1 1024",
          p51c["bitrate"] == 768 and p51z["bitrate"] == 1024 and p30c["bitrate"] == 320
          and p30z["bitrate"] == 320 and p40c["bitrate"] == 448 and p61z["bitrate"] == 1024
          and p61z["engine"] == "deew" and str(p61z.get("downmix")) == "6")
    check("audio plan main: 2.0 FLAC, lossy 5.1 copy",
          p20z["engine"] == "flac" and p20z["fmt"] == "flac"
          and pmain5copy["engine"] == "copy")
    check("audio plan DTS:X: 7.1 Atmos bluray 1536, 5.1 Atmos streaming 1024",
          pdx71["engine"] == "deew" and pdx71["fmt"] == "ddp-atmos"
          and pdx71["bitrate"] == 1536 and mode(pdx71) == ["--ddp-atmos-mode", "bluray"]
          and pdx51["engine"] == "deew" and pdx51["fmt"] == "ddp-atmos"
          and pdx51["bitrate"] == 1024 and mode(pdx51) == ["--ddp-atmos-mode", "streaming"])
    check("audio plan DTS-HD HR: 2.0 DD+ 256, 5.1/7.1 DEE, no manual core",
          phr20["engine"] == "deew" and phr20["fmt"] == "ddp" and phr20["bitrate"] == 256
          and phr51["engine"] == "deew" and phr51["fmt"] == "ddp"
          and phr51["bitrate"] == 768
          and phr71["engine"] == "deew" and phr71["fmt"] == "ddp"
          and phr71["bitrate"] == 1536
          and "manual" not in (phr51["engine"], phr71["engine"]))
    check("audio plan commentary: DTS-HD HR 2.0 AAC 160",
          pcomhr["engine"] == "deew" and pcomhr["fmt"] == "aac"
          and pcomhr["bitrate"] == 160)
    check("audio plan custom defaults: stereo DEE 384, surround FLAC, copy, standard objects",
          p20dee["engine"] == "deew" and p20dee["fmt"] == "ddp"
          and p20dee["bitrate"] == 384
          and p71flac["engine"] == "flac" and p71flac["fmt"] == "flac"
          and p71flac["suffix"] == "FLAC7.1"
          and "no Atmos/DTS:X" in patmflac["action"]
          and patmstd["engine"] == "deew" and patmstd["fmt"] == "ddp"
          and patmstd["bitrate"] == 1536 and mode(patmstd) == ["--ddp-mode", "bluray"]
          and p20copy["engine"] == "copy" and p20copy["suffix"] == "FLAC2.0"
          and p71copy["engine"] == "copy" and p71copy["suffix"] == "DTSHDMA7.1")
    merged_audio = merge_audio_defaults({
        "main_stereo_engine": "copy", "main_surround_engine": "flac",
        "object_audio": "standard", "tiers": {"compact": {"main_1_0_2_0": 222}},
    })
    bad_audio = False
    try:
        merge_audio_defaults({"main_surround_engine": "bogus"})
    except ValueError:
        bad_audio = True
    check("audio defaults: routing fields merge and reject invalid values",
          merged_audio["main_stereo_engine"] == "copy"
          and merged_audio["main_surround_engine"] == "flac"
          and merged_audio["object_audio"] == "standard"
          and merged_audio["tiers"]["compact"]["main_1_0_2_0"] == 222
          and merged_audio["tiers"]["compact"]["main_7_1"] == 1280
          and bad_audio)
    note16 = {"engine": "flac", "src": "FLAC", "label": "2.0", "bits": 16,
              "action": "FLAC 16-bit, no dither (source is 16-bit)"}
    note24 = dict(note16, bits=24, action="FLAC 16-bit with dither (source is 24-bit)")
    note24ro = dict(note16, bits=24, action="FLAC 16 biti cu dither (sursa e 24 biti)")
    note16ro = dict(note16, action="FLAC 16 biti, fara dither (sursa e 16 biti)")
    note_dpcm = dict(note24, src="DTS-HD MA", label="1.0")
    note_copy = {"engine": "copy", "src": "FLAC", "label": "2.0", "bits": 16,
                 "action": "Main: copy (FLAC)"}
    check("audio description: 16-bit FLAC source stays 16-bit, no dither claim",
          audio_note_lines({"audio": [note16]}) == ["AUDIO 1 is unmodified from the Audio source."]
          and audio_note_lines({"audio": [note16ro]}) == ["AUDIO 1 is unmodified from the Audio source."])
    check("audio description: 24-bit FLAC source says dithered from 24-bit",
          audio_note_lines({"audio": [note24]}) == ["AUDIO 1 was dithered to 16-bit from 24-bit FLAC 2.0."]
          and audio_note_lines({"audio": [note24ro]}) == ["AUDIO 1 was dithered to 16-bit from 24-bit FLAC 2.0."])
    check("audio description: DTS-HD MA to FLAC16 mentions conversion and dither",
          audio_note_lines({"audio": [note_dpcm]}) == ["AUDIO 1 was converted and dithered to FLAC 1.0 16-bit from DTS-HD MA 1.0."])
    check("audio description: copied lossless FLAC is not labelled lossy",
          audio_note_lines({"audio": [note_copy]}) == ["AUDIO 1 stayed untouched (16-bit FLAC 2.0)."])
    check("audio plan commentary: a lossy one is copied, lossless 2.0 AAC 160",
          pcom2["engine"] == "copy" and pcom1["engine"] == "copy" and pcom5["engine"] == "copy"
          and pcomflac["engine"] == "deew" and pcomflac["fmt"] == "aac" and pcomflac["bitrate"] == 160)
    check("subs language: nob NOB -> Norwegian Bokmål, nno NN -> Norwegian Nynorsk",
          SUB_LANG_ALIASES.get("nob") == "nob" and SUB_LANG_ALIASES.get("nno") == "nno"
          and pretty_sub_name("nob", "NOB") == "Norwegian Bokmål"
          and pretty_sub_name("nno", "NN") == "Norwegian Nynorsk"
          and pretty_sub_name("nob", "Norwegian") == "Norwegian Bokmål")
    check("subs language variants: pt-BR / es-ES / zh-Hant names",
          normalize_lang("pt_BR") == "pt-BR" and normalize_lang("zh-Hant") == "zh-Hant"
          and normalize_lang("chs") == "zh-Hans" and normalize_lang("es-ES") == "es-ES"
          and pretty_sub_name("pt-BR", "Portuguese") == "Portuguese (Brazil)"
          and pretty_sub_name("es-ES", "Spanish") == "Spanish (Spain)"
          and pretty_sub_name("zh-Hant", "Chinese") == "Chinese (Traditional)"
          and pretty_sub_name("zh-Hans", "Chinese") == "Chinese (Simplified)")
    check("subs language names: no double labels, source IETF wins",
          pretty_sub_name("en-GB", "English (GB)") == "English (GB)"
          and pretty_sub_name("eng", "English (GB)") == "English (GB)"
          and pretty_sub_name("eng", "English (English (GB))") == "English (GB)"
          and not language_label_is_bare("eng", "English (Signs)")
          and source_language_tag("eng", "en", "English (GB)") == "en-GB")
    plain_subs = [
        {"codec": "PGS", "lang": "dan", "name": "Danish", "enabled": False},
        {"codec": "subrip", "lang": "dan", "name": "Danish", "enabled": True},
    ]
    dedupe_sub_names(plain_subs)
    both_subs = [
        {"codec": "PGS", "lang": "dan", "name": "Danish", "enabled": True},
        {"codec": "subrip", "lang": "dan", "name": "Danish", "enabled": True},
    ]
    dedupe_sub_names(both_subs)
    triple_subs = [
        {"codec": "subrip", "lang": "eng", "name": "English", "enabled": True}
        for _ in range(3)
    ]
    dedupe_sub_names(triple_subs)
    check("subs names: disabled PGS ignored; enabled PGS twin gets (PGS); text twins (2), (3); stale (2) is auto",
          plain_subs[1]["name"] == "Danish"
          and both_subs[0]["name"] == "Danish (PGS)" and both_subs[1]["name"] == "Danish"
          and [x["name"] for x in triple_subs] == ["English", "English (2)", "English (3)"]
          and language_label_is_bare("dan", "Danish (2)")
          and not language_label_is_bare("eng", "English (Signs)"))
    desc_log = base / "_desc_stats.log"
    desc_log.write_text(
        "x264 [INFO]: frame I:1 Avg QP:13.00 size:1000\n"
        "x264 [INFO]: kb/s:1234.56\n"
        "encoded 10 frames, 1.00 fps, 1234.56 kb/s, duration 0:00:01.00\n",
        encoding="utf-8",
    )
    desc_lines = description_log_lines(desc_log)
    check("description LOGS: drops the only-bitrate kb/s: line, keeps frame stats and encoded summary",
          len(desc_lines) == 2
          and all("kb/s:" not in ln for ln in desc_lines)
          and any("frame I:" in ln for ln in desc_lines)
          and any("encoded 10 frames" in ln for ln in desc_lines))
    desc_log.unlink(missing_ok=True)
    q_test_line = ('C:\\Film\\Folder' + chr(9) + 'test ' + json.dumps(
        {"mode": "crf", "value": "18,19,20", "variants": ["aq085:aq-strength=0.85"]},
        separators=(",", ":")))
    q_path, q_spec, q_err = _queue_parse(q_test_line)
    check("queue: queued test line keeps path + mode/value/variants",
          q_err is None and q_path.endswith("Folder") and q_spec is not None
          and q_spec["mode"] == "crf" and q_spec["value"] == "18,19,20"
          and q_spec["variants"] == ["aq085:aq-strength=0.85"]
          and _queue_test_summary(q_spec) == "CRF 18,19,20 · variants: aq085")
    big_log = base / "_stats_window.log"
    big_log.write_text(
        "x264 [INFO]: cabac=1 rc=crf crf=20.0\n"
        + "".join("filler [INFO]: frame stats line %05d\n" % i for i in range(40000))
        + "frame I:10 Avg QP:18.00\nframe P:20 Avg QP:19.00\nframe B:30 Avg QP:20.00\n"
        + "encoded 1234 frames, 30.00 fps, 9000.00 kb/s, duration 0:00:41.00\n",
        encoding="utf-8")
    st_window = x265_stats(big_log) or {}
    check("encoder stats: head/tail window keeps rc and final frame stats",
          st_window.get("rc") == "crf" and st_window.get("frames") == 1234
          and st_window.get("b_qp") == 20.0 and st_window.get("kbps") == 9000.0
          and big_log.stat().st_size > 1024 * 1024)
    big_log.unlink(missing_ok=True)
    check("engine info commit read without git spawn", len(_engine_info().get("commit", "")) == 7)
    p_old = X265_PROG.match("x264 1 frames @ 0.872 fps | 43024 kb/s | 215.1 KB")
    p_new = X265_PROG.match("x264 [8.3%] 1/12 frames @ 333.3 fps | 171.46 kb/s | 0:00:00 [-0:00:00] | 0.89 KB [10.72 KB]")
    p_x265 = X265_PROG.match("[6.2%] 1/16 Frames @ 2.907 FPS | 23803 kb/s | 0:00:00 [-0:00:00] | 124.1 KB [1.99 MB]")
    check("encoder progress: pipe and direct-vpy formats, optional percent, N/M total",
          p_old and p_old.group("total") is None and p_old.group("frames") == "1"
          and p_new and p_new.group("frames") == "1" and p_new.group("total") == "12"
          and p_new.group("kbps") == "171.46" and p_x265
          and p_x265.group("total") == "16" and p_x265.group("fps") == "2.907")
    frames_log = base / "_frames_probe.log"
    frames_log.write_text(
        "x264 [6.2%] 1/16 frames @ 12.35 fps | 57644 kb/s | 0:00:00 [-0:00:00] | 300.5 KB [4.81 MB]\r\n"
        "encoded 12 frames, 173.91 fps, 10437.19 kb/s, duration 0:00:00.08\n",
        encoding="utf-8")
    check("encoder log frame guard: max M from progress, no vspipe log needed",
          encoder_out_frames(frames_log) == 16 and not Path(str(frames_log).replace(".log", ".vspipe.log")).exists())
    frames_log.unlink(missing_ok=True)

    print("selftest x264 Compact")
    c = fresh("st_x264")
    n264 = "Selftest.2026.1080p.BluRay.FLAC1.0.x264-Small"
    if step("new x264 compact", ["new", str(sdr), "--no-ask", "--codec", "x264", "--tier", "compact",
                                 "--name", n264, "--dir", str(c)]):
        cfg = json.loads(strip_jsonc((c / "film.json").read_text(encoding="utf-8")))
        check("film.json: tier compact, rc 2pass 11950, aq 0.7",
              cfg.get("tier") == "compact" and cfg["video"].get("rc") == "2pass"
              and cfg["video"].get("bitrate") == COMPACT_KBPS and film_tune(cfg)["aq-strength"] == 0.7)
        step("test 20,23 (CRF)", ["test", "20,23", "--dir", str(c), "--chunks", "1", "--len", "120",
                                  "--skip-start", "0", "--preset", "ultrafast"])
        step('test --abr (2 variants)', ["test", "20", "--dir", str(c), "--variant", "a", "--variant",
                                         "b:aq-strength=1.0", "--abr", "--preset", "ultrafast"])
        if step("test without CRF at Compact = 2-pass at the movie's bitrate",
                ["test", "--dir", str(c), "--variant", "a", "--variant", "c:aq-strength=0.9",
                 "--preset", "ultrafast", "--no-metric"]):
            check("tests: abr_%d_a.mkv + abr_%d_c.mkv" % (COMPACT_KBPS, COMPACT_KBPS),
                  all((c / "tests" / ("abr_%d_%s.mkv" % (COMPACT_KBPS, v))).is_file() for v in "ac"))
        if step("encode 2-pass + audio + mux", ["encode", "--dir", str(c), "--preset", "ultrafast"]):
            sei = (c / "video.264").read_bytes()[:8000].decode("latin1") if (c / "video.264").is_file() else ""
            check("stream: rc=2pass bitrate=11950 vbv 24000/40000",
                  all(x in sei for x in ("rc=2pass", "bitrate=11950", "vbv_maxrate=24000", "vbv_bufsize=40000")))
            lg264 = (c / "x264.log").read_text(encoding="utf-8", errors="replace") if (c / "x264.log").is_file() else ""
            p264 = [X265_PROG.match(line.strip()) for line in re.split(r"[\r\n]+", lg264)]
            check("x264 2-pass: direct VSScript, live M/total progress, no vspipe log",
                  "using external VapourSynth library" in lg264 and any(m and m.group("total") for m in p264)
                  and not (c / "x264.vspipe.log").exists() and not (c / "x264.pass1.vspipe.log").exists())
            check('final .mkv written', (c / (n264 + ".mkv")).is_file())
            ej = json.loads((c / "encode.json").read_text(encoding="utf-8")) if (c / "encode.json").is_file() else {}
            check('encode.json: rc 2pass, finished', ej.get("rc") == "2pass" and ej.get("finished"))
        # name guard: unregistered group -> mux refuses
        fj = c / "film.json"
        t = fj.read_text(encoding="utf-8")
        fj.write_text(t.replace("-Small", "-Small222"), encoding="utf-8")
        r = subprocess.run(me + ["mux", "--dir", str(c), "--no-ask"], env=env, capture_output=True, text=True, errors="replace")
        check('mux refuses group Small222 (because of the name)', r.returncode != 0 and "Small222" in (r.stdout + r.stderr))
        fj.write_text(t, encoding="utf-8")

    print('selftest x264 Transparent (CRF): test -> results -> aligned compare -> CRF encode')
    t = fresh("st_x264t")
    n264t = "Selftest.2026.1080p.BluRay.FLAC1.0.x264-Clear"
    if step("new x264 transparent", ["new", str(sdr), "--no-ask", "--codec", "x264", "--tier", "transparent",
                                     "--no-edges", "--name", n264t, "--dir", str(t)]):
        cfg = json.loads(strip_jsonc((t / "film.json").read_text(encoding="utf-8")))
        check("film.json: tier transparent, rc crf", cfg.get("tier") == "transparent" and film_rc(cfg)[0] == "crf")
        cv_cfg = json.loads(json.dumps(cfg))
        cv_cfg["video"]["crop"] = [2, 2, 2, 2]
        cv_cfg["video"]["width"] = cv_cfg["info"]["width"] - 4
        cv_cfg["video"]["height"] = cv_cfg["info"]["height"] - 4
        cv_cfg["video"]["filters"] = {}
        crop_script = build_vpy(cv_cfg, view="crop")
        source_script = build_vpy(cv_cfg, view="source")
        check("cropview: Before/After crop outputs + source-only script",
              "Before (uncropped)" in crop_script and "After (cropped)" in crop_script
              and "_before_crop = clip" in crop_script
              and crop_script.index("_before_crop = clip") < crop_script.index("clip = core.std.Crop(clip, 2, 2, 2, 2)")
              and "Source (uncropped)" in source_script
              and "clip = core.std.Crop(" not in source_script
              and "clip.set_output()" not in crop_script
              and "clip.set_output()" in build_vpy(cv_cfg))
        if step('test 19,22 (2 chunks, VMAF)', ["test", "19,22", "--dir", str(t), "--chunks", "2", "--len", "120",
                                                "--skip-start", "0", "--preset", "ultrafast"]):
            td = t / "tests"
            rz = (td / "rezultate.txt").read_text(encoding="utf-8") if (td / "rezultate.txt").is_file() else ""
            check('tests\\rezultate.txt: crf_19, crf_22, QP B, WHICH CRF TO USE',
                  all(x in rz for x in ("crf_19", "crf_22", "QP B", 'WHICH CRF TO USE')))
            r = subprocess.run(me + ["teste"], cwd=str(td), env=env, capture_output=True, text=True, errors="replace")
            pl = (t / "plan.txt").read_text(encoding="utf-8") if (t / "plan.txt").is_file() else ""
            check('film teste from tests\\ merges; the section appears only once in plan.txt',
                  r.returncode == 0 and pl.count(PLAN_TESTE) == 1)
            fpsx = str(cfg["info"].get("fps") or "")
            pr = run([paths.FFPROBE, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate",
                      "-of", "csv=p=0", str(td / "crf_19.mkv")])
            check("crf_19.mkv has the source's exact fps (%s)" % fpsx, (pr.stdout or "").strip() == fpsx)
            ar = subprocess.run([sys.executable, "-c", SELFTEST_ALIGN, str(td / "compare_files.vpy")], env=env,
                                capture_output=True, text=True, errors="replace", timeout=900)
            m = re.search(r"ALIGN outs=(\d+) frames=\{(\d+)\} fps=(\d+) worst=([\d.]+)", ar.stdout or "")
            check('compare_files.vpy: source + 2 tests, same frame count and fps, frame-aligned (%s)' % (
                  m.group(0) if m else ((ar.stdout or "") + (ar.stderr or "")).strip()[-160:]),
                  m and m.group(1) == "3" and m.group(3) == "1" and float(m.group(4)) < 12)
        if step("encode CRF + audio + mux", ["encode", "--dir", str(t), "--preset", "ultrafast"]):
            lg = (t / "x264.log").read_text(encoding="utf-8", errors="replace") if (t / "x264.log").is_file() else ""
            check("x264.log: rc=crf", "rc=crf" in lg and (x265_stats(t / "x264.log") or {}).get("rc") == "crf")
            fin = t / (n264t + ".mkv")
            jm = {}
            try:
                jm = json.loads(run([paths.MKVMERGE, "-J", str(fin)]).stdout or "{}")
            except Exception:
                pass
            dd = [tr.get("properties", {}).get("default_duration") for tr in jm.get("tracks", []) if tr.get("type") == "video"]
            fn, _, fd = str(cfg["info"].get("fps") or "0/1").partition("/")
            exp_dd = round(1e9 * int(fd or 1) / int(fn)) if fn.isdigit() else None
            check('final .mkv: exact frame duration (%s ns)' % (dd[0] if dd else "?"),
                  fin.is_file() and dd and exp_dd and abs(dd[0] - exp_dd) <= 1)

    print("selftest x265 FEL bake + CLL")
    u = fresh("st_x265")
    n265 = "Selftest.2026.1080p.UHD.BluRay.DV.HDR10.FLAC1.0.x265-Clear"
    if step("new x265 transparent (DV P7 FEL)", ["new", str(uhd), "--no-ask", "--tier", "transparent",
                                                "--name", n265, "--dir", str(u)]):
        fj = u / "film.json"
        cfg = json.loads(strip_jsonc(fj.read_text(encoding="utf-8")))
        check("film.json: bake, measure_cll, tier transparent",
              cfg["video"].get("bake") and cfg["video"].get("measure_cll") and cfg.get("tier") == "transparent")
        fr = base / "uhd.frames"   # a -c copy cut loses the frames before the first decodable keyframe
        if fr.is_file():
            cfg["info"]["frames"] = int(fr.read_text().strip())
            save_film(cfg, u)
        if step("encode bake + CLL + inject + audio + mux", ["encode", "--dir", str(u), "--preset", "ultrafast"]):
            cfg = json.loads(strip_jsonc(fj.read_text(encoding="utf-8")))
            check("max_cll measured", cfg["video"].get("max_cll_from") == "measured")
            lg265 = (u / "x265.log").read_text(encoding="utf-8", errors="replace") if (u / "x265.log").is_file() else ""
            p265 = [X265_PROG.match(line.strip()) for line in re.split(r"[\r\n]+", lg265)]
            check("x265: direct VSScript, live M/total progress, no vspipe log",
                  "using external VapourSynth library" in lg265 and any(m and m.group("total") for m in p265)
                  and not (u / "x265.vspipe.log").exists() and not (u / "x265.pass1.vspipe.log").exists())
            chk = u / "_chk.rpu"
            run([paths.DOVI, "extract-rpu", "-i", str(u / (n265 + ".mkv")), "-o", str(chk)])
            info = run([paths.DOVI, "info", "-i", str(chk), "-s"]).stdout or ""
            mc = re.match(r"(\d+),(\d+)", cfg["video"].get("max_cll") or "")
            check('RPU in final: profile 8, L5 zero, L6 = measured max_cll',
                  "Profile: 8" in info and "top=0, bottom=0" in info and mc
                  and ("MaxCLL: %s nits, MaxFALL: %s nits" % mc.groups()) in info)
            check('final .mkv written', (u / (n265 + ".mkv")).is_file())
            check("dovi_tool graphs: plot_dv.png + plot_dv_source.png",
                  (u / "plot_dv.png").is_file() and (u / "plot_dv_source.png").is_file())
            r = subprocess.run(me + ["cll", "--dir", str(u), "--file", str(u / (n265 + ".mkv"))], env=env,
                               capture_output=True, text=True, errors="replace")
            mm = re.search(r"MaxCLL ([\d.]+) nits", r.stdout or "")
            mc2 = re.match(r"(\d+),", cfg["video"].get("max_cll") or "")
            check('film cll --file on final: works and gives MaxCLL close to the pre-encode measurement (+-15%)',
                  r.returncode == 0 and mm and mc2 and abs(float(mm.group(1)) / float(mc2.group(1)) - 1) < 0.15)
    print('selftest x265 without bake (HDR + DV on the simple path)')
    p = fresh("st_x265plain")
    n265p = "Selftest.2026.1080p.UHD.BluRay.DV.HDR10.FLAC1.0.x265-Small"
    # 9000 kb/s: on a 40 s clip x265 2-pass at 11950 gives ~12049 and the tier guard stops the mux (correctly)
    if step("new x265 compact --no-bake", ["new", str(uhd), "--no-ask", "--tier", "compact", "--no-bake",
                                           "--bitrate", "9000", "--name", n265p, "--dir", str(p)]):
        fj = p / "film.json"
        cfg = json.loads(strip_jsonc(fj.read_text(encoding="utf-8")))
        fr = base / "uhd.frames"
        if fr.is_file():
            cfg["info"]["frames"] = int(fr.read_text().strip())
            save_film(cfg, p)
        if step('2-pass encode + CLL on video.vpy + RPU at encode + mux', ["encode", "--dir", str(p), "--preset", "ultrafast"]):
            cfg = json.loads(strip_jsonc(fj.read_text(encoding="utf-8")))
            check('max_cll measured (simple path)', cfg["video"].get("max_cll_from") == "measured")
            chk = p / "_chk.rpu"
            run([paths.DOVI, "extract-rpu", "-i", str(p / (n265p + ".mkv")), "-o", str(chk)])
            info = run([paths.DOVI, "info", "-i", str(chk), "-s"]).stdout or ""
            mc = re.match(r"(\d+),(\d+)", cfg["video"].get("max_cll") or "")
            check('RPU in final: profile 8, L6 = measured max_cll',
                  "Profile: 8" in info and mc and ("MaxCLL: %s nits, MaxFALL: %s nits" % mc.groups()) in info)
            lg = (p / "x265.log").read_text(encoding="utf-8", errors="replace") if (p / "x265.log").is_file() else ""
            check("x265: 2-pass (ABR) in log", "ABR-" in lg or "2 pass" in lg.lower() or "bitrate" in lg.lower())
            check("dovi_tool graphs: plot_dv.png + plot_dv_source.png",
                  (p / "plot_dv.png").is_file() and (p / "plot_dv_source.png").is_file())
    hp = base / "hdr10p.mkv"
    if not hp.is_file():
        print('selftest HDR10+: SKIPPED (missing %s, 20 s -c copy from an HDR10+ source)' % hp)
    else:
        print('selftest x265 HDR10+ (inject at mux + hdr10plus_tool graphs)')
        h = fresh("st_hdr10p")
        if step('new x265 compact (HDR10+ source)', ["new", str(hp), "--no-ask", "--tier", "compact", "--bitrate", "9000",
                                                     "--no-edges", "--dir", str(h)]):
            cfg = json.loads(strip_jsonc((h / "film.json").read_text(encoding="utf-8")))
            check('film.json: info.hdr10plus, name with HDR10+ (%s)' % cfg.get("name"),
                  cfg["info"].get("hdr10plus") and ".HDR10+." in cfg.get("name", ""))
            fr = base / "hdr10p.frames"
            if fr.is_file():
                cfg["info"]["frames"] = int(fr.read_text().strip())
                save_film(cfg, h)
            if step("encode 2-pass + HDR10+ inject + mux", ["encode", "--dir", str(h), "--preset", "ultrafast"]):
                fin = h / (cfg["name"] + ".mkv")
                check('final .mkv has HDR10+ (SMPTE 2094-40)', fin.is_file() and has_hdr10plus(fin))
                check("hdr10plus_tool graphs: plot_hdr10plus.png + plot_hdr10plus_source.png",
                      (h / "plot_hdr10plus.png").is_file() and (h / "plot_hdr10plus_source.png").is_file())
    print("selftest film set")
    if (t / "film.json").is_file():
        cfgp = t / "film.json"
        if step("set video (preset/crf/tune/width+height)", ["set", "--dir", str(t), "preset=veryfast",
                                                              "crf=19.5", "tune.aq-strength=0.75",
                                                              "width=1800", "height=1080"]):
            cfg = json.loads(strip_jsonc(cfgp.read_text(encoding="utf-8")))
            check("film set: preset/crf/tune/width+height",
                  cfg["video"].get("preset") == "veryfast" and abs(cfg["video"].get("crf", 0) - 19.5) < 0.001
                  and film_tune(cfg).get("aq-strength") == 0.75
                  and cfg["video"].get("width") == 1800 and cfg["video"].get("height") == 1080)
        if step("set crop auto-resizes width/height", ["set", "--dir", str(t), "crop=0,0,22,22"]):
            cfg = json.loads(strip_jsonc(cfgp.read_text(encoding="utf-8")))
            info = cfg.get("info") or {}
            check("film set: crop change recalculates width/height from the active area",
                  cfg["video"].get("crop") == [0, 0, 22, 22]
                  and cfg["video"].get("width") == info.get("width")
                  and cfg["video"].get("height") == info.get("height", 0) - 44)
        if step("set crop with explicit width", ["set", "--dir", str(t), "crop=0,0,20,20", "width=1800"]):
            cfg = json.loads(strip_jsonc(cfgp.read_text(encoding="utf-8")))
            info = cfg.get("info") or {}
            aw, ah = info.get("width", 0), info.get("height", 0) - 40
            want_h = int(round(ah * 1800 / aw / 2.0) * 2) if aw > 0 else 0
            check("film set: crop + explicit width keeps the custom scale",
                  cfg["video"].get("width") == 1800 and cfg["video"].get("height") == want_h)
        step('set refuses codec in-place', ["set", "--dir", str(t), "codec=x265"], expect_ok=False)
        step('set refuses bake on non-FEL', ["set", "--dir", str(t), "bake=true"], expect_ok=False)
        step('vpy after set', ["vpy", "--dir", str(t)])
        if step("set metadata (title/tags/chapters/subs_auto)", [
                "set", "--dir", str(t), "title=Selftest Title", "tags.imdb=tt0000001",
                "chapters=false", "subs_auto=false"]):
            cfg = json.loads(strip_jsonc(cfgp.read_text(encoding="utf-8")))
            check("film set: title/tags/chapters/subs_auto",
                  cfg.get("title") == "Selftest Title" and (cfg.get("tags") or {}).get("imdb") == "tt0000001"
                  and cfg.get("chapters") is False and cfg.get("subs_auto") is False)
        fin = t / (cfg["name"] + ".mkv")
        if step('mux with title from film.json', ["mux", "--dir", str(t), "--no-ask"]):
            check('mux: container title = film.json -> title', source_mkv_meta(fin)[0] == "Selftest Title")
        src_sau = t / "src_titled.mkv"
        shutil.copy2(fin, src_sau)
        run([paths.MKVPROPEDIT, str(src_sau), "--edit", "info", "--set", "title=Wrong.Source.Title.Remux"], check=True)
        c2 = json.loads(strip_jsonc(cfgp.read_text(encoding="utf-8")))
        orig_src = c2.get("source")
        c2["source"] = str(src_sau)
        c2.pop("title", None)
        save_film(c2, t)
        if step('mux without title (fallback from name)', ["mux", "--dir", str(t), "--no-ask"]):
            check('mux: no title -> title from name, not the source title', source_mkv_meta(fin)[0] == "Selftest (2026)")
        c2 = json.loads(strip_jsonc(cfgp.read_text(encoding="utf-8")))
        c2["source"] = orig_src
        c2["title"] = "Selftest Title"
        save_film(c2, t)
        src_sau.unlink()
        if step("audio-set metadata", ["audio-set", "--dir", str(t), "0",
                                        "mkv_name=Test Track", "lang=eng", "default=false"]):
            cfg = json.loads(strip_jsonc(cfgp.read_text(encoding="utf-8")))
            a0 = cfg["audio"][0]
            check('audio-set: metadata keeps done/file',
                  a0.get("mkv_name") == "Test Track" and a0.get("default") is False and a0.get("done"))
        if step("audio-set deew invalidates done", [
                "audio-set", "--dir", str(t), "0", "engine=deew", "fmt=ddp", "bitrate=640"]):
            cfg = json.loads(strip_jsonc(cfgp.read_text(encoding="utf-8")))
            a0 = cfg["audio"][0]
            check('audio-set: engine/fmt/bitrate require done=false + file empty',
                  a0.get("engine") == "deew" and a0.get("fmt") == "ddp" and a0.get("bitrate") == 640
                  and a0.get("done") is False and not a0.get("file"))
        step('audio-set refuses index', ["audio-set", "--dir", str(t), "999", "lang=eng"], expect_ok=False)

        (t / "subs").mkdir(exist_ok=True)
        (t / "subs" / "Selftest.eng.srt").write_text(
            "1\n00:00:00,000 --> 00:00:01,000\nSelftest\n", encoding="utf-8")
        if step("subs-discover", ["subs-discover", "--dir", str(t)]):
            cfg = json.loads(strip_jsonc(cfgp.read_text(encoding="utf-8")))
            subs = cfg.get("subs") or []
            idx = next((i for i, s in enumerate(subs)
                        if str(s.get("file") or "").endswith("Selftest.eng.srt")), None)
            main = next((x for x in cfg["audio"] if x.get("default")), cfg["audio"][0])
            foreign = language_base_code(main.get("lang") or "") not in ("eng", "und", "mul", "")
            check('subs-discover: finds Selftest.eng.srt [eng]; default only for a film in another language',
                  idx is not None and subs[idx].get("lang") == "eng" and bool(subs[idx].get("default")) == foreign)
            if idx is not None:
                if step("subs-set", ["subs-set", "--dir", str(t), str(idx), "lang=rum",
                                      "name=Test RO", "default=true", "forced=false"]):
                    cfg = json.loads(strip_jsonc(cfgp.read_text(encoding="utf-8")))
                    s = cfg["subs"][idx]
                    check("subs-set: lang/name/default/forced",
                          s.get("lang") == "rum" and s.get("name") == "Test RO"
                          and s.get("default") is True and s.get("forced") is False)
                step('subs-set refuses index', ["subs-set", "--dir", str(t), "999", "lang=eng"], expect_ok=False)
                if step("set audio/subs batch", [
                        "set", "--dir", str(t), "audio.0.mkv_name=Batch Track",
                        "subs.%d.name=Batch RO" % idx, "subs.%d.lang=eng" % idx]):
                    cfg = json.loads(strip_jsonc(cfgp.read_text(encoding="utf-8")))
                    check('film set: audio.INDEX.FIELD + subs.INDEX.FIELD in batch',
                          cfg["audio"][0].get("mkv_name") == "Batch Track"
                          and cfg["subs"][idx].get("name") == "Batch RO"
                          and cfg["subs"][idx].get("lang") == "eng")
        nested_subs = t / "subs" / "synced"
        nested_subs.mkdir(exist_ok=True)
        (nested_subs / "Selftest.de.srt").write_text(
            "1\n00:00:00,000 --> 00:00:01,000\nSelftest\n", encoding="utf-8")
        (nested_subs / "Selftest.en-GB.srt").write_text(
            "1\n00:00:00,000 --> 00:00:01,000\nSelftest\n", encoding="utf-8")
        (nested_subs / "Selftest.da.srt").write_text(
            "1\n00:00:00,000 --> 00:00:01,000\nSelftest\n", encoding="utf-8")
        if step("subs-discover nested by name", ["subs-discover", "--dir", str(t)]):
            cfg = json.loads(strip_jsonc(cfgp.read_text(encoding="utf-8")))
            files = [s for s in (cfg.get("subs") or []) if s.get("file")]
            check("subs-discover: scans subfolders, English first, then display Name",
                  [s.get("file") for s in files] == [
                      "subs/Selftest.eng.srt",
                      "subs/synced/Selftest.en-GB.srt",
                      "subs/synced/Selftest.da.srt",
                      "subs/synced/Selftest.de.srt",
                  ] and [s.get("name") for s in files] == [
                      "English", "English (GB)", "Danish", "German",
                  ])
        if step("subs-remove selected indexes", ["subs-remove", "--dir", str(t), "3", "2"]):
            cfg = json.loads(strip_jsonc(cfgp.read_text(encoding="utf-8")))
            check("subs-remove: removes several indexes, keeps the rest",
                  [s.get("name") for s in (cfg.get("subs") or [])] == ["English", "English (GB)"])
    print("selftest audio 3.0/4.0 (dee_shim)")
    sh = fresh("st_shim")
    sh.mkdir(parents=True, exist_ok=True)
    shim_src = base / "shim_src.mkv"
    if not shim_src.is_file():
        # 3 s testsrc + PCM 24-bit 4.0 (main) + 3.0 (commentary)
        csh = [str(paths.FFMPEG), "-v", "error", "-y",
               "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24000/1001:duration=3"]
        for _f in (220, 330, 440, 550, 660, 770, 880):
            csh += ["-f", "lavfi", "-i", "sine=f=%d:d=3:sample_rate=48000" % _f]
        csh += ["-filter_complex",
                "[1][2][3][4]join=inputs=4:channel_layout=4.0[a4];[5][6][7]join=inputs=3:channel_layout=3.0[a3]",
                "-map", "0:v", "-map", "[a4]", "-map", "[a3]",
                "-c:v", "mpeg4", "-q:v", "5",
                "-c:a", "pcm_s24le", "-ar", "48000",
                "-metadata:s:a:0", "language=eng", "-metadata:s:a:0", "title=Main 4.0",
                "-metadata:s:a:1", "language=eng", "-metadata:s:a:1", "title=Commentary test",
                str(shim_src)]
        run(csh, check=True)
    if step('new source 3.0/4.0 (PCM in MKV)', ["new", str(shim_src), "--no-ask", "--codec", "x264",
                                               "--tier", "transparent", "--no-autocrop", "--no-edges",
                                               "--name", "Selftest.2026.1080p.BluRay.DDP4.0.x264-Clear",
                                               "--dir", str(sh)]):
        cfg = json.loads(strip_jsonc((sh / "film.json").read_text(encoding="utf-8")))
        a4 = next((x for x in cfg.get("audio", []) if int(x.get("channels") or 0) == 4), {})
        a3 = next((x for x in cfg.get("audio", []) if int(x.get("channels") or 0) == 3), {})
        check('audio plan: 4.0 -> shim ddp 448, 3.0 commentary -> shim ddp 320',
              a4.get("engine") == "shim" and a4.get("fmt") == "ddp" and a4.get("bitrate") == 448
              and a3.get("engine") == "shim" and a3.get("fmt") == "ddp" and a3.get("bitrate") == 320)
        # PCM in MKV does not name its layout: stop instead of guessing, then use what the user chose
        step('audio 3.0/4.0: an unknown layout stops', ["audio", "--dir", str(sh), "--no-ask"], expect_ok=False)
        step('audio-set layout=4.0', ["audio-set", str(cfg["audio"].index(a4)), "layout=4.0", "--dir", str(sh)])
        step('audio-set layout=3.0', ["audio-set", str(cfg["audio"].index(a3)), "layout=3.0", "--dir", str(sh)])
        if step('audio 3.0/4.0 via dee_shim (no manual)', ["audio", "--dir", str(sh), "--no-ask"]):
            cfg = json.loads(strip_jsonc((sh / "film.json").read_text(encoding="utf-8")))
            ok, notes = True, []
            for e_ in (a4, a3):
                cur = next((x for x in cfg.get("audio", []) if x.get("track") == e_.get("track")), {})
                fp = sh / (cur.get("file") or "")
                st = {}
                if fp.is_file():
                    pr = run([paths.FFPROBE, "-v", "error", "-select_streams", "a:0", "-show_entries",
                              "stream=codec_name,channels", "-of", "json", str(fp)])
                    st = (json.loads(pr.stdout or "{}").get("streams") or [{}])[0]
                want = "eac3" if e_.get("fmt") == "ddp" else "ac3"
                good = (bool(cur.get("done")) and fp.is_file() and st.get("codec_name") == want
                        and int(st.get("channels") or 0) == int(e_.get("channels") or 0))
                ok = ok and good
                notes.append("%s %s %sch" % (cur.get("file"), st.get("codec_name"), st.get("channels")))
            check('dee_shim: 4.0 -> eac3 4ch, 3.0 commentary -> ac3 3ch, done (%s)' % ", ".join(notes), ok)
            shim_src.unlink(missing_ok=True)
    print("selftest edges / subs-source / subs enabled")
    edge_line = "clip = rektlvls(clip, rownum=[0], rowval=[1], colnum=[], colval=[])"
    if step("set edges (JSON)", ["set", "--vpy", "--dir", str(t), "edges=" + json.dumps([edge_line])]):
        cfg = json.loads(strip_jsonc((t / "film.json").read_text(encoding="utf-8")))
        check("edges: written to video.filters.edges + video.vpy",
              (cfg["video"].get("filters") or {}).get("edges") == [edge_line]
              and edge_line in (t / "video.vpy").read_text(encoding="utf-8", errors="replace"))
        if step('set edges=[] (empty)', ["set", "--vpy", "--dir", str(t), "edges=[]"]):
            cfg = json.loads(strip_jsonc((t / "film.json").read_text(encoding="utf-8")))
            check('edges: removed from film.json and video.vpy',
                  not (cfg["video"].get("filters") or {}).get("edges")
                  and edge_line not in (t / "video.vpy").read_text(encoding="utf-8", errors="replace"))
    srt_src = base / "subs_src.srt"
    sub_mkv = base / "subs_src.mkv"
    srt_src.write_text("1\n00:00:00,000 --> 00:00:01,000\nSalut\n", encoding="utf-8")
    run([paths.FFMPEG, "-y", "-v", "error", "-ss", "0", "-t", "2", "-i", str(sdr), "-i", str(srt_src),
         "-map", "0:v:0", "-map", "0:a:0?", "-map", "1:s:0", "-c", "copy", "-c:s", "srt", str(sub_mkv)], check=True)
    ss = fresh("st_subs")
    if step('new source with subtitle (2s)', ["new", str(sub_mkv), "--no-ask", "--codec", "x264",
                                             "--tier", "transparent", "--no-autocrop", "--no-edges",
                                             "--name", "Selftest.2026.1080p.BluRay.FLAC1.0.x264-Clear",
                                             "--dir", str(ss)]):
        if step("subs-source --pgs", ["subs-source", "--dir", str(ss), "--pgs"]):
            cfg = json.loads(strip_jsonc((ss / "film.json").read_text(encoding="utf-8")))
            s0 = (cfg.get("subs") or [{}])[0]
            check('subs-source: text track with codec+src_id, checked',
                  s0.get("codec") == "subrip" and s0.get("src_id") is not None and s0.get("enabled") is True)
            if step("subs.0.enabled=false", ["set", "--dir", str(ss), "subs.0.enabled=false"]):
                cfg = json.loads(strip_jsonc((ss / "film.json").read_text(encoding="utf-8")))
                check('subs enabled: false saved', (cfg["subs"][0].get("enabled") is False))
                if step("subs.0.enabled=true", ["set", "--dir", str(ss), "subs.0.enabled=true"]):
                    cfg = json.loads(strip_jsonc((ss / "film.json").read_text(encoding="utf-8")))
                    check('subs enabled: true saved', (cfg["subs"][0].get("enabled") is True))
                sub_file = ss / "subs" / "Test.eng.srt"
                sub_file.parent.mkdir(exist_ok=True)
                sub_file.write_text("1\n00:00:00,000 --> 00:00:01,000\nSalut\n", encoding="utf-8")
                if step('subs-discover after source', ["subs-discover", "--dir", str(ss)]):
                    cfg = json.loads(strip_jsonc((ss / "film.json").read_text(encoding="utf-8")))
                    check('subs-discover: source + file', len(cfg.get("subs") or []) == 2
                          and any(x.get("src_id") for x in cfg["subs"]) and any(x.get("file") for x in cfg["subs"]))
                    file_pos = next(i for i, x in enumerate(cfg["subs"]) if x.get("file"))
                    source_pos = next(i for i, x in enumerate(cfg["subs"]) if x.get("src_id"))
                    if step("subs.order source first", [
                            "set", "--dir", str(ss), "subs.order=%d,%d" % (source_pos, file_pos)]):
                        if step("subs.order", ["set", "--dir", str(ss), "subs.order=1,0"]):
                            cfg = json.loads(strip_jsonc((ss / "film.json").read_text(encoding="utf-8")))
                            check('subs.order: file comes first',
                                  len(cfg.get("subs") or []) == 2
                                  and cfg["subs"][0].get("file") == "subs/Test.eng.srt"
                                  and cfg["subs"][1].get("src_id") is not None)
                            probe_cfg = {"subs": [
                                {"src_id": 3, "codec": "PGS", "lang": "dan", "name": "Danish", "enabled": False},
                                {"file": "subs/Test.eng.srt", "lang": "eng", "name": "English (2)", "enabled": True},
                            ]}
                            probe_changes = normalize_subtitle_languages(probe_cfg, ss, [])
                            check("subs normalize: stale (2) on enabled SRT clears when PGS twin is disabled",
                                  probe_cfg["subs"][1]["name"] == "English"
                                  and any(c[1] == "English (2)" and c[3] == "English" for c in probe_changes))
                    if step("subs-remove --all", ["subs-remove", "--dir", str(ss), "--all"]):
                        cfg = json.loads(strip_jsonc((ss / "film.json").read_text(encoding="utf-8")))
                        check("subs-remove --all: clears every track, file stays",
                              (cfg.get("subs") or []) == [] and sub_file.is_file())
    sub_mkv.unlink(missing_ok=True); srt_src.unlink(missing_ok=True)
    print("selftest state / jobs --json")
    rs = subprocess.run(me + ["state", "--json", "--dir", str(t)], env=env, capture_output=True, text=True, errors="replace")
    try:
        sj = json.loads(rs.stdout or "{}")
    except Exception:
        sj = {}
    f1 = (sj.get("films") or [{}])[0]
    eng = sj.get("engine") or {}
    check("state --json: JSON valid, engine.commit + shim, film found", rs.returncode == 0
          and bool(eng.get("commit")) and "shim" in (eng.get("features") or [])
          and f1.get("name") == n264t and isinstance(f1.get("checklist"), dict) and bool(f1.get("next")))
    check("state --json --dir: checklist audio=false, next = film audio",
          f1.get("checklist", {}).get("audio") is False and f1.get("next_key") == "audio"
          and f1.get("checklist", {}).get("mux") is True and f1.get("encode", {}).get("final") is True)
    rl = subprocess.run(me + ["state", "--json"], env=env, capture_output=True, text=True, errors="replace")
    try:
        sl = json.loads(rl.stdout or "{}")
    except Exception:
        sl = {}
    check('state --json (list): at least 1 movie, each with checklist + next/done',
          rl.returncode == 0 and (len(sl.get("films") or []) >= 1 or not any(paths.WORKROOT.glob("*/film.json")))
          and all(isinstance(x.get("checklist"), dict)
                  and (bool(x.get("next")) or x.get("next_key") == "done")
                  for x in (sl.get("films") or [])))
    rj = subprocess.run(me + ["jobs", "--json"], env=env, capture_output=True, text=True, errors="replace")
    try:
        jj = json.loads(rj.stdout or "{}")
    except Exception:
        jj = {}
    check('jobs --json: valid JSON, jobs list', rj.returncode == 0 and isinstance(jj.get("jobs"), list))
    bad = [l for ok, l in res if not ok]
    print("\nselftest: %d/%d ok in %.1f min" % (len(res) - len(bad), len(res), (time.time() - t0) / 60))
    if bad:
        die('FAILED: ' + "; ".join(bad))
    print('ALL OK')


def cmd_deploy(a):
    """Move the version from _tools_dev (branch dev) to _tools (live), only if nothing is running and selftest passes."""
    here = paths.ENGINE_DIR
    git = ["git", "-C"]
    jobs = running_jobs()
    if jobs:
        print('Running now:')
        for j in jobs:
            print("  " + j)
        die('not deploying while an encode/mux is running (the post-encode chain reads film.py from disk)')
    for wt in (here, paths.TOOLS):
        st = subprocess.run(git + [str(wt), "status", "--porcelain"], capture_output=True, text=True).stdout.strip()
        if st:
            die('%s has uncommitted changes:\n%s\n(commit or discard them first)' % (wt, st))
    br = subprocess.run(git + [str(here), "rev-parse", "--abbrev-ref", "HEAD"], capture_output=True, text=True).stdout.strip()
    if br != "dev":
        die('deploy is run from _tools_dev (branch dev), not from %s (%s)' % (here, br))
    if not a.skip_test:
        r = subprocess.run([sys.executable, str(paths.ENTRY), "selftest"])
        if r.returncode != 0:
            die('selftest failed - not deploying')
    r = subprocess.run(git + [str(paths.TOOLS), "merge", "--ff-only", "dev"], capture_output=True, text=True)
    print((r.stdout + r.stderr).strip())
    if r.returncode != 0:
        die('merge failed')
    log = subprocess.run(git + [str(paths.TOOLS), "log", "--oneline", "-3"], capture_output=True, text=True).stdout
    print('deploy done. _tools is now at:\n' + log)
    print('back to the previous version: git -C "%s" reset --hard HEAD@{1}' % paths.TOOLS)
    # backup: origin (git.gay) + the GitHub mirror if it exists; no network does not break the deploy
    for rem in ("origin", "github"):
        if not subprocess.run(git + [str(paths.TOOLS), "remote", "get-url", rem], capture_output=True, text=True).stdout.strip():
            continue
        r = subprocess.run(git + [str(paths.TOOLS), "push", "-q", rem, "master", "dev"], capture_output=True, text=True)
        print("push %s: %s" % (rem, "ok" if r.returncode == 0 else "DIDN'T work (%s) - run later: git -C \"%s\" push %s master dev"
                                % ((r.stderr.strip().splitlines() or ["?"])[-1], paths.TOOLS, rem)))
