import type { Film } from "../data/types";
import type { EngineJob } from "../lib/bridge";
import { jobSummary } from "./helpers";
import type { RunningAction } from "./types";

export interface BusyState {
  /** Any job at all, started here or elsewhere. */
  jobsRunning: boolean;
  /** jobsRunning, in the desktop app only: demo mode never blocks. */
  globalBusy: boolean;
  /** The selected film has a job of its own. */
  filmBusy: boolean;
  /** The forms of the selected film are locked. */
  editBusy: boolean;
  /** Only jobs of other films are in the way: this one can wait in the queue. */
  canQueue: boolean;
  /** Why a new job cannot start now. */
  blockedReason: string | undefined;
}

export function busyState(input: {
  desktop: boolean;
  engineReady: boolean;
  runningAction: RunningAction | null;
  /** Everything this app waits for, form saves included. */
  running?: RunningAction[];
  jobs: EngineJob[];
  selectedFilm: Film | undefined;
}): BusyState {
  const { desktop, engineReady, runningAction, running = [], jobs, selectedFilm } = input;
  const saving = running.find(
    (action) => action !== runningAction && action.filmId === selectedFilm?.id,
  );
  const jobsRunning = Boolean(runningAction) || jobs.length > 0;
  const globalBusy = desktop && jobsRunning;
  const filmBusy =
    Boolean(selectedFilm?.jobPhase) ||
    Boolean(saving) ||
    (runningAction !== null && runningAction.filmId === selectedFilm?.id);
  return {
    jobsRunning,
    globalBusy,
    filmBusy,
    editBusy: filmBusy || !engineReady,
    canQueue: engineReady && jobsRunning && !filmBusy,
    blockedReason: !engineReady
      ? "Engine not ready."
      : saving
        ? `${saving.label}: still being written.`
        : runningAction
          ? `Another job is running: ${runningAction.label} for ${runningAction.filmTitle}.`
          : jobs.length
            ? `Another job is running: ${jobSummary(jobs[0])}.`
            : undefined,
  };
}
