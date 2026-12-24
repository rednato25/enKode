import { useCallback, useRef, useState } from "react";
import { readActionExit, stopJob, type SourceCompareStart } from "../lib/bridge";
import { errorText } from "../lib/errors";
import {
  emptySourceCompareDraft,
  parseSourceCompareDraft,
  type SourceCompareDraft,
} from "../lib/sourceCompare";
import {
  sourceCompareExitDetail,
  sourceCompareExitOutcome,
  type SourceCompareFailureState,
  type SourceCompareTask,
} from "../lib/sourceCompareTask";
import { useShallowStable } from "../lib/useStable";
import { wait } from "./helpers";
import type { DialogActions } from "./useAppDialogs";
import type { VsviewController } from "./useVsviewLoad";

const DRAFT_KEY = "enkode.sourceCompare.last.v1";

function loadSavedDraft(): SourceCompareDraft {
  try {
    return (
      parseSourceCompareDraft(JSON.parse(window.localStorage.getItem(DRAFT_KEY) ?? "null")) ??
      emptySourceCompareDraft()
    );
  } catch {
    return emptySourceCompareDraft();
  }
}

interface SourceCompareOptions {
  vsview: string;
  /** False on platforms without the compare tool. */
  supported: boolean;
  dialog: DialogActions;
  pushToast: (message: string) => void;
  openVsView: VsviewController["open"];
}

export type SourceCompareController = ReturnType<typeof useSourceCompare>;

/** The film-free source comparison: one background task with its own bars. */
export function useSourceCompare({ vsview, supported, dialog, pushToast, openVsView }: SourceCompareOptions) {
  const [task, setTask] = useState<SourceCompareTask | null>(null);
  const [failure, setFailure] = useState<SourceCompareFailureState | null>(null);
  const [draft, setDraft] = useState<SourceCompareDraft>(loadSavedDraft);
  const runRef = useRef(0);
  const cancelPidRef = useRef<number | null>(null);
  const editAfterCancelRef = useRef<SourceCompareDraft | null>(null);

  const watch = useCallback(
    async (started: SourceCompareTask) => {
      const run = runRef.current + 1;
      runRef.current = run;
      const patchTask = (patch: Partial<SourceCompareTask> | null) =>
        setTask((current) =>
          current && current.pid === started.pid ? (patch ? { ...current, ...patch } : null) : current,
        );
      const settle = () => {
        cancelPidRef.current = null;
        editAfterCancelRef.current = null;
        patchTask(null);
      };
      const fail = (detail: string) => {
        settle();
        setFailure({ title: started.title, logPath: started.logPath, detail, draft: started.draft });
      };
      while (true) {
        let exit: string | null = null;
        try {
          exit = await readActionExit(started.exitPath);
        } catch (caught) {
          if (run !== runRef.current) return;
          fail(`Could not read the task status: ${errorText(caught)}`);
          return;
        }
        if (run !== runRef.current) return;
        const outcome = sourceCompareExitOutcome(exit);
        if (outcome === "running") {
          await wait(250);
          continue;
        }
        if (outcome === "success") {
          patchTask({ opening: true });
          try {
            await openVsView(vsview, started.scriptPath);
            if (run !== runRef.current) return;
            settle();
            pushToast("Compare sources: opened in VSView.");
          } catch (caught) {
            if (run !== runRef.current) return;
            fail(`VSView could not open: ${errorText(caught)}`);
          }
          return;
        }

        const canceled = cancelPidRef.current === started.pid;
        const editDraft = editAfterCancelRef.current;
        if (canceled) {
          settle();
          pushToast("Compare sources cancelled.");
          if (editDraft) {
            setDraft(editDraft);
            dialog.open("sourceCompare");
          }
          return;
        }
        fail(sourceCompareExitDetail(exit?.trim() ?? ""));
        return;
      }
    },
    [dialog, openVsView, pushToast, vsview],
  );

  const handleStarted = useCallback(
    (started: SourceCompareStart, title: string, nextDraft: SourceCompareDraft) => {
      const next: SourceCompareTask = {
        ...started,
        title,
        draft: nextDraft,
        processStart: started.startedAt,
        startedAt: Date.now(),
        canceling: false,
        opening: false,
      };
      cancelPidRef.current = null;
      editAfterCancelRef.current = null;
      setFailure(null);
      setDraft(nextDraft);
      try {
        window.localStorage.setItem(DRAFT_KEY, JSON.stringify(nextDraft));
      } catch {
        // Restoring the draft is best-effort; the current dialog still works.
      }
      setTask(next);
      dialog.close("sourceCompare");
      pushToast("Compare sources: running in the background.");
      void watch(next);
    },
    [dialog, pushToast, watch],
  );

  const requestCancel = useCallback(
    (target: SourceCompareTask) => {
      cancelPidRef.current = target.pid;
      setTask((current) =>
        current && current.pid === target.pid ? { ...current, canceling: true } : current,
      );
      void stopJob(target.pid, target.processStart).catch((caught: unknown) => {
        void (async () => {
          if (cancelPidRef.current !== target.pid) return;
          let exit: string | null = null;
          try {
            exit = await readActionExit(target.exitPath);
          } catch {
            // The process may have exited and removed its status file in the meantime.
          }
          if (exit !== null) return;
          cancelPidRef.current = null;
          editAfterCancelRef.current = null;
          setTask((current) =>
            current && current.pid === target.pid ? { ...current, canceling: false } : current,
          );
          pushToast(`Could not cancel Compare sources: ${errorText(caught)}`);
        })();
      });
    },
    [pushToast],
  );

  const cancel = useCallback(() => {
    if (!task || task.canceling || task.opening) return;
    editAfterCancelRef.current = null;
    requestCancel(task);
  }, [requestCancel, task]);

  /** Cancel the running comparison, then reopen its draft in the dialog. */
  const editActive = useCallback(() => {
    if (!task || task.canceling || task.opening) return;
    editAfterCancelRef.current = task.draft;
    requestCancel(task);
  }, [requestCancel, task]);

  const reopen = useCallback(
    (nextDraft: SourceCompareDraft) => {
      setDraft(nextDraft);
      dialog.open("sourceCompare");
    },
    [dialog],
  );

  const showLog = useCallback(() => {
    if (!task) return;
    dialog.openLog({
      title: `Compare sources: ${task.title}`,
      path: task.logPath,
      live: true,
      startedAt: task.startedAt,
    });
  }, [dialog, task]);

  const showFailureLog = useCallback(() => {
    if (!failure) return;
    dialog.openLog({
      title: `Compare sources: ${failure.title} (failed)`,
      path: failure.logPath,
      live: false,
    });
  }, [dialog, failure]);

  const open = useCallback(() => {
    if (!supported) {
      pushToast("Compare sources is not available on this platform yet.");
      return;
    }
    if (task) {
      pushToast("Compare sources is already running. Its log and Cancel are in the bar at the top.");
      return;
    }
    dialog.open("sourceCompare");
  }, [dialog, pushToast, supported, task]);

  const dismissFailure = useCallback(() => setFailure(null), []);

  return useShallowStable({
    task,
    failure,
    draft,
    open,
    handleStarted,
    cancel,
    editActive,
    reopen,
    showLog,
    showFailureLog,
    dismissFailure,
  });
}
