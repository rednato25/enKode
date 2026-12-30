import type { VideoCodec } from "./videoGeometry";

/** One measured base test of a film (variants never enter the curve). */
export interface CrfPoint {
  crf: number;
  kbps: number;
  qpB: number;
  vmaf?: number;
  low5?: number;
}

/** How far the test sample is from the whole film, learned by the engine from finished encodes. */
export interface CrfCalibration {
  kcorr: number;
  qoff: number;
  /** Range of kcorr over the finished films; both equal kcorr when unknown. */
  low: number;
  high: number;
}

export interface CrfModel {
  points: CrfPoint[];
  srcKbps: number | null;
  seconds: number | null;
  calibration: CrfCalibration | null;
  /** The CRF the tests recommend; it is never applied without the user. */
  recommended: number | null;
  /** The CRF that gives ratio 1.0; null when the curve never reaches it. */
  ratioCrf: number | null;
  /** The recommendation stops at 75% of the source bitrate, so it gives fewer bits than ratio 1.0. */
  limited: boolean;
  /** One measured CRF only: the slopes are the averages of the codec. */
  averageSlope: boolean;
  curve: { crf0: number; kbps0: number; qp0: number; kbpsSlope: number; qpSlope: number };
}

export interface CrfPrediction {
  kbps: number;
  /** Video only, MiB. */
  sizeMb: number | null;
  /** Share of the source video bitrate, in percent. */
  pctOfSource: number | null;
  ratio: number;
  qpB: number;
  /** Only inside the measured range; null outside it. */
  vmaf: number | null;
  low5: number | null;
}

/** engine/quality.py CRF_SLOPE: ln(kb/s) and B QP per CRF. */
const AVERAGE_SLOPE: Record<VideoCodec, [number, number]> = {
  x265: [-0.125, 0.9],
  x264: [-0.17, 1.0],
};
const SOURCE_CAP = 0.75;

const round1 = (value: number) => Math.round(value * 10) / 10;
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

function fitCurve(points: CrfPoint[], codec: VideoCodec): CrfModel["curve"] {
  if (new Set(points.map((point) => point.crf)).size < 2) {
    const [kbpsSlope, qpSlope] = AVERAGE_SLOPE[codec];
    return { crf0: points[0].crf, kbps0: points[0].kbps, qp0: points[0].qpB, kbpsSlope, qpSlope };
  }
  const crf0 = mean(points.map((point) => point.crf));
  const logKbps = mean(points.map((point) => Math.log(point.kbps)));
  const qp0 = mean(points.map((point) => point.qpB));
  const spread = points.reduce((sum, point) => sum + (point.crf - crf0) ** 2, 0);
  const slope = (value: (point: CrfPoint) => number, center: number) =>
    points.reduce((sum, point) => sum + (point.crf - crf0) * (value(point) - center), 0) / spread;
  return {
    crf0,
    kbps0: Math.exp(logKbps),
    qp0,
    kbpsSlope: slope((point) => Math.log(point.kbps), logKbps),
    qpSlope: slope((point) => point.qpB, qp0),
  };
}

/** Kb/s and B QP of the measured curve; `calibrated` moves them from the sample to the whole film. */
export function curveAt(
  model: Pick<CrfModel, "curve" | "calibration">,
  crf: number,
  calibrated = true,
): { kbps: number; qpB: number } {
  const { crf0, kbps0, qp0, kbpsSlope, qpSlope } = model.curve;
  const calibration = calibrated ? model.calibration : null;
  return {
    kbps: (calibration?.kcorr ?? 1) * kbps0 * Math.exp(kbpsSlope * (crf - crf0)),
    qpB: qp0 + (calibration?.qoff ?? 0) + qpSlope * (crf - crf0),
  };
}

type Curve = Omit<CrfModel, "recommended" | "ratioCrf" | "limited">;

/** engine crf_for_ratio: the CRF where the film gets exactly enough bits. */
function crfForRatio(model: Curve): number | null {
  const ratioAt = (crf: number) => {
    const { kbps, qpB } = curveAt(model, crf);
    return kbps / 1000 / qpB - 1;
  };
  let low = model.curve.crf0 - 8;
  let high = model.curve.crf0 + 8;
  if (ratioAt(low) * ratioAt(high) > 0) return null;
  for (let step = 0; step < 60; step += 1) {
    const middle = (low + high) / 2;
    if (ratioAt(low) * ratioAt(middle) <= 0) high = middle;
    else low = middle;
  }
  return round1((low + high) / 2);
}

