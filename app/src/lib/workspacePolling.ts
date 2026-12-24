import type { EngineJob, FilmPollStamps } from "./bridge";
import { normalizePath } from "./engine";

/** How often a watched film's full engine state is re-read even when no
 * file changed. Engine state is mostly a function of the folder contents, but
 * a few fields are time-based (for example the "encode may be stale" hint). */
export const SELECTED_STATE_HEARTBEAT_ACTIVE_MS = 300_000;
export const SELECTED_STATE_HEARTBEAT_IDLE_MS = 900_000;

/** What was last read of one film. */
export interface FilmPollMark {
  bundleStamp: string;
  stateStamp: string;
  stateAt: number;
}

export interface FilmPollPlan {
  readBundle: boolean;
  refreshState: boolean;
}

export function jobSignature(jobs: EngineJob[]): string {
  return jobs
    .map((job) => `${job.pid}:${job.kind}:${job.action}:${job.dir}`)
    .sort()
    .join("|");
}

/** Which jobs are paused. Kept apart from jobSignature: a pause needs no full load. */
export function suspendedSignature(jobs: EngineJob[]): string {
  return jobs
    .filter((job) => job.suspended)
    .map((job) => job.pid)
    .sort((a, b) => a - b)
    .join("|");
}

export function pathUnderRoot(path: string, root: string): boolean {
  const normalized = normalizePath(path);
  const base = normalizePath(root);
  if (!normalized || !base) return false;
  return normalized === base || normalized.startsWith(`${base}\\`);
}

/**
 * Keep jobs that belong to the configured work folder. Selftest/encoder children can run
 * outside it and must not lock the app. Jobs without a path (for example the queue runner)
 * are kept until the engine reports an explicit folder outside the work folder.
 */
export function workDirJobs(
  jobs: EngineJob[],
  workDir: string,
  knownFolders: Set<string>,
): EngineJob[] {
  return jobs.filter((job) => {
    if (job.dir) return pathUnderRoot(job.dir, workDir);
    if (job.folder) return knownFolders.has(job.folder.toLowerCase());
    return true;
  });
}

/**
 * Decide what to re-read for a film that is open or has a running job. The cheap Rust metadata stamps
 * replace the fixed 4 s state poll: Python `film state` runs only when the
 * folder's structural files changed (or at a slow heartbeat), while the bundle
 * (which carries live log tails) is re-read only when a file it reads changed.
 */
export function planFilmPoll(
  previous: FilmPollMark | null,
  stamps: FilmPollStamps,
  { active, selected, now }: { active: boolean; selected: boolean; now: number },
): FilmPollPlan {
  // A job that starts triggers a full load, so another film's state is fresh then.
  if (!previous) return { readBundle: true, refreshState: selected };
  const heartbeat = active
    ? SELECTED_STATE_HEARTBEAT_ACTIVE_MS
    : SELECTED_STATE_HEARTBEAT_IDLE_MS;
  return {
    readBundle: previous.bundleStamp !== stamps.bundleStamp,
    refreshState:
      previous.stateStamp !== stamps.stateStamp ||
      now - previous.stateAt >= heartbeat,
  };
}
