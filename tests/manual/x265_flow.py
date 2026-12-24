#!/usr/bin/env python3
"""End-to-end x265 check on short clips: new -> tests -> encode -> RPU/HDR10+ -> audio -> mux -> verify.

Run it by hand when the machine is free; unittest does not pick it up:

    python -B tests\\manual\\x265_flow.py                 all cases, about 6 s of video each
    python -B tests\\manual\\x265_flow.py --only fel,p81  some cases
    python -B tests\\manual\\x265_flow.py --seconds 20 --keep

It works on an isolated copy of this checkout's engine, with copies of the tools and its own work root, all in a new
folder under D:\\films\\_tests\\enkode09. It only reads the tools folder and the clips in _tests\\filmdev, runs at
idle priority, sends no notifications and checks at the end that the real _releases.csv did not change.

Every final .mkv is checked with ffprobe, mediainfo (when found), dovi_tool and hdr10plus_tool against the source.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

DEV = Path(__file__).resolve().parents[2]
TESTS = Path(r"D:\films\_tests")
REAL_CSV = Path(r"D:\films\_work\_releases.csv")
NEEDED_TOOLS = ("bin/x265.exe", "bin/x264.exe", "bin/hdr10plus_tool.exe", "dovi_tool.exe", "vsplugins/vs_nlq.dll",
                "vsplugins/libvs_placebo.dll", "felbaker/felbaker.dll", "audio/flac.exe", "audio/libFLAC.dll")

# case: (clip, codec, name part, audio part, checks)
CASES = {
    "hdr10": ("hdr10", "UHD.BluRay.HDR10", "FLAC1.0", {"hdr", "test"}),
    "hdr10plus": ("hdr10plus", "UHD.BluRay.HDR10+", "DDP5.1", {"hdr", "hdr10plus"}),
    "p81": ("p81", "UHD.BluRay.DV.HDR10", "FLAC1.0", {"hdr", "dv"}),
    "mel": ("mel", "UHD.BluRay.DV.HDR10", "FLAC1.0", {"hdr", "dv"}),
    "fel": ("fel", "UHD.BluRay.DV.HDR10", "FLAC1.0", {"hdr", "dv", "bake", "test"}),
    "sdr1080": ("sdr1080", "BluRay", "FLAC1.0", {"test"}),
    "p5": ("hdr10", "UHD.BluRay.DV", "FLAC1.0", {"refused"}),
}


class Flow:
    def __init__(self, args):
        self.args = args
        self.root = args.out / ("flow_" + time.strftime("%Y%m%d_%H%M%S"))
        self.engine, self.tools, self.src, self.work = (self.root / n for n in ("engine_copy", "tools", "src", "work"))
        self.results: list[tuple[bool, str]] = []
        self.case = ""

    # ------------------------------------------------------------ setup
    def setup(self):
        for folder in (self.engine, self.tools, self.src, self.work):
            folder.mkdir(parents=True)
        for name in NEEDED_TOOLS:
            source = self.args.tools / name
            if not source.is_file():
                sys.exit("missing tool: %s (use --tools)" % source)
            (self.tools / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, self.tools / name)
        for name in ("engine", "_engines", "vs"):
            shutil.copytree(DEV / name, self.engine / name, ignore=shutil.ignore_patterns("__pycache__"))
        for name in ("film.py", "film_notify.py", "description_template.txt", "compare-tool.ps1"):
            shutil.copyfile(DEV / name, self.engine / name)
        t = self.tools
        (self.engine / "tool_paths.json").write_text(json.dumps({
            "work_dir": str(self.work), "temp_dir": str(self.root / "tmp"), "x265": str(t / "bin/x265.exe"),
            "x264": str(t / "bin/x264.exe"), "dovi_tool": str(t / "dovi_tool.exe"),
            "hdr10plus_tool": str(t / "bin/hdr10plus_tool.exe"), "vs_nlq": str(t / "vsplugins/vs_nlq.dll"),
            "placebo": str(t / "vsplugins/libvs_placebo.dll"), "felbaker": str(t / "felbaker/felbaker.dll"),
            "flac": str(t / "audio/flac.exe")}), encoding="utf-8")
        (self.work / "_releases.csv").write_text("film,tier,codec,audio,source,repack,crf,crf_rec,kbps,bqp,sursa_kbps,data\n")
        sys.path.insert(0, str(self.engine))
        from engine import paths                    # ffmpeg and mkvtoolnix as the engine finds them
        self.ffmpeg, self.ffprobe, self.mkvmerge = str(paths.FFMPEG), str(paths.FFPROBE), str(paths.MKVMERGE)
        self.dovi, self.h10p = str(t / "dovi_tool.exe"), str(t / "bin/hdr10plus_tool.exe")

    def run(self, *cmd, check=True):
        r = subprocess.run([str(c) for c in cmd], capture_output=True, text=True, encoding="utf-8", errors="replace")
        if check and r.returncode:
            raise RuntimeError("%s failed (%d): %s" % (" ".join(str(c) for c in cmd[:3]), r.returncode,
                                                       (r.stdout + r.stderr).strip()[-400:]))
        return r

    def clip(self, name):
        """Cut the source clip of a case once; P8.1, MEL and HDR10 are derived from the P7 FEL clip."""
        out = self.src / (name + ".mkv")
        if out.is_file():
            return out
        sec, uhd = str(self.args.seconds), self.args.clips / "uhd.mkv"
        if name in ("hdr10plus", "sdr1080"):
            source = self.args.clips / ("hdr10p.mkv" if name == "hdr10plus" else "sdr.mkv")
            seek = [] if name == "hdr10plus" else ["-ss", "20"]
            self.run(self.ffmpeg, "-v", "error", "-y", *seek, "-i", source, "-t", sec, "-map", "0:v:0", "-map", "0:a:0",
                     "-c", "copy", out)
            return out
        fel, audio = self.src / "fel.hevc", self.src / "audio.mka"
        if not fel.is_file():
            self.run(self.ffmpeg, "-v", "error", "-y", "-i", uhd, "-t", sec, "-map", "0:v:0", "-c", "copy",
                     "-bsf:v", "hevc_mp4toannexb", "-f", "hevc", fel)
            self.run(self.ffmpeg, "-v", "error", "-y", "-i", uhd, "-t", sec, "-map", "0:a:0", "-c", "copy", audio)
        es = self.src / (name + ".hevc")
        if name == "p81":
            self.run(self.dovi, "-m", "2", "convert", "--discard", "-i", fel, "-o", es)
        elif name == "mel":
            self.run(self.dovi, "-m", "1", "convert", "-i", fel, "-o", es)
        elif name == "hdr10":
            self.run(self.dovi, "remove", "-i", fel, "-o", es)
        self.run(self.mkvmerge, "-q", "-o", out, "--default-duration", "0:24000/1001p", es, audio)
        return out

    def film(self, *args):
        env = dict(os.environ, FILM_NOTIFY="0")
        r = subprocess.run([sys.executable, "-B", str(self.engine / "film.py"), *map(str, args)], env=env, cwd=self.root,
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        text = r.stdout + r.stderr
        with open(self.root / "flow.log", "a", encoding="utf-8") as log:
            log.write("\n$ film %s  -> %d\n%s\n" % (" ".join(map(str, args)), r.returncode, text))
        return r.returncode, text

    def check(self, label, ok, detail=""):
        self.results.append((bool(ok), "%s: %s" % (self.case, label)))
        print("  [%s] %s%s" % ("ok" if ok else "FAILED", label, ("  (%s)" % detail) if detail and not ok else ""), flush=True)
        return bool(ok)

    # ------------------------------------------------------------ what is in a file
    def stream(self, path):
        # decoded frames, not packets: a clip cut with -c copy can start with frames nobody can decode
        r = self.run(self.ffprobe, "-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries",
                     "stream=width,height,pix_fmt,profile,level,color_range,color_space,color_transfer,color_primaries,"
                     "chroma_location,r_frame_rate,nb_read_frames", "-of", "json", path)
        return json.loads(r.stdout)["streams"][0]

    def rpus(self, path, tag):
        rpu, js = self.root / (tag + ".rpu"), self.root / (tag + ".json")
        self.run(self.dovi, "extract-rpu", "-i", path, "-o", rpu)
        self.run(self.dovi, "export", "-i", rpu, "-d", "all=%s" % js)
        summary = self.run(self.dovi, "info", "-i", rpu, "-s").stdout
        data = json.loads(js.read_text(encoding="utf-8"))
        js.unlink()
        rpu.unlink()
        return data, summary

    @staticmethod
    def level1(rpus):
        out = []
        for r in rpus:
            dm = r.get("vdr_dm_data") or {}
            blocks = [b for k in ("cmv29_metadata", "cmv40_metadata")
                      for b in ((dm.get(k) or {}).get("ext_metadata_blocks") or [])]
            out.append(next((tuple(sorted(b["Level1"].items())) for b in blocks if "Level1" in b), None))
        return out

    def hdr10plus_scenes(self, path, tag):
        js = self.root / (tag + ".hdr10plus.json")
        self.run(self.h10p, "extract", "-i", path, "-o", js)
        scenes = json.loads(js.read_text(encoding="utf-8")).get("SceneInfo") or []
        js.unlink()
        return scenes

    # ------------------------------------------------------------ one case
    def run_case(self, case):
        self.case = case
        clip, name_part, audio, wants = CASES[case]
        print("\n=== %s" % case)
        source = self.clip(clip)
        name = "Flow.%s.2026.1080p.%s.%s.x265-Clear" % (case, name_part, audio)
        d, final = self.work / name, self.work / name / (name + ".mkv")
        rc, text = self.film("new", source, "--no-ask", "--codec", "x265", "--tier", "transparent", "--no-edges",
                             "--name", name)
        if not self.check("film new", rc == 0, text[-300:]):
            return
        from engine import config
        cfg = config.read_film(d)
        if "refused" in wants:
            cfg["info"]["dv_profile"] = 5
            cfg["video"]["dv"] = True
            config.save_film(cfg, d)
            for command in ("check", "encode"):
                rc, text = self.film(command, "--dir", d)
                self.check("film %s refuses profile 5 with the reason" % command, rc == 1 and "green/purple" in text)
            self.check("nothing was encoded", not list(d.glob("*.hevc")))
            return
        self.check("bake only for P7 FEL", bool(cfg["video"].get("bake")) == ("bake" in wants))
        if "test" in wants:
            rc, text = self.film("test", "22,26", "--dir", d, "--chunks", "1", "--len", "72", "--skip-start", "0",
                                 "--preset", "ultrafast", "--no-probe")
            self.check("film test", rc == 0, text[-300:])
            points = json.loads((d / "tests" / "crf_points.json").read_text(encoding="utf-8"))
            # very simple clips never reach ratio 1.0: then the engine must say so
            self.check("test points and a recommendation (or the reason why not)", len(points["points"]) >= 2
                       and (points.get("recommended") or "can't find ratio 1.0" in text))
            s = self.stream(d / "tests" / "crf_22.mkv")
            self.check("test file has the colours of the film", s["color_transfer"] == (
                "smpte2084" if "hdr" in wants else "bt709"), s.get("color_transfer"))
        rc, text = self.film("encode", "--dir", d, "--preset", "ultrafast")
        if not self.check("film encode (+ audio, mux, verify)", rc == 0, text[-500:]):
            return
        self.check_final(case, source, d, final, wants)
        rc, text = self.film("encode", "--dir", d, "--preset", "ultrafast")
        self.check("a second film encode reuses the video", rc == 0 and "already encoded" in text)
        if "bake" not in wants:
            rc, text = self.film("vmaf", "--dir", d)
            mean = json.loads((d / "final.vmaf.json").read_text(encoding="utf-8"))["mean"] if rc == 0 else 0
            self.check("the picture is the source picture (VMAF %.1f)" % mean, mean > 60, text[-300:])

    def check_final(self, case, source, d, final, wants):
        from engine import config, hdr
        cfg = config.read_film(d)
        v = cfg["video"]
        src, s = self.stream(source), self.stream(final)
        frames = int(src["nb_read_frames"])
        self.check("frames: source %d = final" % frames, int(s["nb_read_frames"]) == frames, s["nb_read_frames"])
        self.check("info.frames is the measured count", cfg["info"]["frames"] == frames, cfg["info"]["frames"])
        self.check("size %sx%s" % (v["width"], v["height"]), (s["width"], s["height"]) == (v["width"], v["height"]))
        self.check("half size only for UHD", v["width"] == (1920 if src["width"] == 3840 else
                                                            src["width"] - v["crop"][0] - v["crop"][1]), v["width"])
        self.check("Main 10, 10 bit, level 5.1", (s["profile"], s["pix_fmt"], int(s["level"])) == ("Main 10", "yuv420p10le", 153),
                   "%s %s %s" % (s["profile"], s["pix_fmt"], s["level"]))
        colours = ("bt2020nc", "smpte2084", "bt2020") if "hdr" in wants else ("bt709", "bt709", "bt709")
        self.check("colour flags %s, limited" % "/".join(colours), (
            s.get("color_space"), s.get("color_transfer"), s.get("color_primaries"), s.get("color_range")) == colours + ("tv",))
        self.check("chroma location like the source", s.get("chroma_location") == (src.get("chroma_location") or "left"),
                   "%s / %s" % (src.get("chroma_location"), s.get("chroma_location")))
        self.check("frame rate", s["r_frame_rate"] == src["r_frame_rate"], s["r_frame_rate"])
        a, b = hdr.static_hdr(source), hdr.static_hdr(final)
        if "hdr" in wants:
            self.check("mastering display from the source", a["master_display"] and a["master_display"] == b["master_display"],
                       "%s / %s" % (a["master_display"], b["master_display"]))
            self.check("MaxCLL/MaxFALL as measured", v.get("max_cll_from") == "measured" and b["max_cll"] == v["max_cll"],
                       "%s / %s" % (v.get("max_cll"), b["max_cll"]))
        else:
            self.check("no HDR metadata", not b["master_display"] and not b["max_cll"])
        if "dv" in wants:
            before, _ = self.rpus(source, case + "_src")
            after, summary = self.rpus(final, case + "_final")
            self.check("one RPU per frame", len(before) == len(after) == frames, "%d / %d" % (len(before), len(after)))
            self.check("RPU profile 8", all(r.get("dovi_profile") == 8 for r in after))
            self.check("RPUs are on their own frames (L1 of every frame)", self.level1(before) == self.level1(after))
            self.check("L5 is zero after the crop", re.search(r"top=0, bottom=0, left=0, right=0", summary) is not None)
            cll = (v.get("max_cll") or "?,?").split(",")
            self.check("L6 = measured MaxCLL/MaxFALL", "MaxCLL: %s nits, MaxFALL: %s nits" % tuple(cll) in summary)
        if "hdr10plus" in wants:
            one, two = self.hdr10plus_scenes(source, case + "_src"), self.hdr10plus_scenes(final, case + "_final")
            strip = lambda scenes: [{k: x[k] for k in ("LuminanceParameters",) if k in x} for x in scenes]
            self.check("HDR10+ on every frame, unchanged", len(two) == frames and strip(one) == strip(two),
                       "%d / %d" % (len(one), len(two)))
        if "bake" in wants:
            left = [p.name for p in list(d.glob("*.hevc")) + list(self.root.glob("*.hevc"))
                    if p.name != "video_dv.hevc"]
            self.check("no intermediate layers left", not left, ", ".join(left))
        if self.args.mediainfo:
            info = json.loads(self.run(self.args.mediainfo, "--Output=JSON", final).stdout)["media"]["track"]
            video = next(t for t in info if t["@type"] == "Video")
            fmt = "%s | %s" % (video.get("HDR_Format", ""), video.get("HDR_Format_Compatibility", ""))
            self.check("mediainfo: High tier", video.get("Format_Tier") == "High", video.get("Format_Tier"))
            if "dv" in wants:
                self.check("mediainfo: Dolby Vision", "Dolby Vision" in fmt, fmt)
            if "hdr10plus" in wants:
                self.check("mediainfo: HDR10+", "2094" in fmt, fmt)
            if "hdr" in wants:
                self.check("mediainfo: HDR10", "HDR10" in fmt or "2086" in fmt, fmt)
        verify = json.loads((d / "final_verify.json").read_text(encoding="utf-8"))
        self.check("verifier: no errors", verify["ok"] and not verify["errors"], verify["output"][-400:])


def file_hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None


def main():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--only", default=",".join(CASES), help="cases, comma separated: " + ", ".join(CASES))
    p.add_argument("--seconds", type=int, default=6)
    p.add_argument("--tools", type=Path, default=Path(r"D:\films\_tools"), help="folder to copy the tools from (read only)")
    p.add_argument("--clips", type=Path, default=TESTS / "filmdev")
    p.add_argument("--out", type=Path, default=TESTS / "enkode09")
    p.add_argument("--mediainfo", default=shutil.which("mediainfo"))
    p.add_argument("--keep", action="store_true", help="keep the run folder even when everything passed")
    args = p.parse_args()
    cases = [c.strip() for c in args.only.split(",") if c.strip()]
    if set(cases) - set(CASES):
        p.error("unknown case: %s" % ", ".join(set(cases) - set(CASES)))
    if os.name == "nt":
        import ctypes
        kernel = ctypes.windll.kernel32
        kernel.GetCurrentProcess.restype = ctypes.c_void_p
        kernel.SetPriorityClass(ctypes.c_void_p(kernel.GetCurrentProcess()), 0x40)      # idle; children inherit it
    csv = file_hash(REAL_CSV)
    flow, t0 = Flow(args), time.time()
    flow.setup()
    print("run folder: %s" % flow.root)
    for case in cases:
        try:
            flow.run_case(case)
        except Exception as exc:                    # the other cases still run
            flow.check("finished without a crash", False, "%s: %s" % (type(exc).__name__, exc))
    flow.case = "all"
    rows = (flow.work / "_releases.csv").read_text(encoding="utf-8").splitlines()
    flow.check("test films were not logged", len(rows) == 1, str(rows[1:]))
    if file_hash(REAL_CSV) != csv:
        # a film that finishes in the real queue changes it too, so look at the content
        flow.check("real _releases.csv has no test rows", "\nFlow." not in REAL_CSV.read_text(encoding="utf-8", errors="replace"))
    bad = [label for ok, label in flow.results if not ok]
    print("\n%d/%d checks passed in %.1f min; log: %s" % (len(flow.results) - len(bad), len(flow.results),
                                                         (time.time() - t0) / 60, flow.root / "flow.log"))
    for label in bad:
        print("  FAILED " + label)
    if not bad and not args.keep:
        shutil.rmtree(flow.root, ignore_errors=True)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
