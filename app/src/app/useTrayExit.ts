import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  ackTrayExit,
  IS_DESKTOP,
  quitApp,
  readEngineJobs,
  stopJob,
  type EngineJob,
} from "../lib/bridge";
import { getActiveEditor } from "../lib/editorGuard";
import { errorText } from "../lib/errors";
import { ownedJobs } from "../lib/jobs";
import type { BridgeSettings } from "../lib/settings";
import type { SourceCompareTask } from "../lib/sourceCompareTask";
import { wait } from "./helpers";
import type { LeaveRequest } from "./useLeaveGuard";

/** How long "Stop jobs and exit" keeps trying before it gives up and says so. */
const STOP_DEADLINE_MS = 3000;

/** The running Compare sources task in an exit request. */
type CompareProcess = Pick<SourceCompareTask, "pid" | "processStart">;

interface TrayExitOptions {
  paths: BridgeSettings;
  jobs: EngineJob[];
  sourceCompareTask: SourceCompareTask | null;
  requestLeave: (request: LeaveRequest) => void;
  pushToast: (message: string) => void;
}

export type TrayExitController = ReturnType<typeof useTrayExit>;

/** Exit from the tray or the window X: guards unsaved edits, then running jobs. */
export function useTrayExit({
  paths,
  jobs: knownJobs,
  sourceCompareTask,
  requestLeave,
  pushToast,
}: TrayExitOptions) {
  /** Jobs of this engine shown in the confirmation; null while it is closed. */
  const [exitJobs, setExitJobs] = useState<EngineJob[] | null>(null);
  const [compare, setCompare] = useState<CompareProcess | null>(null);
  const [working, setWorking] = useState(false);
  const dialogOpen = useRef(false);
  const checking = useRef(false);
  const stopping = useRef(false);

  const quitNow = useCallback(() => {
    void quitApp().catch((caught: unknown) => {
      pushToast(`Could not exit enKode: ${errorText(caught)}`);
    });
  }, [pushToast]);

  const beginExitFlow = useCallback(() => {
    if (!IS_DESKTOP || checking.current || stopping.current || dialogOpen.current) return;
    checking.current = true;
    void (async () => {
      let jobs = ownedJobs(knownJobs);
      try {
        jobs = ownedJobs(await readEngineJobs(paths.workDir, paths.filmPy));
      } catch (caught) {
        // Never trap the user in a window that refuses to close: go on with what is known.
        console.warn("Could not check active jobs; using the known ones", caught);
      }
      if (jobs.length === 0 && !sourceCompareTask) {
        quitNow();
        return;
      }
      dialogOpen.current = true;
      setExitJobs(jobs);
      setCompare(sourceCompareTask);
    })().finally(() => {
      checking.current = false;
    });
  }, [knownJobs, paths.filmPy, paths.workDir, quitNow, sourceCompareTask]);

  const requestExit = useCallback(() => {
    const editor = getActiveEditor();
    if (editor?.dirty) {
      // Reuse the existing Save / Discard guard. The queued action bypasses the
      // dirty check on purpose: discard/save state may not have re-rendered yet.
      requestLeave({ label: editor.label, action: beginExitFlow, closing: true });
      return;
    }
    beginExitFlow();
  }, [beginExitFlow, requestLeave]);

  const stopJobsAndExit = useCallback(async () => {
    if (!IS_DESKTOP || stopping.current) return;
    stopping.current = true;
    setWorking(true);
    const deadline = Date.now() + STOP_DEADLINE_MS;
    const stopJobs = async (jobs: EngineJob[]) => {
      const ordered = [...jobs].sort(
        (a, b) => Number(b.kind === "film") - Number(a.kind === "film"),
      );
      const stopped = new Set<number>();
      for (const job of ordered) {
        if (!Number.isFinite(job.pid) || job.pid <= 0 || stopped.has(job.pid)) continue;
        stopped.add(job.pid);
        try {
          await stopJob(job.pid, job.startedAt);
        } catch {
          // The root taskkill already removed its children, or the process just exited.
        }
      }
    };

    if (compare) {
      try {
        await stopJob(compare.pid, compare.processStart);
      } catch {
        // The compare task may have finished just before the exit request.
      }
    }

    let remaining = exitJobs ?? [];
    while (Date.now() < deadline) {
      await stopJobs(remaining);
      try {
        remaining = ownedJobs(await readEngineJobs(paths.workDir, paths.filmPy));
      } catch {
        if (Date.now() < deadline) await wait(Math.min(150, deadline - Date.now()));
        continue;
      }
      if (remaining.length === 0) {
        stopping.current = false;
        dialogOpen.current = false;
        setWorking(false);
        setExitJobs(null);
        setCompare(null);
        quitNow();
        return;
      }
      const left = deadline - Date.now();
      if (left > 0) await wait(Math.min(150, left));
    }
    stopping.current = false;
    setWorking(false);
    if (remaining.length > 0) setExitJobs(remaining);
    pushToast(
      remaining.length > 0
        ? `Could not stop all jobs (${remaining.length} still running). Try again.`
        : "Could not confirm that all jobs stopped. Try again.",
    );
  }, [compare, exitJobs, paths.filmPy, paths.workDir, pushToast, quitNow]);

  /** The jobs are detached processes: the queue and encodes go on without the app. */
  const keepJobsAndExit = quitNow;

  const cancelExit = useCallback(() => {
    if (stopping.current) return;
    dialogOpen.current = false;
    setExitJobs(null);
    setCompare(null);
  }, []);

  useEffect(() => {
    if (!IS_DESKTOP) return;
    let disposed = false;
    const unlisteners: (() => void)[] = [];
    // Windows emits tray-exit-requested from the tray menu. On Linux the main
    // window also closes through the same guarded exit flow (see lib.rs), so a
    // window X never orphans process-group jobs or hides the only window.
    for (const eventName of ["tray-exit-requested", "window-close-requested"]) {
      void listen(eventName, () => {
        // Tell the shell the page is alive, or it adds its own exit dialog.
        void ackTrayExit().catch((caught: unknown) => {
          console.error("Could not acknowledge the exit request", caught);
        });
        requestExit();
      })
        .then((cleanup) => {
          if (disposed) cleanup();
          else unlisteners.push(cleanup);
        })
        .catch((caught: unknown) => {
          console.error(`Could not register the ${eventName} listener`, caught);
        });
    }
    return () => {
      disposed = true;
      for (const cleanup of unlisteners) cleanup();
    };
  }, [requestExit]);

  return { exitJobs, comparing: compare !== null, working, keepJobsAndExit, stopJobsAndExit, cancelExit };
}
