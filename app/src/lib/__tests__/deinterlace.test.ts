import { describe, expect, it } from "vitest";
import {
  THOROUGH_SCENES,
  deinterlaceArgs,
  deinterlaceChange,
  deinterlaceSummary,
  interlaceScanTime,
  parseDeinterlace,
  parseInterlaceScan,
} from "../deinterlace";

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
