import { useCallback, useState } from "react";
import { CreationDialog } from "../components/new-film/CreationDialog";
import { useFileDrop } from "../components/new-film/useFileDrop";
import type { SuggestNames } from "../components/new-film/useNameRows";
import type { Film } from "../data/types";
import { runFilmJson } from "../lib/bridge";
import type { Recipe, ReleaseGroups } from "../lib/newFilm";
import { isAnyModalOpen } from "../lib/modalStack";
import type { NameSuggestion } from "../lib/releaseName";
import type { BridgeSettings } from "../lib/settings";
import { NewFilmDialog, type NewFilmForm } from "../screens/NewFilmDialog";
import type { RunningAction } from "./types";
import type { DialogActions } from "./useAppDialogs";
import type { FilmCreationController } from "./useNewFilm";

interface NewFilmDialogsProps {
  /** The form is open. */
  open: boolean;
  /** Opens the empty form, or says why it cannot. */
  onNewFilm: () => void;
  dialog: DialogActions;
  controller: FilmCreationController;
  /** The running `film newbatch`. */
  creating: RunningAction | null;
  films: Film[];
  features: ReadonlySet<string>;
  paths: BridgeSettings;
  groups?: ReleaseGroups;
  onSubmit: (form: NewFilmForm) => Promise<boolean>;
  onOpenBatch: (filmIds: string[]) => void;
  onOpenFilm: (filmId: string) => void;
}

/** What the form starts with. */
interface FormStart {
  files: string[];
  form: NewFilmForm | null;
}
const EMPTY: FormStart = { files: [], form: null };

/** The Create films form, its progress and summary, and dropping files anywhere on the window. */
export function NewFilmDialogs({
  open,
  onNewFilm,
  dialog,
  controller,
  creating,
  films,
  features,
  paths,
  groups,
  onSubmit,
  onOpenBatch,
  onOpenFilm,
}: NewFilmDialogsProps) {
  const [start, setStart] = useState(EMPTY);
  const { creation, hide, show } = controller;

  const dragOver = useFileDrop(
    () => !isAnyModalOpen(),
    (files) => {
      setStart({ files, form: null });
      onNewFilm();
    },
  );
  const readRecipes = useCallback(
    () => runFilmJson<Recipe[]>(paths.python, paths.filmPy, ["history", "--json"]),
    [paths.python, paths.filmPy],
  );
  const suggestNames = useCallback<SuggestNames>(
    (args) => runFilmJson<NameSuggestion[]>(paths.python, paths.filmPy, args),
    [paths.filmPy, paths.python],
  );
  const leaveForm = () => {
    setStart(EMPTY);
    dialog.close("newFilm");
  };
  const submit = async (form: NewFilmForm) => {
    const started = await onSubmit(form);
    if (started) setStart(EMPTY);
    return started;
  };
  /** Correct the files that failed, with everything that was typed. */
  const retry = (sources: string[]) => {
    if (!creation) return;
    const { form } = creation;
    setStart({ files: [], form: { ...form, rows: form.rows.filter((row) => sources.includes(row.src)) } });
    hide();
    dialog.openNewFilm();
  };

  return (
    <>
      {open ? (
        <NewFilmDialog
          initialFiles={start.files}
          initialForm={start.form}
          films={films}
          features={features}
          suggestNames={suggestNames}
        readRecipes={readRecipes}
          tmdbApiKey={paths.tmdbApiKey}
          groups={groups}
          running={creating !== null}
          onShowProgress={() => {
            leaveForm();
            show();
          }}
          onSubmit={submit}
          onClose={leaveForm}
        />
      ) : null}
      {creation?.visible && !open ? (
        <CreationDialog
          creation={creation}
          logPath={creation.logPath ?? creating?.logPath ?? null}
          onHide={hide}
          onShowLog={(path) =>
            dialog.openLog({ title: "Create films", path, live: creation.items === null, startedAt: creating?.startedAt })
          }
          onOpenBatch={(filmIds) => {
            hide();
            onOpenBatch(filmIds);
          }}
          onOpenFilm={(filmId) => {
            hide();
            onOpenFilm(filmId);
          }}
          onRetry={retry}
        />
      ) : null}
      {dragOver && !open ? (
        <div className="nf-dropzone" aria-hidden="true">
          <span>Drop to create films</span>
        </div>
      ) : null}
    </>
  );
}
