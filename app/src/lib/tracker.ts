import type { Film } from "../data/types";

export interface TrackerTags {
  imdb?: string;
  tmdb?: string;
  tvdb?: string;
}

export interface TrackerEntry {
  id: string;
  name: string;
  title: string;
  year: string;
  source?: string;
  codec?: string;
  tier?: string;
  group?: string;
  rc?: string;
  crf?: number | null;
  bitrate?: number | null;
  encodedKbps?: number | null;
  audio?: string;
  tags?: TrackerTags;
  slowpics?: string[];
  description: string;
  createdAt?: string;
  encodedAt?: string;
  muxedAt?: string;
  uploadedAt?: string;
  folderPath?: string;
  folderExists?: boolean;
  finalExists?: boolean;
  firstSeenAt: string;
  descriptionUpdatedAt?: string;
}

export interface TrackerDatabase {
  schema: number;
  entries: TrackerEntry[];
  updatedAt: string;
}

export interface TrackerMergeResult {
  database: TrackerDatabase;
  changed: boolean;
}

interface ReleaseRow {
  film: string;
  tier: string;
  codec: string;
  audio: string;
  source: string;
  crf: string;
  kbps: string;
  date: string;
}

function emptyTracker(): TrackerDatabase {
  return { schema: 1, entries: [], updatedAt: "" };
}

function cleanString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function cleanNumber(value: unknown): number | null | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function dateOnly(value?: string | null): string | undefined {
  if (!value) return undefined;
  const text = value.trim();
  if (!text) return undefined;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const named = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (named) {
    return `${named[3]}-${named[1].padStart(2, "0")}-${named[2].padStart(2, "0")}`;
  }
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString().slice(0, 10);
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell);
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }

  row.push(cell);
  if (row.some((value) => value.length > 0)) rows.push(row);
  return rows;
}

export function parseReleasesCsv(text: string | null): ReleaseRow[] {
  if (!text?.trim()) return [];
  const rows = parseCsv(text.replace(/^\uFEFF/, ""));
  if (!rows.length) return [];
  const header = rows[0].map((value) => value.trim());
  const index = (name: string) => header.indexOf(name);
  const columns = {
    film: index("film"),
    tier: index("tier"),
    codec: index("codec"),
    audio: index("audio"),
    source: index("source"),
    crf: index("crf"),
    kbps: index("kbps"),
    date: index("data"),
  };
  return rows
    .slice(1)
    .map((row) => ({
      film: columns.film >= 0 ? (row[columns.film] ?? "").trim() : "",
      tier: columns.tier >= 0 ? (row[columns.tier] ?? "").trim() : "",
      codec: columns.codec >= 0 ? (row[columns.codec] ?? "").trim() : "",
      audio: columns.audio >= 0 ? (row[columns.audio] ?? "").trim() : "",
      source: columns.source >= 0 ? (row[columns.source] ?? "").trim() : "",
      crf: columns.crf >= 0 ? (row[columns.crf] ?? "").trim() : "",
      kbps: columns.kbps >= 0 ? (row[columns.kbps] ?? "").trim() : "",
      date: columns.date >= 0 ? (row[columns.date] ?? "").trim() : "",
    }))
    .filter((row) => row.film.length > 0);
}

function titleYearFromRelease(name: string): { title: string; year: string } {
  const clean = name.replace(/\.(REPACK|PROPER)\./i, ".");
  const match = /^(.+?)\.(\d{4})\./.exec(clean);
  if (match) return { title: match[1].replace(/\./g, " "), year: match[2] };
  return { title: clean.replace(/\./g, " "), year: "" };
}

function sourceFromRelease(name: string): string | undefined {
  if (/WEB[-.]?DL/i.test(name)) return "WEB-DL";
  if (/UHD\.?BluRay/i.test(name)) return "UHD BluRay";
  if (/BluRay/i.test(name)) return "BluRay";
  return undefined;
}

function groupFromRelease(name: string): string | undefined {
  const match = /-([A-Za-z]+)(?:v\d+)?$/.exec(name);
  return match?.[1];
}

