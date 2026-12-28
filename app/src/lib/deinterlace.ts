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
}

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

/** Engine arguments: analysis only, or applying the saved answer without measuring again. */
export function deinterlaceArgs(filmDir: string, action: "analyze" | "apply"): string[] {
  return ["deinterlace", action === "analyze" ? "--scan" : "--apply-saved", "--dir", filmDir];
}

/** Local time for the saved measurement, or an empty string for an old/missing timestamp. */
export function interlaceScanTime(scan: InterlaceScan): string {
  if (!scan.at) return "";
  const date = new Date(scan.at);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}
