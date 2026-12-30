import type { VideoConfig } from "../data/types";

/** Whole-film fixes that `film edges` found, from the edges.txt it leaves next to film.json; null when it says nothing. */
export function detectedLines(report: string | null | undefined): string[] | null {
  if (!report?.trim()) return null;
  const lines = report.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === "whole film:");
  if (start < 0) return [];
  const end = lines.findIndex((line, index) => index > start && !line.trim());
  return lines.slice(start + 1, end < 0 ? undefined : end).map((line) => line.trim());
}

/** The three calls Detect writes, for films whose edges.txt is gone. */
const DETECTED = [
  /^clip = rektlvls\(clip, rownum=\[[^\]]*\], rowval=\[[^\]]*\], colnum=\[[^\]]*\], colval=\[[^\]]*\]\)$/,
  /^clip = copy_edges\(clip(?:, (?:top|bottom|left|right)=\d+)+\)$/,
  /^clip = awf\.bbmod\(clip, top=\d+, bottom=\d+, left=\d+, right=\d+, thresh=100, blur=200\)$/,
];

export interface HandWritten {
  /** Fixes for the whole film that Detect did not write as they are now. */
  whole: number;
  /** Parts of the film the user made or changed. */
  parts: number;
}

/** What the user wrote into film.json, which no detection can bring back. */
export function handWritten(config: Pick<VideoConfig, "edges" | "edgeRanges">, report: string | null | undefined): HandWritten {
  const lines = config.edges.map((line) => line.trim()).filter(Boolean);
  const found = detectedLines(report);
  const own = found ? lines.filter((line) => !found.includes(line)) : lines.filter((line) => !DETECTED.some((shape) => shape.test(line)));
  return { whole: own.length, parts: config.edgeRanges.filter((range) => !range.auto).length };
}

const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

/** What Clear or Detect would throw away, in words; null when nothing of the user's is lost. Detect keeps the user's parts. */
export function lostLines({ whole, parts }: HandWritten, action: "clear" | "detect"): string | null {
  const lost = [
    whole && `${count(whole, "fix", "fixes")} for the whole film`,
    action === "clear" && parts && count(parts, "part with its own fixes", "parts with their own fixes"),
  ].filter(Boolean);
  return lost.length ? lost.join(" and ") : null;
}
