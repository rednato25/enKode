export type MainStereoEngine = "flac" | "dee" | "copy";
export type MainSurroundEngine = "dee" | "flac" | "copy";
export type ObjectAudioMode = "atmos" | "standard";

export interface AudioDefaultsTier {
  main_7_1: number;
  main_3_0_6_1: number;
  main_1_0_2_0: number;
}

export interface AudioDefaultsValues {
  schema: 1;
  tiers: {
    compact: AudioDefaultsTier;
    transparent: AudioDefaultsTier;
  };
  main_stereo_engine: MainStereoEngine;
  main_surround_engine: MainSurroundEngine;
  object_audio: ObjectAudioMode;
  commentary_aac: number;
}

export interface AudioDefaultsPayload extends AudioDefaultsValues {
  path: string;
  source: "defaults" | "file";
}

export interface AudioDefaultsForm {
  compact71: string;
  compactSurround: string;
  compactStereo: string;
  transparent71: string;
  transparentSurround: string;
  transparentStereo: string;
  commentaryAac: string;
  mainStereo: string;
  mainSurround: string;
  objectAudio: string;
}

export const AUDIO_DEFAULT_LIMITS = {
  main_7_1: [32, 1536],
  main_3_0_6_1: [32, 1536],
  main_1_0_2_0: [32, 1536],
  commentary_aac: [32, 512],
} as const;

export const AUDIO_STEREO_ENGINES: readonly MainStereoEngine[] = ["flac", "dee", "copy"];
export const AUDIO_SURROUND_ENGINES: readonly MainSurroundEngine[] = ["dee", "flac", "copy"];
export const AUDIO_OBJECT_MODES: readonly ObjectAudioMode[] = ["atmos", "standard"];

export function formFromAudioDefaults(payload: AudioDefaultsValues): AudioDefaultsForm {
  return {
    compact71: String(payload.tiers.compact.main_7_1),
    compactSurround: String(payload.tiers.compact.main_3_0_6_1),
    compactStereo: String(payload.tiers.compact.main_1_0_2_0),
    transparent71: String(payload.tiers.transparent.main_7_1),
    transparentSurround: String(payload.tiers.transparent.main_3_0_6_1),
    transparentStereo: String(payload.tiers.transparent.main_1_0_2_0),
    commentaryAac: String(payload.commentary_aac),
    mainStereo: payload.main_stereo_engine,
    mainSurround: payload.main_surround_engine,
    objectAudio: payload.object_audio,
  };
}

function parseBitrate(value: string, label: string, limits: readonly [number, number]): number | string {
  const number = Number(value);
  if (!Number.isInteger(number)) {
    return `${label} must be a whole number.`;
  }
  if (number < limits[0] || number > limits[1]) {
    return `${label} must be from ${limits[0]} to ${limits[1]}.`;
  }
  return number;
}

export function valuesFromAudioDefaultsForm(
  form: AudioDefaultsForm,
): { values: AudioDefaultsValues; error: null } | { values: null; error: string } {
  const parsed = [
    ["Compact 7.1", form.compact71, AUDIO_DEFAULT_LIMITS.main_7_1],
    ["Compact 3.0 to 6.1", form.compactSurround, AUDIO_DEFAULT_LIMITS.main_3_0_6_1],
    ["Compact 1.0 to 2.0 DEE", form.compactStereo, AUDIO_DEFAULT_LIMITS.main_1_0_2_0],
    ["Transparent 7.1", form.transparent71, AUDIO_DEFAULT_LIMITS.main_7_1],
    ["Transparent 3.0 to 6.1", form.transparentSurround, AUDIO_DEFAULT_LIMITS.main_3_0_6_1],
    ["Transparent 1.0 to 2.0 DEE", form.transparentStereo, AUDIO_DEFAULT_LIMITS.main_1_0_2_0],
    ["Stereo commentary AAC", form.commentaryAac, AUDIO_DEFAULT_LIMITS.commentary_aac],
  ] as const;
  const numbers: number[] = [];
  for (const [label, value, limits] of parsed) {
    const result = parseBitrate(value, label, limits);
    if (typeof result === "string") return { values: null, error: result };
    numbers.push(result);
  }
  if (!AUDIO_STEREO_ENGINES.includes(form.mainStereo as MainStereoEngine)) {
    return { values: null, error: "Choose a valid 1.0/2.0 main-audio conversion." };
  }
  if (!AUDIO_SURROUND_ENGINES.includes(form.mainSurround as MainSurroundEngine)) {
    return { values: null, error: "Choose a valid 3.0-7.1 main-audio conversion." };
  }
  if (!AUDIO_OBJECT_MODES.includes(form.objectAudio as ObjectAudioMode)) {
    return { values: null, error: "Choose a valid Atmos/DTS:X option." };
  }
  return {
    values: {
      schema: 1,
      tiers: {
        compact: {
          main_7_1: numbers[0],
          main_3_0_6_1: numbers[1],
          main_1_0_2_0: numbers[2],
        },
        transparent: {
          main_7_1: numbers[3],
          main_3_0_6_1: numbers[4],
          main_1_0_2_0: numbers[5],
        },
      },
      main_stereo_engine: form.mainStereo as MainStereoEngine,
      main_surround_engine: form.mainSurround as MainSurroundEngine,
      object_audio: form.objectAudio as ObjectAudioMode,
      commentary_aac: numbers[6],
    },
    error: null,
  };
}

export function sameAudioDefaults(a: AudioDefaultsValues, b: AudioDefaultsValues): boolean {
  return (
    a.schema === b.schema &&
    a.main_stereo_engine === b.main_stereo_engine &&
    a.main_surround_engine === b.main_surround_engine &&
    a.object_audio === b.object_audio &&
    a.commentary_aac === b.commentary_aac &&
    a.tiers.compact.main_7_1 === b.tiers.compact.main_7_1 &&
    a.tiers.compact.main_3_0_6_1 === b.tiers.compact.main_3_0_6_1 &&
    a.tiers.compact.main_1_0_2_0 === b.tiers.compact.main_1_0_2_0 &&
    a.tiers.transparent.main_7_1 === b.tiers.transparent.main_7_1 &&
    a.tiers.transparent.main_3_0_6_1 === b.tiers.transparent.main_3_0_6_1 &&
    a.tiers.transparent.main_1_0_2_0 === b.tiers.transparent.main_1_0_2_0
  );
}
