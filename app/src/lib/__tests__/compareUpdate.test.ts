import { describe, expect, it } from "vitest";
import {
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
    expect(compareExtraSummary("F:\\Alt.mkv|jus (WEB-DL) |")).toBe("jus (WEB-DL)");
    expect(compareExtraSummary("F:\\Downloads\\Alt.mkv")).toBe("Alt.mkv");
  });

  it("shortens stored timestamps for the list", () => {
    expect(compareHistoryTime("2026-12-22T12:45:01")).toBe("2026-12-22 12:45");
    expect(compareHistoryTime("bad")).toBe("bad");
    expect(compareHistoryTime()).toBe("");
  });
});

describe("compare rows", () => {
  it.each([
    ["F:\\a.mkv|DON | 313", { path: "F:\\a.mkv", label: "DON", offset: 313 }, "F:\\a.mkv|DON|+313"],
    ["F:\\a.mkv|jus (WEB-DL)|-23", { path: "F:\\a.mkv", label: "jus (WEB-DL)", offset: -23 }, "F:\\a.mkv|jus (WEB-DL)|-23"],
    ["F:\\a.mkv", { path: "F:\\a.mkv", label: "", offset: 0 }, "F:\\a.mkv"],
    ["F:\\a.mkv|+12", { path: "F:\\a.mkv", label: "", offset: 12 }, "F:\\a.mkv|+12"],
  ])("%s", (line, row, text) => {
    expect(parseExtraLine(line)).toEqual(row);
    expect(formatExtraLine(row)).toBe(text);
  });
});
