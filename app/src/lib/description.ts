/**
 * The release description as rows: the shape of `film describe --json`, the
 * edits the form makes, and the merge that keeps them when the engine reads the
 * film again. No React and no bridge here. The engine side is `engine/describe.py`.
 */

export type RowKind = "sources" | "comps" | "notes";

/** The reading order of the release notes. Keep in sync with NOTE_TOPICS in `engine/description.py`. */
export const NOTE_TOPICS = [
  { id: "tools", label: "Tools", heading: "TOOLS", color: "#95a5a6" },
  { id: "video", label: "Video", heading: "VIDEO", color: "#e74c3c" },
  { id: "audio", label: "Audio", heading: "AUDIO", color: "#1abc9c" },
  { id: "commentary", label: "Commentary", heading: "COMMENTARY", color: "#3498db" },
  { id: "subtitles", label: "Subtitles", heading: "SUBS", color: "#f1c40f" },
  { id: "chapters", label: "Chapters", heading: "CHAPTERS", color: "#9b59b6" },
  { id: "other", label: "Other", heading: "OTHER", color: "#B4C0CC" },
] as const;

export type NoteTopic = (typeof NOTE_TOPICS)[number]["id"];
/** The reason of a repack is a note too; it has its own field and stands above everything else. */
export type NoteSection = "repack" | NoteTopic;

const SECTION_ORDER: readonly NoteSection[] = ["repack", ...NOTE_TOPICS.map((topic) => topic.id)];

const VIDEO_NOTE_KEYS = new Set([
  "size", "video-share", "deinterlace", "crop", "resize", "filters-pre", "filters-post",
  "dv", "hdr10", "hdr10plus", "dirty", "hdr",
]);

export function isNoteSection(value: unknown): value is NoteSection {
  return SECTION_ORDER.includes(value as NoteSection);
}

/** The section of a generated note, for an engine that does not say it. */
export function noteSectionFor(key: string): NoteTopic {
  const base = key.replace(/-(?:ep-.*|e\d+)$/, "");
  if (key.startsWith("audio-")) return "audio";
  return VIDEO_NOTE_KEYS.has(base) ? "video" : base === "chapters" || base === "qpfile" ? "chapters" : "other";
}

export const REPACK_NOTE = /^\s*(?:repack|proper)\d*\b(?:\s+reason)?\s*[:–—-]*\s*/i;
const TOOL_NAMES =
  /\b(?:eac3to|dgdemux|dgindex\w*|makemkv|mkvtoolnix|bdinfo|bitrate viewer|ffsubsync|subtitle edit|supmover|staxrip|vapoursynth)\b/gi;
const OWN_NOTES: readonly [NoteTopic, RegExp][] = [
  ["subtitles", /\b(?:subtitles?|subs?|subtitr\w*|ocr(?:-ed)?|pgs|srt|sdh|forced)\b/i],
  ["commentary", /\bcommentar(?:y|ies)\b/i],
  ["audio", /\b(?:audio|dts(?:-hd)?|truehd|atmos|lpcm|flac|aac|dd\+|e-?ac-?3|opus|downmix\w*|dither\w*|mix(?:es|ed)?|soundtrack|tracks?)\b/i],
  ["video", /\b(?:crop(?:ped|ping)?|resiz(?:e|ed|ing)|deinterlac\w*|qtgmc|tivtc|dirty lines?|dolby vision|hdr(?:10\+?)?|video bitrate|(?:deband|denois|sharpen|grain|filter)\w*)\b/i],
  ["chapters", /\bchapters?\b/i],
];

/** Where an own note belongs, by its text: the same careful guess as infer_note_section in the engine. */
export function inferNoteSection(text: string): NoteSection {
  if (REPACK_NOTE.test(text)) return "repack";
  const hits = OWN_NOTES.filter(([, pattern]) => pattern.test(text)).map(([topic]) => topic);
  const tools = new Set(text.match(TOOL_NAMES)?.map((name) => name.toLowerCase()));
  if (tools.size > 1 || (tools.size && !hits.length)) return "tools";
  if (hits.length === 2 && hits.includes("commentary") && hits.includes("audio")) return "commentary";
  return hits.length === 1 ? hits[0] : "other";
}

