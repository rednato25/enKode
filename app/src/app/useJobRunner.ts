import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import type { PushToast } from "../components/Toast";
import type { Film } from "../data/types";
import { loadTestLogs, saveTestLogs, type TestLogEntry } from "../lib/actionLogs";
import { IS_DESKTOP, notifyJob, readActionExit, startFilmAction } from "../lib/bridge";
import { ENGINE_LEGACY_WARNING } from "../lib/engine";
import { errorText } from "../lib/errors";
import { isAnyModalOpen } from "../lib/modalStack";
import type { BridgeSettings } from "../lib/settings";
import type { BusyState } from "./busyState";
import { finalNeedsReview } from "./failureRecovery";
import { safeActionName, wait } from "./helpers";
import type { ActionKind, ActionTarget, FailedAction, RunningAction } from "./types";
import type { DialogActions } from "./useAppDialogs";
import type { JobHistoryController } from "./useJobHistory";

/** How long `waitForExit` waits for a form save. */
const WAIT_FOR_EXIT_MS = 60_000;

/** Form saves and queue commands: too short for the job bar and the history. */
export function isShortAction(kind: ActionKind): boolean {
  return kind === "write" || kind === "queue";
}

/** What may run at the same time: one job, one film creation, and one save per film. */
export function laneOf(kind: ActionKind, filmId: string): string {
  if (kind === "new") return "new";
  return isShortAction(kind) ? `write:${filmId}` : "job";
}

export interface JobSlots {
  /** Every film.py process this app waits for, oldest first. */
  running: RunningAction[];
  setRunning: Dispatch<SetStateAction<RunningAction[]>>;
  /** The one long job (test, encode, audio, mux, ...). */
  runningAction: RunningAction | null;
  /** `film new`, which may run beside the job. */
  creating: RunningAction | null;
  /** Lanes in use, including processes that are still starting. */
  takenLanes: RefObject<Set<string>>;
  failedAction: FailedAction | null;
  setFailedAction: Dispatch<SetStateAction<FailedAction | null>>;
  /** Ids the user cancelled, so their non-zero exit is not reported as a failure. */
  cancelledIds: RefObject<Set<string>>;
}

/**
 * The job state other hooks need before the runner exists (the workspace marks
 * the film under test, for example).
 */
export function useJobSlots(): JobSlots {
  const [running, setRunning] = useState<RunningAction[]>([]);
  const takenLanes = useRef<Set<string>>(new Set());
  const inLane = (lane: string) =>
    running.find((action) => laneOf(action.kind, action.filmId) === lane) ?? null;
  const [failedAction, setFailedAction] = useState<FailedAction | null>(null);
  const cancelledIds = useRef<Set<string>>(new Set());
  return {
    running,
    setRunning,
    runningAction: inLane("job"),
    creating: inLane("new"),
    takenLanes,
    failedAction,
    setFailedAction,
    cancelledIds,
  };
}

export interface ActionResult {
  exit: string;
  ok: boolean;
  /** `film new` finished, but some files failed. */
  partial: boolean;
  /** ok or partial */
  accepted: boolean;
  cancelled: boolean;
}

/** Its success means a checked final MKV. */
const writesFinal = (action: RunningAction) => action.label === "Run mux" || (action.label === "Start encode" && !action.noMux);

export interface StartOptions {
  /** Open the live log. */
  log?: boolean;
  /** Defaults to the selected film. */
  target?: ActionTarget;
  /** Resolve with the outcome instead of as soon as the process starts. */
  waitForExit?: boolean;
}

export type StartAction = (
  label: string,
  kind: ActionKind,
  args: string[],
  options?: StartOptions,
) => Promise<boolean>;

