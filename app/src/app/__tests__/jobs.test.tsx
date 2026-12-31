import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { actionFor, fake, PROCESS_STARTED_AT } from "../../test/fakeBridge";
import { ALPHA, BETA, engineJob, filmPath, queueRunnerJob } from "../../test/fixtures";
import { advance, backendEvent, renderApp, runCommand, sidebarFilm, tab, toasts } from "../../test/renderApp";

const ALPHA_DIR = filmPath(ALPHA);
const BETA_DIR = filmPath(BETA);
const activity = () => screen.queryByRole("region", { name: "Active job" });
const dialog = (name: string) => screen.findByRole("dialog", { name });

async function finish(action: ReturnType<typeof actionFor>, exit: string) {
  if (!action) throw new Error("The action was not started.");
  action.exit = exit;
  await advance(1100);
}

/** Start "Run audio" on Alpha and close its log. */
async function audioOnAlpha() {
  const user = await renderApp();
  await runCommand(user, "Run audio");
  await user.keyboard("{Escape}");
  return { user, audio: actionFor("audio")! };
}

/** Change the preset of the selected film and press Ctrl+S. */
async function savePreset(user: Awaited<ReturnType<typeof renderApp>>, value: string) {
  await user.click(tab("Video"));
  await user.selectOptions(screen.getByLabelText("Preset"), value);
  await user.keyboard("{Control>}s{/Control}");
}

describe("a form save beside a running job", () => {
  it("keeps the job of the other film on screen and reports its end", async () => {
    const { user, audio } = await audioOnAlpha();
    await user.click(sidebarFilm("Beta Film"));
    await savePreset(user, "slower");
    await waitFor(() => expect(actionFor("set")?.args).toContain("preset=slower"));
    expect(activity()?.textContent).toContain("Run audio");

    await finish(actionFor("set"), "0");
    expect(toasts()).toContain("Save video: done.");
    expect(activity()?.textContent).toContain("Run audio");

    await finish(audio, "3");
    expect(toasts()).toContain("Run audio: failed (code 3).");
    expect(document.querySelector(".job-banner-failed")?.textContent).toContain("Alpha Film");
    // The log stays closed: the user works on another film.
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts one process for a double click", async () => {
    let open = () => {};
    fake.startGate = new Promise((resolve) => (open = resolve));
    const user = await renderApp();
    await runCommand(user, "Run audio");
    await runCommand(user, "Run audio");
    await act(async () => open());
    await advance(10);
    expect(fake.actions.filter((action) => action.args[0] === "audio")).toHaveLength(1);
  });
});

describe("pause", () => {
  it("shows a job as paused when its process is suspended, also after a restart", async () => {
    fake.jobs = [engineJob({ dir: ALPHA_DIR, folder: ALPHA, startedAt: 1_797_000_000, suspended: true })];
    const user = await renderApp();
    await user.click(within(activity()!).getByRole("button", { name: "Resume" }));
    expect(fake.controls).toEqual([{ action: "resume", pid: 9001, startedAt: 1_797_000_000 }]);
  });

  it("passes the process start of a job the app started", async () => {
    const { user, audio } = await audioOnAlpha();
    await user.click(within(activity()!).getByRole("button", { name: "Pause" }));
    expect(fake.controls).toEqual([{ action: "pause", pid: audio.pid, startedAt: PROCESS_STARTED_AT }]);
  });

  it("says that the job has ended when its PID was reused", async () => {
    fake.pauseError = "PID_REUSED: process 9001 (chrome.exe) is not the job that was started; the job has already ended.";
    fake.jobs = [engineJob({ dir: ALPHA_DIR, folder: ALPHA, startedAt: 5 })];
    const user = await renderApp();
    await user.click(within(activity()!).getByRole("button", { name: "Pause" }));
    await waitFor(() => expect(toasts()).toContain("This job has already ended."));
  });
});

describe("exit with running jobs", () => {
  const owned = () => engineJob({ dir: ALPHA_DIR, folder: ALPHA, startedAt: 7 });

  it("keeps the jobs and exits", async () => {
    fake.jobs = [owned()];
    const user = await renderApp();
    await backendEvent("tray-exit-requested");
    const exit = await dialog("Exit enKode");
    await user.click(within(exit).getByRole("button", { name: "Keep jobs running and exit" }));
    await waitFor(() => expect(fake.quits).toBe(1));
    expect(fake.stopped).toEqual([]);
  });

  it("stops only the jobs of this engine", async () => {
    fake.jobs = [owned(), queueRunnerJob({ pid: 7001, startedAt: 8 }), engineJob({ pid: 555, kind: "encoder", name: "x264.exe", owned: false })];
    const user = await renderApp();
    await backendEvent("tray-exit-requested");
    const exit = await dialog("Exit enKode");
    fake.jobs = [engineJob({ pid: 555, kind: "encoder", name: "x264.exe", owned: false })];
    await user.click(within(exit).getByRole("button", { name: "Stop jobs and exit" }));
    await waitFor(() => expect(fake.quits).toBe(1));
    expect([...new Set(fake.stopped)].sort()).toEqual([7001, 9001]);
    expect(fake.controls).toContainEqual({ action: "stop", pid: 9001, startedAt: 7 });
  });

  it("asks also when no film is loaded", async () => {
    fake.films = [];
    fake.jobs = [queueRunnerJob()];
    await renderApp({ films: false });
    await backendEvent("window-close-requested");
    expect(await dialog("Exit enKode")).toBeTruthy();
    expect(fake.quits).toBe(0);
  });
});

describe("unsaved edits and dialogs", () => {
  it("asks before a notification click leaves an editor", async () => {
    const user = await renderApp();
    await user.click(tab("Video"));
    await user.selectOptions(screen.getByLabelText("Preset"), "slower");
    await backendEvent("notification-clicked", { filmId: BETA, filmTitle: "Beta Film", label: "Run mux", logPath: "", ok: true });
    expect(await dialog("Unsaved changes")).toBeTruthy();
    expect(document.querySelector("#window-context")?.textContent).toBe("Alpha Film (2001)");
  });

  it("a failed job leaves an open Settings dialog alone", async () => {
    const { user, audio } = await audioOnAlpha();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await finish(audio, "3");
    expect(await screen.findByRole("dialog", { name: /settings/i })).toBeTruthy();
    expect(toasts()).toContain("Run audio: failed (code 3).");
  });

  it("a queue open on screen stays open when its command runs again", async () => {
    fake.queue = { txt: `${BETA_DIR}\n`, logTail: null, paused: true };
    const user = await renderApp();
    await runCommand(user, "Open Queue");
    await runCommand(user, "Open Queue");
    expect(screen.getByRole("heading", { name: "Encode queue" })).toBeTruthy();
  });
});
