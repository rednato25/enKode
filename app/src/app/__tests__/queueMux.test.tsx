import { describe, expect, it } from "vitest";
import { parseQueueTestSpec } from "../../lib/queue";
import { encodeProgress } from "../../lib/queueEstimate";
import { phaseText } from "../../lib/filmStage";
import { testFilm } from "../../test/testFilm";
import { busyState } from "../busyState";

const job = { pid: 7, kind: "film", action: "encode", folder: "Other", cmd: "film.py encode", startedAt: 1 } as never;

describe("a mux while another film is encoded", () => {
  const film = testFilm({});
  const state = (patch: object) =>
    busyState({ desktop: true, engineReady: true, runningAction: null, jobs: [job], selectedFilm: film, ...patch });

  it("can wait in the queue, but not behind a job of the same film", () => {
    expect(state({})).toMatchObject({ canQueue: true, editBusy: false });
    expect(state({ jobs: [] }).canQueue).toBe(false);
    expect(state({ engineReady: false }).canQueue).toBe(false);
    expect(state({ selectedFilm: { ...film, jobPhase: "encode" } }).canQueue).toBe(false);
  });

  it("starts and saves nothing while the engine is being replaced", () => {
    const busy = state({ jobs: [], engineUpdating: true });
    expect(busy).toMatchObject({ globalBusy: true, filmBusy: true, editBusy: true, canQueue: false });
    expect(busy.blockedReason).toContain("engine is being updated");
  });

  it("is its own kind of queue line", () => {
    expect(parseQueueTestSpec("E:\\work\\Film\tmux")).toEqual({ mux: true });
    expect(parseQueueTestSpec("E:\\work\\Film")).toEqual({});
  });
});

describe("indexing before an encode", () => {
  it("has a name, a percentage and a time", () => {
    const film = { ...testFilm({}), jobPhase: "encode" as const, indexProgress: { percent: 41, secondsLeft: 60 } };
    expect(phaseText(film)).toBe("Indexing source");
    expect(encodeProgress(film)).toEqual({ percent: 41, fps: null, remainingSeconds: 60 });
  });
});