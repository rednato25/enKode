import { useState } from "react";
import type { Film } from "../data/types";
import { filmTags, tagErrors, tagPairs, type TagIds } from "./tagForm";
import { loadTagSelection, saveTagSelection, type TagSelection } from "./tagSelection";

/** The IDs in the check before an encode: nothing is saved until the user confirms. */
export function useTagDraft(film: Film) {
  const saved = filmTags(film);
  const [value, setValue] = useState<TagIds>(saved);
  const [selection, setSelection] = useState<TagSelection | null>(() => loadTagSelection(film.id));
  return {
    value,
    selection,
    setValue,
    pick: (next: TagSelection) => {
      setSelection(next);
      saveTagSelection(next);
      setValue({ imdb: next.imdb, tmdb: next.tmdb, tvdb: next.tvdb });
    },
    pairs: tagPairs(saved, value),
    invalid: tagErrors(value).length > 0,
    missing: !value.imdb.trim() || !value.tmdb.trim(),
  };
}
