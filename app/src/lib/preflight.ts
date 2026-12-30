import type { AudioTrackData, Film, SubtitleTrackData } from "../data/types";
import { audioOutput } from "./audioForm";
import { parseFilmCheck } from "./batch";
import type { CommandResult } from "./bridge";
import { encodedRate, encodedRateText, rateText } from "./filmSettings";

export type PreflightMode = "mux" | "encode" | "queue" | "queueMux";

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;
const count = (value: number, one: string) => `${value} ${one}${value === 1 ? "" : "s"}`;

function some(files: string[]): string {
  const shown = files.slice(0, 3).join(", ");
  return files.length > 3 ? `${shown} and ${files.length - 3} more` : shown;
}

export interface PreflightReport {
  /** Each one stops the action. */
  problems: string[];
  warnings: string[];
}

export interface PreflightScope {
  /** The video is finished and stays: only audio and mux are left. */
  resume?: boolean;
  /** The encode stops after the video. */
  noMux?: boolean;
}

/** An interrupted encode leaves a file too, but nothing worth keeping. */
const hasFinishedVideo = (film: Film) => Boolean(film.videoReady) && !film.encode?.interrupted && !film.encode?.running;

/** Starting this encode replaces a finished video. */
export const overwritesVideo = (film: Film, mode: PreflightMode, { resume }: PreflightScope = {}): boolean =>
  mode === "encode" && !resume && hasFinishedVideo(film);

/** Why the queue will not keep the finished video; null when it does, or when there is none. `film` has the CRF being queued. */
function replacedByQueue(film: Film): string | null {
  if (!hasFinishedVideo(film)) return null;
  const made = encodedRate(film);
  const same =
    !made || (film.encodeRc === "2pass" ? made.bitrate === film.encodeBitrate : made.crf === (film.encodeCrf ?? null));
  if (!same) return `The finished video has ${encodedRateText(film)}. It is replaced by a new encode with ${rateText(film)}.`;
  return film.finalFreshness?.video_stale
    ? "Video settings changed after the last encode, so the finished video is replaced by a new one."
    : null;
}

/** `film check` tries the mux on two seconds. `film encode --no-mux` does not, so this does not stop it. */
const TRIAL_MUX = /^the mux would fail after the encode/i;

/** What stands in the way of a mux, an encode or a queue entry. `check` is `film check`. */
export function preflightReport(
  film: Film,
  mode: PreflightMode,
  check: CommandResult | null,
  scope: PreflightScope = {},
): PreflightReport {
  const problems: string[] = [];
  const warnings: string[] = [];
  if (overwritesVideo(film, mode, scope)) {
    warnings.push("The finished video is overwritten. It cannot be brought back.");
  }
  const replaced = mode === "queue" ? replacedByQueue(film) : null;
  if (replaced) warnings.push(replaced);
  if (check) {
    const found = parseFilmCheck(`${check.stdout}\n${check.stderr}`);
    for (const error of found.errors) (scope.noMux && TRIAL_MUX.test(error) ? warnings : problems).push(error);
    warnings.push(...found.warnings);
    if (check.code !== 0 && !found.errors.length) {
      const text = `${check.stdout}\n${check.stderr}`.trim().slice(-400);
      problems.push(`The film check failed (code ${check.code ?? "?"}).${text ? ` ${text}` : ""}`);
    }
  }
  if (scope.noMux) return { problems, warnings: [...new Set(warnings)] };

  const audioFiles = new Set((film.audioFiles ?? []).map(fileName));
  const missingAudio = (film.audio ?? []).filter(
    (track) => !["skip", "manual"].includes(track.engine) && (!track.file || !audioFiles.has(fileName(track.file))),
  );
  if (mode === "mux" || mode === "queueMux") {
    if (!film.videoReady) problems.push("The video is not encoded yet. Encode it first.");
    if (missingAudio.length) {
      const names = missingAudio.map((track) => track.mkvName || track.title || `track ${track.track + 1}`);
      problems.push(`${count(missingAudio.length, "audio track")} not converted: ${some(names)}. Run audio first.`);
    }
  }

  const subtitleFiles = new Set((film.subtitleFiles ?? []).map(fileName));
  const included = (film.subs ?? []).filter((track) => track.enabled);
  const missingSubs = included.filter(
    (track) => track.srcId === undefined && track.file && !subtitleFiles.has(fileName(track.file)),
  );
  if (missingSubs.length) {
    problems.push(
      `${count(missingSubs.length, "subtitle file")} missing: ${some(missingSubs.map((track) => track.file))}. Leave the track out or add the file.`,
    );
  }
  if (film.subs?.length && !included.length) warnings.push("No subtitle track is included.");
  if (film.hasFinal) {
    warnings.push(
      mode === "queue"
        ? "The current final MKV moves to an old_ folder, unless the finished video is used again."
        : "The current final MKV is replaced once the new one is written.",
    );
  }
  return { problems: [...new Set(problems)], warnings: [...new Set(warnings)] };
}

const audioName = (track: AudioTrackData) => {
  const target = track.engine === "copy" ? `${track.src} ${track.label}`.trim() : audioOutput(track)?.label;
  const name = track.mkvName || track.title || `Track ${track.track + 1}`;
  return target ? `${name} (${target})` : name;
};
const subtitleName = (track: SubtitleTrackData) => track.name || track.lang || track.file;

/** What the final MKV will hold, for the check before and the receipt after. `encoded`: the video exists already. */
export function finalContents(film: Film, encoded = false): { label: string; value: string }[] {
  const audio = (film.audio ?? []).filter((track) => track.engine !== "skip").map(audioName);
  const subs = (film.subs ?? []).filter((track) => track.enabled).map(subtitleName);
  const { imdb, tmdb, tvdb } = film.tags ?? {};
  return [
    {
      label: "Video",
      value: [film.codec, encoded ? encodedRateText(film) : rateText(film), (encoded && film.encodeResult?.preset) || film.videoConfig?.preset]
        .filter(Boolean)
        .join(", "),
    },
    { label: "Audio", value: audio.join(", ") || "none" },
    { label: "Subtitles", value: subs.join(", ") || "none" },
    {
      label: "Chapters",
      value: film.chapters ? (film.hasChaptersFile ? "yes" : "yes, read from the source") : "none",
    },
    { label: "IDs", value: [imdb, tmdb, tvdb && `TVDB ${tvdb}`].filter(Boolean).join(", ") || "none" },
  ];
}
