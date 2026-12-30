export type Codec = "x264" | "x265";

export type AdvancedSection = "rate" | "analysis" | "frame" | "misc";

export interface EncoderValueField {
  key: string;
  label: string;
  flag: string;
  section: AdvancedSection;
  codecs: Codec[];
  /** What runs without the flag: enKode's own value, else that of preset veryslow. */
  defaultValue: (codec: Codec, tier?: "compact" | "transparent") => string;
  /** The value comes from the preset; another preset than veryslow has another one. */
  fromPreset?: boolean;
  help: string;
}

export interface EncoderToggleField {
  key: string;
  label: string;
  section: AdvancedSection;
  codecs: Codec[];
  /** The feature is off unless enableFlag is given. */
  offByDefault: boolean;
  /** Flag that disables the feature. */
  disableFlag: string;
  /** Flag that enables the feature; null means it cannot be turned on. */
  enableFlag: string | null;
  /** Label/checkbox describes the feature being enabled rather than disabled. */
  positive?: boolean;
  help: string;
}

const TUNE_X264 = {
  "aq-mode": "3",
  "aq-strength": "0.8",
  "psy-rd": "1.0:0.0",
  ipratio: "1.3",
  pbratio: "1.2",
  bframes: "8",
  ref: "4",
} as const;

const TUNE_X265 = {
  "aq-mode": "5",
  "aq-strength": "0.9",
  "psy-rd": "1.4",
  "psy-rdoq": "1.2",
  ipratio: "1.4",
  pbratio: "1.3",
  bframes: "12",
  ref: "5",
} as const;

export function defaultTune(codec: Codec, tier?: "compact" | "transparent"): Record<string, string> {
  const tune: Record<string, string> =
    codec === "x264" ? { ...TUNE_X264 } : { ...TUNE_X265 };
  if (codec === "x264" && tier === "compact") tune["aq-strength"] = "0.7";
  return tune;
}

export const TUNE_INFO: Record<
  string,
  { section: "psy" | "frame"; label: string; help: string; integer?: boolean }
> = {
  "aq-mode": {
    section: "psy",
    label: "AQ mode",
    help: "Adaptive quantization mode. Defaults: x264 3, x265 5. Change when testing how flat areas get bits.",
  },
  "aq-strength": {
    section: "psy",
    label: "AQ strength",
    help: "Adaptive quantization strength. Defaults: x264 0.8, x265 0.9. Lower for grain, higher for clean footage.",
  },
  "psy-rd": {
    section: "psy",
    label: "Psy-RD",
    help: "Psychovisual RD. Defaults: x264 1.0:0.0, x265 1.4. Raise slightly for grain or fine detail.",
  },
  "psy-rdoq": {
    section: "psy",
    label: "Psy-RDOQ (x265)",
    help: "x265 only. Default 1.2. Raise for grain if the encoder smooths it away.",
  },
  bframes: {
    section: "frame",
    label: "B-frames",
    help: "Maximum consecutive B-frames. Defaults: x264 8, x265 12. More may improve compression; slower.",
    integer: true,
  },
  ref: {
    section: "frame",
    label: "Reference frames",
    help: "Maximum reference frames. Defaults: x264 4, x265 5. Higher costs memory and speed.",
    integer: true,
  },
  ipratio: {
    section: "frame",
    label: "I/P ratio",
    help: "QP ratio between I-frames and P-frames. Defaults: 1.3 for x264, 1.4 for x265. Lower gives I-frames more bits.",
  },
  pbratio: {
    section: "frame",
    label: "P/B ratio",
    help: "QP ratio between P-frames and B-frames. Defaults: 1.2 for x264, 1.3 for x265. Lower when B-frames lose grain.",
  },
};

