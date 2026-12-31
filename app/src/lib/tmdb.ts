import { httpGetJson } from "./bridge";

export type TmdbMediaType = "movie" | "tv";

export interface TmdbSearchResult {
  id: number;
  mediaType: TmdbMediaType;
  title: string;
  originalTitle: string;
  year: string;
  overview: string;
  posterPath: string | null;
  popularity: number;
  imdbId: string | null;
  tvdbId: number | string | null;
  /** The IDs could not be read, which is not the same as having none. */
  idsFailed?: boolean;
  /** Minutes; null when TMDb does not know. */
  runtime?: number | null;
  /** Two letters, "cn" for Cantonese; "" when TMDb does not know. */
  originalLanguage?: string;
}

export interface TmdbSearchOptions {
  /** Only films or only series. */
  kind?: TmdbMediaType;
  /** These come first, however popular the others are. */
  prefer?: (item: { title: string; originalTitle: string }) => boolean;
}

interface TmdbSearchItem {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  original_language?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  overview?: string;
  popularity?: number;
}

interface TmdbDetails extends TmdbSearchItem {
  runtime?: number | null;
  episode_run_time?: number[];
  external_ids?: {
    imdb_id?: string | null;
    tvdb_id?: number | string | null;
  };
}

const IMAGE_BASE = "https://image.tmdb.org/t/p";

export function tmdbPosterUrl(posterPath: string | null | undefined, size = "w185"): string | null {
  return posterPath ? `${IMAGE_BASE}/${size}${posterPath}` : null;
}

function yearOf(value: string | undefined): string {
  return value?.match(/^\d{4}/)?.[0] ?? "";
}

function url(path: string, params: Record<string, string>): string {
  const search = new URLSearchParams(params);
  return `https://api.themoviedb.org/3${path}?${search.toString()}`;
}

const answers = new Map<string, { raw: string; at: number }>();
const ANSWER_MS = 30 * 60 * 1000;

/** For tests: ask again. */
export const forgetTmdbAnswers = () => answers.clear();

/** Kept for half an hour, and asked again after a moment when TMDb says there were too many requests. */
async function ask(target: string): Promise<string> {
  const known = answers.get(target);
  if (known && Date.now() - known.at < ANSWER_MS) return known.raw;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const raw = await httpGetJson(target);
      answers.set(target, { raw, at: Date.now() });
      return raw;
    } catch (caught) {
      if (attempt >= 2 || !/\b429\b/.test(String(caught))) throw caught;
      await new Promise((resolve) => window.setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
}

async function getJson<T>(target: string): Promise<T> {
  const raw = await ask(target);
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error("TMDb returned an invalid response.");
  }
}

async function searchOne(
  mediaType: TmdbMediaType,
  apiKey: string,
  query: string,
  year: string,
): Promise<TmdbSearchItem[]> {
  const params: Record<string, string> = {
    api_key: apiKey,
    query,
    include_adult: "false",
    language: "en-US",
    page: "1",
  };
  if (year) {
    if (mediaType === "movie") params.year = year;
    else params.first_air_date_year = year;
  }
  const payload = await getJson<{ results?: TmdbSearchItem[] }>(
    url(`/search/${mediaType}`, params),
  );
  return payload.results ?? [];
}

async function details(
  apiKey: string,
  mediaType: TmdbMediaType,
  id: number,
): Promise<TmdbDetails | null> {
  try {
    return await getJson<TmdbDetails>(
      url(`/${mediaType}/${id}`, {
        api_key: apiKey,
        language: "en-US",
        append_to_response: "external_ids",
      }),
    );
  } catch {
    return null;
  }
}

export async function searchTmdb(
  apiKey: string,
  query: string,
  year: string,
  { kind, prefer }: TmdbSearchOptions = {},
): Promise<TmdbSearchResult[]> {
  const key = apiKey.trim();
  if (!key) {
    throw new Error("TMDb API key is missing. Add it in Settings.");
  }
  const cleaned = query.trim();
  if (!cleaned) throw new Error("Enter a title to search.");

  const [movies, shows] = await Promise.all([
    kind === "tv" ? [] : searchOne("movie", key, cleaned, year.trim()),
    kind === "movie" ? [] : searchOne("tv", key, cleaned, year.trim()),
  ]);
  const first = ({ item }: { item: TmdbSearchItem }) =>
    prefer?.({
      title: item.title ?? item.name ?? "",
      originalTitle: item.original_title ?? item.original_name ?? "",
    })
      ? 1
      : 0;
  const merged: { mediaType: TmdbMediaType; item: TmdbSearchItem }[] = [
    ...movies.map((item) => ({ mediaType: "movie" as const, item })),
    ...shows.map((item) => ({ mediaType: "tv" as const, item })),
  ]
    .sort(
      (left, right) => first(right) - first(left) || (right.item.popularity ?? 0) - (left.item.popularity ?? 0),
    )
    .slice(0, 8);

  const enriched = await Promise.all(
    merged.map(async ({ mediaType, item }): Promise<TmdbSearchResult> => {
      const extra = await details(key, mediaType, item.id);
      const external = extra?.external_ids;
      return {
        id: item.id,
        mediaType,
        title: item.title ?? item.name ?? extra?.title ?? extra?.name ?? "(untitled)",
        originalTitle:
          item.original_title ??
          item.original_name ??
          extra?.original_title ??
          extra?.original_name ??
          "",
        year: yearOf(item.release_date ?? item.first_air_date),
        overview: item.overview ?? extra?.overview ?? "",
        posterPath: item.poster_path ?? extra?.poster_path ?? null,
        popularity: item.popularity ?? 0,
        imdbId: external?.imdb_id ?? null,
        tvdbId: external?.tvdb_id ?? null,
        idsFailed: extra === null,
        originalLanguage: item.original_language ?? extra?.original_language ?? "",
        runtime: extra?.runtime || extra?.episode_run_time?.[0] || null,
      };
    }),
  );

  return enriched;
}

export function normalizeTitle(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function isClearTmdbMatch(
  filmTitle: string,
  filmYear: string,
  results: TmdbSearchResult[],
): TmdbSearchResult | null {
  const wanted = normalizeTitle(filmTitle);
  if (!wanted) return null;
  const matches = results.filter(
    (result) =>
      (normalizeTitle(result.title) === wanted || normalizeTitle(result.originalTitle) === wanted) &&
      (!filmYear || result.year === filmYear),
  );
  return matches.length === 1 ? matches[0] : null;
}

export function resultTags(result: TmdbSearchResult): {
  imdb: string;
  tmdb: string;
  tvdb: string;
} {
  const tmdb = `${result.mediaType}/${result.id}`;
  const tvdb =
    result.tvdbId === null || result.tvdbId === undefined || result.tvdbId === ""
      ? ""
      : result.mediaType === "movie"
        ? `movies/${result.tvdbId}`
        : String(result.tvdbId);
  return {
    imdb: result.imdbId ?? "",
    tmdb,
    tvdb,
  };
}
