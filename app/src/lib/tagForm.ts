import type { Film } from "../data/types";

export interface TagIds {
  imdb: string;
  tmdb: string;
  tvdb: string;
}

export const TAG_FIELDS = [
  { key: "imdb", label: "IMDb", placeholder: "tt1234567" },
  { key: "tmdb", label: "TMDb", placeholder: "movie/123" },
  { key: "tvdb", label: "TVDB", placeholder: "movies/123" },
] as const;

export function filmTags(film: Film): TagIds {
  return { imdb: film.tags?.imdb ?? "", tmdb: film.tags?.tmdb ?? "", tvdb: film.tags?.tvdb ?? "" };
}

export function tagErrors({ imdb, tmdb, tvdb }: TagIds): string[] {
  const errors: string[] = [];
  if (imdb.trim() && !/^tt\d+$/.test(imdb.trim())) errors.push("IMDb must be in the form tt1234567.");
  if (tmdb.trim() && !/^(movie|tv)\/\d+$/.test(tmdb.trim())) errors.push("TMDb must be in the form movie/123 or tv/123.");
  if (tvdb.trim() && !/^(?:movies\/)?\d+$/.test(tvdb.trim())) errors.push("TVDB must be a numeric id or movies/123.");
  return errors;
}

/** `film set` assignments for the IDs that changed. */
export function tagPairs(saved: TagIds, next: TagIds): string[] {
  return TAG_FIELDS.flatMap(({ key }) => (next[key].trim() !== saved[key] ? [`tags.${key}=${next[key].trim()}`] : []));
}
