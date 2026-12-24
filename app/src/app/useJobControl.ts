import { useCallback, useRef, useState, type RefObject } from "react";
import type { Film } from "../data/types";
import {
  IS_DESKTOP,
  isPidReusedError,
  pauseJob,
  resumeJob,
  stopJob,
  type EngineJob,
} from "../lib/bridge";
import { errorText } from "../lib/errors";
import { isJobPaused, rootJobForFilm } from "../lib/jobs";
import { useShallowStable } from "../lib/useStable";
import type { RunningAction, StopTarget } from "./types";
import type { DialogActions } from "./useAppDialogs";

export interface JobProcess {
  pid: number;
  /** Unix seconds; protects against a PID that now belongs to another process. */
  processStart?: number;
}

const JOB_ENDED = "This job has already ended.";

interface JobControlOptions {
  /** The foreground job, without form saves and queue commands. */
  activeJob: RunningAction | null;
  selectedFilm: Film | undefined;
  jobs: EngineJob[];
  /** The process list tells which jobs are paused (Windows). */
  suspendedKnown: boolean;
  /** The job in the open stop confirmation. */
  stopTarget: StopTarget | null;
  cancelledIds: RefObject<Set<string>>;
  dialog: DialogActions;
  pushToast: (message: string) => void;
  refreshWorkspace: () => Promise<void>;
  /** Re-read only the process list. */
  refreshJobs: () => Promise<void>;
}

export type JobControlController = ReturnType<typeof useJobControl>;

/** Pause, resume and stop. Stopping always goes through a confirmation. */
export function useJobControl({
  activeJob,
  selectedFilm,
  jobs,
  suspendedKnown,
  stopTarget,
  cancelledIds,
  dialog,
  pushToast,
  refreshWorkspace,
  refreshJobs,
}: JobControlOptions) {
  /** Processes this app paused, for those the process list says nothing about. */
  const [pausedHere, setPausedHere] = useState<ReadonlySet<number>>(() => new Set());
  const [pauseBusyPid, setPauseBusyPid] = useState<number | null>(null);
  const pauseBusyRef = useRef<number | null>(null);

  const setPaused = useCallback(
    async ({ pid, processStart }: JobProcess, label: string, pause: boolean) => {
      if (pauseBusyRef.current === pid) return;
      pauseBusyRef.current = pid;
      setPauseBusyPid(pid);
      try {
        await (pause ? pauseJob(pid, processStart) : resumeJob(pid, processStart));
        setPausedHere((current) => {
          const next = new Set(current);
          if (pause) next.add(pid);
          else next.delete(pid);
          return next;
        });
        // The process list is what says "paused", so read it before the button comes back.
        await refreshJobs();
      } catch (caught) {
        if (isPidReusedError(caught)) {
          pushToast(JOB_ENDED);
          void refreshWorkspace();
        } else {
          pushToast(`Could not ${pause ? "pause" : "resume"} ${label}: ${errorText(caught)}`);
        }
      } finally {
        pauseBusyRef.current = null;
        setPauseBusyPid(null);
      }
    },
    [pushToast, refreshJobs, refreshWorkspace],
  );
  const isPaused = useCallback(
    (pid: number) => isJobPaused(jobs, pid, suspendedKnown) ?? pausedHere.has(pid),
    [jobs, pausedHere, suspendedKnown],
  );



  /** The film.py process behind a film's job, whoever started it. */
  const processOf = useCallback(
    (film: Pick<Film, "id" | "path">): JobProcess | null => {
      if (activeJob?.filmId === film.id) {
        return { pid: activeJob.pid, processStart: activeJob.processStart };
      }
      const job = rootJobForFilm(jobs, film.id, film.path);
      return job ? { pid: job.pid, processStart: job.startedAt } : null;
    },
    [activeJob, jobs],
  );
  const selectedJob = useShallowStable(selectedFilm ? processOf(selectedFilm) : null);
  const selectedJobPid = selectedJob?.pid ?? null;

  /** Ask to stop whatever job runs for the selected film. */
  const stopSelectedFilm = useCallback(() => {
    if (!IS_DESKTOP || !selectedFilm?.path) {
      pushToast("Stopping a job is only available in the desktop app.");
      return;
    }
    const own = activeJob?.filmId === selectedFilm.id ? activeJob : null;
    const process = processOf(selectedFilm);
    if (!process) {
      pushToast("Could not find the film.py process for the selected film.");
      return;
    }
    dialog.openStop({
      filmId: selectedFilm.id,
      filmTitle: selectedFilm.title,
      label: own ? own.label : "film.py job",
      ...process,
      actionId: own?.id,
      kind: own ? own.kind : "final",
    });
  }, [activeJob, dialog, processOf, pushToast, selectedFilm]);

  const confirmStop = useCallback(() => {
    dialog.close("stop");
    if (!IS_DESKTOP || !stopTarget) return;
    const { actionId, filmTitle, pid, processStart } = stopTarget;
    if (actionId) cancelledIds.current.add(actionId);
    void stopJob(pid, processStart)
      .then(() => {
        pushToast(`Cancel request sent for “${filmTitle}”.`);
        window.setTimeout(() => void refreshWorkspace(), 800);
      })
      .catch((caught: unknown) => {
        if (actionId) cancelledIds.current.delete(actionId);
        pushToast(
          isPidReusedError(caught) ? JOB_ENDED : `Could not cancel the job: ${errorText(caught)}`,
        );
        void refreshWorkspace();
      });
  }, [cancelledIds, dialog, pushToast, refreshWorkspace, stopTarget]);

  return useShallowStable({
    isPaused,
    pauseBusyPid,
    processOf,
    selectedJob,
    selectedJobPid,
    selectedJobPaused: selectedJobPid !== null && isPaused(selectedJobPid),
    setPaused,
    requestStop: dialog.openStop,
    stopSelectedFilm,
    confirmStop,
  });
}
