export interface ChapterRow {
  key: string;
  uid?: string;
  start: string;
  name: string;
  language?: string;
  languageIetf?: string;
  /** The same name in other languages; kept as they are. */
  otherNames?: { name: string; language?: string; languageIetf?: string }[];
  flagHidden?: string;
  flagEnabled?: string;
}

export interface ChapterDraft {
  editionUid: string;
  editionFlagHidden: string;
  editionFlagDefault: string;
  rows: ChapterRow[];
}

export interface ChapterRowValidation {
  startNs: number | null;
  frame: number | null;
  errors: string[];
}

export interface ChapterValidation {
  fps: number | null;
  row: Record<string, ChapterRowValidation>;
  errors: string[];
  qpFrames: number[] | null;
  qpText: string | null;
  xml: string | null;
  normalized: ChapterDraft | null;
}

export interface QpComparison {
  matches: boolean;
  existingFrames: number[];
  missing: number[];
  extra: number[];
  malformed: boolean;
}

const NS_PER_SECOND = 1_000_000_000;
let rowKey = 0;

export function nextChapterRowKey(): string {
  rowKey += 1;
  return `chapter-row-${rowKey}`;
}

export function makeChapterUid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const words = new Uint32Array(2);
    crypto.getRandomValues(words);
    let value = (BigInt(words[0]) << 32n) | BigInt(words[1]);
    if (value === 0n) value = 1n;
    return value.toString();
  }
  return `${BigInt(Date.now()) * 1_000_003n + BigInt(Math.floor(Math.random() * 1_000_000))}`;
}

export function parseFps(value: string | number | null | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  if (!value) return null;
  const text = value.trim();
  const ratio = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(text);
  const fps = ratio ? Number(ratio[1]) / Number(ratio[2]) : Number(text);
  return Number.isFinite(fps) && fps > 0 ? fps : null;
}

/** Python's round() (used by film.py write_qpfile) is ties-to-even. */
export function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const fraction = value - floor;
  if (Math.abs(fraction - 0.5) < 1e-9) return floor % 2 === 0 ? floor : floor + 1;
  return fraction < 0.5 ? floor : floor + 1;
}

export function chapterFrame(startNs: number, fps: number): number {
  return roundHalfEven((startNs / NS_PER_SECOND) * fps);
}

