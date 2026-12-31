import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { resetSubtitleSync } from "../lib/subtitleSyncSession";
import { resetTestDrafts } from "../lib/testDrafts";
import { forgetTmdbAnswers } from "../lib/tmdb";
import { resetCompareDrafts } from "../components/final/CompareSection";
import { resetFakeBridge } from "./fakeBridge";
import { resetFakeTauri } from "./fakeTauri";

// Every *.test.tsx file talks to the in-memory workspace instead of Tauri.
vi.mock("../lib/bridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/bridge")>()),
  ...(await import("./fakeBridge")).fakeBridgeModule,
}));
vi.mock("@tauri-apps/api/event", async () => (await import("./fakeTauri")).eventModule);
vi.mock("@tauri-apps/api/app", async () => (await import("./fakeTauri")).appModule);
vi.mock("@tauri-apps/api/webviewWindow", async () => (await import("./fakeTauri")).webviewModule);
vi.mock("@tauri-apps/plugin-dialog", async () => (await import("./fakeTauri")).dialogModule);
vi.mock("@tauri-apps/plugin-opener", async () => (await import("./fakeTauri")).openerModule);

// jsdom has no layout: give it the few layout APIs the components call.
Element.prototype.scrollIntoView = () => {};
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

beforeEach(() => {
  window.localStorage.clear();
  resetFakeBridge();
  resetFakeTauri();
  resetSubtitleSync();
  forgetTmdbAnswers();
  resetTestDrafts();
  resetCompareDrafts();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
