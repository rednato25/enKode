/** Pure helpers for the film-free Source Compare dialog. */

export interface SourceCompareRow {
  /** Case-insensitive path; rows are unique by file. */
  id: string;
  path: string;
  label: string;
  offset: string;
}

export interface SourceCompareDraft {
  rows: SourceCompareRow[];
  burnLabels: boolean;
  tonemap: boolean;
  interleave: boolean;
  crop: string;
}

export const SOURCE_VIDEO_EXTENSIONS = [
  "mkv",
  "mp4",
  "m2ts",
  "ts",
  "mov",
  "webm",
  "m4v",
  "avi",
];

export function isSourceVideo(path: string): boolean {
  const match = /\.([^./\\]+)$/.exec(path);
  return Boolean(match && SOURCE_VIDEO_EXTENSIONS.includes(match[1].toLowerCase()));
}

/** A readable default tab label: the file name without its extension. */
export function sourceCompareLabel(path: string): string {
  const filename = path.split(/[\\/]/).pop() ?? path;
  const stem = filename.replace(/\.[^.]+$/, "");
  return stem.trim() || filename.trim() || "Source";
}

export function makeSourceCompareRow(path: string): SourceCompareRow {
  return { id: path.toLowerCase(), path, label: sourceCompareLabel(path), offset: "" };
}

export function emptySourceCompareDraft(): SourceCompareDraft {
  return { rows: [], burnLabels: true, tonemap: true, interleave: false, crop: "" };
}

/** Restores the last started comparison from localStorage without trusting its shape. */
export function parseSourceCompareDraft(value: unknown): SourceCompareDraft | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (!Array.isArray(candidate.rows)) return null;
  const rows: SourceCompareRow[] = [];
  const seen = new Set<string>();
  for (const item of candidate.rows) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.path !== "string" || !isSourceVideo(row.path)) continue;
    const id = row.path.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    rows.push({
      id,
      path: row.path,
      label: typeof row.label === "string" ? row.label : sourceCompareLabel(row.path),
      offset: typeof row.offset === "string" ? row.offset : "",
    });
  }
  if (rows.length === 0) return null;
  return {
    rows,
    burnLabels: typeof candidate.burnLabels === "boolean" ? candidate.burnLabels : true,
    tonemap: typeof candidate.tonemap === "boolean" ? candidate.tonemap : true,
    interleave: typeof candidate.interleave === "boolean" ? candidate.interleave : false,
    crop: typeof candidate.crop === "string" ? candidate.crop : "",
  };
}

/** Empty means aligned at frame 0. Returns null for anything except a whole number. */
export function parseSourceOffset(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return 0;
  if (!/^[+-]?\d+$/.test(trimmed)) return null;
  const offset = Number(trimmed);
  return Number.isSafeInteger(offset) && Math.abs(offset) <= 1_000_000 ? offset : null;
}

/** compare-tool.ps1 order: top,bottom,left,right. Empty means no crop. */
export function normalizeSourceCrop(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return "0,0,0,0";
  const parts = trimmed.split(",").map((part) => part.trim());
  if (parts.length !== 4 || parts.some((part) => !/^\d+$/.test(part))) return null;
  const numbers = parts.map(Number);
  if (numbers.some((part) => part > 100_000)) return null;
  return numbers.join(",");
}

export function sourceCompareProblem(
  rows: Pick<SourceCompareRow, "label" | "offset">[],
  crop: string,
): string | null {
  if (rows.length < 2) return "Choose at least two videos.";
  for (const row of rows) {
    const label = row.label.trim();
    if (!label) return "Give every video a label.";
    if (/[|\r\n]/.test(label)) return "Labels cannot contain | or line breaks.";
    if (parseSourceOffset(row.offset) === null) return "Frame offsets must be whole numbers.";
  }
  if (normalizeSourceCrop(crop) === null) {
    return "Crop needs four numbers: top, bottom, left, right.";
  }
  return null;
}

/** A short, readable tail of compare-tool.ps1 output for the dialog error state. */
export function sourceCompareFailure(
  stdout: string,
  stderr: string,
  code: number | null | undefined,
): string {
  const lines = [stdout.trim(), stderr.trim()]
    .filter(Boolean)
    .join("\n")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length) return lines.slice(-10).join("\n");
  return `compare-tool.ps1 exited with code ${code ?? "unknown"}.`;
}
