/** Pure helpers for the Create films dialog and its film.py arguments. */

import type { EngineInfo } from "./bridge";

/** The engine's COMPACT_KBPS default. */
export const DEFAULT_NEW_FILM_BITRATE = "11950";

export const NEW_FILM_VIDEO_EXTENSIONS = ["mkv", "mp4", "m2ts", "ts", "mov", "m4v"];

export const PRESETS = [
  "ultrafast",
  "superfast",
  "veryfast",
  "faster",
  "fast",
  "medium",
  "slow",
  "slower",
  "veryslow",
  "placebo",
];

export type Codec = "x264" | "x265";
export type Tier = "compact" | "transparent";
export type AfterCreate = "nothing" | "tests" | "encode";

export interface NewFilmSettings {
  codec: Codec;
  tier: Tier;
  preset: string;
  crf: string;
  bitrate: string;
  after: AfterCreate;
  /** "auto" or a CRF list, for `after: "tests"`. */
  tests: string;
  runEdges: boolean;
  /** Open video.vpy in VSView; only for a single film. */
  openAfter: boolean;
  /** Folder of the film to copy settings from, or "". The CRF is never copied. */
  copyFrom: string;
}

/** A release whose recipe is kept (`film history --json`). */
export interface Recipe {
  name: string;
  file: string;
  codec: string;
  tier: string;
  /** The film folder is still there, so the film is in the list anyway. */
  folder: boolean;
}

export type ReleaseGroups = NonNullable<EngineInfo["groups"]>;

/** Used until the engine has answered; the same as in engine/config.py. */
export const DEFAULT_GROUPS: ReleaseGroups = { Small: "compact", Clear: "transparent" };

/** The group of new names, chosen as engine/config.py group_for does. */
export function tierGroup(tier: Tier, groups: ReleaseGroups = DEFAULT_GROUPS): string {
  const names = Object.keys(groups);
  return names.find((name) => groups[name] === tier || groups[name] === "any") ?? names[0] ?? "";
}

/** Tests for Transparent; a Compact film has a fixed bitrate. An encode is always the user's own choice. */
export function defaultAfterCreate(tier: Tier, testsSupported: boolean): AfterCreate {
  return tier === "transparent" && testsSupported ? "tests" : "nothing";
}

export function isNewFilmVideo(path: string): boolean {
  return /\.(mkv|mp4|m2ts|ts|mov|m4v)$/i.test(path.trim());
}

const fileKey = (path: string) => path.replace(/\//g, "\\").toLowerCase();

/** The picked or dropped videos that are not in the list yet, in order. */
export function newVideos(current: readonly string[], incoming: readonly string[]): string[] {
  const seen = new Set(current.map(fileKey));
  return incoming
    .map((path) => path.trim())
    .filter((path) => {
      if (!isNewFilmVideo(path) || seen.has(fileKey(path))) return false;
      seen.add(fileKey(path));
      return true;
    });
}

export interface NewFilmSource {
  src: string;
  /** null: the engine names the film. */
  name: string | null;
  /** Saved in film.json. */
  tags?: { imdb: string; tmdb: string; tvdb: string } | null;
  /** The original language, so a dub that the source has as default does not become the main track. */
  language?: string;
}

/** x264 cannot carry HDR, and the trackers want it for SDR film. null while nothing is known. */
export function codecForSources(rows: readonly { hdr: string; reading: boolean; error: string | null }[]): Codec | null {
  const known = rows.filter((row) => row.error === null);
  if (!known.length || known.some((row) => row.reading)) return null;
  return known.every((row) => row.hdr) ? "x265" : "x264";
}

/**
 * `film newbatch --plan` for one or several sources. Engines without --plan
 * get the old commands: `film new` for one source, `film newbatch` with
 * automatic names for several.
 */
export function buildNewFilmArgs(
  sources: readonly NewFilmSource[],
  settings: NewFilmSettings,
  planSupported: boolean,
): string[] {
  const { codec, tier, preset, after } = settings;
  const [first] = sources;
  const args = planSupported
    ? ["newbatch", "--plan", JSON.stringify(sources.map(({ src, name, tags, language }) => ({ src, ...(name ? { name } : {}), ...(tags ?? {}), ...(language ? { language } : {}) })))]
    : sources.length > 1
      ? ["newbatch", ...sources.map((source) => source.src)]
      : ["new", first.src, ...(first.name ? ["--name", first.name] : [])];
  args.push("--no-ask", "--codec", codec, "--tier", tier);
  if (tier === "compact") args.push("--bitrate", settings.bitrate.trim());
  else args.push("--crf", settings.crf.trim());
  args.push("--preset", preset);
  if (!settings.runEdges) args.push("--no-edges");
  if (settings.copyFrom) args.push("--copy-from", settings.copyFrom);
  if (after === "tests") args.push("--queue-tests", settings.tests);
  if (after === "encode") args.push("--queue");
  return args;
}

export function isValidNewFilmCrf(value: string): boolean {
  const number = Number(value);
  return value.trim() !== "" && Number.isFinite(number) && number >= 0 && number <= 51;
}

export function isValidNewFilmBitrate(value: string): boolean {
  return /^\d+$/.test(value.trim()) && Number(value) > 0;
}

// ---------------------------------------------------------------- last used

const PREFS_KEY = "enkode.newFilm.v1";
type Prefs = Pick<NewFilmSettings, "codec" | "tier" | "preset" | "runEdges" | "openAfter">;
const DEFAULT_PREFS: Prefs = {
  codec: "x264",
  tier: "transparent",
  preset: "veryslow",
  runEdges: true,
  openAfter: true,
};

export function loadNewFilmPrefs(): Prefs {
  try {
    const saved = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs>;
    return {
      codec: saved.codec === "x265" ? "x265" : "x264",
      tier: saved.tier === "compact" ? "compact" : "transparent",
      preset: PRESETS.includes(saved.preset ?? "") ? saved.preset! : DEFAULT_PREFS.preset,
      runEdges: saved.runEdges !== false,
      openAfter: saved.openAfter !== false,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function saveNewFilmPrefs({ codec, tier, preset, runEdges, openAfter }: NewFilmSettings): void {
  window.localStorage.setItem(PREFS_KEY, JSON.stringify({ codec, tier, preset, runEdges, openAfter }));
}