export function parseChapterTime(value: string): number | null {
  const text = value.trim().replace(",", ".");
  if (!text) return null;
  const match =
    /^(?:(\d{1,3}):)?(?:(\d{1,3}):)?(\d{1,2})(?:\.(\d{1,9}))?$/.exec(text);
  if (!match) return null;
  const parts = text.split(":");
  if (parts.length > 3) return null;
  let hours = 0;
  let minutes = 0;
  let secondsText = "";
  if (parts.length === 3) {
    if (!/^\d{1,3}$/.test(parts[0]) || !/^\d{1,2}$/.test(parts[1])) return null;
    hours = Number(parts[0]);
    minutes = Number(parts[1]);
    secondsText = parts[2];
    if (minutes >= 60) return null;
  } else if (parts.length === 2) {
    if (!/^\d{1,3}$/.test(parts[0])) return null;
    minutes = Number(parts[0]);
    secondsText = parts[1];
  } else {
    secondsText = parts[0];
  }
  const secondsMatch = /^(\d{1,2})(?:\.(\d{1,9}))?$/.exec(secondsText);
  if (!secondsMatch) return null;
  const seconds = Number(secondsMatch[1]);
  if (seconds >= 60) return null;
  const nanos = Number((secondsMatch[2] ?? "").padEnd(9, "0") || "0");
  const ns = ((hours * 60 + minutes) * 60 + seconds) * NS_PER_SECOND + nanos;
  return Number.isSafeInteger(ns) ? ns : null;
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

function splitTime(ns: number): {
  hours: number;
  minutes: number;
  seconds: number;
  nanos: string;
} {
  const safe = Math.max(0, Math.trunc(ns));
  const totalSeconds = Math.floor(safe / NS_PER_SECOND);
  return {
    hours: Math.floor(totalSeconds / 3600),
    minutes: Math.floor((totalSeconds % 3600) / 60),
    seconds: totalSeconds % 60,
    nanos: pad(safe % NS_PER_SECOND, 9),
  };
}

/** Compact editable timecode: H:MM:SS.mmm, with more digits kept when present. */
export function formatChapterTime(ns: number): string {
  const parts = splitTime(ns);
  const fraction = parts.nanos.replace(/0+$/, "").padEnd(3, "0");
  return `${pad(parts.hours)}:${pad(parts.minutes)}:${pad(parts.seconds)}.${fraction}`;
}

/** Matroska chapter timestamps always use nine fractional digits. */
export function formatChapterXmlTime(ns: number): string {
  const parts = splitTime(ns);
  return `${pad(parts.hours)}:${pad(parts.minutes)}:${pad(parts.seconds)}.${parts.nanos}`;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function directChildren(parent: Element, tag: string): Element[] {
  return Array.from(parent.children).filter((child) => child.tagName === tag);
}

function childText(parent: Element, tag: string): string | undefined {
  const child = directChildren(parent, tag)[0];
  return child?.textContent ?? undefined;
}

function optionalFlag(parent: Element, tag: string): string | undefined {
  const value = childText(parent, tag);
  return value === undefined ? undefined : value === "1" ? "1" : "0";
}

export function parseChapterXml(xml: string): ChapterDraft {
  if (typeof DOMParser === "undefined") throw new Error("XML parsing needs a browser context.");
  const document = new DOMParser().parseFromString(xml, "application/xml");
  if (document.getElementsByTagName("parsererror").length > 0) {
    throw new Error("chapters.xml is not valid XML.");
  }
  const root = document.documentElement;
  if (root?.tagName !== "Chapters") throw new Error("chapters.xml has no <Chapters> root.");
  const editions = directChildren(root, "EditionEntry");
  if (editions.length !== 1) {
    throw new Error("Chapters supports one EditionEntry with flat chapters.");
  }
  const edition = editions[0];
  const uid = childText(edition, "EditionUID");
  const rows: ChapterRow[] = directChildren(edition, "ChapterAtom").map((atom, index) => {
    if (directChildren(atom, "ChapterAtom").length > 0) {
      throw new Error("Nested ChapterAtom entries are not supported.");
    }
    const rowUid = childText(atom, "ChapterUID");
    const startRaw = childText(atom, "ChapterTimeStart") ?? "";
    const startNs = parseChapterTime(startRaw);
    if (startNs === null) {
      throw new Error(`Chapter ${index + 1} has an invalid ChapterTimeStart: ${startRaw || "(empty)"}.`);
    }
    const [display, ...others] = directChildren(atom, "ChapterDisplay");
    return {
      key: rowUid ? `uid-${rowUid}` : nextChapterRowKey(),
      uid: rowUid || undefined,
      start: formatChapterTime(startNs),
      name: display ? childText(display, "ChapterString") ?? "" : "",
      language: display ? childText(display, "ChapterLanguage") : undefined,
      languageIetf: display ? childText(display, "ChapLanguageIETF") : undefined,
      otherNames: others.length
        ? others.map((item) => ({
            name: childText(item, "ChapterString") ?? "",
            language: childText(item, "ChapterLanguage"),
            languageIetf: childText(item, "ChapLanguageIETF"),
          }))
        : undefined,
      flagHidden: optionalFlag(atom, "ChapterFlagHidden"),
      flagEnabled: optionalFlag(atom, "ChapterFlagEnabled"),
    };
  });
  return {
    editionUid: uid ?? makeChapterUid(),
    editionFlagHidden: optionalFlag(edition, "EditionFlagHidden") ?? "0",
    editionFlagDefault: optionalFlag(edition, "EditionFlagDefault") ?? "0",
    rows,
  };
}

export function emptyChapterDraft(): ChapterDraft {
  return {
    editionUid: makeChapterUid(),
    editionFlagHidden: "0",
    editionFlagDefault: "0",
    rows: [],
  };
}

export function cloneChapterDraft(draft: ChapterDraft): ChapterDraft {
  return { ...draft, rows: draft.rows.map((row) => ({ ...row })) };
}

export function normalizeChapterDraft(
  draft: ChapterDraft,
  rowStarts: Record<string, number>,
): ChapterDraft {
  return {
    ...draft,
    rows: draft.rows.map((row) => ({
      ...row,
      name: row.name.trim(),
      start: formatChapterTime(rowStarts[row.key]),
    })),
  };
}

export function serializeChapterXml(
  draft: ChapterDraft,
  rowStarts: Record<string, number>,
): string {
  const lines = [
    '<?xml version="1.0"?>',
    '<!-- <!DOCTYPE Chapters SYSTEM "matroskachapters.dtd"> -->',
    "<Chapters>",
    "  <EditionEntry>",
    `    <EditionFlagHidden>${draft.editionFlagHidden}</EditionFlagHidden>`,
    `    <EditionFlagDefault>${draft.editionFlagDefault}</EditionFlagDefault>`,
    `    <EditionUID>${draft.editionUid}</EditionUID>`,
  ];
  for (const row of draft.rows) {
    const startNs = rowStarts[row.key];
    if (startNs === undefined) throw new Error(`Missing parsed start for ${row.name || row.key}.`);
    lines.push("    <ChapterAtom>");
    if (row.uid) lines.push(`      <ChapterUID>${row.uid}</ChapterUID>`);
    lines.push(`      <ChapterTimeStart>${formatChapterXmlTime(startNs)}</ChapterTimeStart>`);
    if (row.flagHidden !== undefined) lines.push(`      <ChapterFlagHidden>${row.flagHidden}</ChapterFlagHidden>`);
    if (row.flagEnabled !== undefined) lines.push(`      <ChapterFlagEnabled>${row.flagEnabled}</ChapterFlagEnabled>`);
    for (const { name, language, languageIetf } of [row, ...(row.otherNames ?? [])]) {
      lines.push("      <ChapterDisplay>");
      lines.push(`        <ChapterString>${xmlEscape(name.trim())}</ChapterString>`);
      if (language) lines.push(`        <ChapterLanguage>${xmlEscape(language)}</ChapterLanguage>`);
      if (languageIetf) lines.push(`        <ChapLanguageIETF>${xmlEscape(languageIetf)}</ChapLanguageIETF>`);
      lines.push("      </ChapterDisplay>");
    }
    lines.push("    </ChapterAtom>");
  }
  lines.push("  </EditionEntry>", "</Chapters>", "");
  return lines.join("\n");
}

export function qpTextFromFrames(frames: number[]): string {
  return frames.map((frame) => `${frame} I\n`).join("");
}

export function qpFramesFromStarts(startsNs: number[], fps: number): number[] {
  const seen = new Set<number>();
  const frames: number[] = [];
  for (const startNs of startsNs) {
    const frame = chapterFrame(startNs, fps);
    if (seen.has(frame)) continue;
    seen.add(frame);
    frames.push(frame);
  }
  if (!seen.has(0)) frames.unshift(0);
  return frames;
}

export function readQpFrames(text: string): { frames: number[]; malformed: boolean } {
  const frames: number[] = [];
  let malformed = false;
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^(\d+)\s+([A-Za-z0-9]+)$/.exec(line);
    if (!match || match[2].toUpperCase() !== "I") {
      malformed = true;
      continue;
    }
    frames.push(Number(match[1]));
  }
  return { frames, malformed };
}

export function compareQpText(text: string | null | undefined, expected: number[]): QpComparison {
  if (!text) {
    return { matches: false, existingFrames: [], missing: [...expected], extra: [], malformed: false };
  }
  const parsed = readQpFrames(text);
  const expectedSet = new Set(expected);
  const existingSet = new Set(parsed.frames);
  const missing = expected.filter((frame) => !existingSet.has(frame));
  const extra = parsed.frames.filter((frame) => !expectedSet.has(frame));
  const matches =
    !parsed.malformed &&
    missing.length === 0 &&
    extra.length === 0 &&
    parsed.frames.length === expected.length &&
    parsed.frames.every((frame, index) => frame === expected[index]);
  return { matches, existingFrames: parsed.frames, missing, extra, malformed: parsed.malformed };
}

export function validateChapterDraft(
  draft: ChapterDraft,
  fps: number | null,
  totalFrames?: number | null,
): ChapterValidation {
  const row: Record<string, ChapterRowValidation> = {};
  const errors: string[] = [];
  const starts: number[] = [];
  const startsByKey: Record<string, number> = {};
  let previousStart = -1;
  let previousFrame = -1;
  for (const chapter of draft.rows) {
    const rowErrors: string[] = [];
    if (!chapter.name.trim()) rowErrors.push("Enter a chapter name.");
    const startNs = parseChapterTime(chapter.start);
    const frame = startNs !== null && fps !== null ? chapterFrame(startNs, fps) : null;
    if (startNs === null) {
      rowErrors.push("Start must be a time like 00:12:34.500.");
    } else if (frame !== null) {
      if (startNs <= previousStart) {
        rowErrors.push("Start must be after the previous chapter.");
      } else if (frame <= previousFrame) {
        rowErrors.push(`Frame ${frame} is already used by the previous chapter. Choose a later start.`);
      }
      if (totalFrames && frame >= totalFrames) {
        rowErrors.push(`Frame ${frame} is past the last video frame (${totalFrames - 1}).`);
      }
      starts.push(startNs);
      startsByKey[chapter.key] = startNs;
    } else {
      starts.push(NaN);
    }
    if (startNs !== null) {
      previousStart = startNs;
    }
    if (frame !== null) previousFrame = frame;
    row[chapter.key] = { startNs, frame, errors: rowErrors };
    for (const error of rowErrors) errors.push(`Chapter ${draft.rows.indexOf(chapter) + 1}: ${error}`);
  }
  if (draft.rows.length === 0) errors.push("Add at least one chapter or import them from a remux.");
  if (fps === null) errors.push("The film's frame rate is unavailable; QP cannot be regenerated.");
  const valid = errors.length === 0 && fps !== null;
  const qpFrames = valid ? qpFramesFromStarts(starts, fps) : null;
  return {
    fps,
    row,
    errors,
    qpFrames,
    qpText: qpFrames ? qpTextFromFrames(qpFrames) : null,
    xml: valid ? serializeChapterXml(draft, startsByKey) : null,
    normalized: valid ? normalizeChapterDraft(draft, startsByKey) : null,
  };
}
