import type { BridgeSettings } from "./settings";
import { joinPath, type RuntimePlatform } from "./platform";
import type { ToolPathOverrides } from "./toolPaths";

export type DependencyPartKind = "file" | "dir";

export type DependencyGroup = "core" | "encoders" | "filters" | "audio" | "hdr";

export interface DependencyPart {
  path: string;
  args: string[];
  kind: DependencyPartKind;
  /** A missing optional part does not make the dependency itself missing. */
  optional?: boolean;
}

export interface DependencyUpdate {
  provider: "github" | "pip";
  repo?: string;
  assetPattern?: RegExp;
  archive?: boolean;
  fileName?: string;
  pathSuffix?: string;
  extraFiles?: {
    fileName: string;
    pathSuffix?: string;
    relativeDestination: string;
  }[];
  pipPackage?: string;
  pipProject?: string;
  pipPython?: string;
  pipConfig?: "vapoursynth";
  versionPattern?: RegExp;
}

/** Where the newest version of a tool without automatic update is announced. */
export interface NewestTag {
  url: string;
  /** Global; group 1 is the version. */
  pattern: RegExp;
  /** Group 1 is the comparable part of the installed version. */
  installed: RegExp;
}

export interface DependencyOverride {
  key: string;
  label: string;
  kind: DependencyPartKind;
  value: string;
  defaultValue: string;
}

export interface DependencyDefinition {
  id: string;
  name: string;
  group: DependencyGroup;
  purpose: string;
  required: boolean;
  link: string | null;
  linkLabel?: string;
  parts: DependencyPart[];
  version: (text: string[]) => string;
  override?: DependencyOverride;
  update?: DependencyUpdate;
  newestTag?: NewestTag;
}

/** A tool that has to lie next to another one. */
const siblingPath = (path: string, name: string) => path.replace(/[^\\/]*$/, name);

export function dependencyGroups(
  platform: RuntimePlatform = "windows",
): { id: DependencyGroup; label: string; note: string }[] {
  return [
    {
      id: "core",
      label: "Runtime & core tools",
      note: "VapourSynth provides std, resize and text; the Python environment adds BestSource, Akarin, vszip, FFTspectrum and the QTGMC plugins (mvtools, znedi3).",
    },
    {
      id: "encoders",
      label: "Encoders",
      note:
        platform === "windows"
          ? "Patman builds keep the AQ5 and FEL patches expected by film.py."
          : "Linux builds come from the distribution or upstream projects. Patman's AQ5/FEL builds are Windows-only.",
    },
    {
      id: "filters",
      label: "Extra VapourSynth plugins",
      note: "Only the plugins that do not come with VapourSynth or VSView [recommended].",
    },
    {
      id: "audio",
      label: "Audio",
      note: "Audio conversion helpers. DEE is a private Dolby copy and is never downloaded.",
    },
    {
      id: "hdr",
      label: "HDR / Dolby Vision",
      note: "Metadata and RPU helpers used for HDR10+ and Dolby Vision sources.",
    },
  ];
}

const MKV_BIN_DEFAULT = String.raw`C:\Program Files\MKVToolNix`;
const LINUX_USR_BIN = "/usr/bin";

function dirOf(path: string): string {
  const trimmed = path.trim();
  const cut = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (cut > 0) return trimmed.slice(0, cut);
  if (cut === 0) return trimmed.startsWith("/") ? "/" : "";
  return "";
}

function part(
  path: string,
  args: string[] = [],
  kind: DependencyPartKind = "file",
  optional = false,
): DependencyPart {
  return optional ? { path, args, kind, optional: true } : { path, args, kind };
}

function override(
  key: string,
  label: string,
  kind: DependencyPartKind,
  value: string,
  defaultValue: string,
): DependencyOverride {
  return { key, label, kind, value, defaultValue };
}

function joinedText(values: string[]): string {
  return values.join("\n");
}

