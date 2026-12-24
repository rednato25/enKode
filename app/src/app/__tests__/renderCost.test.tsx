import { describe, expect, it, vi } from "vitest";
import { fake } from "../../test/fakeBridge";
import { engineJob, filmPath, makeFilm } from "../../test/fixtures";
import { advance, renderApp, sidebarFilm } from "../../test/renderApp";

/** Every element a component creates while it renders, by kind. */
const cost = vi.hoisted(() => ({ elements: 0, rows: 0, pages: 0 }));

vi.mock("react/jsx-dev-runtime", async (importOriginal) => {
  const real = await importOriginal<typeof import("react/jsx-dev-runtime")>();
  return {
    ...real,
    jsxDEV: (...args: Parameters<typeof real.jsxDEV>) => {
      const props = args[1] as { className?: unknown };
      cost.elements += 1;
      if (args[0] === "button" && /^film( |$)/.test(String(props.className))) cost.rows += 1;
      if (args[0] === "nav" && props.className === "tabs") cost.pages += 1;
      return real.jsxDEV(...args);
    },
  };
});

const FILMS = 20;
const folder = (index: number) => `Film.${String.fromCharCode(65 + index)}.2001.1080p.BluRay.x264-Clear`;
const line = (frames: number) => `x264 [1.0%] ${frames}/164889 frames @ 20.00 fps | 9000.00 kb/s | 1:00:00 | 900 MB`;

/** What one progress update of film `running` costs while film `open` is on screen. */
async function progressTick(running: number, open = running) {
  const dir = filmPath(folder(running));
  fake.films = Array.from({ length: FILMS }, (_, index) => makeFilm({ folder: folder(index), modified: 1e12 - index }));
  const film = fake.films[running];
  film.state.encode = { ...film.state.encode, running: true, started: "2026-12-22 21:40" };
  film.bundle = { ...film.bundle, progressLog: "x264.log", progressLogTail: line(1000) };
  fake.jobs = [engineJob({ dir, folder: folder(running), startedAt: 1 })];
  const user = await renderApp();
  await user.click(sidebarFilm(`Film ${String.fromCharCode(65 + open)}`));
  await advance(5000);
  cost.elements = 0;
  cost.rows = 0;
  cost.pages = 0;
  fake.films = fake.films.map((item) =>
    item.folder.path === dir ? { ...item, bundle: { ...item.bundle, progressLogTail: line(90_000) } } : item,
  );
  fake.stamps[dir] = "changed";
  await advance(2100);
  return { ...cost };
}

describe("a progress update", () => {
  it("draws one film row", async () => {
    const { rows, elements } = await progressTick(0);
    console.info(`progress of the running film: ${rows} rows, ${elements} elements`);
    expect(rows).toBe(1);
  });

  it("leaves the open page alone when another film runs", async () => {
    const { rows, pages, elements } = await progressTick(5, 0);
    console.info(`progress of another film: ${rows} rows, ${elements} elements`);
    expect({ rows, pages }).toEqual({ rows: 1, pages: 0 });
  });

  it("does nothing when no number changed", async () => {
    await progressTick(0);
    cost.elements = 0;
    await advance(2100);
    expect(cost.elements).toBe(0);
  });
});
