import type { Film } from "../data/types";
import type { EngineJob } from "./bridge";
import { jobPhaseForFilm } from "./film-mapping/jobs";
import { mapLiveFilm } from "./filmMapping";
import type { FilmSource } from "./workspaceLoad";

type Phase = ReturnType<typeof jobPhaseForFilm>;

/**
 * Maps film sources to films and remembers the result per source, so a poll
 * that changes one film gives a new object for that film only.
 */
export function createFilmMapper() {
  const cache = new WeakMap<FilmSource, { phase: Phase; film: Film | null }>();
  let last: Film[] = [];

  const mapOne = (source: FilmSource, jobs: EngineJob[], testing: boolean): Film | null => {
    const phase = testing ? "test" : jobPhaseForFilm(jobs, source.folder, source.state);
    const known = cache.get(source);
    if (known && known.phase === phase) return known.film;
    let film: Film | null = null;
    try {
      film = mapLiveFilm(source.folder, source.bundle, source.state, jobs, Date.now(), phase);
    } catch {
      // Keep the rest of the list usable when one folder is malformed.
    }
    cache.set(source, { phase, film });
    return film;
  };

  return (sources: FilmSource[], jobs: EngineJob[], testingFolder?: string): Film[] => {
    const films = sources
      .map((source) => mapOne(source, jobs, testingFolder === source.folder.folder))
      .filter((film): film is Film => film !== null)
      .sort(byActivity);
    if (films.length !== last.length || films.some((film, index) => film !== last[index])) {
      last = films;
    }
    return last;
  };
}

function byActivity(a: Film, b: Film): number {
  return (
    Number(!a.jobPhase) - Number(!b.jobPhase) ||
    Number(a.section !== "working") - Number(b.section !== "working") ||
    (b.modified ?? 0) - (a.modified ?? 0) ||
    a.title.localeCompare(b.title)
  );
}
