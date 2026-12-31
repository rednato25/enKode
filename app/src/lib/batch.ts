import type { Film, PillTone } from "../data/types";
import { parseCrf, predictCrf, videoSizeMb } from "./crfModel";
import { parseQueueItems, parseQueueTestSpec, resolveQueueFilm } from "./queue";
import { groupBySeries, type SeriesGroup } from "./series";

export type BatchFilter = "active" | "finished" | "all";

const isFinished = (film: Film) => film.section === "finished";

/** Films of the filter, series first, both by name: the order must not change while jobs run. */
export function batchGroups(films: readonly Film[], filter: BatchFilter): SeriesGroup[] {
  const shown = films.filter(
    (film) => film.path && (filter === "all" || isFinished(film) === (filter === "finished")),
  );
  const name = (group: SeriesGroup) => group.title || group.films[0].title;
  return groupBySeries(shown).sort(
    (left, right) =>
      Number(!left.title) - Number(!right.title) || name(left).localeCompare(name(right), undefined, { numeric: true }),
  );
}

// ---------------------------------------------------------------- CRF or bitrate

export const isBitrateFilm = (film: Film) => film.encodeRc === "2pass";

/** What film.json holds, as text for the field. */
export function savedRate(film: Film): string {
  const value = isBitrateFilm(film) ? film.encodeBitrate : film.encodeCrf;
  return value === null || value === undefined ? "" : String(value);
}

/** The typed CRF or bitrate; null when it is not usable. */
export function parseRate(film: Film, text: string): number | null {
  if (!isBitrateFilm(film)) return parseCrf(text);
  const value = Number(text.trim());
  return /^\d+$/.test(text.trim()) && value >= 100 && value <= 100_000 ? value : null;
}

export function rateChanged(film: Film, text: string): boolean {
  const value = parseRate(film, text);
  return value === null ? text.trim() !== savedRate(film) : value !== Number(savedRate(film) || NaN);
}

/** The film.json assignment that saves a value as chosen now. */
export function ratePair(film: Film, text: string): string {
  return `${isBitrateFilm(film) ? "bitrate" : "crf"}=${parseRate(film, text)}`;
}

/** The value can still be changed here: the encode has not started. */
export function rateEditable(film: Film): boolean {
  return !isFinished(film) && !film.videoReady && film.jobPhase !== "encode" && !film.hasFinal;
}

/** null: the user chose the CRF after the tests. Otherwise why it needs a look. */
export function rateDoubt(film: Film): string | null {
  if (isBitrateFilm(film)) return null;
  if (!film.crfModel && !film.hasTests) return "No tests";
  if (!film.rateSet || (film.testsAt && film.rateSet < film.testsAt)) return "CRF not chosen after the tests";
  return null;
}

export interface RatePrediction {
  kbps: number;
  sizeMb: number | null;
  pctOfSource: number | null;
  ratio: number | null;
  vmaf: number | null;
  low5: number | null;
}

/** What the whole film should come out as with this CRF or bitrate. */
export function predictRate(film: Film, text: string): RatePrediction | null {
  const value = parseRate(film, text);
  if (value === null) return null;
  if (!isBitrateFilm(film)) return film.crfModel ? predictCrf(film.crfModel, value) : null;
  const source = film.crfModel?.srcKbps ?? film.tests?.bitrate?.sourceKbps;
  const seconds = film.sourceInfo?.seconds;
  return {
    kbps: value,
    sizeMb: seconds ? videoSizeMb(value, seconds) : null,
    pctOfSource: source ? (value / source) * 100 : null,
    ratio: null,
    vmaf: null,
    low5: null,
  };
}

/** The numbers of the finished encode, null while there is none. */
export function actualRate(film: Film): RatePrediction | null {
  const result = film.encodeResult;
  if (!result?.kbps || film.encode?.running) return null;
  const source = film.crfModel?.srcKbps ?? film.sourceKbps;
  const seconds = film.sourceInfo?.seconds;
  return {
    kbps: result.kbps,
    sizeMb: seconds ? videoSizeMb(result.kbps, seconds) : null,
    pctOfSource: source ? (result.kbps / source) * 100 : null,
    ratio: result.qpB ? result.kbps / 1000 / result.qpB : null,
    vmaf: film.finalVmaf?.mean ?? null,
    low5: film.finalVmaf?.p5 ?? null,
  };
}

export const recommendedCrf = (film: Film): number | null =>
  isBitrateFilm(film) ? null : (film.crfModel?.recommended ?? null);

export const RATIO_HELP = "kb/s ÷ 1000 ÷ QP B. A number to compare films by, not a verdict: grainy films come out lower, clean ones higher.";

/** The tests recommend nothing because every measured CRF has more than enough bits. */
export function ratioAlwaysAbove(film: Film): boolean {
  if (isBitrateFilm(film) || film.tests?.applyCrf || recommendedCrf(film) !== null) return false;
  const rows = (film.tests?.rows ?? []).filter((row) => row.crf != null && !row.variant && !row.stale);
  return rows.length > 0 && rows.every((row) => Number(row.ratio) > 1);
}

