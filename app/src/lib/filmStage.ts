import { formatKbps } from "./units";
import type { Film, PrepareKind } from "../data/types";
import { encodeProgress, wholePercent } from "./queueEstimate";
import { rateDoubt, type QueuePlace } from "./batch";
import type { QueueFailure } from "./queueFailures";

export type FilmSection = "running" | "needsYou" | "queued" | "progress" | "finished";
export type StageTone = "run" | "wait" | "bad" | "ok" | "neutral";

export interface FilmStage {
  section: FilmSection;
  /** One short phrase; empty for a finished film. */
  label: string;
  tone: StageTone;
  /** Progress of the running video encode. */
  percent: number | null;
}

export interface StageContext {
  place?: QueuePlace;
  failure?: QueueFailure;
  /** A job this app started failed for the film: its name. */
  failedJob?: string;
  /** The engine records when the CRF was chosen. */
  rateKnown: boolean;
  paused?: boolean;
}

const PHASE: Record<NonNullable<Film["jobPhase"]>, string> = {
  encode: "Encoding",
  test: "Testing",
  audio: "Converting audio",
  mux: "Muxing",
  cll: "Measuring CLL",
  queue: "In the queue",
};

const PREPARE: Record<PrepareKind, string> = {
  index: "Indexing source",
  layers: "Splitting DV layers",
  rpu: "Reading DV metadata",
  cll: "Measuring light levels",
};

export function phaseText(film: Film): string {
  if (film.jobPhase === "encode" && film.indexProgress) return PREPARE[film.indexProgress.kind ?? "index"];
  return film.jobPhase ? PHASE[film.jobPhase] : "";
}

/** What a running film test does now: "CRF 18, 2 of 3". */
export function testStep(film: Film): string | null {
  const live = film.jobPhase === "test" ? film.testProgress : undefined;
  if (!live) return null;
  if (live.kind === "sample") return "Cutting the sample";
  const name = live.tag.replace(/^crf_/, "CRF ").replace(/^abr_(\d+)/, "$1 kb/s").replace(/_/g, ", ");
  return `${live.kind === "vmaf" ? "VMAF of " : ""}${name}, ${live.index} of ${live.count}`;
}

/** The tests are done, and the user has not chosen a CRF since. */
export function needsCrf(film: Film, rateKnown: boolean): boolean {
  return rateKnown && film.nextKey === "encode" && Boolean(film.hasTests) && rateDoubt(film) !== null;
}

const NEXT: Record<string, string> = {
  edges: "Check dirty lines",
  test: "Choose tests",
  audio: "Convert audio",
  mux: "Review mux",
  tags: "Add IDs",
  compare: "Compare",
  descriere: "Write description",
};

/** The finished video no longer matches the settings, so converting audio or muxing now would be for nothing. */
const videoOutdated = (film: Film): boolean =>
  Boolean(film.videoReady && film.finalFreshness?.video_stale) && (film.nextKey === "audio" || film.nextKey === "mux");

/** Where a film stands, and in which part of the sidebar it belongs. */
export function filmStage(film: Film, { place, failure, failedJob, rateKnown, paused }: StageContext): FilmStage {
  const stage = (section: FilmSection, label: string, tone: StageTone, percent: number | null = null): FilmStage => ({
    section,
    label,
    tone,
    percent,
  });
  if (film.jobPhase) {
    const live = encodeProgress(film);
    const label = paused ? "Paused" : phaseText(film);
    return stage("running", live ? `${label} ${wholePercent(live.percent)}%` : label, "run", live?.percent ?? null);
  }
  if (place?.encode) return stage("queued", `Queued #${place.encode}`, "neutral");
  if (place?.test) return stage("queued", `Tests queued #${place.test}`, "neutral");
  if (failure) return stage("needsYou", failure.reason ?? `${failure.label} failed in the queue`, "bad");
  if (failedJob) return stage("needsYou", `${failedJob} failed`, "bad");
  if (film.encode?.interrupted) return stage("needsYou", "Encode interrupted", "wait");
  if (film.movedFinal) return stage("needsYou", "Final MKV renamed", "wait");
  if (needsCrf(film, rateKnown)) return stage("needsYou", "Choose CRF", "wait");
  if (videoOutdated(film)) return stage("needsYou", "Video settings changed", "wait");
  if (film.section === "finished") {
    return stage("finished", film.nextKey === "done" ? "" : (NEXT[film.nextKey ?? ""] ?? ""), "neutral");
  }
  if (film.nextKey === "encode") return stage("progress", encodeLabel(film), "neutral");
  return stage("progress", NEXT[film.nextKey ?? ""] ?? film.status, "neutral");
}

function encodeLabel(film: Film): string {
  if (film.encodeRc === "2pass") return `Encode at ${formatKbps(film.encodeBitrate ?? 0)}`;
  return `Encode at CRF ${film.encodeCrf ?? "?"}`;
}

export interface NextStep {
  label: string;
  /** Where the button leads. */
  target: NonNullable<Film["nextTab"]> | "queue";
  /** Waiting for the queue is not something to act on. */
  quiet: boolean;
}

/** The one action the film header offers. Null when nothing is left to do. */
export function nextStep(film: Film, { place, rateKnown }: Pick<StageContext, "place" | "rateKnown">): NextStep | null {
  if (film.jobPhase) {
    if (film.jobPhase === "queue") return null;
    const tab = { encode: "encode", test: "tests", audio: "audio", mux: "mux", cll: "final" } as const;
    return { label: `View ${film.jobPhase === "test" ? "tests" : film.jobPhase === "cll" ? "CLL" : film.jobPhase}`, target: tab[film.jobPhase], quiet: true };
  }
  if (place?.encode) return { label: `Queued #${place.encode}`, target: "queue", quiet: true };
  if (place?.test) return { label: `Tests queued #${place.test}`, target: "queue", quiet: true };
  if (film.encode?.interrupted) return { label: "Start encode again", target: "encode", quiet: false };
  if (film.movedFinal) return null; // the banner asks which name to keep
  if (needsCrf(film, rateKnown)) return { label: "Choose CRF", target: "tests", quiet: false };
  if (videoOutdated(film)) return { label: "Check the encode", target: "encode", quiet: false };
  if (!film.nextTab || film.nextKey === "done") return null;
  const label = film.nextKey === "encode" ? encodeLabel(film) : NEXT[film.nextKey ?? ""];
  return label ? { label, target: film.nextTab, quiet: false } : null;
}
