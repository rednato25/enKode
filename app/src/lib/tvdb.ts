import { normalizeTitle } from "./tmdb";

export type TvdbMediaType = "movie" | "series";

export interface TvdbCandidate {
  tvdbId: string;
  mediaType: TvdbMediaType;
  name: string;
  aliases: string[];
  year: string;
  overview: string;
}

interface TvdbSession {
  apiKey: string;
  token: string;
}

const API_BASE = "https://api4.thetvdb.com/v4";
let session: TvdbSession | null = null;

function stringValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function yearOf(value: unknown): string {
  return stringValue(value).match(/^\d{4}/)?.[0] ?? "";
}

function tvdbMediaType(value: unknown): TvdbMediaType | null {
  const type = stringValue(value).toLowerCase();
  if (type === "movie" || type === "movies") return "movie";
  if (type === "series" || type === "tv") return "series";
  return null;
}

function candidateFromItem(raw: unknown, fallbackType: TvdbMediaType): TvdbCandidate | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const itemType = tvdbMediaType(item.type ?? item.primary_type);
  if (itemType && itemType !== fallbackType) return null;
  const objectId = stringValue(item.objectID);
  const objectMatch = /^(?:movie|series)-(\d+)$/i.exec(objectId);
  const tvdbId =
    (/^\d+$/.test(stringValue(item.tvdb_id)) ? stringValue(item.tvdb_id) : "") ||
    objectMatch?.[1] ||
    (/^\d+$/.test(stringValue(item.id)) ? stringValue(item.id) : "");
  if (!tvdbId) return null;
  const name = stringValue(item.name) || stringValue(item.title);
  if (!name) return null;
  const aliases = Array.isArray(item.aliases)
    ? item.aliases.map(stringValue).filter((alias) => alias && alias !== name)
    : [];
  const alternateName = stringValue(item.title);
  if (alternateName && alternateName !== name && !aliases.includes(alternateName)) {
    aliases.push(alternateName);
  }
  return {
    tvdbId,
    mediaType: fallbackType,
    name,
    aliases,
    year: yearOf(item.year) || yearOf(item.first_air_time),
    overview: stringValue(item.overview),
  };
}

function payloadItems(payload: unknown): unknown[] {
  if (!payload || typeof payload !== "object") return [];
  const data = (payload as { data?: unknown }).data;
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object") {
    const items = (data as { items?: unknown }).items;
    if (Array.isArray(items)) return items;
  }
  return [];
}

async function responseError(response: Response, prefix: string): Promise<Error> {
  let detail = "";
  try {
    const text = await response.text();
    try {
      const parsed = JSON.parse(text) as { message?: unknown; error?: unknown };
      detail = stringValue(parsed.message) || stringValue(parsed.error) || text.trim();
    } catch {
      detail = text.trim();
    }
  } catch {
    // Use the status-only message below when the error body cannot be read.
  }
  detail = detail.slice(0, 240);
  return new Error(`${prefix} (${response.status})${detail ? `: ${detail}` : ""}`);
}

async function request(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), 30_000);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (caught) {
    if ((caught as { name?: string } | null)?.name === "AbortError") {
      throw new Error("TVDB request timed out. Check the connection and try again.");
    }
    throw new Error("Could not reach TVDB. Check the connection and try again.");
  } finally {
    globalThis.clearTimeout(timer);
  }
}

async function login(apiKey: string): Promise<string> {
  const response = await request(`${API_BASE}/login`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ apikey: apiKey }),
  });
  if (!response.ok) {
    throw await responseError(
      response,
      response.status === 401 ? "TVDB rejected the API key. Check it in Settings" : "TVDB login failed",
    );
  }
  let payload: { data?: { token?: unknown } };
  try {
    payload = (await response.json()) as { data?: { token?: unknown } };
  } catch {
    throw new Error("TVDB returned an invalid login response.");
  }
  const token = stringValue(payload.data?.token);
  if (!token) throw new Error("TVDB login response did not include a token.");
  session = { apiKey, token };
  return token;
}

