import { memo, useMemo, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import type { Film, SubtitleTrackData } from "../../data/types";
import { subtitleOrigin, subtitleType, type SubtitleDraft, type SubtitlePatch } from "../../lib/subtitleForm";
import { isOriginMatch, isRetailOrigin, knownOrigin, originOptions, searchOrigins } from "../../lib/subtitleOrigin";
import { hasSdhMarker } from "../../lib/subtitles";
import { SuggestInput } from "../description/SuggestInput";
import { Icon } from "../Icon";
import type { BlockDrag } from "./useBlockDrag";

/** Must keep its identity, so a change redraws one row. */
export interface SubtitleRowHandlers {
  change: (index: number, patch: SubtitlePatch) => void;
  include: (index: number, enabled: boolean, shift: boolean) => void;
  /** The number of the row: the way to select from the keyboard. */
  select: (index: number, shift: boolean, only: boolean) => void;
  click: (event: MouseEvent, index: number) => void;
  remove: (index: number) => void;
  drag: Pick<BlockDrag, "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel">;
}

interface SubtitleRowProps {
  film: Film;
  track: SubtitleTrackData;
  draft: SubtitleDraft;
  index: number;
  /** 1-based place in the list. */
  place: number;
  selected: boolean;
  dragged: boolean;
  drop: "before" | "after" | null;
  disabled: boolean;
  draggable: boolean;
  /** Why the track cannot be removed now. */
  removeReason?: string;
  on: SubtitleRowHandlers;
}

/** Enter and Shift+Enter go to the same field of the next row; so do Up and Down where they do not open a list. */
function moveToRow(event: KeyboardEvent<HTMLInputElement>, field: string): void {
  const vertical = field !== "lang" && field !== "origin" && (event.key === "ArrowUp" || event.key === "ArrowDown");
  if (event.key !== "Enter" && !vertical) return;
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const back = event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey);
  const body = event.currentTarget.closest("tbody");
  const fields = [...(body?.querySelectorAll<HTMLInputElement>(`[data-field="${field}"]`) ?? [])];
  const next = fields[fields.indexOf(event.currentTarget) + (back ? -1 : 1)];
  event.preventDefault();
  next?.focus();
  if (next && next.type !== "checkbox") next.select();
}

export const SubtitleRow = memo(function SubtitleRow({
  film,
  track,
  draft,
  index,
  place,
  selected,
  dragged,
  drop,
  disabled,
  draggable,
  removeReason,
  on,
}: SubtitleRowProps) {
  const className = [
    selected && "subselrow",
    dragged && "subdragrow",
    drop && `drop-${drop}`,
    !draft.enabled && "subexcluded",
  ]
    .filter(Boolean)
    .join(" ");
  const grab = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => on.drag.onPointerDown(event, index),
    onPointerMove: on.drag.onPointerMove,
    onPointerUp: on.drag.onPointerUp,
    onPointerCancel: on.drag.onPointerCancel,
  };
  const grabClass = draggable ? " subdragcell" : "";
  const { path, sourcePath, subs } = film;
  const origins = useMemo(() => originOptions({ path, sourcePath, subs }, track), [path, sourcePath, subs, track]);
  const known = knownOrigin(track, film);
  const origin = subtitleOrigin(track, draft, film);
  const retail = isRetailOrigin(origin);
  /** Ctrl+Space includes or leaves out the track without leaving the field. */
  const onFieldKey = (event: KeyboardEvent<HTMLInputElement>, field: string) => {
    if (event.key === " " && event.ctrlKey) {
      event.preventDefault();
      on.include(index, !draft.enabled, false);
    } else {
      moveToRow(event, field);
    }
  };
  const flag = (key: "sdh" | "default" | "forced", label: string, checked: boolean) => (
    <td className="subcheck">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={`Track ${place} ${label}`}
        data-field={key}
        onKeyDown={(event) => moveToRow(event, key)}
        onChange={(event) => on.change(index, { [key]: event.target.checked })}
      />
    </td>
  );

  return (
    <tr
      className={className || undefined}
      data-track={index}
      aria-selected={selected}
      onClick={(event) => on.click(event, index)}
    >
      <td className={`subselcell${grabClass}`} {...grab}>
        <div className="subsetwrap">
          <span className={`subdrag${draggable ? "" : " disabled"}`} aria-hidden="true">
            <Icon name="grip" size={13} />
          </span>
          <button
            type="button"
            className="subpick"
            aria-pressed={selected}
            aria-label={`Select track ${place}`}
            title="Select the row. Shift extends, Ctrl adds."
            onClick={(event) => {
              // A key press adds and removes one row; a click works like one anywhere on the row.
              const pressed = event.detail === 0;
              on.select(index, event.shiftKey, !pressed && !event.ctrlKey && !event.metaKey);
            }}
          >
            {place}
          </button>
        </div>
      </td>
      <td className="subcheck">
        <input
          type="checkbox"
          checked={draft.enabled}
          disabled={disabled}
          aria-label={`Track ${place} include in mux`}
          title="Include in the mux. Shift-click sets a range."
          data-field="enabled"
          onKeyDown={(event) => moveToRow(event, "enabled")}
          onChange={(event) => on.include(index, event.target.checked, (event.nativeEvent as unknown as globalThis.MouseEvent).shiftKey)}
        />
      </td>
      <td className={`subsource${grabClass}`} title={track.file || undefined} {...grab}>
        {track.srcId !== undefined ? `source #${track.srcId}` : track.file || "—"}
      </td>
      <td className={`subtype${grabClass}`} {...grab}>
        {subtitleType(track)}
      </td>
      <td>
        <input
          className="inp"
          value={draft.lang}
          disabled={disabled}
          list="subtitle-language-options"
          aria-label={`Track ${place} language`}
          title="A language code, for example eng or pt-BR"
          data-field="lang"
          onKeyDown={(event) => onFieldKey(event, "lang")}
          onChange={(event) => on.change(index, { lang: event.target.value })}
          spellCheck={false}
        />
      </td>
      <td>
        <input
          className="inp subname"
          value={draft.name}
          disabled={disabled}
          aria-label={`Track ${place} name`}
          data-field="name"
          onKeyDown={(event) => onFieldKey(event, "name")}
          onChange={(event) => on.change(index, { name: event.target.value })}
          spellCheck={false}
        />
      </td>
      <td>
        <SuggestInput
          floating
          inputClassName={`inp suborigin${retail ? " subretail" : ""}`}
          value={draft.origin}
          placeholder={known}
          disabled={disabled}
          label={`Track ${place} origin`}
          title={origin ? `${origin}${retail ? " (retail)" : ""}${known && !draft.origin ? ". Type to change it." : ""}` : "Type to search: a service, subs.ro or the name of a release"}
          field="origin"
          options={origins}
          search={searchOrigins}
          isMatch={isOriginMatch}
          onChange={(value) => on.change(index, { origin: value })}
          onPick={(option) => on.change(index, { origin: option.value })}
          onKeyDown={(event) => onFieldKey(event, "origin")}
        />
      </td>
      {flag("sdh", "SDH", hasSdhMarker(draft.name))}
      {flag("default", "default", draft.default)}
      {flag("forced", "forced", draft.forced)}
      <td className="subcheck">
        <button
          type="button"
          className="submovebt"
          disabled={disabled || Boolean(removeReason)}
          title={removeReason ?? "Remove this track from the film. The file stays."}
          aria-label={`Remove track ${place}`}
          onClick={() => on.remove(index)}
        >
          <Icon name="close" size={11} strokeWidth={1.8} />
        </button>
      </td>
    </tr>
  );
});
