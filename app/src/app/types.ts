import type { JobCancelTarget } from "../lib/jobCancel";

export type ActionKind = "test" | "encode" | "new" | "final" | "write" | "queue";

/** A film.py process this app started and is waiting for. */
export interface RunningAction {
  id: string;
  filmId: string;
  filmTitle: string;
  kind: ActionKind;
  label: string;
  /** An encode that stops after the video. */
  noMux?: boolean;
  pid: number;
  logPath: string;
  exitPath: string;
  startedAt: number;
  /** Start of the process in unix seconds, for pause, resume and stop. */
  processStart?: number;
}

export interface FailedAction extends RunningAction {
  exitCode: string;
}

/** Where an action runs when it is not the selected film. */
export interface ActionTarget {
  filmId: string;
  filmTitle: string;
  cwd: string;
}

export interface LogDialogState {
  title: string;
  path: string;
  live: boolean;
  startedAt?: number;
}

export type StopTarget = JobCancelTarget & { kind: string };
