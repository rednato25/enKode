import { SOURCE_VIDEO_EXTENSIONS } from "./sourceCompare";

/**
 * Files the Add audio picker shows: video containers and the raw audio files tools such as eac3to leave.
 * eac3to uses .dtshd/.dtsma for DTS-HD and .thd+ac3 for TrueHD with its AC-3 core, besides FLAC/WAV etc.
 */
export const AUDIO_SOURCE_EXTENSIONS = [
  ...new Set([
    ...SOURCE_VIDEO_EXTENSIONS,
    "mka",
    "flac",
    "wav",
    "w64",
    "rf64",
    "pcm",
    "raw",
    "mlp",
    "thd",
    "thd+ac3",
    "ac3",
    "eac3",
    "dts",
    "dtshd",
    "dtsma",
    "dts-hd",
    "aac",
    "m4a",
    "mp3",
    "mp2",
    "ogg",
    "opus",
  ]),
];

export function isAudioSourceFile(path: string): boolean {
  const name = path.split(/[\\/]/).pop() ?? "";
  return AUDIO_SOURCE_EXTENSIONS.some((extension) => name.toLowerCase().endsWith(`.${extension}`));
}

/** "+12.314 s" for the timestamp offset of an added track; empty when it starts with the picture. */
export function addedDelayLabel(ms: number | undefined): string {
  const value = Math.round(Number(ms) || 0);
  if (!value) return "";
  const sign = value > 0 ? "+" : "−";
  const abs = Math.abs(value);
  const seconds = abs % 1000 === 0 ? (abs / 1000).toFixed(1) : (abs / 1000).toFixed(3);
  return `${sign}${seconds} s`;
}
