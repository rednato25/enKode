import { describe, expect, it } from "vitest";
import { errorText } from "../errors";

describe("errorText", () => {
  it("reads errors and the plain strings Tauri rejects with", () => {
    expect(errorText(new Error("boom"))).toBe("boom");
    expect(errorText("command failed")).toBe("command failed");
  });

  it("falls back for anything else", () => {
    expect(errorText(null)).toBe("Unknown error.");
    expect(errorText({ code: 1 }, "Could not read the log.")).toBe("Could not read the log.");
  });
});
