"""film test --quick: other encoder settings against those of the film, on a minute of its hardest scenes.

The bitrate is kept the same: a variant that comes out bigger or smaller is encoded once more at a corrected CRF, so
the picture is what differs. Everything lies in tests/quick and tests/quick.json; the CRF tests are not touched."""
from __future__ import annotations

import json
import math
import re
import shutil
import subprocess
from datetime import datetime
from pathlib import Path

from . import paths
from .core import _read_json, _spawn_kwargs, atomic_write_text, die, num, run
from .config import film_rc, film_tune, fps_float, mkv_fps
from .vpy import build_sample_source, build_vpy, clip_info
from .encoder import encode_rc, is_hdr, x265_stats
from .compare import refresh_compare_script
from .quality import (
    SAMPLE_SOURCE, TestProgress, cmd_test, expected_crf, make_sample, metric_score, sample_files, sample_info, sample_layers, saved_recommendation,
)

QUICK_JSON = "quick.json"
MAX_VARIANTS = 6
SCENES = 6
SAME_KBPS = 0.04            # closer than this counts as the same bitrate; the rest is worked out
RATE_SLOPE = -0.2           # ln(kb/s) per CRF, until the film shows its own
# points per ln(kb/s), measured on two films; only used for the few percent of bitrate that are left
VMAF_SLOPE, DETAIL_SLOPE = 2.0, 7.0
_PICTURE = ("crop", "width", "height", "resize", "dither", "filters", "bake", "hdr", "dv", "preset")


def settings_of(cfg):
    """What a comparison was measured against; other values make it out of date."""
    v = cfg.get("video") or {}
    return {"codec": cfg.get("codec", "x265"), "tune": film_tune(cfg), "extra": v.get("x265_extra") or "",
            "picture": {k: v[k] for k in _PICTURE if v.get(k)}}


def quick_state(cfg, tdir):
    """The saved comparison for the app, with `current`: were the film settings the same? None without one."""
    saved = _read_json(Path(tdir) / QUICK_JSON)
    if not isinstance(saved, dict) or not saved.get("base"):
        return None
    rows = [dict({k: v for k, v in r.items() if k != "settings"}, tune=r["settings"]["tune"]) for r in saved.get("rows") or []]
    return dict({k: saved.get(k) for k in ("crf", "seconds", "at", "base", "scenes")}, rows=rows,
                current=saved.get("settings") == settings_of(cfg),
                vsview=(Path(tdir) / "quick" / "compare_files.vpy").is_file())


