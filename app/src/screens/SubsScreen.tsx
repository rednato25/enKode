import { useEffect, useState } from "react";
import { QUEUE_MUX_HINT } from "../lib/queue";
import type { Film } from "../data/types";
import { Button } from "../components/Button";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { EmptyState } from "../components/EmptyState";
import { Icon } from "../components/Icon";
import { Menu, type MenuItem } from "../components/Menu";
import { SubsBulkDialog } from "../components/subtitles/SubsBulkDialog";
import { SyncPanel, useSubtitleSync, type SyncTools } from "../components/subtitles/SyncPanel";
import { SubtitleTable } from "../components/subtitles/SubtitleTable";
import { useRowSelection } from "../components/subtitles/useRowSelection";
import { useEditorRegistration } from "../lib/editorGuard";
import {
  checkSubtitles,
  matchesSubtitle,
  patchSubtitle,
  subtitleForm,
  subtitleOrigin,
  useSubtitleForm,
  type SubtitlePatch,
} from "../lib/subtitleForm";
import { isRetailOrigin } from "../lib/subtitleOrigin";
import { dropRows, shiftRows, sortSubtitleOrder, type SubtitleSortDirection } from "../lib/subtitles";

interface SubsScreenProps {
  film: Film;
  busy: boolean;
  blockedReason?: string;
  /** Undefined when the engine cannot measure subtitles. */
  syncTools?: SyncTools;
  onSave: (pairs: string[]) => Promise<boolean>;
  onDiscover: () => void;
  onImportSource: () => void;
  onRemux: (pgs: boolean | null) => void;
  /** Set while another film keeps the encoder busy. */
  onQueueMux?: () => void;
  onRemoveSelected: (indexes: number[]) => void;
}

const count = (value: number, one: string) => `${value} ${one}${value === 1 ? "" : "s"}`;

