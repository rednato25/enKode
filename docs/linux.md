# Linux support in the engine

How the engine works on Linux. To install it, see [linux/README.md](../linux/README.md).

## What is different on Linux

### 1. Platform and path resolution

The engine resolves its environment once at startup (`engine/paths.py`):

- `IS_WINDOWS = os.name == "nt"`; paths and executable names are derived from it.
- `ENGINE_DIR` is the folder containing `film.py`; helpers (`_engines/verify_final.py`,
  `compare_tool.py`, `vs/`, `film_notify.py`) are resolved relative to the
  script, not to a hardcoded drive.
- `tools_dir`, `work_dir` and `temp_dir` are read from `tool_paths.json` next
  to `film.py`. `work_dir` and `temp_dir` are new optional overrides written by
  the app for its configured Work folder. Without an override the defaults are
  `ROOT/_work` and `ROOT/_tests` on Windows and `ROOT/work` and `ROOT/tests` on
  other platforms, where `ROOT` is the parent of `TOOLS`.
- FFmpeg, MKVToolNix and individual tools keep their existing override keys.
  On POSIX, missing default paths fall back to `PATH` (`shutil.which`), and
  VapourSynth files (`vsscript`, `bestsource`) are discovered in the configured
  Python's `vapoursynth` package (venv or system) as well as explicit paths.
  Windows keeps its documented defaults and `.exe` names.
- `tool_paths.json` is always read from the directory containing `film.py`;
  the engine itself is usable directly from a git worktree or any install path.

### 2. Process discovery without CIM

`running_jobs_info()` (used by `film jobs`, `film state` without `--no-jobs`, and
queue/deploy guards) is now platform-aware:

- Windows: the existing `powershell Get-CimInstance Win32_Process` query.
- Linux: a stdlib `/proc` scanner reading `cmdline` and `comm` (no PowerShell,
  `psutil`, `wmic`, or `ps` dependency).
- Other POSIX: `ps -axo pid=,comm=,args=` fallback.

It recognises `x264`/`x265`, `python3.x`, quoted paths and `--dir` values with
spaces. A Windows-style `.exe` suffix is optional. Jobs still exclude the
current process, self-test processes and `filmdev` children.

### 3. Encoder input: direct VSScript or Python Y4M fallback

Current Windows Patman builds read `.vpy` directly through VapourSynth's
VSScript. Linux distribution builds of x264/x265 often do not include that
reader (`--synth-lib` / `--reader-options library=...`). The branch therefore
keeps the direct path when available and adds a stdlib fallback:

- `_supports_direct_vpy()` checks the configured encoder build on POSIX;
  Windows keeps the historical direct path when `vsscript` exists.
- If direct input is unavailable (or VSScript is missing), the engine spawns
  `[VSPY, film.py, "_vdump", vpy]` to produce Y4M and tells the encoder to parse
  that stream (`x264 --demuxer y4m`, `x265 --y4m`); geometry, FPS and bit depth
  come from the Y4M header. No raw-pixel options are added.
- Both passes of 2-pass encodes use the same path; output/exit codes are checked
  for both the producer and the encoder. Progress comes from the encoder log as
  before; the producer stderr is saved to the existing `*.vspipe.log` name. If
  an encoder rejects its arguments during the fallback (`encoder_open() failed`,
  `unrecognized option`, `[error]:`), both children are terminated so a waiting
  x265 process cannot deadlock the pipeline.
- The fallback uses `os.devnull` instead of the Windows `NUL` device, and
  Windows-only `creationflags` are isolated in `_spawn_kwargs()`.

This made real x264 tests, encode and mux work on Ubuntu with its distribution
x264/x265 builds, which lack VSScript support.

### 4. Final verification without PowerShell

