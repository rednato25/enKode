import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fake } from "../../test/fakeBridge";
import { ALPHA, BETA, engineJob, filmPath } from "../../test/fixtures";
import { activeTab, advance, renderApp, runCommand, sidebarFilm, tab } from "../../test/renderApp";

const ALPHA_DIR = filmPath(ALPHA);
const BETA_DIR = filmPath(BETA);
const encodeLine = (frames: number) => `x264 [1.0%] ${frames}/164889 frames @ 20.00 fps | 9000.00 kb/s | 1:00:00 | 900 MB`;

function encodeOnBeta() {
  const beta = fake.films[1];
  beta.state.encode = { ...beta.state.encode, running: true, started: "2026-12-22 21:40" };
  beta.bundle.progressLog = "x264.log";
  beta.bundle.progressLogTail = encodeLine(16_489);
  fake.jobs = [engineJob({ dir: BETA_DIR, folder: BETA, startedAt: 1 })];
  return (frames: number) => {
    fake.films = fake.films.map((film) =>
      film.folder.path === BETA_DIR
        ? { ...film, bundle: { ...film.bundle, progressLogTail: encodeLine(frames) } }
        : film,
    );
    fake.stamps[BETA_DIR] = `bundle-${frames}`;
  };
}

describe("a failed read", () => {
  it("keeps the films and the open editor, says so, and recovers by itself", async () => {
    const user = await renderApp();
    await user.click(tab("Video"));
    const left = screen.getByLabelText<HTMLInputElement>("Left");
    await user.clear(left);
    await user.type(left, "21");

    fake.stateError = new Error("film.py is busy");
    fake.jobs = [engineJob({ dir: BETA_DIR, folder: BETA })];
    await advance(9000);
    expect(sidebarFilm("Alpha Film")).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>("Left")).toBe(left);
    expect(left.value).toBe("21");
    expect(screen.getByText(/The film list may be out of date/).textContent).toBeTruthy();

    fake.stateError = null;
    await advance(9000);
    expect(screen.queryByText(/The film list may be out of date/)).toBeNull();
    expect(left.value).toBe("21");
  });

  it("keeps a film whose folder cannot be read for a moment", async () => {
    const user = await renderApp();
    fake.unreadable.add(ALPHA_DIR);
    await runCommand(user, "Run audio");
    fake.actions[0].exit = "0";
    await advance(2500);
    expect(sidebarFilm("Alpha Film")).toBeTruthy();
  });

  it("shows a film the engine cannot read as a row with its error", async () => {
    fake.broken = [{ dir: "E:\\work\\Bad.Film", folder: "Bad.Film", error: "film.json: line 4 is not valid" }];
    fake.films = [...fake.films, { ...fake.films[0], folder: { folder: "Bad.Film", path: "E:\\work\\Bad.Film", modified: 1 } }];
    const user = await renderApp();
    expect(screen.getByText("film.json: line 4 is not valid")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Open folder of Bad.Film" }));
    expect(fake.openedFolders).toEqual(["E:\\work\\Bad.Film"]);
  });
});

describe("polling", () => {
  it("moves the progress of a film that is not selected", async () => {
    const progress = encodeOnBeta();
    const user = await renderApp();
    await user.click(sidebarFilm("Alpha Film"));
    expect(sidebarFilm("Beta Film").textContent).toContain("10%");
    progress(82_445);
    await advance(2500);
    expect(sidebarFilm("Beta Film").textContent).toContain("50%");
  });

  it("never runs two full loads at once, and ends with a fresh one", async () => {
    await renderApp();
    await advance(1500);
    let open = () => {};
    fake.stateGate = new Promise((resolve) => (open = resolve));
    const before = fake.fullLoads;
    fake.jobs = [engineJob({ pid: 1, dir: BETA_DIR, folder: BETA })];
    await advance(9000);
    fake.jobs = [];
    await advance(3000);
    fake.jobs = [engineJob({ pid: 2, dir: BETA_DIR, folder: BETA })];
    await advance(9000);
    expect(fake.fullLoads - before).toBe(1);
    fake.stateGate = null;
    open();
    await advance(1500);
    expect(fake.fullLoads - before).toBe(2);
  });
});

describe("the open tab", () => {
  it("stays when the next step of the film changes", async () => {
    fake.films[0].state.next_key = "test";
    await renderApp();
    expect(activeTab()).toBe("Tests");
    fake.films[0] = { ...fake.films[0], state: { ...fake.films[0].state, next_key: "encode" } };
    fake.jobs = [engineJob({ dir: BETA_DIR, folder: BETA })];
    await advance(9000);
    await waitFor(() => expect(sidebarFilm("Alpha Film").textContent).not.toContain("next tests"));
    expect(activeTab()).toBe("Tests");
  });
});
