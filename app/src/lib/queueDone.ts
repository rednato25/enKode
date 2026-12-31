import type { Film } from "../data/types";
import { parseQueueItems, parseQueueTestSpec, queueItemPath, resolveQueueFilm } from "./queue";

export interface QueueDone {
  /** The line of the queue log, which tells one run from the next. */
  line: string;
  film: Film | undefined;
  folder: string;
  kind: "tests" | "comparison" | "release";
}

const DONE = /^\[[^\]]+\]\s+(.+): DONE in [\d.]+ min\s*$/;

export const doneLines = (log: string | null | undefined): string[] =>
  (log ?? "").split(/\r?\n/).filter((line) => DONE.test(line));

/** What the queue finished in these lines. `before` is queue.txt from when the entries were still in it. */
export function queueDone(lines: readonly string[], before: string | null | undefined, films: Film[]): QueueDone[] {
  const entries = parseQueueItems(before);
  return lines.flatMap((line) => {
    const folder = DONE.exec(line)?.[1].trim();
    if (!folder) return [];
    const at = entries.findIndex((raw) => queueItemPath(raw).split(/[\\/]/).pop() === folder);
    const raw = at < 0 ? undefined : entries.splice(at, 1)[0];
    if (!raw) return [];
    const { spec } = parseQueueTestSpec(raw);
    return [{ line, folder, film: resolveQueueFilm(raw, films), kind: !spec ? "release" : spec.quick ? "comparison" : "tests" }];
  });
}

export const DONE_TEXT: Record<QueueDone["kind"], { title: string; body: string; action: string; tab: "tests" | "final" }> = {
  tests: { title: "tests done", body: "Choose the CRF.", action: "Open tests", tab: "tests" },
  comparison: { title: "comparison done", body: "See what the settings do.", action: "Open tests", tab: "tests" },
  release: { title: "ready", body: "The final MKV is written and passed the checks.", action: "Open release page", tab: "final" },
};
