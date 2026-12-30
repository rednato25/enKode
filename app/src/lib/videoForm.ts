import type { Film, VideoConfig } from "../data/types";
import { outputVideo } from "./deinterlace";
import { validateExtraFlags, type Codec } from "./encoderOptions";
import { activeSize, autoTargetSize, type Crop, type VideoSize } from "./videoGeometry";

export const RESIZE_KERNELS = [
  "Spline16", "Spline36", "Spline64", "Lanczos", "Bicubic", "Bilinear", "Point", "Mitchell",
  "CatmullRom", "Hermite", "Robidoux", "RobidouxSharp", "RobidouxSoft", "BicubicSharp",
];
export const PRESETS = [
  "ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow", "placebo",
];
export const DITHERS = ["error_diffusion", "ordered", "random", "none"];
export const TUNE_KEYS = [
  "aq-mode", "aq-strength", "psy-rd", "psy-rdoq", "ipratio", "pbratio", "bframes", "ref",
];
export const INT_TUNE_KEYS = new Set(["aq-mode", "bframes", "ref"]);

export interface VideoDraft {
  crop: [string, string, string, string];
  width: string;
  height: string;
  resize: string;
  rc: "crf" | "2pass";
  crf: string;
  bitrate: string;
  preset: string;
  dither: string;
  bake: boolean;
  maxCll: string;
  cllMode: VideoConfig["cll_mode"];
  x265Extra: string;
  tune: Record<string, string>;
  edges: string;
  edgeRanges: EdgeRangeDraft[];
}

/** Repairs for some frames only. */
export interface EdgeRangeDraft {
  from: string;
  to: string;
  lines: string;
  auto: boolean;
}

export const tuneApplicable = (key: string, codec: Codec) => !(key === "psy-rdoq" && codec === "x264");
export const tuneIsString = (key: string, codec: Codec) => key === "psy-rd" && codec === "x264";

const optional = (value: number | null) => (value === null ? "" : String(value));

export function videoDraft(config: VideoConfig): VideoDraft {
  const side = (index: number) => {
    const value = config.crop[index];
    return Number.isFinite(value) ? String(value) : "0";
  };
  return {
    crop: [side(0), side(1), side(2), side(3)],
    width: String(config.width),
    height: String(config.height),
    resize: config.resize,
    rc: config.rc,
    crf: optional(config.crf),
    bitrate: optional(config.bitrate),
    preset: config.preset,
    dither: config.dither,
    bake: config.bake,
    maxCll: config.max_cll,
    cllMode: config.cll_mode,
    x265Extra: config.x265_extra,
    tune: Object.fromEntries(TUNE_KEYS.map((key) => [key, String(config.tune[key] ?? "")])),
    edges: config.edges.join("\n"),
    edgeRanges: config.edgeRanges.map(({ from, to, lines, auto }) => ({ from: String(from), to: String(to), lines: lines.join("\n"), auto })),
  };
}

export function sameValue(left: string, right: string): boolean {
  const a = left.trim();
  const b = right.trim();
  return a === b || (a !== "" && b !== "" && Number(a) === Number(b));
}

export function cropNumbers(crop: VideoDraft["crop"]): Crop | null {
  const values = crop.map((value) => (/^\d+$/.test(value.trim()) ? Number(value) : NaN));
  return values.every(Number.isFinite) ? (values as Crop) : null;
}

export function positiveInteger(value: string): number | null {
  return /^\d+$/.test(value.trim()) && Number(value) > 0 ? Number(value) : null;
}

export function edgeLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** The value of `film set edge_ranges=`. */
function rangesJson(ranges: EdgeRangeDraft[]): string {
  return JSON.stringify(
    ranges.map(({ from, to, lines, auto }) => ({
      from: Number(from),
      to: Number(to),
      lines: edgeLines(lines),
      ...(auto ? { auto: true } : {}),
    })),
  );
}

function rangeErrors(ranges: EdgeRangeDraft[], frames: number | undefined): string[] {
  const errors: string[] = [];
  const good: { from: number; to: number }[] = [];
  for (const { from, to, lines } of ranges) {
    const name = `Frames ${from.trim() || "?"} to ${to.trim() || "?"}`;
    if (!/^\d+$/.test(from.trim()) || !/^\d+$/.test(to.trim())) errors.push(`${name}: enter two frame numbers.`);
    else if (Number(to) < Number(from)) errors.push(`${name}: the last frame comes before the first.`);
    else if (frames && Number(to) >= frames) errors.push(`${name}: the last frame of the film is ${frames - 1}.`);
    else good.push({ from: Number(from), to: Number(to) });
    if (!edgeLines(lines).length) errors.push(`${name}: enter a fix, or "pass" to leave these frames as they are.`);
  }
  good.sort((left, right) => left.from - right.from);
  good.slice(1).forEach((range, index) => {
    if (range.from <= good[index].to) errors.push(`Frames ${range.from} to ${range.to} overlap ${good[index].from} to ${good[index].to}.`);
  });
  return errors;
}

export interface VideoCheck {
  crop: Crop | null;
  active: VideoSize | null;
  /** The size of the draft; null while a field is not a number. */
  target: VideoSize | null;
  /** What film.py would choose for this crop. */
  automatic: VideoSize | null;
  errors: string[];
  /** The errors of fields under Encoder details; also in `errors`. */
  detailErrors: string[];
  warnings: string[];
  /** `film set` arguments for what differs from film.json. */
  pairs: string[];
}

