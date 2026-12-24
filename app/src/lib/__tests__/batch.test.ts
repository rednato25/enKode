import { describe, expect, it } from "vitest";
import type { Film } from "../../data/types";
import {
  batchGroups,
  batchStage,
  normalizeCrfList,
  parseFilmCheck,
  parseRate,
  predictRate,
  queuePlaceLabel,
  queuePlaces,
  rateChanged,
  rateDoubt,
  rateEditable,
  ratePair,
} from "../batch";
import { buildCrfModel } from "../crfModel";
import { estimateEncodeSeconds, formatEstimate } from "../encodeEstimate";

/** Vozvrashchenie Rassvet: measured points, sample -> film correction and the finished encode. */
const Rassvet = buildCrfModel({
  codec: "x264",
  srcKbps: 30431,
  seconds: 127609 / 24,
  calibration: { kcorr: 1.0161, qoff: -0.03, low: 1.0161, high: 1.0161 },
  points: [
    { crf: 16, kbps: 17995.19, qpB: 18.39, vmaf: 98.1, low5: 95.38 },
    { crf: 17, kbps: 15389.82, qpB: 19.43, vmaf: 97.68, low5: 94.7 },
    { crf: 18, kbps: 13015.21, qpB: 20.5, vmaf: 97.15, low5: 93.86 },
    { crf: 19, kbps: 10864.79, qpB: 21.62, vmaf: 96.5, low5: 92.83 },
  ],
});

function film(patch: Partial<Film> & { id: string }): Film {
  return {
    path: `E:\\work\\${patch.id}`,
    title: patch.id,
    year: "",
    codec: "x264",
    subtitle: "",
    status: "",
    statusTone: "neutral",
    section: "working",
    steps: [],
    badges: [],
    headerStatus: { label: "Plan", tone: "neutral" },
    defaultTab: "overview",
    encodeRc: "crf",
    encodeCrf: 18,
    hasTests: true,
    crfModel: Rassvet,
    testsAt: "2026-12-22 20:26:43",
    ...patch,
  };
}
const compact = (patch: Partial<Film> = {}) =>
  film({ id: "c", encodeRc: "2pass", encodeBitrate: 11950, encodeCrf: null, crfModel: null, ...patch });

describe("batchGroups", () => {
  const films = [
    film({ id: "Zed" }),
    film({ id: "Show.S01E02.x" }),
    film({ id: "Alpha", section: "finished" }),
    film({ id: "Show.S01E01.x" }),
    film({ id: "Demo", path: undefined }),
  ];
  const ids = (filter: "active" | "finished" | "all") =>
    batchGroups(films, filter).map((group) => group.films.map((item) => item.id));

  it("shows series first, films by name, and only films on disk", () => {
    expect(ids("active")).toEqual([["Show.S01E01.x", "Show.S01E02.x"], ["Zed"]]);
    expect(ids("finished")).toEqual([["Alpha"]]);
    expect(ids("all")).toEqual([["Show.S01E01.x", "Show.S01E02.x"], ["Alpha"], ["Zed"]]);
  });
});

describe("CRF and bitrate values", () => {
  it.each([
    ["17,5", 17.5],
    ["18", 18],
    ["52", null],
    ["", null],
    ["abc", null],
  ])("reads the CRF %j as %j", (text, value) => expect(parseRate(film({ id: "a" }), text)).toBe(value));

  it.each([
    ["11950", 11950],
    ["18", null],
    ["12.5", null],
  ])("reads the bitrate %j as %j", (text, value) => expect(parseRate(compact(), text)).toBe(value));

  it("knows a change from the same number written differently", () => {
    expect(rateChanged(film({ id: "a" }), "18.0")).toBe(false);
    expect(rateChanged(film({ id: "a" }), "17.9")).toBe(true);
    expect(rateChanged(film({ id: "a" }), "x")).toBe(true);
    expect(ratePair(film({ id: "a" }), "17,9")).toBe("crf=17.9");
    expect(ratePair(compact(), "12000")).toBe("bitrate=12000");
  });

  it("is editable until the encode starts", () => {
    expect(rateEditable(film({ id: "a" }))).toBe(true);
    expect(rateEditable(film({ id: "a", jobPhase: "test" }))).toBe(true);
    expect(rateEditable(film({ id: "a", jobPhase: "encode" }))).toBe(false);
    expect(rateEditable(film({ id: "a", videoReady: true }))).toBe(false);
    expect(rateEditable(film({ id: "a", section: "finished" }))).toBe(false);
  });
});

describe("rateDoubt", () => {
  it.each([
    ["never chosen", null, "CRF not chosen after the tests"],
    ["chosen before the tests", "2026-12-22 18:00:00", "CRF not chosen after the tests"],
    ["chosen after the tests", "2026-12-22 23:20:11", null],
  ])("%s", (_name, rateSet, doubt) => expect(rateDoubt(film({ id: "a", rateSet }))).toBe(doubt));

  it("needs tests for a CRF, not for a bitrate", () => {
    expect(rateDoubt(film({ id: "a", hasTests: false, crfModel: null, rateSet: "2026-12-22 23:20:11" }))).toBe("No tests");
    expect(rateDoubt(compact())).toBeNull();
  });
});

