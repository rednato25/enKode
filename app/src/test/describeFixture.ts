import { inferNoteSection, NOTE_TOPICS, noteSectionFor, type DescribeResult } from "../lib/description";

import golden from "./descriptionGolden.json";

/** The layout of the shipped template; the engine test keeps it up to date. */
export const FRAME = golden.frame;

const SOURCES = [
  "[b]Source 1:[/b] [color=#B4C0CC]Film.1990.REMUX-LHD[/color] • Video, audio, subtitles and chapters • thanks LHD!",
  "[b]Source 2:[/b] [color=#B4C0CC]Film.1990.x264-GRP[/color] • Comparisons • thanks GRP!",
];
const COMPS = ["[color=#e74c3c]▼[/color] [url=https://slow.pics/c/one]Source vs Encode[/url] [color=#e74c3c]▼[/color]"];
const NOTES = [
  "AUDIO 1 stayed untouched (lossy source).",
  "Chapters included from source.",
  "Set IDR frames on chapters with QP file.",
];

/** The text `film describe` builds with the shipped template. */
export function descriptionText({
  sources = SOURCES,
  comps = COMPS,
  notes = NOTES,
}: { sources?: readonly string[]; comps?: readonly string[]; notes?: readonly string[] } = {}): string {
  const heading = (name: string, rows: string) => (rows ? `[size=18][b][color=#6aaccf]█ ${name}[/color][/b][/size]\n${rows}` : "");
  const topics = NOTE_TOPICS.flatMap(({ id, heading: label, color }) => {
    const rows = notes.filter((note) => (note.startsWith("Set IDR") ? "chapters" : inferNoteSection(note)) === id);
    return rows.length ? [`[b][color=${color}]// ${label} //[/color][/b]\n[list]\n${rows.map((row) => `[*]${row}`).join("\n")}\n[/list]`] : [];
  });
  const [head, file] = FRAME.split("{% if ")[0].trim().split("\n\n").concat(FRAME.match(/\[quote\].*\[\/quote\]/)![0]);
  const logs = FRAME.slice(FRAME.indexOf("[size=18][b][color=#6aaccf]█ TECHNICAL LOGS")).trim();
  return `${[head, file, heading("SOURCES USED", sources.join("\n")), heading("RELEASE NOTES", topics.join("\n")), heading("COMPARISONS", comps.join("\n")), logs]
    .filter(Boolean)
    .join("\n\n")}\n`;
}

/** An answer of `film describe --json` for a film with one captured comparison. */
export function describeResult({
  secondLink = "",
  ...patch
}: Partial<DescribeResult> & { secondLink?: string } = {}): DescribeResult {
  const text = descriptionText();
  const remux = { name: "Film.1990.REMUX-LHD", provides: "Video, audio, subtitles and chapters", credit: "LHD" };
  const other = { name: "Film.1990.x264-GRP", provides: "Comparisons", credit: "GRP" };
  const plain = { title: "Source vs Encode", url: "https://slow.pics/c/one" };
  const second = { title: "Source vs Encode vs GRP", url: secondLink };
  const note = (key: string, value: string) => ({
    key,
    origin: "auto" as const,
    auto: value,
    text: value,
    section: noteSectionFor(key),
    hidden: false,
  });
  return {
    schema: 1,
    dir: "",
    name: "Film.1990.1080p.x264-Clear",
    has_model: false,
    films: [{ dir: "", name: "", episode: null, bitrate: 21626, size_percent: 62, final: true, source_online: true, log: true }],
    model: {
      sources: [
        { id: "remux", origin: "remux", auto: remux, ...remux, hidden: false },
        { id: "compare-1", origin: "compare", auto: other, ...other, hidden: false },
      ],
      comps: [
        { id: "comp-1", origin: "auto", auto: plain, ...plain, hidden: false },
        { id: "comp-2", origin: "auto", auto: second, ...second, hidden: false },
      ],
      notes: [
        note("audio-1", "AUDIO 1 stayed untouched (lossy source)."),
        note("chapters", "Chapters included from source."),
        note("qpfile", "Set IDR frames on chapters with QP file."),
      ],
      series: null,
    },
    text,
    frame: FRAME,
    proofs: [],
    current: text,
    edited_by_hand: false,
    stale: false,
    changes: [],
    warnings: [],
    memory: {
      names: [
        { value: "iTunes, MUBI", count: 3, last: "2026-12-22", provides: "Subtitles", credit: "alice" },
        { value: "Filmin", count: 1, last: "2026-12-21", provides: "Subtitles", credit: "alice" },
      ],
      provides: [{ value: "Subtitles", count: 9, last: "2026-12-22" }],
      credits: [{ value: "alice", count: 6, last: "2026-12-22" }],
      notes: [{ value: "Subtitles OCR-ed from DVD ones.", count: 1, last: "2026-12-21" }],
    },
    ...patch,
  };
}
