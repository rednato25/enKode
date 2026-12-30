import { describe, expect, it } from "vitest";
import { defaultTune } from "../encoderOptions";
import {
  addVariantSuggestion,
  buildVariantSpec,
  describeVariantSettings,
  filterVariantSuggestions,
  variantSuggestions,
} from "../variantBuilder";

/** x264.log and x265.log of real films made with preset veryslow. */
const VERYSLOW = {
  x264: { me: "umh", subme: "10", trellis: "2", direct: "auto", "b-adapt": "2", "rc-lookahead": "60", "min-keyint": "24", merange: "32" },
  x265: { me: "star", subme: "4", "b-adapt": "2", "rc-lookahead": "60", "min-keyint": "24", merange: "57" },
};

describe("unset encoder flags", () => {
  it("shows what really runs, so a suggested variant is no downgrade", () => {
    for (const codec of ["x264", "x265"] as const) {
      const suggestions = variantSuggestions(codec, "transparent", undefined, undefined);
      for (const [key, value] of Object.entries(VERYSLOW[codec])) {
        expect(suggestions.find((item) => item.id === `flag:${key}`)?.snippet).toBe(`extra=--${key} ${value}`);
      }
    }
  });
});

describe("variant suggestions", () => {
  it("lists codec-specific tune, extra-flag and toggle candidates with current values", () => {
    const x264 = variantSuggestions("x264", "compact", undefined, undefined);
    expect(x264.find((item) => item.id === "tune:aq-strength")).toMatchObject({
      label: "AQ strength",
      snippet: "aq-strength=0.7",
      currentNote: "now 0.7",
    });
    expect(x264.some((item) => item.id === "tune:psy-rdoq")).toBe(false);
    expect(x264.find((item) => item.id === "flag:deblock")?.snippet).toBe(
      "extra=--deblock -3:-3",
    );
    expect(x264.find((item) => item.id === "toggle:no-mbtree")).toMatchObject({
      label: "Enable mbtree",
      snippet: "extra=--mbtree",
    });
    const x265 = variantSuggestions("x265", "transparent", undefined, "--sao");
    expect(x265.find((item) => item.id === "toggle:no-sao")).toMatchObject({
      label: "Disable SAO",
      snippet: "extra=--no-sao",
      currentNote: "on in the film config",
    });
    expect(x265.find((item) => item.id === "tune:psy-rdoq")?.snippet).toBe("psy-rdoq=1.2");
  });

  it("searches labels, keys, flags and help text", () => {
    const suggestions = variantSuggestions("x264", "compact", undefined, undefined);
    const deblock = filterVariantSuggestions(suggestions, "deblock");
    expect(deblock.map((item) => item.id)).toEqual(["flag:deblock"]);
    expect(filterVariantSuggestions(suggestions, "grain")).not.toHaveLength(0);
    expect(filterVariantSuggestions(suggestions, "no such option")).toEqual([]);
  });

  it("appends extra flags and replaces an existing tune value", () => {
    const suggestions = variantSuggestions("x264", "compact", undefined, undefined);
    const aq = suggestions.find((item) => item.id === "tune:aq-strength");
    const deblock = suggestions.find((item) => item.id === "flag:deblock");
    if (!aq || !deblock) throw new Error("missing test suggestions");
    expect(addVariantSuggestion("extra=--deblock -4:-4", aq)).toBe(
      "extra=--deblock -4:-4; aq-strength=0.7",
    );
    expect(addVariantSuggestion("aq-strength=0.9; aq-mode=4", aq)).toBe(
      "aq-mode=4; aq-strength=0.7",
    );
    expect(addVariantSuggestion("aq-strength=0.7", aq)).toBe("aq-strength=0.7");
  });
});

describe("variant settings description", () => {
  it("explains tune changes and extra flags with the film's current values", () => {
    const result = describeVariantSettings(
      "aq-strength=0.85; extra=--deblock -4:-4",
      "x264",
      "compact",
      defaultTune("x264", "compact"),
    );
    expect(result.errors).toEqual([]);
    expect(result.changes[0]).toMatchObject({
      kind: "tune",
      key: "aq-strength",
      label: "AQ strength",
      before: "0.7",
      value: "0.85",
    });
    expect(result.changes[1]).toMatchObject({
      kind: "extra",
      label: "Extra flags",
      value: "--deblock -4:-4",
    });
  });

  it("rejects unknown tune keys, non-numeric counts and blocked extra flags", () => {
    expect(describeVariantSettings("psy-rdoq=1.2", "x264", "compact", undefined).errors[0]).toContain(
      "Unknown tune setting",
    );
    expect(
      describeVariantSettings("aq-strength=strong", "x265", "transparent", undefined).errors[0],
    ).toContain("numeric value");
    expect(
      describeVariantSettings("extra=--pass x", "x264", "compact", undefined).errors[0],
    ).toContain("not allowed");
    const warned = describeVariantSettings("extra=--crf 20", "x264", "compact", undefined);
    expect(warned.errors).toEqual([]);
    expect(warned.warnings[0]).toContain("overrides a setting of the app");
  });

  it("builds the existing engine variant syntax", () => {
    expect(buildVariantSpec("aq085", "aq-strength=0.85; extra=--deblock -4:-4")).toBe(
      "aq085:aq-strength=0.85;extra=--deblock -4:-4",
    );
    expect(buildVariantSpec("", "aq-strength=0.85")).toBeNull();
  });
});
