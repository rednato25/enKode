import type { EngineJob } from "./bridge";
import { normalizePath } from "./engine";

export function jobsForFilm(
  jobs: EngineJob[],
  folder: string,
  path?: string,
): EngineJob[] {
  const folderLower = folder.toLowerCase();
  const pathLower = normalizePath(path);
  return jobs.filter((job) => {
    if (job.dir) return normalizePath(job.dir) === pathLower;
    if (job.folder) return job.folder.toLowerCase() === folderLower;
    const command = normalizePath(job.cmd);
    return Boolean(pathLower && command.includes(pathLower)) || job.cmd.toLowerCase().includes(folderLower);
  });
}

/** The film.py process of a film, or its encoder when film.py is not in the list. */
export function rootJobForFilm(
  jobs: EngineJob[],
  folder: string,
  path?: string,
): EngineJob | null {
  const matching = jobsForFilm(jobs, folder, path);
  return (
    matching.find((job) => job.kind === "film" && job.action) ??
    matching.find((job) => job.kind === "film") ??
    matching[0] ??
    null
  );
}

/** Null when the process list cannot tell: the job is not listed, or the platform does not report it. */
export function isJobPaused(jobs: EngineJob[], pid: number, suspendedKnown = true): boolean | null {
  const job = jobs.find((item) => item.pid === pid);
  if (!job) return null;
  return job.suspended || (suspendedKnown ? false : null);
}

/** Jobs of the configured engine; a process list without `owned` is trusted as before. */
export function ownedJobs(jobs: EngineJob[]): EngineJob[] {
  return jobs.filter((job) => job.owned !== false);
}
