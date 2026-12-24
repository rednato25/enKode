import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BatchActions } from "../app/useBatchActions";
import type { BatchRequest } from "../app/useNavigation";
import { filmCount } from "../components/batch/BatchDialog";
import { BatchTable } from "../components/batch/BatchTable";
import { CopySettingsDialog } from "../components/batch/CopySettingsDialog";
import { QueueEncodesDialog, type EncodeCandidate } from "../components/batch/QueueEncodesDialog";
import { QueueTestsDialog } from "../components/batch/QueueTestsDialog";
import { useBatchSelection } from "../components/batch/useBatchSelection";
import { useRateDrafts } from "../components/batch/useRateDrafts";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { Segmented } from "../components/Segmented";
import type { Film } from "../data/types";
import {
  batchGroups,
  queuePlaces,
  rateEditable,
  recommendedCrf,
  savedRate,
  type BatchFilter,
} from "../lib/batch";
import type { QueueInfo } from "../lib/bridge";
import { useEditorRegistration } from "../lib/editorGuard";
import { formatDecimal } from "../lib/film-mapping/format";
import { filmLabel } from "../lib/series";

export interface BatchScreenProps {
  request: BatchRequest;
  films: Film[];
  queue: QueueInfo | null;
  engineReady: boolean;
  engineFeatures: ReadonlySet<string>;
  actions: BatchActions;
  onOpenFilm: (filmId: string) => void;
  pushToast: (message: string) => void;
}

type DialogKind = "tests" | "encodes" | "copy";

