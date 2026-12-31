import type { CompareConfig, CompareHistoryEntry } from "../data/types";

export function parseExtraLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** From source frame `frame` on, show the picture seen at frame `seen` of the file's tab. */
export interface SyncPoint {
  frame: number;
  seen: number;
  /** Measured by the engine (`@frame==seen`): the frame itself, not one to look near. */
  exact?: true;
}

export interface CompareFile {
  path: string;
  label: string;
  /** Frames: `+N` skips the first N, `-N` adds N at the start. */
  offset: number;
  /** For a release with other cuts; written after the name as `@frame=seen`. */
  points: SyncPoint[];
  /** For a release whose picture lies elsewhere; written after the name as `^x,y` or `^x,y,wider,higher`. */
  place: Place;
}

/** Pixels of the comparison: right, down, wider, higher. */
export type Place = [number, number, number, number];
export const NO_PLACE: Place = [0, 0, 0, 0];

/** "2 px right, 1 px up", empty when the file lies where its size says. */
export function placeText([x, y, wider, higher]: Place): string {
  const part = (value: number, more: string, less: string) => (value ? `${Math.abs(value)} px ${value > 0 ? more : less}` : "");
  return [part(x, "right", "left"), part(y, "down", "up"), part(wider, "wider", "narrower"), part(higher, "higher", "lower")]
    .filter(Boolean)
    .join(", ");
}

/** What the engine takes for a file: a full path, not some word that was typed. */
export const looksLikePath = (text: string) => /[\\/]/.test(text);

/** The answer of `film compare --align` for one file. */
export interface AlignedFile {
  line: string;
  /** Why it could not be aligned; empty when it was. */
  problem: string;
  /** What to know about a file that was aligned. */
  remark?: string;
}

/** Reads the result out of the log of `film compare --align`. */
export function alignedFiles(log: string): AlignedFile[] | null {
  const line = log.split(/\r?\n/).filter((text) => text.startsWith("ALIGNED [")).pop();
  try {
    return line ? (JSON.parse(line.slice(8)) as AlignedFile[]) : null;
  } catch {
    return null;
  }
}

/** Files the engine left out because they are gone. */
export const missingFiles = (log: string): string[] =>
  [...log.matchAll(/^WARNING: not there any more, left out: (.+)$/gm)].map((match) => match[1].trim());

export interface CompareUpdate {
  ok: boolean;
  error?: string;
  aligned?: AlignedFile[];
  missing?: string[];
}

/** Rewrites compare.vpy; `align` measures frames and position first. */
export type UpdateCompare = (extras: string[], baked: boolean, align?: boolean) => Promise<CompareUpdate>;

/** `path|Name @frame=seen|+N` as a row; all but the path are optional. */
export function parseExtraLine(line: string): CompareFile {
  const [path = "", ...rest] = line.split("|").map((part) => part.trim());
  const offset = extraOffset(line);
  if (offset !== null && rest.length) rest.pop();
  const { label, points, place } = splitMoves(rest.join("|"));
  return { path: path.replace(/^"|"$/g, ""), label, offset: offset ?? 0, points, place };
}

const NUMBER = String.raw`[-+]?\d+(?:\.\d+)?`;
const MOVES = new RegExp(String.raw`^(.*?)((?:\s*(?:@\d+==?\d+|\^${NUMBER}(?:,${NUMBER}){1,3}))+)$`);

function splitMoves(text: string): { label: string; points: SyncPoint[]; place: Place } {
  const match = text.match(MOVES);
  if (!match) return { label: text, points: [], place: NO_PLACE };
  const points = [...match[2].matchAll(/@(\d+)=(=?)(\d+)/g)].map((point): SyncPoint => ({
    frame: Number(point[1]),
    seen: Number(point[3]),
    ...(point[2] ? { exact: true } : {}),
  }));
  const [x = 0, y = 0, wider = 0, higher = 0] = (/\^([-+\d.,]+)/.exec(match[2])?.[1] ?? "").split(",").map((part) => Number(part) || 0);
  return { label: match[1].trim(), points, place: [x, y, wider, higher] };
}

export function formatExtraLine({ path, label, offset, points, place }: CompareFile): string {
  const moved = place.some(Boolean) ? `^${(place[2] || place[3] ? place : place.slice(0, 2)).join(",")}` : "";
  const name = [label.trim(), ...points.map(({ frame, seen, exact }) => `@${frame}${exact ? "==" : "="}${seen}`), moved].filter(Boolean).join(" ");
  // A name that is a number needs its offset written, or it would be read as one.
  const written = offset || /^[+-]?\d+$/.test(name) ? `${offset >= 0 ? "+" : ""}${offset}` : "";
  return [path, name, written].filter(Boolean).join("|");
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

/**
 * Offset suffix of a compare extra line, if present (`+N` skips N frames, `-N` pads N).
 * Right after the path only a number with a sign is an offset: `path|1080` is a name, as in compare_tool.py.
 */
export function extraOffset(line: string): number | null {
  const [, ...rest] = line.split("|");
  const last = rest.pop()?.trim() ?? "";
  if (!(rest.length ? /^[+-]?\d+$/ : /^[+-]\d+$/).test(last)) return null;
  const value = Number(last);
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
  const { label, points, place } = splitMoves(labelPart.trim());
  const offset = offsetParts.join("|").trim().replace(/^[+-]?0+$/, "");
  const synced = points.length ? `${points.length} sync ${points.length === 1 ? "point" : "points"}` : "";
  return [label || filename || "Extra", offset, synced, placeText(place)].filter(Boolean).join(" · ");
}

/** Compact timestamp for the history rows; invalid values are shown unchanged. */
export function compareHistoryTime(at?: string): string {
  if (!at) return "";
  const match = at.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  return match ? `${match[1]} ${match[2]}` : at;
}
