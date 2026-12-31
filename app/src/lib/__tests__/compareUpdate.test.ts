import { describe, expect, it } from "vitest";
import {
  alignedFiles,
  type CompareFile,
  missingFiles,
  NO_PLACE,
  placeText,
  compareEditorDraft,
  compareExtraSummary,
  compareHistoryTime,
  compareScriptKey,
  extraOffset,
  formatExtraLine,
  parseExtraLine,
  parseCompareHistory,
  parseExtraLines,
} from "../compareUpdate";

describe("live compare script update keys", () => {
  it("parses extra lines and ignores blank lines", () => {
    expect(parseExtraLines("  C:\\a.mkv|A|+1\r\n\r\nC:\\b.mkv|B|-1 \n")).toEqual([
      "C:\\a.mkv|A|+1",
      "C:\\b.mkv|B|-1",
    ]);
  });

  it("changes when an offset or label changes, but not for surrounding whitespace", () => {
    const base = compareScriptKey(["C:\\a.mkv|A|+1"], false);
    expect(compareScriptKey(["  C:\\a.mkv|A|+1  "], false)).toBe(base);
    expect(compareScriptKey(["C:\\a.mkv|A|-1"], false)).not.toBe(base);
    expect(compareScriptKey(["C:\\a.mkv|B|+1"], false)).not.toBe(base);
    expect(compareScriptKey(["C:\\a.mkv|A|+1"], true)).not.toBe(base);
    expect(compareScriptKey(["C:\\a.mkv|A|+1", "C:\\b.mkv|B|-1"], false)).not.toBe(base);
  });

  it("understands positive, negative and absent offsets", () => {
    expect(extraOffset("C:\\a.mkv|Alt|+1")).toBe(1);
    expect(extraOffset("C:\\a.mkv|Alt|-12")).toBe(-12);
    expect(extraOffset("C:\\a.mkv|Alt|0")).toBe(0);
    expect(extraOffset("C:\\a.mkv|Alt")).toBeNull();
    expect(extraOffset("C:\\a.mkv|Alt|nope")).toBeNull();
  });

  it("reopens the editor with the saved lines in order and restores Baked", () => {
    const saved = {
      baked: true,
      extra: ["C:\\jus.mkv|jus (WEB-DL) | 50", "C:\\enc.mkv|GRPA | -37", "C:\\lk.mkv|LK@GRPB"],
    };
    const draft = compareEditorDraft(saved);
    expect(draft).toEqual({ baked: true, extrasText: saved.extra.join("\n") });
    expect(parseExtraLines(draft.extrasText)).toEqual(saved.extra);
    expect(compareEditorDraft(undefined)).toEqual({ baked: false, extrasText: "" });
    expect(compareEditorDraft({ baked: false, extra: [] })).toEqual({ baked: false, extrasText: "" });
  });
});

describe("per-film comparison history", () => {
  it("parses the engine state and drops malformed or empty entries", () => {
    expect(
      parseCompareHistory([
        {
          at: "2026-12-22T12:45:01",
          baked: false,
          extra: ["F:\\Alt.mkv|AltGroup|+12"],
          labels: true,
        },
        { extra: [] },
        "bad",
        { extra: "not-a-list" },
        { baked: true, extra: [] },
      ]),
    ).toEqual([
      {
        at: "2026-12-22T12:45:01",
        baked: false,
        extra: ["F:\\Alt.mkv|AltGroup|+12"],
        labels: true,
      },
      { baked: true, extra: [], labels: true },
    ]);
    expect(parseCompareHistory(undefined)).toEqual([]);
    expect(parseCompareHistory("bad")).toEqual([]);
  });

  it("summarizes stored extra lines with their synced offsets", () => {
    expect(compareExtraSummary("F:\\Alt.mkv|AltGroup|+12")).toBe("AltGroup · +12");
    expect(compareExtraSummary("F:\\Alt.mkv|DON | 313")).toBe("DON · 313");
    expect(compareExtraSummary("F:\\Alt.mkv|1080|+0")).toBe("1080");
    expect(compareExtraSummary("F:\\Alt.mkv|jus (WEB-DL) |")).toBe("jus (WEB-DL)");
    expect(compareExtraSummary("F:\\Downloads\\Alt.mkv")).toBe("Alt.mkv");
    expect(compareExtraSummary("F:\\Alt.mkv|aBD @460=512|-722")).toBe("aBD · -722 · 1 sync point");
  });

  it("shortens stored timestamps for the list", () => {
    expect(compareHistoryTime("2026-12-22T12:45:01")).toBe("2026-12-22 12:45");
    expect(compareHistoryTime("bad")).toBe("bad");
    expect(compareHistoryTime()).toBe("");
  });
});

