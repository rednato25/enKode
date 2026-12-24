import { describe, expect, it } from "vitest";
import { rebase } from "../rebaseDraft";

describe("rebase", () => {
  const base = { bitrate: "1024", file: "", done: false, tune: { ref: "5", psy: "1.0" }, crop: ["0", "0"] };

  it("takes the new value of every field the user left alone", () => {
    const next = { ...base, file: "audio/01.ec3", done: true };
    expect(rebase({ ...base, bitrate: "768" }, base, next)).toEqual({ ...next, bitrate: "768" });
  });

  it("works per key in nested objects and lists", () => {
    const draft = { ...base, tune: { ref: "4", psy: "1.0" }, crop: ["0", "22"] };
    const next = { ...base, tune: { ref: "5", psy: "1.1" }, crop: ["8", "0"] };
    expect(rebase(draft, base, next)).toMatchObject({ tune: { ref: "4", psy: "1.1" }, crop: ["8", "22"] });
  });

  it("starts over when a list has another length", () => {
    expect(rebase([{ a: "x" }], [{ a: "1" }], [{ a: "1" }, { a: "2" }])).toEqual([{ a: "1" }, { a: "2" }]);
  });

  it("returns the draft itself when nothing was touched on either side", () => {
    expect(rebase(base, base, { ...base })).toEqual(base);
  });
});
