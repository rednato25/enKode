import { describe, expect, it } from "vitest";
import { variantGain, variantGainText } from "../variantGain";

// L'Armée des ombres, 30 scenes: CRF 14.5, 16, 17 and 18 with the film settings.
const BASE = [
  { kbps: 13361, vmaf: 96.44 },
  { kbps: 9414, vmaf: 96.02 },
  { kbps: 7266, vmaf: 95.7 },
  { kbps: 5492, vmaf: 95.36 },
];

describe("variantGain", () => {
  it("does not take 15% more bits for a better setting", () => {
    const gain = variantGain({ kbps: 15360, vmaf: 96.59 }, BASE)!;
    expect(gain.vmaf).toBeCloseTo(-0.02, 1);
    expect(gain.verdict).toBe("equal");
    expect(variantGainText(gain)).toBe("same as the film settings at this bitrate");
  });

  it("tells better and worse in bits for the same VMAF", () => {
    const better = variantGain({ kbps: 9414, vmaf: 96.23 }, BASE)!;
    expect(better.verdict).toBe("better");
    expect(variantGainText(better)).toBe("16% fewer bits than the film settings for the same VMAF");
    const worse = variantGain({ kbps: 13361, vmaf: 96.02 }, BASE)!;
    expect(worse.verdict).toBe("worse");
    expect(worse.bits).toBeCloseTo((13361 / 9414 - 1) * 100, 5);
  });

  it("says nothing without two tests of the film settings near that bitrate", () => {
    expect(variantGain({ kbps: 13000, vmaf: 96.5 }, BASE.slice(0, 1))).toBeNull();
    expect(variantGain({ kbps: 20000, vmaf: 97 }, BASE)).toBeNull();
    expect(variantGain({ kbps: 13000, vmaf: Number.NaN }, BASE)).toBeNull();
    expect(variantGain({ kbps: 13361, vmaf: 96.5 }, [BASE[0], { kbps: 13370, vmaf: 96.45 }])).toBeNull();
    expect(variantGain({ kbps: 6000, vmaf: 100 }, [{ kbps: 5000, vmaf: 100 }, { kbps: 8000, vmaf: 100 }])).toBeNull();
  });
});
