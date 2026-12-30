import { insertRow, newNote, REPACK_NOTE, updateRow, type NoteRow } from "../../lib/description";
import type { DescriptionSession } from "../../lib/descriptionSession";

/** `REPACK` or `PROPER` as its own word of the release name. */
const IS_REPACK = /(?:^|[.\s])(?:REPACK|PROPER)\d*(?=[.\s]|$)/i;

/** Why this release replaces another one: the banner at the top of the description. Only shown for a repack. */
export function RepackReason({ name, notes, session }: { name: string; notes: readonly NoteRow[]; session: DescriptionSession }) {
  const row = notes.find((note) => note.section === "repack");
  if (!row && !IS_REPACK.test(name)) return null;
  const write = (text: string) =>
    session.edit((draft) =>
      row ? updateRow(draft, "notes", row.uid, { text, hidden: false }) : insertRow(draft, "notes", newNote(text, "repack"), 0),
    );
  return (
    <section className="dpart">
      <h3 id="description-repack">Repack reason</h3>
      <input
        className="dinput"
        aria-labelledby="description-repack"
        placeholder="What is better now, for example: new source, added Atmos, more subtitles"
        value={(row?.text ?? "").replace(REPACK_NOTE, "")}
        onChange={(event) => write(event.target.value)}
      />
    </section>
  );
}
