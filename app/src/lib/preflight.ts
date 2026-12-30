import type { AudioTrackData, Film, SubtitleTrackData } from "../data/types";
import { audioOutput } from "./audioForm";
import { parseFilmCheck } from "./batch";
import type { CommandResult } from "./bridge";
import { encodedRateText, rateText } from "./filmSettings";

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

/** Starting this encode replaces a finished video. */
export const overwritesVideo = (film: Film, mode: PreflightMode, { resume }: PreflightScope = {}): boolean =>
  mode === "encode" && !resume && Boolean(film.videoReady);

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
  } else if (mode === "queue" && film.videoReady && film.finalFreshness?.video_stale) {
    warnings.push("Video settings changed after the last encode, so the finished video is encoded again and overwritten.");
  }
  if (check) {
    const found = parseFilmCheck(`${check.stdout}\n${check.stderr}`);
    // Audio, subtitles and the disk for the mux do not stop an encode that ends with the video.
    (scope.noMux ? warnings : problems).push(...found.errors);
    warnings.push(...found.warnings);
    if (check.code !== 0 && !found.errors.length) {
      const text = `${check.stdout}\n${check.stderr}`.trim().slice(-400);
      (scope.noMux ? warnings : problems).push(`The film check failed (code ${check.code ?? "?"}).${text ? ` ${text}` : ""}`);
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
