import type { EncodeData, EncodeResult, EncodeStepData, StepState } from "../../data/types";
import type { EngineFilmState, FilmBundle } from "../bridge";
import { isMeasured } from "../hdrInfo";
import { videoSizeMb } from "../crfModel";
import { filmSeconds, fpsNumber } from "./crf";
import { formatDecimal, parseLocalTimestamp } from "./format";
import { logLinesFromTail, parseFinalStats, parseSseProgress } from "./progress";
import type { JobPhase, RawEncodeJson, RawFilmJson } from "./raw";

function encodeSteps(
  config: RawFilmJson,
  state: EngineFilmState,
  activePhase: JobPhase | null,
  { running, encoded, percent, preparing }: { running: boolean; encoded: boolean; percent: number; preparing: boolean },
): EncodeStepData[] {
  const video = config.video ?? {};
  const step = (label: string, sub: string, done: boolean, active = false): EncodeStepData => ({
    label,
    sub,
    state: (active ? "active" : done ? "done" : "pending") satisfies StepState,
  });
  const steps: EncodeStepData[] = [];
  const mode = video.cll_mode ?? (video.measure_cll ? "full" : "off");
  if (state.bake || (state.hdr && mode === "full")) {
    const measured = isMeasured(video.max_cll_from);
    steps.push(
      step(
        "Prepare",
        [state.bake && "split layers", state.hdr && mode === "full" && (measured ? `max CLL ${video.max_cll}` : "measure light")]
          .filter(Boolean)
          .join(", "),
        encoded || (running && !preparing),
        preparing,
      ),
    );
  }
  steps.push(
    step(state.codec, encoded ? "encoded" : running && !preparing ? `${percent.toFixed(1)}%` : percent ? `stopped at ${percent.toFixed(0)}%` : "waiting", encoded, running && !preparing),
  );
  const muxed = Boolean(state.checklist.mux);
  if (state.dv) steps.push(step("Dolby Vision", "profile 8.1", muxed || encoded));
  const { done, needed } = state.audio;
  steps.push(
    step(
      "Audio",
      needed ? `${done} of ${needed} converted` : "nothing to convert",
      done >= needed,
      activePhase === "audio",
    ),
    step("Mux and checks", muxed ? "final written" : "waiting", muxed, activePhase === "mux"),
  );
  return steps;
}

export function encodeDataFromLive(
  config: RawFilmJson,
  bundle: FilmBundle,
  encode: RawEncodeJson | null,
  state: EngineFilmState,
  activePhase: JobPhase | null,
  now: number,
): EncodeData {
  // encode.json is written when the encode starts and again when it finishes. If the
  // process was killed, `finished` stays empty: only a live encoder job counts as running.
  const unfinished = state.encode.running;
  const running = unfinished && activePhase === "encode";
  // `error`: the encoder ran to its end, but the frames do not add up and mux refuses the stream.
  const encoded = !unfinished && !state.encode.error && (Boolean(state.encode.finished) || state.encode.final || state.encode.video_ready);
  const codecLog = state.codec === "x264" ? bundle.x264LogTail : bundle.x265LogTail;
  const log = unfinished ? (bundle.progressLogTail ?? codecLog) : codecLog;
  const finalStats = parseFinalStats(codecLog);
  const firstPass = /\.pass1(?:\.|$)/i.test(bundle.progressLog ?? "");
  // A finished log while the encode runs is the one of the previous encode: x265 has not started yet.
  const previous = running && parseFinalStats(log) !== null;
  const progress = previous ? null : parseSseProgress(log);

  const stats = unfinished ? null : state.encode.stats;
  const totalFrames = progress?.totalFrames ?? state.info.frames ?? 0;
  const frames = stats?.frames ?? progress?.frames ?? (encoded ? totalFrames : 0);
  const fps = stats?.fps ?? progress?.fps ?? 0;
  const kbps = stats?.kbps ?? (progress?.kbps || (unfinished ? 0 : (finalStats?.kbps ?? 0)));
  const percent = unfinished ? (totalFrames ? Math.min(100, (frames / totalFrames) * 100) : 0) : encoded ? 100 : 0;
  const started = parseLocalTimestamp(state.encode.started);
  const finished = unfinished ? null : parseLocalTimestamp(state.encode.finished);
  const rate = fpsNumber(state.info.fps ?? config.info?.fps);
  const seconds = encoded ? filmSeconds(state, config) : rate ? frames / rate : null;
  const secondsLeft = running && fps > 0 && totalFrames ? Math.max(0, (totalFrames - frames) / fps) : null;

  return {
    running,
    interrupted: unfinished && !running,
    steps: encodeSteps(config, state, activePhase, { running, encoded, percent, preparing: running && !progress }),
    progress: {
      percent,
      pass: running && encode?.rc === "2pass" ? (firstPass ? 1 : 2) : null,
      frames,
      totalFrames,
      fps,
      kbps,
      sizeMb: kbps && seconds ? videoSizeMb(kbps, seconds) : null,
      elapsed: started !== null && (running || finished !== null) ? Math.max(0, ((finished ?? now) - started) / 1000) : null,
      secondsLeft,
      log: previous ? [] : logLinesFromTail(log, running),
    },
    rate:
      encode?.rc === "2pass"
        ? { crf: null, bitrate: encode.bitrate ?? null }
        : { crf: encode?.crf ?? null, bitrate: null },
  };
}

/** "CRF 15.9" or "2-pass 11 950 kb/s", as the encode was started. */
export function encodeRateLabel(rate: EncodeData["rate"]): string {
  if (rate.crf !== null) return `CRF ${formatDecimal(rate.crf, 1)}`;
  return rate.bitrate !== null ? `2-pass, ${rate.bitrate} kb/s` : "";
}

export function encodeResult(
  encode: RawEncodeJson | null,
  state: EngineFilmState,
): EncodeResult | undefined {
  const stats = state.encode.stats ?? encode?.stats;
  if (!encode?.finished || !stats?.kbps || !stats.frames) return undefined;
  const started = parseLocalTimestamp(encode.started);
  const finished = parseLocalTimestamp(encode.finished);
  return {
    crf: encode.rc === "2pass" ? null : (encode.crf ?? null),
    bitrate: encode.bitrate ?? null,
    preset: encode.preset,
    frames: stats.frames,
    fps: stats.fps ?? 0,
    kbps: stats.kbps,
    qpB: stats.b_qp ?? null,
    elapsed: started !== null && finished !== null && finished > started ? (finished - started) / 1000 : null,
  };
}
