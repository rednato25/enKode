import type { Film } from "../data/types";
import { isBitrateFilm } from "./batch";
import { predictCrf, type CrfPrediction } from "./crfModel";

export interface LimitOption {
  crf: number;
  label: string;
  recommended: boolean;
  prediction: CrfPrediction;
}

export interface LimitChoice {
  /** What the source does to the recommendation, with both CRFs. */
  text: string;
  /** Said when the full-quality encode would be about as large as the source. */
  remux: string | null;
  options: [LimitOption, LimitOption];
}

/** From this share of the source bitrate on, an encode saves next to nothing. */
const REMUX_PCT = 90;

/**
 * The two CRFs to choose from when the 75% limit moved the recommendation:
 * a smaller film with too few bits, or enough bits near the size of the source.
 */
export function limitChoice(film: Film): LimitChoice | null {
  const model = film.crfModel;
  if (isBitrateFilm(film) || !model?.limited || model.recommended === null || model.ratioCrf === null) return null;
  const small = predictCrf(model, model.recommended);
  const full = predictCrf(model, model.ratioCrf);
  const share = full.pctOfSource === null ? null : Math.round(full.pctOfSource);
  const few = small.ratio < 0.9 ? "too few bits" : "slightly fewer bits than the film needs";
  return {
    text:
      `This source does not compress well. CRF ${model.recommended} stays under 75% of the source, but gives ${few} (ratio ${small.ratio.toFixed(2)}). ` +
      `CRF ${model.ratioCrf} gives enough bits${share === null ? "" : `, at ${share}% of the source`}.`,
    remux:
      share !== null && share > REMUX_PCT
        ? `At ${share}% of the source an encode saves ${share >= 100 ? "nothing" : "very little"}: keeping the remux may make more sense.`
        : null,
    options: [
      { crf: model.recommended, label: "Under 75% of the source", recommended: true, prediction: small },
      { crf: model.ratioCrf, label: "Enough bits", recommended: false, prediction: full },
    ],
  };
}
