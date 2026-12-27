import { describe, expect, it } from "vitest";
import {
  addAudioArgs,
  audioArgs,
  compareArgs,
  edgesArgs,
  encodeArgs,
  finalCommand,
  muxArgs,
  removeSubtitlesArgs,
  runTestsArgs,
  setArgs,
  setVideoArgs,
} from "../filmCommands";

const DIR = "E:\\work\\Film";

describe("film command arguments", () => {
  it("builds CRF and bitrate tests with variants", () => {
    expect(runTestsArgs(DIR, "18,19", ["a:aq-mode=3"], "crf")).toEqual([
      "test", "18,19", "--variant", "a:aq-mode=3", "--dir", DIR,
    ]);
    expect(runTestsArgs(DIR, "12000", [], "bitrate")).toEqual(["test", "--abr", "12000", "--dir", DIR]);
  });

  it("builds encode options", () => {
    expect(encodeArgs(DIR, { crf: "19", noMux: true })).toEqual(["encode", "--dir", DIR, "--crf", "19", "--no-mux"]);
    expect(encodeArgs(DIR, { crf: null, noMux: false })).toEqual(["encode", "--dir", DIR]);
  });

  it("saves form pairs, with and without the script", () => {
    expect(setArgs(DIR, ["crf=19"])).toEqual(["set", "--dir", DIR, "crf=19"]);
    expect(setVideoArgs(DIR, ["crf=19"])).toEqual(["set", "--vpy", "--dir", DIR, "crf=19"]);
  });

  it("builds edges, audio, mux and subtitle commands", () => {
    expect(edgesArgs(DIR)).toEqual(["edges", "--dir", DIR]);
    expect(edgesArgs(DIR, "--view")).toEqual(["edges", "--view", "--dir", DIR]);
    expect(audioArgs(DIR)).toEqual(["audio", "--no-ask", "--dir", DIR]);
    expect(addAudioArgs(DIR, ["F:\\other\\CHN.mkv", "F:\\other\\USA.mkv"])).toEqual([
      "audio-add", "--dir", DIR, "--file", "F:\\other\\CHN.mkv", "--file", "F:\\other\\USA.mkv",
    ]);
    expect(muxArgs(DIR)).toEqual(["mux", "--no-ask", "--dir", DIR]);
    expect(muxArgs(DIR, true)).toEqual(["mux", "--no-ask", "--pgs", "--dir", DIR]);
    expect(muxArgs(DIR, false)).toEqual(["mux", "--no-ask", "--no-pgs", "--dir", DIR]);
    expect(removeSubtitlesArgs(DIR, [2, 0])).toEqual(["subs-remove", "--dir", DIR, "2", "0"]);
  });

  it("trims compare extras and drops empty lines", () => {
    expect(compareArgs(DIR, { baked: true, extras: [" F:\\a.mkv|A ", " "] })).toEqual([
      "compare", "--no-ask", "--baked", "F:\\a.mkv|A", "--dir", DIR,
    ]);
    expect(compareArgs(DIR, { update: true })).toEqual(["compare", "--no-ask", "--update", "--dir", DIR]);
    expect(compareArgs(DIR, { reupscaled: true })).toEqual(["reupscaled", "--dir", DIR]);
  });

  it("maps Final buttons to labels and commands", () => {
    const film = { path: DIR, finalName: "Film.mkv", tags: { imdb: "tt1", tmdb: "movie/2" } };
    expect(finalCommand(film, "teste")).toEqual({ label: "Build test table", args: ["teste", "--dir", DIR] });
    expect(finalCommand(film, "tags")?.args).toEqual(["tags", "tt1", "movie/2", "--tvdb", "", "--dir", DIR]);
    expect(finalCommand(film, "cll", { cllSet: true })?.args).toEqual([
      "cll", "--file", `${DIR}\\Film.mkv`, "--set", "--dir", DIR,
    ]);
    expect(finalCommand({ path: DIR }, "tags")).toBeNull();
    expect(finalCommand({ path: DIR }, "cll")).toBeNull();
    expect(finalCommand({}, "check")).toBeNull();
  });
});