`_engines/verify_final.py` is a Python 3 stdlib port of `_engines/08-verify.ps1`.
On non-Windows (or when the PS1 helper is absent) `run_final_verify()` calls it
with `--file <final.mkv> --no-prompt`; Windows keeps the existing PS1 path for
parity. The helper prints the same `OK` / `ERROR` / `WARNING` lines, returns
0 when there are no errors, and writes the same text/JSON summary through
`film.py` (`final_verify.json` is still owned by `film.py`).

Covered checks: video/name/codec/resolution/DV/HDR10/group, audio tracks,
defaults, durations and FLAC encoder signatures, subtitles/chapters, film.json
and encode logs, the starved-bitrate rule, plan.txt CRF result, `_releases.csv`,
attachments and container tags. Tool resolution uses the same `tool_paths.json`,
with `ffprobe`/`mkvmerge`/`mkvextract`/`mkvpropedit` falling back to `PATH`.
Windows-specific behaviour of the PS1 script is retained on Windows.

### 5. Compare tool without PowerShell

`compare_tool.py` is the cross-platform replacement for `compare-tool.ps1`,
used by `film.py compare` on non-Windows (and available as a fallback when the
PS1 file is missing). Its CLI is:

```text
python compare_tool.py --out-dir DIR --crop "T,B,L,R" \
  --input "path|Label|+N" [--input ...] \
  [--width N] [--no-labels] [--no-tonemap] [--interleave] [--no-open] \
  [--vspy PATH] [--ffprobe PATH] [--vsview PATH]
```

It generates `compare.vpy` with per-input tabs and the optional interleaved
tab, the same geometry/crop rules, offsets, uniform FPS, named `vsview`
outputs, cross-platform font lookup, and FFMS2/BestSource indexing via the
configured VSPY interpreter. If VSView is not installed it prints the manual
open command and exits successfully; `film.py compare` passes the configured
VSView path. The app's film-free **Compare sources** feature uses the same
helper on Linux.

### 6. Other portability fixes

- VSView, queue runner and notification launchers use POSIX `start_new_session`
  instead of Windows `creationflags`; Windows flags are unchanged.
- Test compare launchers are `compare.bat` on Windows and executable
  `compare.sh` on POSIX; hints in generated plans use the corresponding command.
- Generated `.vpy` files embed safe Python string literals (`_py_str`) instead
  of raw Windows path strings. QTGMC plugin loading tries OS-appropriate plugin
  names; plugin folders remain configurable through `vsplugins_dir`.
- Compare candidate roots on POSIX come from `FILM_COMPARE_ROOTS` (path-list),
  `~/Downloads`, `~/Videos`, and `ROOT/sources`.
- Engine features advertised in `film state --json` now include
  `platform_paths`, `work_dir_override`, `python_verify`, `python_compare`, and
  `python_vpy_fallback`.

## Linux setup (Ubuntu/Debian)

Validated with Ubuntu 26.04 in WSL2; Python 3.14, FFmpeg 8, MKVToolNix 97,
VapourSynth R82, `vapoursynth-bestsource`, distribution `x264`/`x265`/`flac`.

```bash
sudo apt-get update
sudo apt-get install -y ffmpeg mkvtoolnix x264 x265 flac python3-venv

python3 -m venv ~/enKode-venv
~/enKode-venv/bin/pip install vapoursynth vapoursynth-bestsource
# optional viewer / recommended plugin bundle:
~/enKode-venv/bin/pip install 'vsview[recommended]'
```

Put the engine checkout (`film.py` together with the `engine/` folder) in your
tools directory (for example `~/enKode/tools/film.py`) and point `tool_paths.json` next to it at your
environment. Example:

```json
{
  "tools_dir": "/home/me/enKode/tools",
  "work_dir": "/home/me/enKode/work",
  "temp_dir": "/home/me/enKode/tests",
  "python": "/home/me/enKode-venv/bin/python",
  "vspy": "/home/me/enKode-venv/bin/python",
  "vsview": "/home/me/enKode-venv/bin/vsview",
  "ffmpeg_bin": "/usr/bin",
  "mkvtoolnix_bin": "/usr/bin",
  "x264": "/usr/bin/x264",
  "x265": "/usr/bin/x265",
  "flac": "/usr/bin/flac"
}
```

