import { describe, expect, it } from "vitest";
import { finalTagActionPlan } from "../tagActions";

const base = {
  hasFinal: true,
  hasTags: true,
  dirty: true,
  errors: false,
  canSave: true,
  busy: false,
  saving: null,
  blockedReason: null,
};

describe("finalTagActionPlan", () => {
  it("offers one-click Save & apply when IDs changed and a final exists", () => {
    expect(finalTagActionPlan(base)).toMatchObject({
      primary: { kind: "saveApply", label: "Save & apply tags", disabled: false },
      saveOnly: { disabled: false },
    });
  });

  it("offers Apply directly for saved IDs and a final", () => {
    expect(finalTagActionPlan({ ...base, dirty: false })).toMatchObject({
      primary: { kind: "apply", label: "Apply tags to MKV", disabled: false },
      saveOnly: null,
    });
  });

  it("only saves IDs before a final exists", () => {
    expect(finalTagActionPlan({ ...base, hasFinal: false })).toMatchObject({
      primary: { kind: "save", label: "Save IDs", disabled: false },
      saveOnly: null,
    });
  });

  it("never offers apply without both required IDs", () => {
    expect(finalTagActionPlan({ ...base, dirty: false, hasTags: false })).toMatchObject({
      primary: { kind: "apply", disabled: true },
    });
    const dirtyMissing = finalTagActionPlan({ ...base, hasTags: false });
    expect(dirtyMissing.primary.kind).toBe("save");
    expect(dirtyMissing.saveOnly).toBeNull();
  });

  it("keeps IDs saveable during another job but blocks apply", () => {
    const plan = finalTagActionPlan({ ...base, blockedReason: "Another job is running." });
    expect(plan.primary).toMatchObject({ kind: "save", disabled: false });
    expect(plan.note).toContain("Apply tags waits");
    expect(finalTagActionPlan({ ...base, dirty: false, blockedReason: "Another job is running." })).toMatchObject({
      primary: { kind: "apply", disabled: true, reason: "Another job is running." },
    });
  });

  it("explains invalid tags and busy writes", () => {
    const invalid = finalTagActionPlan({ ...base, errors: true, canSave: false });
    expect(invalid.primary).toMatchObject({ kind: "save", disabled: true });
    expect(invalid.primary.reason).toContain("Fix the tag errors");
    const busy = finalTagActionPlan({ ...base, canSave: false, busy: true });
    expect(busy.primary.disabled).toBe(true);
    expect(busy.primary.reason).toContain("Wait for the selected film");
  });

  it("shows progress and prevents double-submit while sequence runs", () => {
    expect(finalTagActionPlan({ ...base, saving: "saveApply" })).toMatchObject({
      primary: { label: "Saving & applying…", disabled: true },
      saveOnly: null,
    });
    expect(finalTagActionPlan({ ...base, saving: "save" }).primary.label).toBe("Saving IDs…");
  });
});
