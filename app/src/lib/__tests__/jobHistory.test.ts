import { afterEach, describe, expect, it, vi } from "vitest";
import {
  jobEntryMatchesActive,
  jobExitPathForLog,
  jobOutcomeFromExit,
  loadJobHistory,
} from "../jobHistory";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("job history reconciliation", () => {
  it("keeps a persisted running entry so another enKode instance can still own it", () => {
    const stored = [
      {
        id: "test-Lucia-123",
        filmId: "Amalia.1968.1080p.BluRay.FLAC1.0.x264-Clear",
        filmTitle: "Lucia",
        label: "Run tests",
        kind: "test",
        status: "running",
        startedAt: 123,
        logPath: "C:\\logs\\test-Lucia-123.log",
      },
    ];
    vi.stubGlobal("window", {
      localStorage: { getItem: () => JSON.stringify(stored) },
    });
    expect(loadJobHistory()[0].status).toBe("running");
  });

  it("derives the exit marker from the log path and classifies its code", () => {
    expect(jobExitPathForLog("C:\\logs\\test-Lucia-123.log")).toBe(
      "C:\\logs\\test-Lucia-123.exit",
    );
    expect(jobOutcomeFromExit("0\r\n")).toBe("done");
    expect(jobOutcomeFromExit("7\n")).toBe("failed");
  });

  it("keeps an explicitly cancelled entry distinct from failure and interruption", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => JSON.stringify([
          {
            id: "final-film-1",
            filmId: "film-1",
            filmTitle: "Film",
            label: "Run mux",
            kind: "final",
            status: "cancelled",
            startedAt: 123,
            logPath: "C:\\logs\\final-film-1.log",
          },
        ]),
      },
    });
    expect(loadJobHistory()[0].status).toBe("cancelled");
  });

  it("keeps an entry running only while the same film and action are really active", () => {
    const entry = { kind: "test", filmId: "Amalia.1968.1080p.BluRay.FLAC1.0.x264-Clear" };
    const active = {
      kind: "film",
      action: "test",
      folder: "Amalia.1968.1080p.BluRay.FLAC1.0.x264-Clear",
    };
    expect(jobEntryMatchesActive(entry, [active])).toBe(true);
    expect(jobEntryMatchesActive(entry, [{ ...active, action: "encode" }])).toBe(false);
    expect(jobEntryMatchesActive(entry, [{ ...active, folder: "Other.Film" }])).toBe(false);
    expect(jobEntryMatchesActive(entry, [{ ...active, kind: "encoder" }])).toBe(false);
    expect(jobEntryMatchesActive({ kind: "final", filmId: entry.filmId }, [active])).toBe(true);
  });
});
