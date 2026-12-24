import { describe, expect, it } from "vitest";
import {
  buildNewFilmArgs,
  defaultAfterCreate,
  isNewFilmVideo,
  isValidNewFilmBitrate,
  isValidNewFilmCrf,
  newVideos,
  tierGroup,
  type NewFilmSettings,
} from "../newFilm";

const SETTINGS: NewFilmSettings = {
  codec: "x264",
  tier: "transparent",
  preset: "veryslow",
  crf: "19",
  bitrate: "11950",
  after: "nothing",
  tests: "auto",
  runEdges: true,
  openAfter: false,
  copyFrom: "",
};
const E1 = { src: "C:\\in\\ep1.mkv", name: "Show.S01E01.1080p.x264-Clear" };
const E2 = { src: "C:\\in\\ep2.mkv", name: null };
const BASE = ["--no-ask", "--codec", "x264", "--tier", "transparent", "--crf", "19", "--preset", "veryslow"];
const args = (patch: Partial<NewFilmSettings> = {}, sources = [E1, E2], plan = true) =>
  buildNewFilmArgs(sources, { ...SETTINGS, ...patch }, plan);

describe("values", () => {
  it("validates the CRF and the bitrate", () => {
    expect(["19.9", "0", "51"].every(isValidNewFilmCrf)).toBe(true);
    expect(["52", "", "x"].some(isValidNewFilmCrf)).toBe(false);
    expect(["11950", " 11000 "].every(isValidNewFilmBitrate)).toBe(true);
    expect(["0", "11.5", "fast"].some(isValidNewFilmBitrate)).toBe(false);
  });

  it("queues tests by default for Transparent only, and never an encode", () => {
    expect(defaultAfterCreate("transparent", true)).toBe("tests");
    expect(defaultAfterCreate("transparent", false)).toBe("nothing");
    expect(defaultAfterCreate("compact", true)).toBe("nothing");
  });
});

describe("newVideos", () => {
  it("keeps the order, drops repeated paths and other file types", () => {
    expect(
      newVideos(["C:\\Shows\\Show.S01E01.mkv"], ["c:/shows/show.s01e01.mkv", "C:\\Shows\\E2.MP4", "C:\\notes.txt", "C:\\Shows\\e2.mp4"]),
    ).toEqual(["C:\\Shows\\E2.MP4"]);
    expect(isNewFilmVideo("episode.MKV")).toBe(true);
  });
});

describe("buildNewFilmArgs", () => {
  it("sends the names as a plan, also for one film", () => {
    expect(args()).toEqual(["newbatch", "--plan", JSON.stringify([E1, { src: E2.src }]), ...BASE]);
    expect(args({}, [E1]).slice(0, 3)).toEqual(["newbatch", "--plan", JSON.stringify([E1])]);
  });

  it("adds what happens after creating", () => {
    expect(args({ after: "tests", tests: "17,18" }).slice(-2)).toEqual(["--queue-tests", "17,18"]);
    expect(args({ after: "encode" }).slice(-1)).toEqual(["--queue"]);
    expect(args()).not.toContain("--queue");
    expect(args({ copyFrom: "E:\\work\\A", runEdges: false }).slice(-3)).toEqual(["--no-edges", "--copy-from", "E:\\work\\A"]);
  });

  it("uses the bitrate for Compact", () => {
    const compact = args({ tier: "compact" });
    expect(compact).toContain("--bitrate");
    expect(compact).not.toContain("--crf");
  });

  it("names films after the groups of the user, and lets the engine choose", () => {
    expect(tierGroup("compact")).toBe("Small");
    const mine = { TINY: "compact", FULL: "transparent", WEB: "any" } as const;
    expect([tierGroup("compact", mine), tierGroup("transparent", mine)]).toEqual(["TINY", "FULL"]);
    expect(tierGroup("compact", { ONE: "any" })).toBe("ONE");
    expect(args()).not.toContain("--group");
  });

  it("falls back to the old commands on an older engine", () => {
    expect(args({}, [E1], false)).toEqual(["new", E1.src, "--name", E1.name, ...BASE]);
    expect(args({}, [E1, E2], false).slice(0, 4)).toEqual(["newbatch", E1.src, E2.src, "--no-ask"]);
  });
});
