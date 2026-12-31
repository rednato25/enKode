import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PushToast } from "../components/Toast";
import type { Film } from "../data/types";
import {
  IS_DESKTOP,
  readActionExit,
  readEngineJobs,
  readQueue,
  runFilmCommand,
  startFilmAction,
  type EngineJob,
  type QueueInfo,
} from "../lib/bridge";
import { ENGINE_LEGACY_WARNING } from "../lib/engine";
import { errorText } from "../lib/errors";
import {
  buildQueueAddArgs,
  buildQueueAddMuxArgs,
  buildQueueAddQuickArgs,
  buildQueueAddTestArgs,
  buildQueueRunArgs,
  isQueueRunnerForEngine,
  parseQueueItems,
  queueExpectArgs,
  queueShouldAutoStart,
  type SampleRequest,
} from "../lib/queue";
import type { QueueFailure } from "../lib/queueFailures";
import type { BridgeSettings } from "../lib/settings";
import { wait } from "./helpers";
import type { QueueView } from "./queueView";
import type { RequestMuxPreflight } from "./useMuxPreflight";

type StartResult = "started" | "running" | "paused" | "empty" | "failed";

interface QueueControllerOptions {
  view: QueueView;
  queue: QueueInfo | null;
  jobs: EngineJob[];
  loading: boolean;
  engineReady: boolean;
  features: ReadonlySet<string>;
  films: Film[];
  selectedFilm: Film | undefined;
  paths: BridgeSettings;
  requestPreflight: RequestMuxPreflight;
  pushToast: PushToast;
  refreshWorkspace: () => Promise<void>;
  /** Non-zero after a film was created with "queue after creating". */
  startRequests: number;
  onStartRequestTaken: () => void;
  /** Films are being created that go into the queue one by one. */
  filling: boolean;
}

export type QueueController = ReturnType<typeof useQueueController>;

/** From `queue move|remove --expect`: another film is at that position now. */
const EXIT_QUEUE_CHANGED = "3";

