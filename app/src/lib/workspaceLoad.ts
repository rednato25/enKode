import {
  listFilms,
  readFilmBundle,
  readQueue,
  type BrokenFilm,
  type EngineFilmState,
  type EngineJob,
  type FilmBundle,
  type FilmFolder,
  type QueueInfo,
} from "./bridge";
import {
  findEngineFilm,
  loadEngineJobs,
  loadEngineState,
  statusFromEngine,
  type EngineStatus,
} from "./engine";
import { errorText } from "./errors";
import type { BridgeSettings } from "./settings";
import { workDirJobs } from "./workspacePolling";

export interface FilmSource {
  folder: FilmFolder;
  bundle: FilmBundle;
  state: EngineFilmState;
}

/** Everything one full load reads. */
export interface WorkspaceSnapshot {
  sources: FilmSource[];
  /** Folders whose film.json cannot be read. */
  broken: BrokenFilm[];
  jobs: EngineJob[];
  queue: QueueInfo | null;
  engine: EngineStatus;
  knownFolders: Set<string>;
  /** listingOf the folders that were read. */
  listing: string;
  /** Nothing usable was ever read. */
  error: string | null;
  /** Something could not be read; the films shown may be out of date. */
  notice: string | null;
}

export const NOT_CHECKED: EngineStatus = { info: null, ready: false, issues: [], error: null };

export const EMPTY_WORKSPACE: WorkspaceSnapshot = {
  sources: [],
  broken: [],
  jobs: [],
  queue: null,
  engine: NOT_CHECKED,
  knownFolders: new Set(),
  listing: "",
  error: null,
  notice: null,
};

/** Changes when a film folder appears, disappears or gets another film.json. */
export function listingOf(folders: readonly FilmFolder[]): string {
  return folders.map(({ path, modified }) => `${path}|${modified}`).sort().join("\n");
}

const LOAD_ERROR = "Unknown error while reading films.";

type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };

function outcome<T>(promise: Promise<T>): Promise<Outcome<T>> {
  return promise.then(
    (value) => ({ ok: true, value }),
    (caught: unknown) => ({ ok: false, error: errorText(caught, LOAD_ERROR) }),
  );
}

function same(left: unknown, right: unknown): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

/** The previous object when nothing changed, so an unchanged film is neither mapped nor drawn again. */
export function keepSource(previous: FilmSource | undefined, next: FilmSource): FilmSource {
  if (!previous) return next;
  return same(previous.folder, next.folder) && same(previous.bundle, next.bundle) && same(previous.state, next.state)
    ? previous
    : next;
}

/**
 * Read the whole workspace. A read that fails keeps what `previous` had: a busy
 * disk or a restarting engine must never empty the film list or close an editor.
 */
export async function loadWorkspace(
  paths: BridgeSettings,
  previous: WorkspaceSnapshot,
): Promise<WorkspaceSnapshot> {
  const [folderList, queue, state, jobList] = await Promise.all([
    outcome(listFilms(paths.workDir)),
    outcome(readQueue(paths.workDir)),
    outcome(loadEngineState(paths.python, paths.filmPy, undefined, true)),
    outcome(loadEngineJobs(paths.workDir, paths.filmPy)),
  ]);
  const hadFilms = previous.sources.length > 0;
  const knownFolders = folderList.ok
    ? new Set(folderList.value.map((folder) => folder.folder.toLowerCase()))
    : previous.knownFolders;
  const shared = {
    jobs: jobList.ok ? workDirJobs(jobList.value, paths.workDir, knownFolders) : previous.jobs,
    queue: queue.ok ? queue.value : previous.queue,
    knownFolders,
    listing: folderList.ok ? listingOf(folderList.value) : previous.listing,
  };

  if (!folderList.ok || !state.ok) {
    const failed = !folderList.ok ? folderList : (state as { ok: false; error: string });
    const source = folderList.ok ? "state --json: " : "";
    if (hadFilms) {
      return { ...previous, ...shared, error: null, notice: failed.error };
    }
    return {
      ...previous,
      ...shared,
      engine: statusFromEngine(null, [`${source}${failed.error}`], failed.error),
      error: failed.error,
      notice: null,
    };
  }

  const payload = state.value;
  const broken: BrokenFilm[] = [];
  const unread: string[] = [];
  const reportedBroken = new Map((payload.broken ?? []).map((item) => [item.folder.toLowerCase(), item]));
  const read = await Promise.all(
    folderList.value.map(async (folder): Promise<FilmSource | null> => {
      const reported = reportedBroken.get(folder.folder.toLowerCase());
      if (reported) {
        broken.push(reported);
        return null;
      }
      const before = previous.sources.find((item) => item.folder.path === folder.path);
      let filmState = findEngineFilm(payload.films, folder.folder, folder.path);
      if (!filmState) {
        const one = await outcome(loadEngineState(paths.python, paths.filmPy, folder.path, true));
        filmState = one.ok
          ? (findEngineFilm(one.value.films, folder.folder, folder.path) ?? one.value.films[0])
          : undefined;
        if (!filmState && !before) {
          broken.push({
            dir: folder.path,
            folder: folder.folder,
            error: one.ok ? "film.py returned no state for this folder." : one.error,
          });
          return null;
        }
      }
      const bundle = await outcome(readFilmBundle(folder.path));
      if (!bundle.ok || !filmState) {
        if (before) {
          unread.push(folder.folder);
          return before;
        }
        broken.push({
          dir: folder.path,
          folder: folder.folder,
          error: bundle.ok ? LOAD_ERROR : bundle.error,
        });
        return null;
      }
      return keepSource(before, { folder, bundle: bundle.value, state: filmState });
    }),
  );
  const sources = read.filter((source): source is FilmSource => source !== null);

  // The process list decides what may start, so the first load needs it.
  const jobsUnknown = !jobList.ok && !hadFilms;
  const problems = [
    unread.length
      ? `Could not read ${unread.length === 1 ? unread[0] : `${unread.length} film folders`}.`
      : null,
    !jobList.ok && hadFilms ? `Could not list the running jobs: ${jobList.error}` : null,
    !queue.ok ? `Could not read the queue: ${queue.error}` : null,
  ].filter((problem): problem is string => problem !== null);
  return {
    ...shared,
    sources,
    broken,
    engine: statusFromEngine(
      payload.engine,
      jobsUnknown ? [`jobs --json: ${jobList.error}`] : [],
      jobsUnknown ? jobList.error : null,
    ),
    error: null,
    notice: problems.length ? problems.join(" ") : null,
  };
}
