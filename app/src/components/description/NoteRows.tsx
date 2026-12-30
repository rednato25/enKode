import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  clean,
  editedFields,
  insertRow,
  isOwn,
  moveNoteToSection,
  moveRow,
  newNote,
  noteInsertIndex,
  removeRow,
  updateRow,
  NOTE_SECTIONS,
  type DescriptionMemory,
  type NoteRow,
  type NoteSection,
} from "../../lib/description";
import type { RowWarning } from "../../lib/descriptionHints";
import type { DescriptionSession } from "../../lib/descriptionSession";
import { cx } from "../../lib/cx";
import { Icon } from "../Icon";
import { RowButton, RowGrip, RowWarnings, type RemoveRow } from "./RowParts";
import { SuggestInput, type Suggestion } from "./SuggestInput";
import { useRowOrder } from "./useRowOrder";
import { resetRow } from "../../lib/description";

type NoteStyle = (typeof NOTE_SECTIONS)[number];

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
  const [target, setTarget] = useState<NoteSection>("other");
  const rootRef = useRef<HTMLDivElement>(null);
  const focusUid = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (!focusUid.current) return;
    const field = rootRef.current?.querySelector<HTMLTextAreaElement>(
      `[data-row="${CSS.escape(focusUid.current)}"] textarea`,
    );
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

  const add = (text: string, section: NoteSection) => {
    const note = newNote(clean(text), section);
    session.edit((draft) => insertRow(draft, "notes", note, noteInsertIndex(draft.notes, section)));
    setQuery("");
  };

  const addQuick = (text: string) => {
    const note = newNote(clean(text), "subtitles");
    session.edit((draft) => insertRow(draft, "notes", note, noteInsertIndex(draft.notes, "subtitles")));
  };

  return (
    <>
      <p className="dnotehelp">
        Notes read as a release summary in four parts. Add a bullet to a section, or move one of your own notes
        with its section picker.
      </p>
      <div className="dnotegroups" ref={rootRef}>
        {NOTE_SECTIONS.map((style) => (
          <NoteGroup
            key={style.id}
            style={style}
            rows={rows.filter((row) => row.section === style.id)}
            warnings={warnings}
            quick={style.id === "subtitles" ? quick : []}
            session={session}
            onRemove={onRemove}
            onAddQuick={addQuick}
            focusUid={focusUid}
          />
        ))}
      </div>
      <div className="daddrow">
        <SuggestInput
          className="dadd"
          label="Add note"
          placeholder="Add note: type it, or pick one used before"
          value={query}
          onChange={setQuery}
          options={snippets}
          onPick={(option) => add(option.value, target)}
          onSubmit={(text) => add(text, target)}
        />
        <label className="daddsection">
          <span>Section</span>
          <select
            className="dinput"
            aria-label="Section for the new note"
            value={target}
            onChange={(event) => setTarget(event.target.value as NoteSection)}
          >
            {NOTE_SECTIONS.map((style) => (
              <option key={style.id} value={style.id}>
                {style.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </>
  );
}

function NoteGroup({
  style,
  rows,
  warnings,
  quick,
  session,
  onRemove,
  onAddQuick,
  focusUid,
}: {
  style: NoteStyle;
  rows: NoteRow[];
  warnings: Map<string, RowWarning[]>;
  quick: string[];
  session: DescriptionSession;
  onRemove: RemoveRow;
  onAddQuick: (text: string) => void;
  focusUid: RefObject<string | null>;
}) {
  const onMove = useCallback(
    (uid: string, to: number) => {
      const targetUid = rows[to]?.uid;
      if (!targetUid) return;
      session.edit((draft) => {
        const target = draft.notes.findIndex((row) => row.uid === targetUid);
        return target < 0 ? draft : moveRow(draft, "notes", uid, target);
      });
    },
    [rows, session],
  );
  const { listRef, gripProps, rowProps } = useRowOrder(rows.map((row) => row.uid), onMove);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>, row: NoteRow) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      const note = newNote("", row.section);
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
    <section className="dnotegroup" data-section={style.id} aria-labelledby={`description-${style.id}-notes`}>
      <h4 className="dnotehead" id={`description-${style.id}-notes`}>
        {style.label}
      </h4>
      {rows.length ? (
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
                  {isOwn(row) ? (
                    <select
                      className="dinput dnotesection"
                      aria-label={`Section for note: ${short}`}
                      title="Move this note to another section"
                      value={row.section}
                      onChange={(event) =>
                        session.edit((draft) =>
                          moveNoteToSection(draft, row.uid, event.target.value as NoteSection),
                        )
                      }
                    >
                      {NOTE_SECTIONS.map((choice) => (
                        <option key={choice.id} value={choice.id}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                  ) : null}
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
      ) : (
        <p className="dnote-empty">No {style.label.toLowerCase()} notes yet.</p>
      )}
      {quick.length ? (
        <div className="dquick" role="group" aria-label="Suggested notes from this film's subtitles">
          {quick.map((text) => (
            <button key={text} type="button" title="Add this note under SUBTITLES" onClick={() => onAddQuick(text)}>
              <Icon name="plus" size={11} />
              {text}
            </button>
          ))}
        </div>
      ) : null}
    </section>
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
