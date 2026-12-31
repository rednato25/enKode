import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Film } from "../../data/types";
import { detectedLines, handWritten, lostLines } from "../../lib/dirtyLines";
import { checkVideoDraft, videoDraft } from "../../lib/videoForm";
import { fake } from "../../test/fakeBridge";
import { testFilm } from "../../test/testFilm";
import { VideoScreen } from "../VideoScreen";

const none = () => {};
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const video = (film: Film, props: object = {}) => (
  <VideoScreen
    film={film}
    busy={false}
    onSave={async () => true}
    onRunEdges={none}
    onClearEdges={none}
    onViewEdges={none}
    onViewSource={none}
    onPreviewCrop={none}
    onAnalyzeDeinterlace={none}
    onAnalyzeDeinterlaceThorough={none}
    onApplyDeinterlace={none}
    {...props}
  />
);

const FOUND = "clip = awf.bbmod(clip, top=0, bottom=0, left=3, right=0, thresh=100, blur=200)";
const MINE = "clip = my_own_fix(clip)";
const REPORT = ["edges: 1920x1080", "", "whole film:", `  ${FOUND}`, "", "frames 5-9:", "  pass"].join("\n");
const part = (auto: boolean) => ({ from: 5, to: 9, lines: [MINE], ...(auto ? { auto: true } : {}) });
const edgesFilm = (edges: string[], edge_ranges: object[] = []) => testFilm({ video: { filters: { edges, edge_ranges } } });

describe("what the crop measurement found", () => {
  // the crop of the test film is 0, 0, 20, 20
  const scan = (top: number) => ({ crop: [0, 0, top, top], varies: true, notes: ["top varies: 140 px on 80% of frames (IMAX)"] });

  it("says why bars are left in", () => {
    render(video(testFilm({ crop_scan: scan(20) })));
    expect(screen.getByText(/^Top varies: 140 px/)).toBeTruthy();
  });

  it("warns when the crop cuts a taller scene", () => {
    render(video(testFilm({ crop_scan: scan(0) })));
    expect(screen.getByText(/This crop cuts picture that some scenes have/)).toBeTruthy();
    expect(screen.queryByText(/^Top varies/)).toBeNull();
  });
});

