import { describe, expect, it } from "vitest";
import { suggestedBitrate, usualOutputs } from "../audioForm";

const labels = (src: string, channels: number, engine = "copy", fmt = "", commentary = false) =>
  usualOutputs({ src, channels }, { engine, fmt, commentary }).map((item) => item.label);

describe("the outputs offered for a track", () => {
  it.each([
    ["TrueHD", 8, ["Copy source", "DD+", "Leave out"]],
    ["TrueHD Atmos", 8, ["Copy source", "DD+ Atmos", "DD+", "Leave out"]],
    ["DTS-HD MA", 2, ["Copy source", "FLAC", "DD+", "Leave out"]],
    ["DTS-HD MA", 4, ["Copy source", "DD+", "Leave out"]],
    ["DD", 6, ["Copy source", "Leave out"]],
    ["DTS", 6, ["Copy source", "Leave out"]],
  ])("%s with %i channels", (src, channels, expected) => {
    expect(labels(src, channels)).toEqual(expected);
  });

  it("offers AAC for a commentary", () => {
    expect(labels("DTS-HD MA", 2, "deew", "aac", true)).toEqual(["Copy source", "AAC", "DD+", "Leave out"]);
  });

  it("offers no AAC for a mono commentary, no FLAC for DTS-HD HR and 5.1 for 6.1", () => {
    expect(labels("LPCM", 1, "deew", "ddp", true)).toEqual(["Copy source", "DD+", "Leave out"]);
    expect(labels("DTS-HD HR", 2)).toEqual(["Copy source", "DD+", "Leave out"]);
    expect(usualOutputs({ src: "DTS-HD MA", channels: 7 }, { engine: "copy", fmt: "", commentary: false })[1].engine).toBe("deew");
  });

  it.each([
    ["LPCM", 1, true, "ddp", 192], ["LPCM", 2, true, "aac", 160], ["LPCM", 2, true, "ddp", 256], ["DTS-HD HR", 2, false, "ddp", 256],
    ["DTS-HD MA", 3, false, "ddp", 320], ["DTS-HD MA", 4, false, "ddp", 448], ["DTS-HD MA", 6, false, "ddp", 1024],
    ["DTS-HD MA", 7, false, "ddp", 1024], ["TrueHD Atmos", 8, false, "ddp-atmos", 1536],
  ])("proposes the rate of the trackers: %s with %i channels, commentary %s, %s", (src, channels, commentary, fmt, rate) => {
    expect(suggestedBitrate({ src, channels, commentary }, fmt, "transparent")).toBe(rate);
  });

  it("always has what is chosen now, and the encoder that can do the layout", () => {
    expect(labels("TrueHD", 8, "deew", "ac4")).toEqual(["Copy source", "DD+", "AC-4", "Leave out"]);
    expect(usualOutputs({ src: "PCM", channels: 3 }, { engine: "copy", fmt: "", commentary: false })[1].engine).toBe("shim");
  });
});
