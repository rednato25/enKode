import { useEffect, useMemo, useRef, useState } from "react";
import type { Film } from "../data/types";
import { Button } from "./Button";
import { Field } from "./Field";
import { Icon } from "./Icon";
import { Modal } from "./Modal";
import { errorText } from "../lib/errors";
import type { TagSelection } from "../lib/tagSelection";
import {
  isClearTmdbMatch,
  resultTags,
  searchTmdb,
  tmdbPosterUrl,
  type TmdbSearchResult,
} from "../lib/tmdb";
import {
  isClearTvdbMatch,
  lookupTvdbById,
  searchTvdb,
  tvdbTagFor,
  type TvdbCandidate,
} from "../lib/tvdb";

interface TagSearchButtonProps {
  film: Film;
  apiKey: string;
  tvdbApiKey: string;
  existing: { imdb: string; tmdb: string; tvdb: string };
  onApply: (selection: TagSelection) => void;
  disabled?: boolean;
  /** What picking a result does, for example "Save and apply". */
  applyLabel?: string;
}

function SearchDialog({
  film,
  apiKey,
  tvdbApiKey,
  existing,
  onApply,
  applyLabel = "Use this result",
  onClose,
}: Omit<TagSearchButtonProps, "disabled"> & { onClose: () => void }) {
  const [query, setQuery] = useState(film.title);
  const [year, setYear] = useState(film.year);
  const [results, setResults] = useState<TmdbSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<TmdbSearchResult | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [tvdbCandidates, setTvdbCandidates] = useState<TvdbCandidate[]>([]);
  const [tvdbLoading, setTvdbLoading] = useState(false);
  const [tvdbQueried, setTvdbQueried] = useState(false);
  const [tvdbError, setTvdbError] = useState<string | null>(null);
  const [tvdbOverride, setTvdbOverride] = useState<string | null>(null);
  const [tvdbLookup, setTvdbLookup] = useState("");
  const requestSeq = useRef(0);
  const tvdbSeq = useRef(0);
  const autoRan = useRef(false);

  const tmdbTags = useMemo(
    () => (selected ? resultTags(selected) : { imdb: "", tmdb: "", tvdb: "" }),
    [selected],
  );
  const newTags = useMemo(
    () => (tvdbOverride === null ? tmdbTags : { ...tmdbTags, tvdb: tvdbOverride }),
    [tmdbTags, tvdbOverride],
  );

  const resetTvdb = () => {
    tvdbSeq.current += 1;
    setTvdbCandidates([]);
    setTvdbLoading(false);
    setTvdbQueried(false);
    setTvdbError(null);
    setTvdbOverride(null);
    setTvdbLookup("");
  };

  const runTvdbSearch = async (result: TmdbSearchResult) => {
    const seq = ++tvdbSeq.current;
    setTvdbCandidates([]);
    setTvdbQueried(false);
    setTvdbError(null);
    setTvdbOverride(null);
    setTvdbLoading(false);
    if (!tvdbApiKey.trim()) {
      setTvdbError("TVDB API key is missing. Add it in Settings > API keys.");
      return;
    }
    setTvdbLoading(true);
    try {
      const found = await searchTvdb(
        tvdbApiKey,
        result.title,
        result.year,
        result.mediaType === "movie" ? "movie" : "series",
      );
      if (seq !== tvdbSeq.current) return;
      setTvdbCandidates(found);
      setTvdbQueried(true);
      const clear = isClearTvdbMatch(result.title, result.year, found);
      if (clear) setTvdbOverride(tvdbTagFor(clear));
    } catch (caught) {
      if (seq !== tvdbSeq.current) return;
      setTvdbError(errorText(caught, "TVDB search failed."));
    } finally {
      if (seq === tvdbSeq.current) setTvdbLoading(false);
    }
  };

  const runTvdbLookup = async (result: TmdbSearchResult) => {
    const value = tvdbLookup.trim();
    if (!value) return;
    const seq = ++tvdbSeq.current;
    setTvdbCandidates([]);
    setTvdbQueried(false);
    setTvdbError(null);
    setTvdbLoading(false);
    if (!tvdbApiKey.trim()) {
      setTvdbError("TVDB API key is missing. Add it in Settings > API keys.");
      return;
    }
    setTvdbLoading(true);
    try {
      const candidate = await lookupTvdbById(
        tvdbApiKey,
        value,
        result.mediaType === "movie" ? "movie" : "series",
      );
      if (seq !== tvdbSeq.current) return;
      setTvdbCandidates([candidate]);
      setTvdbQueried(true);
      setTvdbOverride(tvdbTagFor(candidate));
    } catch (caught) {
      if (seq !== tvdbSeq.current) return;
      setTvdbError(errorText(caught, "TVDB id lookup failed."));
    } finally {
      if (seq === tvdbSeq.current) setTvdbLoading(false);
    }
  };

  const runSearch = async () => {
    const seq = ++requestSeq.current;
    resetTvdb();
    setSelected(null);
    setConfirmReplace(false);
    setError(null);
    if (!apiKey.trim()) {
      setResults([]);
      setError("TMDb API key is missing. Add it in Settings.");
      return;
    }
    if (!query.trim()) {
      setResults([]);
      setError("Enter a title to search.");
      return;
    }
    setLoading(true);
    try {
      const found = await searchTmdb(apiKey, query.trim(), year.trim());
      if (seq !== requestSeq.current) return;
      setResults(found);
      const clear = isClearTmdbMatch(film.title, film.year, found);
      if (clear) setSelected(clear);
    } catch (caught) {
      if (seq !== requestSeq.current) return;
      setResults([]);
      setError(errorText(caught, "TMDb request failed."));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (autoRan.current) return;
    autoRan.current = true;
    void runSearch();
    // The dialog is mounted fresh for every open; auto-search once with the prefilled title/year.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasExisting = Boolean(existing.imdb.trim() || existing.tmdb.trim() || existing.tvdb.trim());
  const differences =
    existing.imdb.trim() !== newTags.imdb ||
    existing.tmdb.trim() !== newTags.tmdb ||
    existing.tvdb.trim() !== newTags.tvdb;

  const useSelected = () => {
    if (!selected) return;
    if (hasExisting && differences) {
      setConfirmReplace(true);
      return;
    }
    onApply({
      filmId: film.id,
      result: selected,
      imdb: newTags.imdb,
      tmdb: newTags.tmdb,
      tvdb: newTags.tvdb,
    });
    onClose();
  };

  return (
    <Modal labelledBy="tag-search-title" onClose={onClose}>
      <div className="mhead">
        <h2 id="tag-search-title">Search IDs for {film.title}</h2>
        <span className="hint">IMDb, TMDb, TVDB</span>
        <button className="x" type="button" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        <div className="tagsearchbar">
          <Field label="Title" htmlFor="tag-search-query" className="tagsearchtitle">
            <input
              id="tag-search-query"
              className="inp"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void runSearch();
              }}
              spellCheck={false}
            />
          </Field>
          <Field label="Year" htmlFor="tag-search-year" className="tagsearchyear">
            <input
              id="tag-search-year"
              className="inp"
              value={year}
              onChange={(event) => setYear(event.target.value)}
              inputMode="numeric"
              spellCheck={false}
            />
          </Field>
          <Button variant="primary" disabled={loading} onClick={() => void runSearch()}>
            {loading ? "Searching…" : "Search"}
          </Button>
        </div>

        {error ? (
          <div className="tagsearcherror" role="alert">
            {error}
          </div>
        ) : null}

        {selected ? (
          <div className="tagresultselected">
            <div className="tagposter">
              {tmdbPosterUrl(selected.posterPath, "w185") ? (
                <img src={tmdbPosterUrl(selected.posterPath, "w185") ?? ""} alt="" />
              ) : (
                <div className="plotplaceholder">No poster.</div>
              )}
            </div>
            <div className="tagresultinfo">
              <div className="tagresulttitle">
                {selected.title} <span>({selected.year || "—"})</span>
              </div>
              {selected.originalTitle &&
              selected.originalTitle.toLowerCase() !== selected.title.toLowerCase() ? (
                <div className="tagresultoriginal">{selected.originalTitle}</div>
              ) : null}
              <div className="tagresultmeta">
                {selected.mediaType === "movie" ? "Movie" : "TV"}. TMDb {selected.mediaType}/
                {selected.id}.
              </div>
              {selected.overview ? <div className="tagresultoverview">{selected.overview}</div> : null}
              <div className="tagresultids">
                <span>IMDb: {newTags.imdb || (selected.idsFailed ? "could not be read; search again" : "not provided by TMDb")}</span>
                <span>
                  TVDB: {newTags.tvdb || "not set"}
                  {newTags.tvdb && tvdbOverride !== null ? " (chosen from TVDB)" : ""}
                </span>
              </div>
            </div>
            <div className="tagtvdb">
              <div className="tagtvdbhead">
                <span className="tagsearchlabel">TVDB lookup</span>
                <span className="note">
                  {newTags.tvdb
                    ? `Using ${newTags.tvdb}.`
                    : "TMDb did not return a TVDB id for this result."}
                </span>
              </div>
              <div className="tagtvdbactions">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={tvdbLoading}
                  onClick={() => void runTvdbSearch(selected)}
                >
                  {tvdbLoading ? "Searching TVDB…" : "Search TVDB by title"}
                </Button>
                <span className="note">
                  Uses “{selected.title}”{selected.year ? ` (${selected.year})` : ""} from TMDb.
                </span>
              </div>
              <form
                className="tagtvdbid"
                onSubmit={(event) => {
                  event.preventDefault();
                  void runTvdbLookup(selected);
                }}
              >
                <input
                  className="inp"
                  value={tvdbLookup}
                  onChange={(event) => setTvdbLookup(event.target.value)}
                  placeholder="TVDB id, movies/123, or series/123"
                  aria-label="TVDB id"
                  spellCheck={false}
                />
                <Button size="sm" type="submit" disabled={tvdbLoading || !tvdbLookup.trim()}>
                  Look up ID
                </Button>
              </form>
              <div className="note">
                TVDB title search uses the TMDb title and year. A known id is looked up directly
                with TVDB’s movie or series endpoint.
              </div>
              {tvdbError ? (
                <div className="tagsearcherror tagtvdbmessage" role="alert">
                  {tvdbError}
                </div>
              ) : null}
              {tvdbQueried && !tvdbLoading && !tvdbError && !tvdbCandidates.length ? (
                <div className="note">No TVDB results for this title and year.</div>
              ) : null}
              {tvdbCandidates.length ? (
                <div className="tagtvdblist">
                  <div className="tagresultshead">
                    {tvdbCandidates.length} TVDB result{tvdbCandidates.length === 1 ? "" : "s"}.
                    Pick one to fill the TVDB id.
                  </div>
                  {tvdbCandidates.map((candidate) => {
                    const tag = tvdbTagFor(candidate);
                    const chosen = newTags.tvdb === tag;
                    return (
                      <button
                        className={`tagresultrow tagtvdbrow${chosen ? " active" : ""}`}
                        type="button"
                        key={`${candidate.mediaType}-${candidate.tvdbId}`}
                        onClick={() => setTvdbOverride(tag)}
                      >
                        <span className="tagresultinfo">
                          <span className="tagresulttitle">
                            {candidate.name} <span>({candidate.year || "—"})</span>
                          </span>
                          <span className="tagresultmeta">
                            {candidate.mediaType === "movie" ? "Movie" : "TV series"} · TVDB{" "}
                            {candidate.tvdbId} · tag {tag}
                          </span>
                          {candidate.overview ? (
                            <span className="tagresultoverview">{candidate.overview}</span>
                          ) : null}
                        </span>
                        {chosen ? <span className="tagtvdbchosen">Using</span> : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
            {confirmReplace ? (
              <div className="tagconfirm">
                <div className="video-warning">
                  These IDs will be replaced:
                  <span className="mono">
                    {" "}
                    {existing.imdb || "—"} → {newTags.imdb || "—"}, {existing.tmdb || "—"} →{" "}
                    {newTags.tmdb || "—"}, {existing.tvdb || "—"} → {newTags.tvdb || "—"}
                  </span>
                </div>
                <div className="tagconfirmactions">
                  <Button
                    variant="ghost"
                    onClick={() => {
                      resetTvdb();
                      setConfirmReplace(false);
                      setSelected(null);
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    onClick={() => {
                      onApply({
                        filmId: film.id,
                        result: selected,
                        imdb: newTags.imdb,
                        tmdb: newTags.tmdb,
                        tvdb: newTags.tvdb,
                      });
                      onClose();
                    }}
                  >
                    Replace and {applyLabel.toLowerCase()}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="tagconfirmactions">
                <Button
                  variant="ghost"
                  onClick={() => {
                    resetTvdb();
                    setSelected(null);
                  }}
                >
                  Back to results
                </Button>
                <Button variant="primary" onClick={useSelected}>
                  {applyLabel}
                </Button>
              </div>
            )}
          </div>
        ) : null}

        {results.length && selected === null ? (
          <div className="tagresults">
            <div className="tagresultshead">
              {results.length} result{results.length === 1 ? "" : "s"}.
              {isClearTmdbMatch(film.title, film.year, results) ? " Clear match." : ""}
            </div>
            {results.map((result) => (
              <button
                className="tagresultrow"
                type="button"
                key={`${result.mediaType}-${result.id}`}
                onClick={() => {
                  resetTvdb();
                  setSelected(result);
                  setConfirmReplace(false);
                }}
              >
                <span className="tagposter small">
                  {tmdbPosterUrl(result.posterPath, "w92") ? (
                    <img src={tmdbPosterUrl(result.posterPath, "w92") ?? ""} alt="" />
                  ) : (
                    <span className="plotplaceholder">No poster.</span>
                  )}
                </span>
                <span className="tagresultinfo">
                  <span className="tagresulttitle">
                    {result.title} <span>({result.year || "—"})</span>
                  </span>
                  {result.originalTitle &&
                  result.originalTitle.toLowerCase() !== result.title.toLowerCase() ? (
                    <span className="tagresultoriginal">{result.originalTitle}</span>
                  ) : null}
                  <span className="tagresultmeta">
                    {result.mediaType === "movie" ? "Movie" : "TV"}. TMDb {result.mediaType}/
                    {result.id}.
                  </span>
                  {result.overview ? (
                    <span className="tagresultoverview">{result.overview}</span>
                  ) : null}
                </span>
              </button>
            ))}
          </div>
        ) : null}
        {!loading && !error && !results.length && !selected ? (
          <div className="note">No results. Try a shorter title or clear the year.</div>
        ) : null}
      </div>
    </Modal>
  );
}

export function TagSearchButton({
  film,
  apiKey,
  tvdbApiKey,
  existing,
  onApply,
  disabled = false,
  applyLabel,
}: TagSearchButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={disabled}
        title="Search IMDb / TMDb / TVDB by title and year"
        onClick={() => setOpen(true)}
      >
        Search…
      </Button>
      {open ? (
        <SearchDialog
          film={film}
          apiKey={apiKey}
          tvdbApiKey={tvdbApiKey}
          existing={existing}
          onApply={onApply}
          applyLabel={applyLabel}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
