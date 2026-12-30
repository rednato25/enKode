import { describe, expect, it } from "vitest";
import type { Film } from "../../data/types";
import { testFilm } from "../../test/testFilm";
import { finalChecks } from "../finalChecks";

describe("finalChecks", () => {
  it("shows the first verifier error, not only the count", () => {
    const film: Film = {
      ...testFilm(),
      finalFreshness: undefined,
      finalVerify: {
        ok: false,
        errors: 1,
        warnings: 1,
        output: [
          "[audio]",
          "  WARNING default tracks: 0 (normally exactly 1)",
          "  ERROR name does not state audio (flac from stream); expected something like FLAC2.0",
        ].join("\n"),
      },
    };
    expect(finalChecks(film).verify).toMatchObject({
      tone: "run",
      label: "1 error, 1 warning",
      note: "First error: name does not state audio (flac from stream); expected something like FLAC2.0.",
    });
  });
});
