import { describe, expect, it } from "vitest";
import { formatClock, formatDuration, formatSize, formatStamp } from "../units";

describe("units", () => {
  it.each([
    [820, "820 MB"],
    [11_680, "11.4 GB"],
    [1_153_434, "1.10 TB"],
  ])("formatSize(%d)", (mib, text) => expect(formatSize(mib)).toBe(text));

  it.each([
    [40, "40 s"],
    [3570, "1 h 00 min"],
    [6780, "1 h 53 min"],
    [1200, "20 min"],
  ])("formatDuration(%d)", (seconds, text) => expect(formatDuration(seconds)).toBe(text));

  it("adds the weekday to a time on another day", () => {
    const now = new Date(2026, 11, 23, 23, 30);
    expect(formatClock(new Date(2026, 11, 23, 23, 59), now)).toBe("23:59");
    expect(formatClock(new Date(2026, 11, 24, 1, 5), now)).toBe("Thu 01:05");
  });

  it("shortens engine timestamps", () => {
    expect(formatStamp("2026-12-22 21:40")).toBe("22 Dec, 21:40");
    expect(formatStamp("2026-12-22")).toBe("22 Dec");
    expect(formatStamp("?")).toBe("?");
  });
});
