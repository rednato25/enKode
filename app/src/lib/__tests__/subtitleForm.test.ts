import { describe, expect, it } from "vitest";
import type { SubtitleTrackData } from "../../data/types";
import { checkSubtitles, patchSubtitle, rebaseSubtitles, subtitleDraft, subtitleForm } from "../subtitleForm";
import { dropRows, shiftRows } from "../subtitles";

const track = (index: number, file: string, name: string, lang = "eng"): SubtitleTrackData => ({
  index, file, lang, name, default: false, forced: false, enabled: true,
});
const FR = track(0, "subs/fr.srt", "French", "fre");
const DE = track(1, "subs/de.srt", "German", "ger");
const EN = track(2, "subs/en.srt", "English");
const TRACKS = [FR, DE, EN];
const at = (tracks: SubtitleTrackData[]) => tracks.map((item, index) => ({ ...item, index }));

describe("rebaseSubtitles", () => {
  const edited = (order: number[]) => {
    const form = subtitleForm(TRACKS);
    return { order, drafts: form.drafts.map((draft, index) => (index === 1 ? { ...draft, name: "Deutsch" } : draft)) };
  };

  it("keeps an edit with its file when film.json has another order", () => {
    const next = at([EN, DE, FR]);
    const form = rebaseSubtitles(edited([0, 1, 2]), TRACKS, next);
    expect(form.drafts[1].name).toBe("Deutsch");
    expect(checkSubtitles(next, form).pairs).toEqual(["subs.1.name=Deutsch"]);
  });

  it("has nothing left to send once the saved order and names are back", () => {
    const next = at([EN, { ...DE, name: "Deutsch" }, FR]);
    expect(checkSubtitles(next, rebaseSubtitles(edited([2, 1, 0]), TRACKS, next)).pairs).toEqual([]);
  });

  it("starts from the film's order when tracks were added or removed", () => {
    const next = at([FR, EN]);
    const form = rebaseSubtitles(edited([2, 1, 0]), TRACKS, next);
    expect(form.order).toEqual([0, 1]);
    expect(checkSubtitles(next, form).pairs).toEqual([]);
  });
});

describe("checkSubtitles", () => {
  it("reports the row as shown and sends the order last", () => {
    const form = subtitleForm(TRACKS);
    form.order = [2, 0, 1];
    form.drafts[0] = { ...form.drafts[0], lang: " ", enabled: false };
    expect(checkSubtitles(TRACKS, form)).toEqual({
      errors: ["Track 2 has no language. Enter one, for example eng."],
      pairs: ["subs.0.lang=", "subs.0.enabled=false", "subs.order=2,0,1"],
    });
  });
});

describe("patchSubtitle", () => {
  it("renames a track that is only named after its language", () => {
    expect(patchSubtitle(subtitleDraft({ ...FR, name: "French SDH" }), { lang: "ger" }).name).toBe("German SDH");
    expect(patchSubtitle(subtitleDraft({ ...FR, name: "Forced signs" }), { lang: "ger" }).name).toBe("Forced signs");
    expect(patchSubtitle(subtitleDraft(FR), { lang: "ge" }).name).toBe("French");
  });
  it("keeps SDH in the name", () => {
    expect(patchSubtitle(subtitleDraft(FR), { sdh: true }).name).toBe("French SDH");
    expect(patchSubtitle(subtitleDraft({ ...FR, name: "French SDH" }), { sdh: false }).name).toBe("French");
  });
});

describe("moving rows", () => {
  it.each([
    [[1], -1, [1, 0, 2, 3]],
    [[0, 1], -1, [0, 1, 2, 3]],
    [[1, 2], 1, [0, 3, 1, 2]],
    [[0, 3], 1, [1, 0, 2, 3]],
  ] as const)("shiftRows %j by %d", (picked, delta, expected) =>
    expect(shiftRows([0, 1, 2, 3], new Set<number>(picked), delta)).toEqual(expected));

  it("drops a block before or after a row", () => {
    expect(dropRows([0, 1, 2, 3], new Set([0, 2]), { index: 3, position: "after" })).toEqual([1, 3, 0, 2]);
    expect(dropRows([0, 1, 2, 3], new Set([3]), { index: 0, position: "before" })).toEqual([3, 0, 1, 2]);
    expect(dropRows([0, 1], new Set([1]), { index: 1, position: "after" })).toEqual([0, 1]);
  });
});