describe("hand-written dirty lines", () => {
  const config = (edges: string[], ranges: object[] = []) => edgesFilm(edges, ranges).videoConfig!;

  it("reads what Detect found from edges.txt", () => {
    expect(detectedLines(REPORT)).toEqual([FOUND]);
    expect(detectedLines("Edges are clean, nothing to fix.")).toEqual([]);
    expect(detectedLines("")).toBeNull();
  });

  it("knows the user's fixes with edges.txt, and by their shape without it", () => {
    const changed = FOUND.replace("left=3", "left=2");
    expect(handWritten(config([FOUND]), REPORT)).toEqual({ whole: 0, parts: 0 });
    expect(handWritten(config([changed]), REPORT)).toEqual({ whole: 1, parts: 0 });
    expect(handWritten(config([changed, MINE], [part(false), part(true)]), null)).toEqual({ whole: 1, parts: 1 });
  });

  it("counts for Detect only what Detect replaces", () => {
    expect(lostLines({ whole: 0, parts: 2 }, "detect")).toBeNull();
    expect(lostLines({ whole: 0, parts: 2 }, "clear")).toBe("2 parts with their own fixes");
    expect(lostLines({ whole: 1, parts: 1 }, "clear")).toBe("1 fix for the whole film and 1 part with its own fixes");
    expect(lostLines({ whole: 0, parts: 0 }, "clear")).toBeNull();
  });

  it("asks before Clear and Detect lose them", async () => {
    const onRunEdges = vi.fn();
    const onClearEdges = vi.fn();
    const user = userEvent.setup();
    const film = edgesFilm([MINE]);
    fake.logs[`${film.path}\\edges.txt`] = REPORT;
    render(video(film, { onRunEdges, onClearEdges }));
    await user.click(button("Detect"));
    const ask = await screen.findByRole("dialog", { name: "Detect dirty lines again?" });
    expect(ask.textContent).toContain("1 fix for the whole film that you wrote");
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(onRunEdges).not.toHaveBeenCalled();
    await user.click(button("Clear"));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Clear" }));
    expect(onClearEdges).toHaveBeenCalledTimes(1);
  });

  it("does not ask when Detect wrote them all", async () => {
    const onRunEdges = vi.fn();
    const onClearEdges = vi.fn();
    const user = userEvent.setup();
    const film = edgesFilm([FOUND], [part(true)]);
    fake.logs[`${film.path}\\edges.txt`] = REPORT;
    render(video(film, { onRunEdges, onClearEdges }));
    await user.click(button("Detect"));
    await waitFor(() => expect(onRunEdges).toHaveBeenCalled());
    await user.click(button("Clear"));
    await waitFor(() => expect(onClearEdges).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("parts of the film", () => {
  const errors = (deinterlace: object | null, to: number) => {
    const film = testFilm({ video: { filters: { deinterlace, edges: [], edge_ranges: [{ from: 0, to, lines: ["pass"] }] } } });
    film.sourceInfo = { ...film.sourceInfo!, frames: 1000 };
    return checkVideoDraft(film, film.videoConfig!, videoDraft(film.videoConfig!)).errors;
  };

  it("count the frames of the encode, not of the source", () => {
    expect(errors(null, 999)).toEqual([]);
    expect(errors(null, 1000)[0]).toContain("the last frame of the film is 999");
    expect(errors({ method: "tivtc" }, 799)).toEqual([]);
    expect(errors({ method: "tivtc" }, 900)[0]).toContain("the last frame of the film is 799");
    expect(errors({ method: "qtgmc", fpsdivisor: 1 }, 1999)).toEqual([]);
  });
});

describe("Encoder details", () => {
  const section = () => document.querySelector<HTMLDetailsElement>(".encoderdetails")!;
  const summary = () => section().querySelector("summary")!.textContent;
  const tune = { "aq-mode": 3, "aq-strength": 0.8, "psy-rd": "1.0:0.0", ipratio: 1.3, pbratio: 1.2, bframes: 8, ref: 4 };

  it("stays closed and names only what differs from the defaults", () => {
    const view = render(video(testFilm({ video: { tune } })));
    expect(section().open).toBe(false);
    expect(summary()).toContain("all at the defaults");
    view.rerender(video(testFilm({ video: { tune: { ...tune, "aq-strength": 0.85 }, x265_extra: "--deblock -2:-2" } })));
    expect(summary()).toContain("aq-strength 0.85, --deblock -2:-2");
  });

  it("opens by itself on an error, which is shown there, and blocks Save", async () => {
    const user = userEvent.setup();
    render(video(testFilm({ video: { tune } })));
    await user.clear(screen.getByLabelText(/^B-frames/));
    expect(section().open).toBe(true);
    expect(within(section()).getByRole("alert").textContent).toBe("bframes is empty. Enter a value.");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(button("Save").disabled).toBe(true);
  });

  it("writes a flag field into the extra flags, once, with the one Save", async () => {
    const onSave = vi.fn(async (_pairs: string[]) => true);
    const user = userEvent.setup();
    render(video(testFilm({ video: { tune } }), { onSave }));
    await user.type(screen.getByLabelText(/^qcomp/), "0.7");
    expect(screen.getByLabelText<HTMLTextAreaElement>("Extra flags").value).toBe("--qcomp 0.7");
    expect(screen.getAllByRole("button", { name: /^Save/ })).toHaveLength(1);
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["x265_extra=--qcomp 0.7"]);
  });
});

describe("Deinterlace", () => {
  const scanned = (scan: object | null, deinterlace: object | null = null) =>
    testFilm({ video: { filters: { deinterlace } }, ...(scan ? { interlace_scan: scan } : {}) });
  const line = "Progressive, nothing to do";

  it("says that a 25 fps source was not analyzed, with the button to do it", async () => {
    const onAnalyzeDeinterlace = vi.fn();
    const film = scanned(null);
    render(video({ ...film, sourceInfo: { ...film.sourceInfo!, fps: "25/1" } }, { onAnalyzeDeinterlace }));
    expect(screen.queryByText(line)).toBeNull();
    expect(screen.getByText("Not analyzed")).toBeTruthy();
    await userEvent.setup().click(button("Analyze fields"));
    expect(onAnalyzeDeinterlace).toHaveBeenCalled();
  });

  it("is one line for a progressive film, and a card when there is something to decide", () => {
    const view = render(video(scanned(null)));
    expect(screen.getByText(line)).toBeTruthy();
    view.rerender(video(scanned({ text: "progressive", sure: true, recommended: null })));
    expect(screen.getByText(line)).toBeTruthy();
    view.rerender(video(scanned({ text: "mixed", sure: false, recommended: null })));
    expect(screen.queryByText(line)).toBeNull();
    view.rerender(video(scanned(null, { method: "qtgmc", tff: true })));
    expect(screen.queryByText(line)).toBeNull();
    expect(button("Analyze fields")).toBeTruthy();
  });
});
