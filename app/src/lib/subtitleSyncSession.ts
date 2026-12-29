import { useSyncExternalStore } from "react";
import type { Film } from "../data/types";
import { cancelFilmQuery, runFilmJson, runFilmJsonCancellable } from "./bridge";
import { errorText } from "./errors";
import {
  needsLook,
  syncBriefArgs,
  syncCheckArgs,
  syncFixArgs,
  type SyncFix,
  type SyncReport,
} from "./subtitleSync";

export interface SyncTools {
  python: string;
  filmPy: string;
}

export type SyncKind = "check" | "fix" | "brief";

export interface SubtitleSyncState {
  report: SyncReport | null;
  chosen: ReadonlySet<number>;
  working: SyncKind | null;
  /** A Stop was requested and the engine is being stopped. */
  canceling: boolean;
  error: string | null;
  notice: string | null;
  notes: string[];
  disc: boolean;
}

/** A running sync check, shown outside the Subtitles tab while it works. */
export interface ActiveSubtitleSync {
  filmId: string;
  filmTitle: string;
  startedAt: number;
  canceling: boolean;
}

type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };

interface ActiveRun {
  filmId: string;
  kind: SyncKind;
  startedAt: number;
  commandId: string | null;
  stopRequested: boolean;
  canceling: boolean;
  outcome: Outcome | null;
  finish: (value: unknown) => void;
}

interface StoredSync {
  filmTitle: string;
  state: SubtitleSyncState;
}

const EMPTY_CHOSEN: ReadonlySet<number> = new Set();
const states = new Map<string, StoredSync>();
const activeRuns = new Map<string, ActiveRun>();
const listeners = new Set<() => void>();
let activeSnapshot: readonly ActiveSubtitleSync[] = [];
let querySequence = 0;

function stateFor(filmId: string): StoredSync {
  let stored = states.get(filmId);
  if (!stored) {
    stored = {
      filmTitle: filmId,
      state: {
        report: null,
        chosen: EMPTY_CHOSEN,
        working: null,
        canceling: false,
        error: null,
        notice: null,
        notes: [],
        disc: false,
      },
    };
    states.set(filmId, stored);
  }
  return stored;
}

function publish() {
  const next = [...activeRuns.values()]
    .filter((run) => run.kind === "check")
    .map((run) => ({
      filmId: run.filmId,
      filmTitle: states.get(run.filmId)?.filmTitle ?? run.filmId,
      startedAt: run.startedAt,
      canceling: run.canceling,
    }))
    .sort((left, right) => left.startedAt - right.startedAt);
  const same =
    next.length === activeSnapshot.length &&
    next.every(
      (task, index) =>
        task.filmId === activeSnapshot[index].filmId &&
        task.filmTitle === activeSnapshot[index].filmTitle &&
        task.startedAt === activeSnapshot[index].startedAt &&
        task.canceling === activeSnapshot[index].canceling,
    );
  if (!same) activeSnapshot = next;
  for (const listener of [...listeners]) listener();
}

