/** What the form tells and offers: warnings beside rows, note suggestions, the episodes of a series. */
import type { Film, SubtitleTrackData } from "../data/types";
import {
  clean,
  editedFields,
  isBlank,
  isLink,
  isPlaceholder,
  parseProvides,
  sourceGroup,
  sourceName,
  type DescriptionDraft,
  type DescriptionMemory,
  type DescriptionRow,
  type DescriptionWarning,
  type RowKind,
} from "./description";
import { placeholderLines, shownRows } from "./descriptionText";
import { episodeLabel, groupBySeries } from "./series";

export interface RowWarning {
  message: string;
  /** What Copy says is missing, for example "credit for Source 2". */
  missing?: string;
  fix?: { label: string; patch: Record<string, string> };
}

export interface FormWarnings {
  rows: Map<string, RowWarning[]>;
  comps: RowWarning[];
  notes: RowWarning[];
  series: RowWarning[];
}

/** Codes the form works out itself, so they follow every keystroke. */
const LOCAL = new Set([
  "placeholder",
  "source_no_name",
  "source_no_credit",
  "source_path",
  "link_missing",
  "link_duplicate",
  "comp_no_title",
  "note_source_number",
]);

const PLACEHOLDER_TEXT = "Placeholder text left. The row stays out of the description.";

export function formWarnings(
  draft: DescriptionDraft,
  saved: DescriptionDraft,
  engine: readonly DescriptionWarning[],
  memory?: DescriptionMemory,
): FormWarnings {
  const rows = new Map<string, RowWarning[]>();
  const warn = (row: DescriptionRow, warning: RowWarning) =>
    rows.set(row.uid, [...(rows.get(row.uid) ?? []), warning]);

  const shown = shownRows(draft);
  for (const row of draft.sources) {
    if (row.hidden || isBlank("sources", row)) continue;
    const number = shown.sources.indexOf(row) + 1;
    if ([row.name, row.provides, row.credit].some(isPlaceholder)) {
      warn(row, { message: PLACEHOLDER_TEXT, missing: "a source (placeholder text)" });
      continue;
    }
    if (!clean(row.name)) {
      warn(row, { message: "Needs a name. The row stays out until then.", missing: "a source name" });
      continue;
    }
    if (/[\\/]/.test(row.name) && sourceName(row.name) !== clean(row.name)) {
      warn(row, { message: "This is a file path.", fix: { label: "Use the file name", patch: { name: sourceName(row.name) } } });
    }
    if (!clean(row.credit)) {
      const known = memory?.names.find((item) => item.value.toLowerCase() === clean(row.name).toLowerCase())?.credit;
      const credit = known || row.auto?.credit || sourceGroup(row.name);
      warn(row, {
        message: "No credit.",
        missing: `credit for Source ${number}`,
        fix: credit ? { label: `Thank ${credit}`, patch: { credit } } : undefined,
      });
    }
  }

  const links = new Map<string, string>();
  for (const row of draft.comps) {
    if (row.hidden || isBlank("comps", row)) continue;
    const title = clean(row.title);
    const url = clean(row.url).replace(/\/+$/, "");
    if (isPlaceholder(row.title) || isPlaceholder(row.url)) {
      warn(row, { message: PLACEHOLDER_TEXT, missing: "a comparison (placeholder text)" });
      continue;
    }
    if (!url) warn(row, { message: "No link yet.", missing: `link for ${title || "a comparison"}` });
    else if (!isLink(url)) {
      warn(row, { message: "Not a link. It must start with https://", missing: `link for ${title || "a comparison"}` });
    } else if (links.has(url)) warn(row, { message: `Same link as ${links.get(url)}.` });
    else links.set(url, title || "another row");
    if (!title) warn(row, { message: "Needs a title. The row stays out until then.", missing: "a comparison title" });
  }

  for (const row of draft.notes) {
    if (row.hidden) continue;
    if (isPlaceholder(row.text)) warn(row, { message: PLACEHOLDER_TEXT, missing: "a note (placeholder text)" });
    else if (clean(row.text)) {
      for (const message of noteTextWarnings(row.text)) warn(row, { message });
    }
    for (const match of row.text.matchAll(/\bsource (\d+)\b/gi)) {
      if (Number(match[1]) > shown.sources.length) {
        warn(row, {
          message: `Mentions Source ${match[1]}, but there ${shown.sources.length === 1 ? "is 1 source" : `are ${shown.sources.length} sources`}.`,
          missing: `Source ${match[1]}, named in a note`,
        });
      }
    }
  }

  const out: FormWarnings = { rows, comps: [], notes: [], series: [] };
  if (!draft.comps.some((row) => !row.hidden && !isBlank("comps", row))) {
    out.comps.push({ message: "No comparison yet.", missing: "a comparison link" });
  }
  for (const item of engine) {
    if (LOCAL.has(item.code) || item.section === "text" || item.section === "") continue;
    if (!item.id) {
      out[item.section === "sources" ? "notes" : item.section].push({ message: `${item.message}.` });
      continue;
    }
    if (item.section === "series") continue;
    const row = (draft[item.section] as DescriptionRow[]).find((entry) => entry.id === item.id);
    const before = (saved[item.section] as DescriptionRow[]).find((entry) => entry.id === item.id);
    // An edit since the last save may have fixed it; the next save tells.
    if (row && !row.hidden && before && sameRow(item.section, row, before)) warn(row, { message: `${item.message}.` });
  }
  return out;
}

