import { useCallback, useEffect, useRef, useState } from "react";
import type { Film } from "../data/types";
import {
  IS_DESKTOP,
  notifyJob,
  readActionExit,
  readActionLog,
  startFilmAction,
} from "../lib/bridge";
import { ENGINE_LEGACY_WARNING } from "../lib/engine";
import { errorText } from "../lib/errors";
import { alignedFiles, missingFiles, type UpdateCompare } from "../lib/compareUpdate";
import { normalizeActionLog } from "../lib/logText";
import { isAnyModalOpen } from "../lib/modalStack";
import type { BridgeSettings } from "../lib/settings";
import { compareArgs } from "./filmCommands";
import { safeActionName, wait } from "./helpers";
import type { RunningAction } from "./types";
import type { DialogActions } from "./useAppDialogs";
import type { JobHistoryController } from "./useJobHistory";
import type { JobSlots } from "./useJobRunner";

interface FilmCompareOptions {
  slots: JobSlots;
  engineReady: boolean;
  selectedFilm: Film | undefined;
  filmBusy: boolean;
  paths: BridgeSettings;
  history: JobHistoryController;
  dialog: DialogActions;
  pushToast: (message: string) => void;
  refreshWorkspace: () => Promise<void>;
}

export interface CompareStartOptions {
  label?: string;
  /** Open the live log. A failure opens it in any case. */
  log?: boolean;
}

export type FilmCompareController = ReturnType<typeof useFilmCompare>;

/**
 * Compare opens VSView and writes only its comparison script. It is safe while
 * another film's encode/queue is working, so it has its own task slot instead
 * of replacing runningAction. The selected film's own running job still wins.
 */