interface RowBase {
  id: string;
  /** Stable React key: survives the renumbering of the user's notes on save. */
  uid: string;
  hidden: boolean;
}

export interface SourceRow extends RowBase {
  origin: "remux" | "compare" | "user";
  auto: { name: string; provides: string; credit: string } | null;
  name: string;
  provides: string;
  credit: string;
}

export interface CompRow extends RowBase {
  origin: "auto" | "user";
  auto: { title: string; url: string } | null;
  title: string;
  url: string;
}

export interface NoteRow extends RowBase {
  origin: "auto" | "custom";
  auto: { text: string } | null;
  text: string;
  section: NoteSection;
}

export type DescriptionRow = SourceRow | CompRow | NoteRow;

export interface SeriesInfo {
  dirs: string[];
  auto: { title: string; name: string };
  title: string;
  name: string;
}

export interface DescriptionDraft {
  sources: SourceRow[];
  comps: CompRow[];
  notes: NoteRow[];
  series: SeriesInfo | null;
}

export interface MemoryItem {
  value: string;
  count: number;
  last: string;
  provides?: string;
  credit?: string;
}

export interface DescriptionMemory {
  names: MemoryItem[];
  provides: MemoryItem[];
  credits: MemoryItem[];
  notes: MemoryItem[];
}

export interface DescriptionWarning {
  code: string;
  message: string;
  section: "sources" | "comps" | "notes" | "series" | "text" | "";
  id: string;
  suggestion: string;
}

export interface DescriptionChange {
  what: "bitrate" | "log" | "size";
  episode: number | null;
  old: string;
  new: string;
}

export interface ImportReport {
  unparsed: { line: number; text: string }[];
  placeholders: { line: number; text: string }[];
  refreshed: { what: string; old: string; new: string }[];
  counts?: { sources: number; comps: number; notes: number; logs: number };
  differences: string[];
}

interface EngineNote {
  key: string;
  origin: "auto" | "custom";
  auto: string | null;
  text: string;
  section?: NoteSection;
  hidden: boolean;
}

/** `film describe --json` */
export interface DescribeResult {
  schema: number;
  dir: string;
  name: string;
  has_model: boolean;
  films: {
    dir: string;
    name: string;
    episode: number | null;
    bitrate: number | null;
    size_percent: number | null;
    final: boolean;
    source_online: boolean;
    log: boolean;
  }[];
  model: {
    sources: Omit<SourceRow, "uid">[];
    comps: Omit<CompRow, "uid">[];
    notes: EngineNote[];
    series: SeriesInfo | null;
  };
  text: string;
  /** The layout with everything filled in but the rows of the form; an older engine does not send it. */
  frame?: string;
  /** Links the engine adds below the comparisons: plots, bitrate and other proofs. */
  proofs?: string[];
  current: string | null;
  edited_by_hand: boolean;
  stale: boolean;
  changes: DescriptionChange[];
  warnings: DescriptionWarning[];
  memory: DescriptionMemory;
  import?: ImportReport;
}

export const ROW_FIELDS = {
  sources: ["name", "provides", "credit"],
  comps: ["title", "url"],
  notes: ["text"],
} as const;

type AnyRow = RowBase & { origin: string; auto: Record<string, string> | null } & Record<string, unknown>;

export function isDescribeResult(value: unknown): value is DescribeResult {
  const model = (value as DescribeResult | null)?.model;
  return (
    (value as DescribeResult | null)?.schema === 1 &&
    Array.isArray(model?.sources) &&
    Array.isArray(model?.comps) &&
    Array.isArray(model?.notes)
  );
}

export function draftFromResult(result: DescribeResult): DescriptionDraft {
  const { sources, comps, notes, series } = result.model;
  return {
    sources: sources.map((row) => ({ ...row, uid: row.id })),
    comps: comps.map((row) => ({ ...row, uid: row.id })),
    notes: notes.map(({ key, origin, auto, text, hidden, section }) => {
      const fromTopic = origin === "custom" && section === undefined;
      return {
        id: key,
        uid: key,
        origin,
        auto: auto === null ? null : { text: auto },
        text,
        section: isNoteSection(section) ? section : fromTopic ? inferNoteSection(text) : noteSectionFor(key),
        hidden,
      };
    }),
    series,
  };
}

