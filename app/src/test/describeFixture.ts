import { inferNoteSection, NOTE_TOPICS, noteSectionFor, type DescribeResult } from "../lib/description";

import golden from "./descriptionGolden.json";

/** The layout of the shipped template; the engine test keeps it up to date. */
export const FRAME = golden.frame;

const SOURCES = [
  "[b]Source 1:[/b] [color=#8c8c8c]Film.1990.REMUX-LHD[/color] (Video, audio, subtitles and chapters) - thanks LHD!",
  "[b]Source 2:[/b] [color=#8c8c8c]Film.1990.x264-GRP[/color] (Comparisons) - thanks GRP!",
];
const COMPS = ["[url=https://slow.pics/c/one]Source vs Encode[/url]"];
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
  const heading = (title: string) => `[size=14][b][color=#e74c3c]▼ ${title} ▼[/color][/b][/size]`;
  const part = (title: string, rows: readonly string[]) => (rows.length ? `${heading(title)}\n[size=12]${rows.join("\n")}[/size]` : "");
  const topics = NOTE_TOPICS.flatMap(({ id, label }) => {
    const rows = notes.filter((note) => inferNoteSection(note) === id).map((note) => `[*]${note}\n`);
    return rows.length
      ? [`[size=12][b][color=#FFD700]${label.toUpperCase()}[/color][/b][/size]\n[size=12][list]\n${rows.join("")}[/list][/size]`]
      : [];
  });
  const lead = FRAME.split("{% if ")[0].trim();
  const logs = FRAME.slice(FRAME.lastIndexOf("{% endif %}") + "{% endif %}".length).trim();
  return `${[
    lead,
    part("SOURCES", sources),
    topics.length ? [heading("RELEASE NOTES"), ...topics].join("\n") : "",
    part("COMPARISONS", comps),
    logs,
  ]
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
