import { describe, expect, it } from "vitest";
import { usualOutputs } from "../audioForm";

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

  it("always has what is chosen now, and the encoder that can do the layout", () => {
    expect(labels("TrueHD", 8, "deew", "ac4")).toEqual(["Copy source", "DD+", "AC-4", "Leave out"]);
    expect(usualOutputs({ src: "PCM", channels: 3 }, { engine: "copy", fmt: "", commentary: false })[1].engine).toBe("shim");
  });
});
