import { useRef } from "react";
import { insertRow, newNote, removeRow, REPACK_NOTE, updateRow, type NoteRow } from "../../lib/description";
import type { DescriptionSession } from "../../lib/descriptionSession";
import { Icon } from "../Icon";
import { RowButton } from "./RowParts";

/** `REPACK` or `PROPER` as its own word of the release name. */
const IS_REPACK = /(?:^|[.\s])(?:REPACK|PROPER)\d*(?=[.\s]|$)/i;

/** Why this release replaces another one: the first part of the description, above the sources. */
export function RepackReason({ name, notes, session }: { name: string; notes: readonly NoteRow[]; session: DescriptionSession }) {
  const row = notes.find((note) => note.section === "repack");
  const named = IS_REPACK.test(name);
  /** Opened with the button: the field gets the focus. */
  const opened = useRef(false);
  const write = (text: string) =>
    session.edit((draft) =>
      row ? updateRow(draft, "notes", row.uid, { text, hidden: false }) : insertRow(draft, "notes", newNote(text, "repack"), 0),
    );

  if (!row && !named) {
    return (
      <div className="dquick drepackadd">
        <button
          type="button"
          title="For a release that replaces an earlier one"
          onClick={() => {
            opened.current = true;
            write("");
          }}
        >
          <Icon name="plus" size={11} />
          Add repack reason
        </button>
      </div>
    );
  }
  return (
    <section className="dpart">
      <h3 id="description-repack">Repack reason</h3>
      <div className="drepack">
        <input
          className="dinput"
          aria-labelledby="description-repack"
          placeholder="What is better now, for example: new source, added Atmos, more subtitles"
          value={(row?.text ?? "").replace(REPACK_NOTE, "")}
          autoFocus={opened.current}
          onChange={(event) => write(event.target.value)}
        />
        {row && !named ? (
          <RowButton icon="close" label="Remove the repack reason" onClick={() => session.edit((draft) => removeRow(draft, "notes", row.uid))} />
        ) : null}
      </div>
      {named ? null : (
        <p className="dhint">The release name does not say REPACK yet: rename it with the pencil beside the name, for example 1080p.REPACK.BluRay.</p>
      )}
    </section>
  );
}
