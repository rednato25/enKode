import { describe, expect, it } from "vitest";
import { TABS } from "../../data/fixtures";
import { testFilm } from "../../test/testFilm";
import { filmSettings } from "../filmSettings";
import { bitrateSummary, nextSentence, overviewSteps, subtitleNames } from "../overview";
import type { Film } from "../../data/types";

const PLAN = [
  "===============",
  " Frost.1970.1080p.BluRay.FLAC2.0.x264-Clear",
  "===============",
  "sursa : F:\\Ice.mkv",
  "tier  : transparent (CRF 18)",
  "x264  : CRF 18 --preset veryslow",
  "tune  : aq 3/0.8 · psy 1.0:0.0/- · ip/pb 1.3/1.2 · bf/ref 12/5  (film.json -> video.tune; film tune key=val)",
  "",
  "audio :",
  "  [1] FLAC        2.0  eng",
].join("\n");
const setting = (film: Parameters<typeof filmSettings>[0], label: string) =>
  filmSettings(film).find((row) => row.label === label);

describe("filmSettings", () => {
  it("shows film.json, and the plan only where it differs", () => {
    const film = testFilm(
      { video: { tune: { "aq-mode": 3, "aq-strength": 0.8, "psy-rd": "1.1:0.0", ipratio: 1.3, pbratio: 1.2, bframes: 12, ref: 5 } } },
      { bundle: { planTxt: PLAN }, state: { crf: 15.9 } },
    );
    expect(setting(film, "Rate")).toEqual({ label: "Rate", value: "CRF 15.9", planned: "CRF 18" });
    expect(setting(film, "Encoder")).toEqual({ label: "Encoder", value: "x264 veryslow" });
    expect(setting(film, "Tune")).toMatchObject({
      value: "aq 3/0.8, psy 1.1:0.0, ip/pb 1.3/1.2, bf/ref 12/5",
      planned: "psy 1.0:0.0",
    });
  });

  it("does not call 18 and 18.0 a difference", () => {
    const film = testFilm({}, { bundle: { planTxt: PLAN.replace(/CRF 18/g, "CRF 18.0") }, state: { crf: 18 } });
    expect(setting(film, "Rate")?.planned).toBeUndefined();
    expect(setting(film, "Tune")?.planned).toBeUndefined();
  });

  it("says when the source cannot be encoded", () => {
    const film = testFilm({ codec: "x265", info: { dv_profile: 5 } }, { state: { codec: "x265", hdr: true, dv: true } });
    expect(setting(film, "HDR")?.value).toBe("Dolby Vision P5, cannot be encoded");
  });

  it("describes HDR only for HDR films", () => {
    expect(setting(testFilm(), "HDR")).toBeUndefined();
    const film = testFilm(
      { codec: "x265", video: { max_cll: "770,204" }, info: { width: 3840, height: 2160, dv_profile: 7, dv_el: "FEL" } },
      { state: { codec: "x265", hdr: true, dv: true, bake: true } },
    );
    expect(setting(film, "HDR")?.value).toBe("Dolby Vision P7 FEL + HDR10, encoded as Dolby Vision P8.1 + HDR10");
    expect(setting(film, "Max CLL")?.value).toBe("770, 204");
    expect(setting(film, "FEL layer")?.value).toBe("baked into the picture");
  });
});

describe("overview", () => {
  it("says what the film waits for", () => {
    const film = testFilm();
    expect(nextSentence(film, null, true)).toBe("Ready to encode: CRF 20.");
    expect(nextSentence(film, 4, true)).toBe("The encode is number 4 in the queue.");
    expect(nextSentence({ ...film, hasTests: true }, null, true)).toContain("Choose the CRF");
    expect(nextSentence({ ...film, hasTests: true }, null, false)).toBe("Ready to encode: CRF 20.");
    expect(nextSentence({ ...film, nextKey: "done" }, null, true)).toBe("Everything is done.");
  });

  it("has no engine commands or file names in the steps", () => {
    const text = overviewSteps(testFilm()).map((step) => `${step.label}: ${step.detail}`);
    expect(text).toEqual([
      "Video: 1920×1040, cropped",
      "Tests: Not made",
      "Audio: 1 of 1 converted",
      "Subtitles: 1 of 1 included",
      "Mux: Not written yet",
      "Encode: CRF 20",
      "Final: Checks, comparison, description",
    ]);
  });

  it("lists the steps in the order of the tabs", () => {
    const tabs = TABS.map((tab) => tab.label);
    expect(tabs).toEqual(["Overview", "Video", "Tests", "Audio", "Subtitles", "Mux", "Encode", "Final"]);
    expect(overviewSteps(testFilm()).map((step) => step.label)).toEqual(tabs.slice(1));
  });

  it("shortens long subtitle lists", () => {
    const subs = Array.from({ length: 20 }, (_, index) => ({ file: `subs/${index}.srt`, lang: "en", name: `Name ${index}` }));
    expect(subtitleNames(testFilm({ subs }), 2)).toBe("Name 0, Name 1 and 18 more");
    expect(subtitleNames(testFilm({ subs: [] }))).toBe("None.");
  });

  it("shows the source and encoded video bitrates, not the whole file sizes", () => {
    const base = testFilm();
    const film: Film = {
      ...base,
      crfModel: { ...base.crfModel!, srcKbps: 19878 },
      encodeResult: { ...base.encodeResult!, kbps: 15153.93 },
      encodeKbps: undefined,
    };
    expect(bitrateSummary(film)).toEqual([
      { label: "Source video", value: "19 878 kb/s" },
      { label: "Encoded video", value: "15 154 kb/s, 76% of the source video" },
    ]);
  });
});
