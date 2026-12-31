import { describe, expect, it } from "vitest";
import type { Film } from "../../data/types";
import { doneLines, queueDone } from "../queueDone";
import { queueSpaceText } from "../queueSpace";

const film = (id: string) => ({ id, title: id, path: `E:\\work\\${id}` }) as Film;
const test = (quick: boolean) => `\ttest ${JSON.stringify({ mode: "crf", value: "auto", variants: [], ...(quick ? { quick } : {}) })}`;
const LOG = [
  "[2026-12-30 10:00:00] [3 remaining] A",
  "[2026-12-30 10:20:00]   A: DONE in 20.0 min",
  "[2026-12-30 10:30:00]   B: FAILED in 1.0 min",
  "[2026-12-30 12:00:00]   A: DONE in 90.0 min",
].join("\r\n");

describe("queueDone", () => {
  it("knows tests, comparisons and releases apart, also of the same film", () => {
    const lines = doneLines(LOG);
    expect(lines).toHaveLength(2);
    const before = [`E:\\work\\A${test(false)}`, "E:\\work\\B", "E:\\work\\A"].join("\n");
    expect(queueDone(lines, before, [film("A")]).map(({ kind, film: found }) => [kind, found?.id])).toEqual([["tests", "A"], ["release", "A"]]);
    expect(queueDone(lines.slice(0, 1), `E:\\work\\A${test(true)}`, [film("A")])[0].kind).toBe("comparison");
    expect(queueDone(lines, "", [film("A")])).toEqual([]);
  });
});

describe("queueSpaceText", () => {
  const GB = 1024 ** 3;
  it("names the job at which the disk is full", () => {
    const row = { drive: "E:", free: 100 * GB, needed: 40 * GB, short: null };
    expect(queueSpaceText(row, ["a"])).toBe("Needs about 40.0 GB on E:, 100.0 GB free.");
    expect(queueSpaceText({ ...row, needed: 140 * GB, short: "b" }, ["a", "b"])).toContain("full at job 2");
  });
});
