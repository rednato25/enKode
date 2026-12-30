import type { Film } from "../data/types";
import { defaultTune } from "./encoderOptions";

/** `film test --quick`: other settings next to those of the film, at the same bitrate. */
export interface QuickRow {
  name: string;
  file: string;
  changes: string[];
  crf: number;
  kbps: number;
  vmaf: number | null;
  /** Percent of the fine detail and grain of the source. */
  detail: number | null;
  /** Every encoder setting of this row. */
  tune: Record<string, string | number>;
  against: { bits: number; vmaf: number | null; detail: number | null };
}

export interface QuickCompare {
  crf: number;
  seconds: number;
  at?: string | null;
  base: { crf: number; kbps: number; vmaf: number | null; detail: number | null };
  rows: QuickRow[];
  scenes: { frame: number; kind: string }[];
  /** false: the film has other settings now. */
  current: boolean;
  vsview: boolean;
}

export const MAX_QUICK_VARIANTS = 6;

/** Smaller differences than these are noise. */
const VMAF_STEP = 0.1;
const DETAIL_STEP = 0.3;

export interface QuickVerdict {
  tone: "better" | "worse" | "same" | "mixed";
  text: string;
}

export function quickVerdict({ vmaf, detail }: QuickRow["against"]): QuickVerdict {
  const side = (value: number | null, step: number) => (value === null || Math.abs(value) < step ? 0 : Math.sign(value));
  const v = side(vmaf, VMAF_STEP);
  const d = side(detail, DETAIL_STEP);
  if (!v && !d) return { tone: "same", text: "Practically the same" };
  if (v >= 0 && d >= 0) return { tone: "better", text: "Better" };
  if (v <= 0 && d <= 0) return { tone: "worse", text: "Worse" };
  return { tone: "mixed", text: d > 0 ? "More grain, lower VMAF: look at it" : "Higher VMAF, less grain: look at it" };
}

export const signed = (value: number | null, digits = 2) =>
  value === null ? "–" : `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}`;

const short = (value: number) => String(Math.round(value * 100) / 100);

/** The three changes worth trying first, one at a time, from what the film uses now. */
export function usualVariants(film: Pick<Film, "codec" | "tier" | "videoConfig">): string[] {
  const tune: Record<string, string | number> = { ...defaultTune(film.codec, film.tier), ...(film.videoConfig?.tune ?? {}) };
  const now = (key: string) => Number.parseFloat(String(tune[key]));
  const x265 = film.codec === "x265";
  const aq = short(Math.max(0.3, now("aq-strength") - (x265 ? 0.15 : 0.1)));
  const psy = short(now("psy-rd") + (x265 ? 0.4 : 0.1));
  const rdoq = short(now("psy-rdoq") + 0.4);
  const step = x265 ? 0.1 : 0.05;
  const ip = short(Math.max(1.05, now("ipratio") - step));
  const pb = short(Math.max(1, now("pbratio") - step));
  return [
    `aq${aq}:aq-strength=${aq}`,
    x265 ? `psy${psy}-${rdoq}:psy-rd=${psy};psy-rdoq=${rdoq}` : `psy${psy}:psy-rd=${psy}:0.0`,
    `ip${ip}-pb${pb}:ipratio=${ip};pbratio=${pb}`,
  ];
}
