import { describe, expect, it } from "vitest";
import { actionProgress, actionStatus, formatElapsed, normalizeActionLog } from "../logText";

describe("normalizeActionLog", () => {
  it("collapses repeated progress lines for the same multi-word label", () => {
    const log = [
      "encode x264 [#---] 10%",
      "encode x264 [##--] 40%",
      "start",
      "encode x264 [###-] 70%",
    ].join("\r");
    expect(normalizeActionLog(log)).toBe("encode x264 [###-] 70%\nstart");
  });

  it("collapses ffmsindex indexing lines and drops mkvmerge GUI progress", () => {
    const log = [
      "Indexing, please wait... 10%",
      "Indexing, please wait... 90%",
      "done",
      "#GUI#progress 48%",
    ].join("\n");
    expect(normalizeActionLog(log)).toBe("Indexing, please wait... 90%\ndone");
  });

  it("keeps non-progress lines in order and trims trailing spaces", () => {
    expect(normalizeActionLog("alpha   \n\nbeta\r\ngamma")).toBe("alpha\nbeta\ngamma");
  });

  it("returns an empty string for whitespace-only input", () => {
    expect(normalizeActionLog("  \r\n \n")).toBe("");
  });
});

describe("actionProgress", () => {
  it("reads mkvmerge GUI progress from the last line", () => {
    expect(actionProgress("started\n#GUI#progress 48%")).toEqual({
      label: "mkvmerge",
      percent: 48,
    });
  });

  it("reads ffmsindex progress", () => {
    expect(actionProgress("Indexing, please wait... 82%")).toEqual({
      label: "Indexing",
      percent: 82,
    });
  });

  it("reads encoder and vspipe style progress with a decimal or frame suffix", () => {
    expect(actionProgress("encode x265 pass 1 [####-----] 45.5%")).toEqual({
      label: "encode x265 pass 1",
      percent: 45.5,
    });
    expect(actionProgress("encode x265 pass 2 [#####----] 5/250 62.4%")).toEqual({
      label: "encode x265 pass 2",
      percent: 62.4,
    });
  });

  it("clamps values and returns the latest progress line", () => {
    expect(actionProgress("encode x264 [##] 150%")).toEqual({
      label: "encode x264",
      percent: 100,
    });
    expect(actionProgress("encode x264 [#] 10%\nfilm mux\nencode x264 [##] 20%")).toEqual({
      label: "encode x264",
      percent: 20,
    });
  });

  it("returns null when no progress line is present", () => {
    expect(actionProgress("just some output\nno progress here")).toBeNull();
  });
});

describe("actionStatus", () => {
  it("keeps mkvmerge's elapsed and remaining values beside its percentage", () => {
    expect(
      actionStatus(
        " mkvmerge [####------------] 25/100 25.0% | elapsed 0:44 | remaining 2:13",
      ),
    ).toEqual({
      label: "mkvmerge",
      percent: 25,
      elapsed: "0:44",
      remaining: "2:13",
    });
  });

  it("describes audio conversion that prints elapsed time without a percent", () => {
    const log = [
      "deew ddp 1024  elapsed 0:00   ",
      "deew ddp 1024  elapsed 6:01   ",
      "     ",
      "-> 01.ec3",
      "audio done: 1/1 tracks",
    ].join("\r");
    expect(actionStatus(log)).toEqual({
      label: "deew ddp 1024",
      percent: null,
      elapsed: "6:01",
    });
  });

  it("names the BestSource file currently being indexed", () => {
    const log = [
      "compare: source + film.mkv",
      "1. 1920x1080  source.mkv",
      "2. 1920x1036  film.mkv",
      "  preparing BestSource index (may take a while): source.mkv",
      "  index ok: 164889 frames",
      "  preparing BestSource index (may take a while): film.mkv",
    ].join("\n");
    expect(actionStatus(log)).toEqual({
      label: "BestSource index",
      percent: null,
      detail: "film.mkv",
    });
  });

  it("tracks FFMS2 indexing with the current file and its percentage", () => {
    const indexing = [
      "  1. 1920x1080  01000.m2ts",
      "  indexing with FFMS2 (may take a while): 01000.m2ts",
      "Indexing, please wait... 12% ",
      "Indexing, please wait... 42% ",
    ].join("\n");
    expect(actionStatus(indexing)).toEqual({
      label: "FFMS2 index",
      percent: 42,
      detail: "01000.m2ts",
    });
    expect(actionStatus("  indexing with FFMS2 (may take a while): source.m2ts")).toEqual({
      label: "FFMS2 index",
      percent: null,
      detail: "source.m2ts",
    });
    expect(actionStatus(`${indexing}\n  FFMS2 index ok: 225768 frames`)).toEqual({
      label: "FFMS2 index ready",
      percent: null,
      detail: "225768 frames",
    });
  });

  it("names the file when FFMS2 falls back to BestSource", () => {
    const log = [
      "  using BestSource fallback: weird-source.m2ts",
      "  preparing BestSource index (may take a while): weird-source.m2ts",
    ].join("\n");
    expect(actionStatus(log)).toEqual({
      label: "BestSource index",
      percent: null,
      detail: "weird-source.m2ts",
    });
  });

  it("moves past a completed index and the old percentage to the latest phase", () => {
    const log = [
      "mkvmerge [########--------] 50.0% | elapsed 0:10 | remaining 0:10",
      "Final geometry: 1920x1036",
      "Script: D:\\films\\_work\\Film\\compare.vpy",
    ].join("\n");
    expect(actionStatus(log)).toEqual({
      label: "Opening VSView",
      percent: null,
      detail: "compare.vpy",
    });
    expect(actionStatus("index ok: 164889 frames")).toEqual({
      label: "BestSource index ready",
      percent: null,
      detail: "164889 frames",
    });
  });

  it("reads autocrop's indexing and measurement progress labels", () => {
    expect(
      actionStatus(
        "crop: measuring black bars on 60 frames (first run indexes the source, 1-3 min)...",
      ),
    ).toEqual({ label: "Crop: indexing source", percent: null });
    expect(
      actionStatus(
        " Crop: indexing source [####------------] 22/100 22.0% | elapsed 0:00 | remaining 0:00",
      ),
    ).toEqual({
      label: "Crop: indexing source",
      percent: 22,
      elapsed: "0:00",
      remaining: "0:00",
    });
    expect(
      actionStatus(
        " Crop: measuring black bars [###-------------] 12/60 20.0% | elapsed 0:04 | remaining 0:16",
      ),
    ).toEqual({
      label: "Crop: measuring black bars",
      percent: 20,
      elapsed: "0:04",
      remaining: "0:16",
    });
  });

  it("returns null for output with no recognized phase", () => {
    expect(actionStatus("just some output\nno progress here")).toBeNull();
  });
});

describe("formatElapsed", () => {
  it("formats short and long durations", () => {
    expect(formatElapsed(7000)).toBe("0:07");
    expect(formatElapsed(125000)).toBe("2:05");
    expect(formatElapsed(3725000)).toBe("1:02:05");
    expect(formatElapsed(-500)).toBe("0:00");
  });
});
