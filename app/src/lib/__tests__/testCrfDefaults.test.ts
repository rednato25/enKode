import { describe, expect, it } from "vitest";
import { normalizeTestCrfInput } from "../testCrfDefaults";

describe("normalizeTestCrfInput", () => {
  it("shows the integer band for an automatic decimal test list", () => {
    expect(normalizeTestCrfInput("18.9,19.9,20.9")).toBe("18,19,20");
    expect(normalizeTestCrfInput("21.1, 22.1, 23.1")).toBe("21,22,23");
  });

  it("keeps explicit lists as typed", () => {
    expect(normalizeTestCrfInput("18,20")).toBe("18,20");
    expect(normalizeTestCrfInput("18,19,20")).toBe("18,19,20");
    expect(normalizeTestCrfInput("17.5,18.5,20.5")).toBe("17.5,18.5,20.5");
    expect(normalizeTestCrfInput("")).toBeNull();
  });
});