`python`, `vspy`, `x264`, `x265`, `flac`, FFmpeg and MKVToolNix can also be
found on `PATH` when the matching override is absent. `vsscript` and
`bestsource` are auto-discovered from the configured Python's venv
(`vapoursynth/libvsscript.so` and `vapoursynth/plugins/libbestsource.so` in
the pip wheel); point the overrides at a different location when needed.

Run `film.py` with the VapourSynth Python (the app does this from its Python
setting):

```bash
~/enKode-venv/bin/python ~/enKode/tools/film.py new /media/source.mkv \
  --no-ask --no-edges --codec x264 --tier transparent --group Clear \
  --crf 23 --preset ultrafast --name Test.2026.1080p.BluRay.x264-Clear
~/enKode-venv/bin/python ~/enKode/tools/film.py test --dir <film> 23 --smoke --no-metric
~/enKode-venv/bin/python ~/enKode/tools/film.py encode --dir <film> --limit 24 --no-mux
~/enKode-venv/bin/python ~/enKode/tools/film.py mux --dir <film> --no-ask --no-pgs
~/enKode-venv/bin/python ~/enKode/tools/film.py compare --dir <film> --no-ask --no-tonemap
```

## Tests

All tests are stdlib `unittest` and need no network or media files:

```bash
python -m compileall -q film.py engine compare_tool.py _engines/verify_final.py
python -m unittest discover -s tests -p "test_*.py" -v
```

The suite covers the platform/path layer, job scanning against a live fake
process, the cross-platform verify helper and the compare helper (51 tests;
the Windows-only legacy-root test is skipped on POSIX).
Real Linux validation additionally ran:

- `film new` → `film state --json --no-jobs` → `film test --smoke --no-metric`
  → `film encode --limit 24 --no-mux --preset ultrafast` → `film mux --no-ask
  --no-pgs` (including the Python final verifier) on a generated 15-second
  320×180 H.264/AAC clip.
- Both fallback encoders were exercised on Linux: x264 encoded 266 Y4M frames
  to 266 decoded frames (SSIM 0.957 against the ultrafast sample), and x265
  encoded 266 10-bit frames with `--tune "aq-mode=4"`. Distribution x265 4.1
  rejects the Patman `aq-mode=5` default (`Aq-Mode is out of range`); the
  failure now exits quickly instead of deadlocking. Use an x265 build with AQ5
  support or override `aq-mode` (for example `film test --tune "aq-mode=4"` /
  `film tune aq-mode=4`) on distribution builds.
- `film compare --no-ask --no-tonemap` and standalone `compare_tool.py` with
  real FFprobe, VapourSynth R82 and BestSource; both generated `compare.vpy`
  files were imported/evaluated by VapourSynth (standalone compare: 320×180,
  358 frames; film compare: 320×180, 24 frames for the limited test encode).
- `film jobs --json` loopback and `_proc_job_rows()` discovery of a live
  Python process named `film.py encode`.
- `film verify`/mux returned expected non-zero verification findings for the
  synthetic short fixture (it has no audio/subtitle tracks), while the helper
  itself ran and parsed real MKV/FFprobe/MKVToolNix data.

Not yet verified on Linux: the full `film selftest` (needs the complete Windows
toolchain/DEE/FEL fixtures), dts/DEE audio conversions, HDR/DV/placebo/felbaker
frame processing, FFMS2 indexing (only BestSource was installed), a real
VSView GUI session, macOS, and the app-side end-to-end GUI. QTGMC and FEL/AQ5
tooling still depend on Linux plugin/encoder builds; distribution encoders
work through the Y4M fallback but do not carry Patman's AQ5/FEL patches.
