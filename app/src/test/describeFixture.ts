import { NOTE_SECTIONS, noteSectionFor, type DescribeResult, type NoteSection } from "../lib/description";

const HEAD = "[center][b][color=#6aaccf]Film (1990) — 1080p x264-Clear[/color][/b][/center]";
const FILE = "[quote][b][color=#6aaccf]FILE NAME:[/color][/b] Film.1990.1080p.x264-Clear // [b][color=#6aaccf]BITRATE:[/color][/b] 21626 kbps[/quote]";
const LOGS = "[b][color=#e74c3c]x264 LOGS[/color][/b]\n[spoiler][code]\nencoded 100 frames, 10.00 fps, 21626.91 kb/s\n[/code][/spoiler]";
const FOOT = "[center][color=#e74c3c]▼[/color] Thank you all for the sources. Enjoy! [color=#e74c3c]▼[/color][/center]";

const SOURCES = [
  "[*][b]Source 1:[/b] [color=#B4C0CC]Film.1990.REMUX-LHD[/color] (Video, audio, subtitles and chapters) - thanks LHD!",
  "[*][b]Source 2:[/b] [color=#B4C0CC]Film.1990.x264-GRP[/color] (Comparisons) - thanks GRP!",
];
const COMPS = ["[color=#e74c3c]▼[/color] [url=https://slow.pics/c/one]Source vs Encode[/url] [color=#e74c3c]▼[/color]"];
const NOTES: { section: NoteSection; text: string }[] = [
  { section: "audio", text: "[*]AUDIO 1 stayed untouched (lossy source)." },
  { section: "other", text: "[*]Chapters included from source." },
  { section: "other", text: "[*]Set IDR frames on chapters with QP file." },
];

/** The shape a note has when a test passes only its BBCode. */
function fixtureSection(raw: string): NoteSection {
  const text = raw.replace(/^\[\*\]\s*/, "");
  if (/^AUDIO\b/i.test(text)) return "audio";
  if (/\b(?:subtitles?|PGS|SDH|OCR(?:-ed)?|forced)\b/i.test(text)) return "subtitles";
  if (/\b(?:video|bitrate|cropp?ed|resiz(?:e|ed)|deinterlac\w*|dirty lines?|Dolby Vision|HDR10\+?|custom filters?)\b/i.test(text)) {
    return "video";
  }
  return "other";
}

/** The text `film describe` builds with the default template. */
export function descriptionText({
  sources = SOURCES,
  comps = COMPS,
  notes = NOTES,
}: {
  sources?: readonly string[];
  comps?: readonly string[];
  notes?: readonly (string | { text: string; section?: NoteSection })[];
} = {}): string {
  const noteGroups = NOTE_SECTIONS.flatMap((section) => {
    const rows = notes
      .map((note) => (typeof note === "string" ? { text: note, section: fixtureSection(note) } : note))
      .filter((note) => (note.section ?? fixtureSection(note.text)) === section.id)
      .map((note) => note.text);
    return rows.length
      ? [`[size=18][b][color=${section.color}]█ ${section.heading}[/color][/b][/size]\n[list]\n${rows.join("\n")}\n[/list]`]
      : [];
  });
  return `${[
    HEAD,
    FILE,
    sources.length ? `[quote][size=12]${sources.join("\n")}\n[/size][/quote]` : "",
    comps.length ? `[b][color=#e74c3c]COMPS[/color][/b]\n${comps.join("\n")}` : "",
    ...noteGroups,
    LOGS,
    FOOT,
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
