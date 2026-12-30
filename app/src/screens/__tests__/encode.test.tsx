import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Film } from "../../data/types";
import { testFilm } from "../../test/testFilm";
import { EncodeScreen } from "../EncodeScreen";
import { EncodeStartScreen } from "../EncodeStartScreen";
import { TestsScreen } from "../TestsScreen";

const none = () => {};
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const noButton = (name: string | RegExp) => expect(screen.queryByRole("button", { name })).toBeNull();
const idleQueue = { position: null, count: 0, running: false, paused: false, working: false };

const TABLE = [
  "test                        kb/s   QP I   QP P   QP B    ratio    VMAF  5% low",
  "crf_16                     17995  16.33  17.04  18.39     0.98   98.10   95.38",
  "crf_17                     15390  17.35  18.07  19.43     0.79   97.68   94.70",
  "crf_17_aq07 *              15100  17.35  18.07  19.43     0.78   97.60   94.60",
  "  recommended by tests : CRF 15.9  -> for the full film ~18700 kb/s, QP B ~18.4, ratio ~1.00",
].join("\n");
const tested = (crf: number, state: object = {}, testsChecksJson?: string) =>
  testFilm(
    { video: { crf } },
    {
      bundle: {
        testsResultTxt: TABLE,
        testsVariantsJson: JSON.stringify({ crf_17_aq07: ["aq-strength=0.7"] }),
        testsCrfPointsJson: JSON.stringify({ src_kbps: 30431, points: [[16, 17995, 18.39], [17, 15390, 19.43]] }),
        ...(testsChecksJson ? { testsChecksJson } : {}),
      },
      state: {
        crf,
        tests: { logs: ["crf_16.log"], has_results: true, at: "2026-12-22 20:00:00" },
        encode: { running: false, started: null, finished: null, stats: null, video_ready: false, final: false },
        ...state,
      },
    },
  );

describe("EncodeStartScreen", () => {
  const start = (film: Film, props: object = {}) => (
    <EncodeStartScreen
      film={film}
      films={[film]}
      busy={false}
      rateKnown
      queue={idleQueue}
      onStart={none}
      onQueue={none}
      onOpenQueue={none}
      onOpenTests={none}
      onOpenVideo={none}
      {...props}
    />
  );
  const field = () => screen.getByLabelText<HTMLInputElement>("CRF");

  it("follows the CRF of the film until the user types", async () => {
    const user = userEvent.setup();
    const view = render(start(tested(19)));
    view.rerender(start(tested(15.9)));
    expect(field().value).toBe("15.9");
    await user.clear(field());
    await user.type(field(), "16.4");
    view.rerender(start(tested(17)));
    expect(field().value).toBe("16.4");
  });

  it("predicts bitrate and size for the typed CRF", async () => {
    const user = userEvent.setup();
    render(start(tested(16)));
    const bitrate = () => screen.getByText("Bitrate").nextSibling?.textContent;
    const before = bitrate();
    await user.clear(field());
    await user.type(field(), "18");
    expect(before).toMatch(/^~18 \d{3} kb\/s$/);
    expect(bitrate()).toMatch(/^~13 \d{3} kb\/s$/);
    await user.clear(field());
    expect(button("Start encode").disabled).toBe(true);
  });

  it("starts when nothing runs and queues when something does", async () => {
    const onStart = vi.fn();
    const onQueue = vi.fn();
    const user = userEvent.setup();
    const view = render(start(tested(16), { onStart, onQueue }));
    expect(button("Start encode").className).toContain("primary");
    await user.click(button("Start encode"));
    expect(onStart).toHaveBeenCalledWith({ crf: "16", noMux: false });

    view.rerender(start(tested(16), { onStart, onQueue, blockedReason: "Another job is running." }));
    noButton("Start encode");
    expect(button("Add to queue").className).toContain("primary");
    await user.click(button("Add to queue"));
    expect(onQueue).toHaveBeenCalledWith({ crf: "16" });

    view.rerender(start(tested(16), { queue: { ...idleQueue, position: 4, count: 5, running: true } }));
    noButton("Add to queue");
    expect(screen.getByRole("status").textContent).toContain("Queued, number 4.");
  });

  it("does not offer an encode the engine refuses", () => {
    const film = testFilm({ codec: "x265", info: { dv_profile: 5 } }, { state: { codec: "x265", hdr: true, dv: true } });
    render(start(film));
    expect(screen.getByRole("alert").textContent).toContain("profile 5");
    expect(button("Start encode").disabled).toBe(true);
  });
});

