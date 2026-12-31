import {
  TOGGLE_FIELDS,
  TUNE_INFO,
  VALUE_FIELDS,
  defaultTune,
  readFlagValue,
  toggleEnabled,
  validateExtraFlags,
  type Codec,
} from "./encoderOptions";

export type VariantTier = "compact" | "transparent";

export interface VariantSuggestion {
  id: string;
  kind: "tune" | "flag" | "toggle";
  key: string;
  label: string;
  group: string;
  snippet: string;
  currentNote: string;
  help: string;
}

export interface VariantChange {
  kind: "tune" | "extra";
  key: string;
  label: string;
  value: string;
  before?: string;
}

export interface VariantDescription {
  changes: VariantChange[];
  errors: string[];
  warnings: string[];
}

const TOGGLE_FEATURE_NAMES: Record<string, string> = {
  "no-sao": "SAO",
  "no-cutree": "cu-tree",
  "no-rect": "rect",
  "no-amp": "amp",
  "no-strong-intra-smoothing": "strong intra smoothing",
  "hdr10-opt": "hdr10-opt",
  "no-mbtree": "mbtree",
  "no-fast-pskip": "fast P-skip",
  "no-dct-decimate": "DCT decimation",
};

export function normalizeVariantName(value: string): string {
  return value
    .trim()
    .replace(/[^A-Za-z0-9.-]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function buildVariantSpec(name: string, settings: string): string | null {
  const normalizedName = normalizeVariantName(name);
  if (!normalizedName) return null;
  const cleanSettings = settings.trim();
  if (!cleanSettings) return normalizedName;
  const items = cleanSettings
    .split(";")
    .map((item) => item.trim())
    .filter(Boolean);
  if (!items.length || items.some((item) => !item.includes("="))) return null;
  return `${normalizedName}:${items.join(";")}`;
}

const SHORT: Record<string, string> = { "aq-strength": "aq", "aq-mode": "aqm", "psy-rd": "psy", "psy-rdoq": "rdoq", ipratio: "ip", pbratio: "pb", bframes: "bf" };

/** "aq-strength=0.85; psy-rd=1.1:0.0" -> "aq0.85-psy1.1": nobody has to think of a name. */
export function variantName(settings: string): string {
  const parts = settings.split(";").flatMap((item) => {
    const at = item.indexOf("=");
    if (at < 0) return [];
    const key = item.slice(0, at).trim();
    const value = item.slice(at + 1).trim();
    return [key === "extra" ? value.replace(/^-+/, "") : `${SHORT[key] ?? key}${value.replace(/:0(?:\.0+)?$/, "")}`];
  });
  return normalizeVariantName(parts.join("-").replace(/\s+-*/g, "-").replace(/:/g, ".")).slice(0, 48);
}

/** Settings that can be changed in a test variant, annotated with what the film uses now. */
export function variantSuggestions(
  codec: Codec,
  tier: VariantTier | undefined,
  tune: Record<string, string | number> | undefined,
  extra: string | undefined,
): VariantSuggestion[] {
  const defaults = defaultTune(codec, tier);
  const currentTune = { ...defaults, ...(tune ?? {}) };
  const currentExtra = extra ?? "";
  const suggestions: VariantSuggestion[] = [];

  for (const [key, info] of Object.entries(TUNE_INFO)) {
    if (!(key in defaults)) continue;
    const current = String(currentTune[key] ?? defaults[key] ?? "");
    suggestions.push({
      id: `tune:${key}`,
      kind: "tune",
      key,
      label: info.label,
      group: "Tune",
      snippet: `${key}=${current}`,
      currentNote: `now ${current}`,
      help: info.help,
    });
  }

  for (const field of VALUE_FIELDS.filter((item) => item.codecs.includes(codec))) {
    const current = readFlagValue(currentExtra, field.flag);
    const fallback = field.defaultValue(codec, tier);
    const value = current || fallback;
    suggestions.push({
      id: `flag:${field.key}`,
      kind: "flag",
      key: field.key,
      label: field.label,
      group: "Extra flag",
      snippet: `extra=${field.flag} ${value}`,
      currentNote: current ? `now ${current}` : `unset · default ${fallback}`,
      help: field.help,
    });
  }

  for (const field of TOGGLE_FIELDS.filter((item) => item.codecs.includes(codec))) {
    const disabled = toggleEnabled(currentExtra, field);
    const flip = disabled ? field.enableFlag : field.disableFlag;
    if (!flip) continue;
    const name = TOGGLE_FEATURE_NAMES[field.key] ?? flip.replace(/^--/, "");
    suggestions.push({
      id: `toggle:${field.key}`,
      kind: "toggle",
      key: field.key,
      label: `${disabled ? "Enable" : "Disable"} ${name}`,
      group: "Toggle",
      snippet: `extra=${flip}`,
      currentNote: disabled ? "off in the film config" : "on in the film config",
      help: field.help,
    });
  }

  return suggestions;
}

export function filterVariantSuggestions(
  suggestions: VariantSuggestion[],
  query: string,
): VariantSuggestion[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return suggestions;
  return suggestions.filter((item) => {
    const haystack =
      `${item.label} ${item.key} ${item.group} ${item.snippet} ${item.currentNote} ${item.help}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/** Append a suggestion to the settings draft; a tune key replaces its previous value. */
export function addVariantSuggestion(settings: string, suggestion: VariantSuggestion): string {
  const trimmed = settings.trim();
  const snippetKey = suggestion.snippet.split("=", 1)[0].trim();
  const existing = trimmed
    .split(";")
    .map((item) => item.trim())
    .filter(Boolean);
  if (snippetKey !== "extra") {
    const rest = existing.filter((item) => item.split("=", 1)[0].trim() !== snippetKey);
    return [...rest, suggestion.snippet].join("; ");
  }
  if (existing.includes(suggestion.snippet)) return trimmed;
  return [...existing, suggestion.snippet].join("; ");
}

/** Human-readable validation and Before → After summary for the raw settings syntax. */
export function describeVariantSettings(
  settings: string,
  codec: Codec,
  tier: VariantTier | undefined,
  tune: Record<string, string | number> | undefined,
): VariantDescription {
  const defaults = defaultTune(codec, tier);
  const allowed = Object.keys(defaults);
  const changes: VariantChange[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const currentTune = { ...defaults, ...(tune ?? {}) };

  for (const raw of settings.split(";")) {
    const item = raw.trim();
    if (!item) continue;
    const equals = item.indexOf("=");
    if (equals < 1) {
      errors.push(`“${item}” has no key=value form. Example: aq-strength=0.85.`);
      continue;
    }
    const key = item.slice(0, equals).trim();
    const value = item.slice(equals + 1).trim();
    if (key === "extra") {
      if (!value) {
        errors.push("extra= needs flags, for example extra=--deblock -4:-4.");
        continue;
      }
      const checked = validateExtraFlags(value);
      errors.push(...checked.errors);
      warnings.push(...checked.warnings);
      changes.push({ kind: "extra", key: "extra", label: "Extra flags", value });
      continue;
    }
    if (!allowed.includes(key)) {
      errors.push(
        `Unknown tune setting “${key}” for ${codec}. Use ${allowed.join(", ")}, or extra=--flag value.`,
      );
      continue;
    }
    if (!value) {
      errors.push(`${key} needs a value.`);
      continue;
    }
    const current = String(currentTune[key] ?? defaults[key] ?? "");
    if (Number.isFinite(Number(defaults[key])) && !Number.isFinite(Number(value))) {
      errors.push(`${key} needs a numeric value.`);
      continue;
    }
    if (TUNE_INFO[key]?.integer && !/^-?\d+$/.test(value)) {
      errors.push(`${key} must be an integer.`);
      continue;
    }
    changes.push({
      kind: "tune",
      key,
      label: TUNE_INFO[key]?.label ?? key,
      value,
      before: current,
    });
  }

  return { changes, errors, warnings };
}