function audioFromFilm(film: Film): string | undefined {
  const labels = (film.audio ?? [])
    .filter((track) => track.engine !== "skip")
    .map((track) =>
      [track.lang, track.fmt || track.engine, track.mkvName || track.title].filter(Boolean).join(" "),
    )
    .filter(Boolean);
  return labels.length ? labels.join("; ") : undefined;
}

function tagsFromFilm(film: Film): TrackerTags | undefined {
  const tags: TrackerTags = {};
  if (film.tags?.imdb) tags.imdb = film.tags.imdb;
  if (film.tags?.tmdb) tags.tmdb = film.tags.tmdb;
  if (film.tags?.tvdb) tags.tvdb = film.tags.tvdb;
  return Object.keys(tags).length ? tags : undefined;
}

function cleanSlowPicsLinks(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const url = item.trim().replace(/\/+$/, "");
    if (!url.startsWith("https://slow.pics/c/") || seen.has(url)) continue;
    seen.add(url);
    result.push(url);
  }
  return result.length ? result : undefined;
}

function mergeSlowPicsLinks(
  existing: string[] | undefined,
  incoming: string[] | undefined,
): string[] | undefined {
  return cleanSlowPicsLinks([...(existing ?? []), ...(incoming ?? [])]);
}

function canonical(entry: TrackerEntry): TrackerEntry {
  const result: TrackerEntry = {
    id: entry.id,
    name: entry.name,
    title: entry.title,
    year: entry.year,
    description: entry.description ?? "",
    firstSeenAt: entry.firstSeenAt,
  };
  if (entry.source) result.source = entry.source;
  if (entry.codec) result.codec = entry.codec;
  if (entry.tier) result.tier = entry.tier;
  if (entry.group) result.group = entry.group;
  if (entry.rc) result.rc = entry.rc;
  if (entry.crf !== undefined && entry.crf !== null) result.crf = entry.crf;
  if (entry.bitrate !== undefined && entry.bitrate !== null) result.bitrate = entry.bitrate;
  if (entry.encodedKbps !== undefined && entry.encodedKbps !== null) {
    result.encodedKbps = entry.encodedKbps;
  }
  if (entry.audio) result.audio = entry.audio;
  if (entry.tags) result.tags = entry.tags;
  if (entry.slowpics?.length) result.slowpics = entry.slowpics;
  if (entry.createdAt) result.createdAt = entry.createdAt;
  if (entry.encodedAt) result.encodedAt = entry.encodedAt;
  if (entry.muxedAt) result.muxedAt = entry.muxedAt;
  if (entry.uploadedAt) result.uploadedAt = entry.uploadedAt;
  if (entry.folderPath) result.folderPath = entry.folderPath;
  if (entry.folderExists !== undefined) result.folderExists = entry.folderExists;
  if (entry.finalExists !== undefined) result.finalExists = entry.finalExists;
  if (entry.descriptionUpdatedAt) result.descriptionUpdatedAt = entry.descriptionUpdatedAt;
  return result;
}

