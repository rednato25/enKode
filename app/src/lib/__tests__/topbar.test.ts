import { describe, expect, it } from "vitest";
import { engineChipModel, queueChipSummary } from "../topbar";
import type { EngineInfo } from "../bridge";

const info: EngineInfo = {
  path: "D:\\tools\\film.py",
  commit: "f7d31a3",
  features: ["state_json"],
  python: "python",
};

describe("top-bar status model", () => {
  it("uses a human label with the commit secondary and reports ready", () => {
    expect(engineChipModel(info, true, false)).toMatchObject({
      label: "Engine f7d31a3",
      tone: "ok",
      summary: "Engine ready",
      detail: "film.py f7d31a3",
    });
  });

  it("distinguishes checking, missing and outdated engine", () => {
    expect(engineChipModel(null, false, true)).toMatchObject({
      label: "Engine…",
      tone: "checking",
      summary: "Checking the engine",
    });
    expect(engineChipModel(null, false, false, "state --json failed")).toMatchObject({
      label: "Engine",
      tone: "warn",
      detail: "state --json failed",
    });
    expect(engineChipModel(info, false, false)).toMatchObject({
      label: "Engine f7d31a3",
      tone: "warn",
      summary: "Engine needs attention",
    });
  });

  it("keeps queue counts consistent across empty, stopped, running and paused", () => {
    expect(queueChipSummary(0, false, false)).toEqual({
      label: "Queue",
      summary: "Queue: 0 jobs, empty",
    });
    expect(queueChipSummary(1, false, false)).toEqual({
      label: "Queue 1",
      summary: "Queue: 1 job, stopped",
    });
    expect(queueChipSummary(3, true, false)).toEqual({
      label: "Queue 3",
      summary: "Queue: 3 jobs, running",
    });
    expect(queueChipSummary(3, true, true).summary).toContain("pausing after the current job");
    expect(queueChipSummary(-2, false, false).summary).toContain("0 jobs");
  });
});
