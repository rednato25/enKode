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
 * the smaller film, or the usual bitrate for its QP, near the size of the source.
 */
export function limitChoice(film: Film): LimitChoice | null {
  const model = film.crfModel;
  if (isBitrateFilm(film) || !model?.limited || model.recommended === null || model.ratioCrf === null) return null;
  const small = predictCrf(model, model.recommended);
  const full = predictCrf(model, model.ratioCrf);
  const share = full.pctOfSource === null ? null : Math.round(full.pctOfSource);
  return {
    text:
      `This source does not compress well. CRF ${model.recommended} stays under 75% of the source. ` +
      `CRF ${model.ratioCrf} keeps more of the picture${share === null ? "" : `, at ${share}% of the source`}. Compare both in VSView.`,
    remux:
      share !== null && share > REMUX_PCT
        ? `At ${share}% of the source an encode saves ${share >= 100 ? "nothing" : "very little"}: keeping the remux may make more sense.`
        : null,
    options: [
      { crf: model.recommended, label: "Under 75% of the source", recommended: true, prediction: small },
      { crf: model.ratioCrf, label: "More of the picture", recommended: false, prediction: full },
    ],
  };
}