export function parseTrackerDatabase(text: string | null): TrackerDatabase {
  if (!text?.trim()) return emptyTracker();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("The tracker file is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("The tracker file does not contain a database.");
  }
  const raw = parsed as { schema?: unknown; entries?: unknown; updatedAt?: unknown };
  if (!Array.isArray(raw.entries)) {
    throw new Error("The tracker file does not contain an entries list.");
  }
  const entries: TrackerEntry[] = [];
  for (const item of raw.entries) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Partial<TrackerEntry>;
    const name = cleanString(entry.name) ?? cleanString(entry.id);
    if (!name) continue;
    entries.push(
      canonical({
        id: name,
        name,
        title: cleanString(entry.title) ?? name,
        year: cleanString(entry.year) ?? "",
        source: cleanString(entry.source),
        codec: cleanString(entry.codec),
        tier: cleanString(entry.tier),
        group: cleanString(entry.group),
        rc: cleanString(entry.rc),
        crf: cleanNumber(entry.crf),
        bitrate: cleanNumber(entry.bitrate),
        encodedKbps: cleanNumber(entry.encodedKbps),
        audio: cleanString(entry.audio),
        tags: entry.tags && typeof entry.tags === "object" ? entry.tags : undefined,
        slowpics: cleanSlowPicsLinks(entry.slowpics),
        description: cleanString(entry.description) ?? entry.description ?? "",
        createdAt: cleanString(entry.createdAt),
        encodedAt: cleanString(entry.encodedAt),
        muxedAt: cleanString(entry.muxedAt),
        uploadedAt: cleanString(entry.uploadedAt),
        folderPath: cleanString(entry.folderPath),
        folderExists: typeof entry.folderExists === "boolean" ? entry.folderExists : undefined,
        finalExists: typeof entry.finalExists === "boolean" ? entry.finalExists : undefined,
        firstSeenAt: cleanString(entry.firstSeenAt) ?? "",
        descriptionUpdatedAt: cleanString(entry.descriptionUpdatedAt),
      }),
    );
  }
  return {
    schema: 1,
    entries,
    updatedAt: cleanString(raw.updatedAt) ?? "",
  };
}

export function serializeTrackerDatabase(database: TrackerDatabase): string {
  return `${JSON.stringify({ schema: 1, entries: database.entries.map(canonical), updatedAt: database.updatedAt }, null, 2)}\n`;
}

export function updateTrackerDescription(
  database: TrackerDatabase,
  id: string,
  description: string,
  now: string,
): TrackerDatabase {
  let found = false;
  const entries = database.entries.map((entry) => {
    if (entry.id !== id) return entry;
    found = true;
    return { ...entry, description, descriptionUpdatedAt: now };
  });
  if (!found) return database;
  return { schema: 1, entries, updatedAt: now };
}

export function addTrackerSlowpicsLink(
  database: TrackerDatabase,
  id: string,
  url: string,
  now: string,
): TrackerDatabase {
  const clean = cleanSlowPicsLinks([url])?.[0];
  if (!clean) return database;
  let found = false;
  let changed = false;
  const entries = database.entries.map((entry) => {
    if (entry.id !== id) return entry;
    found = true;
    const merged = mergeSlowPicsLinks(entry.slowpics, [clean]);
    if (merged?.length === entry.slowpics?.length) return entry;
    changed = true;
    return { ...entry, slowpics: merged };
  });
  if (!found || !changed) return database;
  return { schema: 1, entries, updatedAt: now };
}

function baseEntry(name: string, now: string): TrackerEntry {
  const parsed = titleYearFromRelease(name);
  return {
    id: name,
    name,
    title: parsed.title,
    year: parsed.year,
    description: "",
    source: sourceFromRelease(name),
    group: groupFromRelease(name),
    firstSeenAt: now,
  };
}

function fromCsv(entry: TrackerEntry, row: ReleaseRow, now: string): TrackerEntry {
  const result: TrackerEntry = {
    ...entry,
    id: row.film,
    name: row.film,
    title: entry.title || titleYearFromRelease(row.film).title,
    year: entry.year || titleYearFromRelease(row.film).year,
    source: row.source || entry.source || sourceFromRelease(row.film),
    group: entry.group || groupFromRelease(row.film),
    codec: row.codec || entry.codec,
    tier: row.tier || entry.tier,
    audio: row.audio || entry.audio,
    crf: row.crf !== "" ? cleanNumber(row.crf) ?? entry.crf : entry.crf,
    rc: row.crf !== "" ? "crf" : entry.rc,
    encodedKbps: row.kbps !== "" ? cleanNumber(row.kbps) ?? entry.encodedKbps : entry.encodedKbps,
    muxedAt: dateOnly(row.date) ?? entry.muxedAt,
    firstSeenAt: entry.firstSeenAt || now,
  };
  return result;
}