interface JobRunnerOptions {
  slots: JobSlots;
  busy: BusyState;
  engineReady: boolean;
  /** The engine creates films at low priority, beside a running job. */
  createBesideJobs: boolean;
  selectedFilm: Film | undefined;
  paths: BridgeSettings;
  history: JobHistoryController;
  dialog: DialogActions;
  pushToast: PushToast;
  refreshWorkspace: () => Promise<void>;
  /** Opens the release page of a film. */
  openRelease: (filmId: string) => void;
  /** Must keep its identity: a new one restarts the exit poll. */
  onSettled: (action: RunningAction, result: ActionResult) => void;
}

/** Starts film.py actions and follows each one to its exit code. */
export function useJobRunner({
  slots,
  busy,
  engineReady,
  createBesideJobs,
  selectedFilm,
  paths,
  history,
  dialog,
  pushToast,
  refreshWorkspace,
  openRelease,
  onSettled,
}: JobRunnerOptions) {
  const { running, setRunning, takenLanes, setFailedAction, cancelledIds } = slots;
  const reported = useRef<Set<string>>(new Set());
  const selectedFilmId = useRef(selectedFilm?.id);
  selectedFilmId.current = selectedFilm?.id;
  const { recordStart, recordFinish } = history;
  const { globalBusy, filmBusy, blockedReason } = busy;
  const [testLogs, setTestLogs] = useState<Record<string, TestLogEntry>>(() => loadTestLogs());

  useEffect(() => {
    saveTestLogs(testLogs);
  }, [testLogs]);

  useEffect(() => {
    if (!running.length) return;
    let cancelled = false;

    const poll = async (action: RunningAction) => {
      let exit: string | null = null;
      try {
        exit = (await readActionExit(action.exitPath))?.trim() ?? null;
      } catch {
        return;
      }
      // Two polls can overlap: the first one that sees the exit reports it.
      if (cancelled || exit === null || reported.current.has(action.id)) return;
      reported.current.add(action.id);
      takenLanes.current.delete(laneOf(action.kind, action.filmId));
      setRunning((current) => current.filter((item) => item.id !== action.id));
      const ok = exit === "0";
      const partial = action.kind === "new" && exit === "2";
      const accepted = ok || partial;
      const wasCancelled = cancelledIds.current.delete(action.id);
      const outcome = accepted ? "done" : wasCancelled ? "cancelled" : "failed";
      const isJob = !isShortAction(action.kind);
      const review = finalNeedsReview({ label: action.label, exitCode: exit });
      if (isJob) {
        recordFinish(action.id, outcome, exit);
        if (outcome === "failed") setFailedAction({ ...action, exitCode: exit });
      }
      const released = ok && writesFinal(action);
      pushToast(
        released
          ? `${action.filmTitle}: the final MKV is written and passed the checks.`
          : partial
          ? `${action.label}: finished with some files failed. Check the log.`
          : review
            ? `${action.filmTitle}: the final MKV is written, but the checks found errors.`
          : outcome === "failed"
            ? `${action.label}: failed (code ${exit}).`
            : `${action.label}: ${outcome}.`,
        released || review ? { label: "Open release page", run: () => openRelease(action.filmId) } : undefined,
      );
      if (paths.notifications && isJob) {
        const detail = partial
          ? "some files failed, check the log"
          : review
            ? "the final MKV is written, but the checks found errors"
          : outcome === "failed"
            ? `code ${exit}`
            : outcome;
        void notifyJob({
          title: `${action.filmTitle}: ${review ? "check the final" : outcome}`,
          body: `${action.label}: ${detail}`,
          filmId: action.filmId,
          filmTitle: action.filmTitle,
          label: action.label,
          logPath: action.logPath,
          ok: accepted,
        }).catch((caught: unknown) => {
          console.error("Job notification failed", caught);
        });
      }
      void refreshWorkspace();
      window.setTimeout(() => void refreshWorkspace(), 700);
      const failedTitle = review ? `${action.label}: the checks found errors` : `${action.label}: failed (code ${exit})`;
      dialog.settleLog(
        action.logPath,
        ok && (action.kind === "test" || action.kind === "new"),
        outcome === "failed" ? failedTitle : undefined,
      );
      // The failure bar offers the log too: never cover other work with it.
      if (outcome === "failed" && action.filmId === selectedFilmId.current && !isAnyModalOpen()) {
        dialog.openLog({
          title: failedTitle,
          path: action.logPath,
          live: false,
        });
      }
      onSettled(action, { exit, ok, partial, accepted, cancelled: wasCancelled });
    };

    const interval = window.setInterval(() => {
      for (const action of running) void poll(action);
    }, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [
    cancelledIds,
    dialog,
    onSettled,
    openRelease,
    paths.notifications,
    pushToast,
    recordFinish,
    refreshWorkspace,
    running,
    setFailedAction,
    setRunning,
    takenLanes,
  ]);

  const startAction = useCallback<StartAction>(
    async (label, kind, args, { log = false, target: override, waitForExit = false } = {}) => {
      const target =
        override ??
        (selectedFilm?.path
          ? { filmId: selectedFilm.id, filmTitle: selectedFilm.title, cwd: selectedFilm.path }
          : null);
      if (!IS_DESKTOP || !target) {
        pushToast(`${label} can only be started in the desktop app.`);
        return false;
      }
      if (!engineReady) {
        pushToast(ENGINE_LEGACY_WARNING);
        return false;
      }
      const targetBusy =
        (selectedFilm?.id === target.filmId ? filmBusy : false) ||
        running.some((action) => action.filmId === target.filmId);
      const blocked = isShortAction(kind)
        ? targetBusy
        : globalBusy && !(kind === "new" && createBesideJobs);
      if (blocked) {
        pushToast(blockedReason ?? "A job is already running. Wait for it to finish or stop it.");
        return false;
      }
      // State is one render behind a double click; the lane is not.
      const lane = laneOf(kind, target.filmId);
      if (takenLanes.current.has(lane)) return false;
      takenLanes.current.add(lane);
      const actionId = `${kind}-${safeActionName(target.filmId)}-${Date.now()}`;
      const startedAt = Date.now();
      try {
        const started = await startFilmAction(actionId, paths.python, paths.filmPy, target.cwd, args);
        const action: RunningAction = {
          id: actionId,
          filmId: target.filmId,
          filmTitle: target.filmTitle,
          kind,
          label,
          noMux: args.includes("--no-mux"),
          pid: started.pid,
          logPath: started.logPath,
          exitPath: started.exitPath,
          processStart: started.startedAt,
          startedAt,
        };
        setRunning((current) => [...current, action]);
        if (!isShortAction(kind)) {
          setFailedAction(null);
          recordStart({
            id: actionId,
            filmId: target.filmId,
            filmTitle: target.filmTitle,
            label,
            kind,
            status: "running",
            startedAt,
            logPath: started.logPath,
          });
        }
        if (kind === "test") {
          setTestLogs((current) => ({
            ...current,
            [target.filmId]: { path: started.logPath, title: target.filmTitle },
          }));
        }
        if (kind === "new") dialog.close("newFilm");
        pushToast(`${label}: started.`);
        if (log) {
          dialog.openLog({
            title: `${label}: ${target.filmTitle}`,
            path: started.logPath,
            live: true,
            startedAt,
          });
        }
        if (waitForExit) {
          const deadline = Date.now() + WAIT_FOR_EXIT_MS;
          while (Date.now() < deadline) {
            const exit = await readActionExit(started.exitPath);
            if (exit !== null) return exit.trim() === "0";
            await wait(120);
          }
          return false;
        }
        return true;
      } catch (caught) {
        takenLanes.current.delete(lane);
        pushToast(`${label}: ${errorText(caught)}`);
        return false;
      }
    },
    [
      blockedReason,
      createBesideJobs,
      dialog,
      engineReady,
      filmBusy,
      globalBusy,
      paths.filmPy,
      paths.python,
      pushToast,
      recordStart,
      running,
      selectedFilm,
      setFailedAction,
      setRunning,
      takenLanes,
    ],
  );

  return { startAction, testLogs };
}
