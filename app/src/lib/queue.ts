import type { Film } from "../data/types";
import { isWindowsStylePath } from "./platform";

export interface QueueTestSpec {
  mode: "crf" | "bitrate";
  value: string;
  variants: string[];
  sample?: SampleRequest;
  /** Only a comparison of settings (film test --quick). */
  quick?: boolean;
}

/** Another sample than the one the film has. */
export interface SampleRequest {
  scenes: number;
  /** Cut it again even when the number is the same. */
  again?: boolean;
}

/** For film test and film queue addtest. */
export function sampleArgs(sample: SampleRequest | undefined): string[] {
  return sample ? ["--chunks", String(sample.scenes), ...(sample.again ? ["--resample"] : [])] : [];
}

export interface QueueTestParse {
  /** Only audio and mux of a finished video. */
  mux?: boolean;
  spec?: QueueTestSpec;
  error?: string;
}

/** App-owned labels; the queue runner itself always invokes a queued encode without --no-mux. */
export const QUEUED_ENCODE_PIPELINE = "Encode → audio → mux · subtitles, chapters, tags";

export type QueueTone = "ok" | "run" | "neutral" | "bad" | "warn";
export type QueueActionKind = "start" | "pause" | "resume";

export interface QueueActionPlan {
  kind: QueueActionKind;
  label: string;
  disabled: boolean;
  reason: string | null;
}

export interface QueueControlPlan {
  state: "unavailable" | "busy" | "pausing" | "running" | "paused" | "stopped";
  label: string;
  tone: QueueTone;
  action: QueueActionPlan;
  canAdd: boolean;
  disabledReason: string | null;
}

/**
 * One source of truth for the Queue header. `busy` means a queue *command* is
 * in progress; `engineReady` is separate so a disabled action can explain
 * which of the two is blocking it.
 */
export function queueControlPlan(input: {
  count: number;
  busy: boolean;
  engineReady: boolean;
  runnerActive: boolean;
  paused: boolean;
}): QueueControlPlan {
  const { count, busy, engineReady, runnerActive, paused } = input;
  const empty = count <= 0;
  const kind: QueueActionKind = paused ? "resume" : runnerActive ? "pause" : "start";
  const label = kind === "resume" ? "Resume queue" : kind === "pause" ? "Pause after current job" : "Start queue";

  let reason: string | null = null;
  if (!engineReady) {
    reason = "Engine is unavailable. Open Settings → Paths, fix the engine, then reload.";
  } else if (busy) {
    reason = "Applying the queue change…";
  } else if (kind === "start" && empty) {
    reason = "Add a film to the queue first.";
  } else if (kind === "start" && paused) {
    reason = "The queue is paused. Resume it to start.";
  }

  const state: QueueControlPlan["state"] = !engineReady
    ? "unavailable"
    : busy
      ? "busy"
      : runnerActive && paused
        ? "pausing"
        : runnerActive
          ? "running"
          : paused
            ? "paused"
            : "stopped";
  const text = {
    unavailable: "Engine unavailable",
    busy: "Updating queue…",
    pausing: "Pausing after current job",
    running: "Running",
    paused: "Paused",
    stopped: "Stopped",
  }[state];
  const tone: QueueTone = ({
    unavailable: "bad",
    busy: "run",
    pausing: "warn",
    running: "run",
    paused: "warn",
    stopped: "neutral",
  } as const)[state];

  return {
    state,
    label: text,
    tone,
    action: { kind, label, disabled: reason !== null, reason },
    canAdd: engineReady && !busy,
    disabledReason: reason,
  };
}

/**
 * A queue with films must not sit stopped: start it on its own once the
 * workspace has loaded when it is ready, unpaused and has no runner. An
 * explicit pause still wins; `busy` means a queue command is in progress.
 */
export function queueShouldAutoStart(input: {
  count: number;
  busy: boolean;
  engineReady: boolean;
  runnerActive: boolean;
  paused: boolean;
}): boolean {
  const { count, busy, engineReady, runnerActive, paused } = input;
  return engineReady && !busy && !runnerActive && !paused && count > 0;
}

export interface QueueProgressLine {
  time: string | null;
  text: string;
  tone: "neutral" | "run" | "ok" | "bad";
}