def hard_scenes(tdir, items, length, count=SCENES):
    """Indexes of the hardest scenes: the darkest, the most grain, then the weakest VMAF of the CRF tests.

    Without tests, scenes spread over the film."""
    picked = []
    for word in ("dark", "detail"):
        picked += [i for i, x in enumerate(items) if str(x.get("kind")).startswith(word)][:1]
    scores = []
    for path in sorted(Path(tdir).glob("crf_*.vmaf.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        found = _read_json(path).get("scores") or []
        if len(found) == length * len(items):
            scores = found
            break
    rest = [i for i, x in enumerate(items) if i not in picked and not str(x.get("kind")).startswith("flat")]
    need = max(0, count - len(picked))
    if scores:
        rest.sort(key=lambda i: sum(scores[i * length:(i + 1) * length]))
        picked += rest[:need]
    elif rest and need:
        step = len(rest) / need
        picked += [rest[int((k + 0.5) * step)] for k in range(min(need, len(rest)))]
    return sorted(set(picked))[:max(count, 1)]


def _film_slope(tdir):
    """ln(kb/s) per CRF from the CRF tests of the film, or the usual one."""
    points = sorted((float(p[0]), float(p[1])) for p in _read_json(Path(tdir) / "crf_points.json").get("points") or [] if p[1])
    if len(points) >= 2 and points[-1][0] > points[0][0]:
        slope = math.log(points[-1][1] / points[0][1]) / (points[-1][0] - points[0][0])
        if -0.5 < slope < -0.05:
            return slope
    return RATE_SLOPE


def _start_crf(cfg, d, asked):
    """The bitrate region to compare in: the CRF asked for, chosen by the user, recommended, or expected."""
    if asked not in (None, "", "auto"):
        try:
            crf = float(asked)
        except ValueError:
            die("film test --quick wants one CRF, not %s" % asked)
        if not 0 <= crf <= 51:
            die("the CRF must be between 0 and 51")
        return crf
    v = cfg.get("video") or {}
    if v.get("rate_set") and film_rc(cfg)[0] == "crf":
        return film_rc(cfg)[1]
    known = saved_recommendation(d)
    return float(known) if known else round(float(expected_crf(cfg, d)[0]) * 2) / 2


def fine_detail(ref_vpy, mkv):
    """Percent of the fine detail and grain of the source that the encode still has, or None."""
    r = subprocess.run([str(paths.VSPY), str(paths.ENTRY), "_vdetail", str(ref_vpy), str(mkv)], capture_output=True, text=True,
                       encoding="utf-8", errors="replace",
                       **_spawn_kwargs(getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0)))
    m = re.search(r"^detail ([\d.]+)$", r.stdout or "", re.M)
    if not m:
        print("   fine detail was not measured: %s" % ((r.stderr or r.stdout or "").strip().splitlines() or ["no answer"])[-1])
    return float(m.group(1)) if m else None


def against(base, row):
    """The row next to the film settings at the same bitrate: {bits, vmaf, detail}.

    bits = percent more or fewer at the same CRF. The scores are moved over the few percent of bitrate that remain."""
    off = math.log(row["kbps"] / base["kbps"])

    def diff(key, slope):
        if row.get(key) is None or base.get(key) is None:
            return None
        return round(row[key] - base[key] - slope * off, 2)
    return {"bits": round(100 * (row["first_kbps"] / base["kbps"] - 1), 1), "vmaf": diff("vmaf", VMAF_SLOPE),
            "detail": diff("detail", DETAIL_SLOPE)}


def _write_compare(cfg, qdir, files, length, layers, base, rows):
    crop = (cfg.get("video") or {}).get("crop") or [0, 0, 0, 0]
    (qdir / SAMPLE_SOURCE).write_text(build_sample_source(cfg, files, length, layers), encoding="utf-8")
    lines = ["# film test --quick: the same bitrate, other settings", "label: full", "crop: auto", "",
             "%s | source%s" % (SAMPLE_SOURCE, " | crop:%d,%d,%d,%d" % tuple(crop) if any(crop) else ""),
             "%s | film settings" % base["file"]]
    lines += ["%s | %s" % (r["file"], r["name"]) for r in rows]
    (qdir / "compare_files.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    refresh_compare_script(qdir)


def cmd_test_or_quick(a):
    cmd_test(a, run_quick if a.quick else None)


def run_quick(a, cfg, d, runs):
    """runs: [(name, film.json with the changes, [changes])] from film test."""
    variants = [(name, vc, ch) for name, vc, ch in runs if ch]
    if len(variants) > MAX_VARIANTS:
        die("at most %d variants in one comparison" % MAX_VARIANTS)
    codec, tdir = cfg.get("codec", "x265"), d / "tests"
    preset = a.preset or cfg["video"].get("preset") or "veryslow"
    qdir, saved = tdir / "quick", _read_json(tdir / QUICK_JSON)
    progress = TestProgress(tdir, max(1, len(variants)))
    try:
        make_sample(cfg, tdir)
        info, items = sample_info(tdir), _read_json(tdir / "sample.json").get("items") or []
        if not items:
            die("the sample of this film is from an old version: choose \"cut again\" in Tests → Sample first")
        length, settings = info["length"], settings_of(cfg)
        same = (saved.get("settings") == settings and saved.get("sample") == info["key"] and saved.get("preset") == preset
                and (qdir / "base.mkv").is_file())
        asked = a.crf or a.crfs
        crf = saved["crf"] if same and asked in (None, "", "auto") else _start_crf(cfg, d, asked)
        if not same or crf != saved.get("crf"):
            shutil.rmtree(qdir, ignore_errors=True)
            saved = {}
        qdir.mkdir(parents=True, exist_ok=True)
        scenes = [i for i in saved.get("scenes_at") or [] if i < len(items)] or hard_scenes(tdir, items, length)
        every = sample_files(tdir)
        files = [every[i] for i in scenes]
        layers = sample_layers(tdir, files)
        script = qdir / "sample.vpy"
        script.write_text(build_vpy(cfg, src=files, scene_frames=length, scene_starts=[int(items[i]["frame"]) for i in scenes],
                                    els=layers), encoding="utf-8")
        clip = clip_info(script)
        if clip.get("error"):
            die("tests/quick/sample.vpy does not run: %s" % clip["error"])
        frames, slope = clip["frames"], _film_slope(tdir)
        print("quick comparison: %d scenes, %d frames (%.0f s), around CRF %s" % (len(files), frames, frames / fps_float(cfg), num(crf)))

        primaries, transfer = ("9", "16") if codec == "x265" and is_hdr(cfg) else ("1", "1")
        colors = ["--color-primaries", "0:" + primaries, "--color-transfer-characteristics", "0:" + transfer,
                  "--color-matrix-coefficients", "0:" + primaries]

        def encode(tag, vc, at):
            stream, log = qdir / (tag + (".264" if codec == "x264" else ".hevc")), qdir / (tag + ".log")
            print("=== %s (CRF %s)" % (tag, num(at)))
            progress.begin("encode", tag)
            if not encode_rc(vc, script, stream, log, at, preset, ("crf", at), total=frames, label=tag,
                             chromaloc=clip.get("chromaloc"), on_progress=progress.frames):
                return None
            stats = x265_stats(log)
            return stats["kbps"] if stats and stats.get("kbps") else None

        def measure(tag, vc, at, target=None):
            """Encode, bring the bitrate to `target`, score. None when the encoder failed."""
            first = kbps = encode(tag, vc, at)
            pace = slope
            for _ in range(2):
                if not kbps or not target or abs(kbps / target - 1) <= SAME_KBPS:
                    break
                step = math.log(target / kbps) / pace
                new = round(min(51.0, max(0.0, at + step)), 2)
                print("   %.0f kb/s instead of %.0f: again at CRF %s" % (kbps, target, num(new)))
                was, kbps, before = kbps, encode(tag, vc, new), at
                at = new
                if kbps and new != before and math.log(kbps / was) / (new - before) < -0.05:
                    pace = math.log(kbps / was) / (new - before)
            if not kbps:
                return None
            stream, mkv = qdir / (tag + (".264" if codec == "x264" else ".hevc")), qdir / (tag + ".mkv")
            run([paths.MKVMERGE, "-q", "-o", str(mkv), "--default-duration", mkv_fps(cfg, fps_float(cfg))] + colors + [str(stream)])
            stream.unlink(missing_ok=True)
            progress.begin("vmaf", tag)
            score = progress.during(lambda: metric_score(script, mkv, qdir / (tag + ".vmaf.json")))
            detail = progress.during(lambda: fine_detail(script, mkv))
            if "error" in score:
                print("   VMAF was not measured: %s" % score["error"])
            return {"file": mkv.name, "crf": at, "kbps": round(kbps, 1), "first_kbps": round(first, 1), "vmaf": score.get("mean"),
                    "p5": score.get("p5"), "detail": detail}

        def save():
            atomic_write_text(tdir / QUICK_JSON, json.dumps(saved, indent=1, ensure_ascii=False))
            _write_compare(cfg, qdir, files, length, layers, saved["base"], saved["rows"])

        if not saved:
            if variants:
                progress.count += 1
            base = measure("base", cfg, crf)
            if not base:
                die("the film settings did not encode; see tests/quick/base.log")
            saved = {"settings": settings, "sample": info["key"], "preset": preset, "crf": crf, "scenes_at": scenes,
                     "scenes": [{"frame": items[i]["frame"], "kind": items[i]["kind"]} for i in scenes],
                     "seconds": round(frames / fps_float(cfg)), "base": base, "rows": []}
            save()
        failed = []
        for name, vc, changes in variants:
            wanted = settings_of(vc)
            known = next((r for r in saved["rows"] if r["settings"] == wanted and (qdir / r["file"]).is_file()), None)
            if known:
                print("=== %s: measured already, as %s" % (name, known["name"]))
                continue
            tag = "v_" + re.sub(r"[^A-Za-z0-9.-]+", "_", name or "variant")
            row = measure(tag, vc, saved["crf"], saved["base"]["kbps"])
            if not row:
                failed.append(name)
                continue
            row.update(name=name, changes=changes, settings=wanted, against=against(saved["base"], row))
            saved["rows"] = [r for r in saved["rows"] if r["name"] != name] + [row]
            saved["at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            save()
        _print(saved)
        if failed:
            die("these settings did not encode: %s; see the .log in tests/quick" % ", ".join(failed))
    finally:
        progress.close()


def _print(saved):
    print("\nAt the same bitrate (~%.0f kb/s), next to the film settings:" % saved["base"]["kbps"])
    sign = lambda x: "-" if x is None else "%+.2f" % x
    for r in saved["rows"]:
        g = r["against"]
        print("   %-16s VMAF %s | fine detail %s | %+.1f%% bits at the same CRF | %s" % (
            r["name"], sign(g["vmaf"]), sign(g["detail"]), g["bits"], ", ".join(r["changes"])))
    print("The eye decides: film view tests/quick/compare_files.vpy")
