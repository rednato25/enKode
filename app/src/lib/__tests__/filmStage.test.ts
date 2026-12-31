import { describe, expect, it } from "vitest";
import { DEMO_FILMS } from "../../data/fixtures";
import type { Film } from "../../data/types";
import { filmStage, nextStep } from "../filmStage";
import { estimateQueue, secondsPerTest, testCount } from "../queueEstimate";
import { matchesQuery, sidebarSections } from "../sidebarSections";

const film = (patch: Partial<Film>): Film => ({
  ...DEMO_FILMS[0],
  jobPhase: undefined,
  encode: undefined,
  hasTests: false,
  rateSet: undefined,
  testsAt: undefined,
  encodeRc: "crf",
  encodeCrf: 15.9,
  section: "working",
  nextKey: "encode",
  nextTab: "encode",
  ...patch,
});
const tested = { hasTests: true, testsAt: "2026-12-22 19:32:37" };
const known = { rateKnown: true };

describe("nextStep", () => {
  it.each<[string, Partial<Film>, Parameters<typeof nextStep>[1], string | undefined]>([
    ["no CRF chosen after the tests", tested, known, "Choose CRF"],
    ["CRF older than the tests", { ...tested, rateSet: "2026-12-22 10:00:00" }, known, "Choose CRF"],
    ["CRF chosen after the tests", { ...tested, rateSet: "2026-12-22 20:00:00" }, known, "Encode at CRF 15.9"],
    ["engine that does not record the choice", tested, { rateKnown: false }, "Encode at CRF 15.9"],
    ["already queued", tested, { ...known, place: { encode: 4 } }, "Queued #4"],
    ["running", { ...tested, jobPhase: "encode" }, known, "View encode"],
    ["2-pass", { encodeRc: "2pass", encodeBitrate: 11950 }, known, "Encode at 11 950 kb/s"],
    ["interrupted encode", { encode: { interrupted: true } as Film["encode"] }, known, "Start encode again"],
    ["audio is next, but the video is outdated", { nextKey: "audio", nextTab: "audio", videoReady: true, finalFreshness: { video_stale: true } as Film["finalFreshness"] }, known, "Check the encode"],
    ["IDs are typed on Mux", { nextKey: "tags", nextTab: "mux" }, known, "Add IDs"],
    ["everything done", { nextKey: "done", nextTab: "final" }, known, undefined],
  ])("%s", (_name, patch, context, label) => {
    expect(nextStep(film(patch), context)?.label).toBe(label);
  });
});

describe("filmStage", () => {
  it("puts a decision under Needs you, unless the film is queued", () => {
    expect(filmStage(film(tested), known)).toMatchObject({ section: "needsYou", label: "Choose CRF" });
    expect(filmStage(film(tested), { ...known, place: { encode: 2 } })).toMatchObject({
      section: "queued",
      label: "Queued #2",
    });
  });

  it("shows why the queue failed", () => {
    const failure = { raw: "", dir: "", folder: "", label: "Encode", reason: "mux failed: no space", at: null, log: null };
    expect(filmStage(film({}), { ...known, failure })).toMatchObject({ section: "needsYou", tone: "bad", label: "mux failed: no space" });
  });
});

describe("sidebarSections", () => {
  const episode = (n: number, patch: Partial<Film> = {}) =>
    film({ id: `Show.S01E0${n}.1080p`, title: `Show · S01E0${n}`, sourcePath: `F:\\Show\\Show.S01E0${n}.mkv`, ...patch });
  const single = film({ id: "Solo.1970", title: "Solo", sourcePath: "F:\\Solo.mkv", section: "finished", nextKey: "done" });
  const stage = (item: Film) => filmStage(item, known);

  it("keeps a series together where its most urgent episode belongs", () => {
    const sections = sidebarSections([single, episode(2, { jobPhase: "audio" }), episode(1, tested)], stage);
    expect(sections.map((section) => [section.title, section.count])).toEqual([["Needs you", 1], ["Finished", 1]]);
    expect(sections[0].groups[0]).toMatchObject({ title: "Show", summary: "1 needs you, 1 running" });
    expect(sections[0].groups[0].rows.map((row) => row.film.id)).toEqual(["Show.S01E01.1080p", "Show.S01E02.1080p"]);
  });

  it("finds films by folder, source and several words", () => {
    expect(matchesQuery(episode(2), "s01e02 show")).toBe(true);
    expect(matchesQuery(single, "solo 1971")).toBe(false);
  });
});

const LOG = [
  "[2026-12-22 19:06:37] [4 remaining] Berlin  (x264, CRF 18)  [tests: CRF 17,18,19]",
  "[2026-12-22 19:06:37]   tests: CRF 17,18,19",
  "[2026-12-22 19:33:55]   Berlin: DONE in 27.0 min",
  "[2026-12-22 23:27:38] [4 remaining] Rassvet  (x264, CRF 16)",
  "[2026-12-23 01:04:56]   Rassvet: DONE in 97.3 min",
].join("\n");

describe("estimateQueue", () => {
  const video = { ...DEMO_FILMS[0].videoConfig!, width: 1000, height: 1000, preset: "veryslow", bake: false };
  const done = film({
    id: "done",
    videoConfig: video,
    encodeResult: { ...DEMO_FILMS[0].encodeResult, frames: 1000, fps: 10, crf: 16, bitrate: null, preset: "veryslow" } as Film["encodeResult"],
  });
  const next = film({ id: "next", videoConfig: video, sourceInfo: { width: 1000, height: 1000, frames: 36_000 } });
  const now = new Date(2026, 11, 23, 12, 0).getTime();

  it("reads the time per test from the queue log and ignores encodes", () => {
    expect(secondsPerTest(LOG)).toBe(540);
    expect(testCount({ value: "17,18", variants: ["a: x=1"] })).toBe(4);
    expect(secondsPerTest("")).toBeNull();
  });

  it("chains the jobs", () => {
    const jobs = [
      { film: next, test: undefined, active: false },
      { film: next, test: { mode: "crf" as const, value: "17,18", variants: [] }, active: false },
    ];
    const { rows, finishAt } = estimateQueue({ jobs, films: [done, next], log: LOG, now });
    expect(rows.map((row) => row.seconds)).toEqual([3780, 1080]);        // with audio and mux
    expect(finishAt).toBe(now + 4860 * 1000);
  });

  it("counts the light levels that still have to be measured", () => {
    const hdr = film({ ...next, id: "hdr", hasHdr: true, videoConfig: { ...video, cll_mode: "full", max_cll_from: "rpu_10s" } as Film["videoConfig"] });
    const seconds = (item: Film) => estimateQueue({ jobs: [{ film: item, test: undefined, active: false }], films: [done, item], log: LOG, now }).rows[0].seconds;
    expect(seconds(hdr)).toBe(3780 + 36_000 / 20);
    expect(seconds({ ...hdr, videoConfig: { ...hdr.videoConfig!, max_cll_from: "measured" } })).toBe(3780);
  });

  it("gives no time at all after a job without an estimate", () => {
    const jobs = [
      { film: undefined, test: undefined, active: false },
      { film: next, test: undefined, active: false },
    ];
    const { rows, finishAt } = estimateQueue({ jobs, films: [done, next], log: LOG, now });
    expect(rows).toEqual([{ seconds: null, finishAt: null }, { seconds: 3780, finishAt: null }]);
    expect(finishAt).toBeNull();
  });
});
