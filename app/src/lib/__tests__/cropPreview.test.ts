import { describe, expect, it } from "vitest";
import { cropPreviewArgs, sourceViewArgs } from "../cropPreview";

describe("crop preview args", () => {
  it("opens the uncropped source with film.py cropview", () => {
    expect(sourceViewArgs("D:\\films\\_work\\Film")).toEqual([
      "cropview",
      "--dir",
      "D:\\films\\_work\\Film",
      "--source",
    ]);
  });

  it("passes draft crop, size and resize without saving them", () => {
    expect(cropPreviewArgs("D:\\films\\_work\\Film", [2, 0, 22, 22], 1918, 1036, "Spline36")).toEqual([
      "cropview",
      "--dir",
      "D:\\films\\_work\\Film",
      "--crop",
      "2,0,22,22",
      "--width",
      "1918",
      "--height",
      "1036",
      "--resize",
      "Spline36",
    ]);
  });
});
