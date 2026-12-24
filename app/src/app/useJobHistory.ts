import { useCallback, useEffect, useState } from "react";
import { readActionExit, type EngineJob } from "../lib/bridge";
import {
  jobEntryMatchesActive,
  jobExitPathForLog,
  jobOutcomeFromExit,
  loadJobHistory,
  saveJobHistory,
  type JobHistoryEntry,
  type JobHistoryStatus,
} from "../lib/jobHistory";

const HISTORY_LIMIT = 80;

export type JobHistoryController = ReturnType<typeof useJobHistory>;

/** The persisted job history. */
export function useJobHistory() {
  const [entries, setEntries] = useState<JobHistoryEntry[]>(() => loadJobHistory());

  useEffect(() => {
    saveJobHistory(entries);
  }, [entries]);

  const recordStart = useCallback((entry: JobHistoryEntry) => {
    setEntries((current) =>
      [entry, ...current.filter((existing) => existing.id !== entry.id)].slice(0, HISTORY_LIMIT),
    );
  }, []);

  const recordFinish = useCallback((id: string, status: JobHistoryStatus, exitCode: string) => {
    setEntries((current) =>
      current.map((entry) =>
        entry.id === id ? { ...entry, status, finishedAt: Date.now(), exitCode } : entry,
      ),
    );
  }, []);

  return { entries, setEntries, recordStart, recordFinish };
}

interface SettleOptions {
  history: JobHistoryController;
  /** The first workspace load is in, so `jobs` can be trusted. */
  ready: boolean;
  jobs: EngineJob[];
  runningActionId: string | undefined;
}

/**
 * Settle entries whose end this app did not see (it was closed, or the job was
 * started by an earlier session): read their exit file, or mark them
 * interrupted once no matching process is left.
 */
export function useSettleJobHistory({ history, ready, jobs, runningActionId }: SettleOptions): void {
  const { entries, setEntries } = history;

  useEffect(() => {
    if (!ready) return;
    const pending = entries.filter(
      (entry) =>
        entry.status === "running" ||
        (entry.status === "interrupted" &&
          entry.finishedAt === undefined &&
          entry.exitCode === undefined),
    );
    if (!pending.length) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const updates = new Map<string, Partial<JobHistoryEntry>>();
        for (const entry of pending) {
          let exit: string | null = null;
          try {
            exit = (await readActionExit(jobExitPathForLog(entry.logPath)))?.trim() ?? null;
          } catch {
            // Keep a running entry while its status cannot be read; the next poll retries.
          }
          if (exit !== null) {
            updates.set(entry.id, {
              status: jobOutcomeFromExit(exit),
              exitCode: exit,
              finishedAt: Date.now(),
            });
          } else if (runningActionId !== entry.id && jobEntryMatchesActive(entry, jobs)) {
            if (entry.status === "interrupted") {
              const superseded = entries.some(
                (other) =>
                  other.id !== entry.id &&
                  other.filmId === entry.filmId &&
                  other.kind === entry.kind &&
                  other.startedAt > entry.startedAt,
              );
              if (!superseded) {
                updates.set(entry.id, {
                  status: "running",
                  finishedAt: undefined,
                  exitCode: undefined,
                });
              }
            }
          } else if (entry.status === "running") {
            updates.set(entry.id, { status: "interrupted", finishedAt: Date.now() });
          }
        }
        if (cancelled || updates.size === 0) return;
        setEntries((current) =>
          current.map((entry) => {
            const update = updates.get(entry.id);
            return update ? { ...entry, ...update } : entry;
          }),
        );
      })();
    }, 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [entries, jobs, ready, runningActionId, setEntries]);
}
