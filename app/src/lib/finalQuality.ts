import type { BframesData, Film, FinalVmafData } from "../data/types";
import { predictCrf, videoSizeMb } from "./crfModel";
import { bframesAdvice } from "./film-mapping/progress";
import { formatKbps } from "./units";

export interface QualityWarning {
  tone: "bad" | "warn";
  text: string;
}

/** The finished x264 encode read against what the tests predicted. */
export interface FinalQualityReport {
  crf: number | null;
  targetBitrate: number | null;
  preset: string;
  actualKbps: number;
  actualSizeMb: number | null;
  actualQpB: number | null;
  actualRatio: number | null;
  predictedKbps: number | null;
  predictedSizeMb: number | null;
  predictedQpB: number | null;
  predictedRatio: number | null;
  predictedVmaf: number | null;
  predictedLow5: number | null;
  /** (actual / predicted - 1) * 100 */
  kbpsDiffPct: number | null;
  /** actual QP B - predicted QP B */
  qpDiff: number | null;
  /** actual ratio - predicted ratio */
  ratioDiff: number | null;
  bframes: BframesData | null;
  bframesAdvice?: string;
  vmaf: FinalVmafData | null;
  vmafStale: boolean;
  staleSettings: string[];
  warnings: QualityWarning[];
}

/** Below this the film clearly got fewer bits than it needs. */
const LOW_RATIO = 0.9;

/** The encode used the CRF that the tests moved up to stay under 75% of the source. */
export function usedSourceLimit(film: Film): boolean {
  const { crfModel: model, encodeResult: result } = film;
  if (!model?.limited || model.recommended === null || result?.crf == null) return false;
  // Any CRF from there up was chosen to save space, not by mistake.
  return result.crf > model.recommended - 0.05;
}

function lowRatio(film: Film, ratio: number): QualityWarning {
  const start = `Ratio ${ratio.toFixed(2)} is below ${LOW_RATIO.toFixed(2)}`;
  if (film.encodeResult?.crf == null) {
    return { tone: "warn", text: `${start}: this bitrate is low for the film. A 2-pass encode always gives the bitrate that was set.` };
  }
  if (usedSourceLimit(film)) {
    return {
      tone: "warn",
      text: `${start}. This was expected: the source does not compress well, and the CRF was chosen to stay under 75% of it.`,
    };
  }
  return { tone: "bad", text: `${start}: fewer bits than the film needs at this QP. Consider a lower CRF or a new set of tests.` };
}

export interface QualityVerdict {
  tone: "ok" | "warn" | "bad";
  text: string;
}

/** The report in one line, for the release page. */
export function qualityVerdict(report: FinalQualityReport): QualityVerdict {
  const { actualRatio: ratio, kbpsDiffPct: diff, warnings } = report;
  const parts = [
    ratio === null ? null : `Ratio ${ratio.toFixed(2)}, ${ratio >= 0.95 ? "enough bits" : ratio >= LOW_RATIO ? "slightly few bits" : "few bits"}`,
    diff === null ? null : Math.abs(diff) < 5 ? "bitrate as the tests predicted" : `bitrate ${Math.abs(diff).toFixed(0)}% ${diff > 0 ? "above" : "below"} the prediction`,
  ].filter(Boolean);
  const tone = warnings.some((item) => item.tone === "bad") ? "bad" : warnings.length ? "warn" : "ok";
  return { tone, text: parts.join(", ") || formatKbps(report.actualKbps) };
}

/**
 * No report until the encoder has finished. Predictions need the calibrated CRF curve; without it the
 * report still shows the actual numbers. The advice never changes an encoder setting.
 */
export function finalQualityReport(film: Film): FinalQualityReport | null {
  const result = film.encodeResult;
  if (!result || !result.kbps) return null;
  const predicted =
    result.crf !== null && film.crfModel ? predictCrf(film.crfModel, result.crf) : null;
  const actualKbps = result.kbps;
  const actualQpB = result.qpB ?? null;
  const actualRatio = actualQpB ? actualKbps / 1000 / actualQpB : null;
  const actualSizeMb =
    film.encode?.progress.sizeMb ??
    (film.sourceInfo?.seconds ? videoSizeMb(actualKbps, film.sourceInfo.seconds) : null);
  const kbpsDiffPct = predicted ? (actualKbps / predicted.kbps - 1) * 100 : null;
  const qpDiff = predicted && actualQpB !== null ? actualQpB - predicted.qpB : null;
  const ratioDiff = predicted && actualRatio !== null ? actualRatio - predicted.ratio : null;
  const bframes = film.bframes ?? null;
  const advice = bframesAdvice(bframes ?? undefined);
  const staleSettings = [
    ...new Set((film.tests?.rows ?? []).flatMap((row) => row.settingsChanged ?? [])),
  ];
  const vmaf = film.finalVmaf ?? null;
  const warnings: QualityWarning[] = [];
  if (staleSettings.length) {
    warnings.push({
      tone: "warn",
      text: `Tests were made with other settings than the film now (${staleSettings.join("; ")}). Rerun the tests; the old prediction may be off.`,
    });
  }
  if (actualRatio !== null && actualRatio < LOW_RATIO) warnings.push(lowRatio(film, actualRatio));
  if (qpDiff !== null && qpDiff > 0.8) {
    warnings.push({
      tone: "warn",
      text: `B-frame QP came out ${qpDiff.toFixed(2)} higher than predicted (${actualQpB!.toFixed(2)} instead of ~${predicted!.qpB.toFixed(2)}).`,
    });
  }
  if (kbpsDiffPct !== null && Math.abs(kbpsDiffPct) >= 15) {
    warnings.push({
      tone: "warn",
      text: `Bitrate came out ${Math.abs(kbpsDiffPct).toFixed(0)}% ${kbpsDiffPct > 0 ? "higher" : "lower"} than predicted (${formatKbps(actualKbps)} instead of ~${formatKbps(predicted!.kbps)}).`,
    });
  }
  return {
    crf: result.crf,
    targetBitrate: result.bitrate,
    preset: result.preset ?? "",
    actualKbps,
    actualSizeMb,
    actualQpB,
    actualRatio,
    predictedKbps: predicted?.kbps ?? null,
    predictedSizeMb: predicted?.sizeMb ?? null,
    predictedQpB: predicted?.qpB ?? null,
    predictedRatio: predicted?.ratio ?? null,
    predictedVmaf: predicted?.vmaf ?? null,
    predictedLow5: predicted?.low5 ?? null,
    kbpsDiffPct,
    qpDiff,
    ratioDiff,
    bframes,
    bframesAdvice: advice,
    vmaf,
    vmafStale: Boolean(film.finalFreshness?.vmaf_stale),
    staleSettings,
    warnings,
  };
}
