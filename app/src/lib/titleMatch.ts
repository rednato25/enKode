/**
 * Which film or series on TMDb a source file is. The names alone are not enough
 * (remakes, films with the same title), so the length of the file counts too.
 * Only a match without a rival is taken; anything else is the user's choice.
 */
import { dottedTitle, type NameParts } from "./releaseName";
import { normalizeTitle, searchTmdb, type TmdbMediaType, type TmdbSearchResult } from "./tmdb";

/** What is known of a source file. */
export interface TitleQuery {
  kind: TmdbMediaType;
  /** Dotted, as in the release name. */
  title: string;
  year: string;
  minutes: number | null;
}

/** The TMDb entry a film gets its title, year and IDs from. */
export interface TitlePick {
  result: TmdbSearchResult;
  /** The release name uses the original title. */
  original: boolean;
}

export interface TitleLookup {
  pick: TitlePick | null;
  /** Entries were found, but none is certain. */
  several: boolean;
}

export type LookupTitle = (query: TitleQuery) => Promise<TitleLookup>;

const NUMERALS = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"];
const PART = new RegExp(`\\b(?:part|pt|parte|partie|teil|del) (\\d{1,2}|${[...NUMERALS].reverse().join("|")})\\b`);
const ORDINAL_PART = /\b(primera|segunda|tercera|cuarta|quinta) parte\b/;
const ORDINALS = ["primera", "segunda", "tercera", "cuarta", "quinta"];
const ARTICLE = /^(?:the|a|an|la|le|les|el|los|las|il|lo|gli|der|die|das) (?=.)/;

const plain = (title: string) => normalizeTitle(title.replace(/['’‘`]/g, "").replace(/&/g, " and "));

function splitPart(title: string): { base: string; part: number | null } {
  const text = plain(title);
  const numbered = PART.exec(text);
  const found = numbered ?? ORDINAL_PART.exec(text);
  // "Part 2" alone is a title, not a part of something.
  if (!found || !found.index) return { base: text.replace(ARTICLE, ""), part: null };
  const word = found[1];
  const part = !numbered ? ORDINALS.indexOf(word) + 1 : /\d/.test(word) ? Number(word) : NUMERALS.indexOf(word) + 1;
  return { base: text.slice(0, found.index).trim().replace(ARTICLE, ""), part };
}

/** The same title, whatever the article, the punctuation, the subtitle of a part or "Part I" for "Part 1". */
export function sameTitle(left: string, right: string): boolean {
  const a = splitPart(left);
  const b = splitPart(right);
  return a.base !== "" && a.base === b.base && a.part === b.part;
}

const hasTitle = (query: TitleQuery, result: Pick<TmdbSearchResult, "title" | "originalTitle">) =>
  sameTitle(query.title, result.title) || sameTitle(query.title, result.originalTitle);

/** The one entry the file must be, or null. */
export function certainMatch(query: TitleQuery, results: readonly TmdbSearchResult[]): TmdbSearchResult | null {
  const only = (list: TmdbSearchResult[]) => (list.length === 1 ? list[0] : null);
  const exactYear = (list: TmdbSearchResult[]) => list.filter((result) => query.year && result.year === query.year);
  // The parts of a film share a folder, and with it the year of the first one.
  const part = splitPart(query.title).part !== null;
  const near = (result: TmdbSearchResult) =>
    part || !query.year || Math.abs(Number(result.year) - Number(query.year)) <= 1;
  const named = results.filter((result) => result.mediaType === query.kind && hasTitle(query, result) && near(result));
  // The length of an episode says nothing about the series.
  if (query.kind === "tv") return only(named) ?? only(exactYear(named));

  const fits = named.filter((result) => query.minutes && result.runtime && sameLength(query.minutes, result.runtime));
  if (fits.length) return only(fits) ?? only(exactYear(fits));
  // The number of the part leaves no doubt; other cuts have other lengths.
  if (part) return only(named);
  return only(
    exactYear(named).filter(
      ({ runtime }) => !query.minutes || !runtime || Math.abs(query.minutes - runtime) <= Math.max(10, runtime * 0.25),
    ),
  );
}

/** The same cut: PAL plays 4% faster, and restorations add a logo or two. */
export function sameLength(minutes: number, runtime: number): boolean {
  return Math.abs(minutes - runtime) <= Math.max(4, runtime * 0.06);
}

/** Search TMDb for a source file. */
export async function lookupTitle(apiKey: string, query: TitleQuery): Promise<TitleLookup> {
  const words = query.title.replace(/\./g, " ").trim();
  if (!words) return { pick: null, several: false };
  const part = splitPart(query.title).part !== null;
  // TMDb writes "Part I" where the file says "Part 1": search for the common title.
  const text = part ? words.replace(/\s+(?:part|pt|parte|partie|teil|del)\s+\S+.*$/i, "") : words;
  const options = { kind: query.kind, prefer: (item: { title: string; originalTitle: string }) => hasTitle(query, item) };
  let results: TmdbSearchResult[] = [];
  for (const year of query.year && !part ? [query.year, ""] : [""]) {
    results = await searchTmdb(apiKey, text, year, options);
    const found = certainMatch(query, results);
    if (found) {
      // Keep the language of the file name.
      const original = !sameTitle(query.title, found.title) && canUseOriginal(found);
      return { pick: { result: found, original }, several: false };
    }
  }
  return { pick: null, several: results.length > 0 };
}

/** The original title is another one, and written in Latin letters. */
export function canUseOriginal({ title, originalTitle }: Pick<TmdbSearchResult, "title" | "originalTitle">): boolean {
  return (
    originalTitle !== "" &&
    originalTitle !== title &&
    /\p{Script=Latin}/u.test(originalTitle) &&
    /^[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]+$/u.test(originalTitle)
  );
}

/** "The Battle of Andora: Part II" -> "The.Battle.of.Andora.Part.2" */
export function releaseTitle(title: string): string {
  const text = title
    .replace(/['’‘`"“”]/g, "")
    .replace(/&/g, " and ")
    .replace(/[:;,!?()[\]{}]|\s[-–—]\s/g, " ")
    .replace(/\b(Part|Parte|Partie|Teil|Del) ([IVX]+)\b/g, (whole, word: string, numeral: string) => {
      const number = NUMERALS.indexOf(numeral.toLowerCase()) + 1;
      return number ? `${word} ${number}` : whole;
    });
  return dottedTitle(text.trim()).replace(/\.+$/, "");
}

/** The title and year a pick puts in the release name. */
export function pickedParts({ result, original }: TitlePick): Pick<NameParts, "title" | "year"> {
  return { title: releaseTitle(original ? result.originalTitle : result.title), year: result.year };
}