/** Tests, CRFs and encodes of several films in one table. */
export function BatchScreen({
  request,
  films,
  queue,
  engineReady,
  engineFeatures,
  actions,
  onOpenFilm,
  pushToast,
}: BatchScreenProps) {
  const [filter, setFilter] = useState<BatchFilter>("active");
  const [dialog, setDialog] = useState<{ kind: DialogKind; films: Film[] } | null>(null);
  const [saving, setSaving] = useState(false);
  const { drafts, pending, setDraft, setMany: setDrafts, clearDraft, clearAll } = useRateDrafts(films);

  const groups = useMemo(() => batchGroups(films, filter), [films, filter]);
  const counts = useMemo(() => {
    const onDisk = films.filter((film) => film.path);
    const finished = onDisk.filter((film) => film.section === "finished").length;
    return { active: onDisk.length - finished, finished, all: onDisk.length };
  }, [films]);
  const places = useMemo(() => queuePlaces(queue?.txt, films), [films, queue?.txt]);
  const selection = useBatchSelection(groups, request);
  const { ids, selectedIds } = selection;
  const selectedFilms = useMemo(() => {
    const byId = new Map(films.map((film) => [film.id, film]));
    return selectedIds.map((id) => byId.get(id)!);
  }, [films, selectedIds]);

  // ------------------------------------------------------------ saving
  const canSave = engineReady && !saving && pending.every((entry) => entry.valid);
  const save = async () => {
    setSaving(true);
    const errors = await actions.saveRates(pending);
    setSaving(false);
    for (const { film } of pending) if (!errors.has(film.id)) clearDraft(film.id);
    if (errors.size) {
      const [id, error] = [...errors][0];
      const more = errors.size > 1 ? ` (${errors.size - 1} more failed)` : "";
      pushToast(`${filmLabel(films.find((film) => film.id === id)!)} was not saved: ${error}${more}`);
      return false;
    }
    pushToast(`Saved for ${filmCount(pending.length)}.`);
    return true;
  };
  useEditorRegistration({ dirty: pending.length > 0, canSave, label: "Batch CRFs", save, discard: clearAll });

  // ------------------------------------------------------------ dialogs
  const openDialog = useCallback((kind: DialogKind, targets: Film[]) => setDialog({ kind, films: targets }), []);
  const closeDialog = () => setDialog(null);
  const finishDialog = (message: string) => {
    setDialog(null);
    pushToast(message);
  };

  // The sidebar can ask for a step on the films it selected.
  const handled = useRef<BatchRequest | null>(null);
  useEffect(() => {
    if (handled.current === request) return;
    handled.current = request;
    const targets = request.filmIds.flatMap((id) => films.find((film) => film.id === id) ?? []);
    if (targets.some((film) => film.section === "finished")) setFilter("all");
    if (targets.length && request.intent) openDialog(request.intent, targets);
  }, [films, openDialog, request]);

  const encodeCandidates = (targets: Film[]) => {
    const order = (film: Film) => ids.indexOf(film.id);
    const candidates: EncodeCandidate[] = [];
    const encoded: string[] = [];
    const waiting: string[] = [];
    for (const film of [...targets].sort((left, right) => order(left) - order(right))) {
      if (!rateEditable(film)) encoded.push(filmLabel(film));
      else if (places.get(film.id)?.encode) waiting.push(filmLabel(film));
      else candidates.push({ film, text: drafts[film.id] ?? savedRate(film), typed: film.id in drafts });
    }
    const leftOut = [
      encoded.length ? `Already encoded or encoding: ${encoded.join(", ")}.` : "",
      waiting.length ? `Already in the queue: ${waiting.join(", ")}.` : "",
    ].filter(Boolean);
    return { candidates, leftOut };
  };

  const filmsRef = useRef(films);
  filmsRef.current = films;
  const queueTestsOf = useCallback(
    (id: string) => openDialog("tests", filmsRef.current.filter((film) => film.id === id)),
    [openDialog],
  );

  // ------------------------------------------------------------ bulk actions
  const nothing = selectedFilms.length === 0;
  const blocked = !engineReady ? "Engine not ready." : nothing ? "Select films first." : undefined;
  const recommended = selectedFilms.filter((film) => rateEditable(film) && recommendedCrf(film) !== null);
  const fillRecommended = () =>
    setDrafts(Object.fromEntries(recommended.map((film) => [film.id, formatDecimal(recommendedCrf(film)!, 1)])));

  return (
    <div className="batch">
      <div className="batch-head">
        <h1 className="queuetitle">Batch</h1>
        <span className="batch-count" role="status">
          {nothing ? filmCount(ids.length) : `${selectedFilms.length} of ${filmCount(ids.length)} selected`}
        </span>
        <div className="spacer" />
        <Segmented
          label="Films to show"
          options={[
            { value: "active", label: `In progress ${counts.active}` },
            { value: "finished", label: `Finished ${counts.finished}` },
            { value: "all", label: `All ${counts.all}` },
          ]}
          value={filter}
          onChange={(value) => setFilter(value as BatchFilter)}
        />
      </div>

      <div className="batch-bar" role="group" aria-label="Actions on the selected films">
        <Button disabled={Boolean(blocked)} title={blocked} onClick={() => openDialog("tests", selectedFilms)}>
          Queue tests…
        </Button>
        <Button
          disabled={Boolean(blocked) || !recommended.length}
          title={
            blocked ??
            (recommended.length
              ? "Puts the recommended CRF in the fields. Nothing is saved."
              : "None of the selected films has a recommended CRF.")
          }
          onClick={fillRecommended}
        >
          Fill recommended
        </Button>
        {engineFeatures.has("copy_settings") ? (
          <Button disabled={Boolean(blocked)} title={blocked} onClick={() => openDialog("copy", selectedFilms)}>
            Copy settings from…
          </Button>
        ) : null}
        <div className="spacer" />
        {pending.length ? (
          <>
            <Button variant="ghost" disabled={saving} onClick={clearAll}>
              Discard
            </Button>
            <Button
              disabled={!canSave}
              title={canSave || saving ? "Ctrl+S" : "Fix the marked values first."}
              onClick={() => void save()}
            >
              {saving ? "Saving…" : `Save ${pending.length} ${pending.length === 1 ? "CRF" : "CRFs"}`}
            </Button>
          </>
        ) : null}
        <Button
          variant="primary"
          disabled={Boolean(blocked)}
          title={blocked ?? "Shows every film with its CRF before anything is queued."}
          onClick={() => openDialog("encodes", selectedFilms)}
        >
          Queue encodes…
        </Button>
      </div>

      {ids.length ? (
        <>
          <BatchTable
            groups={groups}
            selection={selection}
            drafts={drafts}
            places={places}
            onRate={setDraft}
            onRevert={clearDraft}
            onOpenFilm={onOpenFilm}
            onQueueTests={queueTestsOf}
          />
          <p className="note">
            Up and Down move, Enter edits the CRF, Space selects, Right shows the test results.
          </p>
        </>
      ) : (
        <EmptyState
          icon="batch"
          title={filter === "finished" ? "No finished films" : "No films in progress"}
          description={
            filter === "active" && counts.finished
              ? "Every film is encoded. Create films, or show the finished ones."
              : "Films appear here after you create them."
          }
        />
      )}

      {dialog?.kind === "tests" ? (
        <QueueTestsDialog
          films={dialog.films}
          autoSupported={engineFeatures.has("queue_tests_on_create")}
          onQueue={actions.queueTests}
          onClose={closeDialog}
          onDone={finishDialog}
        />
      ) : null}
      {dialog?.kind === "copy" ? (
        <CopySettingsDialog
          targets={dialog.films}
          films={films.filter((film) => film.path)}
          onCopy={actions.copySettings}
          onClose={closeDialog}
        />
      ) : null}
      {dialog?.kind === "encodes" ? (
        <QueueEncodesDialog
          {...encodeCandidates(dialog.films)}
          films={films}
          queuePaused={Boolean(queue?.paused)}
          onCheck={actions.checkFilm}
          onQueue={async (entries) => {
            const errors = await actions.queueEncodes(entries);
            for (const { film } of entries) if (!errors.has(film.id)) clearDraft(film.id);
            return errors;
          }}
          onClose={closeDialog}
          onDone={finishDialog}
        />
      ) : null}
    </div>
  );
}