/** Queue commands and the detached `film queue run` process. */
export function useQueueController({
  view,
  queue,
  jobs,
  loading,
  engineReady,
  features,
  films,
  selectedFilm,
  paths,
  requestPreflight,
  pushToast,
  refreshWorkspace,
  startRequests,
  onStartRequestTaken,
  filling,
}: QueueControllerOptions) {
  const [working, setWorking] = useState(false);
  const workingRef = useRef(false);
  const autoStartChecked = useRef(false);
  // Read when needed, so progress updates do not make new callbacks.
  const knownFilms = useRef(films);
  knownFilms.current = films;

  const runCommand = useCallback(
    (
      label: string,
      args: string[],
      { done, after }: { done?: string; after?: () => void | Promise<void> } = {},
    ) => {
      if (!IS_DESKTOP) {
        pushToast(`${label} can only be started in the desktop app.`);
        return;
      }
      if (!engineReady) {
        pushToast(ENGINE_LEGACY_WARNING);
        return;
      }
      if (workingRef.current) return;
      workingRef.current = true;
      setWorking(true);
      void (async () => {
        let message: string | null = null;
        let succeeded = false;
        try {
          const started = await startFilmAction(
            `queue-${Date.now()}`,
            paths.python,
            paths.filmPy,
            paths.workDir,
            args,
          );
          const deadline = Date.now() + 60_000;
          let exit: string | null = null;
          while (Date.now() < deadline) {
            exit = (await readActionExit(started.exitPath))?.trim() ?? null;
            if (exit !== null) break;
            await wait(120);
          }
          if (exit === null) {
            message = `${label}: still running.`;
          } else if (exit === "0") {
            succeeded = true;
          } else if (exit === EXIT_QUEUE_CHANGED && args.includes("--expect")) {
            message = "The queue changed in the meantime, so nothing was changed. Check the order and try again.";
          } else {
            message = `${label}: failed (code ${exit}).`;
          }
        } catch (caught) {
          message = `${label}: ${errorText(caught)}`;
        } finally {
          workingRef.current = false;
          setWorking(false);
        }
        if (succeeded) message = done ?? null;
        if (message) pushToast(message);
        if (succeeded && after) await after();
        await refreshWorkspace();
      })();
    },
    [engineReady, paths.filmPy, paths.python, paths.workDir, pushToast, refreshWorkspace],
  );

  /**
   * Launch `film queue run` as a detached headless child. This uses the same
   * CREATE_NO_WINDOW path as every other engine action, so no console opens
   * and closing the app does not own the runner.
   */
  const startRunner = useCallback(async (): Promise<StartResult> => {
    if (!IS_DESKTOP || !engineReady) return "failed";
    try {
      const [currentQueue, currentJobs] = await Promise.all([
        readQueue(paths.workDir),
        readEngineJobs(paths.workDir, paths.filmPy),
      ]);
      if (currentQueue.paused) return "paused";
      if (currentJobs.some((job) => isQueueRunnerForEngine(job, paths.filmPy))) return "running";
      if (parseQueueItems(currentQueue.txt).length === 0) return "empty";
      await startFilmAction(
        `queue-run-${Date.now()}`,
        paths.python,
        paths.filmPy,
        paths.workDir,
        buildQueueRunArgs(features),
      );
      return "started";
    } catch (caught) {
      pushToast(`Could not start queue: ${errorText(caught)}`);
      return "failed";
    }
  }, [engineReady, features, paths.filmPy, paths.python, paths.workDir, pushToast]);

  const autoStart = useCallback(async () => {
    const result = await startRunner();
    if (result === "started") {
      pushToast(
        jobs.length > 0
          ? "Queue started in the background. It will continue when the current job finishes."
          : "Queue started automatically in the background.",
      );
    } else if (result === "paused") {
      pushToast("Queue is paused. Resume it when ready.");
    }
  }, [jobs.length, pushToast, startRunner]);

  useEffect(() => {
    if (!startRequests) return;
    onStartRequestTaken();
    void autoStart();
  }, [autoStart, onStartRequestTaken, startRequests]);

  // The first film of a batch need not wait for the last one. Each state of the
  // queue is tried once, so a broken runner cannot loop.
  const triedQueue = useRef<string | null>(null);
  const queueText = queue?.txt ?? null;
  const canFillStart =
    filling &&
    !loading &&
    queueShouldAutoStart({
      count: view.count,
      busy: working,
      engineReady,
      runnerActive: Boolean(view.runner),
      paused: Boolean(queue?.paused),
    });
  useEffect(() => {
    if (!canFillStart || triedQueue.current === queueText) return;
    triedQueue.current = queueText;
    void autoStart();
  }, [autoStart, canFillStart, queueText]);

  // An app restart, crash or leftover queue must not leave films sitting
  // stopped. Once the first workspace load is in, start an unpaused queue
  // that has films and no runner; try only once per launch so a broken
  // runner cannot loop.
  useEffect(() => {
    if (autoStartChecked.current) return;
    if (!IS_DESKTOP || loading || !queue) return;
    if (!engineReady) return;
    autoStartChecked.current = true;
    if (
      !queueShouldAutoStart({
        count: view.count,
        busy: working,
        engineReady,
        runnerActive: Boolean(view.runner),
        paused: Boolean(queue.paused),
      })
    ) {
      return;
    }
    void autoStart();
  }, [autoStart, engineReady, loading, queue, view.count, view.runner, working]);

  const addFilm = useCallback(
    (filmId: string) => {
      const film = knownFilms.current.find((item) => item.id === filmId);
      const path = film?.path;
      if (!path) return;
      requestPreflight(
        "queue",
        () =>
          runCommand("Add to queue", buildQueueAddArgs(path), {
            done: `${film.title} is in the queue.`,
            after: autoStart,
          }),
        { film },
      );
    },
    [autoStart, requestPreflight, runCommand],
  );

  /** Queue the selected film at the CRF in its encode form. */
  const addEncode = useCallback(
    (options: { crf: string | null }) => {
      const path = selectedFilm?.path;
      if (!path) return;
      const crf = options.crf?.trim() ?? "";
      const override =
        selectedFilm.encodeRc !== "2pass" && crf && Number(crf) !== selectedFilm.encodeCrf
          ? crf
          : null;
      requestPreflight(
        "queue",
        () =>
          runCommand("Add to queue", buildQueueAddArgs(path, { crf: override }), {
            done: `${selectedFilm.title} is in the queue.`,
            after: autoStart,
          }),
        {
          film: selectedFilm,
          encodeCrf: crf && Number.isFinite(Number(crf)) ? Number(crf) : null,
        },
      );
    },
    [autoStart, requestPreflight, runCommand, selectedFilm],
  );

  /** Audio and mux of the selected film, after the jobs that wait or run now. */
  const addMux = useCallback(() => {
    const path = selectedFilm?.path;
    if (!path) return;
    requestPreflight(
      "queueMux",
      () =>
        runCommand("Add to queue", buildQueueAddMuxArgs(path), {
          done: `The mux of ${selectedFilm.title} is in the queue.`,
          after: autoStart,
        }),
      { film: selectedFilm },
    );
  }, [autoStart, requestPreflight, runCommand, selectedFilm]);

  const addTests = useCallback(
    (value: string, variants: string[], mode: "crf" | "bitrate" = "crf", sample?: SampleRequest) => {
      if (!selectedFilm?.path) return;
      runCommand(
        "Queue tests",
        buildQueueAddTestArgs(selectedFilm.path, mode, value, variants, sample),
        { done: "The tests are in the queue.", after: autoStart },
      );
    },
    [autoStart, runCommand, selectedFilm?.path],
  );

  const addQuickCompare = useCallback(
    (variants: string[]) => {
      if (!selectedFilm?.path) return;
      runCommand("Queue comparison", buildQueueAddQuickArgs(selectedFilm.path, variants), {
        done: "The comparison is in the queue.",
        after: autoStart,
      });
    },
    [autoStart, runCommand, selectedFilm?.path],
  );

  const remove = useCallback(
    (index: number) => {
      const raw = parseQueueItems(queue?.txt)[index];
      runCommand("Remove from queue", ["queue", "remove", String(index + 1), ...queueExpectArgs(queue?.txt, index, features)], {
        after: () => {
          if (!raw || !features.has("queue_restore")) return;
          pushToast("Removed from the queue.", {
            label: "Undo",
            run: () => runCommand("Put it back", ["queue", "restore", String(index + 1), raw]),
          });
        },
      });
    },
    [features, pushToast, queue?.txt, runCommand],
  );

  const move = useCallback(
    (from: number, to: number) => {
      runCommand("Move in queue", [
        "queue",
        "move",
        String(from + 1),
        String(to + 1),
        ...queueExpectArgs(queue?.txt, from, features),
      ]);
    },
    [features, queue?.txt, runCommand],
  );

  /** Put a failed entry back at the end of the queue, or only clear its mark. */
  const settleFailure = useCallback(
    (failure: QueueFailure, action: "retry" | "dismiss") => {
      if (!engineReady || workingRef.current) return;
      workingRef.current = true;
      setWorking(true);
      void (async () => {
        try {
          const args = ["queue", action, failure.raw];
          if (action === "retry") args.push("--no-start");
          await runFilmCommand(paths.python, paths.filmPy, args);
          if (action === "retry") await autoStart();
        } catch (caught) {
          pushToast(`Could not ${action === "retry" ? "retry" : "dismiss"} ${failure.folder}: ${errorText(caught)}`);
        } finally {
          workingRef.current = false;
          setWorking(false);
        }
        await refreshWorkspace();
      })();
    },
    [autoStart, engineReady, paths.filmPy, paths.python, pushToast, refreshWorkspace],
  );
  const retry = useCallback((failure: QueueFailure) => settleFailure(failure, "retry"), [settleFailure]);
  const dismiss = useCallback((failure: QueueFailure) => settleFailure(failure, "dismiss"), [settleFailure]);

  const pause = useCallback(() => {
    runCommand("Pause queue", ["queue", "pause"]);
  }, [runCommand]);

  const resume = useCallback(() => {
    runCommand("Resume queue", ["queue", "resume"], {
      after: async () => {
        const result = await startRunner();
        if (result === "started") pushToast("Queue resumed in the background.");
      },
    });
  }, [pushToast, runCommand, startRunner]);

  const start = useCallback(() => {
    if (workingRef.current) return;
    workingRef.current = true;
    setWorking(true);
    void (async () => {
      let message: string | null = null;
      try {
        const result = await startRunner();
        if (result === "started") {
          message =
            jobs.length > 0
              ? "Queue started in the background. It will continue when the current job finishes."
              : "Queue started in the background.";
        } else if (result === "running") {
          message = "Queue is already running.";
        } else if (result === "paused") {
          message = "Queue is paused. Resume it when ready.";
        } else if (result === "empty") {
          message = "Queue is empty.";
        }
      } finally {
        workingRef.current = false;
        setWorking(false);
      }
      if (message) pushToast(message);
      await refreshWorkspace();
    })();
  }, [jobs.length, pushToast, refreshWorkspace, startRunner]);

  return useMemo(
    () => ({
      working,
      addFilm,
      addMux,
      addEncode,
      addTests,
      addQuickCompare,
      remove,
      move,
      pause,
      resume,
      start,
      retry,
      dismiss,
      /** Retry and Dismiss need an engine that keeps failed entries apart. */
      canSettleFailures: engineReady && features.has("queue_retry"),
      /** Start the runner unless the queue is paused, empty or already running. */
      ensureRunning: autoStart,
    }),
    [
      addEncode,
      addFilm,
      addMux,
      addTests,
      addQuickCompare,
      autoStart,
      dismiss,
      engineReady,
      features,
      move,
      pause,
      remove,
      resume,
      retry,
      start,
      working,
    ],
  );
}
