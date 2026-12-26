import { describe, expect, it } from "vitest";
import { bframesAdvice, bframesHint, parseBframes } from "../film-mapping/progress";

const histogram = (last: string, values: number) =>
  `x264 [INFO]: consecutive B-frames: ${Array.from({ length: values }, () => "0.0%").join(" ")} ${last}`;

describe("bframesHint", () => {
  it("suggests raising B-frames for Punishment Park's histogram", () => {
    const tail = [
      "x264 [INFO]: frame B:105357 Avg QP:20.87  size:103611",
      "x264 [INFO]: consecutive B-frames:  1.0%  2.2%  6.0% 14.7% 13.2% 37.0%  8.0%  8.8%  9.0%",
      "encoded 131456 frames, 20.33 fps, 20682.12 kb/s, duration 1:47:46.28",
    ].join("\n");
    expect(bframesHint(tail)).toBe("B-frames 8: 9.0% reached the limit — try 10–12");
  });

  it("says nothing when the last bucket is 5% or less", () => {
    expect(bframesHint(histogram("5.0%", 8))).toBeUndefined();
    expect(bframesHint(histogram("4.0%", 8))).toBeUndefined();
    expect(bframesHint("x264 [INFO]: consecutive B-frames:  1.0%  95.0%  4.0%")).toBeUndefined();
  });

  it("ignores logs without a usable histogram", () => {
    expect(bframesHint(null)).toBeUndefined();
    expect(bframesHint("x264 [INFO]: frame B:100 Avg QP:20.00 size:100000")).toBeUndefined();
    expect(bframesHint("x264 [INFO]: consecutive B-frames: 1.0% 2.0% junk")).toBeUndefined();
    expect(bframesHint("x264 [INFO]: consecutive B-frames: 9.0%")).toBeUndefined();
  });

  it("stops at x264's maximum of 16 B-frames", () => {
    expect(bframesHint(histogram("6.0%", 15))).toBe("B-frames 15: 6.0% reached the limit — try 16");
    expect(bframesHint(histogram("6.0%", 16))).toBe("B-frames 16: 6.0% reached the limit — already at the maximum");
  });

  it("keeps the whole histogram for the final report", () => {
    const tail = "x264 [INFO]: consecutive B-frames:  1.0%  2.2%  6.0% 14.7% 13.2% 37.0%  8.0%  8.8%  9.0%";
    expect(parseBframes(tail)).toEqual({
      limit: 8, hit: 9.0,
      buckets: [1.0, 2.2, 6.0, 14.7, 13.2, 37.0, 8.0, 8.8, 9.0],
    });
    expect(parseBframes("x264 [INFO]: consecutive B-frames:  1.0%  95.0%  4.0%")).toEqual({
      limit: 2, hit: 4.0, buckets: [1.0, 95.0, 4.0],
    });
    expect(bframesAdvice({ limit: 8, hit: 4.0 })).toBeUndefined();
    expect(bframesAdvice(undefined)).toBeUndefined();
  });
});