function tuneErrors(draft: VideoDraft, codec: Codec): string[] {
  return TUNE_KEYS.filter((key) => tuneApplicable(key, codec)).flatMap((key) => {
    const value = (draft.tune[key] ?? "").trim();
    if (!value) return [`${key} is empty. Enter a value.`];
    if (tuneIsString(key, codec)) {
      return /^\d+(\.\d+)?:\d+(\.\d+)?$/.test(value) ? [] : [`${key} for x264 looks like 1.0:0.0.`];
    }
    if (INT_TUNE_KEYS.has(key)) return /^-?\d+$/.test(value) ? [] : [`${key} must be a whole number.`];
    return Number.isFinite(Number(value)) ? [] : [`${key} must be a number.`];
  });
}

function rateError(draft: VideoDraft): string[] {
  const text = draft.rc === "crf" ? draft.crf.trim() : draft.bitrate.trim();
  if (draft.rc === "2pass") return positiveInteger(text) ? [] : ["Bitrate must be a whole number of kb/s."];
  const crf = Number(text);
  return text !== "" && crf >= 0 && crf <= 51 ? [] : ["CRF must be a number between 0 and 51."];
}

function changedPairs(film: Film, config: VideoConfig, draft: VideoDraft): string[] {
  const saved = videoDraft(config);
  const pairs: string[] = [];
  const add = (key: string, value: string, changed: boolean) => {
    if (changed) pairs.push(`${key}=${value}`);
  };
  add("crop", draft.crop.map((side) => side.trim()).join(","), draft.crop.some((side, index) => !sameValue(side, saved.crop[index])));
  add("width", draft.width.trim(), !sameValue(draft.width, saved.width));
  add("height", draft.height.trim(), !sameValue(draft.height, saved.height));
  add("resize", draft.resize, draft.resize !== saved.resize);
  add("rc", draft.rc, draft.rc !== saved.rc);
  if (draft.rc === "crf") add("crf", draft.crf.trim(), !sameValue(draft.crf, saved.crf));
  else add("bitrate", draft.bitrate.trim(), !sameValue(draft.bitrate, saved.bitrate));
  add("preset", draft.preset, draft.preset !== saved.preset);
  add("dither", draft.dither, draft.dither !== saved.dither);
  add("bake", String(draft.bake), draft.bake !== saved.bake);
  add("max_cll", draft.maxCll.replace(/\s/g, ""), draft.maxCll.trim() !== saved.maxCll.trim());
  add("cll_mode", draft.cllMode, draft.cllMode !== saved.cllMode);
  add("x265_extra", draft.x265Extra, draft.x265Extra !== saved.x265Extra);
  for (const key of TUNE_KEYS) {
    if (!tuneApplicable(key, film.codec)) continue;
    const value = draft.tune[key].trim();
    const before = saved.tune[key];
    add(`tune.${key}`, value, tuneIsString(key, film.codec) ? value !== before.trim() : !sameValue(value, before));
  }
  const edges = edgeLines(draft.edges);
  add("edges", JSON.stringify(edges), edges.join("\n") !== edgeLines(saved.edges).join("\n"));
  const ranges = rangesJson(draft.edgeRanges);
  add("edge_ranges", ranges, ranges !== rangesJson(saved.edgeRanges));
  return pairs;
}

/** Everything the Video tab needs to know about its form. */
export function checkVideoDraft(film: Film, config: VideoConfig, draft: VideoDraft): VideoCheck {
  const source = film.sourceInfo;
  const crop = cropNumbers(draft.crop);
  const active = source && crop ? activeSize(source, crop) : null;
  const width = positiveInteger(draft.width);
  const height = positiveInteger(draft.height);
  const target = width && height ? { width, height } : null;
  const canBake = Boolean(film.isP7Fel) && film.codec === "x265";
  const extra = validateExtraFlags(draft.x265Extra);

  // The parts count the frames after deinterlacing, as VSView shows them.
  const { frames } = outputVideo({ ...film, videoConfig: { ...config, bake: draft.bake } });

  const errors: string[] = [];
  if (!crop) errors.push("Crop needs four whole numbers: left, right, top, bottom.");
  else if (source?.width && !active) errors.push("This crop leaves no picture.");
  if (!width) errors.push("Width must be a whole number above 0.");
  if (!height) errors.push("Height must be a whole number above 0.");
  errors.push(...rateError(draft));
  const detailErrors: string[] = [];
  if (draft.maxCll.trim() && !/^\s*\d+\s*,\s*\d+\s*$/.test(draft.maxCll)) {
    detailErrors.push("Max CLL looks like 770,204, or leave it empty.");
  }
  if (draft.bake && !canBake) detailErrors.push("FEL bake needs a Dolby Vision P7 FEL source and x265. Turn it off.");
  detailErrors.push(...tuneErrors(draft, film.codec), ...extra.errors);
  errors.push(...detailErrors, ...rangeErrors(draft.edgeRanges, frames));

  const pairs = changedPairs(film, config, draft);
  const changed = new Set(pairs.map((pair) => pair.split("=", 1)[0]));
  const warnings = [...extra.warnings];
  if (changed.has("crop")) warnings.push("The crop changes the picture: detect dirty lines and run tests again after saving.");
  if (active && target) {
    const error = Math.abs(target.width / target.height / (active.width / active.height) - 1) * 100;
    if (error > 0.05) warnings.push(`The size stretches the picture by ${error.toFixed(2)}%.`);
  }
  const look = ["preset", "dither", "x265_extra", "bake"];
  if (film.hasTests && [...changed].some((key) => look.includes(key) || key.startsWith("tune."))) {
    warnings.push("The tests were made with the old settings. Run them again before choosing a CRF.");
  }
  return {
    crop,
    active,
    target,
    automatic: source && crop ? autoTargetSize(source, crop) : null,
    errors,
    detailErrors,
    warnings,
    pairs,
  };
}
