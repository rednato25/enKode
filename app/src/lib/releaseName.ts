/** The parts of a release name, as `film suggest-names --json` gives them: dotted strings, "" when unknown. */
export interface NameParts {
  title: string;
  year: string;
  /** "S01" */
  season: string;
  /** "E01" or "E01-E02" */
  episode: string;
  edition: string;
  resolution: string;
  source: string;
  hdr: string;
  audio: string;
  codec: string;
  group: string;
}

/** One row of `film suggest-names --json`. */
export interface NameSuggestion extends NameParts {
  src: string;
  name: string | null;
  dir: string | null;
  exists: boolean;
  error: string | null;
  /** Seconds; missing from older engines. */
  duration?: number;
  /** The audio part when the film is in this language (two letters); missing from older engines. */
  audio_tags?: Record<string, string>;
}

export const EMPTY_PARTS: NameParts = {
  title: "",
  year: "",
  season: "",
  episode: "",
  edition: "",
  resolution: "",
  source: "",
  hdr: "",
  audio: "",
  codec: "",
  group: "",
};

/** join_release_name in engine/probe.py: empty parts disappear with their dot, season and episode stick together. */
export function joinReleaseName(parts: NameParts): string {
  const tokens = [
    parts.title,
    parts.year,
    parts.season + parts.episode,
    parts.edition,
    parts.resolution,
    parts.source,
    parts.hdr,
    parts.audio,
    parts.codec,
  ];
  return `${tokens.filter(Boolean).join(".")}-${parts.group}`;
}

/** "Fight for: Moscow" -> "Road.to.Harbin". A dot being typed at the end stays. */
export function dottedTitle(text: string): string {
  return text
    .replace(/[<>:"/\\|?*]/g, "")
    .replace(/\s+/g, ".")
    .replace(/\.{2,}/g, ".")
    .replace(/^\./, "");
}

const two = (digits: string) => String(Number(digits)).padStart(2, "0");

/** "1", "s1" -> "S01"; "" stays; null when it is not a season. */
export function parseSeason(text: string): string | null {
  const match = /^s?(\d{1,2})$/i.exec(text.trim());
  if (match) return `S${two(match[1])}`;
  return text.trim() ? null : "";
}

/** "1", "e1" -> "E01"; "1-2", "E01-E02" -> "E01-E02"; "" stays; null when it is not an episode. */
export function parseEpisode(text: string): string | null {
  const match = /^e?(\d{1,3})(?:\s*-\s*e?(\d{1,3}))?$/i.exec(text.trim());
  if (match) return `E${two(match[1])}${match[2] ? `-E${two(match[2])}` : ""}`;
  return text.trim() ? null : "";
}

export function isValidYear(text: string): boolean {
  return text === "" || /^(?:19|20)\d\d$/.test(text);
}

export function isValidFileName(name: string): boolean {
  return name.trim() !== "" && !/[<>:"/\\|?*]/.test(name) && !/[. ]$/.test(name.trim());
}

export interface NameRow extends NameParts {
  src: string;
  /** Still waiting for the suggestion. */
  reading: boolean;
  /** Why the source cannot be used. */
  error: string | null;
  /** A whole name typed by the user, for a single film. */
  typedName: string | null;
}

export interface NameProblem {
  text: string;
  /** The film cannot be created until this is fixed. */
  blocking: boolean;
}

/** The release name of a row, with half-typed parts read as they will be saved. */
export function rowName(row: NameRow): string {
  return (
    row.typedName?.trim() ||
    joinReleaseName({
      ...row,
      title: row.title.replace(/[. ]+$/, ""),
      season: parseSeason(row.season) ?? row.season,
      episode: parseEpisode(row.episode) ?? row.episode,
    })
  );
}

const LEFTOVER_EXTENSION = /\.(mkv|mp4|m2ts|ts|mov|m4v)(?=\.|$)/i;

/**
 * What is wrong with each row, in row order. `existing` holds the folder names
 * in the work folder, in lower case.
 */
export function nameProblems(rows: readonly NameRow[], existing: ReadonlySet<string>): NameProblem[][] {
  const names = rows.map((row) => rowName(row).toLowerCase());
  const settled = (row: NameRow) => !row.reading && row.error === null;
  return rows.map((row, index) => {
    if (row.reading) return [];
    if (row.error !== null) return [{ text: `Cannot be used: ${row.error}`, blocking: true }];
    const problems: NameProblem[] = [];
    const add = (text: string, blocking: boolean) => problems.push({ text, blocking });
    if (row.typedName?.trim()) {
      if (!isValidFileName(row.typedName)) {
        add('Remove < > : " / \\ | ? * and any dot or space at the end.', true);
      }
    } else {
      if (!row.title) add("Enter a title.", true);
      if (!isValidYear(row.year)) add("The year needs four digits.", true);
      if (parseSeason(row.season) === null) add("Enter the season as a number.", true);
      if (parseEpisode(row.episode) === null) add("Enter the episode as 1 or 1-2.", true);
      else if (row.season && !row.episode) add("Enter the episode.", true);
      const extension = LEFTOVER_EXTENSION.exec(row.title);
      if (extension) add(`"${extension[0]}" is left over from the file name.`, false);
      if (!row.year) add("No year in the name.", false);
    }
    const same = rows.findIndex((other, at) => at !== index && settled(other) && names[at] === names[index]);
    if (same >= 0) add(`Same name as film ${same + 1}.`, true);
    if (existing.has(names[index])) add("A film with this name already exists.", true);
    if (row.hdr && row.codec === "x264") add("HDR source: x264 loses the HDR. Use x265, or create the HDR films on their own.", true);
    return problems;
  });
}

/** Number the rows E05, E06, ... from the first episode the user typed. */
export function numberEpisodes(first: string, count: number): string[] | null {
  const parsed = parseEpisode(first);
  if (parsed === null) return null;
  if (!parsed) return Array.from({ length: count }, () => "");
  const start = Number(/\d+/.exec(parsed)![0]);
  return Array.from({ length: count }, (_, index) => `E${two(String(start + index))}`);
}
