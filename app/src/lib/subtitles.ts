export function hasSdhMarker(name: string): boolean {
  return /\bSDH\b/i.test(name);
}

export function setSdhMarker(name: string, sdh: boolean): string {
  const without = name
    .replace(/\s*\bSDH\b\s*/gi, " ")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([),])/g, "$1")
    .trim();
  if (!sdh) return without;
  return without ? `${without} SDH` : "SDH";
}

export type SubtitleSortDirection = "asc" | "desc";

export interface SubtitleSortEntry {
  name: string;
  lang?: string;
  file?: string;
}

export function isEnglishSubtitle(entry: SubtitleSortEntry): boolean {
  const tag = (entry.lang ?? "").trim().toLowerCase().replace(/_/g, "-");
  const base = tag.split("-", 1)[0];
  if (base === "en" || base === "eng" || tag === "english") return true;
  return /^english\b/i.test(entry.name.trim());
}

export function sortSubtitleOrder(
  entries: readonly SubtitleSortEntry[],
  direction: SubtitleSortDirection = "asc",
): number[] {
  const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
  const order = direction === "asc" ? 1 : -1;
  const value = (entry: SubtitleSortEntry) =>
    entry.name.trim() || entry.lang?.trim() || entry.file?.trim() || "";

  return entries
    .map((_, index) => index)
    .sort((left, right) => {
      const a = entries[left];
      const b = entries[right];
      const english = Number(isEnglishSubtitle(b)) - Number(isEnglishSubtitle(a));
      if (english !== 0) return english;
      const byName = collator.compare(value(a), value(b));
      if (byName !== 0) return byName * order;
      const byLang = collator.compare(a.lang?.trim() ?? "", b.lang?.trim() ?? "");
      if (byLang !== 0) return byLang * order;
      const byFile = collator.compare(a.file?.trim() ?? "", b.file?.trim() ?? "");
      if (byFile !== 0) return byFile * order;
      return left - right;
    });
}

export const SUBTITLE_FILE_SHARE_DEFAULT = 0.6;
export const SUBTITLE_FILE_SHARE_MIN = 0.25;
export const SUBTITLE_FILE_SHARE_MAX = 0.75;

export function clampSubtitleFileShare(value: number): number {
  if (!Number.isFinite(value)) return SUBTITLE_FILE_SHARE_DEFAULT;
  return Math.min(SUBTITLE_FILE_SHARE_MAX, Math.max(SUBTITLE_FILE_SHARE_MIN, value));
}

export function subtitleFlexColumnWidths(
  flexWidth: number,
  share: number,
): { file: number; name: number } {
  const fileShare = clampSubtitleFileShare(share);
  const total = Math.max(0, flexWidth);
  const file = Math.round(total * fileShare * 100) / 100;
  return {
    file,
    name: Math.max(0, Math.round((total - file) * 100) / 100),
  };
}

/** Moves the picked rows one place up or down; a block at the edge stays. */
export function shiftRows(order: readonly number[], picked: ReadonlySet<number>, delta: -1 | 1): number[] {
  const next = [...order];
  const positions = next.map((_, position) => position);
  for (const position of delta < 0 ? positions : positions.reverse()) {
    const target = position + delta;
    if (!picked.has(next[position]) || next[target] === undefined || picked.has(next[target])) continue;
    [next[target], next[position]] = [next[position], next[target]];
  }
  return next;
}

export interface DropTarget {
  /** Track the block lands next to. */
  index: number;
  position: "before" | "after";
}

/** Moves the dragged rows as one block next to the target. */
export function dropRows(order: readonly number[], dragged: ReadonlySet<number>, target: DropTarget): number[] {
  const rest = order.filter((index) => !dragged.has(index));
  const at = rest.indexOf(target.index);
  if (at < 0) return [...order];
  const insertAt = at + (target.position === "after" ? 1 : 0);
  return [...rest.slice(0, insertAt), ...order.filter((index) => dragged.has(index)), ...rest.slice(insertAt)];
}