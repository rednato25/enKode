import { describe, expect, it } from "vitest";
import { buildCrfModel, curveAt, parseCrf, predictCrf, predictedRange, type CrfPoint } from "../crfModel";

/** Vozvrashchenie Rassvet, as measured. The engine printed: CRF 16 -> ~18394 kb/s, 0.1 CRF = ~307 kb/s. */
const Rassvet: CrfPoint[] = [
  { crf: 19, kbps: 10864.79, qpB: 21.62, vmaf: 96.5, low5: 92.83 },
  { crf: 16, kbps: 17995.19, qpB: 18.39, vmaf: 98.1, low5: 95.38 },
  { crf: 17, kbps: 15389.82, qpB: 19.43, vmaf: 97.68, low5: 94.7 },
  { crf: 18, kbps: 13015.21, qpB: 20.5, vmaf: 97.15, low5: 93.86 },
];
const rassvet = (extra = {}) =>
  buildCrfModel({ points: Rassvet, codec: "x264", srcKbps: 30431, seconds: 5316, ...extra })!;

describe("buildCrfModel", () => {
  it("sorts the points and needs at least one usable one", () => {
    expect(rassvet().points.map((point) => point.crf)).toEqual([16, 17, 18, 19]);
    expect(buildCrfModel({ points: [], codec: "x264" })).toBeNull();
    expect(buildCrfModel({ points: [{ crf: 18, kbps: 0, qpB: 0 }], codec: "x264" })).toBeNull();
  });

  it("recommends like the engine: ratio 1.0, capped at 75% of the source", () => {
    expect(rassvet().recommended).toBeCloseTo(15.9, 5);
    // Lucia: ratio 1.0 would need more than 75% of a 18 942 kb/s source.
    const capped = rassvet({ srcKbps: 15000 });
    expect(curveAt(capped, capped.recommended!).kbps).toBeLessThanOrEqual(15000 * 0.75 * 1.01);
  });

  it("prefers the recommendation the engine saved", () => {
    expect(rassvet({ recommended: 16 }).recommended).toBe(16);
  });

  it("uses the average slopes of the codec with a single measured CRF", () => {
    const model = buildCrfModel({ points: [Rassvet[1]], codec: "x265" })!;
    expect(model.averageSlope).toBe(true);
    expect(predictCrf(model, 17).kbps).toBeCloseTo(17995.19 * Math.exp(-0.125), 1);
    expect(predictCrf(model, 17)).toMatchObject({ sizeMb: null, pctOfSource: null });
  });
});

describe("predictCrf", () => {
  const calibration = { kcorr: 1.0165, qoff: 0, low: 0.98, high: 1.09 };

  it("matches the engine for the whole film", () => {
    const model = rassvet({ calibration });
    const at16 = predictCrf(model, 16);
    expect(Math.abs(at16.kbps - 18394)).toBeLessThan(60);
    expect(at16.ratio).toBeCloseTo(1, 1);
    expect(Math.round(at16.kbps - predictCrf(model, 16.1).kbps)).toBeCloseTo(307, -1);
    expect(at16.pctOfSource).toBeCloseTo(60.4, 0);
    expect(at16.sizeMb! / 1024).toBeCloseTo(11.4, 1);
  });

  it("interpolates VMAF only between measured CRFs", () => {
    const model = rassvet();
    expect(predictCrf(model, 16)).toMatchObject({ vmaf: 98.1, low5: 95.38 });
    expect(predictCrf(model, 16.5).vmaf).toBeCloseTo(97.89, 2);
    expect(predictCrf(model, 15.9)).toMatchObject({ vmaf: null, low5: null });
    expect(predictCrf(model, 19.1).vmaf).toBeNull();
  });

  it("gives the range over finished films only when it is known", () => {
    expect(predictedRange(rassvet(), 16)).toBeNull();
    const range = predictedRange(rassvet({ calibration }), 16)!;
    expect(range.low).toBeLessThan(18394);
    expect(range.high).toBeGreaterThan(18394);
  });
});

it.each([
  ["15.9", 15.9],
  [" 16 ", 16],
  ["15,9", 15.9],
  ["", null],
  ["52", null],
  ["16.", null],
  ["-1", null],
  ["16,17", null],
  ["abc", null],
])("parseCrf(%j)", (text, crf) => expect(parseCrf(text)).toBe(crf));
