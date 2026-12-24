import { useEffect, useState } from "react";
import { DEMO_FILMS } from "../data/fixtures";
import { IS_DESKTOP } from "../lib/bridge";
import type { BridgeSettings } from "../lib/settings";
import { useWorkspace } from "../lib/useWorkspace";
import type { RunningAction } from "./types";

interface FilmLibraryOptions {
  enabled: boolean;
  paths: BridgeSettings;
  runningAction: RunningAction | null;
}

/** The films on disk (or the demo films) and which one is selected. */
export function useFilmLibrary({ enabled, paths, runningAction }: FilmLibraryOptions) {
  const [selectedFilmId, setSelectedFilmId] = useState<string | null>(
    IS_DESKTOP ? null : DEMO_FILMS[0].id,
  );
  const [selectedFilmPath, setSelectedFilmPath] = useState<string | undefined>(undefined);
  const workspace = useWorkspace({
    enabled,
    paths,
    selectedFilmPath,
    activeTestFilmId: runningAction?.kind === "test" ? runningAction.filmId : undefined,
  });
  const films = IS_DESKTOP ? workspace.films : DEMO_FILMS;
  const selectedFilm = films.find((film) => film.id === selectedFilmId) ?? films[0];

  useEffect(() => {
    if (!films.length) return;
    if (!selectedFilmId || !films.some((film) => film.id === selectedFilmId)) {
      setSelectedFilmId(films[0].id);
    }
  }, [films, selectedFilmId]);

  useEffect(() => {
    const nextPath = selectedFilm?.path;
    setSelectedFilmPath((current) => (current === nextPath ? current : nextPath));
  }, [selectedFilm?.path]);

  return {
    workspace,
    films,
    selectedFilm: selectedFilm as typeof selectedFilm | undefined,
    selectedFilmId,
    setSelectedFilmId,
  };
}
