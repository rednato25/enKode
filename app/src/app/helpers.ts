import type { EngineJob } from "../lib/bridge";

export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** Folder-safe film part of an action id; the id names the log and exit files. */
export function safeActionName(filmId: string): string {
  return filmId.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 48);
}

export function jobSummary(job: EngineJob): string {
  const action = job.action || job.kind || "job";
  return job.folder ? `${action} for ${job.folder}` : action;
}
