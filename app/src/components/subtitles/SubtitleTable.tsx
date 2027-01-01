import { useEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { LANGUAGE_OPTIONS } from "../../data/languages";
import type { Film, SubtitleTrackData } from "../../data/types";
import type { SubtitleDraft, SubtitlePatch } from "../../lib/subtitleForm";
import type { DropTarget, SubtitleSortDirection } from "../../lib/subtitles";
import { Icon } from "../Icon";
import { SubtitleRow, type SubtitleRowHandlers } from "./SubtitleRow";
import { useBlockDrag } from "./useBlockDrag";
import { useColumnResize } from "./useColumnResize";
import type { useRowSelection } from "./useRowSelection";

interface SubtitleTableProps {
  film: Film;
  tracks: readonly SubtitleTrackData[];
  drafts: readonly SubtitleDraft[];
  order: readonly number[];
  /** Track indexes that match the filter, in list order. */
  visible: readonly number[];
  selection: ReturnType<typeof useRowSelection>;
  disabled: boolean;
  /** False while a filter hides rows. */
  movable: boolean;
  removeReason?: string;
  sort: SubtitleSortDirection | null;
  onSort: (direction: SubtitleSortDirection) => void;
  onChange: (rows: ReadonlySet<number>, patch: SubtitlePatch) => void;
  onMove: (delta: -1 | 1) => void;
  onDrop: (dragged: ReadonlySet<number>, target: DropTarget) => void;
  onRemove: (index: number) => void;
}

interface MasterCheckboxProps {
  on: number;
  total: number;
  label: string;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}

/** A checkbox for all rows; half ticked when only some are. */
function MasterCheckbox({ on, total, label, disabled, onChange }: MasterCheckboxProps) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = on > 0 && on < total;
  }, [on, total]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={total > 0 && on === total}
      disabled={disabled || total === 0}
      aria-label={label}
      title={label}
      onChange={(event) => onChange(event.target.checked)}
    />
  );
}

export function SubtitleTable(props: SubtitleTableProps) {
  const { tracks, drafts, order, visible, selection, disabled, movable, removeReason, sort, onSort, onChange } = props;
  const tableRef = useRef<HTMLTableElement>(null);
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const lastInclude = useRef<number | null>(null);
  const columns = useColumnResize(tableRef, tracks.length);
  const { selected } = selection;
  const drag = useBlockDrag({
    bodyRef,
    enabled: movable && !disabled,
    blockOf: (index) => (selected.has(index) ? [...selected] : [index]),
    onStart: (index) => {
      if (!selected.has(index)) selection.pick(index);
    },
    onDrop: props.onDrop,
  });

  const latest = useRef({ props, drag });
  latest.current = { props, drag };
  const on = useMemo<SubtitleRowHandlers>(
    () => ({
      change: (index, patch) => latest.current.props.onChange(new Set([index]), patch),
      include: (index, enabled, shift) => {
        const now = latest.current.props;
        const from = shift && lastInclude.current !== null ? now.visible.indexOf(lastInclude.current) : -1;
        const to = now.visible.indexOf(index);
        const rows = from < 0 ? [index] : now.visible.slice(Math.min(from, to), Math.max(from, to) + 1);
        lastInclude.current = index;
        now.onChange(new Set(rows), { enabled });
      },
      select: (index, shift, only) => latest.current.props.selection.click(index, { shift, toggle: !only }),
      click: (event, index) => {
        if (latest.current.drag.justDragged()) return;
        if (event.target instanceof Element && event.target.closest("input, button")) return;
        // Alt+Up/Down and Ctrl+A go on from here.
        event.currentTarget.querySelector<HTMLElement>(".subpick")?.focus({ preventScroll: true });
        latest.current.props.selection.click(index, {
          shift: event.shiftKey,
          toggle: event.ctrlKey || event.metaKey,
        });
      },
      remove: (index) => latest.current.props.onRemove(index),
      drag: {
        onPointerDown: (event, index) => latest.current.drag.onPointerDown(event, index),
        onPointerMove: (event) => latest.current.drag.onPointerMove(event),
        onPointerUp: (event) => latest.current.drag.onPointerUp(event),
        onPointerCancel: () => latest.current.drag.onPointerCancel(),
      },
    }),
    [],
  );

  const onKeyDown = (event: KeyboardEvent) => {
    const typing = event.target instanceof HTMLInputElement && event.target.type !== "checkbox";
    if (event.key.toLowerCase() === "a" && (event.ctrlKey || event.metaKey) && !event.altKey && !typing) {
      event.preventDefault();
      selection.all();
      return;
    }
    if (!event.altKey || event.ctrlKey || event.metaKey || !movable || disabled || !selected.size) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    props.onMove(event.key === "ArrowUp" ? -1 : 1);
  };

  return (
    <div
      className={`subtablewrap${drag.dragged ? " subdragging" : ""}${columns.resizing ? " subresizing" : ""}`}
      onKeyDown={onKeyDown}
    >
      <table className="subtable" ref={tableRef} style={columns.style} aria-label="Subtitle tracks">
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">Order</span>
            </th>
            <th scope="col" className="subincludehead">
              <label>
                <MasterCheckbox
                on={drafts.filter((draft) => draft.enabled).length}
                total={tracks.length}
                disabled={disabled}
                label="Include all tracks in the mux"
                onChange={(enabled) => onChange(new Set(tracks.map((_, index) => index)), { enabled })}
              />
                Include
              </label>
            </th>
            <th scope="col" className="subfilehead subflex">
              File
              <button
                type="button"
                className="subcolresize"
                role="separator"
                aria-orientation="vertical"
                aria-label="Width of the File column"
                title="Drag to resize. Double-click resets."
                {...columns.separatorProps}
              />
            </th>
            <th scope="col">Type</th>
            <th scope="col">Language</th>
            <th
              scope="col"
              className="subflex"
              aria-sort={sort === "asc" ? "ascending" : sort === "desc" ? "descending" : "none"}
            >
              <button
                type="button"
                className={`subsort${sort ? " active" : ""}`}
                disabled={disabled || tracks.length < 2}
                title="Sort by name. English stays first."
                onClick={() => onSort(sort === "asc" ? "desc" : "asc")}
              >
                Name
                <Icon name={sort === "asc" ? "arrowUp" : sort === "desc" ? "arrowDown" : "sort"} size={12} />
              </button>
            </th>
            <th scope="col" title="Where the subtitle is from. Filled in from the file name or the source until you type something. Not written in the MKV.">
              Origin
            </th>
            <th scope="col" title="Written in the track name.">
              SDH
            </th>
            <th scope="col">Default</th>
            <th scope="col">Forced</th>
            <th scope="col">
              <span className="sr-only">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody ref={bodyRef}>
          {visible.map((index) => (
            <SubtitleRow
              key={tracks[index].index}
              film={props.film}
              track={tracks[index]}
              draft={drafts[index]}
              index={index}
              place={order.indexOf(index) + 1}
              selected={selected.has(index)}
              dragged={drag.dragged?.has(index) ?? false}
              drop={drag.target?.index === index ? drag.target.position : null}
              disabled={disabled}
              draggable={movable && !disabled}
              removeReason={removeReason}
              on={on}
            />
          ))}
          {visible.length ? null : (
            <tr>
              <td className="subnoresults" colSpan={11}>
                No track matches the filter.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <datalist id="subtitle-language-options">
        {LANGUAGE_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </datalist>
    </div>
  );
}
