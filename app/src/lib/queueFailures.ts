import { normalizePath } from "./engine";
import { formatQueueTestSpec, parseQueueTestSpec, QUEUE_MUX_LABEL, queueItemPath, type QueueTestSpec } from "./queue";

/** `film queue list --json`; only the parts the app uses. */
export interface QueueListPayload {
  failed?: { raw: string; reason: string | null; at: string | null; log: string | null }[];
}

export interface QueueFailure {
  /** The queue entry as it was; tells a failed test from a failed encode. */
  raw: string;
  dir: string;
  folder: string;
  /** "Encode", or the queued tests. */
  label: string;
  reason: string | null;
  at: string | null;
  log: string | null;
}

const MARK = /^#\s*(?:FAILED|ESUAT)\s+(.+)$/;

/** Entries that failed stay in queue.txt as "# FAILED <entry>". */
export function failedQueueEntries(txt: string | null | undefined): string[] {
  const entries = (txt ?? "")
    .split(/\r?\n/)
    .map((line) => MARK.exec(line.trim())?.[1].trim())
    .filter((entry): entry is string => Boolean(entry));
  return [...new Set(entries)];
}

/** The failures of queue.txt, with the reasons the engine recorded when it can list them. */
export function queueFailures(
  txt: string | null | undefined,
  payload: QueueListPayload | null,
): QueueFailure[] {
  const notes = new Map((payload?.failed ?? []).map((item) => [item.raw, item]));
  return failedQueueEntries(txt).map((raw) => {
    const dir = queueItemPath(raw);
    const spec: QueueTestSpec | undefined = parseQueueTestSpec(raw).spec;
    const note = notes.get(raw);
    return {
      raw,
      dir,
      folder: dir.split(/[\\/]/).pop() ?? dir,
      label: spec ? formatQueueTestSpec(spec) : parseQueueTestSpec(raw).mux ? QUEUE_MUX_LABEL : "Encode",
      reason: note?.reason ?? null,
      at: note?.at ?? null,
      log: note?.log || null,
    };
  });
}

export function failureOfFilm(
  failures: readonly QueueFailure[],
  film: { id: string; path?: string },
): QueueFailure | undefined {
  return failures.find(
    (failure) =>
      (film.path && normalizePath(failure.dir) === normalizePath(film.path)) || failure.folder === film.id,
  );
}