function firstMatch(text: string, patterns: RegExp[]): string | null {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

function genericVersion(text: string): string {
  const found = firstMatch(text, [
    /\b(?:version|v)\s*([0-9]+(?:\.[0-9]+)+(?:[-+][^\s]*)?)/i,
    /\b([0-9]+\.[0-9]+(?:\.[0-9]+)?)\b/,
  ]);
  return found ?? "not detected";
}

function patmanSuffix(text: string): string {
  return /Patman/i.test(text) ? " (Patman)" : "";
}

export function dependencyDefinitions(
  settings: BridgeSettings,
  overrides: ToolPathOverrides = {},
  platform: RuntimePlatform = "windows",
): DependencyDefinition[] {
  const windows = platform === "windows";
  const tools = settings.toolsDir;
  const pythonDir = dirOf(settings.python);
  const ov = (key: string): string => overrides[key]?.trim() ?? "";
  const exe = (name: string) => (windows ? `${name}.exe` : name);
  const autoUpdate = (update: DependencyUpdate): Partial<DependencyDefinition> =>
    windows ? { update } : {};
  const announced = (newestTag: NewestTag): Partial<DependencyDefinition> => (windows ? { newestTag } : {});
  const libraryLabel = (name: string) => (windows ? `${name}.dll path` : `${name} library path`);

  const ffmpegBinDefault = joinPath(tools, "audio");
  const mkvBinDefault = windows ? MKV_BIN_DEFAULT : LINUX_USR_BIN;
  const ffmpegBin = ov("ffmpeg_bin") || ffmpegBinDefault;
  const mkvBin = ov("mkvtoolnix_bin") || mkvBinDefault;
  const x265Default = joinPath(tools, "bin", exe("x265"));
  const x265Path = ov("x265") || x265Default;
  const x264Default = joinPath(tools, "bin", exe("x264"));
  const x264Path = ov("x264") || x264Default;
  const vspipePath =
    ov("vspipe") ||
    (windows ? joinPath(pythonDir, "Scripts", "vspipe.exe") : joinPath(pythonDir, "vspipe"));
  const vspyPath = ov("vspy") || settings.python.trim();
  const vspyDir = dirOf(vspyPath);
  const pluginDirDefault = joinPath(tools, "vsplugins");
  const pluginDir = ov("vsplugins_dir") || pluginDirDefault;
  const vsscriptDefault = windows
    ? joinPath(vspyDir, "Lib", "site-packages", "vapoursynth", "vsscript.dll")
    : joinPath(pluginDir, "libvsscript.so");
  const vsscriptPath = ov("vsscript") || vsscriptDefault;

  const bestSourceDefault = windows
    ? joinPath(
        pythonDir,
        "Lib",
        "site-packages",
        "vapoursynth",
        "plugins",
        "libbestsource.dll",
      )
    : joinPath(pluginDir, "libbestsource.so");
  const bestSourcePath = ov("bestsource") || bestSourceDefault;
  const ffms2Default = joinPath(pluginDir, "ffms2", windows ? "ffms2.dll" : "libffms2.so");
  const ffms2Path = ov("ffms2") || ffms2Default;
  const placeboDefault = joinPath(
    pluginDir,
    windows ? "libvs_placebo.dll" : "libvs_placebo.so",
  );
  const placeboPath = ov("placebo") || placeboDefault;
  const vsnlqDefault = joinPath(pluginDir, windows ? "vs_nlq.dll" : "libvs_nlq.so");
  const vsnlqPath = ov("vs_nlq") || vsnlqDefault;
  const felbakerDefault = joinPath(tools, "felbaker", windows ? "felbaker.dll" : "libfelbaker.so");
  const felbakerPath = ov("felbaker") || felbakerDefault;

  const doviDefault = joinPath(tools, exe("dovi_tool"));
  const doviPath = ov("dovi_tool") || doviDefault;
  const hdr10Default = joinPath(tools, "bin", exe("hdr10plus_tool"));
  const hdr10Path = ov("hdr10plus_tool") || hdr10Default;

  const deewDefault = joinPath(tools, "audio", exe("deew"));
  const deewPath = ov("deew") || deewDefault;
  const deeShimDefault = joinPath(tools, "audio", exe("dee_shim"));
  const deeShimPath = ov("dee_shim") || deeShimDefault;
  const deeEncoderDefault = joinPath(tools, "audio", "dee", exe("dee_ddp_encoder"));
  // The folder can be chosen as well as the file in it.
  const deeChosen = ov("dee_ddp_encoder").replace(/[\\/]+$/, "");
  const deeEncoderPath = !deeChosen
    ? deeEncoderDefault
    : /[\\/]dee_ddp_encoder(\.exe)?$/i.test(deeChosen)
      ? deeChosen
      : joinPath(deeChosen, exe("dee_ddp_encoder"));
  const flacDefault = joinPath(tools, "audio", exe("flac"));
  const flacPath = ov("flac") || flacDefault;

  return [
    {
      id: "ffmpeg",
      name: "FFmpeg / ffprobe",
      group: "core",
      purpose: "Samples, audio extraction, HDR checks and the libvmaf filter used by VMAF scoring.",
      required: true,
      link: windows
        ? "https://github.com/BtbN/FFmpeg-Builds/releases"
        : "https://ffmpeg.org/download.html",
      linkLabel: windows ? "GitHub" : "Download",
      parts: [
        part(joinPath(ffmpegBin, exe("ffmpeg")), ["-version"]),
        part(joinPath(ffmpegBin, exe("ffprobe")), ["-version"]),
      ],
      version: (text) => {
        const found = firstMatch(joinedText(text), [/ffmpeg version\s+(\S+)/i]);
        return found ?? "not detected";
      },
      override: override("ffmpeg_bin", "FFmpeg folder", "dir", ffmpegBin, ffmpegBinDefault),
      ...announced({
        url: "https://api.github.com/repos/FFmpeg/FFmpeg/git/matching-refs/tags/n",
        pattern: /refs\/tags\/n(\d+(?:\.\d+)+)"/g,
        installed: /^n?(\d+(?:\.\d+)+)/,
      }),
    },
    {
      id: "mkvtoolnix",
      name: "MKVToolNix",
      group: "core",
      purpose: "Final MKV muxing, stream extraction, tags and track properties.",
      required: true,
      link: windows
        ? "https://mkvtoolnix.download/downloads.html#windows"
        : "https://mkvtoolnix.download/downloads.html",
      linkLabel: "Download",
      parts: [
        part(joinPath(mkvBin, exe("mkvmerge")), ["--version"]),
        part(joinPath(mkvBin, exe("mkvextract")), ["--version"]),
        part(joinPath(mkvBin, exe("mkvpropedit")), ["--version"]),
      ],
      version: (text) => firstMatch(joinedText(text), [/mkvmerge v?([^\s]+)/i]) ?? "not detected",
      override: override("mkvtoolnix_bin", "MKVToolNix folder", "dir", mkvBin, mkvBinDefault),
      ...announced({
        url: "https://codeberg.org/api/v1/repos/mbunkus/mkvtoolnix/tags?limit=10",
        pattern: /"release-(\d+(?:\.\d+)+)"/g,
        installed: /^(\d+(?:\.\d+)+)/,
      }),
    },
    {
      id: "python",
      name: "Python",
      group: "core",
      purpose: "Runs film.py and its helper commands.",
      required: true,
      link: "https://www.python.org/downloads/",
      linkLabel: "Download",
      parts: [part(settings.python, ["--version"])],
      version: (text) => firstMatch(joinedText(text), [/Python\s+([0-9.]+)/i]) ?? "not detected",
    },
    {
      id: "vapoursynth",
      name: "VapourSynth",
      group: "core",
      purpose: "Runs video.vpy and sample.vpy through vspipe and the VapourSynth Python.",
      required: true,
      link: "https://github.com/vapoursynth/vapoursynth/releases",
      linkLabel: "GitHub",
      parts: [
        part(vspipePath, ["--version"]),
        part(vspyPath, ["--version"]),
        part(vsscriptPath, [], "file", true),
      ],
      version: (text) => {
        const all = joinedText(text);
        const core = firstMatch(all, [/Core\s+(R\d+)/i, /VapourSynth\s+(R\d+)/i]);
        const python = firstMatch(all, [/Python\s+([0-9.]+)/i]);
        if (core && python) return `${core}, Python ${python}`;
        return core ?? (python ? `Python ${python}` : "not detected");
      },
      override: override("vsscript", "VSScript library path", "file", vsscriptPath, vsscriptDefault),
      ...autoUpdate({
        provider: "pip",
        pipPackage: "vapoursynth",
        pipProject: "vapoursynth",
        pipPython: vspyPath,
        pipConfig: "vapoursynth",
        versionPattern: /R(\d+)/i,
      }),
    },
    {
      id: "vsview",
      name: "VSView",
      group: "core",
      purpose: "Preview and comparison viewer. The recommended extras include the comparison plugins.",
      required: false,
      link: "https://jaded-encoding-thaumaturgy.github.io/vs-view/installation/",
      linkLabel: "Install guide",
      parts: [part(settings.vsview, ["--version"])],
      version: (text) => firstMatch(joinedText(text), [/vsview\s+v?([^\s]+)/i]) ?? genericVersion(joinedText(text)),
      ...autoUpdate({
        provider: "pip",
        pipPackage: "vsview[recommended]",
        pipProject: "vsview",
        pipPython: settings.python,
      }),
    },
    {
      id: "x265",
      name: windows ? "x265 (Patman, AQ5)" : "x265",
      group: "encoders",
      purpose: windows
        ? "HEVC encoding and P7 FEL baking."
        : "HEVC encoding. FEL baking and Patman AQ5 patches require a Windows Patman build.",
      required: true,
      link: "https://github.com/Patman86/x265-Mod-by-Patman",
      linkLabel: "GitHub",
      parts: [part(x265Path, ["--version"])],
      version: (text) => {
        const all = joinedText(text);
        const found = firstMatch(all, [/HEVC encoder version\s+([^\s]+)/i, /x265\s+([^\s]+)/i]);
        return found ? `${found}${patmanSuffix(all)}` : "not detected";
      },
      override: override("x265", `${exe("x265")} path`, "file", x265Path, x265Default),
      ...autoUpdate({
        provider: "github",
        repo: "Patman86/x265-Mod-by-Patman",
        assetPattern: /x64-avx2-clang.*\.7z$/i,
        archive: true,
        fileName: "x265.exe",
      }),
    },
    {
      id: "x264",
      name: windows ? "x264 (Patman)" : "x264",
      group: "encoders",
      purpose: "AVC encoding for films on the x264 path.",
      required: true,
      link: "https://github.com/Patman86/x264-Mod-by-Patman",
      linkLabel: "GitHub",
      parts: [part(x264Path, ["--version"])],
      version: (text) => {
        const all = joinedText(text);
        const found = firstMatch(all, [/x264\s+(?:core:)?\s*([^\s]+)/i]);
        return found ? `${found}${patmanSuffix(all)}` : "not detected";
      },
      override: override("x264", `${exe("x264")} path`, "file", x264Path, x264Default),
      ...autoUpdate({
        provider: "github",
        repo: "Patman86/x264-Mod-by-Patman",
        assetPattern: /x64-clang.*\.7z$/i,
        archive: true,
        fileName: "x264.exe",
      }),
    },
    {
      id: "bestsource",
      name: "BestSource",
      group: "filters",
      purpose: "Frame-accurate source filter for video.vpy, sample.vpy and comparisons.",
      required: true,
      link: "https://github.com/vapoursynth/bestsource",
      linkLabel: "GitHub",
      parts: [part(bestSourcePath)],
      version: () => (windows ? "DLL present" : "library present"),
      override: override("bestsource", libraryLabel("BestSource"), "file", bestSourcePath, bestSourceDefault),
    },
    {
      id: "ffms2",
      name: "FFMS2",
      group: "filters",
      purpose: "Opens progressive H.264 and HEVC sources without decoding them first. Without it BestSource is used.",
      required: false,
      link: "https://github.com/FFMS/ffms2",
      linkLabel: "GitHub",
      parts: [part(ffms2Path)],
      version: () => (windows ? "DLL present" : "library present"),
      override: override("ffms2", libraryLabel("FFMS2"), "file", ffms2Path, ffms2Default),
    },
    {
      id: "libvs_placebo",
      name: "libvs_placebo",
      group: "filters",
      purpose: "Placebo-based tonemapping and HDR/DV helpers.",
      required: false,
      link: "https://github.com/Lypheo/vs-placebo",
      linkLabel: "GitHub",
      parts: [part(placeboPath)],
      version: () => (windows ? "DLL present" : "library present"),
      override: override("placebo", libraryLabel("libvs_placebo"), "file", placeboPath, placeboDefault),
    },
    {
      id: "vs_nlq",
      name: "vs_nlq",
      group: "filters",
      purpose: "NLQ helper used by the FEL/P7 VapourSynth path.",
      required: false,
      link: "https://github.com/quietvoid/vs-nlq",
      linkLabel: "GitHub",
      parts: [part(vsnlqPath)],
      version: () => (windows ? "DLL present" : "library present"),
      override: override("vs_nlq", libraryLabel(windows ? "vs_nlq" : "libvs_nlq"), "file", vsnlqPath, vsnlqDefault),
    },
    {
      id: "felbaker",
      name: "felbaker",
      group: "filters",
      purpose: "P7 FEL baking stage for x265.",
      required: false,
      link: "https://github.com/bbeny123/felbaker",
      linkLabel: "GitHub",
      parts: [part(felbakerPath)],
      version: () => (windows ? "DLL present" : "library present"),
      override: override("felbaker", libraryLabel(windows ? "felbaker" : "libfelbaker"), "file", felbakerPath, felbakerDefault),
      ...autoUpdate({
        provider: "github",
        repo: "bbeny123/felbaker",
        assetPattern: /felbaker-win-x64-avx2\.zip$/i,
        archive: true,
        fileName: "felbaker.dll",
      }),
    },
    {
      id: "deew",
      name: "deew",
      group: "audio",
      purpose: "Audio conversion front-end (DD+, AAC, AC4 and FLAC).",
      required: true,
      link: "https://github.com/pcrlnd/deew",
      linkLabel: "GitHub",
      parts: [part(deewPath, ["--version"])],
      version: (text) => firstMatch(joinedText(text), [/\bdeew\s+([0-9][^\s]*)/i]) ?? genericVersion(joinedText(text)),
      override: override("deew", `${exe("deew")} path`, "file", deewPath, deewDefault),
      ...autoUpdate({
        provider: "github",
        repo: "pcrlnd/deew",
        assetPattern: /^deew\.exe$/i,
        archive: false,
        fileName: "deew.exe",
      }),
    },
    {
      id: "dee_shim",
      name: "dee_shim",
      group: "audio",
      purpose: "Runs DEE for DD+ 3.0, 4.0, 6.1 and Atmos.",
      required: false,
      link: "https://github.com/truehdd/dee-shim",
      linkLabel: "GitHub",
      parts: [part(deeShimPath, ["--version"])],
      version: (text) => genericVersion(joinedText(text)),
      override: override("dee_shim", `${exe("dee_shim")} path`, "file", deeShimPath, deeShimDefault),
      ...autoUpdate({
        provider: "github",
        repo: "truehdd/dee-shim",
        assetPattern: /windows-x86_64\.zip$/i,
        archive: true,
        fileName: "dee_shim.exe",
      }),
    },
    {
      id: "truehdd",
      name: "truehdd",
      group: "audio",
      purpose: "Decodes TrueHD Atmos for deew. Update it together with deew: deew 5.9 needs 0.8.0 or newer.",
      required: false,
      link: "https://github.com/truehdd/truehdd",
      linkLabel: "GitHub",
      parts: [part(siblingPath(deewPath, exe("truehdd")), ["--version"])],
      version: (text) => firstMatch(joinedText(text), [/truehdd\s+([0-9][^\s]*)/i]) ?? genericVersion(joinedText(text)),
      ...autoUpdate({
        provider: "github",
        repo: "truehdd/truehdd",
        assetPattern: /x86_64-pc-windows-msvc\.zip$/i,
        archive: true,
        fileName: "truehdd.exe",
      }),
    },
    {
      id: "dee",
      name: "DEE (Dolby Encoding Engine)",
      group: "audio",
      purpose: windows
        ? "Private Dolby audio encoders used by deew and dee_shim. No download; choose the folder of your own copy."
        : "For DD+, DD, AAC and Atmos. Choose the folder of your own copy of DEE 6.7 for Linux; the Windows version does not work. FLAC and Copy need no DEE.",
      required: windows,
      link: null,
      parts: [part(deeEncoderPath, ["--version"])],
      version: () => "user copy",
      override: override("dee_ddp_encoder", "DEE folder", "dir", deeChosen || dirOf(deeEncoderDefault), dirOf(deeEncoderDefault)),
    },
    {
      id: "flac",
      name: "flac",
      group: "audio",
      purpose: "Lossless FLAC conversion for 16-bit audio tracks.",
      required: true,
      link: "https://github.com/xiph/flac",
      linkLabel: "GitHub",
      parts: [part(flacPath, ["--version"])],
      version: (text) => firstMatch(joinedText(text), [/flac\s+([0-9.]+)/i]) ?? genericVersion(joinedText(text)),
      override: override("flac", `${exe("flac")} path`, "file", flacPath, flacDefault),
      ...autoUpdate({
        provider: "github",
        repo: "xiph/flac",
        assetPattern: /flac-.*-win\.zip$/i,
        archive: true,
        fileName: "flac.exe",
        pathSuffix: "Win64/flac.exe",
        extraFiles: [
          {
            fileName: "libFLAC.dll",
            pathSuffix: "Win64/libFLAC.dll",
            relativeDestination: "libFLAC.dll",
          },
        ],
      }),
    },
    {
      id: "dovi",
      name: "dovi_tool",
      group: "hdr",
      purpose: "Dolby Vision RPU extraction, injection and metadata inspection.",
      required: false,
      link: "https://github.com/quietvoid/dovi_tool/releases",
      linkLabel: "GitHub",
      parts: [part(doviPath, ["--version"])],
      version: (text) => firstMatch(joinedText(text), [/dovi_tool\s+([^\s]+)/i]) ?? genericVersion(joinedText(text)),
      override: override("dovi_tool", `${exe("dovi_tool")} path`, "file", doviPath, doviDefault),
      ...autoUpdate({
        provider: "github",
        repo: "quietvoid/dovi_tool",
        assetPattern: /dovi_tool-.*-x86_64-pc-windows-msvc\.zip$/i,
        archive: true,
        fileName: "dovi_tool.exe",
      }),
    },
    {
      id: "hdr10plus",
      name: "hdr10plus_tool",
      group: "hdr",
      purpose: "Extracts HDR10+ dynamic metadata from the source for x265.",
      required: false,
      link: "https://github.com/quietvoid/hdr10plus_tool",
      linkLabel: "GitHub",
      parts: [part(hdr10Path, ["--version"])],
      version: (text) => firstMatch(joinedText(text), [/hdr10plus_tool\s+([^\s]+)/i]) ?? genericVersion(joinedText(text)),
      override: override("hdr10plus_tool", `${exe("hdr10plus_tool")} path`, "file", hdr10Path, hdr10Default),
      ...autoUpdate({
        provider: "github",
        repo: "quietvoid/hdr10plus_tool",
        assetPattern: /hdr10plus_tool-.*-x86_64-pc-windows-msvc\.zip$/i,
        archive: true,
        fileName: "hdr10plus_tool.exe",
      }),
    },
    ...(windows
      ? []
      : [
          {
            id: "vsplugins",
            name: "VapourSynth plugins folder",
            group: "filters" as const,
            purpose:
              "Folder for the engine's vsplugins_dir default. Individual plugin paths can still be overridden on their cards.",
            required: false,
            link: null,
            parts: [part(pluginDir, [], "dir")],
            version: () => "folder",
            override: override(
              "vsplugins_dir",
              "VapourSynth plugins folder",
              "dir",
              pluginDir,
              pluginDirDefault,
            ),
          },
        ]),
  ];
}

function comparableVersion(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^vsview\/v?/, "")
    .replace(/^v(?=\d)/, "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .trim();
}

function numericPrefix(value: string): number[] | null {
  const found = /^\d+(?:\.\d+)*(?:\+\d+)*/.exec(value);
  if (!found) return null;
  return found[0].match(/\d+/g)?.map(Number) ?? null;
}

/** True when the installed version is the latest one (or newer). */
export function versionIsCurrent(latest: string, current: string): boolean {
  const left = comparableVersion(latest);
  const right = comparableVersion(current);
  if (!left || !right || !/\d/.test(right)) return false;
  if (right === left) return true;
  const latestParts = numericPrefix(left);
  const currentParts = numericPrefix(right);
  return Boolean(latestParts && currentParts && compareParts(latestParts, currentParts) <= 0);
}

function compareParts(latestParts: number[], currentParts: number[]): number {
  const length = Math.max(latestParts.length, currentParts.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = latestParts[index] ?? 0;
    const rightPart = currentParts[index] ?? 0;
    if (leftPart !== rightPart) return leftPart - rightPart;
  }
  return 0;
}

/** Below zero when `a` is older than `b`. */
export const compareVersions = (a: string, b: string): number =>
  compareParts(numericPrefix(a) ?? [], numericPrefix(b) ?? []);
