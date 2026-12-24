import { describe, expect, it } from "vitest";
import { dialogReducer, NO_DIALOGS, type DialogState } from "../useAppDialogs";

const log = { title: "Run mux", path: "E:\\logs\\mux.log", live: true };
const target = { filmId: "a", filmTitle: "A", label: "Run mux", pid: 4, kind: "final" };
const open = (patch: Partial<DialogState>): DialogState => ({ ...NO_DIALOGS, ...patch });

describe("dialogReducer", () => {
  it("keeps one form open at a time", () => {
    const settings = dialogReducer(open({ newFilm: true, log }), { type: "openSettings", tab: "about" });
    expect(settings).toEqual(open({ settings: "about" }));
    expect(dialogReducer(settings, { type: "openStop", target })).toEqual(open({ stop: target }));
    expect(dialogReducer(settings, { type: "openNewFilm" })).toEqual(open({ newFilm: true }));
  });

  it("leaves the queue page open for a plain log, and closes it for a job log", () => {
    const state = open({ queue: true, settings: "paths" });
    expect(dialogReducer(state, { type: "openLog", log })).toEqual({ ...state, log });
    expect(dialogReducer(state, { type: "showJobLog", log })).toEqual(open({ log }));
  });

  it("shows the queue or Batch, never both", () => {
    const batch = dialogReducer(open({ queue: true }), { type: "openBatch" });
    expect(batch).toEqual(open({ batch: true }));
    expect(dialogReducer(batch, { type: "openQueue" })).toEqual(open({ queue: true }));
  });

  it("settles only the log of the finished job", () => {
    const state = open({ log });
    expect(dialogReducer(state, { type: "settleLog", path: "other", close: true })).toBe(state);
    expect(dialogReducer(state, { type: "settleLog", path: log.path, close: false }).log?.live).toBe(false);
    expect(dialogReducer(state, { type: "settleLog", path: log.path, close: true }).log).toBeNull();
  });

  it("toggles panels and returns the same state when nothing changes", () => {
    const state = dialogReducer(NO_DIALOGS, { type: "toggle", name: "tracker" });
    expect(state.tracker).toBe(true);
    expect(dialogReducer(state, { type: "toggle", name: "tracker" })).toEqual(NO_DIALOGS);
    expect(dialogReducer(NO_DIALOGS, { type: "closeForms" })).toBe(NO_DIALOGS);
    expect(dialogReducer(NO_DIALOGS, { type: "close", name: "log" })).toBe(NO_DIALOGS);
  });
});