/** The engine stores one line of text without outer spaces. */
export function clean(value: string): string {
  return value.split(/\s+/).filter(Boolean).join(" ");
}

export function isLink(value: string): boolean {
  return /^https?:\/\/[^\s[\]]+$/.test(clean(value));
}

const PLACEHOLDER = /^\s*X{3,}\s*!?\s*$|X{5,}|SLOWPICSLINK|thanks XXX\b/;

export function isPlaceholder(value: string): boolean {
  return PLACEHOLDER.test(value);
}

function fieldsOf(kind: RowKind): readonly string[] {
  return ROW_FIELDS[kind];
}

/** Fields that differ from the generated value. */
export function editedFields(kind: RowKind, row: DescriptionRow): string[] {
  const { auto } = row;
  if (!auto) return [];
  const values = row as unknown as AnyRow;
  return fieldsOf(kind).filter(
    (field) => clean(String(values[field])) !== clean((auto as Record<string, string>)[field] ?? ""),
  );
}

export function isBlank(kind: RowKind, row: DescriptionRow): boolean {
  const values = row as unknown as AnyRow;
  return fieldsOf(kind).every((field) => !clean(String(values[field])));
}

/** Only the user's own rows can be removed; generated ones are hidden instead. */
export function isOwn(row: DescriptionRow): boolean {
  return row.origin === "user" || row.origin === "custom";
}

/* ---------------------------------------------------------------- edits */

function rowsOf(draft: DescriptionDraft, kind: RowKind): DescriptionRow[] {
  return draft[kind];
}

function withRows(draft: DescriptionDraft, kind: RowKind, rows: DescriptionRow[]): DescriptionDraft {
  return { ...draft, [kind]: rows };
}

export function updateRow(
  draft: DescriptionDraft,
  kind: RowKind,
  uid: string,
  patch: Partial<SourceRow> | Partial<CompRow> | Partial<NoteRow>,
): DescriptionDraft {
  return withRows(
    draft,
    kind,
    rowsOf(draft, kind).map((row) => (row.uid === uid ? ({ ...row, ...patch } as DescriptionRow) : row)),
  );
}

export function moveRow(draft: DescriptionDraft, kind: RowKind, uid: string, to: number): DescriptionDraft {
  const rows = [...rowsOf(draft, kind)];
  const from = rows.findIndex((row) => row.uid === uid);
  if (from < 0 || to < 0 || to >= rows.length || to === from) return draft;
  const [row] = rows.splice(from, 1);
  rows.splice(to, 0, row);
  return withRows(draft, kind, rows);
}

export function removeRow(draft: DescriptionDraft, kind: RowKind, uid: string): DescriptionDraft {
  return withRows(draft, kind, rowsOf(draft, kind).filter((row) => row.uid !== uid));
}

/** Move one of the user's notes to another section, at the end of that section's rows. */
export function moveNoteToSection(draft: DescriptionDraft, uid: string, section: NoteSection): DescriptionDraft {
  const row = draft.notes.find((item) => item.uid === uid);
  if (!row || !isOwn(row) || row.section === section) return draft;
  const moved = { ...row, section };
  const rest = draft.notes.filter((item) => item.uid !== uid);
  rest.splice(noteInsertIndex(rest, section), 0, moved);
  return { ...draft, notes: rest };
}

export function insertRow(
  draft: DescriptionDraft,
  kind: RowKind,
  row: DescriptionRow,
  index = rowsOf(draft, kind).length,
): DescriptionDraft {
  const rows = [...rowsOf(draft, kind)];
  rows.splice(index, 0, row);
  return withRows(draft, kind, rows);
}

export function resetRow(draft: DescriptionDraft, kind: RowKind, uid: string): DescriptionDraft {
  const row = rowsOf(draft, kind).find((item) => item.uid === uid);
  return row?.auto ? updateRow(draft, kind, uid, { ...row.auto }) : draft;
}

