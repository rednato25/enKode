"""The engine's environment: platform, folders, tool locations and film.py itself (ENTRY).

Other modules read these names as ``paths.NAME`` at call time, never with
``from .paths import NAME``, so patching ``engine.paths`` reaches the whole
engine. See ``engine/__init__.py``."""
from __future__ import annotations

import json
import os
import shutil
import sys
from pathlib import Path

# ---------------------------------------------------------------- platform & paths
IS_WINDOWS = os.name == "nt"
# The engine package sits next to film.py; every path and every re-launch starts from film.py's folder.
ENGINE_DIR = Path(__file__).resolve().parent.parent
ENTRY = ENGINE_DIR / "film.py"


def _tool_overrides():
    """Optional path overrides written by enKode next to film.py (tool_paths.json)."""
    try:
        data = json.loads((ENGINE_DIR / "tool_paths.json").read_text(encoding="utf-8"))
    except Exception:
        return {}
    if not isinstance(data, dict):
        return {}
    return {str(k): str(v) for k, v in data.items() if isinstance(v, str) and v.strip()}


_TOOL_PATHS = _tool_overrides()


def _tool_path(key, default):
    value = _TOOL_PATHS.get(key)
    return Path(value).expanduser() if value else default


def _exe_name(name):
    return name + ".exe" if IS_WINDOWS else name


def _first_existing(candidates):
    candidates = [Path(candidate).expanduser() for candidate in candidates if candidate is not None]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return candidates[0] if candidates else Path("")


def _vapoursynth_package_dirs():
    """vapoursynth package directories for the configured and the running Python."""
    prefixes = []
    for prefix in (VSPY.parent.parent, Path(sys.prefix)):
        try:
            resolved = prefix.resolve()
        except OSError:
            resolved = prefix
        if resolved not in prefixes:
            prefixes.append(resolved)
    packages = []
    for prefix in prefixes:
        for pattern in ("Lib/site-packages/vapoursynth", "lib/python*/site-packages/vapoursynth",
                        "lib64/python*/site-packages/vapoursynth", "lib/vapoursynth"):
            packages.extend(prefix.glob(pattern))
    return packages


def _vapoursynth_file(names, extra=()):
    candidates = []
    packages = _vapoursynth_package_dirs()
    for name in names:
        for package in packages:
            candidates.append(package / name)
    candidates.extend(extra)
    return _first_existing(candidates)


def _default_ffbin():
    if IS_WINDOWS:
        own = TOOLS / "audio"      # deew puts a full build next to itself
        found = None if (own / "ffmpeg.exe").is_file() else shutil.which("ffmpeg")
        return Path(found).parent if found else own
    for directory in (ENGINE_DIR / "audio", "/usr/bin", "/usr/local/bin"):      # deew puts a full build next to itself
        if (Path(directory) / "ffmpeg").is_file():
            return Path(directory)
    found = shutil.which("ffmpeg")
    return Path(found).parent if found else Path("/usr/bin")


def _default_mkvbin():
    if not IS_WINDOWS:
        return Path("/usr/bin")
    own = TOOLS / "mkvtoolnix"      # from windows/setup.ps1
    return own if (own / "mkvmerge.exe").is_file() else Path(os.environ.get("ProgramFiles") or r"C:\Program Files") / "MKVToolNix"


def _default_vsview():
    if IS_WINDOWS:
        return VSPY.parent / "Scripts" / "vsview.exe"      # pip puts it next to the Python it belongs to
    found = shutil.which("vsview")
    if found:
        return Path(found)
    for candidate in (Path.home() / ".local" / "bin" / "VSView",
                      Path.home() / ".local" / "bin" / "vsview"):
        if candidate.is_file():
            return candidate
    return Path("vsview")


def _find_in_dir(key, default_dir, name):
    """Resolve an executable inside a folder override/default, then PATH on POSIX."""
    directory = _tool_path(key, Path(default_dir))
    candidate = directory / _exe_name(name)
    if candidate.is_file():
        return candidate
    if not IS_WINDOWS and key not in _TOOL_PATHS:
        found = shutil.which(name)
        if found:
            return Path(found)
    return candidate


def _resolve_tool(key, default, name):
    """Resolve a single tool override, then default path, then PATH on POSIX."""
    if key in _TOOL_PATHS:
        return Path(_TOOL_PATHS[key]).expanduser()
    default = Path(default)
    if default.is_file():
        return default
    if not IS_WINDOWS:
        found = shutil.which(name)
        if found:
            return Path(found)
    return default


def _default_tools_dir(engine_dir):
    """The engine's own folder, or the live `_tools` next to a dev checkout.

    The dev checkout (`_tools_dev`) holds no encoder binaries: it uses those of
    the live folder, which is also where `film deploy` ships to.
    """
    encoder = Path("bin") / _exe_name("x264")
    live = engine_dir.parent / "_tools"
    if not (engine_dir / encoder).is_file() and (live / encoder).is_file():
        return live
    return engine_dir


TOOLS = _tool_path("tools_dir", _default_tools_dir(ENGINE_DIR))
ROOT = TOOLS.parent
if IS_WINDOWS:
    WORKROOT = _tool_path("work_dir", ROOT / "_work")
    TEMPROOT = _tool_path("temp_dir", ROOT / "_tests")
else:
    WORKROOT = _tool_path("work_dir", ROOT / "work")
    TEMPROOT = _tool_path("temp_dir", ROOT / "tests")
