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
});

it("never lets a resume encode over the finished video", () => {
  expect(encodeArgs("E:\\f", { crf: "18", noMux: false, resume: true, force: true })).toEqual([
    "encode", "--dir", "E:\\f", "--crf", "18", "--reuse-only",
  ]);
  expect(encodeArgs("E:\\f", { crf: "18", noMux: false })).not.toContain("--reuse-only");
});

describe("a finished video", () => {
  const film = () => testFilm({ video: { crf: 17 } }, {
    bundle: { encodeJson: JSON.stringify({ rc: "crf", crf: 16, preset: "slower", started: "2026-12-22 23:27", finished: "2026-12-23 01:02", stats: { frames: 10, fps: 1, kbps: 9000 } }) },
    state: { ...ready, crf: 17 },
  });
  const video = (rows: { label: string; value: string }[]) => rows.find((row) => row.label === "Video")?.value;

  it("is said to be overwritten by a new encode, but not by a resume or a mux", () => {
    const said = (mode: "encode" | "mux", scope = {}) => preflightReport(film(), mode, null, scope).warnings.join(" ");
    expect(said("encode")).toContain("The finished video is overwritten.");
    expect(said("encode", { noMux: true })).toContain("The finished video is overwritten.");
    expect(said("encode", { resume: true })).not.toContain("overwritten");
    expect(said("mux")).not.toContain("overwritten");
  });

  it("is shown with the CRF it was made with, not the one saved since", () => {
    expect(video(finalContents(film(), true))).toBe("x264, CRF 16, slower");
    expect(video(finalContents(film()))).toBe("x264, CRF 17, veryslow");
  });

  it("does not wait for audio or subtitles when the encode ends with the video", () => {
    const report = preflightReport(film(), "encode", check("ERROR: subs: a file is missing", 1), { noMux: true });
    expect(report.problems).toEqual([]);
    expect(report.warnings).toContain("subs: a file is missing");
  });
});