describe("predictRate", () => {
  it("matches the engine and the real encode of Rassvet", () => {
    // film test: "CRF 16 -> ~18394 kb/s, QP B ~18.4, ratio ~1.00"; the encode came out at 18247 kb/s.
    const at16 = predictRate(film({ id: "a" }), "16")!;
    expect(Math.abs(at16.kbps - 18394)).toBeLessThan(10);
    expect(at16.ratio).toBeCloseTo(1.0, 2);
    expect(at16.pctOfSource).toBeCloseTo(60.4, 1);
    expect([at16.vmaf, at16.low5]).toEqual([98.1, 95.38]);
    expect(at16.sizeMb! / 1024).toBeCloseTo(11.4, 1);
  });

  it("gives VMAF only inside the measured range", () => {
    expect(predictRate(film({ id: "a" }), "16.5")!.vmaf).toBeCloseTo(97.89, 2);
    expect(predictRate(film({ id: "a" }), "15.9")!.vmaf).toBeNull();
    expect(predictRate(film({ id: "a" }), "19.1")!.low5).toBeNull();
  });

  it("uses the bitrate itself for Compact and nothing without a curve", () => {
    const seconds = 6000;
    const source = { width: 1920, height: 1080, seconds };
    const tests = { bitrate: { sourceKbps: 23900, targetKbps: null, capKbps: null } } as Film["tests"];
    expect(predictRate(compact({ sourceInfo: source, tests }), "11950")).toMatchObject({
      kbps: 11950,
      pctOfSource: 50,
      ratio: null,
    });
    expect(predictRate(film({ id: "a", crfModel: null }), "18")).toBeNull();
    expect(predictRate(film({ id: "a" }), "x")).toBeNull();
  });
});

describe("batchStage", () => {
  it("asks for the CRF until one was chosen after the tests", () => {
    expect(batchStage(film({ id: "a", nextKey: "encode" }))).toEqual({ label: "Choose CRF", tone: "wait" });
    expect(batchStage(film({ id: "a", nextKey: "encode", rateSet: "2026-12-23 01:00:00" })).label).toBe("Ready");
    expect(batchStage(film({ id: "a", nextKey: "test" })).label).toBe("Not tested");
    expect(batchStage(film({ id: "a", jobPhase: "encode", status: "Encode running, 34%" })).label).toBe("Encode, 34%");
  });
});

describe("queue", () => {
  it("finds the test and encode places of each film", () => {
    const films = [film({ id: "A" }), film({ id: "B" })];
    const txt = '# note\nE:\\work\\B\nE:\\work\\A\ttest {"mode":"crf","value":"18"}\nE:\\work\\A\n';
    const places = queuePlaces(txt, films);
    expect(queuePlaceLabel(places.get("A"))).toBe("Tests #2, #3");
    expect(queuePlaceLabel(places.get("B"))).toBe("#1");
    expect(queuePlaceLabel(undefined)).toBe("");
  });

  it.each([
    ["18, 19 20", "18,19,20"],
    ["18.5;19", "18.5,19"],
    ["AUTO", "auto"],
    ["19,5", null],
    ["18,x", null],
    ["", null],
  ])("reads the test list %j as %j", (text, value) => expect(normalizeCrfList(text)).toBe(value));
});

it("splits the output of film check", () => {
  expect(parseFilmCheck("WARNING: no IMDb/TMDb tags\r\nERROR: not enough space\nfilm check: ok\n")).toEqual({
    errors: ["not enough space"],
    warnings: ["no IMDb/TMDb tags"],
  });
});

describe("estimateEncodeSeconds", () => {
  const video = { width: 1920, height: 816, preset: "veryslow", bake: false } as Film["videoConfig"];
  const sourceInfo = { width: 1920, height: 1080, frames: 127609 };
  const done = (id: string, fps: number, patch: Partial<Film> = {}) =>
    film({
      id,
      videoConfig: video,
      encodeResult: { crf: 16, bitrate: null, preset: "veryslow", frames: 100000, fps, kbps: 1, qpB: 1, elapsed: 1 },
      ...patch,
    });
  const target = film({ id: "t", videoConfig: video, sourceInfo });

  it("uses the median speed of similar encodes, by picture size", () => {
    const seconds = estimateEncodeSeconds(target, [target, done("a", 22.49), done("b", 20), done("c", 60, { codec: "x265" })])!;
    expect(seconds).toBeCloseTo(127609 / 21.245, 0);
    expect(formatEstimate(seconds)).toBe("1 h 40 min");
    const half = done("d", 40, { videoConfig: { ...video!, width: 960 } });
    expect(estimateEncodeSeconds(target, [half])).toBeCloseTo(127609 / 20, 0);
  });

  it("is unknown without a similar encode", () => {
    expect(estimateEncodeSeconds(target, [done("a", 3, { videoConfig: { ...video!, bake: true } })])).toBeNull();
    expect(estimateEncodeSeconds(film({ id: "x" }), [done("a", 20)])).toBeNull();
  });
});
