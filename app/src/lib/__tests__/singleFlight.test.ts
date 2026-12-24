import { describe, expect, it } from "vitest";
import { retryDelay, singleFlight } from "../singleFlight";

function gatedJob() {
  const gates: (() => void)[] = [];
  let active = 0;
  let mostActive = 0;
  const job = () => {
    active += 1;
    mostActive = Math.max(mostActive, active);
    return new Promise<void>((resolve) => gates.push(resolve)).then(() => {
      active -= 1;
    });
  };
  return { job, gates, mostActive: () => mostActive };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("singleFlight", () => {
  it("folds calls made during a run into one run after it", async () => {
    const { job, gates, mostActive } = gatedJob();
    const run = singleFlight(job);
    const first = run();
    const second = run();
    const third = run();
    expect(gates).toHaveLength(1);
    expect(second).toBe(third);
    gates[0]();
    await first;
    await settle();
    expect(gates).toHaveLength(2);
    gates[1]();
    await second;
    await settle();
    expect(gates).toHaveLength(2);
    expect(mostActive()).toBe(1);
  });

  it("still runs the waiting call after a failure", async () => {
    let runs = 0;
    const run = singleFlight(async () => {
      runs += 1;
      if (runs === 1) throw new Error("no");
    });
    const first = run();
    const second = run();
    await expect(first).rejects.toThrow("no");
    await second;
    expect(runs).toBe(2);
  });
});

describe("retryDelay", () => {
  it.each([
    [1, 2000],
    [2, 4000],
    [4, 16_000],
    [6, 60_000],
    [500, 60_000],
  ])("attempt %i waits %i ms", (attempt, delay) => expect(retryDelay(attempt)).toBe(delay));
});