// ---------------------------------------------------------------- stage and queue

export interface BatchStage {
  label: string;
  tone: PillTone | "wait";
}

/** One short phrase for where the film is; "wait" means it waits for the user. */
export function batchStage(film: Film): BatchStage {
  if (film.jobPhase) return { label: film.status.replace(/ running/, ""), tone: "run" };
  if (film.encode?.interrupted) return { label: "Interrupted", tone: "wait" };
  switch (film.nextKey) {
    case "edges":
      return { label: "Check dirty lines", tone: "neutral" };
    case "test":
      return { label: "Not tested", tone: "neutral" };
    case "encode":
      if (isBitrateFilm(film)) return { label: "Ready", tone: "neutral" };
      return rateDoubt(film) ? { label: "Choose CRF", tone: "wait" } : { label: "Ready", tone: "ok" };
    case "audio":
      return { label: "Audio next", tone: "neutral" };
    case "mux":
      return { label: "Mux next", tone: "neutral" };
    case "tags":
      return { label: "IDs next", tone: "neutral" };
    case "compare":
    case "descriere":
    case "done":
      return { label: "Encoded", tone: "ok" };
    default:
      return { label: film.headerStatus.label, tone: "neutral" };
  }
}

export interface QueuePlace {
  /** 1-based positions; undefined when not queued. */
  encode?: number;
  test?: number;
}

export function queuePlaces(txt: string | null | undefined, films: Film[]): Map<string, QueuePlace> {
  const places = new Map<string, QueuePlace>();
  parseQueueItems(txt).forEach((raw, index) => {
    const film = resolveQueueFilm(raw, films);
    if (!film) return;
    const place = places.get(film.id) ?? {};
    const kind = parseQueueTestSpec(raw).spec ? "test" : "encode";
    place[kind] ??= index + 1;
    places.set(film.id, place);
  });
  return places;
}

export function queuePlaceLabel(place: QueuePlace | undefined): string {
  const parts = [place?.test && `Tests #${place.test}`, place?.encode && `#${place.encode}`].filter(Boolean);
  return parts.join(", ");
}

// ---------------------------------------------------------------- bulk commands

export function queueTestsArgs(paths: readonly string[], crfs: string): string[] {
  return ["queue", "addtest", ...paths, "--test-mode", "crf", "--test-value", crfs, "--no-start"];
}

export function queueEncodesArgs(paths: readonly string[]): string[] {
  return ["queue", "add", ...paths, "--no-start"];
}

/** Below this a "CRF" is the second half of a decimal comma: 19,5. */
const LOWEST_TEST_CRF = 10;

/** "18 19.5" -> "18,19.5"; "auto" stays; null when a value is not a usable CRF. Decimals take a dot. */
export function normalizeCrfList(text: string): string | null {
  if (text.trim().toLowerCase() === "auto") return "auto";
  const crfs = text.split(/[\s,;]+/).filter(Boolean).map(parseCrf);
  if (!crfs.length || crfs.length > 8) return null;
  if (crfs.some((crf) => crf === null || crf < LOWEST_TEST_CRF)) return null;
  return [...new Set(crfs)].join(",");
}
export interface FilmCheck {
  errors: string[];
  warnings: string[];
}

/** The lines `film check` prints, split by weight. */
export function parseFilmCheck(output: string): FilmCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(?:(error|eroare)|warning|atentie)\s*:\s*(.+)$/i.exec(line);
    if (match) (match[1] ? errors : warnings).push(match[2].trim());
  }
  return { errors, warnings };
}

// ---------------------------------------------------------------- copy settings

export const COPY_FIELDS = [
  { key: "tune", label: "Tune and preset", hint: "Tune, preset and extra flags. Same codec only." },
  { key: "filters", label: "Filters", hint: "Pre and post filters, plugins, deinterlace. Edge lines stay per film." },
  { key: "crop", label: "Crop and size", hint: "Same source size only." },
  { key: "audio", label: "Audio plan", hint: "Same tracks in the same order only. Changed tracks are converted again." },
  { key: "subs_policy", label: "Subtitles policy", hint: "Whether source PGS tracks are included. The track list stays." },
  { key: "rate", label: "CRF or bitrate", hint: "Counts as your choice for every target film. Same codec and tier only." },
] as const;

export type CopyField = (typeof COPY_FIELDS)[number]["key"];

export interface CopyRow {
  dir: string;
  applied: string[];
  skipped: { field: string; reason: string }[];
  error: string | null;
}

export function copySettingsArgs(source: string, targets: readonly string[], fields: readonly CopyField[]): string[] {
  return ["copy-settings", "--from", source, "--to", ...targets, "--fields", fields.join(","), "--json"];
}

export function copyFieldLabel(field: string): string {
  if (field === "tune.zones") return "Zones";
  if (field === "filters.dirty_lines") return "Dirty lines";
  return COPY_FIELDS.find((item) => item.key === field)?.label ?? field;
}
