import { useCallback, useMemo } from "react";
import type { Film } from "../data/types";
import type { TestLogEntry } from "../lib/actionLogs";
import { IS_DESKTOP } from "../lib/bridge";
import type { JobHistoryEntry } from "../lib/jobHistory";
import { joinPath } from "../lib/platform";
import type { QueueFailure } from "../lib/queueFailures";
import { useShallowStable } from "../lib/useStable";
import type { FailedAction, RunningAction } from "./types";
import type { DialogActions } from "./useAppDialogs";

/** The film's own job, named after its phase while the engine reports one. */
export function filmJobLabel(film: Film): string | null {
  return film.jobPhase ? (film.headerStatus?.label ?? film.status) : null;
}

interface JobLogsOptions {
  runningAction: RunningAction | null;
  selectedFilm: Film | undefined;
  testLogs: Record<string, TestLogEntry>;
  dialog: DialogActions;
  pushToast: (message: string) => void;
}

export type JobLogsController = ReturnType<typeof useJobLogs>;

/** Opens the right log for each "Show log" button. */
export function useJobLogs({
  runningAction,
  selectedFilm,
  testLogs,
  dialog,
  pushToast,
}: JobLogsOptions) {
  const ownAction =
    selectedFilm && runningAction?.filmId === selectedFilm.id ? runningAction : null;
  const ownTest = ownAction?.kind === "test" ? ownAction : null;
  const savedTestLog = selectedFilm ? testLogs[selectedFilm.id] : undefined;

  const showTestLog = useCallback(() => {
    const path = savedTestLog?.path ?? ownTest?.logPath;
    if (!selectedFilm || !path) return;
    dialog.showJobLog({
      title: `Tests: ${selectedFilm.title}`,
      path,
      live: Boolean(ownTest),
      startedAt: ownTest?.startedAt,
    });
  }, [dialog, ownTest, savedTestLog, selectedFilm]);

  const showFilmJobLog = useCallback(() => {
    if (!selectedFilm || !ownAction) return;
    dialog.showJobLog({
      title: `${filmJobLabel(selectedFilm) ?? ownAction.label}: ${selectedFilm.title}`,
      path: ownAction.logPath,
      live: true,
      startedAt: ownAction.startedAt,
    });
  }, [dialog, ownAction, selectedFilm]);

  const showActionLog = useCallback(
    (action: RunningAction | null) => {
      if (!action) return;
      dialog.showJobLog({
        title: `${action.label}: ${action.filmTitle}`,
        path: action.logPath,
        live: true,
        startedAt: action.startedAt,
      });
    },
    [dialog],
  );
  const showActiveJobLog = useCallback(() => showActionLog(runningAction), [runningAction, showActionLog]);

  /** Before the encoder starts there is no encoder log yet: prepare.log has the steps until then. */
  const encoderLog = (film: Film) => (film.indexProgress ? "prepare.log" : film.progressLog || `${film.codec}.log`);

  /** The encoder log of a film whose encode this app did not start. */
  const showFilmEncodeLog = useCallback(
    (film: Film) => {
      if (!film.path) return;
      dialog.showJobLog({
        title: `Encode: ${film.title}`,
        path: joinPath(film.path, encoderLog(film)),
        live: true,
      });
    },
    [dialog],
  );

  const showQueueFailureLog = useCallback(
    (failure: QueueFailure) => {
      if (!failure.log) return;
      dialog.openLog({ title: `${failure.label}: ${failure.folder}`, path: failure.log, live: false });
    },
    [dialog],
  );

  const showFailedLog = useCallback(
    (failed: FailedAction) => {
      dialog.showJobLog({
        title: `${failed.label}: failed (code ${failed.exitCode})`,
        path: failed.logPath,
        live: false,
      });
    },
    [dialog],
  );

  /** The encode log: this app's action log, the live progress log, or the finished log. */
  const showEncodeLog = useCallback(() => {
    if (!IS_DESKTOP || !selectedFilm?.path) {
      pushToast("The full log only opens in the desktop app.");
      return;
    }
    const action = ownAction?.kind === "encode" ? ownAction : null;
    const progressLog =
      !action && selectedFilm.jobPhase === "encode" && (selectedFilm.progressLog || selectedFilm.indexProgress)
        ? encoderLog(selectedFilm)
        : null;
    dialog.closeForms();
    dialog.openLog({
      title: action
        ? `${action.label}: ${selectedFilm.title}`
        : progressLog
          ? `Encode progress: ${selectedFilm.title}`
          : `${selectedFilm.codec} log: ${selectedFilm.title}`,
      path:
        action?.logPath ??
        joinPath(selectedFilm.path, progressLog || `${selectedFilm.codec}.log`),
      live: Boolean(action) || Boolean(progressLog),
      startedAt: action?.startedAt,
    });
  }, [dialog, ownAction, pushToast, selectedFilm]);

  const showShimLog = useCallback(
    (relativePath: string) => {
      if (!selectedFilm?.path || !relativePath) return;
      dialog.showJobLog({
        title: `Shim log: ${selectedFilm.title}`,
        path: joinPath(selectedFilm.path, relativePath.replace(/^[\\/]+/, "")),
        live: false,
      });
    },
    [dialog, selectedFilm],
  );

  const showHistoryLog = useCallback(
    (entry: JobHistoryEntry) => {
      dialog.close("jobs");
      dialog.showJobLog({
        title: `${entry.label}: ${entry.filmTitle}`,
        path: entry.logPath,
        live: entry.status === "running",
        startedAt: entry.startedAt,
      });
    },
    [dialog],
  );

  const testLog = useMemo(
    () => (savedTestLog || ownTest ? { live: Boolean(ownTest), onOpen: showTestLog } : undefined),
    [ownTest, savedTestLog, showTestLog],
  );
  const ownLabel = selectedFilm && ownAction ? (filmJobLabel(selectedFilm) ?? ownAction.label) : undefined;
  const filmJobLog = useMemo(
    () => (ownLabel ? { label: ownLabel, onOpen: showFilmJobLog } : undefined),
    [ownLabel, showFilmJobLog],
  );

  const controller = {
    /** For the Tests tab: set once this film has a test log or a running test. */
    testLog,
    /** For the Audio and Mux tabs: set while this app runs a job for the film. */
    filmJobLog,
    showActiveJobLog,
    showActionLog,
    showFilmEncodeLog,
    showQueueFailureLog,
    showFailedLog,
    showEncodeLog,
    showShimLog,
    showHistoryLog,
  };
  return useShallowStable(controller);
}