function fromFilm(entry: TrackerEntry, film: Film, csv: ReleaseRow | undefined, now: string): TrackerEntry {
  const name = film.release ?? film.id;
  const parsed = titleYearFromRelease(name);
  // The film is the source of the text; the tracker keeps a copy for when the folder is gone.
  const description = film.descriptionTxt?.trim() ? film.descriptionTxt : entry.description;
  const csvDate = csv ? dateOnly(csv.date) : undefined;
  return {
    ...entry,
    id: name,
    name,
    title: film.title || parsed.title || entry.title,
    year: film.year || parsed.year || entry.year,
    source: csv?.source || sourceFromRelease(name) || entry.source,
    codec: film.codec || entry.codec,
    tier: film.tier ?? entry.tier,
    group: film.group || groupFromRelease(name) || entry.group,
    rc: film.encodeRc ?? entry.rc,
    crf: film.encodeCrf ?? entry.crf,
    bitrate: film.encodeBitrate ?? entry.bitrate,
    encodedKbps: film.encodeKbps ?? entry.encodedKbps,
    audio: audioFromFilm(film) ?? csv?.audio ?? entry.audio,
    tags: tagsFromFilm(film) ?? entry.tags,
    slowpics: mergeSlowPicsLinks(entry.slowpics, film.slowPicsLinks),
    description,
    createdAt: film.createdAt ?? entry.createdAt,
    encodedAt: film.encodeFinishedAt ?? entry.encodedAt,
    muxedAt: csvDate ?? entry.muxedAt ?? (film.hasFinal ? dateOnly(now) : undefined),
    uploadedAt: entry.uploadedAt,
    folderPath: film.path ?? entry.folderPath,
    folderExists: true,
    finalExists: Boolean(film.hasFinal),
    firstSeenAt: entry.firstSeenAt || now,
  };
}

export function mergeTrackerDatabase(
  existing: TrackerDatabase,
  films: Film[],
  releasesText: string | null,
  now: string,
  foldersKnown = true,
): TrackerMergeResult {
  const rows = parseReleasesCsv(releasesText);
  const csvById = new Map<string, ReleaseRow>();
  for (const row of rows) csvById.set(row.film, row);

  const map = new Map<string, TrackerEntry>();
  for (const entry of existing.entries) map.set(entry.id, canonical(entry));

  for (const row of rows) {
    const current = map.get(row.film) ?? baseEntry(row.film, now);
    map.set(row.film, canonical(fromCsv(current, row, now)));
  }

  const currentNames = new Set<string>();
  for (const film of films) {
    const name = film.release ?? film.id;
    const current = map.get(name) ?? baseEntry(name, now);
    map.set(name, canonical(fromFilm(current, film, csvById.get(name), now)));
    currentNames.add(name);
  }

  for (const [name, entry] of map) {
    if (currentNames.has(name)) continue;
    if (foldersKnown && entry.folderPath) {
      map.set(name, canonical({ ...entry, folderExists: false, finalExists: false }));
    }
  }

  const entries = [...map.values()];
  const changed = JSON.stringify(entries) !== JSON.stringify(existing.entries);
  return {
    database: {
      schema: 1,
      entries,
      updatedAt: changed ? now : existing.updatedAt || now,
    },
    changed,
  };
}

export type TrackerFilter = "all" | "open" | "month";

/** `open`: still in the work folder and not marked as uploaded. `month`: last step in the month of `now`. */
export function matchesTrackerFilter(entry: TrackerEntry, filter: TrackerFilter, now: Date): boolean {
  if (filter === "open") return !entry.uploadedAt && entry.folderExists === true;
  if (filter === "month") {
    const time = trackerTimestamp(entry);
    const date = new Date(time);
    return time > 0 && date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
  }
  return true;
}

export function trackerSortDate(entry: TrackerEntry): string {
  return (
    entry.uploadedAt ??
    entry.muxedAt ??
    entry.encodedAt ??
    entry.createdAt ??
    entry.firstSeenAt
  );
}

export function trackerTimestamp(entry: TrackerEntry): number {
  const parsed = Date.parse(trackerSortDate(entry).replace(" ", "T"));
  return Number.isNaN(parsed) ? 0 : parsed;
}