function update(filmId: string, patch: Partial<SubtitleSyncState>) {
  const stored = stateFor(filmId);
  stored.state = { ...stored.state, ...patch };
  publish();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The state outlives the Subtitles tab, so a check keeps running elsewhere. */
export function useSubtitleSyncState(filmId: string): SubtitleSyncState {
  return useSyncExternalStore(
    subscribe,
    () => stateFor(filmId).state,
    () => stateFor(filmId).state,
  );
}

/** The active checks of all films, for the activity strip. */
export function useActiveSubtitleSync(): readonly ActiveSubtitleSync[] {
  return useSyncExternalStore(
    subscribe,
    () => activeSnapshot,
    () => activeSnapshot,
  );
}

function finishRun(filmId: string, run: ActiveRun) {
  if (activeRuns.get(filmId) !== run) return;
  activeRuns.delete(filmId);
  const outcome = run.outcome;
  run.outcome = null;
  if (!outcome) return;
  if (!outcome.ok) {
    update(filmId, {
      working: null,
      canceling: false,
      error: errorText(outcome.error),
      notice: null,
    });
    return;
  }
  run.finish(outcome.value);
}

function startRun<T>(
  film: Pick<Film, "id" | "title" | "path">,
  tools: SyncTools | undefined,
  kind: SyncKind,
  work: (run: ActiveRun, use: SyncTools) => Promise<T>,
  apply: (value: T) => Partial<SubtitleSyncState>,
) {
  if (!film.path || !tools || activeRuns.has(film.id)) return;
  const stored = stateFor(film.id);
  stored.filmTitle = film.title;
  const run: ActiveRun = {
    filmId: film.id,
    kind,
    startedAt: Date.now(),
    commandId: null,
    stopRequested: false,
    canceling: false,
    outcome: null,
    finish: () => {},
  };
  run.finish = (value) => {
    update(film.id, {
      ...apply(value as T),
      working: null,
      canceling: false,
      error: null,
    });
  };
  activeRuns.set(film.id, run);
  update(film.id, {
    working: kind,
    canceling: false,
    error: null,
    notice: null,
    notes: [],
  });
  void (async () => {
    let outcome: Outcome;
    try {
      outcome = { ok: true, value: await work(run, tools) };
    } catch (error) {
      outcome = { ok: false, error };
    }
    if (activeRuns.get(film.id) !== run) return;
    if (run.stopRequested) {
      run.outcome = outcome;
      return;
    }
    run.outcome = outcome;
    finishRun(film.id, run);
  })();
}

function stopNotice(filmId: string): string {
  return stateFor(filmId).state.report
    ? "Check stopped. The previous result is still shown."
    : "Check stopped. Nothing was changed.";
}

/** Stop a running Check sync. Repairs and AI briefs are short and not cancellable. */
export async function stopSubtitleSync(filmId: string): Promise<void> {
  const run = activeRuns.get(filmId);
  if (!run || run.kind !== "check" || run.canceling) return;
  const commandId = run.commandId;
  if (!commandId) {
    activeRuns.delete(filmId);
    update(filmId, {
      working: null,
      canceling: false,
      error: null,
      notice: stopNotice(filmId),
    });
    return;
  }
  run.stopRequested = true;
  run.canceling = true;
  update(filmId, { canceling: true, error: null });
  try {
    const stopped = await cancelFilmQuery(commandId);
    if (activeRuns.get(filmId) !== run) return;
    if (stopped) {
      activeRuns.delete(filmId);
      run.outcome = null;
      update(filmId, {
        working: null,
        canceling: false,
        error: null,
        notice: stopNotice(filmId),
      });
      return;
    }
    // The process ended before the stop arrived. Use its result when it is ready.
    run.stopRequested = false;
    run.canceling = false;
    if (run.outcome) {
      finishRun(filmId, run);
    } else {
      update(filmId, { canceling: false });
    }
  } catch (caught) {
    if (activeRuns.get(filmId) !== run) return;
    run.stopRequested = false;
    run.canceling = false;
    update(filmId, {
      canceling: false,
      error: `Could not stop the check: ${errorText(caught)}`,
    });
    if (run.outcome) finishRun(filmId, run);
  }
}

export function checkSubtitleSync(
  film: Pick<Film, "id" | "title" | "path">,
  tools: SyncTools | undefined,
) {
  const disc = stateFor(film.id).state.disc;
  startRun(
    film,
    tools,
    "check",
    async (run, use) => {
      if (!film.path) throw new Error("The film has no folder.");
      const taskId = `subs-check-${film.id}-${Date.now()}-${++querySequence}`;
      run.commandId = taskId;
      try {
        return await runFilmJsonCancellable<SyncReport>(
          use.python,
          use.filmPy,
          syncCheckArgs(film.path, disc),
          taskId,
        );
      } finally {
        if (run.commandId === taskId) run.commandId = null;
      }
    },
    (report) => ({ report, chosen: new Set(report.tracks.filter(needsLook).map((track) => track.index)) }),
  );
}

export function fixSubtitleSync(
  film: Pick<Film, "id" | "title" | "path">,
  tools: SyncTools | undefined,
  indexes: number[],
) {
  const previous = stateFor(film.id).state;
  const names = new Map(previous.report?.tracks.map((track) => [track.index, track.name]));
  const disc = previous.disc;
  startRun(
    film,
    tools,
    "fix",
    async (_run, use) => {
      if (!film.path) throw new Error("The film has no folder.");
      const done = await runFilmJson<SyncFix[]>(
        use.python,
        use.filmPy,
        syncFixArgs(film.path, indexes),
      );
      const report = await runFilmJson<SyncReport>(
        use.python,
        use.filmPy,
        syncCheckArgs(film.path, disc),
      );
      return { done, report, names };
    },
    ({ done, report, names: trackNames }) => ({
      report,
      chosen: new Set(report.tracks.filter(needsLook).map((track) => track.index)),
      notes: done.map((item) => `${trackNames.get(item.index) ?? item.index}: ${item.text}`),
    }),
  );
}

export function briefSubtitleSync(
  film: Pick<Film, "id" | "title" | "path">,
  tools: SyncTools | undefined,
  indexes: number[],
) {
  startRun(
    film,
    tools,
    "brief",
    async (_run, use) => {
      if (!film.path) throw new Error("The film has no folder.");
      const { text } = await runFilmJson<{ text: string }>(
        use.python,
        use.filmPy,
        syncBriefArgs(film.path, indexes),
      );
      await navigator.clipboard.writeText(text);
      return [
        "Copied. Give it to your AI, then check again: enKode measures the result and tells whether words changed.",
      ];
    },
    (notes) => ({ notes }),
  );
}

export function setSubtitleSyncDisc(filmId: string, disc: boolean) {
  update(filmId, { disc });
}

export function toggleSubtitleSyncChoice(filmId: string, index: number) {
  const stored = stateFor(filmId);
  if (!stored.state.report) return;
  const chosen = new Set(stored.state.chosen);
  if (!chosen.delete(index)) chosen.add(index);
  update(filmId, { chosen });
}

/** Forget every report and task; for tests. */
export function resetSubtitleSync(): void {
  states.clear();
  activeRuns.clear();
  activeSnapshot = [];
  for (const listener of [...listeners]) listener();
}
