import { describe, expect, it } from "vitest";
import {
  sourceCompareExitDetail,
  sourceCompareExitOutcome,
  sourceCompareTitle,
} from "../sourceCompareTask";

describe("source compare background task helpers", () => {
  it("uses the selected labels as the persistent task title", () => {
    expect(sourceCompareTitle([" USA BLURAY ", "BRA BLURAY", "GBR BLURAY"])).toBe(
      "USA BLURAY · BRA BLURAY · GBR BLURAY",
    );
    expect(sourceCompareTitle([" ", ""])).toBe("Compare sources");
  });

  it("reads the exit marker written by the background runner", () => {
    expect(sourceCompareExitOutcome(null)).toBe("running");
    expect(sourceCompareExitOutcome(" \n")).toBe("running");
    expect(sourceCompareExitOutcome("0\r\n")).toBe("success");
    expect(sourceCompareExitOutcome("1\n")).toBe("failed");
    expect(sourceCompareExitOutcome("missing-script\n")).toBe("failed");
    expect(sourceCompareExitOutcome("error: taskkill failed\n")).toBe("failed");
  });

  it("explains failures without losing the exit code", () => {
    expect(sourceCompareExitDetail("1\n")).toBe("exit 1");
    expect(sourceCompareExitDetail("missing-script")).toBe("compare.vpy was not written");
    expect(sourceCompareExitDetail("error: taskkill failed")).toBe("error: taskkill failed");
  });
});
