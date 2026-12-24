import { dottedTitle, parseSeason, type NameParts } from "../../lib/releaseName";
import { Field } from "../Field";
import type { FormRow, NameRowsController } from "./useNameRows";

/** The value every row has, or null when they differ. */
function common(rows: readonly FormRow[], key: keyof NameParts): string | null {
  return rows.every((row) => row[key] === rows[0][key]) ? rows[0][key] : null;
}

/** Title, year and season for all films at once, and the number of the first episode. */
export function SeriesFields({ names }: { names: NameRowsController }) {
  const { rows, setAll, setFirstEpisode } = names;
  const field = (key: "title" | "year" | "season", normalize: (text: string) => string) => {
    const value = common(rows, key);
    return (
      <input
        id={`nf-all-${key}`}
        className="inp"
        value={value ?? ""}
        placeholder={value === null ? "Different" : undefined}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => setAll(key, key === "title" ? dottedTitle(event.target.value) : event.target.value)}
        onBlur={(event) => {
          const text = event.target.value;
          if (text && normalize(text) !== text) setAll(key, normalize(text));
        }}
      />
    );
  };
  return (
    <div className="nf-series" role="group" aria-label="For all films">
      <Field label="Title for all" htmlFor="nf-all-title">
        {field("title", (text) => text.replace(/[. ]+$/, ""))}
      </Field>
      <Field label="Year" htmlFor="nf-all-year">
        {field("year", (text) => text.trim())}
      </Field>
      <Field label="Season" htmlFor="nf-all-season">
        {field("season", (text) => parseSeason(text) ?? text)}
      </Field>
      <Field label="First episode" htmlFor="nf-first-episode">
        <input
          id="nf-first-episode"
          className="inp"
          value={rows[0].episode}
          title="Numbers the films in the order below"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setFirstEpisode(event.target.value)}
        />
      </Field>
    </div>
  );
}
