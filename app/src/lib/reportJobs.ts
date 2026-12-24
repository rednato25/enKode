import type { ReportJob } from "../components/ReportDialog";
import type { Film } from "../data/types";
import type { FailedAction } from "../app/types";
import type { JobHistoryEntry } from "./jobHistory";
import { resolveQueueFilm } from "./queue";
import type { QueueFailure } from "./queueFailures";
import { filmLabel } from "./series";
import { formatClock } from "./units";

const MAX_JOBS = 12;

export const queueJobId = (failure: QueueFailure) => `queue:${failure.raw}`;

/** What a report can be about: failures of the queue, the last failed job, and those in the history. */
export function reportJobs(
  failed: FailedAction | null,
  failures: readonly QueueFailure[],
  history: readonly JobHistoryEntry[],
  films: Film[],
): ReportJob[] {
  const when = (at: number) => formatClock(new Date(at), new Date());
  const queue = failures.map((failure): ReportJob => {
    const film = resolveQueueFilm(failure.raw, films);
    return {
      id: queueJobId(failure),
      title: `${failure.label}: ${film ? filmLabel(film) : failure.folder} (queue)`,
      label: failure.label,
      reason: failure.reason,
      logPath: failure.log,
      filmId: film?.id,
    };
  });
  const own = failed
    ? [
        {
          id: failed.id,
          title: `${failed.label}: ${failed.filmTitle}, ${when(failed.startedAt)}`,
          label: failed.label,
          exitCode: failed.exitCode,
          logPath: failed.logPath,
          filmId: failed.filmId,
        },
      ]
    : [];
  const past = history
    .filter((entry) => entry.status === "failed" && entry.id !== failed?.id)
    .sort((left, right) => right.startedAt - left.startedAt)
    .map(
      (entry): ReportJob => ({
        id: entry.id,
        title: `${entry.label}: ${entry.filmTitle}, ${when(entry.startedAt)}`,
        label: entry.label,
        exitCode: entry.exitCode,
        logPath: entry.logPath,
        filmId: entry.filmId,
      }),
    );
  return [...own, ...queue, ...past].slice(0, MAX_JOBS);
}
