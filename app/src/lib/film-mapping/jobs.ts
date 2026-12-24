import type { EngineFilmState, EngineJob, FilmFolder } from "../bridge";
import { normalizePath } from "../engine";
import type { JobPhase } from "./raw";

export function jobMatchesFilm(job: EngineJob, folder: FilmFolder): boolean {
  const folderPath = normalizePath(folder.path);
  if (job.dir) return normalizePath(job.dir) === folderPath;
  if (job.folder) return job.folder.toLowerCase() === folder.folder.toLowerCase();
  const command = normalizePath(job.cmd);
  return command.includes(folderPath) || job.cmd.toLowerCase().includes(folder.folder.toLowerCase());
}

export function phaseFromJob(job: EngineJob): JobPhase | null {
  const action = String(job.action ?? "").toLowerCase();
  if (["encode", "test", "audio", "mux", "cll", "queue"].includes(action)) {
    return action as JobPhase;
  }
  if (!action && (job.kind === "encoder" || job.kind === "vapoursynth")) return "encode";
  return null;
}

export function jobPhaseForFilm(
  jobs: EngineJob[],
  folder: FilmFolder,
  filmState: EngineFilmState,
): JobPhase | null {
  // `job` is the engine's single job for the film; `running` carries the
  // complete list, including auto-chain children (audio/mux). Use the later
  // stage so Audio/Mux don't look pending while the encode runner waits.
  const matching = jobs.filter((job) => jobMatchesFilm(job, folder));
  if (filmState.job && !matching.some((job) => job.pid === filmState.job?.pid)) {
    matching.push(filmState.job);
  }
  const phases = matching
    .map(phaseFromJob)
    .filter((phase): phase is JobPhase => phase !== null);
  for (const phase of ["mux", "audio", "cll", "test", "encode", "queue"] as const) {
    if (phases.includes(phase)) return phase;
  }
  return null;
}

export function phaseLabel(phase: JobPhase): string {
  switch (phase) {
    case "encode":
      return "Encode running";
    case "test":
      return "Tests running";
    case "audio":
      return "Audio running";
    case "mux":
      return "Mux running";
    case "cll":
      return "CLL running";
    case "queue":
      return "Queue running";
  }
}
