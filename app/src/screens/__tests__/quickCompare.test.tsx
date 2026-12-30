// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickComparePanel } from "../../components/tests/QuickComparePanel";
import type { Film } from "../../data/types";

afterEach(cleanup);

const row = {
  name: "aq0.7", file: "v.mkv", changes: ["aq-strength=0.7"], crf: 18, kbps: 20000, vmaf: 95, detail: 90,
  tune: { "aq-strength": 0.7 }, against: { bits: -4, vmaf: 0.2, detail: 0 },
};
const film = {
  codec: "x264", tier: "transparent",
  quickCompare: { crf: 18, seconds: 62, base: { crf: 18, kbps: 20000, vmaf: 94.8, detail: 90 }, rows: [row], scenes: [], current: true, vsview: true },
} as unknown as Film;

function panel(props: object = {}, shown = film) {
  const actions = {
    onRun: vi.fn(), onQueue: vi.fn(), onOpenVsView: vi.fn(), onUse: vi.fn(async () => true), onMakeDefault: vi.fn(async () => true),
  };
  render(<QuickComparePanel film={shown} disabled={false} queueWorking={false} {...actions} {...props} />);
  return actions;
}

describe("Compare settings", () => {
  it("runs the usual three, or queues them while something else runs", async () => {
    const user = userEvent.setup();
    const actions = panel();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Compare" }).disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "Add the usual three" }));
    await user.click(screen.getByRole("button", { name: "Remove psy1.1" }));
    await user.click(screen.getByRole("button", { name: "Compare" }));
    expect(actions.onRun).toHaveBeenCalledWith(["aq0.7:aq-strength=0.7", "ip1.25-pb1.15:ipratio=1.25;pbratio=1.15"]);
    cleanup();
    const waiting = panel({ blockedReason: "Encoding.", disabled: true });
    await user.click(screen.getByRole("button", { name: "Add the usual three" }));
    await user.click(screen.getByRole("button", { name: "Queue comparison" }));
    expect(waiting.onQueue).toHaveBeenCalledTimes(1);
    expect(waiting.onRun).not.toHaveBeenCalled();
  });

  it("uses a row for the film or as default", async () => {
    const user = userEvent.setup();
    const actions = panel();
    expect(within(screen.getByRole("table")).getByText("Better")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Use for this film" }));
    await user.click(screen.getByRole("button", { name: "Make default" }));
    expect(actions.onUse).toHaveBeenCalledWith(row);
    expect(actions.onMakeDefault).toHaveBeenCalledWith(row);
  });

  it("says when the film has other settings now", () => {
    panel({}, { ...film, quickCompare: { ...film.quickCompare!, current: false } });
    expect(screen.getByRole("status").textContent).toContain("other settings now");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Use for this film" }).disabled).toBe(true);
  });
});
