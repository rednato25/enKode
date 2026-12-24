import { useCallback, useState, type KeyboardEvent } from "react";
import { queuePlaceLabel, type QueuePlace } from "../../lib/batch";
import { episodeLabels, type SeriesGroup } from "../../lib/series";
import { BATCH_COLUMNS, BatchRow } from "./BatchRow";
import type { BatchSelection } from "./useBatchSelection";
import type { RateDrafts } from "./useRateDrafts";

interface BatchTableProps {
  groups: SeriesGroup[];
  selection: BatchSelection;
  drafts: RateDrafts;
  places: Map<string, QueuePlace>;
  /** These four keep their identity, so a change re-renders only its row. */
  onRate: (filmId: string, text: string) => void;
  onRevert: (filmId: string) => void;
  onOpenFilm: (filmId: string) => void;
  onQueueTests: (filmId: string) => void;
}

function MixedCheckbox({ ids, selected, label, onChange }: {
  ids: readonly string[];
  selected: ReadonlySet<string>;
  label: string;
  onChange: (ids: readonly string[], on: boolean) => void;
}) {
  const count = ids.filter((id) => selected.has(id)).length;
  return (
    <input
      type="checkbox"
      aria-label={label}
      checked={count > 0 && count === ids.length}
      ref={(element) => {
        if (element) element.indeterminate = count > 0 && count < ids.length;
      }}
      onChange={(event) => onChange(ids, event.target.checked)}
    />
  );
}

/** The films, grouped by series, with keyboard movement between rows. */
export function BatchTable({
  groups,
  selection,
  drafts,
  places,
  onRate,
  onRevert,
  onOpenFilm,
  onQueueTests,
}: BatchTableProps) {
  const { ids, selected, activeId, setActiveId, setMany, toggle } = selection;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const onExpand = useCallback((id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>("tr[data-film]");
    const id = row?.dataset.film;
    if (!row || !id || event.altKey) return;
    const table = event.currentTarget;
    const inRate = target.classList.contains("batch-rate");
    const onRow = target === row;
    const index = ids.indexOf(id);

    const focus = (nextId: string | undefined, rate: boolean) => {
      const next = [...table.querySelectorAll<HTMLElement>("tr[data-film]")].find(
        (element) => element.dataset.film === nextId,
      );
      const input = rate ? next?.querySelector<HTMLInputElement>(".batch-rate") : null;
      (input ?? next)?.focus();
      input?.select();
      next?.scrollIntoView({ block: "nearest" });
    };

    let handled = true;
    if (event.ctrlKey || event.metaKey) {
      if (event.key.toLowerCase() === "a" && !inRate) setMany(ids, true);
      else handled = false;
    } else if (event.key === "ArrowDown") focus(ids[index + 1], inRate);
    else if (event.key === "ArrowUp") focus(ids[index - 1], inRate);
    else if (event.key === "Enter" && inRate) focus(ids[index + (event.shiftKey ? -1 : 1)], true);
    else if (event.key === "Escape" && inRate) {
      onRevert(id);
      row.focus();
    } else if (!onRow) handled = false;
    else if (event.key === "Enter") focus(id, true);
    else if (event.key === " ") toggle(id, !selected.has(id), event.shiftKey);
    else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      if (expanded.has(id) !== (event.key === "ArrowRight")) onExpand(id);
    } else if (event.key === "Home") focus(ids[0], false);
    else if (event.key === "End") focus(ids[ids.length - 1], false);
    else handled = false;
    if (handled) event.preventDefault();
  };

  return (
    <div className="batch-tablewrap">
      <table className="batch-table" aria-label="Films" onKeyDown={onKeyDown}>
        <thead>
          <tr>
            <th className="batch-check" scope="col">
              <MixedCheckbox ids={ids} selected={selected} label="Select all films" onChange={setMany} />
            </th>
            <th scope="col">Film</th>
            <th scope="col">Stage</th>
            <th scope="col">Tested CRFs</th>
            <th scope="col" className="num" title="Recommended by the tests">Rec.</th>
            <th scope="col" className="num">CRF</th>
            <th scope="col" className="num" title="Predicted for the whole film">kb/s</th>
            <th scope="col" className="num" title="Share of the source video bitrate">Source</th>
            <th scope="col" className="num" title="Mb/s per QP of the B-frames. About 1.0 is enough.">Ratio</th>
            <th scope="col" className="num" title="Between measured CRFs only">VMAF</th>
            <th scope="col" className="num" title="VMAF of the worst 5% of frames">5% low</th>
            <th scope="col" className="num">Queue</th>
            <th scope="col">
              <span className="sr-only">Test results</span>
            </th>
          </tr>
        </thead>
        {groups.map((group) => {
          const groupIds = group.films.map((film) => film.id);
          const labels = group.title ? episodeLabels(group.films) : null;
          return (
            <tbody key={group.key}>
              {group.title ? (
                <tr className="batch-series">
                  <td className="batch-check">
                    <MixedCheckbox
                      ids={groupIds}
                      selected={selected}
                      label={`Select all films of ${group.title}`}
                      onChange={setMany}
                    />
                  </td>
                  <th scope="rowgroup" colSpan={BATCH_COLUMNS - 1}>
                    {group.title} <span>{groupIds.length}</span>
                  </th>
                </tr>
              ) : null}
              {group.films.map((film, index) => (
                <BatchRow
                  key={film.id}
                  film={film}
                  episode={labels?.[index]}
                  draft={drafts[film.id]}
                  selected={selected.has(film.id)}
                  active={activeId === film.id}
                  expanded={expanded.has(film.id)}
                  queuePlace={queuePlaceLabel(places.get(film.id))}
                  onFocusRow={setActiveId}
                  onToggle={toggle}
                  onExpand={onExpand}
                  onRate={onRate}
                  onOpenFilm={onOpenFilm}
                  onQueueTests={onQueueTests}
                />
              ))}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}