function sameRow(kind: RowKind, left: DescriptionRow, right: DescriptionRow): boolean {
  const values = (row: DescriptionRow) => JSON.stringify({ ...row, uid: "", hidden: false, edited: editedFields(kind, row) });
  return values(left) === values(right);
}

/** Punctuation the editor can flag before the save normalizes it. */
export function noteTextWarnings(text: string): string[] {
  const plain = text.replace(/\[[^\]]*\]/g, "").trim();
  if (!plain) return [];
  const out: string[] = [];
  if (/(?<!\.)\.\.(?!\.)|,,|;;|!!|\?\?|\s+[,.;:!?]/.test(plain)) {
    out.push("Check punctuation: repeated punctuation or a space before it.");
  }
  if (!/[.!?…:;]["')\]]?$/.test(plain)) out.push("The note does not end with punctuation.");
  return out;
}

export function missingParts(warnings: FormWarnings): string[] {
  const all = [...warnings.rows.values(), warnings.comps, warnings.notes, warnings.series].flat();
  return [...new Set(all.flatMap((item) => (item.missing ? [item.missing] : [])))];
}

/* ---------------------------------------------------------------- note suggestions */

function baseLanguage(track: SubtitleTrackData): string {
  return track.name.replace(/\s*\(PGS\)|\s*\bSDH\b/gi, "").replace(/\s*\([^)]*\)/g, "").trim();
}

function listed(items: string[]): string {
  return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function languages(tracks: SubtitleTrackData[]): string[] {
  const names = tracks.map(baseLanguage).filter((name) => name && name !== "UND");
  // "Chinese Simplified" and "Chinese Traditional" are both Chinese in a sentence.
  return [...new Set(names.map((name) => name.replace(/\s+(?:Simplified|Traditional)$/i, "")))];
}

/** Sentences about the film's own subtitles, built from its tracks and its sources. */
export function subtitleNotes(subs: readonly SubtitleTrackData[], draft: DescriptionDraft): string[] {
  const used = subs.filter((track) => track.enabled !== false);
  const isPgs = (track: SubtitleTrackData) => /pgs/i.test(track.codec ?? "") || /\(PGS\)/i.test(track.name);
  const text = languages(used.filter((track) => !isPgs(track) && track.file));
  const pgs = languages(used.filter(isPgs));
  const { sources } = shownRows(draft);
  const provider = sources.findIndex(
    (row) => row.origin !== "remux" && parseProvides(row.provides).known.includes("Subtitles"),
  ) + 1;

  const out: string[] = [];
  const english = text.filter((name) => name === "English");
  const others = text.filter((name) => name !== "English");
  if (english.length) out.push("English subtitles OCR-ed from Source 1.");
  if (provider) {
    if (others.length) {
      out.push(
        others.length > 4
          ? `Subtitles from Source ${provider} added and retimed to the encode.`
          : `${listed(others)} subtitles OCR-ed from Source ${provider}, retimed and added to the encode.`,
      );
      out.push(
        others.length > 4
          ? `Subtitles used are from the retail releases in Source ${provider}.`
          : `${listed(others)} subtitles from Source ${provider}, retimed to the encode.`,
      );
    } else if (english.length) out.push(`English subtitles from Source ${provider}, retimed to the encode.`);
  } else if (others.length && others.length <= 4) {
    out.push(`${listed(others)} subtitles OCR-ed from Source 1.`);
  }
  if (pgs.length && text.length) out.push(`${listed(pgs)} subtitles left as PGS.`);

  const have = new Set(draft.notes.filter((row) => !row.hidden).map((row) => clean(row.text).toLowerCase()));
  return out.filter((note) => !have.has(note.toLowerCase()));
}

/* ---------------------------------------------------------------- films that belong together */

export interface FilmGroup {
  title: string;
  films: Film[];
  /** Episodes can share one description; the parts of a film series are described one by one. */
  episodes: boolean;
}

const season = (film: Film) => /^S\d+/.exec(episodeLabel(film))?.[0] ?? "";

/** The season or film series `film` is part of, or null for a film alone. */
export function filmGroup(film: Film, films: readonly Film[]): FilmGroup | null {
  const group = groupBySeries(films).find((item) => item.films.some((other) => other.id === film.id));
  if (!group) return null;
  const same = group.films.filter((other) => other.path && season(other) === season(film));
  return same.length > 1 ? { title: group.title, films: same, episodes: !group.key.startsWith("part:") } : null;
}

/** Where a description stands, seen from its text alone. */
export function descriptionStage(text: string | undefined): "none" | "open" | "written" {
  if (!text?.trim()) return "none";
  return placeholderLines(text).length ? "open" : "written";
}
