import { describe, expect, it } from "vitest";
import { testFilm } from "../../test/testFilm";
import { actualRate } from "../batch";
import { buildCrfModel } from "../crfModel";
import { filmSettings } from "../filmSettings";

const row = (film: ReturnType<typeof testFilm>, label: string) => filmSettings(film).find((item) => item.label === label);

describe("filmSettings", () => {
  it("says what the source is, and where the crop comes from", () => {
    const film = testFilm({ video: { crop_from: "auto" } });
    expect(row(film, "Picture")?.value).toMatch(/, SDR$/);
    expect(row(film, "Picture")).toMatchObject({ why: "crop measured on the picture" });
    expect(row(film, "Picture")?.value).toContain("crop 20 top and bottom");
    expect(row(testFilm({ video: { crop_from: "L5" } }), "Picture")?.why).toContain("not measured");
  });

  it("gives the reason for the CRF and the size to expect only when the tests know them", () => {
    const film = testFilm();
    film.videoReady = false;
    film.hasFinal = false;
    film.encodeResult = undefined;
    expect(row(film, "Rate")?.why).toBeUndefined();
    film.encodeCrf = 17;
    film.rateSet = "2026-12-30 10:00:00";
    film.testsAt = "2026-12-30 09:00:00";
    film.crfModel = buildCrfModel({ codec: "x264", points: [{ crf: 16, kbps: 18000, qpB: 18.4 }, { crf: 18, kbps: 14000, qpB: 20.1 }], srcKbps: 30000, recommended: 17 } as never)!;
    expect(row(film, "Rate")?.why).toMatch(/^the starting point of the tests, about \d+% of the source$/);
    film.encodeCrf = 16.5;
    expect(row(film, "Rate")?.why).toMatch(/^your choice after the tests/);
    film.testsAt = "2026-12-30 11:00:00";
    expect(row(film, "Rate")?.why).toMatch(/^not chosen after the tests yet/);
  });
});

describe("actualRate", () => {
  it("is what came out, and nothing before that", () => {
    const film = testFilm();
    film.encodeResult = { crf: 18, bitrate: null, frames: 100, fps: 20, kbps: 18000, qpB: 18, elapsed: null } as never;
    film.sourceKbps = 36000;
    film.crfModel = undefined;
    expect(actualRate(film)).toMatchObject({ kbps: 18000, pctOfSource: 50, ratio: 1 });
    expect(actualRate({ ...film, encodeResult: undefined })).toBeNull();
  });
});