function nextNumber(rows: DescriptionRow[], prefix: string): number {
  return rows.reduce((max, row) => {
    const match = new RegExp(`^${prefix}-(\\d+)$`).exec(row.id);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0) + 1;
}

let uidCounter = 0;
function newUid(): string {
  uidCounter += 1;
  return `new-${uidCounter}-${Math.random().toString(36).slice(2, 7)}`;
}

/** The engine keeps ids of the form user-N, so the row keeps its identity after a save. */
export function newSource(draft: DescriptionDraft, values: Partial<SourceRow> = {}): SourceRow {
  return {
    name: "",
    provides: "",
    credit: "",
    ...values,
    id: `user-${nextNumber(draft.sources, "user")}`,
    uid: newUid(),
    origin: "user",
    auto: null,
    hidden: false,
  };
}

export function newComp(draft: DescriptionDraft, values: Partial<CompRow> = {}): CompRow {
  return {
    title: "",
    url: "",
    ...values,
    id: `user-${nextNumber(draft.comps, "user")}`,
    uid: newUid(),
    origin: "user",
    auto: null,
    hidden: false,
  };
}

export function newNote(text = "", section: NoteSection = "other"): NoteRow {
  const uid = newUid();
  return { id: uid, uid, origin: "custom", auto: null, text, section, hidden: false };
}

/** A new note goes at the end of its section, before the sections that follow it. */
export function noteInsertIndex(notes: NoteRow[], section: NoteSection = "other"): number {
  const last = notes.map((row) => row.section).lastIndexOf(section);
  if (last >= 0) return last + 1;
  const rank = SECTION_ORDER.indexOf(section);
  const next = notes.findIndex((row) => SECTION_ORDER.indexOf(row.section) > rank);
  return next < 0 ? notes.length : next;
}

/* ---------------------------------------------------------------- payload */

/** What `film describe --save` gets. A link that is not a link yet is left out, so the rest can be saved. */
export function toPayload(draft: DescriptionDraft) {
  return {
    sources: draft.sources
      .filter((row) => row.auto || !isBlank("sources", row))
      .map(({ id, name, provides, credit, hidden, auto }) => ({
        id,
        name: clean(name),
        provides: clean(provides),
        credit: clean(credit),
        hidden,
        auto,
      })),
    comps: draft.comps
      .filter((row) => row.auto || clean(row.title) || isLink(row.url))
      .map(({ id, title, url, hidden, auto }) => ({
        id,
        title: clean(title),
        ...(clean(url) === "" || isLink(url) ? { url: clean(url) } : {}),
        hidden,
        auto,
      })),
    notes: draft.notes
      .filter((row) => row.auto || clean(row.text))
      .map(({ id, text, section, hidden, auto }) => ({
        key: id.startsWith("new-") ? "" : id,
        text: clean(text),
        section,
        hidden,
        auto: auto?.text ?? null,
      })),
    ...(draft.series ? { series: { title: clean(draft.series.title), name: clean(draft.series.name) } } : {}),
  };
}

export function sameContent(left: DescriptionDraft, right: DescriptionDraft): boolean {
  return JSON.stringify(toPayload(left)) === JSON.stringify(toPayload(right));
}

/** A link the user typed that cannot be saved yet. */
export function hasInvalidLink(draft: DescriptionDraft): boolean {
  return draft.comps.some((row) => clean(row.url) !== "" && !isLink(row.url));
}

/* ---------------------------------------------------------------- merge */

/**
 * The engine numbers the user's notes by position on every save. Give the rows
 * of `draft` the numbers their text had in `sent`.
 */
export function renumberNotes(sent: DescriptionDraft, draft: DescriptionDraft): DescriptionDraft {
  const ids = new Map<string, string>();
  for (const row of sent.notes) {
    if (row.origin === "custom" && clean(row.text)) ids.set(row.uid, `custom-${ids.size + 1}`);
  }
  return {
    ...draft,
    notes: draft.notes.map((row) =>
      row.origin !== "custom" ? row : { ...row, id: ids.get(row.uid) ?? (row.id.startsWith("new-") ? row.id : newUid()) },
    ),
  };
}

function mergeRows(kind: RowKind, base: AnyRow[], draft: AnyRow[], server: AnyRow[]): AnyRow[] {
  const baseById = new Map(base.map((row) => [row.id, row]));
  const serverById = new Map(server.map((row) => [row.id, row]));
  const fields = fieldsOf(kind);
  const same = (a: unknown, b: unknown) => clean(String(a)) === clean(String(b));

  const kept: AnyRow[] = [];
  for (const row of draft) {
    const known = baseById.get(row.id);
    const next = serverById.get(row.id);
    if (!next) {
      const untouched =
        known && known.hidden === row.hidden && fields.every((field) => same(row[field], known[field]));
      // New here, edited while the engine dropped it, or an empty row waiting to be filled in.
      const waiting = !row.auto && fields.every((field) => same(row[field], ""));
      if (!untouched || waiting) kept.push(row);
      continue;
    }
    const merged: AnyRow = { ...next, uid: row.uid };
    for (const field of fields) {
      const edited = !known || !same(row[field], known[field]);
      // An equal value keeps the spaces the user is still typing.
      if (edited || same(row[field], next[field])) merged[field] = row[field];
    }
    // Moving an own note to another section is an edit, not a field of the generated value.
    if (kind === "notes" && (!known || row.section !== known.section)) merged.section = row.section;
    if (!known || row.hidden !== known.hidden) merged.hidden = row.hidden;
    kept.push(merged);
  }

  const draftIds = new Set(draft.map((row) => row.id));
  const added = server.filter((row) => !draftIds.has(row.id) && !baseById.has(row.id));
  const common = (rows: AnyRow[], other: Set<string>) => rows.map((row) => row.id).filter((id) => other.has(id));
  const baseIds = new Set(base.map((row) => row.id));
  const reordered = common(draft, baseIds).join("\n") !== common(base, draftIds).join("\n");

  let out = kept;
  if (!reordered) {
    // Not moved here: follow the engine's order, with local rows after the row they were added after.
    const keptById = new Map(kept.map((row) => [row.id, row]));
    out = server.filter((row) => keptById.has(row.id)).map((row) => keptById.get(row.id)!);
    kept.forEach((row, index) => {
      if (serverById.has(row.id)) return;
      const before = kept.slice(0, index).reverse().find((item) => out.includes(item));
      out.splice(before ? out.indexOf(before) + 1 : 0, 0, row);
    });
  }
  for (const row of added) {
    const order = server.map((item) => item.id);
    const before = order
      .slice(0, order.indexOf(row.id))
      .reverse()
      .map((id) => out.findIndex((item) => item.id === id))
      .find((index) => index >= 0);
    const uid = out.some((item) => item.uid === row.uid) ? newUid() : row.uid;
    out.splice(before === undefined ? 0 : before + 1, 0, { ...row, uid });
  }
  return out;
}

/**
 * Take what the engine reads now (`server`) into the form (`draft`), keeping
 * every edit made since `base`, the engine state the draft started from.
 */
export function mergeDraft(
  base: DescriptionDraft,
  draft: DescriptionDraft,
  server: DescriptionDraft,
): DescriptionDraft {
  const merge = <T extends DescriptionRow>(kind: RowKind, a: T[], b: T[], c: T[]): T[] =>
    mergeRows(kind, a as unknown as AnyRow[], b as unknown as AnyRow[], c as unknown as AnyRow[]) as unknown as T[];
  let series = server.series;
  if (series && draft.series && base.series) {
    series = {
      ...series,
      title: draft.series.title !== base.series.title ? draft.series.title : series.title,
      name: draft.series.name !== base.series.name ? draft.series.name : series.name,
    };
  }
  return {
    sources: merge("sources", base.sources, draft.sources, server.sources),
    comps: merge("comps", base.comps, draft.comps, server.comps),
    notes: merge("notes", base.notes, draft.notes, server.notes),
    series,
  };
}

/* ---------------------------------------------------------------- what a source provides */

export const PROVIDES = ["Video", "Audio", "Subtitles", "Chapters", "Comparisons"] as const;
export type Provided = (typeof PROVIDES)[number];

/** "Video, audio and chapter names" -> the known parts and the free text. */
export function parseProvides(text: string): { known: Provided[]; other: string } {
  const known: Provided[] = [];
  const other: string[] = [];
  for (const part of text.split(/\s*,\s*|\s+and\s+|\s*&\s*/i).map(clean).filter(Boolean)) {
    const hit = PROVIDES.find((item) => item.toLowerCase() === part.toLowerCase());
    if (hit) {
      if (!known.includes(hit)) known.push(hit);
    } else other.push(part);
  }
  return { known, other: other.join(", ") };
}

/** The wording of the engine: "Video, audio, subtitles and chapters". */
export function formatProvides(known: readonly Provided[], other = ""): string {
  const parts: string[] = PROVIDES.filter((item) => known.includes(item));
  if (clean(other)) parts.push(clean(other));
  const words = parts.map((part, index) => (index && (PROVIDES as readonly string[]).includes(part) ? part.toLowerCase() : part));
  return words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

export function toggleProvides(text: string, item: Provided): string {
  const { known, other } = parseProvides(text);
  return formatProvides(known.includes(item) ? known.filter((x) => x !== item) : [...known, item], other);
}

/* ---------------------------------------------------------------- names and links */

const VIDEO_EXT = /\.(?:mkv|mp4|m2ts|ts|avi|mov|vob|iso|mpls|srt|sup|ass)$/i;
const NOT_A_GROUP = new Set(["hd", "dl", "ray", "rip", "es", "x", "ma", "hra", "ex", "r", "remux"]);

/** A pasted path becomes the name of its file. */
export function sourceName(value: string): string {
  const text = clean(value.replace(/^"|"$/g, ""));
  const last = /[\\/]/.test(text) && /^(?:[a-z]:|[\\/])/i.test(text) ? (text.split(/[\\/]+/).filter(Boolean).pop() ?? text) : text;
  return last.replace(VIDEO_EXT, "");
}

/** Group at the end of a release name, as the engine proposes the credit. */
export function sourceGroup(value: string): string {
  const name = sourceName(value).replace(/\s*\(\d+\)$|\[[^\]]*\]$/, "").trim();
  const group = name.includes("-") ? name.slice(name.lastIndexOf("-") + 1).trim() : "";
  return !group || /[\s.()[\]\\/]/.test(group) || /^\d+$/.test(group) || NOT_A_GROUP.has(group.toLowerCase())
    ? ""
    : group;
}

/** Links in pasted text; BBCode links keep their title. */
export function linksFromText(text: string): { url: string; title: string }[] {
  const found: { url: string; title: string }[] = [];
  const add = (url: string, title: string) => {
    const link = url.replace(/[).,;]+$/, "").replace(/\/+$/, "");
    if (isLink(link) && !found.some((item) => item.url === link)) found.push({ url: link, title: clean(title) });
  };
  const rest = text.replace(/\[url=([^\]]+)\](.*?)\[\/url\]/gi, (_all, url: string, title: string) => {
    add(url.trim(), title.replace(/\[\/?[^\]]*\]/g, ""));
    return " ";
  });
  for (const match of rest.matchAll(/https?:\/\/[^\s[\]"'<>]+/g)) add(match[0], "");
  return found;
}

/** Put pasted links into the rows that miss one, then into new rows. */
export function addLinks(draft: DescriptionDraft, links: { url: string; title: string }[]): DescriptionDraft {
  let next = draft;
  for (const link of links) {
    if (next.comps.some((row) => clean(row.url).replace(/\/+$/, "") === link.url)) continue;
    const open = next.comps.find((row) => !row.hidden && !clean(row.url));
    next = open
      ? updateRow(next, "comps", open.uid, { url: link.url, ...(link.title ? { title: link.title } : {}) })
      : insertRow(next, "comps", newComp(next, link));
  }
  return next;
}
