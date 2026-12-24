import type { Film } from "../data/types";
import type { FolderSizes } from "./bridge";
import { formatSize } from "./units";

/** What `film cleanup` can delete; anything else in a film folder is never offered. */
export type CleanupKind = "video" | "test" | "old";

export interface CleanupItem {
  path: string;
  size: number;
  kind: CleanupKind;
  /** Milliseconds. The engine deletes the file only while size and time still match. */
  mtime: number;
}

/** One film of `film cleanup --json`. */
export interface CleanupPlan {
  dir: string;
  folder: string;
  eligible: boolean;
  reason: string;
  final: { path: string; size: number } | null;
  items: CleanupItem[];
  total: number;
}

export interface CleanupResult {
  dir: string;
  folder: string;
  results: { path: string; size: number; status: "deleted" | "recycled" | "skipped" | "failed"; reason: string }[];
  freed: number;
}

export const CLEANUP_KINDS: { kind: CleanupKind; label: string; hint: string }[] = [
  {
    kind: "video",
    label: "Video files of the encode",
    hint: "The raw encode and the Dolby Vision layers. The final MKV holds the same video, so mux still works.",
  },
  { kind: "test", label: "Test samples", hint: "The encoded samples. The results table and the logs stay." },
  { kind: "old", label: "Old encodes", hint: "Video files in the old_ folders, from encodes you replaced." },
];

export interface StorageRow {
  film: Film;
  dir: string;
  /** null while the folder is being measured. */
  sizes: FolderSizes | null;
  /** null while it is unknown whether anything can go. */
  plan: CleanupPlan | null;
}

const mib = (bytes: number) => bytes / 1024 ** 2;
export const formatBytes = (bytes: number) => (bytes ? formatSize(mib(bytes)) : "—");

export const sumSizes = (items: readonly { size: number }[]) => items.reduce((sum, item) => sum + item.size, 0);

/** Most to free first, then the largest folders. */
export function sortStorage(rows: readonly StorageRow[]): StorageRow[] {
  return [...rows].sort(
    (left, right) =>
      (right.plan?.total ?? 0) - (left.plan?.total ?? 0) ||
      (right.sizes?.totalBytes ?? 0) - (left.sizes?.totalBytes ?? 0) ||
      left.film.title.localeCompare(right.film.title),
  );
}

/** The plan cut down to the ticked films and kinds: exactly what will be deleted. */
export function chosenCleanup(
  rows: readonly StorageRow[],
  films: ReadonlySet<string>,
  kinds: ReadonlySet<CleanupKind>,
): CleanupPlan[] {
  return rows.flatMap(({ dir, plan }) => {
    if (!plan?.eligible || !films.has(dir)) return [];
    const items = plan.items.filter((item) => kinds.has(item.kind));
    return items.length ? [{ ...plan, items, total: sumSizes(items) }] : [];
  });
}

/** "45.2 GB from 3 films" */
export function cleanupSummary(chosen: readonly CleanupPlan[]): string {
  const total = chosen.reduce((sum, plan) => sum + plan.total, 0);
  return `${formatBytes(total)} from ${chosen.length} film${chosen.length === 1 ? "" : "s"}`;
}

/** The engine writes its reasons as notes: one sentence for the row. */
export function cleanupReason(plan: CleanupPlan): string {
  if (plan.eligible) return plan.items.length ? "" : "Nothing left to delete.";
  const text = plan.reason.replace(/: run film mux$/, ". Run mux again").replace(/: run film verify$/, ". Verify it on the Final tab");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}
