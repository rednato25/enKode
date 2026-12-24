import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Film } from "../data/types";
import {
  filmPollStampsMany,
  listFilms,
  readFilmBundle,
  readQueue,
  type BrokenFilm,
  type EngineJob,
  type FilmPollStampsEntry,
  type QueueInfo,
} from "./bridge";
import { findEngineFilm, loadEngineJobs, loadEngineState, type EngineStatus } from "./engine";
import { createFilmMapper } from "./filmMapper";
import { jobMatchesFilm } from "./film-mapping/jobs";
import type { BridgeSettings } from "./settings";
import { retryDelay, singleFlight } from "./singleFlight";
import {
  EMPTY_WORKSPACE,
  keepSource,
  listingOf,
  loadWorkspace,
  type FilmSource,
  type WorkspaceSnapshot,
} from "./workspaceLoad";
import {
  jobSignature,
  planFilmPoll,
  suspendedSignature,
  workDirJobs,
  type FilmPollMark,
} from "./workspacePolling";

interface UseWorkspaceOptions {
  enabled: boolean;
  paths: BridgeSettings;
  selectedFilmPath?: string;
  /** Keep the film marked as testing until a newly started test appears in jobs. */
  activeTestFilmId?: string;
}

export interface WorkspaceState {
  films: Film[];
  broken: BrokenFilm[];
  jobs: EngineJob[];
  queue: QueueInfo | null;
  engine: EngineStatus;
  /** The first load is not in yet. */
  loading: boolean;
  /** A full load runs, the first or a later one. */
  refreshing: boolean;
  /** No film could be read at all. */
  error: string | null;
  /** The last read failed in part; what is shown may be out of date. */
  notice: string | null;
  refresh: () => Promise<void>;
  refreshJobs: () => Promise<void>;
}

const ACTIVE_POLL_MS = 2000;
const IDLE_POLL_MS = 8000;
const HIDDEN_POLL_MS = 15_000;