function queueProgressText(raw: string): string {
  const lower = raw.toLowerCase();
  if (/\bpython(?:\.exe)?\b|\bfilm\.py\b/i.test(raw)) {
    return "Waiting for the current job to finish";
  }
  if (/^astept:/i.test(raw) || /^aștept:/i.test(raw)) {
    return "Waiting for the current job to finish";
  }
  if (/^queue\s+start:/i.test(raw)) {
    const match = raw.match(/^queue\s+start:\s*(\d+)\s+(?:filme|movies|films)(?:\s+in queue\.txt)?[,]?\s+(?:pasi|steps):\s*(.+)$/i);
    return match ? `Queue started · ${match[1]} ${Number(match[1]) === 1 ? "film" : "films"} · ${match[2].trim()}` : "Queue started";
  }
  if (/^queue\s+(gata|finished|complete|done):?/i.test(raw)) return "Queue finished";
  if (/^astept\b/i.test(raw)) return "Waiting for the current job to finish";
  if (/^liber,\s*continui/i.test(raw)) return "Previous job finished · continuing";
  if (/^queue\s+paused/i.test(lower)) return "Queue paused";
  if (/^queue\s+resumed/i.test(lower)) return "Queue resumed";
  if (/gata\s+in\s+([0-9.]+)\s+min/i.test(raw)) {
    const minutes = raw.match(/gata\s+in\s+([0-9.]+)\s+min/i)?.[1];
    return raw.replace(/^.*?gata\s+in\s+([0-9.]+)\s+min/i, `Done in ${minutes} min`);
  }
  return raw
    .replace(/^\[(\d+)\s+ramase\]/i, "[$1 remaining]")
    .replace(/\bpasi:/gi, "steps:")
    .replace(/\bfilme\b/gi, "films")
    .replace(/\bpornit\b/gi, "started")
    .replace(/\bgata\b/gi, "done");
}

/**
 * Turn the engine's append-only queue log into compact, English progress rows.
 * Known legacy Romanian status phrases are translated; command lines are never
 * shown in this view (the raw text stays available behind an explicit Details
 * disclosure).
 */
export function queueProgressLines(
  log: string | null | undefined,
  limit = 18,
): QueueProgressLine[] {
  if (!log?.trim()) return [];
  const rows: QueueProgressLine[] = [];
  for (const rawLine of log.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    let time: string | null = null;
    const timestamp = line.match(/^\[([^\]]+)\]\s*(.*)$/);
    if (timestamp) {
      time = timestamp[1];
      line = timestamp[2].trim();
    }
    if (!line) continue;
    const text = queueProgressText(line);
    if (!text) continue;
    const previous = rows[rows.length - 1];
    if (previous && previous.text === text && previous.time === time) continue;
    const low = text.toLowerCase();
    const tone: QueueProgressLine["tone"] = /fail|error|cannot|could not/.test(low)
      ? "bad"
      : /done|finished|complete|\[ok\]|^tests:/.test(low)
        ? "ok"
        : /running|started|waiting|continuing|remaining/.test(low)
          ? "run"
          : "neutral";
    rows.push({ time, text, tone });
  }
  return limit > 0 ? rows.slice(-limit) : rows;
}

export interface QueueAddOptions {
  /** Per-queue CRF override understood by `film queue add --crf`; saved to film.json. */
  crf?: string | null;
}

export function buildQueueAddArgs(filmPath: string, options: QueueAddOptions = {}): string[] {
  const args = ["queue", "add", filmPath, "--no-start"];
  const crf = options.crf?.trim();
  if (crf) args.push("--crf", crf);
  return args;
}

/** Audio and mux of a film whose video is finished. */
export function buildQueueAddMuxArgs(filmPath: string): string[] {
  return ["queue", "addmux", filmPath, "--no-start"];
}

export const QUEUE_MUX_LABEL = "Audio and mux";
export const QUEUE_MUX_HINT = "Another job is running. The mux goes in the queue and runs when its turn comes.";

/**
 * Add a queued test without letting film.py open its own visible console
 * runner. The caller starts the app's hidden runner only after the add exits.
 */
export function buildQueueAddTestArgs(
  filmPath: string,
  mode: "crf" | "bitrate",
  value: string,
  variants: readonly string[] = [],
  sample?: SampleRequest,
): string[] {
  const args = ["queue", "addtest", filmPath, "--test-mode", mode, "--test-value", value];
  for (const variant of variants) args.push("--variant", variant);
  args.push(...sampleArgs(sample));
  args.push("--no-start");
  return args;
}

/** A comparison of settings only: the engine picks the bitrate. */
export function buildQueueAddQuickArgs(filmPath: string, variants: readonly string[]): string[] {
  return [...buildQueueAddTestArgs(filmPath, "crf", "auto", variants), "--quick"];
}