function SubsForm({
  film,
  busy: filmBusy,
  blockedReason,
  syncTools,
  onSave,
  onDiscover,
  onImportSource,
  onRemux,
  onQueueMux,
  onRemoveSelected,
}: SubsScreenProps) {
  const tracks = film.subs ?? [];
  const { form, setForm, version } = useSubtitleForm(tracks);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<SubtitleSortDirection | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [confirmDiscover, setConfirmDiscover] = useState(false);
  /** film.json indexes waiting for the confirmation. */
  const [removing, setRemoving] = useState<number[] | null>(null);
  // Until the saved film is back the edits are still the old ones, and would be sent again.
  const [saving, setSaving] = useState(false);
  const sync = useSubtitleSync(film, syncTools);
  const busy = filmBusy || saving || sync.working === "fix";

  const { drafts, order } = form;
  const filtering = filter.trim() !== "";
  const visible = filtering ? order.filter((index) => matchesSubtitle(tracks[index], drafts[index], filter, film)) : order;
  const selection = useRowSelection(visible);
  const { selected, clear } = selection;
  useEffect(() => {
    // The row numbers mean other tracks now.
    clear();
    setSort(null);
    setRemoving(null);
    setConfirmDiscover(false);
  }, [clear, version]);
  useEffect(clear, [clear, filter]);

  const { errors, pairs } = checkSubtitles(tracks, form);
  const dirty = pairs.length > 0;
  const canSave = !busy && dirty && !errors.length;
  const save = async () => {
    setSaving(true);
    try {
      return await onSave(pairs);
    } finally {
      setSaving(false);
    }
  };
  const discard = () => {
    setForm(() => subtitleForm(tracks));
    setFilter("");
    setSort(null);
    clear();
  };
  useEditorRegistration({ dirty, canSave, label: "Subtitles", save, discard });

  const change = (rows: ReadonlySet<number>, patch: SubtitlePatch) => {
    if (patch.name !== undefined || patch.lang !== undefined || patch.sdh !== undefined) setSort(null);
    setForm((current) => ({
      ...current,
      drafts: current.drafts.map((draft, index) => (rows.has(index) ? patchSubtitle(draft, patch) : draft)),
    }));
  };
  const reorder = (next: (current: number[]) => number[]) => {
    setSort(null);
    setForm((current) => ({ ...current, order: next(current.order) }));
  };
  const sortByName = (direction: SubtitleSortDirection) => {
    const entries = tracks.map((track, index) => ({ ...drafts[index], file: track.file }));
    reorder(() => sortSubtitleOrder(entries, direction));
    setSort(direction);
  };

  const videoReady = Boolean(film.videoReady || film.hasFinal);
  const files = film.subtitleFiles?.length ?? 0;
  const fileTracks = tracks.filter((track) => track.srcId === undefined).length;
  const included = drafts.filter((draft) => draft.enabled).length;
  const retail = tracks.filter((track, index) => isRetailOrigin(subtitleOrigin(track, drafts[index], film))).length;
  const locked = busy
    ? "Wait for the running action to finish."
    : dirty
      ? "Save or discard the changes first."
      : undefined;
  const codes = (sync.report?.codes ?? []).filter(({ index, better }) => {
    const at = tracks.findIndex((track) => track.index === index);
    return at >= 0 && drafts[at].lang.trim() !== better;
  });
  const correctCodes = () => {
    for (const { index, better } of codes) {
      const at = tracks.findIndex((track) => track.index === index);
      change(new Set([at]), { lang: better, name: drafts[at].name });
    }
  };
  const canShift = (delta: -1 | 1) =>
    !filtering && !busy && shiftRows(order, selected, delta).some((index, position) => index !== order[position]);

  const checking = sync.working === "check";
  const readFolder = () => (fileTracks ? setConfirmDiscover(true) : onDiscover());
  const folderTitle = locked ?? (files ? "Read the files in the subs folder again." : "The subs folder is empty.");
  const sources: MenuItem[] = [
    { label: "Import from source", onSelect: onImportSource, disabled: Boolean(locked), title: locked ?? "Add the subtitle tracks of the source." },
    { label: `Read subs folder (${files})`, onSelect: readFolder, disabled: Boolean(locked) || !files, title: folderTitle },
    ...(sync.supported
      ? [
          {
            label: checking ? "Checking sync…" : "Check sync",
            onSelect: () => void sync.check(),
            disabled: Boolean(locked) || !tracks.length || sync.working !== null,
            title: locked ?? "Measure every subtitle file against the sound of the film. Nothing is changed.",
          },
        ]
      : []),
  ];

  return (
    <div className="subsbody">
      <div className="subshead">
        <div>
          <div className="substitle">Subtitles</div>
          <div className="subssub">
            {tracks.length ? `${included} of ${tracks.length} included in the mux.${retail ? ` ${retail} retail.` : ""}` : "None yet."}
          </div>
        </div>
        <div className="subsactions">
          {tracks.length ? <Menu label="Add or check subtitles" text="Add / check" items={sources} /> : null}
          <Button variant="ghost" disabled={busy || !dirty} onClick={discard}>
            Discard
          </Button>
          <Button
            variant={dirty ? "primary" : "default"}
            disabled={!canSave}
            title="Save (Ctrl+S)"
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
          <Button
            disabled={Boolean(locked) || (Boolean(blockedReason) && !onQueueMux) || !videoReady}
            title={locked ?? (!videoReady ? "The video is not encoded yet." : onQueueMux ? QUEUE_MUX_HINT : (blockedReason ?? "film mux"))}
            onClick={() => (onQueueMux ? onQueueMux() : onRemux(null))}
          >
            {onQueueMux ? "Queue mux" : "Run mux"}
          </Button>
        </div>
      </div>

      {errors.length ? (
        <div className="formmessages">
          {errors.map((error) => (
            <div className="video-error" key={error} role="alert">
              {error}
            </div>
          ))}
        </div>
      ) : null}

      <SyncPanel sync={sync} locked={locked} codes={codes} onUseCodes={correctCodes} />

      {tracks.length ? (
        <>
          <div className="subsbar">
            <input
              type="search"
              className="subsfilter"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filter by name, language, file or origin"
              aria-label="Filter subtitles"
              spellCheck={false}
            />
            <Button size="sm" variant="ghost" disabled={busy || !visible.length} onClick={() => setBulkOpen(true)}>
              {selected.size ? `Edit ${selected.size} selected…` : `Edit all ${visible.length}…`}
            </Button>
            {selected.size ? (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Icon name="arrowUp" size={13} />}
                  disabled={!canShift(-1)}
                  title="Alt+Up"
                  aria-label="Move the selected tracks up"
                  onClick={() => reorder((current) => shiftRows(current, selected, -1))}
                >
                  Up
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Icon name="arrowDown" size={13} />}
                  disabled={!canShift(1)}
                  title="Alt+Down"
                  aria-label="Move the selected tracks down"
                  onClick={() => reorder((current) => shiftRows(current, selected, 1))}
                >
                  Down
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={Boolean(locked)}
                  title={locked}
                  onClick={() => setRemoving([...selected].map((index) => tracks[index].index).sort((a, b) => a - b))}
                >
                  Remove…
                </Button>
                <button type="button" className="linkbutton" onClick={clear}>
                  Clear selection
                </button>
              </>
            ) : (
              <span className="note" role="status">
                {filtering
                  ? `${visible.length} of ${tracks.length} shown. Clear the filter to reorder.`
                  : "Click a row to select it, with Shift or Ctrl for more. Alt+Up/Down moves the selection."}
              </span>
            )}
          </div>
          <SubtitleTable
            film={film}
            tracks={tracks}
            drafts={drafts}
            order={order}
            visible={visible}
            selection={selection}
            disabled={busy}
            movable={!filtering}
            removeReason={locked}
            sort={sort}
            onSort={sortByName}
            onChange={change}
            onMove={(delta) => reorder((current) => shiftRows(current, selected, delta))}
            onDrop={(dragged, target) => reorder((current) => dropRows(current, dragged, target))}
            onRemove={(index) => setRemoving([tracks[index].index])}
          />
        </>
      ) : (
        <EmptyState
          icon="info"
          title="No subtitles"
          description="Put files into the subs folder of the film and read it, or import the tracks of the source."
          action={
            <>
              <Button disabled={Boolean(locked)} title={locked} onClick={onImportSource}>
                Import from source
              </Button>
              <Button disabled={Boolean(locked) || !files} title={folderTitle} onClick={readFolder}>
                Read subs folder ({files})
              </Button>
            </>
          }
        />
      )}

      {bulkOpen ? (
        <SubsBulkDialog
          film={film}
          count={selected.size || visible.length}
          total={tracks.length}
          onApply={(patch) => change(selected.size ? selected : new Set(visible), patch)}
          onClose={() => setBulkOpen(false)}
        />
      ) : null}
      {confirmDiscover ? (
        <ConfirmDialog
          title="Read the subs folder again?"
          description={`The ${count(files, "file")} in the folder replace ${count(fileTracks, "file track")}. Changed names, languages and flags of file tracks are lost. Tracks from the source stay.`}
          confirmLabel={`Replace with ${count(files, "file")}`}
          onConfirm={() => {
            setConfirmDiscover(false);
            onDiscover();
          }}
          onClose={() => setConfirmDiscover(false)}
        />
      ) : null}
      {removing ? (
        <ConfirmDialog
          title={`Remove ${count(removing.length, "subtitle track")}?`}
          description="Removes them from this film. The subtitle files and the source stay. Run mux again to update the final MKV."
          confirmLabel="Remove"
          danger
          onConfirm={() => {
            setRemoving(null);
            onRemoveSelected(removing);
          }}
          onClose={() => setRemoving(null)}
        />
      ) : null}
    </div>
  );
}

export function SubsScreen(props: SubsScreenProps) {
  const { film } = props;
  if (!film.subs && !film.subtitleFiles) {
    return <EmptyState icon="info" title="No subtitle data" description="film.json of this film cannot be read." />;
  }
  return <SubsForm {...props} />;
}
