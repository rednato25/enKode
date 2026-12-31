import { describe, expect, it } from "vitest";
import type { Film } from "../../data/types";
import { parseIndexProgress } from "../film-mapping/tests";
import { phaseText } from "../filmStage";
import { actionStatus } from "../logText";

describe("steps before the encoder", () => {
  it("names the step that runs", () => {
    const step = parseIndexProgress('{"kind":"cll","percent":68.1,"seconds_left":4200}');
    expect(step).toEqual({ kind: "cll", percent: 68.1, secondsLeft: 4200 });
    expect(phaseText({ jobPhase: "encode", indexProgress: step } as Film)).toBe("Measuring light levels");
    expect(parseIndexProgress('{"percent":5}')?.kind).toBe("index");
    expect(parseIndexProgress(null)).toBeUndefined();
  });

  it("is read from prepare.log by the log window", () => {
    const log = "Splitting the Dolby Vision layers [########] 100.0%\nMeasuring the light levels [#####---] 140808/206830 68.1% | 15.60 fps | elapsed 2:30:01 | remaining 1:10:32\n";
    expect(actionStatus(log)).toMatchObject({ label: "Measuring the light levels", percent: 68.1, elapsed: "2:30:01" });
  });
});
