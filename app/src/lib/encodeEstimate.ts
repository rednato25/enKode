import type { Film } from "../data/types";

/** Pixels per second of a finished encode, all passes included. */
function pixelRate(film: Film): number | null {
  const { encodeResult: done, videoConfig: video } = film;
  if (!done || !video?.width || !video.height || !done.frames) return null;
  // The log's speed ignores pauses, but covers one pass only.
  const seconds = done.bitrate && done.crf === null ? done.elapsed : done.fps ? done.frames / done.fps : done.elapsed;
  return seconds ? (done.frames * video.width * video.height) / seconds : null;
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * How long the video encode of a film takes, from the finished encodes with the
 * same codec, mode, bake and preset (then: any preset). Null without any.
 */
export function estimateEncodeSeconds(film: Film, films: readonly Film[]): number | null {
  const { videoConfig: video, sourceInfo: source } = film;
  if (!source?.frames || !video?.width || !video.height) return null;
  const similar = films.flatMap((other) => {
    if (other.id === film.id || other.codec !== film.codec || other.encodeRc !== film.encodeRc) return [];
    // A FEL bake runs at about 3 fps.
    if (other.videoConfig?.bake !== video.bake) return [];
    const rate = pixelRate(other);
    return rate ? [{ rate, preset: other.encodeResult?.preset }] : [];
  });
  const samePreset = similar.filter((other) => other.preset === video.preset);
  const use = samePreset.length ? samePreset : similar;
  if (!use.length) return null;
  return (source.frames * video.width * video.height) / median(use.map((other) => other.rate));
}

/** "1 h 35 min", "20 min". */
export function formatEstimate(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}
