const ENGINE_TEXT_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\breluat de la zero pe\b/gi, "restarted from zero on"],
  [/\balege dupa\b/gi, "choose from"],
  [/\bdin teste\b/gi, "from tests"],
  [/\bla\s+~/gi, "at ~"],
  [/\bcomps\b/gi, "comparisons"],
  [/\bComentariu\b/g, "Commentary"],
  [/\bcomentariu\b/g, "commentary"],
  [/\bbiti\b/gi, "bit"],
  [/\bdeja lossy\b/gi, "already lossy"],
  [/\bdeja\b/gi, "already"],
  [/\bcu downmix\b/gi, "with downmix"],
  [/\blayout nativ\b/gi, "native layout"],
  [/\bcanale\b/gi, "channels"],
  [/\bverifici cropul in vsview\b/gi, "check the crop in VSView"],
  [/\balegi crf-ul\b/gi, "choose the CRF"],
  [/\bunde esti si ce urmeaza\b/gi, "where you are and what's next"],
  [/\bmuxul le ia singur\b/gi, "mux picks them up automatically"],
  [/\bcu limba in nume\b/gi, "with the language in the name"],
  [/\bsursa e\b/gi, "source is"],
  [/\bfara dither\b/gi, "without dither"],
  [/\bcu dither\b/gi, "with dither"],
  [/\bales din testele de acolo\b/gi, "chosen from the tests there"],
  [/\brefolosite din\b/gi, "reused from"],
  [/\baudio, subtitrari si\b/gi, "audio, subtitles and"],
  [/\bbl\+el cu felbaker\b/gi, "BL+EL with felbaker"],
  [/\binjectat dupa\b/gi, "injected afterwards"],
  [/\bcel dupa care te iei\b/gi, "the one to follow"],
  [/\bpe tot filmul\b/gi, "for the full film"],
  [/\bprea putini biti\b/gi, "too few bits"],
  [/\bprea multi biti\b/gi, "too many bits"],
  [/\bdupa encode\b/gi, "after encode"],
  [/\brecomandat de teste\b/gi, "recommended by tests"],
  [/\bNU\b/g, "NO"],
  [/\bDA\b/g, "YES"],
  [/\bsubtitrari\b/gi, "subtitles"],
  [/\btaguri\b/gi, "tags"],
  [/\bverificare\b/gi, "verification"],
  [/\bmasurare\b/gi, "measurement"],
  [/\bcadre\b/gi, "frames"],
  [/\blinii\b/gi, "lines"],
  [/\bcapitole\b/gi, "chapters"],
  [/\bbiti\b/gi, "bit"],
  [/\bcropul\b/gi, "the crop"],
  [/\bverifici\b/gi, "check"],
  [/\balegi\b/gi, "choose"],
  [/\bapoi\b/gi, "then"],
  [/\bdescriere\b(?!\.)/gi, "description"],
  [/\bpiste\b/gi, "tracks"],
  [/\bloguri in\b/gi, "logs in"],
  [/\braport\b/gi, "ratio"],
  [/\bdec\b/gi, "Dec"],
];

function cleanPlanText(text: string): string {
  return text.replace(/\s*·\s*/g, ", ");
}

export function translateEngineText(text: string): string {
  let result = text;
  for (const [pattern, replacement] of ENGINE_TEXT_REPLACEMENTS) {
    result = result.replace(pattern, replacement);
  }
  return cleanPlanText(result);
}

function translatePlanFieldValue(key: string, value: string): string {
  if (key === "video") return translateEngineText(value);
  if (key === "resize") return translateEngineText(value.replace(/\s+din\s+/gi, " from "));
  if (key === "bake" || key === "qpfile") return translateEngineText(value);
  return cleanPlanText(value);
}

const FIELD_LABELS: Record<string, string> = {
  sursa: "Source",
  source: "Source",
  video: "Video",
  dv: "Dolby Vision",
  resize: "Resize",
  crop: "Crop",
  bake: "Bake",
  tier: "Tier",
  x264: "Encode",
  x265: "Encode",
  tune: "Tune",
  qpfile: "qpfile",
};

/** The settings plan.txt recorded when the film was created, by label. film.json may have changed since. */
export function planFields(text?: string | null): Map<string, string> {
  const fields = new Map<string, string>();
  for (const line of (text ?? "").split(/\r?\n/)) {
    // The head ends where the lists of tracks, steps and tests start.
    if (/^\s*(?:(?:audio|pasii|steps)\s*:\s*$|----|\[CRF)/i.test(line)) break;
    const match = /^\s*([^:]{1,30}?)\s*:\s*(.*\S)\s*$/.exec(line);
    const label = match && FIELD_LABELS[match[1].toLowerCase()];
    if (label) fields.set(label, translatePlanFieldValue(match[1].toLowerCase(), match[2].replace(/\s+\(film\.json -> .*\)$/i, "")));
  }
  return fields;
}
