/** The BBCode text of a draft, without waiting for the engine. */
import {
  NOTE_SECTIONS,
  clean,
  isLink,
  isPlaceholder,
  type DescribeResult,
  type DescriptionChange,
  type DescriptionDraft,
  type NoteSection,
} from "./description";

/** Rows that go into the text: shown, complete, without leftover placeholders. The same rule as the engine. */
export function shownRows(draft: DescriptionDraft) {
  const real = (...values: string[]) => !values.some(isPlaceholder);
  return {
    sources: draft.sources.filter(
      (row) => !row.hidden && clean(row.name) && real(row.name, row.provides, row.credit),
    ),
    comps: draft.comps.filter(
      (row) => !row.hidden && isLink(row.url) && clean(row.title) && real(row.title, row.url),
    ),
    notes: draft.notes.filter((row) => !row.hidden && clean(row.text) && real(row.text)),
  };
}

interface Blocks {
  sources: string;
  comps: string;
  noteVideo: string;
  noteAudio: string;
  noteSubtitles: string;
  noteOther: string;
}

type BlockName = keyof Blocks;

const BLOCK_NAMES: readonly BlockName[] = ["sources", "comps", "noteVideo", "noteAudio", "noteSubtitles", "noteOther"];

function blocks(draft: DescriptionDraft): Blocks {
  const { sources, comps, notes } = shownRows(draft);
  const noteRows = (section: NoteSection) =>
    notes
      .filter((row) => row.section === section)
      .map(({ text }) => `[*]${clean(text)}`)
      .join("\n");
  return {
    sources: sources
      .map(({ name, provides, credit }, index) => {
        const what = clean(provides) ? ` (${clean(provides)})` : "";
        const thanks = clean(credit) ? ` - thanks ${clean(credit).replace(/!+$/, "")}!` : "";
        return `[*][b]Source ${index + 1}:[/b] [color=#B4C0CC]${clean(name)}[/color]${what}${thanks}`;
      })
      .join("\n"),
    comps: comps
      .map(
        ({ title, url }) =>
          `[color=#e74c3c]▼[/color] [url=${clean(url)}]${clean(title)}[/url] [color=#e74c3c]▼[/color]`,
      )
      .join("\n"),
    noteVideo: noteRows("video"),
    noteAudio: noteRows("audio"),
    noteSubtitles: noteRows("subtitles"),
    noteOther: noteRows("other"),
  };
}

const heading = (name: string) => `[b][color=#e74c3c]${name}[/color][/b]`;
const noteHeading = (section: NoteSection) => {
  const style = NOTE_SECTIONS.find((item) => item.id === section)!;
  return `[size=18][b][color=${style.color}]█ ${style.heading}[/color][/b][/size]`;
};

/** The sections of the default template around their rows. */
const SECTION: Record<BlockName, (rows: string) => string> = {
  sources: (rows) => `[quote][size=12]${rows}\n[/size][/quote]\n\n`,
  comps: (rows) => `${heading("COMPS")}\n${rows}\n\n`,
  noteVideo: (rows) => `${noteHeading("video")}\n[list]\n${rows}\n[/list]\n\n`,
  noteAudio: (rows) => `${noteHeading("audio")}\n[list]\n${rows}\n[/list]\n\n`,
  noteSubtitles: (rows) => `${noteHeading("subtitles")}\n[list]\n${rows}\n[/list]\n\n`,
  noteOther: (rows) => `${noteHeading("other")}\n[list]\n${rows}\n[/list]\n\n`,
};

const LOGS_HEADING = /\[b\]\[color=[^\]]*\]x26[45][^\n]*LOGS[^\n]*\[\/color\]\[\/b\]/;

/** The first section heading or log heading after the block being inserted. */
function followingHeading(text: string, after: BlockName): number {
  const markers: string[] = [];
  for (const name of BLOCK_NAMES.slice(BLOCK_NAMES.indexOf(after) + 1)) {
    if (name === "comps") markers.push(heading("COMPS"));
    else if (name !== "sources") markers.push(noteHeading(name.slice(4).toLowerCase() as NoteSection));
  }
  let at = text.length;
  for (const marker of markers) {
    const found = text.indexOf(marker);
    if (found >= 0 && found < at) at = found;
  }
  const logs = LOGS_HEADING.exec(text);
  if (logs && logs.index < at) at = logs.index;
  return at < text.length ? at : -1;
}

