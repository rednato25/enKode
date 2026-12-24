import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorText } from "../../lib/errors";
import { canUseOriginal, sameLength, type TitlePick } from "../../lib/titleMatch";
import { searchTmdb, tmdbPosterUrl, type TmdbSearchResult } from "../../lib/tmdb";
import { Button } from "../Button";
import { Field } from "../Field";
import { Icon } from "../Icon";
import { Modal } from "../Modal";
import type { FormRow } from "./useNameRows";

const described = ({ title, year }: TmdbSearchResult) => `${title}${year ? ` (${year})` : ""}`;

interface TitleMatchLineProps {
  row: FormRow;
  file: string;
  onPick: (src: string, pick: TitlePick | null) => void;
  onChoose: (src: string) => void;
}

/** What TMDb says a source file is, and the way to another answer. */
export function TitleMatchLine({ row, file, onPick, onChoose }: TitleMatchLineProps) {
  const { match, src } = row;
  if (!match || row.reading || row.error !== null) return null;
  const choose = (label: string) => (
    <button type="button" className="batch-link" aria-label={`${label} for ${file}`} onClick={() => onChoose(src)}>
      {label}
    </button>
  );
  if (match.status === "searching") return <span className="nf-match">Looking on TMDb…</span>;
  if (match.pick) {
    const { result, original } = match.pick;
    const poster = tmdbPosterUrl(result.posterPath, "w92");
    return (
      <span className="nf-match">
        {poster ? <img src={poster} alt="" /> : null}
        <span>
          TMDb: <b>{described(result)}</b>
          {result.runtime ? `, ${result.runtime} min` : ""}
          {result.runtime && result.mediaType === "movie" && row.minutes && !sameLength(row.minutes, result.runtime)
            ? ` (this file: ${row.minutes} min)`
            : ""}
        </span>
        {canUseOriginal(result) ? (
          <button
            type="button"
            className="batch-link"
            title={original ? result.title : result.originalTitle}
            aria-label={`${original ? "English title" : "Original title"} for ${file}`}
            onClick={() => onPick(src, { result, original: !original })}
          >
            {original ? "English title" : "Original title"}
          </button>
        ) : null}
        {choose("Change…")}
      </span>
    );
  }
  return (
    <span className="nf-match" data-tone={match.status === "chosen" ? undefined : "warn"}>
      <span>
        {match.status === "chosen"
          ? "Not linked to TMDb."
          : match.status === "failed"
            ? `TMDb could not be searched: ${match.error}`
            : match.status === "several"
              ? "Not certain which film this is on TMDb."
              : "Not found on TMDb."}
      </span>
      {choose(match.status === "several" ? "Choose…" : "Search…")}
    </span>
  );
}

interface TitleMatchDialogProps {
  row: FormRow;
  file: string;
  apiKey: string;
  onPick: (pick: TitlePick | null) => void;
  onClose: () => void;
}

/** Choose the film or series by hand. */
export function TitleMatchDialog({ row, file, apiKey, onPick, onClose }: TitleMatchDialogProps) {
  const [query, setQuery] = useState(() => row.title.replace(/\./g, " ").trim());
  const [year, setYear] = useState(row.year);
  const [results, setResults] = useState<TmdbSearchResult[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const search = async (text: string, inYear: string) => {
    const id = ++request.current;
    setLoading(true);
    setError(null);
    try {
      const found = await searchTmdb(apiKey, text, inYear);
      if (id === request.current) setResults(found);
    } catch (caught) {
      if (id === request.current) setError(errorText(caught, "TMDb could not be searched."));
    } finally {
      if (id === request.current) setLoading(false);
    }
  };

  const first = useRef(() => {
    // The year of a file is often off by one, so the first list ignores it.
    const text = query.replace(/\s+(?:part|pt)\s+\S+$/i, "");
    if (text) void search(text, "");
  });
  useEffect(() => {
    first.current();
    return () => {
      request.current += 1;
    };
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (query.trim()) void search(query, year);
  };

  return (
    <Modal labelledBy="title-match-heading" onClose={onClose}>
      <div className="mhead">
        <h2 id="title-match-heading">Find it on TMDb</h2>
        <button className="x" type="button" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        <p className="nf-hint">
          {file}
          {row.minutes ? `, ${row.minutes} min` : ""}
        </p>
        <form className="tagsearchbar nf-matchbar" onSubmit={submit}>
          <Field label="Title" htmlFor="title-match-query" className="tagsearchtitle">
            <input
              id="title-match-query"
              className="inp"
              data-autofocus
              value={query}
              spellCheck={false}
              onChange={(event) => setQuery(event.target.value)}
            />
          </Field>
          <Field label="Year" htmlFor="title-match-year" className="tagsearchyear">
            <input
              id="title-match-year"
              className="inp"
              value={year}
              inputMode="numeric"
              onChange={(event) => setYear(event.target.value)}
            />
          </Field>
          <Button variant="primary" type="submit" disabled={loading || !query.trim()}>
            {loading ? "Searching…" : "Search"}
          </Button>
        </form>
        {error ? (
          <div className="tagsearcherror" role="alert">
            {error}
          </div>
        ) : null}
        {results && !results.length && !loading ? (
          <p className="nf-hint">Nothing found. Try a shorter title, or leave the year empty.</p>
        ) : null}
        <ul className="nf-matches" aria-label="TMDb results">
          {(results ?? []).map((result) => {
            const poster = tmdbPosterUrl(result.posterPath, "w92");
            return (
              <li key={`${result.mediaType}/${result.id}`}>
                <span className="tagposter small">{poster ? <img src={poster} alt="" /> : null}</span>
                <span className="tagresultinfo">
                  <span className="tagresulttitle">{described(result)}</span>
                  {result.originalTitle && result.originalTitle !== result.title ? (
                    <span className="tagresultoriginal">{result.originalTitle}</span>
                  ) : null}
                  <span className="tagresultmeta">
                    {result.mediaType === "movie" ? "Film" : "Series"}
                    {result.runtime ? `, ${result.runtime} min` : ""}
                  </span>
                  {result.overview ? <span className="tagresultoverview">{result.overview}</span> : null}
                </span>
                <span className="nf-matchuse">
                  <Button size="sm" aria-label={`Use ${described(result)}`} onClick={() => onPick({ result, original: false })}>
                    Use
                  </Button>
                  {canUseOriginal(result) ? (
                    <Button size="sm" variant="ghost" onClick={() => onPick({ result, original: true })}>
                      Use original title
                    </Button>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
        <div className="mfoot">
          <Button variant="ghost" onClick={() => onPick(null)}>
            Do not link
          </Button>
          <div className="spacer" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}
