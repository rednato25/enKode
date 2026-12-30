/** The BBCode text of a draft, without waiting for the engine. */
import {
  NOTE_TOPICS,
  REPACK_NOTE,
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

/** The rows as BBCode, by the name they have in the template. The same text as `render_description` in the engine. */
function rowBlocks(draft: DescriptionDraft, proofs: readonly string[]): Record<string, string> {
  const { sources, comps, notes } = shownRows(draft);
  const texts = (section: NoteSection) => notes.filter((row) => row.section === section).map((row) => clean(row.text));
  const list = (section: NoteSection) => texts(section).map((text) => `[*]${text}`).join("\n");
  const topics = NOTE_TOPICS.filter((topic) => texts(topic.id).length);
  return {
    sources: sources
      .map(({ name, provides, credit }, index) => {
        const what = clean(provides) ? ` • ${clean(provides)}` : "";
        const thanks = clean(credit) ? ` • thanks ${clean(credit).replace(/!+$/, "")}!` : "";
        return `[b]Source ${index + 1}:[/b] [color=#B4C0CC]${clean(name)}[/color]${what}${thanks}`;
      })
      .join("\n"),
    comps: [
      ...comps.map(
        ({ title, url }) => `[color=#e74c3c]▼[/color] [url=${clean(url)}]${clean(title)}[/url] [color=#e74c3c]▼[/color]`,
      ),
      ...proofs,
    ].join("\n"),
    notes: [list("repack"), ...topics.map((topic) => list(topic.id))].filter(Boolean).join("\n"),
    notes_by_topic: topics
      .map(({ id, heading, color }) => `[b][color=${color}]// ${heading} //[/color][/b]\n[list]\n${list(id)}\n[/list]`)
      .join("\n"),
    repack: texts("repack").map((text) => text.replace(REPACK_NOTE, "")).join(" ").replace(/\.+$/, ""),
  };
}

/** Put the rows in the layout: `{% if name %}` parts without rows disappear with their heading. */
function fillFrame(frame: string, rows: Record<string, string>): string {
  return `${frame
    .replace(/\{%\s*if (\w+)\s*%\}([\s\S]*?)\{%\s*endif\s*%\}/g, (_all, name: string, body: string) => (rows[name] ? body : ""))
    .replace(/\{\{\s*(\w+)[^}]*\}\}/g, (_all, name: string) => rows[name] ?? "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()}\n`;
}

/** The text of the draft, as the engine will write it. An older engine sends no layout: then its own text, until the save. */
export function composeText(result: Pick<DescribeResult, "text" | "frame" | "proofs">, draft: DescriptionDraft): string {
  return result.frame === undefined ? normalText(result.text) : fillFrame(result.frame, rowBlocks(draft, result.proofs ?? []));
}

/** Links the engine owns among the comparisons: the slow.pics proof pages for plots and bitrate. */
export function proofLines(text: string): string[] {
  const proof = /\[url=[^\]]+\](?:(?:Plots|Bitrate) Source vs Encode|Reupscaled Downscale|Deinterlace (?:QTGMC|TIVTC) vs raw)(?: Episode \d+)?\[\/url\]/;
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => proof.test(line));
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
