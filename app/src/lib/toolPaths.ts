import type { BridgeSettings } from "./settings";

export type ToolPathOverrides = Record<string, string>;
export type ToolVersionMap = Record<string, string>;

const PATHS_KEY = "enkode.toolPaths.v1";
const VERSIONS_KEY = "enkode.toolVersions.v1";

export function loadToolPathOverrides(): ToolPathOverrides {
  try {
    const raw = window.localStorage.getItem(PATHS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const result: ToolPathOverrides = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim()) result[key] = value.trim();
    }
    return result;
  } catch {
    return {};
  }
}

export function saveToolPathOverrides(overrides: ToolPathOverrides): void {
  try {
    const cleaned: ToolPathOverrides = {};
    for (const [key, value] of Object.entries(overrides)) {
      if (value.trim()) cleaned[key] = value.trim();
    }
    window.localStorage.setItem(PATHS_KEY, JSON.stringify(cleaned));
  } catch {
    // Best effort; tool_paths.json next to film.py remains the source for the engine.
  }
}

/**
 * Builds the JSON written next to film.py. The engine reads these keys as path overrides:
 * tools_dir, work_dir, vsview, python, ffmpeg_bin, mkvtoolnix_bin, x264, x265, vspipe, vspy,
 * vsscript, vsplugins_dir, bestsource, placebo, vs_nlq, felbaker, dovi_tool, hdr10plus_tool,
 * deew, dee_shim, dee_ddp_encoder, flac.
 */
export function buildToolPathsPayload(
  settings: BridgeSettings,
  overrides: ToolPathOverrides,
): string {
  const data: Record<string, string> = {};
  const add = (key: string, value: string | undefined) => {
    const trimmed = (value ?? "").trim();
    if (trimmed) data[key] = trimmed;
  };
  add("tools_dir", settings.toolsDir);
  add("work_dir", settings.workDir);
  add("vsview", settings.vsview);
  add("python", settings.python);
  for (const [key, value] of Object.entries(overrides)) add(key, value);
  return JSON.stringify(data, null, 2);
}

export function loadToolVersions(): ToolVersionMap {
  try {
    const raw = window.localStorage.getItem(VERSIONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const result: ToolVersionMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim()) result[key] = value.trim();
    }
    return result;
  } catch {
    return {};
  }
}

export function saveToolVersions(versions: ToolVersionMap): void {
  try {
    window.localStorage.setItem(VERSIONS_KEY, JSON.stringify(versions));
  } catch {
    // Best effort only.
  }
}