export function useFilmCompare({
  slots,
  engineReady,
  selectedFilm,
  filmBusy,
  paths,
  history,
  dialog,
  pushToast,
  refreshWorkspace,
}: FilmCompareOptions) {
  const { setFailedAction, cancelledIds } = slots;
  const { recordStart, recordFinish } = history;
  const [task, setTask] = useState<RunningAction | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    if (!task) return;
    let cancelled = false;

    const poll = async () => {
      let exit: string | null = null;
      try {
        exit = (await readActionExit(task.exitPath))?.trim() ?? null;
      } catch {
        return;
      }
      if (cancelled || exit === null) return;

      busyRef.current = false;
      setTask((current) => (current?.id === task.id ? null : current));
      const ok = exit === "0";
      const wasCancelled = cancelledIds.current.delete(task.id);
      const outcome = ok ? "done" : wasCancelled ? "cancelled" : "failed";
      recordFinish(task.id, outcome, exit);
      if (outcome === "failed") setFailedAction({ ...task, exitCode: exit });
      pushToast(
        outcome === "failed" ? `${task.label}: failed (code ${exit}).` : `${task.label}: ${outcome}.`,
      );
      if (paths.notifications) {
        void notifyJob({
          title: `${task.filmTitle}: ${outcome}`,
          body: `${task.label}: ${outcome === "failed" ? `code ${exit}` : outcome}`,
          filmId: task.filmId,
          filmTitle: task.filmTitle,
          label: task.label,
          logPath: task.logPath,
          ok,
        }).catch((caught: unknown) => {
          console.error("Comparison notification failed", caught);
        });
      }
      dialog.settleLog(task.logPath, false);
      if (outcome === "failed") {
        if (!isAnyModalOpen()) dialog.openLog({
          title: `${task.label}: failed (code ${exit})`,
          path: task.logPath,
          live: false,
        });
      }
      void refreshWorkspace();
    };

    const interval = window.setInterval(() => void poll(), 1000);
    void poll();
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [
    cancelledIds,
    dialog,
    paths.notifications,
    pushToast,
    recordFinish,
    refreshWorkspace,
    setFailedAction,
    task,
  ]);

  const start = useCallback(
    async (film: Film, args: string[], { label = "Run compare", log = true }: CompareStartOptions = {}): Promise<boolean> => {
      if (!IS_DESKTOP || !film.path) {
        pushToast(`${label} is available only in the desktop app.`);
        return false;
      }
      if (!engineReady) {
        pushToast(ENGINE_LEGACY_WARNING);
        return false;
      }
      if (selectedFilm?.id === film.id && filmBusy) {
        pushToast(`${label}: wait for this film's running job to finish.`);
        return false;
      }
      if (task || busyRef.current) {
        pushToast(`${label}: wait until ${task?.label ?? "the last one"} has opened in VSView.`);
        return false;
      }
      busyRef.current = true;
      const startedAt = Date.now();
      const actionId = `final-${safeActionName(film.id)}-${startedAt}`;
      try {
        const started = await startFilmAction(actionId, paths.python, paths.filmPy, film.path, args);
        const action: RunningAction = {
          id: actionId,
          filmId: film.id,
          filmTitle: film.title,
          kind: "final",
          label,
          pid: started.pid,
          logPath: started.logPath,
          exitPath: started.exitPath,
          processStart: started.startedAt,
          startedAt,
        };
        setTask(action);
        setFailedAction((current) =>
          current?.filmId === film.id && current.label === action.label ? null : current,
        );
        recordStart({
          id: action.id,
          filmId: action.filmId,
          filmTitle: action.filmTitle,
          label: action.label,
          kind: action.kind,
          status: "running",
          startedAt,
          logPath: action.logPath,
        });
        if (log) {
          dialog.openLog({
            title: `${action.label}: ${action.filmTitle}`,
            path: action.logPath,
            live: true,
            startedAt,
          });
        }
        pushToast(`${label}: started.`);
        return true;
      } catch (caught) {
        busyRef.current = false;
        pushToast(`${label}: ${errorText(caught)}`);
        return false;
      }
    },
    [
      dialog,
      engineReady,
      filmBusy,
      paths.filmPy,
      paths.python,
      pushToast,
      recordStart,
      selectedFilm?.id,
      setFailedAction,
      task,
    ],
  );

  /** Rewrites compare.vpy in place, for VSView's reload. Not shown as a job. */
  const updateScript = useCallback<UpdateCompare>(
    async (extras, baked, align = false) => {
      if (!IS_DESKTOP || !selectedFilm?.path) {
        return { ok: false, error: "Updating the compare script is available only in the desktop app." };
      }
      if (!engineReady) return { ok: false, error: ENGINE_LEGACY_WARNING };
      if (busyRef.current || task) {
        return { ok: false, error: "Wait for the current compare task to finish." };
      }
      if (filmBusy) {
        return { ok: false, error: "Wait for this film's running job to finish." };
      }
      try {
        const started = await startFilmAction(
          `compare-update-${Date.now()}`,
          paths.python,
          paths.filmPy,
          selectedFilm.path,
          compareArgs(selectedFilm.path, { extras, baked, update: true, align }),
        );
        // A release that was never opened is indexed first, and new sync points are looked for in the pictures.
        const deadline = Date.now() + (align ? 60 : 15) * 60_000;
        let exit: string | null = null;
        while (Date.now() < deadline) {
          exit = (await readActionExit(started.exitPath))?.trim() ?? null;
          if (exit !== null) break;
          await wait(align ? 500 : 150);
        }
        if (exit === null) {
          return { ok: false, error: "Updating compare.vpy is still running. Try again shortly." };
        }
        if (exit !== "0") {
          const log = (await readActionLog(started.logPath, 12).catch(() => null)) ?? "";
          const logLines = normalizeActionLog(log)
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
          const detail = logLines[logLines.length - 1];
          return {
            ok: false,
            error: detail
              ? `Could not update compare.vpy: ${detail.slice(0, 300)}`
              : `Could not update compare.vpy (exit ${exit}). Check the extra paths and offsets.`,
          };
        }
        const said = (await readActionLog(started.logPath, 200).catch(() => null)) ?? "";
        await refreshWorkspace();
        return { ok: true, missing: missingFiles(said), ...(align ? { aligned: alignedFiles(said) ?? [] } : {}) };
      } catch (caught) {
        return { ok: false, error: `Could not update compare.vpy: ${errorText(caught)}` };
      }
    },
    [engineReady, filmBusy, paths.filmPy, paths.python, refreshWorkspace, selectedFilm, task],
  );

  return { task, start, updateScript };
}
