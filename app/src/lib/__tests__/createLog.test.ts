import { describe, expect, it } from "vitest";
import { createdFilmId, parseCreateLog } from "../createLog";

const SOURCES = ["E:\\in\\ep1.mkv", "E:\\in\\ep2.mkv", "E:\\in\\ep3.mkv"];
const EP1 = "E:\\work\\Show.S01E01.1080p.BluRay.x264-Clear";
const FIRST = [
  "new batch: 3 sources; each becomes its own film folder",
  "",
  "=== [1/3] ep1.mkv ===",
  "auto crop: [0, 0, 132, 132] (left,right,top,bottom) from 60 bright frames -> 1920x816",
  "steps :",
  "  film test 18,19,20          choose the CRF (tests\\compare.bat)",
  "checking edges (film edges)...",
];
const DONE = [`written: ${EP1}\\film.json`, "queue: added Show.S01E01 (tests: CRF auto)", ""];
const states = (log: string[], exit: string | null = null) =>
  parseCreateLog(log.join("\r\n"), SOURCES, exit).map((item) => [item.state, item.step || item.error || ""]);

describe("parseCreateLog", () => {
  it("follows the file being created", () => {
    expect(states([])).toEqual([["waiting", ""], ["waiting", ""], ["waiting", ""]]);
    expect(states(FIRST)).toEqual([["running", "Checking dirty lines"], ["waiting", ""], ["waiting", ""]]);
    expect(states([...FIRST, ...DONE, "=== [2/3] ep2.mkv ==="])).toEqual([
      ["done", ""],
      ["running", "Reading the source"],
      ["waiting", ""],
    ]);
  });

  it("reports every file at the end", () => {
    const log = [
      ...FIRST,
      ...DONE,
      "=== [2/3] ep2.mkv ===",
      "ERROR: Dolby Vision profile 5 is not supported",
      "new batch: FAILED ep2.mkv",
      "=== [3/3] ep3.mkv ===",
      "new batch: FAILED ep3.mkv: [Errno 28] No space left on device",
      "",
      "===============",
      "new batch finished: 1 created and tests queued, 2 failed",
      `  OK      ${EP1}`,
      "  FAILED  E:\\in\\ep2.mkv (exit 1)",
      "  FAILED  E:\\in\\ep3.mkv ([Errno 28] No space left on device)",
    ];
    const items = parseCreateLog(log.join("\n"), SOURCES, "2");
    expect(items.map((item) => [item.state, item.error])).toEqual([
      ["done", undefined],
      ["failed", "Dolby Vision profile 5 is not supported"],
      ["failed", "[Errno 28] No space left on device"],
    ]);
    expect(createdFilmId(items[0])).toBe("Show.S01E01.1080p.BluRay.x264-Clear");
    expect(createdFilmId(items[1])).toBeNull();
  });

  it("marks what a stopped creation did not reach", () => {
    expect(states([...FIRST, ...DONE, "=== [2/3] ep2.mkv ==="], "1").map(([state]) => state)).toEqual([
      "done",
      "failed",
      "failed",
    ]);
  });

  it("reads the log of film new, which has no sections", () => {
    const one = [SOURCES[0]];
    expect(parseCreateLog("auto crop: x", one)[0]).toMatchObject({ state: "running", step: "Writing the plan" });
    expect(parseCreateLog(DONE.join("\n"), one, "0")[0]).toMatchObject({ state: "done", dir: EP1 });
    expect(parseCreateLog("ERROR: can't find source: x", one, "1")[0]).toMatchObject({
      state: "failed",
      error: "can't find source: x",
    });
  });
});
