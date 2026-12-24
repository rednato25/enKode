import { useState } from "react";
import type { Film } from "../../data/types";
import { COPY_FIELDS, copyFieldLabel, type CopyField, type CopyRow } from "../../lib/batch";
import { normalizePath } from "../../lib/engine";
import { errorText } from "../../lib/errors";
import { filmLabel, groupBySeries } from "../../lib/series";
import { Button } from "../Button";
import { Field } from "../Field";
import { BatchDialog, FailureList, filmCount } from "./BatchDialog";

interface CopySettingsDialogProps {
  targets: Film[];
  films: Film[];
  onCopy: (source: Film, targets: Film[], fields: CopyField[]) => Promise<CopyRow[]>;
  onClose: () => void;
}

/** Another film of the same series first, else the newest film that is not a target. */
function defaultSource(targets: Film[], films: Film[]): string {
  const taken = new Set(targets.map((film) => film.id));
  const free = (film: Film) => !taken.has(film.id);
  const series = groupBySeries(films).find((group) => group.films.some((film) => film.id === targets[0]?.id));
  return (series?.films.find(free) ?? films.find(free) ?? targets[0])?.id ?? "";
}

export function CopySettingsDialog({ targets, films, onCopy, onClose }: CopySettingsDialogProps) {
  const [sourceId, setSourceId] = useState(() => defaultSource(targets, films));
  // The CRF is the user's choice per film, so it is never preselected.
  const [fields, setFields] = useState<ReadonlySet<CopyField>>(
    () => new Set(COPY_FIELDS.map((field) => field.key).filter((key) => key !== "rate")),
  );
  const [working, setWorking] = useState(false);
  const [rows, setRows] = useState<CopyRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const source = films.find((film) => film.id === sourceId);
  const copyTo = targets.filter((film) => film.id !== sourceId);

  const toggle = (key: CopyField) =>
    setFields((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const submit = async () => {
    if (!source || working) return;
    setWorking(true);
    setError(null);
    try {
      const picked = COPY_FIELDS.map((field) => field.key).filter((key) => fields.has(key));
      setRows(await onCopy(source, copyTo, picked));
    } catch (caught) {
      setError(errorText(caught));
    }
    setWorking(false);
  };

  if (rows) {
    const title = (dir: string) => {
      const film = films.find((item) => normalizePath(item.path) === normalizePath(dir));
      return film ? filmLabel(film) : dir;
    };
    return (
      <BatchDialog
        title="Settings copied"
        hint={`From ${source ? filmLabel(source) : ""}`}
        onClose={onClose}
        footer={
          <>
            <div className="spacer" />
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </>
        }
      >
        <ul className="copy-result">
          {rows.map((row) => (
            <li key={row.dir}>
              <b>{title(row.dir)}</b>
              {row.error ? (
                <span data-tone="bad">Nothing copied: {row.error}</span>
              ) : (
                <span>{row.applied.length ? row.applied.map(copyFieldLabel).join(", ") : "Nothing copied"}</span>
              )}
              {row.skipped.map((item) => (
                <span key={item.field} data-tone="warn">
                  {copyFieldLabel(item.field)} not copied: {item.reason}
                </span>
              ))}
            </li>
          ))}
        </ul>
      </BatchDialog>
    );
  }

  return (
    <BatchDialog
      title="Copy settings"
      hint={`To ${filmCount(copyTo.length)}`}
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!source || !fields.size || !copyTo.length || working}
            onClick={() => void submit()}
          >
            {working ? "Copying…" : `Copy to ${filmCount(copyTo.length)}`}
          </Button>
        </>
      }
    >
      <Field label="From" htmlFor="copy-source">
        <select
          id="copy-source"
          data-autofocus
          className="inp"
          value={sourceId}
          onChange={(event) => setSourceId(event.target.value)}
        >
          {films.map((film) => (
            <option key={film.id} value={film.id}>
              {filmLabel(film)}
              {film.year ? ` (${film.year})` : ""}, {film.codec} {film.tier}
            </option>
          ))}
        </select>
      </Field>
      <fieldset className="copy-fields">
        <legend className="sr-only">Settings to copy</legend>
        {COPY_FIELDS.map((field) => (
          <label key={field.key}>
            <input type="checkbox" checked={fields.has(field.key)} onChange={() => toggle(field.key)} />
            <span>
              <b>{field.label}</b>
              <small>{field.hint}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <p className="note">
        To: {copyTo.length ? copyTo.map(filmLabel).join(", ") : "no other film. Select more films first."}
      </p>
      <FailureList items={error ? [{ title: "Settings not copied.", error }] : []} />
    </BatchDialog>
  );
}
