import { useCallback, useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Film } from "../../data/types";
import { insertRow, type DescriptionRow, type RowKind } from "../../lib/description";
import { filmGroup, subtitleNotes, type RowWarning } from "../../lib/descriptionHints";
import type { DescriptionSession } from "../../lib/descriptionSession";
import { normalText } from "../../lib/descriptionText";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { Segmented } from "../Segmented";
import { BbcodeView } from "./BbcodeView";
import { CompRows } from "./CompRows";
import { ImportReview } from "./ImportReview";
import { NoteRows } from "./NoteRows";
import { PlotUpload } from "./PlotUpload";
import { RepackReason } from "./RepackReason";
import { RowWarnings, type RemoveRow } from "./RowParts";
import { GroupStrip, SeriesPanel } from "./SeriesBar";
import { SourceRows } from "./SourceRows";
import { changeList, TextEditor } from "./TextEditor";
import type { DescriptionController } from "./useDescription";

interface DescriptionSectionProps {
  film: Film;
  films: readonly Film[];
  description: DescriptionController;
  canUseForm: boolean;
  onOpenFilm: (filmId: string) => void;
}

const NO_DIRS: readonly string[] = [];

/** The form on the left, what the tracker shows on the right. */
export function DescriptionSection({ film, films, description, canUseForm, onOpenFilm }: DescriptionSectionProps) {
  const { session, state, text } = description;
  const group = useMemo(() => filmGroup(film, films), [film, films]);
  const imported = state.imported;
  const boxRef = usePreviewHeight();
  return (
    <div className="dbuilder" ref={boxRef}>
      {group ? (
        <GroupStrip film={film} group={group} text={text} sharedDirs={state.draft?.series?.dirs ?? NO_DIRS} onOpenFilm={onOpenFilm} />
      ) : null}
      <div className="dform">
        {imported ? null : <PlotUpload session={session} state={state} />}
        {imported ? (
          <ImportReview result={imported} session={session} />
        ) : state.loadError && !state.draft ? (
          <div className="dbanner" role="alert">
            <span>
              Could not read the description
              <small>{state.loadError}</small>
            </span>
            <Button size="sm" onClick={() => void session.refresh(film.descriptionTxt)}>
              Try again
            </Button>
          </div>
        ) : state.mode === "text" ? (
          <TextEditor film={film} group={group} session={session} state={state} canUseForm={canUseForm} />
        ) : state.draft ? (
          <Form film={film} group={group} description={description} />
        ) : (
          <div className="dskeleton" role="status">
            <span className="sr-only">Reading the description…</span>
            {[0, 1, 2, 3, 4].map((line) => (
              <i key={line} aria-hidden="true" />
            ))}
          </div>
        )}
      </div>
      <Preview text={imported ? normalText(imported.text) : text} />
    </div>
  );
}

/** The preview fills the page under the bar, whatever the window height. */
function usePreviewHeight() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    const scroller = box?.closest(".screen-scroll");
    if (!box || !scroller) return;
    const update = () => box.style.setProperty("--preview-h", `${Math.max(300, scroller.clientHeight - 64)}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);
  return ref;
}

interface Removed {
  kind: RowKind;
  row: DescriptionRow;
  index: number;
  name: string;
}

function Form({
  film,
  group,
  description,
}: {
  film: Film;
  group: ReturnType<typeof filmGroup>;
  description: DescriptionController;
}) {
  const { session, state, warnings } = description;
  const draft = state.draft!;
  const memory = state.result?.memory;
  const [removed, setRemoved] = useState<Removed[]>([]);
  const rowWarnings = warnings?.rows ?? new Map<string, RowWarning[]>();
  const quick = useMemo(() => subtitleNotes(film.subs ?? [], draft), [film.subs, draft]);

  const onRemove = useCallback<RemoveRow>(
    (kind, row, name) => {
      const rows: DescriptionRow[] = session.getState().draft?.[kind] ?? [];
      const index = rows.findIndex((item) => item.uid === row.uid);
      if (index < 0) return;
      setRemoved((current) => [...current, { kind, row: rows[index], index, name }]);
      session.edit((next) => ({ ...next, [kind]: rows.filter((item) => item.uid !== row.uid) }));
    },
    [session],
  );
  const undo = () => {
    const last = removed[removed.length - 1];
    setRemoved(removed.slice(0, -1));
    session.edit((next) => insertRow(next, last.kind, last.row, Math.min(last.index, next[last.kind].length)));
  };
  const undoLine = (kind: RowKind) => {
    const last = removed[removed.length - 1];
    return last?.kind === kind ? (
      <div className="dundo" role="status">
        <span>Removed {last.name}.</span>
        <button type="button" className="linkbtn" onClick={undo}>
          Undo
        </button>
      </div>
    ) : null;
  };

  return (
    <>
      {state.result?.stale ? (
        <div className="dbanner">
          <span>
            Bitrate and size changed since this text was built
            <small>{changeList(state)}</small>
          </span>
          <Button size="sm" disabled={state.save === "saving"} onClick={() => void session.flush(true)}>
            Update numbers
          </Button>
        </div>
      ) : null}
      <SeriesPanel film={film} group={group} series={draft.series} busy={state.save === "saving"} session={session} />
      <RowWarnings items={warnings?.series} />
      <RepackReason name={state.result?.name ?? ""} notes={draft.notes} session={session} />
      <section className="dpart" aria-labelledby="description-sources">
        <h3 id="description-sources">Sources</h3>
        <SourceRows rows={draft.sources} warnings={rowWarnings} memory={memory} session={session} onRemove={onRemove} />
        {undoLine("sources")}
      </section>
      <section className="dpart" aria-labelledby="description-notes">
        <h3 id="description-notes">Release notes</h3>
        <RowWarnings items={warnings?.notes} />
        <NoteRows
          rows={draft.notes}
          warnings={rowWarnings}
          memory={memory}
          quick={quick}
          session={session}
          onRemove={onRemove}
        />
        {undoLine("notes")}
      </section>
      <section className="dpart" aria-labelledby="description-comps">
        <h3 id="description-comps">Comparisons</h3>
        <RowWarnings items={warnings?.comps} />
        <CompRows rows={draft.comps} warnings={rowWarnings} session={session} onRemove={onRemove} />
        {undoLine("comps")}
      </section>
      <EditAsText session={session} />
    </>
  );
}

function EditAsText({ session }: { session: DescriptionSession }) {
  return (
    <div className="dfoot">
      <button type="button" className="linkbtn" onClick={() => void session.openText()}>
        Edit the BBCode by hand
      </button>
    </div>
  );
}

function Preview({ text }: { text: string }) {
  const [view, setView] = useState("Preview");
  const shown = useDeferredValue(text);
  return (
    <aside className="dpreview" aria-label="Description preview">
      <div className="dpreviewhead">
        <Segmented options={["Preview", "BBCode"]} value={view} onChange={setView} label="Preview as" />
      </div>
      <div className="dpreviewbody" tabIndex={0} role="region" aria-label={view === "Preview" ? "Rendered description" : "BBCode"}>
        {!shown.trim() ? (
          <p className="dhint">
            <Icon name="info" size={13} /> No description yet. It appears here as you fill in the form.
          </p>
        ) : view === "Preview" ? (
          <BbcodeView text={shown} />
        ) : (
          <pre className="dbbcode">{shown}</pre>
        )}
      </div>
    </aside>
  );
}
