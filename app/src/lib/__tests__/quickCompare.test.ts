import { describe, expect, it } from "vitest";
import { quickCompareArgs } from "../../app/filmCommands";
import { buildQueueAddQuickArgs, formatQueueTestSpec, parseQueueTestSpec } from "../queue";
import { quickVerdict, signed, usualVariants } from "../quickCompare";

describe("quick comparison", () => {
  it("changes one thing per variant, from what the film uses", () => {
    expect(usualVariants({ codec: "x264", videoConfig: undefined } as never)).toEqual([
      "aq0.7:aq-strength=0.7",
      "psy1.1:psy-rd=1.1:0.0",
      "ip1.25-pb1.15:ipratio=1.25;pbratio=1.15",
    ]);
    expect(usualVariants({ codec: "x265", videoConfig: { tune: { "aq-strength": 0.85 } } } as never)).toEqual([
      "aq0.7:aq-strength=0.7",
      "psy1.8-1.6:psy-rd=1.8;psy-rdoq=1.6",
      "ip1.3-pb1.2:ipratio=1.3;pbratio=1.2",
    ]);
  });

  it("calls small differences the same and opposite ones a matter for the eye", () => {
    const tone = (vmaf: number | null, detail: number | null) => quickVerdict({ bits: 0, vmaf, detail }).tone;
    expect([tone(0.05, -0.2), tone(0.2, 0), tone(-0.2, -1), tone(-0.2, 1), tone(0.2, -1), tone(null, null)]).toEqual([
      "same", "better", "worse", "mixed", "mixed", "same",
    ]);
    expect([signed(0.2), signed(-4.4, 0), signed(null)]).toEqual(["+0.20", "−4", "–"]);
  });

  it("writes the commands and reads its line in the queue", () => {
    expect(quickCompareArgs("D", ["a:ref=5"])).toEqual(["test", "--quick", "--variant", "a:ref=5", "--dir", "D"]);
    expect(buildQueueAddQuickArgs("D", ["a:ref=5"])).toContain("--quick");
    const { spec } = parseQueueTestSpec('D\ttest {"mode":"crf","value":"auto","variants":["a:ref=5"],"quick":true}');
    expect(spec?.quick).toBe(true);
    expect(formatQueueTestSpec(spec!)).toBe("Settings compared · a (ref=5)");
  });
});
