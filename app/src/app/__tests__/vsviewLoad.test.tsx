import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { crfStep } from "../../lib/crfModel";
import { fake } from "../../test/fakeBridge";
import { ALPHA, filmPath } from "../../test/fixtures";
import { advance, renderApp, runCommand, tab } from "../../test/renderApp";
import { testFilm } from "../../test/testFilm";

const strip = () => screen.queryByRole("region", { name: "VSView status" });
const loading = (patch: object) => ({
  path: `${filmPath(ALPHA).replace(/\\/g, "/")}/video.vpy`,
  status: "loading" as const,
  file: 0,
  percent: null,
  ...patch,
});

describe("opening VSView", () => {
  it("shows that it starts, how far the index is, and goes away when the picture is there", async () => {
    const user = await renderApp();
    await runCommand(user, "Open video.vpy in VSView");
    await waitFor(() => expect(strip()?.textContent).toContain("Opening VSView"));
    expect(strip()?.textContent).toContain("starting");
    fake.vsviewLoad = loading({ file: 2, percent: 41 });
    await advance(800);
    expect(strip()?.textContent).toContain("Alpha Film");
    expect(strip()?.textContent).toContain("41%");
    expect(strip()?.textContent).toContain("video 2");
    fake.vsviewLoad = loading({ file: 2, status: "ready" });
    await advance(800);
    expect(strip()).toBeNull();
  });

  it("does not wait forever for a VSView that says nothing", async () => {
    const user = await renderApp();
    await runCommand(user, "Open video.vpy in VSView");
    await waitFor(() => expect(strip()).not.toBeNull());
    await advance(32_000);
    expect(strip()).toBeNull();
  });
});

describe("0.1 CRF", () => {
  const points = { src_kbps: 29987, points: [[18, 22505, 19.78], [19, 19615, 20.89], [20, 16933, 22.04]] };

  it("is shown under the numbers, from the tests of this film", async () => {
    fake.films[0].bundle.testsCrfPointsJson = JSON.stringify(points);
    const user = await renderApp();
    await user.click(tab("Tests"));
    expect(document.querySelector(".ratepanel-more")?.textContent).toMatch(/^0\.1 CRF is about \d{3} kb\/s/);
  });

  it("warns outside the tested CRFs", async () => {
    fake.films[0].bundle.testsCrfPointsJson = JSON.stringify(points);
    const user = await renderApp();
    await user.click(tab("Tests"));
    const crf = screen.getByLabelText("CRF");
    await user.clear(crf);
    await user.type(crf, "30");
    expect(screen.getByText(/^Outside the tested CRFs \(18 to 20\)/)).toBeTruthy();
    await user.clear(crf);
    await user.type(crf, "19.2");
    expect(screen.queryByText(/^Outside the tested/)).toBeNull();
  });

  it("is what the curve says between two neighbouring CRFs", () => {
    const model = testFilm({}, { bundle: { testsCrfPointsJson: JSON.stringify(points) } }).crfModel!;
    const step = crfStep(model, 18.6);
    expect(step).toBeGreaterThan(240);
    expect(step).toBeLessThan(330);
  });
});