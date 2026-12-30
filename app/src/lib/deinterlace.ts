import type { Film } from "../data/types";
import { parseFps } from "./chapters";

/** Deinterlace settings and the saved field analysis, as film.json stores them. */
export interface DeinterlaceSetting {
  method: string;
  tff: boolean;
  preset?: string;
  fpsdivisor?: number;
  decimate?: boolean;
}

export interface InterlaceScan {
  at?: string;
  text: string;
  sure: boolean;
  recommended: DeinterlaceSetting | null;
  scenes?: number;
}

/** The optional thorough analysis: three times the normal sample, about half a minute on a feature. */
export const THOROUGH_SCENES = 120;

/** Read the setting written by the engine; older files may still have only the method string. */
export function parseDeinterlace(value: unknown): DeinterlaceSetting | null {
  if (typeof value === "string" && value.trim()) return { method: value.trim().toLowerCase(), tff: true };
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const method = typeof raw.method === "string" ? raw.method.trim().toLowerCase() : "";
  if (!method) return null;
  const setting: DeinterlaceSetting = { method, tff: raw.tff !== false };
  if (typeof raw.preset === "string") setting.preset = raw.preset;
  if (Number.isFinite(raw.fpsdivisor)) setting.fpsdivisor = Number(raw.fpsdivisor);
  if (typeof raw.decimate === "boolean") setting.decimate = raw.decimate;
  return setting;
}

/** Read the recommendation saved by `film deinterlace --scan`. */
export function parseInterlaceScan(value: unknown): InterlaceScan | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.text !== "string") return null;
  return {
    ...(typeof raw.at === "string" ? { at: raw.at } : {}),
    text: raw.text,
    sure: Boolean(raw.sure),
    recommended: parseDeinterlace(raw.recommended),
    ...(Number.isFinite(raw.scenes) && Number(raw.scenes) > 0 ? { scenes: Number(raw.scenes) } : {}),
  };
}

/** The setting as a short description, with the defaults the engine applies when they are omitted. */
export function deinterlaceSummary(setting: DeinterlaceSetting | null | undefined): string {
  if (!setting) return "None";
  const parts = [setting.method.toUpperCase(), setting.tff ? "TFF" : "BFF"];
  if (setting.method === "qtgmc") {
    parts.push(setting.preset || "Slower", `FPSDivisor ${setting.fpsdivisor ?? 2}`);
  } else if (setting.method === "tivtc") {
    parts.push(setting.decimate === false ? "no decimation" : "decimate");
  }
  return parts.join(" · ");
}

function sameSetting(a: DeinterlaceSetting | null, b: DeinterlaceSetting | null): boolean {
  if (!a || !b) return !a && !b;
  if (a.method !== b.method || a.tff !== b.tff) return false;
  if (a.method === "qtgmc") {
    return (a.preset || "Slower") === (b.preset || "Slower") && (a.fpsdivisor ?? 2) === (b.fpsdivisor ?? 2);
  }
  if (a.method === "tivtc") return (a.decimate !== false) === (b.decimate !== false);
  return true;
}

/** What applying the saved recommendation would change, if anything. */
export function deinterlaceChange(
  scan: InterlaceScan | null | undefined,
  current: DeinterlaceSetting | null | undefined,
): "none" | "same" | "apply" | "remove" {
  if (!scan) return "none";
  if (!scan.recommended) {
    if (!scan.sure) return "none";
    return current ? "remove" : "same";
  }
  return sameSetting(scan.recommended, current ?? null) ? "same" : "apply";
}

/**
 * can_be_interlaced in engine/interlace.py, from what film.json keeps: 25 and
 * 29.97 fps up to 1080 lines, not HDR. Film at 24 fps and UHD are progressive.
 */
export function canBeInterlaced(film: Pick<Film, "sourceInfo" | "hasHdr">): boolean {
  const fps = parseFps(film.sourceInfo?.fps);
  // An unknown rate is not a promise.
  if (fps === null) return !film.hasHdr;
  return fps > 24.5 && fps < 31 && (film.sourceInfo?.height ?? 0) <= 1088 && !film.hasHdr;
}

export type FieldState = "progressive" | "unknown" | "decide";

/** What the Video page says about the fields: nothing to do, not analyzed yet, or something to look at. */
export function fieldState(film: Pick<Film, "videoConfig" | "sourceInfo" | "hasHdr">): FieldState {
  const { deinterlace: setting, interlaceScan: scan } = film.videoConfig ?? {};
  if (setting) return "decide";
  if (scan) return scan.sure && !scan.recommended ? "progressive" : "decide";
  return canBeInterlaced(film) ? "unknown" : "progressive";
}

/** Engine arguments: normal or thorough analysis, or applying the saved answer without measuring again. */
export function deinterlaceArgs(filmDir: string, action: "analyze" | "thorough" | "apply"): string[] {
  if (action === "apply") return ["deinterlace", "--apply-saved", "--dir", filmDir];
  return [
    "deinterlace",
    "--scan",
    ...(action === "thorough" ? ["--scenes", String(THOROUGH_SCENES)] : []),
    "--dir",
    filmDir,
  ];
}

/** Local time for the saved measurement, or an empty string for an old/missing timestamp. */
export function interlaceScanTime(scan: InterlaceScan): string {
  if (!scan.at) return "";
  const date = new Date(scan.at);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

/**
 * Frame rate of the encode divided by that of the source; the same rule as
 * fps_ratio in engine/config.py. Only deinterlacing changes the rate, and it
 * is not applied to a baked Dolby Vision source.
 */
export function fpsRatio(film: Pick<Film, "codec" | "videoConfig">): number {
  const setting = film.videoConfig?.deinterlace;
  if (!setting || (film.videoConfig?.bake && film.codec === "x265")) return 1;
  if (setting.method === "tivtc") return setting.decimate === false ? 1 : 4 / 5;
  if (setting.method === "qtgmc") return 2 / (setting.fpsdivisor || 2);
  return 1;
}

/** Frame rate and frame count of the encoded video; film.json has those of the source. */
export function outputVideo(film: Pick<Film, "codec" | "videoConfig" | "sourceInfo">): { fps: number | null; frames: number | undefined } {
  const ratio = fpsRatio(film);
  const fps = parseFps(film.sourceInfo?.fps);
  const frames = film.sourceInfo?.frames;
  return {
    fps: fps === null ? null : fps * ratio,
    frames: frames && frames > 0 ? Math.floor(frames * ratio + 1e-6) : undefined,
  };
}