_FFBIN_DEFAULT = _default_ffbin()
_MKVBIN_DEFAULT = _default_mkvbin()
FFBIN = _tool_path("ffmpeg_bin", _FFBIN_DEFAULT)
FFMPEG = _find_in_dir("ffmpeg_bin", _FFBIN_DEFAULT, "ffmpeg")
FFPROBE = _find_in_dir("ffmpeg_bin", _FFBIN_DEFAULT, "ffprobe")
MKVBIN = _tool_path("mkvtoolnix_bin", _MKVBIN_DEFAULT)
MKVMERGE = _find_in_dir("mkvtoolnix_bin", _MKVBIN_DEFAULT, "mkvmerge")
MKVEXTRACT = _find_in_dir("mkvtoolnix_bin", _MKVBIN_DEFAULT, "mkvextract")
MKVPROPEDIT = _find_in_dir("mkvtoolnix_bin", _MKVBIN_DEFAULT, "mkvpropedit")
PYEXE = _tool_path("python", Path(sys.executable))
VSPY = _tool_path("vspy", PYEXE)
VSPLUGINS = _tool_path("vsplugins_dir", TOOLS / "vsplugins")
if IS_WINDOWS:
    _VSS_DEFAULT = _vapoursynth_file(
        ("vsscript.dll",), extra=(VSPY.parent / "Lib" / "site-packages" / "vapoursynth" / "vsscript.dll",))
    _BEST_DEFAULT = _vapoursynth_file(
        ("plugins/libbestsource.dll", "libbestsource.dll"),
        extra=(VSPY.parent / "Lib" / "site-packages" / "vapoursynth" / "plugins" / "libbestsource.dll",
               VSPLUGINS / "libbestsource.dll"))
else:
    _VSS_DEFAULT = _vapoursynth_file(
        ("libvsscript.so", "vsscript.so"),
        extra=("/usr/lib/x86_64-linux-gnu/libvsscript.so", "/usr/lib/libvsscript.so",
               "/usr/lib64/libvsscript.so"))
    _BEST_DEFAULT = _vapoursynth_file(
        ("plugins/libbestsource.so", "libbestsource.so"),
        extra=(VSPLUGINS / "libbestsource.so",))
VSS = _tool_path("vsscript", _VSS_DEFAULT)
BESTSOURCE = _tool_path("bestsource", _BEST_DEFAULT)
FFMS2 = _tool_path("ffms2", VSPLUGINS / "ffms2" / ("ffms2.dll" if IS_WINDOWS else "libffms2.so"))
FFMSINDEX = FFMS2.with_name(_exe_name("ffmsindex"))
X265 = _resolve_tool("x265", TOOLS / "bin" / _exe_name("x265"), "x265")
X264 = _resolve_tool("x264", TOOLS / "bin" / _exe_name("x264"), "x264")
FEL = _resolve_tool("felbaker", TOOLS / "felbaker" / ("felbaker.dll" if IS_WINDOWS else "libfelbaker.so"), "felbaker")
VSNLQ = _resolve_tool("vs_nlq", VSPLUGINS / ("vs_nlq.dll" if IS_WINDOWS else "libvs_nlq.so"), "vsnlq")
PLACEBO = _resolve_tool("placebo", VSPLUGINS / ("libvs_placebo.dll" if IS_WINDOWS else "libvs_placebo.so"), "vs_placebo")
DOVI = _resolve_tool("dovi_tool", TOOLS / _exe_name("dovi_tool"), "dovi_tool")
HDR10P = _resolve_tool("hdr10plus_tool", TOOLS / "bin" / _exe_name("hdr10plus_tool"), "hdr10plus_tool")
DEEW = _resolve_tool("deew", TOOLS / "audio" / _exe_name("deew"), "deew")
DEE_SHIM = _resolve_tool("dee_shim", TOOLS / "audio" / _exe_name("dee_shim"), "dee_shim")
DEE_DDP_ENC = _resolve_tool("dee_ddp_encoder", TOOLS / "audio" / "dee" / _exe_name("dee_ddp_encoder"), "dee_ddp_encoder")
if DEE_DDP_ENC.is_dir():        # the DEE folder was chosen instead of the file in it
    DEE_DDP_ENC = DEE_DDP_ENC / _exe_name("dee_ddp_encoder")
FLAC = _resolve_tool("flac", TOOLS / "audio" / _exe_name("flac"), "flac")
VSVIEW = _tool_path("vsview", _default_vsview())


def _prepare_environment():
    """What the tools find through the environment.

    deew looks for DEE in the folder `dee` next to itself, then on PATH, so a DEE elsewhere goes on PATH. An encoder that
    loads VapourSynth itself takes the Python of the environment: the first one on PATH, and VIRTUAL_ENV."""
    if DEE_DDP_ENC.is_file() and DEE_DDP_ENC.parent != DEEW.parent / "dee":
        os.environ["PATH"] = str(DEE_DDP_ENC.parent) + os.pathsep + os.environ.get("PATH", "")
    venv = VSPY.parent.parent
    if not IS_WINDOWS and (venv / "pyvenv.cfg").is_file():
        os.environ["VIRTUAL_ENV"] = str(venv)
        os.environ["PATH"] = str(venv / "bin") + os.pathsep + os.environ.get("PATH", "")


_prepare_environment()