describe("TestsScreen", () => {
  const onRunTests = vi.fn();
  const onQueueTests = vi.fn();
  const onUseCrf = vi.fn(async () => true);
  const onStartEncode = vi.fn();
  const onUseSettings = vi.fn(async () => true);
  const tests = (film: Film, props: object = {}) => (
    <TestsScreen
      film={film}
      films={[film]}
      busy={false}
      sampleSupported={false}
      autoSupported
      rateKnown
      queue={idleQueue}
      onRunTests={onRunTests}
      onQueueTests={onQueueTests}
      onBuildTable={none}
      onOpenVsView={none}
      onUseCrf={onUseCrf}
      onUseSettings={onUseSettings}
      onStartEncode={onStartEncode}
      onQueueEncode={none}
      onOpenQueue={none}
      {...props}
    />
  );

  it("fills in the recommendation but saves only what the user confirms", async () => {
    const user = userEvent.setup();
    render(tests(tested(19)));
    expect(screen.getByLabelText<HTMLInputElement>("CRF").value).toBe("15.9");
    noButton("Start encode");
    expect(onUseCrf).not.toHaveBeenCalled();
    await user.click(button("Use CRF 15.9"));
    expect(onUseCrf).toHaveBeenCalledWith("15.9");
    expect(onStartEncode).not.toHaveBeenCalled();
  });

  it("offers every measured CRF, and the settings of a variant", async () => {
    const user = userEvent.setup();
    const film = tested(19);
    render(tests(film));
    await user.click(button("Use CRF 17"));
    expect(onUseCrf).toHaveBeenLastCalledWith("17");
    await user.click(button("Use the settings of CRF 17, aq07"));
    expect(onUseSettings).toHaveBeenCalledWith(film.tests!.rows[2]);
  });

  it("labels the row nearest to the recommendation", () => {
    const { container } = render(tests(tested(19)));
    const marked = container.querySelectorAll("tr.rec");
    expect(marked).toHaveLength(1);
    expect(marked[0].textContent).toMatch(/^CRF 16nearest to the recommendation/);
    expect(screen.queryByText(/^No recommendation/)).toBeNull();
  });

  const untold = (rows: [number, number, number, string][]) =>
    testFilm(
      { video: { crf: 18 } },
      {
        bundle: {
          testsResultTxt: [
            "test  kb/s  QP I  QP P  QP B  ratio  VMAF  5% low",
            ...rows.map(([crf, kbps, qpB, ratio]) => `crf_${crf} ${kbps} 19.00 20.00 ${qpB} ${ratio} 95.00 92.00`),
          ].join("\n"),
          testsCrfPointsJson: JSON.stringify({
            src_kbps: 35153,
            points: rows.map(([crf, kbps, qpB]) => [crf, kbps, qpB]),
            recommended: null,
          }),
        },
        state: { crf: 18, tests: { logs: ["crf_18.log"], has_results: true } },
      },
    );

  it("says why nothing is recommended, and marks no row", () => {
    const film = untold([[17, 54128, 21.62, "2.50"], [18, 52098, 22.04, "2.36"], [19, 48169, 22.82, "2.11"]]);
    const { container } = render(tests(film));
    expect(container.querySelector("tr.rec, .testmark")).toBeNull();
    expect(screen.getByText("No recommendation: the ratio stays above 1.0 at every tested CRF.")).toBeTruthy();
    const ratio = screen.getByText("1.0 or more = enough bits").parentElement!;
    expect(ratio.title).toBe("kb/s ÷ 1000 ÷ QP B. 1.0 and up means enough bits, below 1.0 too few.");
    expect(screen.getByRole("columnheader", { name: "Ratio" }).title).toBe(ratio.title);
  });

  it("does not claim a ratio above 1.0 when it is below", () => {
    const film = untold([[17, 3000, 21.62, "0.14"], [18, 2800, 22.04, "0.13"], [19, 2600, 22.82, "0.11"]]);
    const { container } = render(tests(film));
    expect(container.querySelector("tr.rec")).toBeNull();
    expect(screen.queryByText(/^No recommendation/)).toBeNull();
  });

  it("shows each test's B-frames histogram tail and warns above 5%", () => {
    const variant = () => screen.getAllByRole("row").find((item) => item.textContent?.includes("aq07"))!;
    const { unmount } = render(tests(tested(19)));
    expect(within(variant()).getByText("same as the film settings at this bitrate").title).toContain("−0.03 VMAF");
    unmount();

    const checks = JSON.stringify({
      version: 1,
      tests: {
        crf_16: { bframes: { limit: 8, hit: 9.0, buckets: [1, 2, 3, 4, 5, 6, 7, 8, 9] } },
        crf_17: { bframes: { limit: 8, hit: 4.0, buckets: [1, 2, 3, 4, 5, 6, 7, 8, 4] } },
      },
    });
    render(tests(tested(19, {}, checks)));
    expect(screen.getByRole("columnheader", { name: "B-frames" })).toBeTruthy();
    const hot = screen.getByRole("row", { name: /^CRF 16/ });
    expect(hot.textContent).toContain("9.0% at 8");
    expect(within(hot).getByText("9.0% at 8").className).toContain("hot");
    expect(screen.getByRole("row", { name: /^CRF 17 / }).textContent).toContain("4.0% at 8");
    expect(screen.getByText("B-frames 8: 9.0% reached the limit — try 10–12")).toBeTruthy();
  });

  it("marks tests made with old settings and does not let them recommend a CRF", () => {
    const checks = JSON.stringify({
      version: 1,
      tests: { crf_17: { settings_changed: ["bframes 8 -> 12"], bframes: { limit: 8, hit: 9.3, buckets: [1, 2, 3, 4, 5, 6, 7, 8, 9.3] } } },
    });
    render(tests(tested(19, {}, checks)));
    const row = screen.getAllByRole("row").find((item) => item.textContent?.startsWith("CRF 17") && !item.textContent.includes("aq07"))!;
    expect(row.textContent).toContain("old settings");
    expect(within(row).getByText("old settings").title).toContain("bframes 8 -> 12");
    expect(screen.getByText(/were made with other settings than the film has now/).textContent).toContain("bframes 8 -> 12");
    noButton("Use CRF 17");
    expect(screen.getByRole("status").textContent).toContain("old settings");
    expect(screen.getByRole("status").textContent).not.toContain("try 10–12");
  });

  it("leads to the encode once a CRF was chosen after the tests", () => {
    const film = tested(17, { rate_set: "2026-12-22 21:00:00" });
    const view = render(tests(film));
    expect(within(screen.getByRole("table")).getByText("In use")).toBeTruthy();
    expect(button("Start encode").className).toContain("primary");
    view.rerender(tests(film, { blockedReason: "Another job is running." }));
    noButton("Start encode");
    expect(button("Add to queue").className).toContain("primary");
  });

  const encodedAt = (made: number, saved: number) => ({
    ...tested(saved, { rate_set: "2026-12-22 21:00:00" }),
    videoReady: true,
    encodeResult: { crf: made, bitrate: null, frames: 1, fps: 1, kbps: 18000, qpB: 18.4, elapsed: null },
  });

  it("says a CRF was used only when the finished video has it", () => {
    const view = render(tests(encodedAt(17, 17)));
    expect(screen.getByText("Used for the encode")).toBeTruthy();
    expect(within(screen.getByRole("table")).getByText("Encoded")).toBeTruthy();
    view.rerender(tests(encodedAt(16, 17)));
    expect(screen.queryByText("Used for the encode")).toBeNull();
    expect(screen.getByText("Saved; needs a new encode").title).toBe("The finished video has CRF 16.");
    const row = screen.getByRole("row", { name: /^CRF 17 / });
    expect(row.textContent).toContain("Saved");
    expect(row.textContent).not.toContain("In use");
  });

  it("offers both CRFs when the 75% limit leaves too few bits", async () => {
    const user = userEvent.setup();
    const film = tested(19);
    const points = { src_kbps: 20000, points: [[16, 17995, 18.39], [17, 15390, 19.43]], recommended: 17.1, ratio_crf: 15.9, limited: true };
    const limited = testFilm(
      { video: { crf: 19 } },
      {
        bundle: { testsResultTxt: TABLE.replace("CRF 15.9  -> for the full film ~18700 kb/s, QP B ~18.4, ratio ~1.00", "CRF 17.1  -> for the full film ~15151 kb/s, QP B ~19.5, ratio ~0.77"), testsCrfPointsJson: JSON.stringify(points) },
        state: { crf: 19, tests: { logs: ["crf_16.log"], has_results: true, at: "2026-12-22 20:00:00" }, encode: { running: false, started: null, finished: null, stats: null, video_ready: false, final: false } },
      },
    );
    const view = render(tests(limited));
    expect(screen.getByText(/^This source does not compress well\. CRF 17\.1 stays under 75% of the source, but gives too few bits/)).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("radio", { name: /CRF 17\.1.*recommended/ }).checked).toBe(true);
    await user.click(screen.getByRole("radio", { name: /CRF 15\.9/ }));
    expect(screen.getByLabelText<HTMLInputElement>("CRF").value).toBe("15.9");
    expect(screen.getByText(/keeping the remux may make more sense/)).toBeTruthy();
    await user.click(button("Use CRF 15.9"));
    expect(onUseCrf).toHaveBeenLastCalledWith("15.9");
    expect(document.body.textContent).not.toMatch(/lower the CRF|lower CRF/);
    view.rerender(tests(film));
    expect(screen.queryByText(/does not compress well/)).toBeNull();
  });

  it("runs tests when free, queues them while anything runs, and knows auto", async () => {
    const user = userEvent.setup();
    const film = testFilm({}, { bundle: { planTxt: "film test 18,19" } });
    const view = render(tests(film));
    await user.click(button("Run tests"));
    expect(onRunTests).toHaveBeenCalledWith("18,19", [], "crf", undefined);
    await user.click(button("Auto"));
    view.rerender(tests(film, { blockedReason: "Another job is running." }));
    await user.click(button("Queue tests"));
    expect(onQueueTests).toHaveBeenCalledWith("auto", [], "crf", undefined);
  });
});

