import { describe, expect, it } from "vitest";
import { DEMO_FILMS } from "../../data/fixtures";
import type { Film } from "../../data/types";
import type { EngineJob } from "../../lib/bridge";
import { busyState } from "../busyState";
import { queueView } from "../queueView";
import type { RunningAction } from "../types";

const FILM_PY = "E:\\tools\\film.py";
const alpha: Film = { ...DEMO_FILMS[0], id: "alpha", path: "E:\\work\\alpha" };
const beta: Film = { ...DEMO_FILMS[1], id: "beta", path: "E:\\work\\beta" };
const job = (patch: Partial<EngineJob> = {}): EngineJob => ({
  pid: 1,
  name: "python.exe",
  kind: "film",
  action: "encode",
  dir: "",
  folder: "Other",
  cmd: "",
  ...patch,
});
const runner = job({ pid: 9, action: "queue", cmd: `python ${FILM_PY} queue run --steps encode` });

describe("busyState", () => {
  const action: RunningAction = {
    id: "a",
    filmId: "alpha",
    filmTitle: "Alpha",
    kind: "final",
    label: "Run mux",
    pid: 1,
    logPath: "",
    exitPath: "",
    startedAt: 0,
  };
  const idle = { desktop: true, engineReady: true, runningAction: null, jobs: [], selectedFilm: alpha };

  it("is free without jobs, and locks the forms while the engine is not ready", () => {
    expect(busyState(idle)).toMatchObject({ globalBusy: false, editBusy: false, blockedReason: undefined });
    expect(busyState({ ...idle, engineReady: false })).toMatchObject({
      filmBusy: false,
      editBusy: true,
      blockedReason: "Engine not ready.",
    });
  });

  it("separates the selected film's job from another film's", () => {
    expect(busyState({ ...idle, runningAction: action })).toMatchObject({
      filmBusy: true,
      blockedReason: "Another job is running: Run mux for Alpha.",
    });
    expect(busyState({ ...idle, selectedFilm: beta, runningAction: action })).toMatchObject({
      filmBusy: false,
    });
    expect(busyState({ ...idle, jobs: [job()] }).blockedReason).toBe(
      "Another job is running: encode for Other.",
    );
  });
});

describe("queueView", () => {
  const txt = `# comment\n${alpha.path}\ttest {"mode":"crf","value":"18"}\n${beta.path}\n${alpha.path}\n`;
  const view = (films: Film[], jobs: EngineJob[]) =>
    queueView({
      queue: { txt, logTail: null, paused: false },
      jobs,
      filmPy: FILM_PY,
      films,
      selectedFilm: films[0],
    });

  it("counts entries and finds the encode entry of the selected film", () => {
    expect(view([alpha, beta], [])).toMatchObject({
      count: 3,
      runner: undefined,
      activeIndex: undefined,
      nextFilm: { id: "alpha" },
      selectedPosition: 3,
    });
  });

  it("matches the running film to its test or encode entry", () => {
    const testing = view([{ ...alpha, jobPhase: "test" }, beta], [runner]);
    expect(testing).toMatchObject({ activeIndex: 1, nextFilm: { id: "beta" } });
    const encoding = view([{ ...alpha, jobPhase: "encode" }, beta], [runner]);
    expect(encoding.activeIndex).toBe(3);
  });

  it("has no active entry without a runner", () => {
    expect(view([{ ...alpha, jobPhase: "encode" }, beta], [job()]).activeIndex).toBeUndefined();
  });
});
