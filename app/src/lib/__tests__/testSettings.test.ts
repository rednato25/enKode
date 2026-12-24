import { describe, expect, it } from "vitest";
import type { Film } from "../../data/types";
import { filmTuneText, filmValueFor, compactTestSetting, describeTestSetting, testSettingsForEncode } from "../testSettings";

describe("test settings and Use for encode", () => {
  it("labels variant changes for the expanded test row", () => {
    expect(describeTestSetting("aq-strength=0.85")).toEqual({
      label: "AQ strength",
      code: "aq-strength=0.85",
    });
    expect(describeTestSetting("extra=--deblock -4:-4")).toEqual({
      label: "Extra flags",
      code: "--deblock -4:-4",
    });
  });

  it("makes short variant badges that fit beside the test name", () => {
    expect(compactTestSetting("aq-strength=0.7")).toBe("aq 0.7");
    expect(compactTestSetting("psy-rd=1.0:0.0")).toBe("psy 1.0:0.0");
    expect(compactTestSetting("extra=--deblock -4:-4")).toBe("extra --deblock -4:-4");
    expect(compactTestSetting("custom-key=3")).toBe("custom-key 3");
  });

  it("applies tune, extra flags and the tested CRF", () => {
    expect(
      testSettingsForEncode(
        ["aq-strength=0.7", "extra=--deblock -4:-4", "extra=--sao"],
        22,
        null,
        "crf",
        "--vbv-maxrate 62500",
      ),
    ).toEqual([
      "tune.aq-strength=0.7",
      "x265_extra=--vbv-maxrate 62500 --deblock -4:-4 --sao",
      "crf=22",
    ]);
  });

  it("uses a base row's CRF and leaves empty ABR variants without a meaningless pair", () => {
    expect(testSettingsForEncode([], 19, null, "crf", undefined)).toEqual(["crf=19"]);
    expect(testSettingsForEncode([], null, 11950, "2pass", "")).toEqual(["bitrate=11950"]);
    expect(testSettingsForEncode([], null, null, "2pass", "")).toEqual([]);
  });
});

describe("variant settings against the film", () => {
  const film = { codec: "x264", tier: "transparent", videoConfig: { tune: { ipratio: 1.4 } } } as unknown as Film;
  it("shows what the film uses now", () => {
    expect(filmValueFor("ipratio=1.2", film)).toEqual({ value: "1.4", same: false });
    expect(filmValueFor("ipratio=1.40", film)).toEqual({ value: "1.4", same: true });
    expect(filmValueFor("extra=--no-mbtree", film)).toBeNull();
    expect(filmTuneText(film)).toContain("ip 1.4");
  });
});