/** The films, jobs and queue of the work folder, kept up to date by polling. */
export function useWorkspace({
  enabled,
  paths,
  selectedFilmPath,
  activeTestFilmId,
}: UseWorkspaceOptions): WorkspaceState {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot>(EMPTY_WORKSPACE);
  const [refreshing, setRefreshing] = useState(enabled);
  const [loadedPaths, setLoadedPaths] = useState<BridgeSettings | null>(null);
  /** The newest snapshot, for the pollers; `update` keeps both in step. */
  const latest = useRef(snapshot);
  const selectedPath = useRef(selectedFilmPath);
  selectedPath.current = selectedFilmPath;
  const marks = useRef(new Map<string, FilmPollMark>());

  const update = useCallback((change: (current: WorkspaceSnapshot) => WorkspaceSnapshot) => {
    const next = change(latest.current);
    if (next === latest.current) return;
    latest.current = next;
    setSnapshot(next);
  }, []);

  const applyJobs = useCallback(
    (found: EngineJob[]) => {
      const jobs = workDirJobs(found, paths.workDir, latest.current.knownFolders);
      const changed = jobSignature(jobs) !== jobSignature(latest.current.jobs);
      if (changed || suspendedSignature(jobs) !== suspendedSignature(latest.current.jobs)) {
        update((current) => ({ ...current, jobs }));
      }
      return changed;
    },
    [paths.workDir, update],
  );

  // One loader per configuration: other folders must not inherit these films.
  const { load, attach } = useMemo(() => {
    let disposed = true;
    let started = false;
    let failures = 0;
    let retry: number | undefined;
    const run = singleFlight(async () => {
      if (disposed) return;
      window.clearTimeout(retry);
      setRefreshing(true);
      const next = await loadWorkspace(paths, started ? latest.current : EMPTY_WORKSPACE);
      if (disposed) return;
      started = true;
      update(() => next);
      setLoadedPaths(paths);
      setRefreshing(false);
      failures = next.error || next.notice ? failures + 1 : 0;
      if (failures) retry = window.setTimeout(() => void run(), retryDelay(failures));
    });
    return {
      load: run,
      attach: () => {
        disposed = false;
        return () => {
          disposed = true;
          window.clearTimeout(retry);
        };
      },
    };
  }, [paths, update]);

  const refresh = useCallback(async () => {
    if (enabled) await load();
  }, [enabled, load]);

  const refreshJobs = useCallback(async () => {
    if (enabled) applyJobs(await loadEngineJobs(paths.workDir, paths.filmPy));
  }, [applyJobs, enabled, paths.filmPy, paths.workDir]);

  useEffect(() => {
    if (!enabled) {
      setRefreshing(false);
      return;
    }
    marks.current.clear();
    const detach = attach();
    void load();
    return detach;
  }, [attach, enabled, load]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timer: number | undefined;
    let running = false;

    const pollQueue = async () => {
      const next = await readQueue(paths.workDir);
      if (cancelled) return;
      update((current) =>
        JSON.stringify(current.queue) === JSON.stringify(next) ? current : { ...current, queue: next },
      );
    };

    /** Re-read one film as far as its files changed. */
    const pollFilm = async (path: string, stamps: FilmPollStampsEntry | undefined, active: boolean) => {
      const selected = path === selectedPath.current;
      const mark = marks.current.get(path) ?? null;
      const now = Date.now();
      const known =
        stamps && !stamps.error && stamps.stateStamp !== null && stamps.bundleStamp !== null
          ? { stateStamp: stamps.stateStamp, bundleStamp: stamps.bundleStamp }
          : null;
      const plan = known
        ? planFilmPoll(mark, known, { active, selected, now })
        : { readBundle: true, refreshState: selected };
      const [bundle, state] = await Promise.all([
        plan.readBundle ? readFilmBundle(path).catch(() => null) : null,
        plan.refreshState
          ? loadEngineState(paths.python, paths.filmPy, path, true).then(
              (payload) => findEngineFilm(payload.films, "", path) ?? payload.films[0] ?? null,
              () => null,
            )
          : null,
      ]);
      if (cancelled) return;
      if (bundle || state) {
        update((current) => {
          const index = current.sources.findIndex((source) => source.folder.path === path);
          if (index < 0) return current;
          const before = current.sources[index];
          const next = keepSource(before, {
            folder: before.folder,
            bundle: bundle ?? before.bundle,
            state: state ?? before.state,
          });
          if (next === before) return current;
          const sources = [...current.sources];
          sources[index] = next;
          return { ...current, sources };
        });
      }
      if (!known) return;
      // A failed read keeps its old stamp, so the next tick tries it again.
      marks.current.set(path, {
        bundleStamp: plan.readBundle && !bundle ? (mark?.bundleStamp ?? "") : known.bundleStamp,
        stateStamp: plan.refreshState && !state ? (mark?.stateStamp ?? "") : known.stateStamp,
        stateAt: state || !mark ? now : mark.stateAt,
      });
    };

    const pollFilms = async () => {
      const { sources, jobs } = latest.current;
      const active = sources.filter((source: FilmSource) =>
        jobs.some((job) => jobMatchesFilm(job, source.folder)),
      );
      const wanted = new Set(active.map((source) => source.folder.path));
      if (selectedPath.current) wanted.add(selectedPath.current);
      for (const path of marks.current.keys()) if (!wanted.has(path)) marks.current.delete(path);
      if (!wanted.size) return;
      const paths = [...wanted];
      const stamps = await filmPollStampsMany(paths).catch(() => []);
      if (cancelled) return;
      await Promise.all(
        paths.map((path) =>
          pollFilm(path, stamps.find((entry) => entry.filmDir === path), jobs.length > 0),
        ),
      );
    };

    const tick = async () => {
      if (cancelled || running) return;
      running = true;
      try {
        // A failed poll is transient: keep what is shown and try again.
        const changed = await loadEngineJobs(paths.workDir, paths.filmPy).then(applyJobs, () => false);
        if (cancelled) return;
        if (changed) window.setTimeout(() => !cancelled && void load(), 400);
        await pollQueue().catch(() => {});
        // A batch creates its films one by one: show each as soon as it is there.
        const { listing } = latest.current;
        const folders = listing ? await listFilms(paths.workDir).catch(() => null) : null;
        if (!cancelled && folders && listing === latest.current.listing && listingOf(folders) !== listing) void load();
        if (!cancelled && !document.hidden) await pollFilms();
      } finally {
        running = false;
        if (!cancelled) {
          const delay = latest.current.jobs.length ? ACTIVE_POLL_MS : IDLE_POLL_MS;
          timer = window.setTimeout(() => void tick(), document.hidden ? HIDDEN_POLL_MS : delay);
        }
      }
    };

    const onVisibility = () => {
      if (document.hidden) return;
      window.clearTimeout(timer);
      void tick();
    };

    document.addEventListener("visibilitychange", onVisibility);
    void tick();
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearTimeout(timer);
    };
  }, [applyJobs, enabled, load, paths, selectedFilmPath, update]);

  const mapFilms = useRef(createFilmMapper());
  const films = useMemo(
    () => mapFilms.current(snapshot.sources, snapshot.jobs, activeTestFilmId),
    [activeTestFilmId, snapshot.jobs, snapshot.sources],
  );

  return {
    films,
    broken: snapshot.broken,
    jobs: snapshot.jobs,
    queue: snapshot.queue,
    engine: snapshot.engine,
    loading: enabled && loadedPaths !== paths,
    refreshing,
    error: snapshot.error,
    notice: snapshot.notice,
    refresh,
    refreshJobs,
  };
}
