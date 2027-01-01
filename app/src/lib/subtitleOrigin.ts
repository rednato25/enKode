import { SERVICES } from "../data/services";
import type { Film, SubtitleTrackData } from "../data/types";

const CODES = new Map(Object.entries(SERVICES));
const NAMES = [...new Set(CODES.values())].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
const OTHER_RETAIL = ["Blu-ray", "DVD", "Retail"];
const RETAIL_KEYS = new Set([...NAMES, ...OTHER_RETAIL].map((name) => name.toLowerCase()));

export interface OriginOption {
  value: string;
  /** The codes of a service, or why a release is offered. */
  detail?: string;
}

/** What the Origin field suggests; any other text works too. What no file name says comes first. */
export const ORIGIN_OPTIONS: readonly OriginOption[] = [
  ...["subs.ro", "OpenSubtitles", "Fansub", ...OTHER_RETAIL].map((value) => ({ value })),
  ...NAMES.map((value) => ({ value, detail: [...CODES].filter(([, name]) => name === value).map(([code]) => code).join(" / ") })),
];

/**
 * Where a subtitle file is from, as its name says; "" when it does not.
 *
 * A name with a resolution or a video codec is the name of a release. Fan subtitles are named after
 * the release they were timed to, so its AMZN or NF says nothing about the subtitle.
 */
export function detectOrigin(file: string): string {
  const name = file.split(/[\\/]/).pop() ?? "";
  if (/(?:^|[^a-z0-9])retail(?![a-z0-9])/i.test(name)) return "Retail";
  if (/(?:^|[^a-z0-9])(?:\d{3,4}[pi]|[xh][ ._]?26[45]|hevc|avc)(?![a-z0-9])/i.test(name)) return "";
  const code = /(?:^|[ ._-])([a-z0-9]+)[ ._-]web(?:-?dl|-?rip)?(?![a-z0-9])/i.exec(name)?.[1] ?? "";
  return CODES.get(code) ?? "";
}

/** "iTunes" and "iTunes, MUBI" are retail; "subs.ro" and "" are not. */
export function isRetailOrigin(origin: string): boolean {
  const names = origin.split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
  return names.length > 0 && names.every((name) => RETAIL_KEYS.has(name));
}

/** The release a subtitle file is named after: its name without language, markers and extension. "" for any other name. */
export function releaseOfFile(file: string): string {
  const name = (file.split(/[\\/]/).pop() ?? "")
    .replace(/\.(?:srt|ass|ssa|vtt|sup)$/i, "")
    .replace(/\.mkv(?![a-z0-9]).*$/i, "")
    .replace(/(?:[ ._](?:[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*(?:[ ._]\d)?|sdh|SDH|forced|commentary)(?:\[\w+\])?)+$/, "");
  return /(?:^|[^a-z0-9])(?:\d{3,4}[pi]|[xh][ ._]?26[45]|hevc|avc|xvid|blu-?ray|dvdrip|remux)(?![a-z0-9])/i.test(name) ? name : "";
}

/** The release the film is made from: the name of the source file, or of the disc folder. */
export function releaseOfSource(sourcePath: string | undefined): string {
  const path = (sourcePath ?? "").replace(/[\\/]BDMV(?:[\\/].*)?$/i, "");
  return (path.split(/[\\/]/).pop() ?? "").replace(/\.(?:mkv|m2ts|mp4)$/i, "");
}

/** What is known about a track without the user. A source track is from the release of the source. */
export function knownOrigin(track: SubtitleTrackData, film: Pick<Film, "sourcePath">): string {
  return track.srcId === undefined ? detectOrigin(track.file) : releaseOfSource(film.sourcePath);
}

/** ORIGIN_OPTIONS after the releases of this film; `track` puts the one of its own file first. */
export function originOptions(film: Pick<Film, "path" | "sourcePath" | "subs">, track?: SubtitleTrackData): OriginOption[] {
  const own = film.path?.split(/[\\/]/).pop();
  const tracks = film.subs ?? [];
  const options: OriginOption[] = [
    { value: track ? releaseOfFile(track.file) : "", detail: "this file" },
    { value: releaseOfSource(film.sourcePath), detail: "film source" },
    ...tracks.map((item) => ({ value: item.origin ?? "", detail: "used in this film" })),
    ...tracks.map((item) => ({ value: releaseOfFile(item.file), detail: "another file" })),
  ];
  const fixed = new Set(ORIGIN_OPTIONS.map((option) => option.value));
  const seen = new Set<string>();
  const releases = options.filter(({ value }) => {
    // A file named after the encode itself says nothing: it was made for it.
    if (!value || value === own || fixed.has(value) || seen.has(value)) return false;
    seen.add(value);
    return true;
  });
  return [...releases, ...ORIGIN_OPTIONS];
}

/** How well an option answers the search; 0 is best, 4 is not at all. */
function rank({ value, detail }: OriginOption, query: string): number {
  const keys = [value, ...(detail ?? "").split(" / ")].map((key) => key.toLowerCase());
  if (keys.includes(query)) return 0;
  if (keys.some((key) => key.startsWith(query))) return 1;
  const text = keys.join(" ");
  const words = query.split(/\s+/);
  if (words.every((word) => text.split(/[^\p{L}\p{N}+]+/u).some((part) => part.startsWith(word)))) return 2;
  return words.every((word) => text.includes(word)) ? 3 : 4;
}

/** Options by name or code ("nf", "netf"), best first. */
export function searchOrigins(options: readonly OriginOption[], text: string): OriginOption[] {
  const query = text.trim().toLowerCase();
  if (!query) return [...options];
  return options
    .map((option) => ({ option, score: rank(option, query) }))
    .filter(({ score }) => score < 4)
    .sort((a, b) => a.score - b.score)
    .map(({ option }) => option);
}

/** Does Enter take the first result? Only when its name or code starts with the text. */
export const isOriginMatch = (option: OriginOption, text: string): boolean => rank(option, text.trim().toLowerCase()) < 2;
