import { describe, expect, it } from "vitest";
import {
  activeSize,
  autoTargetSize,
  matchesAutoTarget,
  sizeForHeight,
  sizeForWidth,
  targetAfterCropChange,
} from "../videoGeometry";

const source1080 = { width: 1920, height: 1080 };
const source2160 = { width: 3840, height: 2160 };

describe("video geometry", () => {
  it("computes the active area after crop", () => {
    expect(activeSize(source1080, [0, 0, 22, 22])).toEqual({ width: 1920, height: 1036 });
    expect(activeSize(source1080, [0, 0, 22, 20])).toEqual({ width: 1920, height: 1038 });
    expect(activeSize(source1080, [0, 0, 600, 600])).toBeNull();
  });

  it("halves only sources above 1080p, like film.py target_size", () => {
    expect(autoTargetSize(source1080, [0, 0, 22, 22])).toEqual({
      width: 1920,
      height: 1036,
    });
    expect(autoTargetSize(source2160, [0, 0, 42, 42])).toEqual({
      width: 1920,
      height: 1038,
    });
    expect(autoTargetSize({ width: 2048, height: 1080 }, [0, 0, 0, 0])).toEqual({ width: 1024, height: 540 });
    expect(autoTargetSize({ width: 1440, height: 1200 }, [0, 0, 0, 0])).toEqual({ width: 720, height: 600 });
  });

  it("keeps the aspect when width or height is edited", () => {
    const active = { width: 1920, height: 1036 };
    expect(sizeForWidth(active, 1280)).toEqual({ width: 1280, height: 690 });
    expect(sizeForHeight(active, 800)).toEqual({ width: 1482, height: 800 });
  });

  it("follows the crop when the target was automatic", () => {
    expect(
      targetAfterCropChange(
        source1080,
        [0, 0, 22, 20],
        [0, 0, 22, 22],
        { width: 1920, height: 1038 },
      ),
    ).toEqual({ width: 1920, height: 1036 });
  });

  it("treats a near-automatic target as automatic", () => {
    expect(
      targetAfterCropChange(
        source1080,
        [0, 0, 22, 22],
        [0, 0, 22, 20],
        { width: 1920, height: 1038 },
      ),
    ).toEqual({ width: 1920, height: 1038 });
    expect(
      matchesAutoTarget(source1080, [0, 0, 22, 22], {
        width: 1920,
        height: 1038,
      }),
    ).toBe(true);
  });

  it("preserves the scale of a custom resize when crop changes", () => {
    expect(
      targetAfterCropChange(
        source2160,
        [0, 0, 42, 42],
        [0, 0, 42, 22],
        { width: 1920, height: 1038 },
      ),
    ).toEqual({ width: 1920, height: 1048 });
  });

  it("computes an x265 automatic target after a crop change", () => {
    expect(
      targetAfterCropChange(
        source2160,
        [0, 0, 42, 42],
        [0, 0, 42, 22],
        { width: 1920, height: 1038 },
      ),
    ).toEqual({ width: 1920, height: 1048 });
  });
});
