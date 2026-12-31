import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { REQUIRED_FEATURES } from "../../lib/engine";
import { sampleOptions, sampleText } from "../../lib/testSample";
import { actionFor, fake } from "../../test/fakeBridge";
import { ALPHA, engineJob, filmPath, queueRunnerJob } from "../../test/fixtures";
import { advance, renderApp, tab } from "../../test/renderApp";
import { testFilm } from "../../test/testFilm";

const ALPHA_DIR = filmPath(ALPHA);
const SAMPLE = {
  scenes: 30, asked: 30, length: 250, frames: 7500,
  kinds: ["dark", "bright", "detail/grain", "flat (easy, banding risk)"], joined: false,
};
const progress = (patch: object) =>
  JSON.stringify({ kind: "encode", tag: "crf_18", index: 2, count: 3, percent: 41.6, seconds_left: 1500, fps: 12.4, at: 1, ...patch });

function testing() {
  fake.films[0].bundle.testsProgressJson = progress({});
  fake.queue = { txt: `${ALPHA_DIR}\ttest {"mode":"crf","value":"17,18,19","variants":[]}\n`, logTail: null, paused: false };
  fake.jobs = [queueRunnerJob(), engineJob({ action: "test", dir: ALPHA_DIR, folder: ALPHA, cmd: "python film.py test 17,18,19" })];
}

describe("running tests", () => {
  it("show their own percentage and time in the strip, the queue and the film", async () => {
    testing();
    const user = await renderApp();
    const strip = await screen.findByRole("region", { name: "Active job" });
    expect(strip.textContent).toContain("42%");
    expect(strip.textContent).toContain("CRF 18, 2 of 3");
    expect(strip.textContent).toContain("12.4 fps");
    expect(strip.textContent).toContain("done ~");
    await user.click(tab("Tests"));
    expect(screen.getByRole("progressbar", { name: "Tests" }).getAttribute("aria-valuenow")).toBe("42");
    expect(document.querySelector(".testsstatus")?.textContent).toContain("25 min left");

    await user.keyboard("{Control>}{Shift>}q{/Shift}{/Control}");
    const row = await waitFor(() => document.querySelector(".qitem.now")!);
    expect(row.textContent).toContain("Testing 42%");
    expect(row.textContent).toContain("25 min left");
    expect(row.querySelector<HTMLElement>(".qline span")!.style.width).toBe("41.6%");
  });

  it("say what happens while no time is known", async () => {
    testing();
    fake.films[0].bundle.testsProgressJson = progress({ kind: "sample", tag: "", index: 0, percent: null, seconds_left: null, fps: null });
    await renderApp();
    const strip = await screen.findByRole("region", { name: "Active job" });
    expect(strip.textContent).toContain("Cutting the sample");
    expect(strip.textContent).not.toContain("%");
  });

  it("are not shown from a file that a crash left behind", async () => {
    fake.films[0].bundle.testsProgressJson = progress({});
    await renderApp();
    await advance(100);
    expect(screen.queryByRole("region", { name: "Active job" })).toBeNull();
  });
});

describe("the sample", () => {
  it("can be made larger for the next tests", async () => {
    fake.engineFeatures = [...REQUIRED_FEATURES, "test_sample"];
    fake.films[0].state.tests.sample = SAMPLE;
    const user = await renderApp();
    await user.click(tab("Tests"));
    const list = document.querySelector<HTMLInputElement>(".testlist input")!;
    await user.clear(list);
    await user.type(list, "18, 19");
    await user.click(screen.getByRole("button", { name: /^Variants and sample/ }));
    await user.selectOptions(screen.getByLabelText("Sample"), "60");
    await user.click(screen.getByRole("button", { name: "Run tests" }));
    expect(actionFor("test")?.args).toEqual(["test", "18,19", "--chunks", "60", "--dir", ALPHA_DIR]);
  });

  it("says what it is made of", () => {
    const film = testFilm();
    expect(sampleText(SAMPLE, film)).toContain(
      "26 spread evenly over the film, plus the darkest, the brightest, the most grain and detail and the flattest.",
    );
    expect(sampleOptions(film)[0].request).toBeUndefined();
    const old = { ...film, testSample: { ...SAMPLE, joined: true } };
    expect(sampleOptions(old)[1].request).toEqual({ scenes: 30, again: true });
  });
});

describe("the bitrate of the source", () => {
  const points = JSON.stringify({ src_kbps: 40404, points: [[17, 22786, 18.8], [19, 17301, 20.9]] });

  it("comes from the video track, not from older tests", () => {
    expect(testFilm({}, { bundle: { testsCrfPointsJson: points }, state: { source_kbps: 29987 } }).crfModel?.srcKbps).toBe(29987);
    expect(testFilm({}, { folder: "B.2002-Clear", bundle: { testsCrfPointsJson: points } }).crfModel?.srcKbps).toBe(40404);
  });
});
