import { describe, expect, it } from "vitest";
import {
  THOROUGH_SCENES,
  deinterlaceArgs,
  deinterlaceChange,
  deinterlaceSummary,
  fieldState,
  fpsRatio,
  interlaceScanTime,
  outputVideo,
  parseDeinterlace,
  parseInterlaceScan,
} from "../deinterlace";
import { testFilm } from "../../test/testFilm";
import { qpFramesFromStarts } from "../chapters";

describe("fieldState", () => {
  const film = (fps: string, json: object = {}, height = 1080) =>
    testFilm({ info: { fps, height }, ...json }, { state: { info: { width: 1920, height, fps, frames: 1000 } } });
  const scan = (sure: boolean, recommended: object | null) => ({ interlace_scan: { text: "x", sure, recommended } });

  it.each([
    ["24000/1001", "progressive"],
    ["24/1", "progressive"],
    ["25/1", "unknown"],
    ["30000/1001", "unknown"],
    ["50/1", "progressive"],
  ])("%s without a scan is %s", (fps, state) => expect(fieldState(film(fps))).toBe(state));

  it("does not suspect UHD or HDR", () => {
    expect(fieldState(film("25/1", {}, 2160))).toBe("progressive");
    expect(fieldState({ ...film("25/1"), hasHdr: true })).toBe("progressive");
  });

  it("believes a scan and a setting before the rate", () => {
    expect(fieldState(film("25/1", scan(true, null)))).toBe("progressive");
    expect(fieldState(film("24/1", scan(false, null)))).toBe("decide");
    expect(fieldState(film("24/1", { video: { filters: { deinterlace: { method: "tivtc" } } } }))).toBe("decide");
  });
});

describe("the frame rate of the encode", () => {
  const film = (deinterlace: unknown, codec: "x264" | "x265" = "x264", bake = false) =>
    testFilm({ codec, video: { filters: { deinterlace } }, info: { fps: "30000/1001", frames: 1001 } }, { state: { codec, bake, info: { width: 1920, height: 1080, fps: "30000/1001", frames: 1001 } } });

  it.each([
    ["no deinterlacing", null, 1],
    ["TIVTC", { method: "tivtc" }, 4 / 5],
    ["TIVTC that only matches fields", { method: "tivtc", decimate: false }, 1],
    ["QTGMC", { method: "qtgmc" }, 1],
    ["QTGMC at twice the rate", { method: "qtgmc", fpsdivisor: 1 }, 2],
    ["an old method-only value", "tivtc", 4 / 5],
    ["another method", { method: "bwdif" }, 1],
  ])("%s", (_name, setting, ratio) => expect(fpsRatio(film(setting))).toBe(ratio));

  it("does not change for a baked Dolby Vision source, which exists with x265 only", () => {
    expect(fpsRatio(film({ method: "tivtc" }, "x265", true))).toBe(1);
    expect(fpsRatio(film({ method: "tivtc" }, "x264", true))).toBe(4 / 5);
  });

  it("gives the frames for the chapters: 10 minutes of telecined film is frame 14386, not 17982", () => {
    const { fps, frames } = outputVideo(film({ method: "tivtc" }));
    expect(fps).toBeCloseTo(24000 / 1001, 9);
    expect(frames).toBe(800);
    expect(qpFramesFromStarts([0, 600e9], fps!)).toEqual([0, 14386]);
  });
});

describe("saved deinterlace settings", () => {
  it("reads old method-only values and the current QTGMC/TIVTC objects", () => {
    expect(parseDeinterlace("qtgmc")).toEqual({ method: "qtgmc", tff: true });
    expect(parseDeinterlace({ method: "qtgmc", tff: false, preset: "Fast", fpsdivisor: 1 })).toEqual({
      method: "qtgmc", tff: false, preset: "Fast", fpsdivisor: 1,
    });
    expect(parseDeinterlace({ method: "tivtc", decimate: false })).toEqual({
      method: "tivtc", tff: true, decimate: false,
    });
    expect(parseDeinterlace(null)).toBeNull();
    expect(parseDeinterlace({})).toBeNull();
  });

  it("reads the saved recommendation and fills the engine defaults in its description", () => {
    const scan = parseInterlaceScan({
      at: "2026-12-28T10:00:00Z", text: "interlaced video, top field first",
      sure: false, recommended: { method: "qtgmc", tff: true }, scenes: 120,
    });
    expect(scan?.recommended).toEqual({ method: "qtgmc", tff: true });
    expect(scan?.scenes).toBe(120);
    expect(deinterlaceSummary(scan?.recommended)).toBe("QTGMC · TFF · Slower · FPSDivisor 2");
    expect(deinterlaceSummary({ method: "tivtc", tff: false })).toBe("TIVTC · BFF · decimate");
    expect(deinterlaceSummary({ method: "tivtc", tff: true, decimate: false })).toBe("TIVTC · TFF · no decimation");
    expect(deinterlaceSummary(null)).toBe("None");
    expect(parseInterlaceScan({ text: "no recommendation", sure: true, recommended: null })).toEqual({
      text: "no recommendation", sure: true, recommended: null,
    });
    expect(parseInterlaceScan({})).toBeNull();
  });

  it("keeps the two decisions explicit: apply, remove or leave it alone", () => {
    const qtgmc = { method: "qtgmc", tff: true } as const;
    const scan = { text: "v", sure: true, recommended: qtgmc };
    expect(deinterlaceChange(scan, null)).toBe("apply");
    expect(deinterlaceChange(scan, { method: "qtgmc", tff: true })).toBe("same");
    expect(deinterlaceChange(scan, { method: "tivtc", tff: true })).toBe("apply");
    const progressive = { text: "progressive", sure: true, recommended: null };
    expect(deinterlaceChange(progressive, qtgmc)).toBe("remove");
    expect(deinterlaceChange(progressive, null)).toBe("same");
    expect(deinterlaceChange({ ...progressive, sure: false }, qtgmc)).toBe("none");
    expect(deinterlaceChange(null, qtgmc)).toBe("none");
  });

  it("uses the engine scan resp. apply command and shows invalid times as empty", () => {
    expect(deinterlaceArgs("E:\\work\\Film", "analyze")).toEqual(["deinterlace", "--scan", "--dir", "E:\\work\\Film"]);
    expect(deinterlaceArgs("E:\\work\\Film", "apply")).toEqual(["deinterlace", "--apply-saved", "--dir", "E:\\work\\Film"]);
    expect(deinterlaceArgs("E:\\work\\Film", "thorough")).toEqual([
      "deinterlace", "--scan", "--scenes", String(THOROUGH_SCENES), "--dir", "E:\\work\\Film",
    ]);
    expect(interlaceScanTime({ text: "", sure: true, recommended: null })).toBe("");
    expect(interlaceScanTime({ text: "", sure: true, recommended: null, at: "not a date" })).toBe("");
    expect(interlaceScanTime({ text: "", sure: true, recommended: null, at: "2026-12-28T10:00:00Z" })).not.toBe("");
  });
});
