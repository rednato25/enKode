import { useCallback, useEffect, useMemo, useState } from "react";
import type { Film } from "../../data/types";
import { parseRate, rateChanged, rateDoubt, rateEditable } from "../../lib/batch";

/** Typed CRFs and bitrates by film id, kept until they are saved or discarded. */
export type RateDrafts = Readonly<Record<string, string>>;

/** A draft counts when it differs from film.json, or when it is the user's first choice after the tests. */
function isPending(film: Film, text: string | undefined): text is string {
  return text !== undefined && rateEditable(film) && (rateChanged(film, text) || rateDoubt(film) !== null);
}

export function useRateDrafts(films: readonly Film[]) {
  const [drafts, setDrafts] = useState<RateDrafts>({});

  const setDraft = useCallback((filmId: string, text: string) => {
    setDrafts((current) => (current[filmId] === text ? current : { ...current, [filmId]: text }));
  }, []);

  const setMany = useCallback((values: Record<string, string>) => {
    setDrafts((current) => ({ ...current, ...values }));
  }, []);

  const clearDraft = useCallback((filmId: string) => {
    setDrafts((current) => {
      if (!(filmId in current)) return current;
      const { [filmId]: _gone, ...rest } = current;
      return rest;
    });
  }, []);

  const clearAll = useCallback(() => setDrafts({}), []);

  // Films that started encoding, finished or left the folder need no draft.
  useEffect(() => {
    setDrafts((current) => {
      const kept = Object.entries(current).filter(([id]) =>
        films.some((film) => film.id === id && rateEditable(film)),
      );
      return kept.length === Object.keys(current).length ? current : Object.fromEntries(kept);
    });
  }, [films]);

  const pending = useMemo(
    () =>
      films
        .filter((film) => isPending(film, drafts[film.id]))
        .map((film) => ({ film, text: drafts[film.id], valid: parseRate(film, drafts[film.id]) !== null })),
    [drafts, films],
  );

  return { drafts, pending, setDraft, setMany, clearDraft, clearAll };
}
