import { useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Button } from "../components/Button";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Field } from "../components/Field";
import { Icon } from "../components/Icon";
import { Modal } from "../components/Modal";
import { NewFilmSettingsForm } from "../components/new-film/NewFilmSettingsForm";
import { SeriesFields } from "../components/new-film/SeriesFields";
import { fileName, ProblemList, SourceTable } from "../components/new-film/SourceTable";
import { TitleMatchDialog, TitleMatchLine } from "../components/new-film/TitleMatch";
import { useFileDrop } from "../components/new-film/useFileDrop";
import { useNameRows, type FormRow, type SuggestNames } from "../components/new-film/useNameRows";
import type { Film } from "../data/types";
import { normalizeCrfList } from "../lib/batch";
import { cx } from "../lib/cx";
import { errorText } from "../lib/errors";
import {
  codecForSources,
  DEFAULT_NEW_FILM_BITRATE,
  defaultAfterCreate,
  isValidNewFilmBitrate,
  isValidNewFilmCrf,
  loadNewFilmPrefs,
  NEW_FILM_VIDEO_EXTENSIONS,
  type NewFilmSettings,
  type Recipe,
  type ReleaseGroups,
} from "../lib/newFilm";
import { nameProblems, rowName } from "../lib/releaseName";
import { loadTestList } from "../lib/testList";
import { lookupTitle, type LookupTitle } from "../lib/titleMatch";

/** Everything the dialog holds, so a failed creation can be edited again. */
export interface NewFilmForm {
  rows: FormRow[];
  settings: NewFilmSettings;
}

interface NewFilmDialogProps {
  /** Files dropped on the window. */
  initialFiles: string[];
  /** A creation to correct. */
  initialForm: NewFilmForm | null;
  films: Film[];
  features: ReadonlySet<string>;
  suggestNames: SuggestNames;
  /** Releases kept after their folder was deleted. */
  readRecipes?: () => Promise<Recipe[]>;
  /** Empty: titles are not searched. */
  tmdbApiKey: string;
  /** The user's release groups. */
  groups?: ReleaseGroups;
  /** Another creation runs; the form can be filled in, but not started. */
  running: boolean;
  onShowProgress: () => void;
  onSubmit: (form: NewFilmForm) => Promise<boolean>;
  onClose: () => void;
}

function firstSettings(testsSupported: boolean): NewFilmSettings {
  const prefs = loadNewFilmPrefs();
  return {
    ...prefs,
    crf: "19",
    bitrate: DEFAULT_NEW_FILM_BITRATE,
    after: defaultAfterCreate(prefs.tier, testsSupported),
    tests: loadTestList(true),
    copyFrom: "",
  };
}

function submitLabel(count: number, after: NewFilmSettings["after"]): string {
  const films = count > 1 ? `Create ${count} films` : "Create film";
  if (after === "tests") return `${films} and queue tests`;
  if (after === "encode") return `${films} and queue ${count > 1 ? "encodes" : "encode"}`;
  return films;
}

