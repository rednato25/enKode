import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fake } from "../../test/fakeBridge";
import { ALPHA } from "../../test/fixtures";
import { renderApp, runCommand } from "../../test/renderApp";
import { queueJobId, reportJobs } from "../../lib/reportJobs";

describe("Report a problem", () => {
  it("shows the whole text, without names, and copies exactly that", async () => {
    const user = await renderApp();
    const write = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    await runCommand(user, "Report a problem");
    const dialog = await screen.findByRole("dialog", { name: "Report a problem" });
    await user.type(within(dialog).getByLabelText(/What happened/), "Alpha Film stops, says maria");
    const text = within(dialog).getByLabelText("Report text");
    await waitFor(() => expect(text.textContent).toContain("Film-1 stops, says <user>"));
    expect(text.textContent).toContain("Windows 11 Pro (26100), Test CPU, 32 GB");
    await user.click(within(dialog).getByRole("button", { name: "Copy report" }));
    expect(write).toHaveBeenCalledWith(text.textContent);
    await user.click(within(dialog).getByLabelText("Hide film and file names"));
    expect(text.textContent).toContain("Alpha Film stops");
    expect(text.textContent).not.toContain("maria");
  });

  it("offers failed jobs of the queue, with the reason and the log", async () => {
    const failure = { raw: `E:\\work\\${ALPHA}`, dir: `E:\\work\\${ALPHA}`, folder: ALPHA, label: "Encode", reason: "mux failed: no space", at: null, log: "E:\\work\\x.log" };
    const [job] = reportJobs(null, [failure], [], []);
    expect(job).toMatchObject({ id: queueJobId(failure), label: "Encode", reason: "mux failed: no space", logPath: "E:\\work\\x.log" });
    expect(fake.films.length).toBeGreaterThan(0);
  });
});