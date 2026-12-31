import type { Film, StepState, TabKey } from "../data/types";
import { isBitrateFilm, predictRate, savedRate } from "./batch";
import { audioOutput } from "./audioForm";
import { rateText } from "./filmSettings";
import { needsCrf, phaseText } from "./filmStage";
import { wholePercent } from "./queueEstimate";
import { formatClock, formatDuration, formatKbps, formatStamp } from "./units";

export interface OverviewStep {
  key: TabKey;
  label: string;
  state: StepState;
  detail: string;
}

const count = (value: number, one: string, many = `${one}s`) => `${value} ${value === 1 ? one : many}`;

function stepDetail(film: Film, key: TabKey): string {
  const video = film.videoConfig;
  switch (key) {
    case "video": {
      if (!video) return "";
      const crop = video.crop.some((side) => side > 0) ? "cropped" : "no crop";
      const lines = video.edges.length ? `, ${count(video.edges.length, "dirty line fix", "dirty line fixes")}` : "";
      return `${video.width}×${video.height}, ${crop}${lines}`;
    }
    case "tests": {
      const crfs = film.crfModel?.points.map((point) => point.crf) ?? [];
      if (crfs.length) return `CRF ${crfs.join(", ")} measured`;
      if (film.hasTests) return "Measured";
      return isBitrateFilm(film) ? "Optional with 2-pass" : "Not made";
    }
    case "encode": {
      const result = film.encodeResult;
      if (film.encode?.interrupted) return "Stopped before the end";
      if (film.encode?.running) return `${film.encode.progress.percent.toFixed(0)}%, ${rateText(film)}`;
      if (result) {
        return [
          result.crf !== null ? `CRF ${result.crf}` : "2-pass",
          formatKbps(result.kbps),
          result.elapsed && formatDuration(result.elapsed),
        ]
          .filter(Boolean)
          .join(", ");
      }
      return rateText(film);
    }
    case "audio": {
      const needed = film.audioNeeded ?? 0;
      return needed ? `${film.audioDone ?? 0} of ${needed} converted` : "Nothing to convert";
    }
    case "subtitles":
      return film.subtitleCount
        ? `${film.subtitleEnabledCount ?? 0} of ${film.subtitleCount} included`
        : "None";
    case "mux":
      return film.hasFinal
        ? film.finalFreshness?.mux_at
          ? `Written ${formatStamp(film.finalFreshness.mux_at)}`
          : "Written"
        : "Not written yet";
    case "final": {
      const verify = film.finalVerify;
      if (!film.hasFinal) return "Checks, comparison, description";
      if (verify && !verify.ok) return count(verify.errors, "check failed", "checks failed");
      return verify?.ok ? "Checks passed" : "Not checked";
    }
    default:
      return "";
  }
}

/** Where the film stands, one line per tab. */
export function overviewSteps(film: Film): OverviewStep[] {
  return (film.workflow ?? []).map(({ key, label, state }) => ({
    key,
    label,
    state,
    detail: stepDetail(film, key),
  }));
}

/** One sentence: what happens now, or what the film waits for. */
export function nextSentence(film: Film, queuePosition: number | null, rateKnown: boolean, now = new Date()): string {
  if (film.jobPhase === "encode" && film.encode?.running) {
    const { percent, secondsLeft, pass, frames } = film.encode.progress;
    if (!frames) {
      const step = film.indexProgress;
      return step ? `${phaseText(film)}, ${wholePercent(step.percent)}%. The encode starts after that.` : "Preparing the encode.";
    }
    const done = secondsLeft !== null && pass !== 1 ? ` The video is done around ${formatClock(new Date(now.getTime() + secondsLeft * 1000), now)}.` : "";
    return `Encoding, ${percent.toFixed(0)}%.${done}`;
  }
  if (film.jobPhase === "test") return "Tests are running. You choose the CRF when they finish.";
  if (film.jobPhase === "audio") return "Converting the audio.";
  if (film.jobPhase === "mux") return "Muxing the final MKV.";
  if (film.jobPhase) return "A job is running for this film.";
  if (queuePosition) return `The encode is number ${queuePosition} in the queue.`;
  if (film.encode?.interrupted) return "The encode stopped before the end. Start it again.";
  if (needsCrf(film, rateKnown)) return "The tests are done. Choose the CRF for the encode.";
  switch (film.nextKey) {
    case "edges":
      return "Check the picture for dirty lines.";
    case "test":
      return "Make tests to find the CRF.";
    case "encode":
      return `Ready to encode: ${rateText(film)}.`;
    case "audio":
      return "The video is encoded. The audio still needs converting.";
    case "mux":
      return "Video and audio are ready to mux.";
    case "tags":
      return "The final MKV is written. Add the IMDb and TMDb IDs.";
    case "compare":
      return "The final MKV is ready. Compare it with the source.";
    case "descriere":
      return "Write the release description.";
    case "done":
      return "Everything is done.";
    default:
      return "";
  }
}

export interface TrackLine {
  name: string;
  detail: string;
}

/** "DTS-HD MA 5.1 to DD+ 1024 kb/s" */
export function audioLines(film: Film): TrackLine[] {
  return (film.audio ?? []).map((track) => {
    const source = `${track.src} ${track.label}`.trim();
    const target = audioOutput(track);
    const rate = target?.rated && track.bitrate ? ` ${track.bitrate} kb/s` : "";
    const plan =
      track.engine === "skip"
        ? "left out"
        : track.engine === "copy"
          ? "copied"
          : `to ${target?.label ?? track.fmt}${rate}`;
    return { name: track.mkvName || track.title || `Track ${track.track + 1}`, detail: `${source}, ${plan}` };
  });
}

/** The names of the included subtitles, at most `limit` of them. */
export function subtitleNames(film: Film, limit = 8): string {
  const names = (film.subs ?? []).filter((track) => track.enabled).map((track) => track.name || track.lang || track.file);
  if (!names.length) return film.subs?.length ? "None of them is included." : "None.";
  const more = names.length - limit;
  return names.slice(0, limit).join(", ") + (more > 0 ? ` and ${more} more` : "");
}

/** "Source video 30 086 kb/s, expected ~17 176 kb/s (57% of the source video)" in parts; only the video tracks. */
export function bitrateSummary(film: Film): { label: string; value: string }[] {
  const source = film.crfModel?.srcKbps ?? film.tests?.bitrate?.sourceKbps ?? film.sourceKbps;
  const done = film.encodeResult?.kbps ?? film.encodeKbps;
  const expected = done ? null : predictRate(film, savedRate(film))?.kbps;
  const kbps = done ?? expected;
  const share = source && kbps ? `, ${Math.round((kbps / source) * 100)}% of the source video` : "";
  return [
    ...(source ? [{ label: "Source video", value: formatKbps(source) }] : []),
    ...(kbps
      ? [{ label: done ? "Encoded video" : "Expected video", value: `${done ? "" : "~"}${formatKbps(kbps)}${share}` }]
      : []),
  ];
}