/** Create one film or a whole series from source files. */
export function NewFilmDialog({
  initialFiles,
  initialForm,
  films,
  features,
  suggestNames,
  readRecipes,
  tmdbApiKey,
  groups,
  running,
  onShowProgress,
  onSubmit,
  onClose,
}: NewFilmDialogProps) {
  const testsSupported = features.has("queue_tests_on_create");
  const namesSupported = features.has("suggest_names") && features.has("newbatch_plan");
  const [settings, setSettings] = useState<NewFilmSettings>(
    () => initialForm?.settings ?? firstSettings(testsSupported),
  );
  const [touched, setTouched] = useState(initialForm !== null);
  const [afterChosen, setAfterChosen] = useState(initialForm !== null);
  /** Until the user picks one, the codec follows the files. */
  const [codecChosen, setCodecChosen] = useState(initialForm !== null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [starting, setStarting] = useState(false);
  /** The file whose film is being chosen by hand. */
  const [choosing, setChoosing] = useState<string | null>(null);
  const lookup = useMemo<LookupTitle | null>(
    () => (tmdbApiKey.trim() ? (query) => lookupTitle(tmdbApiKey, query) : null),
    [tmdbApiKey],
  );

  const names = useNameRows({
    initialRows: initialForm?.rows ?? [],
    initialFiles,
    codec: settings.codec,
    tier: settings.tier,
    suggest: namesSupported ? suggestNames : null,
    lookup,
    groups,
  });
  const { rows, addFiles } = names;
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const historySupported = features.has("history");
  useEffect(() => {
    if (!historySupported || !readRecipes) return;
    let current = true;
    // Without the list the form still works: it only offers the films that are there.
    readRecipes().then((all) => current && setRecipes(all.filter((recipe) => !recipe.folder)), () => undefined);
    return () => {
      current = false;
    };
  }, [historySupported, readRecipes]);
  const fitting = namesSupported && !codecChosen ? codecForSources(rows) : null;
  useEffect(() => {
    if (fitting) setSettings((current) => (current.codec === fitting ? current : { ...current, codec: fitting }));
  }, [fitting]);
  const choosingRow = rows.find((row) => row.src === choosing);
  const single = rows.length === 1;
  const several = rows.length > 1;
  const isSeries = rows.some((row) => row.season || row.episode);

  const existing = useMemo(() => new Set(films.map((film) => film.id.toLowerCase())), [films]);
  const problems = useMemo(
    () => (namesSupported ? nameProblems(rows, existing) : rows.map(() => [])),
    [existing, namesSupported, rows],
  );
  // Said once when it is true of every film.
  const readable = problems.filter((_, index) => rows[index].error === null);
  const shared =
    readable.length > 1
      ? readable[0].filter(({ text, blocking }) => !blocking && readable.every((list) => list.some((item) => item.text === text)))
      : [];
  const toFix = problems.flatMap((list, index) => (list.some((problem) => problem.blocking) ? [index + 1] : []));
  const blocked = toFix.length;
  const reading = rows.filter((row) => row.reading).length;

  const change = (patch: Partial<NewFilmSettings>) => {
    setTouched(true);
    if (patch.after) setAfterChosen(true);
    if (patch.codec) setCodecChosen(true);
    setSettings((current) => {
      const next = { ...current, ...patch };
      if (patch.tier && (!afterChosen || (patch.tier === "compact" && next.after === "tests"))) {
        next.after = defaultAfterCreate(patch.tier, testsSupported);
      }
      return next;
    });
  };

  const accept = (paths: string[]) => {
    setPickError(null);
    addFiles(paths);
  };
  const dragOver = useFileDrop(() => true, accept);
  const pick = async () => {
    try {
      const picked = await open({
        multiple: true,
        directory: false,
        filters: [{ name: "Video", extensions: NEW_FILM_VIDEO_EXTENSIONS }],
      });
      if (picked) accept(Array.isArray(picked) ? picked : [picked]);
    } catch (caught) {
      setPickError(errorText(caught, "Could not open the file picker."));
    }
  };

  const rateValid =
    settings.tier === "compact"
      ? isValidNewFilmBitrate(settings.bitrate)
      : settings.after === "tests"
        ? normalizeCrfList(settings.tests) !== null
        : isValidNewFilmCrf(settings.crf);
  const canCreate = rows.length > 0 && !reading && !blocked && rateValid && !running && !starting;

  const requestClose = () => {
    if (touched || rows.length) setConfirmClose(true);
    else onClose();
  };
  const submit = async () => {
    if (!canCreate) return;
    setStarting(true);
    // On success the parent replaces this dialog with the progress.
    const started = await onSubmit({
      rows,
      settings: { ...settings, tests: normalizeCrfList(settings.tests) ?? "auto" },
    });
    if (!started) setStarting(false);
  };

  const status = reading
      ? `Reading ${reading} ${reading === 1 ? "file" : "files"}…`
      : blocked
        ? single
          ? rows[0].error
            ? "Choose another file."
            : "Fix the name to continue."
          : `${blocked === 1 ? "Film" : "Films"} ${toFix.join(", ")} ${blocked === 1 ? "needs" : "need"} a fix.`
        : shared.length
          ? `All films: ${shared.map((item) => item.text).join(" ")}`
          : "";

  return (
    <>
      <Modal
        labelledBy="new-film-title"
        className={cx("nf-modal", several && "is-wide", dragOver && "is-over")}
        onClose={requestClose}>
        <div className="mhead">
          <h2 id="new-film-title">{several ? `Create ${rows.length} films` : "Create film"}</h2>
          {several ? (
            <Button size="sm" onClick={() => void pick()}>
              Add files
            </Button>
          ) : null}
          <button className="x" type="button" aria-label="Close" onClick={requestClose}>
            <Icon name="close" size={15} strokeWidth={2} />
          </button>
        </div>
        <div className="mbody">
          {several ? null : (
            <div className={cx("nf-source", !single && "is-empty")}>
              {single ? (
                <span className="nf-picked" title={rows[0].src}>
                  {fileName(rows[0].src)}
                </span>
              ) : (
                <span>
                  <b>Drop video files here</b>
                  <small>One film per file. Several episodes at once are fine.</small>
                </span>
              )}
              <Button data-autofocus variant={single ? "default" : "primary"} onClick={() => void pick()}>
                {single ? "Add files" : "Choose files"}
              </Button>
            </div>
          )}
          {pickError ? (
            <p className="nf-error" role="alert">
              {pickError}
            </p>
          ) : null}

          {single && namesSupported ? (
            <Field label="Release name" htmlFor="nf-name" className="nf-single">
              <input
                id="nf-name"
                className="inp"
                value={rows[0].typedName ?? (rows[0].reading || rows[0].error ? "" : rowName(rows[0]))}
                placeholder={rows[0].reading ? "Reading the file…" : undefined}
                disabled={rows[0].error !== null}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => names.setTypedName(event.target.value)}
              />
              <span className="nf-name">
                <ProblemList problems={problems[0]} />
                <TitleMatchLine row={rows[0]} file={fileName(rows[0].src)} onPick={names.setPick} onChoose={setChoosing} />
              </span>
            </Field>
          ) : null}

          {several && namesSupported ? (
            <>
              {isSeries ? (
                <SeriesFields names={names} />
              ) : (
                <label className="check nf-episodes">
                  <input
                    type="checkbox"
                    checked={names.series}
                    onChange={(event) => names.setSeries(event.target.checked)}
                  />
                  These files are episodes of one series
                </label>
              )}
              <SourceTable
                names={names}
                onChoose={setChoosing}
                problems={problems.map((list) => list.filter((item) => !shared.some(({ text }) => text === item.text)))}
              />
            </>
          ) : null}
          {several && !namesSupported ? (
            <ol className="nf-plain">
              {rows.map((row) => (
                <li key={row.src} title={row.src}>
                  {fileName(row.src)}
                  <button
                    type="button"
                    className="row-expander"
                    aria-label={`Remove ${fileName(row.src)}`}
                    onClick={() => names.remove(row.src)}
                  >
                    <Icon name="close" size={11} strokeWidth={1.6} />
                  </button>
                </li>
              ))}
            </ol>
          ) : null}

          <NewFilmSettingsForm
            settings={settings}
            onChange={change}
            single={rows.length < 2}
            films={films}
            testsSupported={testsSupported}
            copySupported={features.has("copy_settings")}
            recipes={recipes}
          />

          <div className="mfoot">
            <span className={cx("nf-status", blocked > 0 && "is-warn")} role="status">
              {running ? (
                <>
                  Other films are being created. <button type="button" className="batch-link" onClick={onShowProgress}>Show progress</button>
                </>
              ) : (
                status
              )}
            </span>
            <Button variant="ghost" onClick={requestClose}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!canCreate} onClick={() => void submit()}>
              {starting ? "Starting…" : submitLabel(rows.length, settings.after)}
            </Button>
          </div>
        </div>
      </Modal>
      {choosingRow ? (
        <TitleMatchDialog
          row={choosingRow}
          file={fileName(choosingRow.src)}
          apiKey={tmdbApiKey}
          onPick={(pick) => {
            names.setPick(choosingRow.src, pick);
            setChoosing(null);
          }}
          onClose={() => setChoosing(null)}
        />
      ) : null}
      {confirmClose ? (
        <ConfirmDialog
          title="Discard new film?"
          description="The files and settings in this form will be lost. Nothing was created."
          confirmLabel="Discard"
          danger
          onConfirm={() => {
            setConfirmClose(false);
            onClose();
          }}
          onClose={() => setConfirmClose(false)}
        />
      ) : null}
    </>
  );
}
