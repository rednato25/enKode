import type { Film } from "../data/types";
import { defaultTune, TUNE_INFO } from "./encoderOptions";

export interface TestSettingDisplay {
  label: string;
  code: string;
}

const BADGE_KEYS: Record<string, string> = {
  "aq-strength": "aq",
  "aq-mode": "aq-mode",
  "psy-rd": "psy",
  "psy-rdoq": "psy-rdoq",
  ipratio: "ip",
  pbratio: "pb",
  bframes: "bf",
  ref: "ref",
  me: "me",
  subme: "subme",
  trellis: "trellis",
  direct: "direct",
  deblock: "deblock",
  qcomp: "qcomp",
  merange: "merange",
};

/** Human label + exact text for a variant setting stored in tests/variants.json. */
export function describeTestSetting(raw: string): TestSettingDisplay {
  const equals = raw.indexOf("=");
  if (equals < 1) return { label: "Setting", code: raw };
  const key = raw.slice(0, equals).trim();
  const value = raw.slice(equals + 1).trim();
  if (key === "extra") return { label: "Extra flags", code: value };
  return { label: TUNE_INFO[key]?.label ?? key, code: `${key}=${value}` };
}

/** Short badge shown beside a variant test name, e.g. `aq 0.7`. */
export function compactTestSetting(raw: string): string {
  const equals = raw.indexOf("=");
  if (equals < 1) return raw;
  const key = raw.slice(0, equals).trim();
  const value = raw.slice(equals + 1).trim();
  if (key === "extra") return `extra ${value}`;
  return `${BADGE_KEYS[key] ?? key} ${value}`;
}

const filmTune = (film: Film): Record<string, string | number> => ({
  ...defaultTune(film.codec, film.tier),
  ...film.videoConfig?.tune,
});

/** What the film uses now for the setting a variant changes; null for extra flags. */
export function filmValueFor(raw: string, film: Film): { value: string; same: boolean } | null {
  const equals = raw.indexOf("=");
  const current = filmTune(film)[raw.slice(0, equals).trim()];
  if (equals < 1 || current === undefined) return null;
  const tested = raw.slice(equals + 1).trim();
  const value = String(current);
  return { value, same: value === tested || (value !== "" && Number(value) === Number(tested)) };
}

/** The settings behind the plain CRF rows, in the short form of the variant badges. */
export function filmTuneText(film: Film): string {
  const parts = Object.entries(filmTune(film)).map(([key, value]) => compactTestSetting(`${key}=${value}`));
  const extra = film.videoConfig?.x265_extra?.trim();
  return [...parts, ...(extra ? [extra] : [])].join(", ");
}

/**
 * Build film.py set pairs for "Use these settings for the encode".
 *
 * A test variant is always film.json + its recorded changes. Extra flags are
 * appended to the film's current extra flags (the same way film test applied
 * them), and a CRF test row also applies the CRF number from its name.
 */
export function testSettingsForEncode(
  settings: string[] | undefined,
  crf: number | null | undefined,
  bitrate: number | null | undefined,
  rc: "crf" | "2pass" | undefined,
  currentExtra: string | undefined,
): string[] {
  const pairs: string[] = [];
  const extras: string[] = [];
  for (const raw of settings ?? []) {
    const equals = raw.indexOf("=");
    if (equals < 1) continue;
    const key = raw.slice(0, equals).trim();
    const value = raw.slice(equals + 1).trim();
    if (!key || !value) continue;
    if (key === "extra") extras.push(value);
    else pairs.push(`tune.${key}=${value}`);
  }
  if (extras.length) {
    const merged = [currentExtra?.trim(), ...extras].filter(Boolean).join(" ");
    pairs.push(`x265_extra=${merged}`);
  }
  if (rc === "crf" && crf !== null && crf !== undefined) pairs.push(`crf=${crf}`);
  if (rc === "2pass" && bitrate !== null && bitrate !== undefined) {
    pairs.push(`bitrate=${bitrate}`);
  }
  return pairs;
}
