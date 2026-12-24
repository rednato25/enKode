import { describe, expect, it } from "vitest";
import { encodeArgs } from "../../app/filmCommands";
import { testFilm } from "../../test/testFilm";
import { finalContents, preflightReport } from "../preflight";

const check = (stdout: string, code = 0) => ({ code, stdout, stderr: "" });
const ready = { encode: { running: false, started: null, finished: null, stats: null, video_ready: true, final: false } };

describe("preflightReport", () => {
  it("is empty for a film that is ready", () => {
    expect(preflightReport(testFilm({}, { state: ready }), "mux", check("film check: all good"))).toEqual({
      problems: [],
      warnings: [],
    });
  });

  it("stops on engine errors and on a check that failed without a reason", () => {
    const film = testFilm();
    const report = preflightReport(film, "queue", check("WARNING: no tags\nERROR: HLG source: only HDR10\n", 1));
    expect(report).toEqual({ problems: ["HLG source: only HDR10"], warnings: ["no tags"] });
    expect(preflightReport(film, "encode", check("Traceback", 2)).problems).toEqual([
      "The film check failed (code 2). Traceback",
    ]);
  });

  it("needs video and converted audio only for a mux", () => {
    const film = testFilm({}, { bundle: { audioFiles: [] }, state: { encode: { ...ready.encode, video_ready: false } } });
    expect(preflightReport(film, "mux", null).problems).toEqual([
      "The video is not encoded yet. Encode it first.",
      "1 audio track not converted: Original Mix. Run audio first.",
    ]);
    expect(preflightReport(film, "encode", null).problems).toEqual([]);
  });

  it("names missing subtitle files in every mode", () => {
    const film = testFilm({}, { bundle: { subtitleFiles: [] } });
    expect(preflightReport(film, "queue", null).problems[0]).toContain("1 subtitle file missing: subs/film.eng.srt");
  });
});

it("lists what the final will hold", () => {
  const rows = Object.fromEntries(finalContents(testFilm()).map((row) => [row.label, row.value]));
  expect(rows).toEqual({
    Video: "x264, CRF 20, veryslow",
    Audio: "Original Mix (DD+)",
    Subtitles: "English",
    Chapters: "yes",
    IDs: "tt1234567, movie/42",
  });
});

it("encodes a finished film again only with --force", () => {
  expect(encodeArgs("E:\\f", { crf: "18", noMux: false, force: true })).toEqual(["encode", "--dir", "E:\\f", "--crf", "18", "--force"]);
  expect(encodeArgs("E:\\f", { crf: "18", noMux: false, resume: true })).not.toContain("--force");
});
