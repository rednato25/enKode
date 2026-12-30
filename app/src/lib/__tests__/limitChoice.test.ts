import { describe, expect, it } from "vitest";
import type { Film } from "../../data/types";
import { testFilm } from "../../test/testFilm";
import { buildCrfModel, type CrfPoint } from "../crfModel";
import { finalQualityReport, qualityVerdict } from "../finalQuality";
import { limitChoice } from "../limitChoice";

const point = ([crf, kbps, qpB, vmaf]: number[]): CrfPoint => ({ crf, kbps, qpB, vmaf });
const calibration = (kcorr: number, qoff: number) => ({ kcorr, qoff, low: kcorr, high: kcorr });

/** A grainy film: the source has 23 942 kb/s and ratio 1.0 would need more than that. */
const GRAINY = {
  codec: "x264" as const,
  points: [[18, 27308.55, 21.68, 93.65], [19, 25076.68, 22.73, 93.08], [20, 22833.02, 23.73, 92.36], [22.5, 16972.86, 26.11, 89.69]].map(point),
  srcKbps: 23942,
  seconds: 130394 / (24000 / 1001),
  calibration: calibration(0.9917, -0.22),
  recommended: 22,
};
const film = (input: object = {}): Film => ({ ...testFilm(), crfModel: buildCrfModel({ ...GRAINY, ...input }) });

describe("limitChoice", () => {
  it("says what the 75% limit costs, with both CRFs and their numbers", () => {
    const choice = limitChoice(film())!;
    expect(choice.text).toBe(
      "This source does not compress well. CRF 22 stays under 75% of the source, but gives too few bits (ratio 0.71). CRF 19.6 gives enough bits, at 97% of the source.",
    );
    expect(choice.remux).toContain("keeping the remux may make more sense");
    const [small, full] = choice.options;
    expect(small).toMatchObject({ crf: 22, recommended: true });
    expect(Math.round(small.prediction.pctOfSource!)).toBe(75);
    expect(small.prediction.vmaf).toBeCloseTo(90.2, 1);
    expect(full).toMatchObject({ crf: 19.6, recommended: false });
    expect(full.prediction.ratio).toBeCloseTo(1, 1);
    expect(full.prediction.sizeMb).toBeGreaterThan(small.prediction.sizeMb!);
  });

  it("takes ratio_crf and limited of the engine when they are there", () => {
    expect(limitChoice(film({ ratioCrf: 19.6, limited: true }))!.options[1].crf).toBe(19.6);
    expect(limitChoice(film({ ratioCrf: 19.6, limited: false }))).toBeNull();
    expect(limitChoice(film({ ratioCrf: null, limited: true }))).toBeNull();
  });

  it("leaves out the remux when the better encode still saves a lot", () => {
    const choice = limitChoice(film({ srcKbps: 30000, recommended: 20.3 }))!;
    expect(choice.remux).toBeNull();
    expect(choice.text).toContain("slightly fewer bits than the film needs");
  });

  it("is silent when the limit did not move the recommendation, and for 2-pass", () => {
    expect(limitChoice(film({ srcKbps: 60000, recommended: null }))).toBeNull();
    expect(limitChoice(film({ srcKbps: null, recommended: null }))).toBeNull();
    expect(limitChoice({ ...film(), encodeRc: "2pass" })).toBeNull();
  });
});

describe("advice for a finished encode with few bits", () => {
  const encoded = (crf: number | null, input = {}): Film => ({
    ...film(input),
    encodeResult: { crf, bitrate: crf === null ? 17000 : null, frames: 130394, fps: 20, kbps: 17900, qpB: 25.4, elapsed: null },
  });
  const texts = (value: Film) => finalQualityReport(value)!.warnings.map((warning) => warning.text).join(" ");

  it("does not blame a CRF that comes from the 75% limit", () => {
    expect(texts(encoded(22))).toContain("chosen to stay under 75%");
    expect(texts(encoded(22))).not.toContain("lower CRF");
  });

  it("does not speak of CRF after 2 passes", () => {
    expect(texts(encoded(null))).toContain("Ratio 0.70 is below 0.90");
    expect(texts(encoded(null))).not.toMatch(/lower CRF/);
  });

  it("still advises a lower CRF when that was the user's own choice", () => {
    expect(texts(encoded(22, { srcKbps: 60000, recommended: 19.7 }))).toContain("Consider a lower CRF");
  });

  it("sums the report up in one line", () => {
    const good = encoded(19.7);
    good.encodeResult = { ...good.encodeResult!, kbps: 23200, qpB: 23.2 };
    expect(qualityVerdict(finalQualityReport(good)!)).toEqual({ tone: "ok", text: "Ratio 1.00, enough bits, bitrate as the tests predicted" });
    expect(qualityVerdict(finalQualityReport(encoded(22))!)).toMatchObject({ tone: "warn" });
  });
});
