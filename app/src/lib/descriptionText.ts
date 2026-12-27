/** The BBCode text of a draft, without waiting for the engine. */
import {
  clean,
  isLink,
  isPlaceholder,
  type DescribeResult,
  type DescriptionChange,
  type DescriptionDraft,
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
  notes: string;
}

function blocks(draft: DescriptionDraft): Blocks {
  const { sources, comps, notes } = shownRows(draft);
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
    notes: notes.map(({ text }) => `[*]${clean(text)}`).join("\n"),
  };
}

const heading = (name: string) => `[b][color=#e74c3c]${name}[/color][/b]`;

/** The sections of the default template around their rows. */
const SECTION: Record<keyof Blocks, (rows: string) => string> = {
  sources: (rows) => `[quote][size=12]${rows}\n[/size][/quote]\n\n`,
  comps: (rows) => `${heading("COMPS")}\n${rows}\n\n`,
  notes: (rows) => `${heading("NOTES")}\n[list]\n${rows}\n\n[/list]\n\n`,
};

const FOLLOWING: Record<keyof Blocks, RegExp> = {
  sources: /\[b\]\[color=[^\]]*\](?:COMPS|NOTES|PROOFS|x26[45][^[]*LOGS)\[/,
  comps: /\[b\]\[color=[^\]]*\](?:NOTES|PROOFS|x26[45][^[]*LOGS)\[/,
  notes: /\[b\]\[color=[^\]]*\](?:PROOFS|x26[45][^[]*LOGS)\[/,
};

/**
 * `text` is what the engine built from `saved`. Put the rows of `draft` in it.
 * The title, numbers and logs stay the engine's, so a save gives the same text.
 */
export function composeText(text: string, saved: DescriptionDraft, draft: DescriptionDraft): string {
  const before = blocks(saved);
  const after = blocks(draft);
  let out = text;
  for (const name of ["sources", "comps", "notes"] as const) {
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
    const anchor = out.search(FOLLOWING[name]);
    const at = anchor >= 0 ? anchor : out.length;
    out = `${out.slice(0, at)}${anchor >= 0 ? "" : "\n"}${SECTION[name](next)}${out.slice(at)}`;
  }
  return out;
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
