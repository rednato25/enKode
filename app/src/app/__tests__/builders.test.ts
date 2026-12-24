import { describe, expect, it, vi } from "vitest";
import { DEMO_FILMS } from "../../data/fixtures";
import type { Film } from "../../data/types";
import { buildCommandItems, type CommandContext, type CommandHandlers } from "../commandItems";
import { failureRecovery, type FailureContext, type FailureHandlers } from "../failureRecovery";
import type { FailedAction } from "../types";

const film: Film = { ...DEMO_FILMS[0], path: "E:\\work\\norma" };

const handlers = () => ({
  newFilm: vi.fn(),
  selectTab: vi.fn(),
  selectFilm: vi.fn(),
  runMux: vi.fn(),
  runAudio: vi.fn(),
  openFolder: vi.fn(),
  openVsView: vi.fn(),
  showActiveJobLog: vi.fn(),
  openJobs: vi.fn(),
  openQueue: vi.fn(),
  openBatch: vi.fn(),
  openTracker: vi.fn(),
  openStorage: vi.fn(),
  openSourceCompare: vi.fn(),
  openSettings: vi.fn(),
  openShortcuts: vi.fn(),
  openAbout: vi.fn(),
  openRepository: vi.fn(),
    reportProblem: vi.fn(),
}) satisfies CommandHandlers;

const context: CommandContext = {
  film,
  next: null,
  films: DEMO_FILMS,
  filmBusy: false,
  editorDirty: false,
  engineReady: true,
  runningAction: null,
  historyCount: 0,
  queueCount: 0,
  desktop: true,
  pathsReady: true,
  sourceCompareSupported: true,
};

describe("buildCommandItems", () => {
  it("offers the next step first and runs it", () => {
    const on = handlers();
    const items = buildCommandItems(
      { ...context, next: { label: "Review mux", target: "mux", quiet: false } },
      on,
    );
    expect(items[0].label).toBe("Next step: Review mux");
    items[0].run();
    expect(on.selectTab).toHaveBeenCalledWith("mux");
    buildCommandItems({ ...context, next: { label: "Queued #2", target: "queue", quiet: true } }, on)[0].run();
    expect(on.openQueue).toHaveBeenCalled();
  });

  it("explains why film commands are disabled", () => {
    const reason = (patch: Partial<CommandContext>) =>
      buildCommandItems({ ...context, ...patch }, handlers()).find((item) => item.id === "run-mux")
        ?.disabledReason;
    expect(reason({})).toBeUndefined();
    expect(reason({ filmBusy: true, editorDirty: true })).toBe("Wait for the running job to finish.");
    expect(reason({ editorDirty: true })).toBe("Save or discard the current editor changes first.");
    expect(reason({ engineReady: false })).toBe("Engine not ready.");
  });

  it("offers only global commands without a film", () => {
    const groups = new Set(
      buildCommandItems({ ...context, film: undefined, films: [] }, handlers()).map((item) => item.group),
    );
    expect([...groups]).toEqual(["Jobs", "Global"]);
  });
});

describe("failureRecovery", () => {
  const failed = (label: string, filmId = film.id): FailedAction => ({
    id: "x",
    filmId,
    filmTitle: "Film",
    kind: "final",
    label,
    pid: 1,
    logPath: "l",
    exitPath: "e",
    startedAt: 0,
    exitCode: "1",
  });
  const on = () => ({
    runFinal: vi.fn(),
    runAudio: vi.fn(),
    runMux: vi.fn(),
    selectTab: vi.fn(),
    openFilm: vi.fn(),
  }) satisfies FailureHandlers;
  const base: FailureContext = { selectedFilm: film, films: DEMO_FILMS, filmBusy: false, engineReady: true };

  it("retries Final commands and waits while the film is busy", () => {
    const handler = on();
    const recovery = failureRecovery(failed("Build test table"), base, handler);
    recovery?.run();
    expect(recovery?.label).toBe("Retry test table");
    expect(handler.runFinal).toHaveBeenCalledWith("teste");
    expect(failureRecovery(failed("Run check"), { ...base, filmBusy: true }, on())).toMatchObject({
      disabled: true,
      reason: "Wait for the running job to finish.",
    });
  });

  it.each([
    ["Run compare", undefined, "Open Final"],
    ["Run audio", undefined, "Retry audio"],
    ["Run mux", undefined, "Retry mux"],
    ["Start encode", undefined, "Open Encode"],
    ["Run tests", undefined, "Open Tests"],
    ["Run edges", "edges", "Open Video"],
    ["Measure CLL", "descriere", "Open Final"],
    ["Measure CLL", "audio", "Retry audio"],
  ])("%s with next step %s offers %s", (label, nextKey, expected) => {
    const selectedFilm = { ...film, nextKey, nextTab: undefined };
    expect(failureRecovery(failed(label), { ...base, selectedFilm }, on())?.label).toBe(expected);
  });

  it("falls back to the tab of the next step, or to nothing", () => {
    const next = { ...film, nextKey: "other", nextTab: "audio" as const };
    expect(failureRecovery(failed("Measure CLL"), { ...base, selectedFilm: next }, on())?.label).toBe("Open Audio");
    const none = { ...film, nextKey: undefined, nextTab: undefined };
    expect(failureRecovery(failed("Measure CLL"), { ...base, selectedFilm: none }, on())).toBeNull();
  });

  it("opens the film when another one is selected", () => {
    const handler = on();
    failureRecovery(failed("Run mux", DEMO_FILMS[1].id), base, handler)?.run();
    expect(handler.openFilm).toHaveBeenCalledWith(DEMO_FILMS[1].id);
    expect(failureRecovery(failed("Run mux", "gone"), base, on())).toBeNull();
  });
});
