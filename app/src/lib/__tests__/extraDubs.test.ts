import { describe, expect, it } from "vitest";
import { extraDubs, type AudioDraft } from "../audioForm";

const row = (lang: string, patch: Partial<AudioDraft> = {}): AudioDraft => ({
  engine: "flac", fmt: "flac", bitrate: "0", downmix: "", layout: "", mkvName: "", lang, default: false, commentary: false, file: "", delayMs: "0", ...patch,
});

describe("extraDubs", () => {
  it("accepts the original, one English dub and commentaries", () => {
    expect(extraDubs([row("fre", { default: true }), row("fre"), row("eng"), row("eng", { commentary: true })])).toEqual([]);
    expect(extraDubs([])).toEqual([]);
  });
  it("points at other dubs and at a second English one", () => {
    expect(extraDubs([row("rus", { default: true }), row("chi")])).toEqual([1]);
    expect(extraDubs([row("rus", { default: true }), row("eng"), row("en-US")])).toEqual([2]);
  });
  it("ignores tracks that are left out or have no known language", () => {
    expect(extraDubs([row("rus", { default: true }), row("chi", { engine: "skip" }), row("und")])).toEqual([]);
    expect(extraDubs([row("und", { default: true }), row("ger")])).toEqual([]);
  });
});
