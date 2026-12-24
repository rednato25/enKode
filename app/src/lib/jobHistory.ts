export type JobHistoryStatus = "running" | "done" | "failed" | "interrupted" | "cancelled";

export interface JobHistoryEntry {
  id: string;
  filmId: string;
  filmTitle: string;
  label: string;
  kind: string;
  status: JobHistoryStatus;
  startedAt: number;
  finishedAt?: number;
  exitCode?: string;
  logPath: string;
}

const STORAGE_KEY = "enkode.jobHistory.v1";
const MAX_ENTRIES = 80;

export function loadJobHistory(): JobHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const entries: JobHistoryEntry[] = [];
    for (const value of parsed) {
      if (!value || typeof value !== "object") continue;
      const entry = value as Partial<JobHistoryEntry>;
      if (
        typeof entry.id !== "string" ||
        typeof entry.filmId !== "string" ||
        typeof entry.filmTitle !== "string" ||
        typeof entry.label !== "string" ||
        typeof entry.startedAt !== "number" ||
        typeof entry.logPath !== "string"
      ) {
        continue;
      }
      entries.push({
        id: entry.id,
        filmId: entry.filmId,
        filmTitle: entry.filmTitle,
        label: entry.label,
        kind: typeof entry.kind === "string" ? entry.kind : "",
        status:
          entry.status === "running" ||
          entry.status === "done" ||
          entry.status === "failed" ||
          entry.status === "interrupted" ||
          entry.status === "cancelled"
            ? entry.status
            : "interrupted",
        startedAt: entry.startedAt,
        finishedAt: typeof entry.finishedAt === "number" ? entry.finishedAt : undefined,
        exitCode: typeof entry.exitCode === "string" ? entry.exitCode : undefined,
        logPath: entry.logPath,
      });
    }
    entries.sort((left, right) => right.startedAt - left.startedAt);
    return entries.slice(0, MAX_ENTRIES);
  } catch {
    return [];
  }
}

export function saveJobHistory(entries: JobHistoryEntry[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_ENTRIES)));
  } catch {
    // Best effort; the current-session list still works.
  }
}

/** start_film_action writes `<actionId>.log` and the matching `.exit` beside it. */
export function jobExitPathForLog(logPath: string): string {
  return logPath.replace(/\.log$/i, ".exit");
}

/**
 * A persisted "running" entry can belong to another open enKode instance.
 * Keep it running while a real film.py job for the same folder/action exists.
 */
export function jobEntryMatchesActive(
  entry: Pick<JobHistoryEntry, "kind" | "filmId">,
  jobs: { kind: string; action: string; folder: string }[],
): boolean {
  const kind = entry.kind.toLowerCase();
  const filmId = entry.filmId.toLowerCase();
  return jobs.some((job) => {
    if (job.kind !== "film") return false;
    if (job.folder.toLowerCase() !== filmId) return false;
    if (kind === "test" || kind === "encode" || kind === "queue") {
      return job.action.toLowerCase() === kind;
    }
    return true;
  });
}

export function jobOutcomeFromExit(exitCode: string): "done" | "failed" {
  return exitCode.trim() === "0" ? "done" : "failed";
}
