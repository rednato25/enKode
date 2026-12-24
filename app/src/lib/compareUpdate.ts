import type { CompareConfig, CompareHistoryEntry } from "../data/types";

export function parseExtraLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export interface CompareFile {
  path: string;
  label: string;
  /** Frames: `+N` skips the first N, `-N` adds N at the start. */
  offset: number;
}

/** `path|Name|+N` as a row; the name and the offset are optional. */
export function parseExtraLine(line: string): CompareFile {
  const [path = "", ...rest] = line.split("|").map((part) => part.trim());
  const offset = extraOffset(line);
  if (offset !== null && rest.length) rest.pop();
  return { path: path.replace(/^"|"$/g, ""), label: rest.join("|"), offset: offset ?? 0 };
}

export function formatExtraLine({ path, label, offset }: CompareFile): string {
  return [path, label.trim(), offset ? `${offset > 0 ? "+" : ""}${offset}` : ""].filter(Boolean).join("|");
}

export interface CompareEditorDraft {
  extrasText: string;
  baked: boolean;
}

/** Initial values when Final opens again after a tab change or page reload. */
export function compareEditorDraft(
  compare?: Pick<CompareConfig, "baked" | "extra"> | null,
): CompareEditorDraft {
  return {
    extrasText: Array.isArray(compare?.extra) ? compare.extra.join("\n") : "",
    baked: Boolean(compare?.baked),
  };
}

/** Changes whenever the generated compare vpy should change. */
export function compareScriptKey(extras: string[], baked: boolean): string {
  return `${baked ? "1" : "0"}\n${extras.map((line) => line.trim()).filter(Boolean).join("\n")}`;
}

/** Offset suffix of a compare extra line, if present (`+N` skips N frames, `-N` pads N). */
export function extraOffset(line: string): number | null {
  const match = line.trim().match(/\|\s*([+-]?\d+)\s*$/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : null;
}

/** Validate the per-film comparison history delivered by `film state --json`. */
export function parseCompareHistory(raw: unknown): CompareHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const history: CompareHistoryEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const value = item as Record<string, unknown>;
    if (!Array.isArray(value.extra)) continue;
    const extra = value.extra.filter(
      (line): line is string => typeof line === "string" && line.trim() !== "",
    );
    if (extra.length === 0 && !value.baked) continue;
    const entry: CompareHistoryEntry = {
      baked: Boolean(value.baked),
      extra,
      labels: value.labels !== false,
    };
    if (typeof value.at === "string" && value.at) entry.at = value.at;
    history.push(entry);
  }
  return history;
}

/** Short label for one stored extra line: `AltGroup · +12` or the file name. */
export function compareExtraSummary(line: string): string {
  const [pathPart, labelPart = "", ...offsetParts] = line.split("|");
  const filename =
    pathPart.trim().replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? pathPart.trim();
  const label = labelPart.trim() || filename || "Extra";
  const offset = offsetParts.join("|").trim();
  return offset ? `${label} · ${offset}` : label;
}

/** Compact timestamp for the history rows; invalid values are shown unchanged. */
export function compareHistoryTime(at?: string): string {
  if (!at) return "";
  const match = at.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  return match ? `${match[1]} ${match[2]}` : at;
}