/** Overlay an unsaved encode-form CRF for the preflight without mutating the film. */
export function previewEncodeCrf<T extends Pick<Film, "encodeRc" | "encodeCrf">>(
  film: T,
  crf: number | null | undefined,
): T {
  if (crf === null || crf === undefined || !Number.isFinite(crf) || film.encodeRc === "2pass") {
    return film;
  }
  return { ...film, encodeRc: "crf", encodeCrf: crf };
}

export function isQueueRunnerJob(job: { action: string; cmd: string }): boolean {
  return job.action === "queue" && /\bqueue\s+run\b/i.test(job.cmd);
}

export function isQueueRunnerForEngine(
  job: { action: string; cmd: string },
  filmPy: string,
): boolean {
  if (!isQueueRunnerJob(job)) return false;
  const normalize = (value: string) => value.replace(/\//g, "\\").toLowerCase();
  return normalize(job.cmd).includes(normalize(filmPy));
}

export function parseQueueItems(txt: string | null | undefined): string[] {
  if (!txt) return [];
  return txt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** `--auto`: the engine ends quietly when another runner is active or nothing waits. */
export function buildQueueRunArgs(features: ReadonlySet<string>): string[] {
  // --auto came with the queue list, in the same engine version.
  return ["queue", "run", ...(features.has("queue_json") ? ["--auto"] : []), "--steps", "encode"];
}

/** Makes move and remove refuse when another film is at that position now. */
export function queueExpectArgs(
  txt: string | null | undefined,
  index: number,
  features: ReadonlySet<string>,
): string[] {
  const raw = parseQueueItems(txt)[index];
  if (raw === undefined || !features.has("queue_expect")) return [];
  return ["--expect", queueItemPath(raw)];
}

/** The folder part of a queue line; queued tests carry "\ttest {json}" after it. */
export function queueItemPath(raw: string): string {
  return raw.split("\t", 1)[0].trim();
}

export function parseQueueTestSpec(raw: string): QueueTestParse {
  const tab = raw.indexOf("\t");
  if (tab < 0) return {};
  const payload = raw.slice(tab + 1).trim();
  if (payload === "mux") return { mux: true };
  if (!payload.startsWith("test ")) return { error: "Unknown queue entry" };
  try {
    const data = JSON.parse(payload.slice(5)) as Partial<QueueTestSpec> & { chunks?: unknown; quick?: unknown };
    if ((data.mode !== "crf" && data.mode !== "bitrate") || !String(data.value ?? "").trim()) {
      return { error: "Invalid queued test" };
    }
    return {
      spec: {
        mode: data.mode,
        value: String(data.value).trim(),
        variants: Array.isArray(data.variants) ? data.variants.map(String) : [],
        ...(typeof data.chunks === "number" ? { sample: { scenes: data.chunks } } : {}),
        ...(data.quick ? { quick: true } : {}),
      },
    };
  } catch {
    return { error: "Invalid queued test" };
  }
}

export function formatQueueTestSpec(spec: QueueTestSpec): string {
  const target = `${spec.mode === "crf" ? `CRF ${spec.value}` : `${spec.value} kb/s`}${spec.sample ? ` · ${spec.sample.scenes} scenes` : ""}`;
  const names = spec.variants
    .map((item) => {
      const colon = item.indexOf(":");
      if (colon < 0) return item.trim();
      const settings = item.slice(colon + 1).split(";").map((part) => part.trim()).filter(Boolean).join(", ");
      return item.slice(0, colon).trim() + (settings ? ` (${settings})` : "");
    })
    .filter(Boolean);
  if (spec.quick) return `Settings compared · ${names.join(", ")}`;
  return names.length
    ? `Tests · ${target} · ${names.length === 1 ? "variant" : "variants"}: ${names.join(", ")}`
    : `Tests · ${target}`;
}

function normalize(value: string): string {
  const cleaned = value.replace(/\\/g, "/").replace(/"/g, "").replace(/\/+$/g, "");
  return isWindowsStylePath(value) ? cleaned.toLowerCase() : cleaned;
}

export function resolveQueueFilm(item: string, films: Film[]): Film | undefined {
  const windowsStyle = isWindowsStylePath(item.replace(/"/g, ""));
  const target = normalize(queueItemPath(item));
  const base = target.split("/").pop() ?? "";
  return (
    films.find((film) => normalize(film.path ?? "") === target) ??
    films.find((film) => film.id === base) ??
    (windowsStyle ? films.find((film) => film.id.toLowerCase() === base.toLowerCase()) : undefined) ??
    films.find((film) => normalize(film.path ?? "").split("/").pop() === base)
  );
}