/** Links the engine owns under COMPS: the slow.pics proof pages for plots and bitrate. */
export function proofLines(text: string): string[] {
  const proof = /\[url=[^\]]+\](?:(?:Plots|Bitrate) Source vs Encode|Reupscaled Downscale|Deinterlace (?:QTGMC|TIVTC) vs raw)(?: Episode \d+)?\[\/url\]/;
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => proof.test(line));
}

/**
 * `text` is what the engine built from `saved`. Put the rows of `draft` in it.
 * The title, numbers and logs stay the engine's, so a save gives the same text.
 */
export function composeText(text: string, saved: DescriptionDraft, draft: DescriptionDraft): string {
  const before = blocks(saved);
  const after = blocks(draft);
  const proofs = proofLines(text);
  let out = text;
  if (proofs.length) {
    const owned = new Set(proofs);
    out = out.split("\n").filter((line) => !owned.has(line.trim())).join("\n");
    // Proofs alone keep the COMPS heading; a new comparison must not add a second one.
    const empty = `${heading("COMPS")}\n\n`;
    if (!before.comps && out.includes(empty)) out = out.replace(empty, "");
  }
  for (const name of BLOCK_NAMES) {
    const old = before[name];
    const next = after[name];
    if (old === next) continue;
    if (old) {
      const section = SECTION[name](old);
      const target = !next && out.includes(section) ? section : old;
      const at = out.indexOf(target);
      if (at >= 0) out = out.slice(0, at) + next + out.slice(at + target.length);
      continue;
    }
    const anchor = followingHeading(out, name);
    const at = anchor >= 0 ? anchor : out.length;
    out = `${out.slice(0, at)}${anchor >= 0 ? "" : "\n"}${SECTION[name](next)}${out.slice(at)}`;
  }
  if (!proofs.length) return out;
  const lines = out.split("\n");
  const headingAt = lines.indexOf(heading("COMPS"));
  if (headingAt >= 0) {
    let at = headingAt + 1;
    while (at < lines.length && lines[at].trim() !== "") at++;
    lines.splice(at, 0, ...proofs);
    return lines.join("\n");
  }
  const anchor = followingHeading(out, "comps");
  if (anchor >= 0) {
    return `${out.slice(0, anchor)}${heading("COMPS")}\n${proofs.join("\n")}\n\n${out.slice(anchor)}`;
  }
  const lead = out.endsWith("\n\n") ? "" : out.endsWith("\n") ? "\n" : "\n\n";
  return `${out}${lead}${heading("COMPS")}\n${proofs.join("\n")}\n`;
}

const CODE = /\[code\][\s\S]*?\[\/code\]/g;

/**
 * New bitrate, size and log lines in a text edited by hand; everything else
 * stays. The generated text may carry both the encoder log and the dovi_tool
 * summary; they are replaced in order. null when a change cannot be placed
 * exactly once.
 */
export function updateNumbers(
  current: string,
  generated: string,
  changes: readonly DescriptionChange[],
): string | null {
  let out = current;
  for (const change of changes) {
    if (change.episode !== null) return null;
    if (change.what === "log") {
      const old = out.match(CODE) ?? [];
      const next = generated.match(CODE) ?? [];
      if (!next.length || old.length !== next.length) return null;
      let index = 0;
      out = out.replace(CODE, () => next[index++]);
      continue;
    }
    const parts = out.split(change.old);
    if (parts.length !== 2) return null;
    out = parts.join(change.new);
  }
  return out;
}

/** Lines of the current text that still hold a placeholder. */
export function placeholderLines(text: string): number[] {
  return text.split(/\r?\n/).flatMap((line, index) => (isPlaceholder(line) ? [index + 1] : []));
}

export function normalText(text: string | null | undefined): string {
  return (text ?? "").replace(/\r\n/g, "\n");
}

/** The text on disk is what the engine would write now. */
export function isCurrent(result: DescribeResult): boolean {
  return normalText(result.current) === normalText(result.text);
}
