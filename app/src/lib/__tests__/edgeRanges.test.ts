import { describe, expect, it } from "vitest";
import { testFilm } from "../../test/testFilm";
import { checkVideoDraft, videoDraft, type EdgeRangeDraft } from "../videoForm";

const film = testFilm({});
const config = { ...film.videoConfig!, edgeRanges: [{ from: 0, to: 99, lines: ["clip = a(clip)"], auto: true }] };
const check = (edgeRanges: EdgeRangeDraft[]) => checkVideoDraft(film, config, { ...videoDraft(config), edgeRanges });
const range = (from: string, to: string, lines = "clip = b(clip)") => ({ from, to, lines, auto: false });

describe("dirty lines on some frames", () => {
  it("saves nothing while nothing changed", () => {
    expect(check(videoDraft(config).edgeRanges).pairs).toEqual([]);
  });

  it("sends every part, and says which are Detect's", () => {
    const { pairs, errors } = check([...videoDraft(config).edgeRanges, range(" 100", "250 ", "clip = b(clip)\n\n")]);
    expect(errors).toEqual([]);
    expect(pairs).toEqual([
      'edge_ranges=[{"from":0,"to":99,"lines":["clip = a(clip)"],"auto":true},{"from":100,"to":250,"lines":["clip = b(clip)"]}]',
    ]);
  });

  it.each([
    [[range("", "9")], "enter two frame numbers"],
    [[range("9", "3")], "comes before the first"],
    [[range("0", "9", " ")], "enter a fix"],
    [[range("50", "90"), range("0", "50")], "overlap"],
    [[range("0", "999999999")], "the last frame of the film is"],
  ])("explains a mistake %#", (ranges, text) => {
    expect(check(ranges).errors.join(" ")).toContain(text);
  });
});