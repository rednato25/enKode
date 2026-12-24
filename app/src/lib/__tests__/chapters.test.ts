import { describe, expect, it } from "vitest";
import {
  chapterFrame,
  compareQpText,
  formatChapterTime,
  formatChapterXmlTime,
  parseChapterTime,
  parseFps,
  qpFramesFromStarts,
  qpTextFromFrames,
  validateChapterDraft,
  type ChapterDraft,
} from "../chapters";

function row(key: string, start: string, name: string) {
  return { key, uid: `${key.length}`, start, name, language: "eng", languageIetf: "en", flagHidden: "0", flagEnabled: "1" };
}

function draft(rows: ChapterDraft["rows"]): ChapterDraft {
  return { editionUid: "42", editionFlagHidden: "0", editionFlagDefault: "0", rows };
}

describe("chapter timecodes and QP frames", () => {
  it("parses editable timecodes and writes canonical Matroska timestamps", () => {
    expect(parseChapterTime("00:05:41.883")).toBe(341_883_000_000);
    expect(parseChapterTime("5:41.883")).toBe(341_883_000_000);
    expect(parseChapterTime("1:02:03.123456789")).toBe(3_723_123_456_789);
    expect(parseChapterTime("00:60:00.000")).toBeNull();
    expect(parseChapterTime("bad")).toBeNull();
    expect(formatChapterTime(341_883_000_000)).toBe("00:05:41.883");
    expect(formatChapterTime(1_000_000_000)).toBe("00:00:01.000");
    expect(formatChapterXmlTime(341_883_000_000)).toBe("00:05:41.883000000");
  });

  it("uses the same ties-to-even rounding and frame numbers as film.py write_qpfile", () => {
    const fps = parseFps("24000/1001");
    expect(fps).toBeCloseTo(23.976023976, 9);
    expect(chapterFrame(341_883_000_000, fps!)).toBe(8197);
    expect(qpFramesFromStarts([341_883_000_000, 891_724_000_000], fps!)).toEqual([0, 8197, 21380]);
    expect(qpTextFromFrames([0, 8197, 21380])).toBe("0 I\n8197 I\n21380 I\n");
  });

  it("compares existing qpfile entries exactly with regenerated chapter entries", () => {
    const expected = [0, 8197, 21380];
    expect(compareQpText("0 I\r\n8197 I\r\n21380 I\r\n", expected).matches).toBe(true);
    expect(compareQpText("0 I\n8197 I\n", expected)).toMatchObject({
      matches: false,
      missing: [21380],
      extra: [],
    });
    expect(compareQpText("0 I\n7 B\n", expected)).toMatchObject({ matches: false, malformed: true });
    expect(compareQpText(null, expected)).toMatchObject({ matches: false, missing: expected });
  });
});

describe("chapter validation and XML", () => {
  it("builds canonical XML from the same starts used for QP", () => {
    const result = validateChapterDraft(
      draft([
        row("a", "00:00:00.000", "Opening & <start>"),
        row("b", "00:05:41.883", "Chapter 2"),
      ]),
      24000 / 1001,
    );
    expect(result.errors).toEqual([]);
    expect(result.qpFrames).toEqual([0, 8197]);
    expect(result.xml).toContain("<ChapterTimeStart>00:05:41.883000000</ChapterTimeStart>");
    expect(result.xml).toContain("<ChapterString>Opening &amp; &lt;start&gt;</ChapterString>");
    expect(result.xml).toContain("<EditionUID>42</EditionUID>");
    expect(result.xml).toContain("<ChapterFlagEnabled>1</ChapterFlagEnabled>");
  });

  it("rejects empty names, bad times, duplicate frames, out-of-order starts and starts past the video", () => {
    expect(validateChapterDraft(draft([]), 24).errors[0]).toContain("Add at least one chapter");
    const emptyName = validateChapterDraft(draft([row("a", "00:00:00", "  ")]), 24);
    expect(emptyName.row.a.errors).toContain("Enter a chapter name.");
    const badTime = validateChapterDraft(draft([row("a", "soon", "Opening")]), 24);
    expect(badTime.row.a.errors[0]).toContain("Start must be a time");
    const duplicate = validateChapterDraft(
      draft([row("a", "00:00:00", "One"), row("b", "00:00:00.001", "Same frame")]),
      24,
    );
    expect(duplicate.row.b.errors[0]).toContain("already used by the previous chapter");
    const outOfOrder = validateChapterDraft(
      draft([row("a", "00:00:10", "One"), row("b", "00:00:05", "Two")]),
      24,
    );
    expect(outOfOrder.row.b.errors[0]).toContain("after the previous chapter");
    const pastEnd = validateChapterDraft(draft([row("a", "00:00:10", "Last")]), 24, 240);
    expect(pastEnd.row.a.errors[0]).toContain("past the last video frame (239)");
  });
});
