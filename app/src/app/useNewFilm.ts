import { useCallback, useEffect, useRef, useState } from "react";
import type { Film } from "../data/types";
import type { VsviewController } from "./useVsviewLoad";
import { IS_DESKTOP, readActionLog } from "../lib/bridge";
import { createdFilmId, parseCreateLog, type CreateItem } from "../lib/createLog";
import { errorText } from "../lib/errors";
import { normalizeActionLog } from "../lib/logText";
import { isAnyModalOpen } from "../lib/modalStack";
import { buildNewFilmArgs, saveNewFilmPrefs, type AfterCreate } from "../lib/newFilm";
import { joinPath } from "../lib/platform";
import { rowName } from "../lib/releaseName";
import { resultTags } from "../lib/tmdb";
import { saveTestList } from "../lib/testList";
import type { NewFilmForm } from "../screens/NewFilmDialog";
import { importSourceSubtitlesArgs } from "./filmCommands";
import type { ActionTarget, RunningAction } from "./types";
import type { ActionResult, StartAction } from "./useJobRunner";

/** Stands for a film that has no folder yet. */
export const NEW_FILM_ID = "__new__";

/** One run of film newbatch (or film new), from the form to its summary. */
export interface Creation {
  form: NewFilmForm;
  sources: string[];
  /** Release names, in the order of the sources; empty when the engine names the films. */
  names: string[];
  after: AfterCreate;
  /** film.py imports the source subtitles itself, except after `film new`. */
  importsSubtitles: boolean;
  /** Film ids that existed before. */
  known: ReadonlySet<string>;
  /** The outcome per file; null while it runs. */
  items: CreateItem[] | null;
  logPath: string | null;
  /** The progress or the summary is on screen. */
  visible: boolean;
}

interface FilmCreationOptions {
  films: Film[];
  vsview: string;
  openFilm: (filmId: string) => void;
  pushToast: (message: string) => void;
  openVsView: VsviewController["open"];
}

export type FilmCreationController = ReturnType<typeof useFilmCreation>;

/** The film creation in progress, and what still has to happen after it. */
export function useFilmCreation({ films, vsview, openFilm, pushToast, openVsView }: FilmCreationOptions) {
  const [creation, setCreation] = useState<Creation | null>(null);
  const latest = useRef(creation);
  latest.current = creation;
  const [queueStartRequests, setQueueStartRequests] = useState(0);
  const [subtitleImport, setSubtitleImport] = useState<ActionTarget | null>(null);
  /** A single new film to show as soon as it is in the list; null id: the first one that was not there before. */
  const [arrival, setArrival] = useState<{ id: string | null; creation: Creation; show: boolean } | null>(null);

  const hide = useCallback(
    () => setCreation((current) => (current?.items ? null : current && { ...current, visible: false })),
    [],
  );
  const show = useCallback(() => setCreation((current) => current && { ...current, visible: true }), []);

  const settle = useCallback((action: RunningAction, result: ActionResult) => {
    if (action.kind !== "new") return;
    const done = latest.current;
    if (!done) return;
    void (async () => {
      const log = (await readActionLog(action.logPath).catch(() => null)) ?? "";
      const items = parseCreateLog(normalizeActionLog(log), done.sources, result.exit);
      if (result.accepted && done.after !== "nothing") setQueueStartRequests((value) => value + 1);
      const watched = latest.current?.visible ?? false;
      if (done.sources.length === 1 && result.ok) {
        setArrival({ id: createdFilmId(items[0]), creation: done, show: watched });
        setCreation(null);
        return;
      }
      if (result.cancelled) {
        setCreation(null);
        return;
      }
      // A summary with failures comes back once, unless the user is in another dialog.
      const failed = items.some((item) => item.state === "failed");
      setCreation({ ...done, items, logPath: action.logPath, visible: watched || (failed && !isAnyModalOpen()) });
    })();
  }, []);

  useEffect(() => {
    if (!arrival) return;
    const { id, creation: done, show: showFilm } = arrival;
    const film = films.find((item) => (id ? item.id === id : !done.known.has(item.id)));
    if (!film) return;
    setArrival(null);
    // Hidden progress means the user went on with something else.
    if (showFilm) openFilm(film.id);
    if (!film.path || !IS_DESKTOP) return;
    if (!done.importsSubtitles) {
      setSubtitleImport({ filmId: film.id, filmTitle: film.title, cwd: film.path });
    }
    if (done.form.settings.openAfter) {
      void openVsView(vsview, joinPath(film.path, "video.vpy")).catch((caught: unknown) => {
        pushToast(`Could not open VSView: ${errorText(caught)}`);
      });
    }
  }, [arrival, films, openFilm, openVsView, pushToast, vsview]);

  return {
    creation,
    begin: setCreation,
    settle,
    hide,
    show,
    queueStartRequests,
    takeQueueStartRequests: useCallback(() => setQueueStartRequests(0), []),
    subtitleImport,
    takeSubtitleImport: useCallback(() => setSubtitleImport(null), []),
  };
}

interface StartCreationOptions {
  controller: FilmCreationController;
  films: Film[];
  workDir: string;
  engineReady: boolean;
  features: ReadonlySet<string>;
  startAction: StartAction;
}

/** Starts a creation from the form, and imports the subtitles that `film new` leaves out. */
export function useStartCreation({
  controller,
  films,
  workDir,
  engineReady,
  features,
  startAction,
}: StartCreationOptions): (form: NewFilmForm) => Promise<boolean> {
  const { begin, subtitleImport, takeSubtitleImport } = controller;

  useEffect(() => {
    if (!subtitleImport || !IS_DESKTOP || !engineReady) return;
    takeSubtitleImport();
    void startAction("Import source subtitles", "write", importSourceSubtitlesArgs(subtitleImport.cwd), {
      target: subtitleImport,
    });
  }, [engineReady, startAction, subtitleImport, takeSubtitleImport]);

  return useCallback(
    async (form: NewFilmForm) => {
      const { rows, settings } = form;
      const plan = features.has("newbatch_plan");
      const named = plan && features.has("suggest_names");
      const names = named ? rows.map(rowName) : [];
      const sources = rows.map((row) => row.src);
      const args = buildNewFilmArgs(
        rows.map(({ src, match }, index) => {
          const tags = match?.pick && features.has("newbatch_tags") ? resultTags(match.pick.result) : null;
          // The engine keeps the IDs only as a pair.
          return {
            src,
            name: names[index] ?? null,
            tags: tags?.imdb ? tags : null,
            language: features.has("newbatch_language") ? match?.pick?.result.originalLanguage : undefined,
          };
        }),
        settings,
        plan,
      );
      const several = rows.length > 1;
      const started = await startAction(several ? `Create films (${rows.length})` : "Create film", "new", args, {
        target: {
          filmId: NEW_FILM_ID,
          filmTitle: several ? `${rows.length} files` : (names[0] ?? sources[0].split(/[\\/]/).pop() ?? "Film"),
          cwd: workDir,
        },
      });
      if (!started) return false;
      saveNewFilmPrefs(settings);
      if (settings.after === "tests") saveTestList(settings.tests);
      begin({
        form,
        sources,
        names,
        after: settings.after,
        importsSubtitles: args[0] === "newbatch" || settings.after !== "nothing",
        known: new Set(films.map((film) => film.id)),
        items: null,
        logPath: null,
        visible: true,
      });
      return true;
    },
    [begin, features, films, startAction, workDir],
  );
}
