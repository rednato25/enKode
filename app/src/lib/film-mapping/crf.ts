import type { EngineFilmState, FilmBundle } from "../bridge";
import { buildCrfModel, curveAt, type CrfCalibration, type CrfModel, type CrfPoint } from "../crfModel";
import type { TestData } from "../../data/types";
import type { RawFilmJson } from "./raw";

interface RawPoints {
  src_kbps?: unknown;
  points?: unknown;
  recommended?: unknown;
  /** The CRF of ratio 1.0, and whether the 75% limit moved the recommendation away from it. */
  ratio_crf?: unknown;
  limited?: unknown;
}

function parsePoints(text: string | null): RawPoints {
  try {
    const value = JSON.parse(text ?? "null") as RawPoints | null;
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

export function fpsNumber(value?: string | null): number | null {
  const [num, den = 1] = (value ?? "").split("/").map(Number);
  return num > 0 && den > 0 ? num / den : null;
}

/** Length of the film in seconds. */
export function filmSeconds(state: EngineFilmState, config: RawFilmJson): number | null {
  const fps = fpsNumber(state.info.fps ?? config.info?.fps);
  const frames = state.info.frames ?? config.info?.frames;
  return fps && frames ? frames / fps : null;
}

/** The engine prints the calibrated result, not the calibration: compare it with the measured curve. */
function calibrationFromText(text: string, base: CrfModel): CrfCalibration | null {
  const at =
    /CRF\s*([\d.]+)\s*->\s*(?:pe tot filmul|(?:for )?(?:the )?full film)\s*~?(\d+)\s*kb\/s,\s*QP B\s*~?([\d.]+)/i.exec(text);
  if (!at) return null;
  const sample = curveAt(base, Number(at[1]), false);
  const kcorr = Number(at[2]) / sample.kbps;
  if (!Number.isFinite(kcorr) || kcorr <= 0) return null;
  const range = /range over \d+ finished [^:]*:\s*~?(\d+) to ~?(\d+)\s*kb\/s/i.exec(text);
  return {
    kcorr,
    qoff: Number(at[3]) - sample.qpB,
    low: range ? Number(range[1]) / sample.kbps : kcorr,
    high: range ? Number(range[2]) / sample.kbps : kcorr,
  };
}

const cache = new Map<string, { key: string; model: CrfModel | null }>();

/** The CRF curve of a film. The same tests always give the same object, so memoised rows can compare it. */
export function crfModelFor(
  bundle: FilmBundle,
  state: EngineFilmState,
  config: RawFilmJson,
  tests: TestData | null,
): CrfModel | null {
  const codec = state.codec === "x265" ? "x265" : "x264";
  const seconds = filmSeconds(state, config);
  const key = [codec, seconds, state.source_kbps, bundle.testsCrfPointsJson, bundle.testsResultTxt].join("\n");
  const cached = cache.get(state.dir);
  if (cached?.key === key) return cached.model;

  const raw = parsePoints(bundle.testsCrfPointsJson);
  const rows = (tests?.rows ?? []).filter((row) => !row.variant && !row.stale && row.crf != null);
  const quality = (crf: number) => {
    const row = rows.find((item) => Math.abs(item.crf! - crf) < 0.001);
    const number = (value?: string) => (value && Number.isFinite(Number(value)) ? Number(value) : undefined);
    return { vmaf: number(row?.vmaf), low5: number(row?.low5) };
  };
  const points: CrfPoint[] = Array.isArray(raw.points)
    ? raw.points.flatMap((point) =>
        Array.isArray(point)
          ? [{ crf: Number(point[0]), kbps: Number(point[1]), qpB: Number(point[2]), ...quality(Number(point[0])) }]
          : [],
      )
    : rows.map((row) => ({
        crf: row.crf!,
        kbps: Number(row.kbps.replace(/\D/g, "")),
        qpB: Number(row.qpB),
        ...quality(row.crf!),
      }));
  // Tests before 0.9.5 saved a number that was up to a third too high.
  const srcKbps = state.source_kbps ?? (typeof raw.src_kbps === "number" ? raw.src_kbps : null);
  const recommended =
    typeof raw.recommended === "number" ? raw.recommended : tests?.applyCrf ? Number(tests.applyCrf) : null;
  const base = buildCrfModel({ points, codec, srcKbps, seconds });
  const calibration = base ? calibrationFromText(bundle.testsResultTxt ?? "", base) : null;
  const ratioCrf = typeof raw.ratio_crf === "number" || raw.ratio_crf === null ? raw.ratio_crf : undefined;
  const limited = typeof raw.limited === "boolean" ? raw.limited : undefined;
  const model = base
    ? buildCrfModel({ points, codec, srcKbps, seconds, calibration, recommended, ratioCrf, limited })
    : null;
  cache.set(state.dir, { key, model });
  return model;
}