describe("compare rows", () => {
  it.each<[string, CompareFile, string]>([
    ["F:\\a.mkv|DON | 313", { path: "F:\\a.mkv", label: "DON", offset: 313, points: [], place: NO_PLACE }, "F:\\a.mkv|DON|+313"],
    ["F:\\a.mkv|jus (WEB-DL)|-23", { path: "F:\\a.mkv", label: "jus (WEB-DL)", offset: -23, points: [], place: NO_PLACE }, "F:\\a.mkv|jus (WEB-DL)|-23"],
    ["F:\\a.mkv", { path: "F:\\a.mkv", label: "", offset: 0, points: [], place: NO_PLACE }, "F:\\a.mkv"],
    ["F:\\a.mkv|+12", { path: "F:\\a.mkv", label: "", offset: 12, points: [], place: NO_PLACE }, "F:\\a.mkv|+12"],
    [
      "F:\\a.mkv|aBD@460=512 @900=990|-722",
      { path: "F:\\a.mkv", label: "aBD", offset: -722, points: [{ frame: 460, seen: 512 }, { frame: 900, seen: 990 }], place: NO_PLACE },
      "F:\\a.mkv|aBD @460=512 @900=990|-722",
    ],
    ["F:\\a.mkv|@460=512", { path: "F:\\a.mkv", label: "", offset: 0, points: [{ frame: 460, seen: 512 }], place: NO_PLACE }, "F:\\a.mkv|@460=512"],
    ["F:\\a.mkv|1080", { path: "F:\\a.mkv", label: "1080", offset: 0, points: [], place: NO_PLACE }, "F:\\a.mkv|1080|+0"],
    ["F:\\a.mkv|1080|+0", { path: "F:\\a.mkv", label: "1080", offset: 0, points: [], place: NO_PLACE }, "F:\\a.mkv|1080|+0"],
    ["F:\\a.mkv|1080|-3", { path: "F:\\a.mkv", label: "1080", offset: -3, points: [], place: NO_PLACE }, "F:\\a.mkv|1080|-3"],
    ["F:\\a.mkv|+5|+0", { path: "F:\\a.mkv", label: "+5", offset: 0, points: [], place: NO_PLACE }, "F:\\a.mkv|+5|+0"],
    ["F:\\a.mkv|1080p", { path: "F:\\a.mkv", label: "1080p", offset: 0, points: [], place: NO_PLACE }, "F:\\a.mkv|1080p"],
    ["F:\\a.mkv|Alt|0", { path: "F:\\a.mkv", label: "Alt", offset: 0, points: [], place: NO_PLACE }, "F:\\a.mkv|Alt"],
    ["F:\\a.mkv|KG ^2,-1|-98", { path: "F:\\a.mkv", label: "KG", offset: -98, points: [], place: [2, -1, 0, 0] }, "F:\\a.mkv|KG ^2,-1|-98"],
    [
      "F:\\a.mkv|KG @9=12 ^0.5,0,4,-2",
      { path: "F:\\a.mkv", label: "KG", offset: 0, points: [{ frame: 9, seen: 12 }], place: [0.5, 0, 4, -2] },
      "F:\\a.mkv|KG @9=12 ^0.5,0,4,-2",
    ],
    [
      "F:\\a.mkv|KG @9==12|+1",
      { path: "F:\\a.mkv", label: "KG", offset: 1, points: [{ frame: 9, seen: 12, exact: true }], place: NO_PLACE },
      "F:\\a.mkv|KG @9==12|+1",
    ],
    ["F:\\a.mkv|LK@GRPB", { path: "F:\\a.mkv", label: "LK@GRPB", offset: 0, points: [], place: NO_PLACE }, "F:\\a.mkv|LK@GRPB"],
  ])("%s", (line, row, text) => {
    expect(parseExtraLine(line)).toEqual(row);
    expect(formatExtraLine(row)).toBe(text);
  });
});

describe("film compare --align", () => {
  it("says what was moved, and reads the answer from the log", () => {
    expect(placeText([2, -1, 0, 0])).toBe("2 px right, 1 px up");
    expect(placeText([0, 0, -12, 0.5])).toBe("12 px narrower, 0.5 px higher");
    expect(compareExtraSummary("F:\\a.mkv|KG ^2,-1|-98")).toBe("KG · -98 · 2 px right, 1 px up");
    const log = 'Looking…\n  frame 9: +5 (1.000)\nALIGNED [{"line": "F:\\\\a.mkv|KG|+5", "problem": ""}]\r\ncompare: source';
    expect(alignedFiles(log)).toEqual([{ line: "F:\\a.mkv|KG|+5", problem: "" }]);
    expect(alignedFiles("nothing")).toBeNull();
    expect(missingFiles("WARNING: not there any more, left out: F:\\x\\b.mkv\r\nok")).toEqual(["F:\\x\\b.mkv"]);
  });
});
