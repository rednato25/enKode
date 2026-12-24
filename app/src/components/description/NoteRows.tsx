import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  clean,
  editedFields,
  insertRow,
  isOwn,
  moveRow,
  newNote,
  noteInsertIndex,
  removeRow,
  updateRow,
  type DescriptionMemory,
  type NoteRow,
} from "../../lib/description";
import type { RowWarning } from "../../lib/descriptionHints";
import type { DescriptionSession } from "../../lib/descriptionSession";
import { cx } from "../../lib/cx";
import { Icon } from "../Icon";
import { RowButton, RowGrip, RowWarnings, type RemoveRow } from "./RowParts";
import { SuggestInput, type Suggestion } from "./SuggestInput";
import { useRowOrder } from "./useRowOrder";
import { resetRow } from "../../lib/description";

interface NoteRowsProps {
  rows: NoteRow[];
  warnings: Map<string, RowWarning[]>;
  memory: DescriptionMemory | undefined;
  /** Sentences built from the film's subtitles. */
  quick: string[];
  session: DescriptionSession;
  onRemove: RemoveRow;
}

export function NoteRows({ rows, warnings, memory, quick, session, onRemove }: NoteRowsProps) {
  const [query, setQuery] = useState("");
  const focusUid = useRef<string | null>(null);
  const onMove = useCallback(
    (uid: string, to: number) => session.edit((draft) => moveRow(draft, "notes", uid, to)),
    [session],
  );
  const { listRef, gripProps, rowProps } = useRowOrder(rows.map((row) => row.uid), onMove);

  useLayoutEffect(() => {
    if (!focusUid.current) return;
    const field = listRef.current?.querySelector<HTMLTextAreaElement>(`[data-row="${CSS.escape(focusUid.current)}"] textarea`);
    focusUid.current = null;
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  });

  const snippets = useMemo<Suggestion[]>(() => {
    const used = new Set(rows.map((row) => clean(row.text).toLowerCase()));
    return (memory?.notes ?? [])
      .filter((item) => !used.has(item.value.toLowerCase()))
      .map((item) => ({ value: item.value }));
  }, [memory, rows]);

  const add = (text: string) => {
    session.edit((draft) => insertRow(draft, "notes", newNote(clean(text)), noteInsertIndex(draft.notes)));
    setQuery("");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>, row: NoteRow) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      const note = newNote();
      focusUid.current = note.uid;
      session.edit((draft) =>
        insertRow(draft, "notes", note, draft.notes.findIndex((item) => item.uid === row.uid) + 1),
      );
    } else if (event.key === "Backspace" && row.text === "" && isOwn(row)) {
      event.preventDefault();
      const index = rows.findIndex((item) => item.uid === row.uid);
      focusUid.current = rows[index - 1]?.uid ?? rows[index + 1]?.uid ?? null;
      session.edit((draft) => removeRow(draft, "notes", row.uid));
    }
  };

  return (
    <>
      <div className="drows dnotes" ref={listRef}>
        {rows.map((row) => {
          const short = clean(row.text).slice(0, 40) || "empty note";
          const patch = (values: Partial<NoteRow>) =>
            session.edit((draft) => updateRow(draft, "notes", row.uid, values));
          return (
            <div className={cx("drow", row.hidden && "is-hidden")} key={row.uid} {...rowProps(row.uid)}>
              <RowGrip label={`note ${short}`} {...gripProps(row.uid)} />
              <input
                type="checkbox"
                className="dcheck"
                checked={!row.hidden}
                aria-label={`Include note: ${short}`}
                onChange={(event) => patch({ hidden: !event.target.checked })}
              />
              <NoteField row={row} onChange={(text) => patch({ text })} onKeyDown={(event) => onKeyDown(event, row)} />
              <span className="dbuttons">
                {editedFields("notes", row).length > 0 ? (
                  <RowButton
                    icon="undo"
                    label={`Reset to: ${row.auto?.text}`}
                    onClick={() => session.edit((draft) => resetRow(draft, "notes", row.uid))}
                  />
                ) : null}
                {isOwn(row) ? (
                  <RowButton icon="close" label={`Remove note: ${short}`} onClick={() => onRemove("notes", row, "note")} />
                ) : null}
              </span>
              <RowWarnings items={warnings.get(row.uid)} />
            </div>
          );
        })}
      </div>
      {quick.length ? (
        <div className="dquick" role="group" aria-label="Notes about this film's subtitles">
          {quick.map((text) => (
            <button key={text} type="button" title="Add this note" onClick={() => add(text)}>
              <Icon name="plus" size={11} />
              {text}
            </button>
          ))}
        </div>
      ) : null}
      <SuggestInput
        className="dadd"
        label="Add note"
        placeholder="Add note: type it, or pick one used before"
        value={query}
        onChange={setQuery}
        options={snippets}
        onPick={(option) => add(option.value)}
        onSubmit={add}
      />
    </>
  );
}

function NoteField({
  row,
  onChange,
  onKeyDown,
}: {
  row: NoteRow;
  onChange: (text: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // As tall as its text. `field-sizing: content` does the same without a measure where it exists.
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field || CSS.supports?.("field-sizing", "content")) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [row.text]);
  return (
    <textarea
      ref={ref}
      rows={1}
      className="dinput dnote"
      value={row.text}
      aria-label="Note"
      placeholder="Write a note"
      spellCheck={false}
      onChange={(event) => onChange(event.target.value.replace(/\r?\n/g, " "))}
      onKeyDown={onKeyDown}
    />
  );
}
