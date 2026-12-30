import { runFilmJson } from "./bridge";
import type { Codec } from "./encoderOptions";
import { TUNE_KEYS } from "./videoForm";

type Values = Record<string, string | number>;

/** `film encoder-defaults --json`. */
export type EncoderDefaults = Record<Codec, { values: Values; built_in: Values }>;
export type EncoderDefaultsForm = Record<Codec, Record<string, string>>;

export const CODECS: readonly Codec[] = ["x264", "x265"];

export const loadEncoderDefaults = (python: string, filmPy: string) =>
  runFilmJson<EncoderDefaults>(python, filmPy, ["encoder-defaults", "--json"]);

export const saveEncoderDefaults = (python: string, filmPy: string, form: EncoderDefaultsForm) =>
  runFilmJson<EncoderDefaults>(python, filmPy, ["encoder-defaults", "--json", "--set-json", JSON.stringify(form)]);

const texts = (values: Values) =>
  Object.fromEntries(TUNE_KEYS.filter((key) => key in values).map((key) => [key, String(values[key])]));

export const encoderForm = (data: EncoderDefaults, from: "values" | "built_in" = "values"): EncoderDefaultsForm => ({
  x264: texts(data.x264[from]),
  x265: texts(data.x265[from]),
});

export const sameForm = (a: EncoderDefaultsForm, b: EncoderDefaultsForm) =>
  CODECS.every((codec) => Object.keys(b[codec]).every((key) => a[codec][key].trim() === b[codec][key]));
