import type { Film } from "../data/types";
import { estimateEncodeSeconds } from "./encodeEstimate";
import type { QueueTestSpec } from "./queue";
import { DEFAULT_SCENES } from "./testSample";

export interface EncodeProgress {
  percent: number;
  fps: number | null;
  /** Of the video encode, or of all tests of the film; null while the speed is unknown. */
  remainingSeconds: number | null;
}

/** Rounded, but never 100 before the end. */
export function wholePercent(percent: number): number {
  return percent >= 100 ? 100 : Math.min(99, Math.round(percent));
}

/** Live numbers of a running video encode or of running tests, null in any other phase. */
export function encodeProgress(film: Film): EncodeProgress | null {
  if (film.jobPhase === "test") {
    const { percent = null, fps = null, secondsLeft = null } = film.testProgress ?? {};
    return percent === null ? null : { percent, fps, remainingSeconds: secondsLeft };
  }
  if (film.jobPhase === "encode" && film.indexProgress) {
    return { percent: film.indexProgress.percent, fps: null, remainingSeconds: film.indexProgress.secondsLeft };
  }
  if (film.jobPhase !== "encode" || !film.encode) return null;
  const { percent, fps, secondsLeft, pass } = film.encode.progress;
  // The first of two passes says nothing about the speed of the second.
  return { percent, fps: fps || null, remainingSeconds: pass === 1 ? null : secondsLeft };
}

const RUNS_TESTS = /\[tests:\s*(?:CRF\s+)?([^\]·]+?)(?:\s*·\s*variants:\s*([^\]]+))?\]\s*$/i;

const listLength = (text: string | undefined) => (text ? text.split(",").filter((item) => item.trim()).length : 0);

/** How many test encodes a queued test runs. "auto" starts with three CRFs. */
export function testCount(spec: Pick<QueueTestSpec, "value" | "variants">): number {
  const values = spec.value.trim().toLowerCase() === "auto" ? 3 : Math.max(1, listLength(spec.value));
  return values * (1 + spec.variants.length);
}

/** Size of the sample against the usual 30 scenes. */
function sampleShare(test: QueueTestSpec, film: Film | undefined): number {
  return (test.sample?.scenes ?? film?.testSample?.asked ?? DEFAULT_SCENES) / DEFAULT_SCENES;
}

/** Seconds per test encode, from the tests in the queue log. */
export function secondsPerTest(log: string | null | undefined): number | null {
  const samples: number[] = [];
  let count = 0;
  for (const line of (log ?? "").split(/\r?\n/)) {
    if (/\]\s*\[\d+ remaining\]/.test(line)) {
      const match = RUNS_TESTS.exec(line);
      count = match
        ? testCount({ value: match[1], variants: (match[2] ?? "").split(",").filter((name) => name.trim()) })
        : 0;
      continue;
    }
    const done = /:\s+DONE in ([\d.]+) min\s*$/.exec(line);
    if (done && count) {
      samples.push((Number(done[1]) * 60) / count);
      count = 0;
    }
  }
  if (!samples.length) return null;
  samples.sort((left, right) => left - right);
  return samples[Math.floor(samples.length / 2)];
}

/** Audio and mux of a running job, once its video is done. */
const AFTER_VIDEO_SECONDS = 180;

export interface QueueJob {
  film: Film | undefined;
  test: QueueTestSpec | undefined;
  /** The runner works on it now. */
  active: boolean;
  /** Only audio and mux. */
  mux?: boolean;
}

export interface QueueEstimate {
  /** One per job; null when nothing comparable was ever finished. */
  rows: { seconds: number | null; finishAt: number | null }[];
  /** When the last job ends; null when one of them has no estimate. */
  finishAt: number | null;
}

function jobSeconds(job: QueueJob, films: readonly Film[], perTest: number | null): number | null {
  const { film, test, active } = job;
  if (test) {
    const left = active && film ? encodeProgress(film)?.remainingSeconds : null;
    return left ?? (perTest === null ? null : perTest * testCount(test) * sampleShare(test, film));
  }
  if (!film) return null;
  if (job.mux || (active && film.jobPhase !== "encode")) return AFTER_VIDEO_SECONDS;
  const live = active && !film.indexProgress ? encodeProgress(film) : null;
  if (live?.remainingSeconds != null) return live.remainingSeconds;
  const whole = estimateEncodeSeconds(film, films);
  // Without a usable speed this is the first pass: half of the work.
  return whole === null ? null : whole * (1 - (live?.percent ?? 0) / 200);
}

/** Finish times of the queue, in milliseconds. Each job starts when the one before ends. */
export function estimateQueue(input: {
  jobs: readonly QueueJob[];
  films: readonly Film[];
  log: string | null | undefined;
  /** Seconds until the first job can start: another job runs in front of the queue. */
  waitSeconds?: number | null;
  now: number;
}): QueueEstimate {
  const { jobs, films, log, waitSeconds = 0, now } = input;
  const perTest = secondsPerTest(log);
  let at: number | null = waitSeconds === null ? null : now + waitSeconds * 1000;
  const rows = jobs.map((job) => {
    const seconds = jobSeconds(job, films, perTest);
    at = at === null || seconds === null ? null : at + seconds * 1000;
    return { seconds, finishAt: at };
  });
  return { rows, finishAt: rows.length ? at : null };
}