describe("EncodeScreen", () => {
  const encodeJson = JSON.stringify({
    codec: "x264", rc: "crf", crf: 16, started: "2026-12-22 23:27", finished: "2026-12-23 01:02",
    stats: { frames: 127609, fps: 22.49, kbps: 18246.98, b_qp: 18.25 },
  });
  const finished = (final: boolean, x264LogTail: string | null = null) => {
    const base = tested(16);
    void base;
    return testFilm(
      {},
      {
        bundle: {
          encodeJson,
          testsResultTxt: TABLE,
          testsCrfPointsJson: JSON.stringify({ src_kbps: 30431, points: [[16, 17995, 18.39], [17, 15390, 19.43]] }),
          x264LogTail,
        },
        state: {
          encode: {
            running: false, started: "2026-12-22 23:27", finished: "2026-12-23 01:02",
            stats: { frames: 127609, fps: 22.49, kbps: 18246.98, b_qp: 18.25 }, video_ready: true, final,
          },
        },
      },
    );
  };
  const encode = (film: Film, props: object = {}) => (
    <EncodeScreen film={film} busy={false} canResume onLog={none} onStop={none} onReencode={none} onOpenVideo={none} onFinish={none} {...props} />
  );

  it("compares the finished encode with the tests", () => {
    render(encode(finished(true)));
    const row = screen.getByRole("row", { name: /^Bitrate/ });
    expect(row.textContent).toContain("18 247 kb/s, 60% of the source video");
    expect(row.textContent).toMatch(/~18 \d{3} kb\/s$/);
    expect(screen.getByRole("row", { name: /^Ratio/ }).textContent).toContain("1.00");
    noButton("Resume audio + mux");
    noButton("Cancel job");
  });

  it("suggests more B-frames when the finished encode hit the limit", () => {
    const tail = "x264 [INFO]: consecutive B-frames:  1.0%  2.2%  6.0% 14.7% 13.2% 37.0%  8.0%  8.8%  9.0%";
    render(encode(finished(true, tail)));
    expect(screen.getByText("B-frames 8: 9.0% reached the limit — try 10–12")).toBeTruthy();
    expect(screen.getByRole("img", { name: /B-frames histogram, limit 8/ })).toBeTruthy();
    expect(screen.getByText("B-frames histogram")).toBeTruthy();
  });

  it("warns when the final encode drifts from the tests and shows the measured VMAF", () => {
    const tail = "x264 [INFO]: consecutive B-frames:  1.0%  2.2%  6.0% 14.7% 13.2% 37.0%  8.0%  8.8%  3.0%";
    const film = finished(true, tail);
    film.encodeResult = { ...film.encodeResult!, kbps: 15000, qpB: 20.0 };
    film.finalVmaf = { mean: 96.12, median: 97.0, p5: 89.75, min: 81.5, frames: 127609 };
    render(encode(film));
    expect(screen.getByText(/Ratio 0\.75 is below 0\.90/)).toBeTruthy();
    expect(screen.getByText(/B-frame QP came out .* higher than predicted/)).toBeTruthy();
    expect(screen.getByText(/Bitrate came out \d+% lower than predicted/)).toBeTruthy();
    const vmaf = screen.getByText("Final VMAF").closest(".quality-vmaf")!.textContent;
    expect(vmaf).toContain("Mean 96.12");
    expect(vmaf).toContain("89.75");
    expect(vmaf).toContain("81.50");
  });

  it("says when no calibrated prediction exists, and nothing about a VMAF nobody measured", () => {
    const film = finished(true);
    film.crfModel = null;
    render(encode(film));
    expect(screen.getByText(/No calibrated test prediction is available/)).toBeTruthy();
    expect(screen.queryByText(/VMAF/)).toBeNull();
  });

  const fresh = { final_exists: false, video_key: "b", encoded_key: "a", mux_key: "c", verify_present: false };

  it("does not resume a video whose settings changed; it says so and offers the two ways out", async () => {
    const onReencode = vi.fn();
    const onOpenVideo = vi.fn();
    const user = userEvent.setup();
    const film = { ...finished(false), finalFreshness: { ...fresh, video_stale: true } };
    render(encode(film, { onReencode, onOpenVideo, onQueueMux: none }));
    noButton(/audio \+ mux/);
    const note = screen.getByText("Video settings changed after this encode.").parentElement!;
    expect(note.textContent).toContain("It was made with CRF 16; the film now has CRF 20.");
    await user.click(button("Encode again…"));
    expect(onReencode).toHaveBeenCalled();
    await user.click(button("Open Video"));
    expect(onOpenVideo).toHaveBeenCalled();
  });

  it("resumes audio and mux only when the engine keeps the video", async () => {
    const onFinish = vi.fn();
    const user = userEvent.setup();
    const view = render(encode(finished(false), { onFinish, canResume: false }));
    noButton("Resume audio + mux");
    view.rerender(encode(finished(false), { onFinish }));
    await user.click(button("Resume audio + mux"));
    expect(onFinish).toHaveBeenCalled();
  });
});
