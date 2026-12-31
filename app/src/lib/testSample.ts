import type { Film } from "../data/types";
import type { TestSample } from "./bridge";
import type { SampleRequest } from "./queue";
import { formatThousands } from "./film-mapping/format";

export const DEFAULT_SCENES = 30;
export const SCENE_FRAMES = 250;
const SIZES = [15, 30, 60, 100];

const KIND_TEXT: [RegExp, string][] = [
  [/^dark/, "the darkest"],
  [/^bright/, "the brightest"],
  [/^detail/, "the most grain and detail"],
  [/^flat/, "the flattest"],
];

/** "5 min 13 s" of the film. */
function duration(frames: number, film: Film): string {
  const { frames: total, seconds } = film.sourceInfo ?? {};
  const long = total && seconds ? Math.round((frames * seconds) / total) : Math.round(frames / 24);
  return long < 60 ? `${long} s` : `${Math.round(long / 60)} min`;
}

export interface SampleOption {
  value: string;
  label: string;
  /** undefined: what the engine does without being asked. */
  request?: SampleRequest;
}

/** The sizes to choose from. The first is the sample the film has, or the default. */
export function sampleOptions(film: Film): SampleOption[] {
  const { testSample: now } = film;
  const have = now?.asked ?? DEFAULT_SCENES;
  const length = now?.length ?? SCENE_FRAMES;
  const label = (scenes: number) => `${scenes} scenes, ${duration(scenes * length, film)}`;
  return [
    { value: "", label: label(now?.scenes ?? have) },
    ...(now?.joined ? [{ value: "again", label: `${have} scenes, cut again`, request: { scenes: have, again: true } }] : []),
    ...SIZES.filter((scenes) => scenes !== have).map((scenes) => ({
      value: String(scenes),
      label: label(scenes),
      request: { scenes },
    })),
  ];
}

/** The short form of sampleText(). */
export function sampleSize(sample: TestSample | undefined, film: Film): string {
  if (!sample) return "Measured on short scenes from the whole film.";
  return `Measured on ${sample.scenes} scenes${sample.frames ? `, ${duration(sample.frames, film)} of film` : ""}.`;
}

/** What the numbers in the table were measured on. */
export function sampleText(sample: TestSample | undefined, film: Film): string {
  if (!sample) return "Measured on short scenes from the whole film.";
  const special = KIND_TEXT.filter(([match]) => sample.kinds.some((kind) => match.test(kind))).map(([, text]) => text);
  const equal = sample.scenes - sample.kinds.length;
  const size = sample.frames ? ` (${formatThousands(sample.frames)} frames, ${duration(sample.frames, film)})` : "";
  const list = special.length > 1 ? `${special.slice(0, -1).join(", ")} and ${special[special.length - 1]}` : special[0];
  return `Measured on ${sample.scenes} scenes${size}: ${equal} spread evenly over the film${list ? `, plus ${list}` : ""}.`;
}