async function authorizedGet(path: string, apiKey: string, retry = true): Promise<unknown> {
  const token = session?.apiKey === apiKey ? session.token : await login(apiKey);
  const response = await request(`${API_BASE}${path}`, {
    headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
  });
  if (response.status === 401 && retry) {
    session = null;
    return authorizedGet(path, apiKey, false);
  }
  if (!response.ok) {
    throw await responseError(response, "TVDB request failed");
  }
  try {
    return await response.json();
  } catch {
    throw new Error("TVDB returned an invalid response.");
  }
}

function apiKeyOrThrow(apiKey: string): string {
  const key = apiKey.trim();
  if (!key) throw new Error("TVDB API key is missing. Add it in Settings > API keys.");
  return key;
}

/**
 * TVDB's /search endpoint searches titles and aliases only. Looking up a known
 * TVDB id must use /movies/{id} or /series/{id} instead (see lookupTvdbById).
 */
export async function searchTvdb(
  apiKey: string,
  query: string,
  year: string,
  mediaType: TvdbMediaType,
): Promise<TvdbCandidate[]> {
  const key = apiKeyOrThrow(apiKey);
  const title = query.trim();
  if (!title) throw new Error("Enter a title to search TVDB.");
  const params = new URLSearchParams({ query: title, type: mediaType, limit: "8" });
  const wantedYear = yearOf(year);
  if (wantedYear) params.set("year", wantedYear);
  const candidatesFrom = (payload: unknown) => {
    const seen = new Set<string>();
    const candidates: TvdbCandidate[] = [];
    for (const raw of payloadItems(payload)) {
      const candidate = candidateFromItem(raw, mediaType);
      if (!candidate || seen.has(candidate.tvdbId)) continue;
      seen.add(candidate.tvdbId);
      candidates.push(candidate);
    }
    return candidates;
  };
  let candidates = candidatesFrom(await authorizedGet(`/search?${params.toString()}`, key));
  if (!candidates.length && wantedYear) {
    // Release years can differ between TMDb and TVDB; retry by title only.
    params.delete("year");
    candidates = candidatesFrom(await authorizedGet(`/search?${params.toString()}`, key));
  }
  return candidates;
}

function lookupInput(
  value: string,
  preferredType: TvdbMediaType,
): { mediaType: TvdbMediaType; tvdbId: string } {
  const cleaned = value.trim();
  const prefixed = /^(movies?|series?)\/(\d+)$/i.exec(cleaned);
  if (prefixed) {
    return {
      mediaType: /^movie/i.test(prefixed[1]) ? "movie" : "series",
      tvdbId: prefixed[2],
    };
  }
  if (/^\d+$/.test(cleaned)) return { mediaType: preferredType, tvdbId: cleaned };
  throw new Error("Enter a numeric TVDB id, movies/123 for a movie, or series/123 for a series.");
}

export async function lookupTvdbById(
  apiKey: string,
  value: string,
  preferredType: TvdbMediaType,
): Promise<TvdbCandidate> {
  const key = apiKeyOrThrow(apiKey);
  const { mediaType, tvdbId } = lookupInput(value, preferredType);
  const section = mediaType === "movie" ? "movies" : "series";
  let payload: { data?: unknown };
  try {
    payload = (await authorizedGet(`/${section}/${tvdbId}`, key)) as { data?: unknown };
  } catch (caught) {
    if (caught instanceof Error && caught.message.includes("(404)")) {
      throw new Error(`TVDB ${mediaType} #${tvdbId} was not found.`);
    }
    throw caught;
  }
  const candidate = candidateFromItem(payload.data, mediaType);
  if (!candidate) throw new Error("TVDB returned an invalid record for that id.");
  return candidate;
}

export function tvdbTagFor(candidate: TvdbCandidate): string {
  return candidate.mediaType === "movie" ? `movies/${candidate.tvdbId}` : candidate.tvdbId;
}

export function isClearTvdbMatch(
  title: string,
  year: string,
  candidates: TvdbCandidate[],
): TvdbCandidate | null {
  const wanted = normalizeTitle(title);
  if (!wanted) return null;
  const wantedYear = yearOf(year);
  const matches = candidates.filter(
    (candidate) =>
      (normalizeTitle(candidate.name) === wanted ||
        candidate.aliases.some((alias) => normalizeTitle(alias) === wanted)) &&
      (!wantedYear || candidate.year === wantedYear),
  );
  return matches.length === 1 ? matches[0] : null;
}
