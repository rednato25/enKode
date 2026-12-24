import { describe, expect, it } from "vitest";
import { failedQueueEntries, failureOfFilm, queueFailures } from "../queueFailures";

const TEST = 'E:\\work\\B\ttest {"mode": "crf", "value": "17,18", "variants": []}';
const TXT = ["# film queue: one folder per line", "E:\\work\\A", "# FAILED E:\\work\\C", `# FAILED ${TEST}`, "# ESUAT E:\\work\\Old", "# FAILED E:\\work\\C"].join("\n");

describe("failedQueueEntries", () => {
  it("reads the marked lines once, also those of older engines", () => {
    expect(failedQueueEntries(TXT)).toEqual(["E:\\work\\C", TEST, "E:\\work\\Old"]);
    expect(failedQueueEntries(null)).toEqual([]);
  });
});

describe("queueFailures", () => {
  it("adds the reason, time and log the engine recorded", () => {
    const [encode, tests] = queueFailures(TXT, {
      failed: [{ raw: "E:\\work\\C", reason: "mux failed: no space", at: "2026-12-23 01:00:00", log: "E:\\work\\C\\x.log" }],
    });
    expect(encode).toMatchObject({ folder: "C", label: "Encode", reason: "mux failed: no space", log: "E:\\work\\C\\x.log" });
    expect(tests).toMatchObject({ folder: "B", label: "Tests · CRF 17,18", reason: null });
  });

  it("works without the engine list", () => {
    expect(queueFailures(TXT, null)).toHaveLength(3);
  });

  it("finds the failure of a film by path, ignoring case", () => {
    expect(failureOfFilm(queueFailures(TXT, null), { id: "x", path: "e:/work/c" })?.folder).toBe("C");
  });
});
