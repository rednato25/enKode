import { describe, expect, it } from "vitest";
import { queueControlPlan, queueProgressLines, queueShouldAutoStart } from "../queue";

const base = { count: 3, busy: false, engineReady: true, runnerActive: false, paused: false };

describe("queueControlPlan", () => {
  it("offers Start only for a stopped, non-empty, ready queue", () => {
    expect(queueControlPlan(base)).toMatchObject({
      state: "stopped",
      tone: "neutral",
      action: { kind: "start", label: "Start queue", disabled: false, reason: null },
    });
  });

  it("turns the primary control into Pause while the runner is active", () => {
    expect(queueControlPlan({ ...base, runnerActive: true })).toMatchObject({
      state: "running",
      tone: "run",
      action: { kind: "pause", label: "Pause after current job", disabled: false },
    });
  });

  it("uses Resume for paused queues, including a runner finishing the current film", () => {
    expect(queueControlPlan({ ...base, paused: true })).toMatchObject({
      state: "paused",
      tone: "warn",
      action: { kind: "resume", label: "Resume queue", disabled: false },
    });
    expect(queueControlPlan({ ...base, paused: true, runnerActive: true })).toMatchObject({
      state: "pausing",
      tone: "warn",
      action: { kind: "resume", label: "Resume queue", disabled: false },
    });
  });

  it("explains empty and busy state instead of showing a live Start button", () => {
    expect(queueControlPlan({ ...base, count: 0 })).toMatchObject({
      action: { kind: "start", disabled: true, reason: "Add a film to the queue first." },
    });
    expect(queueControlPlan({ ...base, busy: true })).toMatchObject({
      state: "busy",
      action: { disabled: true, reason: "Applying the queue change…" },
      canAdd: false,
    });
  });

  it("does not suggest Pause when the queue is stopped and not paused", () => {
    const plan = queueControlPlan({ ...base, paused: false, runnerActive: false });
    expect(plan.action.kind).not.toBe("pause");
    expect(plan.action.kind).not.toBe("resume");
  });

  it("surfaces a missing engine and blocks queue commands explicitly", () => {
    expect(queueControlPlan({ ...base, engineReady: false })).toMatchObject({
      state: "unavailable",
      tone: "bad",
      action: { disabled: true },
      canAdd: false,
    });
    expect(queueControlPlan({ ...base, engineReady: false }).action.reason).toContain("Settings");
  });
});

describe("queueShouldAutoStart", () => {
  it("starts a stopped, unpaused queue with films once the engine is ready", () => {
    expect(queueShouldAutoStart(base)).toBe(true);
  });

  it("never overrides a pause, a live runner, an empty queue or a busy command", () => {
    expect(queueShouldAutoStart({ ...base, paused: true })).toBe(false);
    expect(queueShouldAutoStart({ ...base, runnerActive: true })).toBe(false);
    expect(queueShouldAutoStart({ ...base, count: 0 })).toBe(false);
    expect(queueShouldAutoStart({ ...base, busy: true })).toBe(false);
    expect(queueShouldAutoStart({ ...base, engineReady: false })).toBe(false);
  });
});

describe("queueProgressLines", () => {
  const raw = [
    "[2026-12-21 11:35:50] QUEUE start: 4 movies in queue.txt, steps: encode",
    "[2026-12-21 11:35:51] [4 remaining] Frost.1970.1080p.x264-Clear  (x264, CRF 22.5)",
    "[2026-12-21 12:01:00] astept: ruleaza deja 42316 python.exe \"C:\\\\python.exe\" \"D:\\\\film.py\" encode --dir secret",
    "[2026-12-21 14:00:28]   Frost.1970.1080p.x264-Clear: DONE in 144.6 min",
    "[2026-12-21 14:00:28] [3 remaining] Amalia.1968.1080p.x264-Clear  (x264, CRF 20)",
  ].join("\n");

  it("renders readable English progress and never exposes raw command lines", () => {
    const lines = queueProgressLines(raw);
    expect(lines.map((line) => line.text)).toEqual([
      "Queue started · 4 films · encode",
      "[4 remaining] Frost.1970.1080p.x264-Clear  (x264, CRF 22.5)",
      "Waiting for the current job to finish",
      "Frost.1970.1080p.x264-Clear: DONE in 144.6 min",
      "[3 remaining] Amalia.1968.1080p.x264-Clear  (x264, CRF 20)",
    ]);
    expect(lines.some((line) => /python\.exe|film\.py|secret/.test(line.text))).toBe(false);
    expect(lines[0].time).toBe("2026-12-21 11:35:50");
    expect(lines[0].tone).toBe("run");
    expect(lines[3].tone).toBe("ok");
  });

  it("normalizes legacy queue log wording and caps the visible rows", () => {
    expect(
      queueProgressLines(
        [
          "[2026-12-15 01:57:18] QUEUE start: 2 filme, pasi: encode",
          "[2026-12-15 01:57:19]   q1: GATA in 0.0 min",
          "[2026-12-15 01:57:21] QUEUE gata:",
        ].join("\n"),
      ).map((line) => line.text),
    ).toEqual([
      "Queue started · 2 films · encode",
      "Done in 0.0 min",
      "Queue finished",
    ]);
    const many = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
    expect(queueProgressLines(many, 18)).toHaveLength(18);
    expect(queueProgressLines(many, 18)[0].text).toBe("line 12");
    expect(queueProgressLines("", 18)).toEqual([]);
    expect(queueProgressLines(null)).toEqual([]);
  });
});
