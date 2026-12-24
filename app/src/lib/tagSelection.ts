import type { TmdbSearchResult } from "./tmdb";

export interface TagSelection {
  filmId: string;
  result: TmdbSearchResult;
  imdb: string;
  tmdb: string;
  tvdb: string;
}

const STORAGE_KEY = "enkode.tagSelection.v1";

function loadAll(): Record<string, TagSelection> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, TagSelection>) : {};
  } catch {
    return {};
  }
}

export function loadTagSelection(filmId: string): TagSelection | null {
  return loadAll()[filmId] ?? null;
}

export function saveTagSelection(selection: TagSelection): void {
  try {
    const all = loadAll();
    all[selection.filmId] = selection;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // The selection still applies to the current form; persistence is best-effort.
  }
}

export function selectionMatchesTags(
  selection: TagSelection | null,
  tags: { imdb: string; tmdb: string; tvdb: string },
): selection is TagSelection {
  return Boolean(
    selection &&
      selection.imdb === tags.imdb.trim() &&
      selection.tmdb === tags.tmdb.trim() &&
      selection.tvdb === tags.tvdb.trim(),
  );
}
