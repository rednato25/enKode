import { describe, expect, it } from "vitest";
import {
  dottedTitle,
  EMPTY_PARTS,
  joinReleaseName,
  nameProblems,
  numberEpisodes,
  parseEpisode,
  parseSeason,
  rowName,
  type NameRow,
} from "../releaseName";

/** What suggest-names really returns for "Road to Harbin\ep1.mkv". */
const EP1: NameRow = {
  ...EMPTY_PARTS,
  src: "E:\\mine\\Road to Harbin\\ep1.mkv",
  title: "Road.to.Harbin",
  season: "S01",
  episode: "E01",
  resolution: "1080p",
  source: "BluRay",
  audio: "FLAC2.0",
  codec: "x264",
  group: "Clear",
  reading: false,
  error: null,
  typedName: null,
};
const NONE = new Set<string>();
const texts = (rows: NameRow[], existing: ReadonlySet<string> = NONE) =>
  nameProblems(rows, existing).map((problems) => problems.map((problem) => problem.text));

describe("joinReleaseName", () => {
  it("joins like the engine and leaves empty parts out", () => {
    expect(joinReleaseName(EP1)).toBe("Road.to.Harbin.S01E01.1080p.BluRay.FLAC2.0.x264-Clear");
    expect(
      joinReleaseName({ ...EP1, year: "1985", episode: "E01-E02", edition: "Directors.Cut", hdr: "DV.HDR10", codec: "x265" }),
    ).toBe("Road.to.Harbin.1985.S01E01-E02.Directors.Cut.1080p.BluRay.DV.HDR10.FLAC2.0.x265-Clear");
  });
});

describe("typed parts", () => {
  it.each([
    ["Road to Harbin", "Road.to.Harbin"],
    ["Mission: Impossible ", "Mission.Impossible."],
    ["  A..B/C", "A.BC"],
  ])("dots the title %j", (text, value) => expect(dottedTitle(text)).toBe(value));

  it.each([
    ["1", "S01"],
    ["s2", "S02"],
    ["", ""],
    ["x", null],
  ])("reads the season %j", (text, value) => expect(parseSeason(text)).toBe(value));

  it.each([
    ["1", "E01"],
    ["E07", "E07"],
    ["1-2", "E01-E02"],
    ["E01-E02", "E01-E02"],
    ["120", "E120"],
    ["", ""],
    ["one", null],
  ])("reads the episode %j", (text, value) => expect(parseEpisode(text)).toBe(value));

  it("reads half-typed parts in the name", () => {
    expect(rowName({ ...EP1, title: "Fight.for.", season: "1", episode: "2" })).toMatch(/^Fight\.for\.S01E02\.1080p/);
  });

  it("numbers the rows from the first episode", () => {
    expect(numberEpisodes("9", 3)).toEqual(["E09", "E10", "E11"]);
    expect(numberEpisodes("", 2)).toEqual(["", ""]);
    expect(numberEpisodes("x", 2)).toBeNull();
  });
});

describe("nameProblems", () => {
  const good = { ...EP1, year: "1985" };

  it("accepts a complete name and says when the year is missing", () => {
    expect(texts([good])).toEqual([[]]);
    expect(nameProblems([EP1], NONE)[0]).toEqual([{ text: "No year in the name.", blocking: false }]);
  });

  it("finds duplicates and existing films, without caring about case", () => {
    expect(texts([good, { ...good, title: "road.to.harbin" }])).toEqual([
      ["Same name as film 2."],
      ["Same name as film 1."],
    ]);
    expect(texts([good], new Set([joinReleaseName(good).toLowerCase()]))).toEqual([
      ["A film with this name already exists."],
    ]);
  });

  it("flags a leftover extension and wrong parts", () => {
    expect(texts([{ ...good, title: "ep1.mkv" }])).toEqual([['".mkv" is left over from the file name.']]);
    expect(texts([{ ...good, year: "85", season: "x", episode: "" }])[0]).toHaveLength(3);
    expect(texts([{ ...good, title: "" }])).toEqual([["Enter a title."]]);
  });

  it("waits for rows that are still read and reports unreadable files", () => {
    expect(texts([{ ...good, reading: true }, good])).toEqual([[], []]);
    expect(texts([{ ...good, error: "no video track" }])).toEqual([["Cannot be used: no video track"]]);
  });

  it("checks a typed name instead of the parts", () => {
    expect(texts([{ ...EP1, typedName: "My.Film.2020-Clear" }])).toEqual([[]]);
    expect(texts([{ ...EP1, typedName: "a:b" }])[0]).toHaveLength(1);
  });

  it("refuses HDR with x264", () => {
    const [problems] = nameProblems([{ ...good, hdr: "HDR10" }], new Set());
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ blocking: true, text: expect.stringContaining("x264 loses the HDR") });
    expect(nameProblems([{ ...good, hdr: "HDR10", codec: "x265" }], new Set())).toEqual([[]]);
  });
});
