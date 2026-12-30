import { describe, expect, it } from "vitest";
import {
  emptySourceCompareDraft,
  isSourceVideo,
  makeSourceCompareRow,
  normalizeSourceCrop,
  parseSourceCompareDraft,
  parseSourceOffset,
  sourceCompareFailure,
  sourceCompareLabel,
  sourceCompareProblem,
} from "../sourceCompare";

const remuxA = String.raw`F:\Movies\Film.2020.2160p.UHD.BluRay.REMUX.HEVC.DV-FGT.mkv`;

describe("source compare helpers", () => {
  it("recognises video extensions and keeps the whole file name as the default label", () => {
    expect(isSourceVideo(remuxA)).toBe(true);
    expect(isSourceVideo("C:\\clips\\CLIP.M2TS")).toBe(true);
    expect(isSourceVideo("C:\\notes\\readme.txt")).toBe(false);
    expect(sourceCompareLabel(remuxA)).toBe("Film.2020.2160p.UHD.BluRay.REMUX.HEVC.DV-FGT");
    expect(sourceCompareLabel("C:\\clips\\no-extension")).toBe("no-extension");
  });

  it("makes unique rows and starts offsets blank", () => {
    expect(makeSourceCompareRow(remuxA)).toEqual({
      id: remuxA.toLowerCase(),
      path: remuxA,
      label: "Film.2020.2160p.UHD.BluRay.REMUX.HEVC.DV-FGT",
      offset: "",
    });
  });

  it("parses signed whole-frame offsets and rejects everything else", () => {
    expect(parseSourceOffset("")).toBe(0);
    expect(parseSourceOffset(" +24 ")).toBe(24);
    expect(parseSourceOffset("-12")).toBe(-12);
    expect(parseSourceOffset("0")).toBe(0);
    expect(parseSourceOffset("1.5")).toBeNull();
    expect(parseSourceOffset("abc")).toBeNull();
    expect(parseSourceOffset("9999999")).toBeNull();
  });

  it("normalises four-part crops and treats empty as no crop", () => {
    expect(normalizeSourceCrop("")).toBe("0,0,0,0");
    expect(normalizeSourceCrop(" 42, 42, 0, 0 ")).toBe("42,42,0,0");
    expect(normalizeSourceCrop("42,42,0")).toBeNull();
    expect(normalizeSourceCrop("42,-42,0,0")).toBeNull();
    expect(normalizeSourceCrop("top,bottom,left,right")).toBeNull();
  });

  it("reports the first fixable problem for the selected files", () => {
    const rows = [
      { label: "Remux A", offset: "" },
      { label: "Remux B", offset: "+12" },
    ];
    expect(sourceCompareProblem(rows, "")).toBeNull();
    expect(sourceCompareProblem(rows.slice(0, 1), "")).toBe("Choose at least two videos.");
    expect(sourceCompareProblem([{ label: "  ", offset: "" }, rows[1]], "")).toBe(
      "Give every video a label.",
    );
    expect(sourceCompareProblem([{ label: "A|B", offset: "" }, rows[1]], "")).toBe(
      "Labels cannot contain | or line breaks.",
    );
    expect(sourceCompareProblem([{ label: "A", offset: "later" }, rows[1]], "")).toBe(
      "Frame offsets must be whole numbers.",
    );
    expect(sourceCompareProblem(rows, "1,2,3")).toBe(
      "Crop needs four numbers: top, bottom, left, right.",
    );
  });

  it("summarises compare_tool.py output, preferring the error stream and keeping the tail", () => {
    const stdout = Array.from({ length: 12 }, (_, index) => `stdout line ${index + 1}`).join("\n");
    expect(sourceCompareFailure(stdout, "  cannot open remux B  \n", 1)).toBe(
      "stdout line 4\nstdout line 5\nstdout line 6\nstdout line 7\nstdout line 8\nstdout line 9\nstdout line 10\nstdout line 11\nstdout line 12\ncannot open remux B",
    );
    expect(sourceCompareFailure("", "", null)).toBe("compare_tool.py exited with code unknown.");
  });

  it("restores the last comparison draft with labels, offsets and options", () => {
    expect(emptySourceCompareDraft()).toEqual({
      rows: [],
      burnLabels: true,
      tonemap: true,
      interleave: false,
      crop: "",
    });
    const restored = parseSourceCompareDraft({
      rows: [
        { path: remuxA, label: "USA BLURAY", offset: "+24" },
        { path: remuxA, label: "duplicate", offset: "" },
        { path: "C:\\notes\\readme.txt", label: "not video", offset: "" },
        { path: "C:\\clips\\second.m2ts", label: "BRA BLURAY", offset: "-12" },
      ],
      burnLabels: false,
      tonemap: false,
      interleave: true,
      crop: "42,42,0,0",
    });
    expect(restored).toEqual({
      rows: [
        { id: remuxA.toLowerCase(), path: remuxA, label: "USA BLURAY", offset: "+24" },
        { id: "c:\\clips\\second.m2ts", path: "C:\\clips\\second.m2ts", label: "BRA BLURAY", offset: "-12" },
      ],
      burnLabels: false,
      tonemap: false,
      interleave: true,
      crop: "42,42,0,0",
    });
    expect(parseSourceCompareDraft({ rows: [] })).toBeNull();
    expect(parseSourceCompareDraft("not a draft")).toBeNull();
  });
});