/** The lowest CRF that stays under 75% of the source bitrate. */
function crfForCap(model: Curve): number | null {
  const { srcKbps, curve } = model;
  if (!srcKbps || curve.kbpsSlope >= 0) return null;
  const start = curveAt(model, curve.crf0).kbps;
  return round1(curve.crf0 + Math.log((SOURCE_CAP * srcKbps) / start) / curve.kbpsSlope);
}

export function buildCrfModel(input: {
  points: CrfPoint[];
  codec: VideoCodec;
  srcKbps?: number | null;
  calibration?: CrfCalibration | null;
  seconds?: number | null;
  /** What the engine recommended; computed here when it is not known. */
  recommended?: number | null;
  /** ratio_crf and limited of tests/crf_points.json; undefined for tests of an older engine. */
  ratioCrf?: number | null;
  limited?: boolean;
}): CrfModel | null {
  const points = input.points
    .filter((point) => Number.isFinite(point.crf) && point.kbps > 0 && point.qpB > 0)
    .sort((left, right) => left.crf - right.crf);
  if (!points.length) return null;
  const base = {
    points,
    srcKbps: input.srcKbps && input.srcKbps > 0 ? input.srcKbps : null,
    seconds: input.seconds && input.seconds > 0 ? input.seconds : null,
    calibration: input.calibration ?? null,
    averageSlope: new Set(points.map((point) => point.crf)).size < 2,
    curve: fitCurve(points, input.codec),
  };
  const byRatio = crfForRatio(base);
  const byCap = crfForCap(base);
  // engine recommend_crf: ratio 1.0, but never above 75% of the source bitrate.
  const recommended = input.recommended ?? (byRatio === null ? null : Math.max(byRatio, byCap ?? byRatio));
  const ratioCrf = input.ratioCrf === undefined ? byRatio : input.ratioCrf;
  // A tenth is rounding, not a limit.
  const limited = input.limited ?? (byRatio !== null && byCap !== null && recommended !== null && recommended - byRatio > 0.15);
  return { ...base, recommended, ratioCrf, limited: limited && recommended !== null && ratioCrf !== null };
}

function between(points: CrfPoint[], crf: number, key: "vmaf" | "low5"): number | null {
  const known = points.flatMap((point) => {
    const value = point[key];
    return value === undefined ? [] : [{ crf: point.crf, value }];
  });
  const upper = known.findIndex((point) => point.crf >= crf - 1e-9);
  if (upper < 0) return null;
  const right = known[upper];
  if (Math.abs(right.crf - crf) < 1e-9) return right.value;
  if (upper === 0) return null;
  const left = known[upper - 1];
  return left.value + ((right.value - left.value) * (crf - left.crf)) / (right.crf - left.crf);
}

/** Video size in MiB, like Windows Explorer counts. */
export function videoSizeMb(kbps: number, seconds: number): number {
  return (kbps * 125 * seconds) / 1024 ** 2;
}

/** What the whole film should come out as at this CRF. */
export function predictCrf(model: CrfModel, crf: number): CrfPrediction {
  const { kbps, qpB } = curveAt(model, crf);
  return {
    kbps,
    qpB,
    ratio: kbps / 1000 / qpB,
    sizeMb: model.seconds ? videoSizeMb(kbps, model.seconds) : null,
    pctOfSource: model.srcKbps ? (kbps / model.srcKbps) * 100 : null,
    vmaf: between(model.points, crf, "vmaf"),
    low5: between(model.points, crf, "low5"),
  };
}

/** What a CRF 0.1 lower adds, in kb/s, on the measured curve of this film. */
export function crfStep(model: CrfModel, crf: number): number {
  return curveAt(model, crf - 0.1).kbps - curveAt(model, crf).kbps;
}

/** Kb/s range over the finished films the calibration was learned from; null when it says nothing. */
export function predictedRange(model: CrfModel, crf: number): { low: number; high: number } | null {
  const { calibration } = model;
  if (!calibration || calibration.high - calibration.low < 0.005) return null;
  const { kbps } = curveAt(model, crf, false);
  return { low: kbps * calibration.low, high: kbps * calibration.high };
}

/** A typed CRF, or null when it is not a number between 0 and 51. `15,9` works too; a list does not. */
export function parseCrf(text: string): number | null {
  const value = text.trim().replace(",", ".");
  if (!/^\d{1,2}(\.\d+|,\d)?$/.test(text.trim())) return null;
  const crf = Number(value);
  return crf <= 51 ? crf : null;
}
