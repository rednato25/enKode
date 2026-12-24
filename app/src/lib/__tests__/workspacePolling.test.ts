import { describe, expect, it } from "vitest";
import type { EngineJob, FilmPollStamps } from "../bridge";
import type { Film } from "../../data/types";
import { uploadTargetFilm } from "../slowpics";
import {
  jobSignature,
  pathUnderRoot,
  planFilmPoll,
  SELECTED_STATE_HEARTBEAT_ACTIVE_MS,
  SELECTED_STATE_HEARTBEAT_IDLE_MS,
  suspendedSignature,
  workDirJobs,
  type FilmPollMark,
} from "../workspacePolling";

function job(overrides: Partial<EngineJob> = {}): EngineJob {
  return {
    pid: 100,
    name: "x265.exe",
    kind: "encoder",
    action: "",
    dir: "",
    folder: "",
    cmd: "",
    ...overrides,
  };
}

const stamps: FilmPollStamps = {
  stateStamp: "state-1",
  bundleStamp: "bundle-1",
};

function mark(overrides: Partial<FilmPollMark> = {}): FilmPollMark {
  return {
    bundleStamp: "bundle-1",
    stateStamp: "state-1",
    stateAt: 1_000_000,
    ...overrides,
  };
}

describe("jobSignature", () => {
  it("does not depend on job order and includes the matched fields", () => {
    const first = job({ pid: 1, kind: "film", action: "encode", dir: "E:\\work\\A" });
    const second = job({ pid: 2, kind: "encoder", action: "", dir: "E:\\work\\A" });
    expect(jobSignature([first, second])).toBe(jobSignature([second, first]));
    expect(jobSignature([first, second])).not.toBe(
      jobSignature([job({ ...first, action: "mux" }), second]),
    );
  });
});

describe("suspendedSignature", () => {
  it("changes when a job is paused, and leaves jobSignature alone", () => {
    const paused = job({ suspended: true });
    expect(suspendedSignature([paused])).not.toBe(suspendedSignature([job()]));
    expect(jobSignature([paused])).toBe(jobSignature([job()]));
  });
});

describe("pathUnderRoot", () => {
  it("matches the root itself and nested paths case-insensitively", () => {
    expect(pathUnderRoot("E:\\Work\\Film\\logs\\a.log", "E:\\work")).toBe(true);
    expect(pathUnderRoot("E:\\work", "E:\\work")).toBe(true);
    expect(pathUnderRoot("E:\\work\\Film", "e:/work/")).toBe(true);
  });

  it("rejects sibling folders with a shared prefix and empty values", () => {
    expect(pathUnderRoot("E:\\work2\\Film", "E:\\work")).toBe(false);
    expect(pathUnderRoot("", "E:\\work")).toBe(false);
    expect(pathUnderRoot("E:\\work\\Film", "")).toBe(false);
  });
});

describe("workDirJobs", () => {
  const known = new Set(["film.a", "film.b"]);

  it("keeps jobs inside the work folder and drops selftest jobs outside it", () => {
    const jobs = [
      job({ pid: 1, dir: "E:\\work\\Film.A" }),
      job({ pid: 2, dir: "E:\\tests\\filmdev\\st_x264" }),
      job({ pid: 3, dir: "E:\\work\\Film.B" }),
    ];
    expect(workDirJobs(jobs, "E:\\work", known).map((item) => item.pid)).toEqual([1, 3]);
  });

  it("uses the folder when the job has no directory and keeps path-less runners", () => {
    const jobs = [
      job({ pid: 4, folder: "Film.A" }),
      job({ pid: 5, folder: "Somewhere.Else" }),
      job({ pid: 6 }),
    ];
    expect(workDirJobs(jobs, "E:\\work", known).map((item) => item.pid)).toEqual([4, 6]);
  });
});

describe("planFilmPoll", () => {
  const now = 1_000_000 + 10_000;
  const plan = (previous: FilmPollMark | null, next: FilmPollStamps, active = true) =>
    planFilmPoll(previous, next, { active, selected: true, now });

  it("reads everything on the first poll of the open film", () => {
    expect(plan(null, stamps)).toEqual({ readBundle: true, refreshState: true });
  });

  it("reads only the files of a film that runs in the background", () => {
    expect(planFilmPoll(null, stamps, { active: true, selected: false, now })).toEqual({
      readBundle: true,
      refreshState: false,
    });
  });

  it("skips both reads when nothing changed", () => {
    expect(plan(mark(), stamps, true)).toEqual({
      readBundle: false,
      refreshState: false,
    });
  });

  it("re-reads only the bundle when a live log changes", () => {
    expect(
      plan(mark(), { ...stamps, bundleStamp: "bundle-2" }, true),
    ).toEqual({ readBundle: true, refreshState: false });
  });

  it("refreshes Python state only for structural changes or the slow heartbeat", () => {
    expect(
      plan(mark(), { ...stamps, stateStamp: "state-2" }, true),
    ).toEqual({ readBundle: false, refreshState: true });

    const activeDue = mark({
      stateAt: now - SELECTED_STATE_HEARTBEAT_ACTIVE_MS - 1,
    });
    expect(plan(activeDue, stamps, true).refreshState).toBe(true);

    const idleNotDue = mark({
      stateAt: now - SELECTED_STATE_HEARTBEAT_ACTIVE_MS,
    });
    expect(
      plan(idleNotDue, stamps, false).refreshState,
    ).toBe(false);

    const idleDue = mark({
      stateAt: now - SELECTED_STATE_HEARTBEAT_IDLE_MS - 1,
    });
    expect(plan(idleDue, stamps, false).refreshState).toBe(true);
  });
});

describe("uploadTargetFilm", () => {
  const films = [
    { id: "A", path: "E:\\work\\Film.A", title: "A" },
    { id: "B", path: "E:\\work\\Film.B", title: "B" },
  ] as Film[];

  it("picks the film whose folder is mentioned in the upload log", () => {
    expect(
      uploadTargetFilm(
        { url: "https://slow.pics/c/abc", filmDirs: ["E:\\work\\Other", "E:\\work\\Film.B"] },
        films,
      )?.id,
    ).toBe("B");
  });

  it("returns undefined for unknown or empty film lists", () => {
    expect(uploadTargetFilm({ url: "https://slow.pics/c/abc", filmDirs: [] }, films)).toBeUndefined();
    expect(
      uploadTargetFilm({ url: "https://slow.pics/c/abc", filmDirs: ["E:\\work\\Gone"] }, films),
    ).toBeUndefined();
  });
});