export const VALUE_FIELDS: EncoderValueField[] = [
  {
    key: "me",
    label: "Motion search (me)",
    flag: "--me",
    section: "analysis",
    codecs: ["x264", "x265"],
    defaultValue: (codec) => (codec === "x264" ? "umh" : "star"),
    fromPreset: true,
    help: "Motion search method. x264: dia, hex, umh, esa, tesa. x265: dia, hex, umh, star, full. Slower methods can find better matches.",
  },
  {
    key: "merange",
    label: "ME range",
    flag: "--merange",
    section: "analysis",
    codecs: ["x264", "x265"],
    defaultValue: (codec) => (codec === "x264" ? "32" : "57"),
    help: "Motion search range. Defaults: x264 32, x265 57. Higher costs speed.",
  },
  {
    key: "subme",
    label: "Sub-pixel (subme)",
    flag: "--subme",
    section: "analysis",
    codecs: ["x264", "x265"],
    defaultValue: (codec) => (codec === "x264" ? "10" : "4"),
    fromPreset: true,
    help: "Sub-pixel refinement. Preset veryslow uses 10 for x264 and 4 for x265. Lower is faster and worse.",
  },
  {
    key: "trellis",
    label: "Trellis (x264)",
    flag: "--trellis",
    section: "analysis",
    codecs: ["x264"],
    defaultValue: () => "2",
    fromPreset: true,
    help: "Trellis RD quantization. x264 only. Preset veryslow uses 2, the highest.",
  },
  {
    key: "direct",
    label: "Direct prediction (x264)",
    flag: "--direct",
    section: "analysis",
    codecs: ["x264"],
    defaultValue: () => "auto",
    fromPreset: true,
    help: "Direct motion vector prediction: spatial, temporal, or auto. x264 only. Preset veryslow uses auto.",
  },
  {
    key: "b-adapt",
    label: "B-frame adapt",
    flag: "--b-adapt",
    section: "analysis",
    codecs: ["x264", "x265"],
    defaultValue: () => "2",
    fromPreset: true,
    help: "Adaptive B-frame placement: 0 none, 1 fast, 2 full. Preset veryslow uses 2.",
  },
  {
    key: "rc-lookahead",
    label: "RC lookahead",
    flag: "--rc-lookahead",
    section: "rate",
    codecs: ["x264", "x265"],
    defaultValue: () => "60",
    help: "Lookahead frames for rate control. 60 for x264 (preset veryslow) and x265. Higher costs speed.",
  },
  {
    key: "qcomp",
    label: "qcomp",
    flag: "--qcomp",
    section: "rate",
    codecs: ["x264", "x265"],
    defaultValue: () => "0.60",
    help: "QP curve compression. Default 0.60. Lower for steadier bitrate, higher for steadier quality.",
  },
  {
    key: "vbv-maxrate",
    label: "VBV maxrate (kb/s)",
    flag: "--vbv-maxrate",
    section: "rate",
    codecs: ["x264", "x265"],
    defaultValue: (codec, tier) => {
      if (codec === "x265") return "160000";
      return tier === "compact" ? "24000" : "62500";
    },
    help: "Local VBV bitrate ceiling. Defaults: x264 62500 transparent or 24000 compact, x265 160000. Lower to cap peaks.",
  },
  {
    key: "vbv-bufsize",
    label: "VBV bufsize (kb)",
    flag: "--vbv-bufsize",
    section: "rate",
    codecs: ["x264", "x265"],
    defaultValue: (codec, tier) => {
      if (codec === "x265") return "160000";
      return tier === "compact" ? "40000" : "78125";
    },
    help: "VBV buffer size. Defaults: x264 78125 transparent or 40000 compact, x265 160000.",
  },
  {
    key: "zones",
    label: "Zones",
    flag: "--zones",
    section: "rate",
    codecs: ["x264", "x265"],
    defaultValue: () => "start,end,b=0.7/...",
    help: "Per-frame bitrate zones, for example 0,100,b=0.7/100,200,b=1.1.",
  },
  {
    key: "deblock",
    label: "Deblock",
    flag: "--deblock",
    section: "frame",
    codecs: ["x264", "x265"],
    defaultValue: () => "-3:-3",
    help: "Loop filter alpha:beta. Default -3:-3. More negative keeps more detail; higher smooths more.",
  },
  {
    key: "keyint",
    label: "Keyint",
    flag: "--keyint",
    section: "frame",
    codecs: ["x264", "x265"],
    defaultValue: () => "250",
    help: "Maximum GOP/IDR interval in frames. Default 250.",
  },
  {
    key: "min-keyint",
    label: "Min keyint",
    flag: "--min-keyint",
    section: "frame",
    codecs: ["x264", "x265"],
    defaultValue: () => "24",
    help: "Minimum GOP length in frames. Default 24.",
  },
];

export const TOGGLE_FIELDS: EncoderToggleField[] = [
  {
    key: "no-sao",
    label: "no-sao (disable SAO)",
    section: "misc",
    codecs: ["x265"],
    offByDefault: true,
    disableFlag: "--no-sao",
    enableFlag: "--sao",
    help: "SAO. Default: off. Enable to test whether smoothing helps.",
  },
  {
    key: "no-cutree",
    label: "no-cutree",
    section: "misc",
    codecs: ["x265"],
    offByDefault: true,
    disableFlag: "--no-cutree",
    enableFlag: "--cutree",
    help: "Cu-tree bit redistribution. Default: off. Enable to test it.",
  },
  {
    key: "no-rect",
    label: "no-rect",
    section: "misc",
    codecs: ["x265"],
    offByDefault: true,
    disableFlag: "--no-rect",
    enableFlag: "--rect",
    help: "Rectangular partitions. Default: off. Enable to test them.",
  },
  {
    key: "no-amp",
    label: "no-amp",
    section: "misc",
    codecs: ["x265"],
    offByDefault: true,
    disableFlag: "--no-amp",
    enableFlag: "--amp",
    help: "Asymmetric partitions. Default: off. Enable to test them.",
  },
  {
    key: "no-strong-intra-smoothing",
    label: "no-strong-intra-smoothing",
    section: "misc",
    codecs: ["x265"],
    offByDefault: true,
    disableFlag: "--no-strong-intra-smoothing",
    enableFlag: "--strong-intra-smoothing",
    help: "Strong intra smoothing. Default: off. Enable to test it.",
  },
  {
    key: "hdr10-opt",
    label: "hdr10-opt",
    section: "misc",
    codecs: ["x265"],
    offByDefault: false,
    disableFlag: "--no-hdr10-opt",
    enableFlag: "--hdr10-opt",
    positive: true,
    help: "HDR10 optimization. Default: on. Disable only for HDR tests.",
  },
  {
    key: "no-mbtree",
    label: "no-mbtree",
    section: "misc",
    codecs: ["x264"],
    offByDefault: true,
    disableFlag: "--no-mbtree",
    enableFlag: "--mbtree",
    help: "Macroblock-tree rate control. Default: off. Enable to test it.",
  },
  {
    key: "no-fast-pskip",
    label: "no-fast-pskip",
    section: "misc",
    codecs: ["x264"],
    offByDefault: true,
    disableFlag: "--no-fast-pskip",
    enableFlag: "--fast-pskip",
    help: "Early P-frame skip detection. Default: off. Enable to test it.",
  },
  {
    key: "no-dct-decimate",
    label: "no-dct-decimate",
    section: "misc",
    codecs: ["x264"],
    offByDefault: true,
    disableFlag: "--no-dct-decimate",
    enableFlag: null,
    help: "DCT coefficient decimation. Default: off. This x264 build has no enable flag.",
  },
];

const BLOCKED_FLAGS = new Set([
  "--pass",
  "--stats",
  "--output",
  "--o",
  "-o",
  "--input",
  "--qpfile",
  "--frames",
  "--seek",
]);

const WARN_FLAGS = new Set([
  "--bitrate",
  "--crf",
  "--preset",
  "--tune",
  "--profile",
  "--level-idc",
  "--output-depth",
  "--input-depth",
]);

function splitArgs(text: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current) args.push(current);
  return args;
}

function stripQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

function quoteIfNeeded(value: string): string {
  return /\s/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

export function readFlagValue(extra: string, flag: string): string {
  const tokens = splitArgs(extra);
  let value = "";
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === flag) {
      if (i + 1 < tokens.length) {
        value = stripQuotes(tokens[i + 1]);
        i += 1;
      }
    } else if (token.startsWith(`${flag}=`)) {
      value = stripQuotes(token.slice(flag.length + 1));
    }
  }
  return value;
}

export function writeFlagValue(extra: string, flag: string, value: string): string {
  const tokens = splitArgs(extra);
  const kept: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === flag) {
      if (i + 1 < tokens.length) i += 1;
      continue;
    }
    if (token.startsWith(`${flag}=`)) continue;
    kept.push(token);
  }
  const trimmed = value.trim();
  if (trimmed) kept.push(flag, quoteIfNeeded(trimmed));
  return kept.join(" ");
}

export function toggleEnabled(extra: string, spec: EncoderToggleField): boolean {
  const tokens = splitArgs(extra);
  let disabled = spec.offByDefault;
  for (const token of tokens) {
    if (token === spec.disableFlag) disabled = true;
    else if (spec.enableFlag && token === spec.enableFlag) disabled = false;
  }
  return disabled;
}

export function setToggleEnabled(
  extra: string,
  spec: EncoderToggleField,
  disabled: boolean,
): string {
  if (disabled === spec.offByDefault) {
    return splitArgs(extra)
      .filter((token) => token !== spec.disableFlag && token !== spec.enableFlag)
      .join(" ");
  }
  if (!disabled && !spec.enableFlag) return extra;
  const kept = splitArgs(extra).filter(
    (token) => token !== spec.disableFlag && token !== spec.enableFlag,
  );
  const flag = disabled ? spec.disableFlag : spec.enableFlag;
  if (flag) kept.push(flag);
  return kept.join(" ");
}

export function validateExtraFlags(extra: string): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const token of splitArgs(extra)) {
    if (!token.startsWith("-")) continue;
    const flag = token.split("=", 1)[0].toLowerCase();
    if (BLOCKED_FLAGS.has(flag)) {
      errors.push(`Flag ${flag} is not allowed in Extra flags (managed by film.py).`);
    } else if (WARN_FLAGS.has(flag) && !seen.has(flag)) {
      warnings.push(`Flag ${flag} overrides a setting of the app; make sure this is intentional.`);
    }
    seen.add(flag);
  }
  return { errors, warnings };
}
