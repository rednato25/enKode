import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { REQUIRED_FEATURES } from "../../lib/engine";
import type { JobHistoryEntry } from "../../lib/jobHistory";
import { actionFor, fake } from "../../test/fakeBridge";
import { fakeTauri } from "../../test/fakeTauri";
import {
  ALPHA,
  BETA,
  engineJob,
  FILM_PY,
  filmPath,
  GAMMA,
  makeFilm,
  queueRunnerJob,
  PYTHON,
  WORK_DIR,
} from "../../test/fixtures";
import {
  activeTab,
  advance,
  backendEvent,
  openPalette,
  renderApp,
  runCommand,
  sidebarFilm,
  tab,
  toasts,
} from "../../test/renderApp";

const ALPHA_DIR = filmPath(ALPHA);
const BETA_DIR = filmPath(BETA);

const jobBar = () => screen.queryByRole("region", { name: "Active job" });
const activeJobBar = () => screen.findByRole("region", { name: "Active job" });
const dialog = (name: string) => screen.findByRole("dialog", { name });
const noDialog = (name: string) =>
  waitFor(() => expect(screen.queryByRole("dialog", { name })).toBeNull());

async function finish(action: ReturnType<typeof actionFor>, exit: string) {
  if (!action) throw new Error("The action was not started.");
  action.exit = exit;
  await advance(1100);
}

/** Queue commands and form saves finish at once; everything else stays running. */
function finishQuickCommands() {
  fake.exitFor = (args) => (["queue", "set"].includes(args[0]) ? "0" : null);
}

describe("films and tabs", () => {
  it("loads the films of the workspace and selects the first", async () => {
    await renderApp();
    expect(sidebarFilm("Alpha Film").getAttribute("aria-current")).toBe("true");
    expect(sidebarFilm("Beta Film").getAttribute("aria-current")).toBeNull();
    expect(document.querySelector("#window-context")?.textContent).toBe("Alpha Film (2001)");
    expect(activeTab()).toBe("Encode");
  });

  it("selects a film and remembers the tab of each film", async () => {
    const user = await renderApp();
    await user.click(tab("Audio"));
    await user.click(sidebarFilm("Beta Film"));
    expect(document.querySelector("#window-context")?.textContent).toBe("Beta Film (2002)");
    expect(activeTab()).toBe("Encode");
    await user.click(sidebarFilm("Alpha Film"));
    expect(activeTab()).toBe("Audio");
  });

  it("opens every tab", async () => {
    const user = await renderApp();
    for (const [name, screenName] of [
      ["Overview", "overview"],
      ["Video", "video"],
      ["Audio", "audio"],
      ["Subtitles", "subtitles"],
      ["Mux", "mux"],
      ["Tests", "tests"],
      ["Encode", "encode"],
      ["Final", "final"],
    ]) {
      await user.click(tab(name));
      await waitFor(() => expect(activeTab()).toBe(name));
      expect(document.querySelector("section.screen")?.getAttribute("data-screen")).toBe(screenName);
      expect(document.querySelector(".screen-scroll")?.childElementCount).toBeGreaterThan(0);
    }
  });

  it("shows the engine banner when the engine is too old", async () => {
    fake.engineFeatures = [];
    await renderApp();
    expect(screen.getByRole("alert").textContent).toContain("Engine update needed.");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Create film" }).disabled).toBe(true);
  });
});

describe("unsaved changes", () => {
  async function dirtyVideo() {
    finishQuickCommands();
    const user = await renderApp();
    await user.click(tab("Video"));
    await user.selectOptions(screen.getByLabelText("Preset"), "slower");
    return user;
  }

  it("asks before a dirty tab is left; Cancel stays", async () => {
    const user = await dirtyVideo();
    await user.click(tab("Audio"));
    const ask = await dialog("Unsaved changes");
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    await noDialog("Unsaved changes");
    expect(activeTab()).toBe("Video");
  });

  it("Discard and continue switches without saving", async () => {
    const user = await dirtyVideo();
    await user.click(sidebarFilm("Beta Film"));
    await user.click(within(await dialog("Unsaved changes")).getByRole("button", { name: "Discard and continue" }));
    await noDialog("Unsaved changes");
    expect(document.querySelector("#window-context")?.textContent).toBe("Beta Film (2002)");
    expect(actionFor("set")).toBeUndefined();
  });

  it("Save and continue saves with film set, then switches", async () => {
    const user = await dirtyVideo();
    await user.click(tab("Audio"));
    await user.click(within(await dialog("Unsaved changes")).getByRole("button", { name: "Save and continue" }));
    await waitFor(() => expect(activeTab()).toBe("Audio"));
    expect(actionFor("set")?.args).toEqual(["set", "--vpy", "--dir", ALPHA_DIR, "preset=slower"]);
  });

  it("Ctrl+S saves the active editor", async () => {
    const user = await dirtyVideo();
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(actionFor("set")?.args).toContain("preset=slower"));
    expect(toasts()).toContain("Save video: started.");
  });
});

describe("jobs", () => {
  it("shows the job bar while an action runs and clears it when it finishes", async () => {
    const user = await renderApp();
    await runCommand(user, "Run audio");
    const action = actionFor("audio");
    expect(action).toMatchObject({
      args: ["audio", "--no-ask", "--dir", ALPHA_DIR],
      cwd: ALPHA_DIR,
      python: PYTHON,
      filmPy: FILM_PY,
    });
    expect((await activeJobBar()).textContent).toContain("Run audio");
    expect(jobBar()?.textContent).toMatch(/0:0\d/);
    // The log is one click away in the job bar and does not cover the work.
    expect(screen.queryByRole("dialog")).toBeNull();

    await finish(action, "0");
    expect(jobBar()).toBeNull();
    expect(toasts()).toContain("Run audio: done.");
    expect(fake.notifications).toMatchObject([{ title: "Alpha Film: done", body: "Run audio: done", ok: true }]);
  });

  it("reports a failure with its log and a retry", async () => {
    const user = await renderApp();
    await runCommand(user, "Run audio");
    await finish(actionFor("audio"), "3");
    const log = await dialog("Run audio: failed (code 3)");
    await user.click(within(log).getAllByRole("button", { name: "Close" })[0]);
    const banner = document.querySelector<HTMLElement>(".job-banner-failed")!;
    expect(banner.textContent).toContain("Alpha Film · exit 3");
    await user.click(within(banner).getByRole("button", { name: "Retry audio" }));
    expect(fake.actions.filter((action) => action.args[0] === "audio")).toHaveLength(2);
    await waitFor(() => expect(document.querySelector(".job-banner-failed")).toBeNull());
  });

  it("cancels the running job after a confirmation", async () => {
    const user = await renderApp();
    await runCommand(user, "Run audio");
    const action = actionFor("audio")!;
    await user.click(within(await activeJobBar()).getByRole("button", { name: /^More actions/ }));
    await user.click(screen.getByRole("menuitem", { name: "Cancel job" }));
    const confirm = await dialog("Cancel job");
    await user.click(within(confirm).getByRole("button", { name: "Cancel job" }));
    expect(fake.stopped).toEqual([action.pid]);
    await waitFor(() => expect(toasts()).toContain("Cancel request sent for “Alpha Film”."));
    await finish(action, "1");
    expect(toasts()).toContain("Run audio: cancelled.");
    expect(document.querySelector(".job-banner-failed")).toBeNull();
  });

  it("pauses and resumes the running job", async () => {
    const user = await renderApp();
    await runCommand(user, "Run audio");
    const { pid } = actionFor("audio")!;
    await user.click(within(await activeJobBar()).getByRole("button", { name: "Pause" }));
    expect(fake.paused).toEqual([pid]);
    await waitFor(() => expect(jobBar()?.className).toContain("is-paused"));
    await user.click(within(await activeJobBar()).getByRole("button", { name: "Resume" }));
    expect(fake.resumed).toEqual([pid]);
    await waitFor(() => expect(jobBar()?.className).not.toContain("is-paused"));
  });

  it("records the job in the history and opens its film from there", async () => {
    const user = await renderApp();
    await runCommand(user, "Run audio");
    await finish(actionFor("audio"), "0");
    await user.click(sidebarFilm("Beta Film"));
    await user.click(screen.getByRole("button", { name: /queue/i, pressed: false }));
    const history = (await screen.findByText("Started from the app")).closest("details")!;
    expect(history.textContent).toContain("Run audio");
    const saved = JSON.parse(localStorage.getItem("enkode.jobHistory.v1") ?? "[]") as JobHistoryEntry[];
    expect(saved).toMatchObject([{ label: "Run audio", status: "done", exitCode: "0", filmId: ALPHA }]);
  });

  it("settles history entries left running by an earlier session", async () => {
    const entry = { filmId: ALPHA, filmTitle: "Alpha Film", kind: "final", status: "running", startedAt: 1 };
    localStorage.setItem(
      "enkode.jobHistory.v1",
      JSON.stringify([
        { ...entry, id: "a", label: "Run mux", logPath: "E:\\logs\\a.log" },
        { ...entry, id: "b", label: "Run audio", logPath: "E:\\logs\\b.log" },
      ]),
    );
    fake.exits["E:\\logs\\a.exit"] = "0";
    await renderApp();
    await advance(1300);
    const saved = JSON.parse(localStorage.getItem("enkode.jobHistory.v1") ?? "[]") as JobHistoryEntry[];
    expect(saved.map(({ id, status }) => [id, status])).toEqual([
      ["a", "done"],
      ["b", "interrupted"],
    ]);
  });

  it("names a job started outside the app", async () => {
    fake.jobs = [engineJob({ dir: "E:\\work\\Other", folder: "Other", action: "encode" })];
    await renderApp();
    expect(jobBar()?.textContent).toContain("EncodingOther");
  });
});

describe("mux and encode", () => {
  /** Something the user has to look at before a mux or an encode. */
  const withWarning = () => {
    fake.preflight = { check: { code: 0, stdout: "WARNING: no chapters\n", stderr: "" }, diskFree: 1e12 };
  };

  it("runs a mux with nothing to look at right away, and leads to the release page", async () => {
    const user = await renderApp();
    await runCommand(user, "Run mux");
    await waitFor(() => expect(actionFor("mux")?.args).toEqual(["mux", "--no-ask", "--dir", ALPHA_DIR]));
    expect(screen.queryByRole("dialog")).toBeNull();
    await finish(actionFor("mux"), "0");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(toasts()).toContain("Alpha Film: the final MKV is written and passed the checks.");
    await user.click(screen.getByRole("button", { name: "Open release page" }));
    expect(activeTab()).toBe("Final");
  });

  it("asks when the check found something; cancelling starts nothing", async () => {
    withWarning();
    const user = await renderApp();
    await runCommand(user, "Run mux");
    const preflight = await dialog("Run mux?");
    await waitFor(() =>
      expect(within(preflight).getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled).toBe(false),
    );
    await user.click(within(preflight).getByRole("button", { name: "Cancel" }));
    await noDialog("Run mux?");
    expect(fake.actions).toEqual([]);
  });

  /** Alpha has a finished video at CRF 18 and no final MKV. */
  function finishedVideo() {
    fake.engineFeatures = [...REQUIRED_FEATURES, "encode_resume", "encode_reuse_only"];
    const stats = { frames: 164889, fps: 20, kbps: 18000, b_qp: 18.3 };
    const [film] = fake.films;
    film.bundle.encodeJson = JSON.stringify({ rc: "crf", crf: 18, started: "2026-12-22 19:00", finished: "2026-12-22 21:00", stats });
    film.state.encode = { running: false, started: "2026-12-22 19:00", finished: "2026-12-22 21:00", stats, video_ready: true, final: false };
  }

  it("resumes audio and mux without any way to encode", async () => {
    finishedVideo();
    const user = await renderApp();
    await user.click(tab("Encode"));
    expect(document.querySelector(".releasefacts")?.textContent).toContain("CRF 18");
    await user.click(screen.getByRole("button", { name: "Resume audio + mux" }));
    await waitFor(() => expect(actionFor("encode")).toBeTruthy());
    expect(actionFor("encode")?.args).toEqual(["encode", "--dir", ALPHA_DIR, "--crf", "18", "--reuse-only"]);
  });

  it("keeps what was typed on Encode while the IDs are added on Mux", async () => {
    finishedVideo();
    const user = await renderApp();
    await user.click(tab("Encode"));
    await user.click(screen.getByRole("button", { name: "Encode again…" }));
    const crf = () => screen.getByLabelText<HTMLInputElement>("CRF");
    const goesOn = () => screen.getByRole<HTMLInputElement>("checkbox", { name: "Continue with audio and mux" });
    await user.clear(crf());
    await user.type(crf(), "19.5");
    await user.click(screen.getByRole("button", { name: "Start encode" }));
    await user.click(within(await dialog("Encode again?")).getByRole("button", { name: "Change" }));
    await waitFor(() => expect(activeTab()).toBe("Mux"));
    await user.click(tab("Encode"));
    expect(crf().value).toBe("19.5");
    await user.click(goesOn());
    await user.click(sidebarFilm("Beta Film"));
    await user.click(sidebarFilm("Alpha Film"));
    expect([crf().value, goesOn().checked]).toEqual(["19.5", false]);
    // Another rate was saved meanwhile: the draft was typed over the old one.
    await user.click(tab("Audio"));
    fake.films[0] = { ...fake.films[0], state: { ...fake.films[0].state, crf: 17 } };
    fake.jobs = [engineJob({ dir: BETA_DIR, folder: BETA })];
    await advance(9000);
    await user.click(tab("Encode"));
    expect(screen.queryByLabelText("CRF")).toBeNull();
    expect(screen.getByRole("button", { name: "Encode again…" })).toBeTruthy();
  });

  it("forgets the draft once the encode starts", async () => {
    finishedVideo();
    const user = await renderApp();
    await user.click(tab("Encode"));
    await user.click(screen.getByRole("button", { name: "Encode again…" }));
    await user.click(screen.getByRole("button", { name: "Start encode" }));
    await user.click(within(await dialog("Encode again?")).getByRole("button", { name: "Encode again" }));
    await waitFor(() => expect(actionFor("encode")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Back to the finished encode" })).toBeNull();
  });

  it("asks before it encodes over the finished video, also without audio and mux", async () => {
    finishedVideo();
    const user = await renderApp();
    await user.click(tab("Encode"));
    await user.click(screen.getByRole("button", { name: "Encode again…" }));
    await user.click(screen.getByRole("checkbox", { name: "Continue with audio and mux" }));
    await user.click(screen.getByRole("button", { name: "Start encode" }));
    const ask = await dialog("Encode again?");
    expect(ask.textContent).toContain("The finished video is overwritten.");
    expect(ask.textContent).toContain("Audio and mux stay for you to run.");
    expect(actionFor("encode")).toBeUndefined();
    await user.click(within(ask).getByRole("button", { name: "Encode again" }));
    expect(actionFor("encode")?.args).toEqual(["encode", "--dir", ALPHA_DIR, "--crf", "20", "--no-mux", "--force"]);
    // No final MKV was written, so nothing says so.
    await finish(actionFor("encode"), "0");
    expect(screen.queryByRole("button", { name: "Open release page" })).toBeNull();
  });

  it("starts an encode at the chosen CRF after the preflight", async () => {
    withWarning();
    fake.films[0].state.encode.video_ready = false;
    const user = await renderApp();
    const crf = screen.getByLabelText("CRF");
    await user.clear(crf);
    await user.type(crf, "19.5");
    await user.click(screen.getByRole("button", { name: "Start encode" }));
    const preflight = await dialog("Start encode?");
    expect(preflight.textContent).toContain("CRF 19.5");
    await user.click(within(preflight).getByRole("button", { name: "Start encode" }));
    expect(actionFor("encode")?.args).toEqual(["encode", "--dir", ALPHA_DIR, "--crf", "19.5"]);
    expect(await screen.findByText("Starting the encode")).toBeTruthy();
  });
});

describe("queue", () => {
  it("adds and removes films with the right commands", async () => {
    finishQuickCommands();
    const user = await renderApp();
    await user.click(screen.getByRole("button", { name: /queue/i, pressed: false }));
    expect(await screen.findByRole("heading", { name: "Encode queue" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Add films" }));
    await user.click(screen.getByRole("checkbox", { name: /Beta Film/ }));
    fake.onStart = (action) => {
      if (action.args[1] === "add") fake.queue = { ...fake.queue, txt: `${BETA_DIR}\n` };
    };
    await user.click(screen.getByRole("button", { name: "Check and add" }));
    await waitFor(() => expect(actionFor("queue", "add")).toBeTruthy());
    expect(actionFor("queue", "add")).toMatchObject({
      args: ["queue", "add", BETA_DIR, "--no-start"],
      cwd: WORK_DIR,
    });
    await waitFor(() =>
      expect(actionFor("queue", "run")?.args).toEqual(["queue", "run", "--steps", "encode"]),
    );

    await user.click(await screen.findByRole("button", { name: /^Remove Beta Film/ }));
    await waitFor(() => expect(actionFor("queue", "remove")?.args).toEqual(["queue", "remove", "1"]));
  });

  it("says when tests are done and leads to them, but not what was done before", async () => {
    const entry = `${BETA_DIR}\ttest ${JSON.stringify({ mode: "crf", value: "auto", variants: [] })}`;
    const old = "[2026-12-30 10:00:00]   Alpha: DONE in 3.0 min";
    fake.queue = { txt: `${entry}\n`, logTail: old, paused: true };
    const user = await renderApp();
    expect(fake.notifications).toEqual([]);
    fake.queue = { txt: "", logTail: `${old}\n[2026-12-30 10:20:00]   ${BETA}: DONE in 20.0 min`, paused: false };
    await advance(20_000);
    await waitFor(() => expect(toasts()).toContain("Beta Film: tests done. Choose the CRF."));
    expect(fake.notifications).toMatchObject([{ title: "Beta Film: tests done", body: "Choose the CRF.", ok: true }]);
    await user.click(screen.getByRole("button", { name: "Open tests" }));
    expect(document.querySelector("#window-context")?.textContent).toBe("Beta Film (2002)");
    expect(activeTab()).toBe("Tests");
  });

  it("says where the disk gets full", async () => {
    fake.engineFeatures = [...REQUIRED_FEATURES, "queue_space"];
    fake.queue = { txt: `${ALPHA_DIR}\n${BETA_DIR}\n`, logTail: null, paused: true };
    const GB = 1024 ** 3;
    fake.answer = (args) => (args[0] === "queue-space" ? [{ drive: "E:", free: 60 * GB, needed: 95 * GB, short: BETA_DIR }] : undefined);
    const user = await renderApp();
    await user.click(screen.getByRole("button", { name: /queue/i, pressed: false }));
    expect((await screen.findByRole("alert")).textContent).toBe("Needs about 95.0 GB on E:, 60.0 GB free: full at job 2. Free some space in Storage first.");
  });

  it("starts a leftover queue once at launch", async () => {
    finishQuickCommands();
    fake.queue = { txt: `${BETA_DIR}\n`, logTail: null, paused: false };
    await renderApp();
    await waitFor(() => expect(actionFor("queue", "run")).toBeTruthy());
    await advance(20_000);
    expect(fake.actions.filter((action) => action.args[1] === "run")).toHaveLength(1);
  });

  it("does not start a paused queue; Resume does", async () => {
    finishQuickCommands();
    fake.queue = { txt: `${BETA_DIR}\n`, logTail: null, paused: true };
    fake.onStart = (action) => {
      if (action.args[1] === "resume") fake.queue = { ...fake.queue, paused: false };
    };
    const user = await renderApp();
    await advance(3000);
    expect(fake.actions).toEqual([]);
    await user.click(screen.getByRole("button", { name: /^Resume/ }));
    await waitFor(() => expect(actionFor("queue", "run")).toBeTruthy());
    expect(actionFor("queue", "resume")).toBeTruthy();
    await waitFor(() => expect(toasts()).toContain("Queue resumed in the background."));
  });

  it("pauses a running queue", async () => {
    finishQuickCommands();
    fake.queue = { txt: `${BETA_DIR}\n`, logTail: null, paused: false };
    fake.jobs = [queueRunnerJob()];
    const user = await renderApp();
    fake.onStart = (action) => {
      if (action.args[1] === "pause") fake.queue = { ...fake.queue, paused: true };
    };
    await user.click(screen.getByRole("button", { name: /^More actions/ }));
    await user.click(screen.getByRole("menuitem", { name: "Pause queue after this job" }));
    expect(actionFor("queue", "pause")?.args).toEqual(["queue", "pause"]);
    expect(actionFor("queue", "run")).toBeUndefined();
    expect(await screen.findByRole("button", { name: "Resume queue" })).toBeTruthy();
  });
});

describe("create film", () => {
  it("opens from the sidebar and Ctrl+N, and returns focus when closed", async () => {
    const user = await renderApp();
    await user.click(screen.getByRole("button", { name: "Create film" }));
    const create = await dialog("Create film");
    expect(document.querySelector("#window-context")?.textContent).toBe("Create film");
    await user.click(within(create).getByRole("button", { name: "Cancel" }));
    await noDialog("Create film");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Create film" }));
    await user.keyboard("{Control>}n{/Control}");
    expect(await dialog("Create film")).toBeTruthy();
  });

  it("creates the film, selects it, opens VSView and imports its subtitles", async () => {
    fakeTauri.pickedFiles = ["F:\\remux\\Gamma.mkv"];
    const user = await renderApp();
    await user.click(screen.getByRole("button", { name: "Create film" }));
    const create = await dialog("Create film");
    await user.click(within(create).getByRole("button", { name: "Choose files" }));
    await user.click(within(create).getByRole("button", { name: "Create film" }));
    const action = actionFor("new")!;
    expect(action.args.slice(0, 3)).toEqual(["new", "F:\\remux\\Gamma.mkv", "--no-ask"]);
    expect(action.cwd).toBe(WORK_DIR);

    fake.films = [...fake.films, makeFilm({ folder: GAMMA, modified: 1 })];
    await finish(action, "0");
    await waitFor(() =>
      expect(document.querySelector("#window-context")?.textContent).toBe("Gamma Film (2003)"),
    );
    expect(fake.openedVsView).toEqual([`${filmPath(GAMMA)}\\video.vpy`]);
    await waitFor(() =>
      expect(actionFor("subs-source")?.args).toEqual(["subs-source", "--dir", filmPath(GAMMA), "--pgs"]),
    );
  });
});

describe("command palette", () => {
  it("opens with Ctrl+Shift+P and runs a tab command", async () => {
    const user = await renderApp();
    await user.keyboard("{Control>}{Shift>}p{/Shift}{/Control}");
    const palette = await dialog("Command palette");
    await user.type(within(palette).getByLabelText("Search commands"), "open final");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(activeTab()).toBe("Final"));
    await noDialog("Command palette");
  });

  it("lists film, tab, global and switch commands", async () => {
    const user = await renderApp();
    const labels = [...(await openPalette(user)).querySelectorAll(".commandlabel")].map(
      (node) => node.textContent,
    );
    expect(labels).toEqual([
      expect.stringMatching(/^Next step: /),
      "Run mux",
      "Run audio",
      "Open film folder",
      "Open video.vpy in VSView",
      "Open Overview",
      "Open Video",
      "Open Tests",
      "Open Audio",
      "Open Subtitles",
      "Open Mux",
      "Open Encode",
      "Open Final",
      "Open job history",
      "Create film",
      "Open Queue",
      "Open Batch",
      "Open Tracker",
      "Open Storage",
      "Compare sources in VSView",
      "Open Settings",
      "Show keyboard shortcuts",
      "Report a problem",
      "Check for updates",
      "Open GitHub repository",
      "Switch to Beta Film",
    ]);
  });
});

describe("the open command palette", () => {
  it("keeps its place while a running job redraws the app", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    fake.jobs = [engineJob({ dir: ALPHA_DIR, folder: ALPHA })];
    const user = await renderApp();
    const palette = await openPalette(user);
    await advance(6000);
    expect(scrolled).not.toHaveBeenCalled();
    await user.keyboard("{ArrowDown}");
    expect(scrolled).toHaveBeenCalledTimes(1);
    const chosen = () => palette.querySelector(".commanditem.active .commandlabel")?.textContent;
    // Run mux and Run audio are off while the job runs: the keys skip them.
    expect(chosen()).toBe("Open film folder");
    await advance(6000);
    expect(chosen()).toBe("Open film folder");
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(palette.textContent).toContain("Ctrl+1");
  });
});

describe("page shortcuts", () => {
  it("open the queue and the settings", async () => {
    const user = await renderApp();
    await user.keyboard("{Control>}{Shift>}q{/Shift}{/Control}");
    expect(await screen.findByRole("heading", { name: "Encode queue" })).toBeTruthy();
    await user.keyboard("{Control>},{/Control}");
    expect(await dialog("Settings")).toBeTruthy();
  });
});

describe("dialogs opened from the title bar", () => {
  it("opens Settings and returns focus to its button", async () => {
    const user = await renderApp();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    const settings = await screen.findByRole("dialog", { name: /settings/i });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(settings.isConnected).toBe(false));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Settings");
  });

  it("opens the tracker", async () => {
    const user = await renderApp();
    await user.click(screen.getByRole("button", { name: "Tracker" }));
    expect(await screen.findByRole("dialog", { name: /tracker/i })).toBeTruthy();
  });
});

describe("notification click", () => {
  it("selects the film and opens the log of a failed job", async () => {
    await renderApp();
    await backendEvent("notification-clicked", {
      filmId: BETA,
      filmTitle: "Beta Film",
      label: "Run mux",
      logPath: "E:\\logs\\old.log",
      ok: false,
    });
    expect(await dialog("Run mux: Beta Film")).toBeTruthy();
    expect(document.querySelector("#window-context")?.textContent).toBe("Beta Film (2002)");
  });
});

describe("exit", () => {
  it("quits at once when nothing runs", async () => {
    await renderApp();
    await backendEvent("tray-exit-requested");
    await waitFor(() => expect(fake.quits).toBe(1));
    expect(fake.exitAcks).toBe(1);
  });

  it("stops the running jobs first when confirmed", async () => {
    fake.jobs = [engineJob({ dir: ALPHA_DIR, folder: ALPHA })];
    const user = await renderApp();
    await backendEvent("window-close-requested");
    const exit = await dialog("Exit enKode");
    expect(exit.textContent).toContain("Encode: Alpha Film");
    expect(fake.quits).toBe(0);
    fake.jobs = [];
    await user.click(within(exit).getByRole("button", { name: "Stop jobs and exit" }));
    await waitFor(() => expect(fake.quits).toBe(1));
    expect(fake.stopped).toEqual([9001]);
  });

  it("asks about unsaved changes before it exits", async () => {
    const user = await renderApp();
    await user.click(tab("Video"));
    await user.selectOptions(screen.getByLabelText("Preset"), "slower");
    await backendEvent("tray-exit-requested");
    await user.click(within(await dialog("Unsaved changes")).getByRole("button", { name: "Discard and close" }));
    await waitFor(() => expect(fake.quits).toBe(1));
  });
});

describe("comparisons", () => {
  const compareBar = () => screen.queryByRole("region", { name: "Compare sources status" });

  async function startSourceCompare() {
    fakeTauri.pickedFiles = ["F:\\a.mkv", "F:\\b.mkv"];
    const user = await renderApp();
    await user.click(screen.getByRole("button", { name: /^Compare sources/ }));
    const compare = await dialog("Compare sources");
    await user.click(within(compare).getByRole("button", { name: /Choose videos/ }));
    await user.click(within(compare).getByRole("button", { name: "Open in VSView" }));
    await waitFor(() => expect(compareBar()).not.toBeNull());
    return user;
  }

  it("compares sources in the background and opens VSView", async () => {
    await startSourceCompare();
    expect(compareBar()?.textContent).toContain("a · b");
    fake.actions[0].exit = "0";
    await advance(600);
    expect(fake.openedVsView).toEqual(["E:\\logs\\compare.vpy"]);
    expect(compareBar()).toBeNull();
    expect(toasts()).toContain("Compare sources: opened in VSView.");
  });

  it("Edit cancels the running source comparison and reopens it", async () => {
    const user = await startSourceCompare();
    await user.click(within(compareBar()!).getByRole("button", { name: /^More actions/ }));
    await user.click(screen.getByRole("menuitem", { name: "Edit and run again" }));
    expect(fake.stopped).toEqual([fake.actions[0].pid]);
    fake.actions[0].exit = "1";
    await advance(600);
    expect(compareBar()).toBeNull();
    const reopened = await dialog("Compare sources");
    expect(within(reopened).getByLabelText<HTMLInputElement>("Label for video 1").value).toBe("a");
  });

  it("shows a failed source comparison", async () => {
    await startSourceCompare();
    fake.actions[0].exit = "missing-script";
    await advance(600);
    expect(document.querySelector(".job-banner-failed")?.textContent).toContain("compare.vpy was not written");
  });

  it("updates the compare script when an extra line changes", async () => {
    fake.films[0].state.encode.final = true;
    fake.exitFor = (args) => (args[0] === "compare" ? "0" : null);
    const user = await renderApp();
    await user.click(tab("Final"));
    await user.click(screen.getByRole("button", { name: "Compare in VSView" }));
    await finish(actionFor("compare"), "0");
    await user.keyboard("{Escape}");
    await user.type(screen.getByLabelText("Path of a release to add"), "F:\\alt.mkv|Alt{Enter}");
    await advance(700);
    expect(actionFor("compare", "--no-ask", "--update")?.args).toEqual([
      "compare",
      "--no-ask",
      "--update",
      "F:\\alt.mkv|Alt",
      "--dir",
      ALPHA_DIR,
    ]);
    await waitFor(() => expect(screen.getByText(/The script is updated/)).toBeTruthy());
  });

  it("goes on updating the script after another tab was open, or the app was started again", async () => {
    fake.films[0].state.encode.final = true;
    fake.films[0].state.compare = { baked: false, extra: ["F:\\alt.mkv|Alt|+12"], labels: true };
    fake.exitFor = (args) => (args[0] === "compare" ? "0" : null);
    const user = await renderApp();
    await user.click(tab("Final"));
    await advance(900);
    expect(actionFor("compare")).toBeUndefined();       // nothing was changed yet
    await user.click(screen.getByRole("button", { name: "Alt: one frame more" }));
    await user.click(tab("Tests"));
    await user.click(tab("Final"));
    await advance(900);
    expect(actionFor("compare", "--no-ask", "--update")?.args).toContain("F:\\alt.mkv|Alt|+13");
  });

  it("aligns the files from their pictures", async () => {
    fake.engineFeatures = [...REQUIRED_FEATURES, "compare_align"];
    fake.films[0].state.encode.final = true;
    fake.films[0].state.compare = { baked: false, extra: ["F:\\a.mkv|A", "F:\\b.mkv|B"], labels: true };
    fake.exitFor = (args) => (args[0] === "compare" ? "0" : null);
    const log = `ALIGNED ${JSON.stringify([
      { line: "F:\\a.mkv|A ^2,0|+5", problem: "", remark: "another scan, about 8 px off in some shots" },
      { line: "F:\\b.mkv|B", problem: "no matching pictures found; set the frames by hand" },
    ])}`;
    const user = await renderApp();
    await user.click(tab("Final"));
    fake.onStart = (action) => {
      fake.logs[`E:\\logs\\${action.id}.log`] = log;
    };
    await user.click(screen.getByRole("button", { name: "Align automatically" }));
    await advance(1200);
    expect(actionFor("compare", "--no-ask", "--update")?.args).toContain("--align");
    await waitFor(() => expect(screen.getByText(/^1 of 2 files are aligned/)).toBeTruthy());
    expect(screen.getByLabelText<HTMLInputElement>("Offset of A").value).toBe("+5");
    expect(screen.getByText("2 px right")).toBeTruthy();
    expect(screen.getByText("Another scan, about 8 px off in some shots.")).toBeTruthy();
    expect(screen.getByText(/^Not aligned: no matching pictures/)).toBeTruthy();
    await advance(900);
    expect(fake.actions.filter((action) => action.args[0] === "compare")).toHaveLength(1);      // written already
  });

  it("does not cover the page with the log when VSView opens", async () => {
    fake.films[0].state.encode.final = true;
    const user = await renderApp();
    await user.click(tab("Final"));
    await user.click(screen.getByRole("button", { name: "Compare in VSView" }));
    await waitFor(() => expect(actionFor("compare")).toBeTruthy());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("runs the film comparison beside another job", async () => {
    fake.films[1].state.encode.final = true;
    const user = await renderApp();
    await runCommand(user, "Run audio");
    await user.keyboard("{Escape}");
    await user.click(sidebarFilm("Beta Film"));
    await user.click(tab("Final"));
    await user.click(screen.getByRole("button", { name: "Compare in VSView" }));
    await waitFor(() => expect(actionFor("compare")).toBeTruthy());
    expect(actionFor("compare")?.args.slice(0, 2)).toEqual(["compare", "--no-ask"]);
    expect(actionFor("compare")?.args.slice(-2)).toEqual(["--dir", BETA_DIR]);
    await waitFor(() =>
      expect(screen.getAllByRole("region", { name: "Active job" })).toHaveLength(2),
    );
    await finish(actionFor("compare"), "0");
    expect(screen.getAllByRole("region", { name: "Active job" })).toHaveLength(1);
    expect(jobBar()?.textContent).toContain("Run audio");
  });

  it("opens the crop previews and the dirty lines beside another film's job", async () => {
    const json = JSON.parse(fake.films[1].bundle.filmJson ?? "{}");
    json.video.filters.edges = ["clip = copy_edges(clip, left=1)"];
    fake.films[1].bundle.filmJson = JSON.stringify(json);
    const user = await renderApp();
    await runCommand(user, "Run audio");
    await user.keyboard("{Escape}");
    await user.click(sidebarFilm("Beta Film"));
    await user.click(tab("Video"));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Detect" }).disabled).toBe(true);
    for (const [name, prefix] of [["View source", ["view"]], ["Before/after crop", ["view"]], ["View before/after", ["edges", "--view"]]] as const) {
      const before = fake.actions.length;
      await user.click(screen.getByRole("button", { name }));
      await waitFor(() => expect(fake.actions).toHaveLength(before + 1));
      const action = fake.actions[before];
      if (prefix[0] === "edges") expect(action.args).toEqual(["edges", "--view", "--dir", BETA_DIR]);
      expect(action.args).toContain(BETA_DIR);
      expect(screen.queryByRole("dialog")).toBeNull();
      await finish(action, "0");
    }
    expect(jobBar()?.textContent).toContain("Run audio");
  });

  it("opens the deinterlace proof beside another film's encode", async () => {
    const film = fake.films[1];
    const json = JSON.parse(film.bundle.filmJson ?? "{}");
    json.video = { ...json.video, filters: { ...json.video.filters, deinterlace: { method: "qtgmc", tff: true } } };
    film.bundle.filmJson = JSON.stringify(json);
    film.state.encode.final = true;
    const user = await renderApp();
    await runCommand(user, "Run audio");
    await user.keyboard("{Escape}");
    await user.click(sidebarFilm("Beta Film"));
    await user.click(tab("Final"));
    await user.click(screen.getByRole("button", { name: "QTGMC proof" }));
    await waitFor(() => expect(actionFor("deinterlace")).toBeTruthy());
    expect(actionFor("deinterlace")?.args).toEqual(["deinterlace", "--preview", "--dir", BETA_DIR]);
    await waitFor(() => expect(screen.getAllByRole("region", { name: "Active job" })).toHaveLength(2));
    await finish(actionFor("deinterlace"), "0");
    expect(screen.getAllByRole("region", { name: "Active job" })).toHaveLength(1);
    expect(jobBar()?.textContent).toContain("Run audio");
  });
});

describe("subtitle sync", () => {
  it("keeps a check running across tabs and stops it from the activity strip", async () => {
    fake.engineFeatures = [...REQUIRED_FEATURES, "subs_check"];
    fake.answer = (args) => (args[0] === "subs-check" ? new Promise(() => {}) : undefined);
    const user = await renderApp();
    await user.click(tab("Subtitles"));
    await user.click(screen.getByRole("button", { name: "Add / check" }));
    await user.click(screen.getByRole("menuitem", { name: "Check sync" }));

    const strip = await screen.findByRole("region", { name: "Subtitle sync status" });
    expect(strip.textContent).toContain("Checking subtitles");
    expect(strip.textContent).toContain("Alpha Film");
    await user.click(tab("Mux"));
    expect(activeTab()).toBe("Mux");
    expect(screen.getByRole("region", { name: "Subtitle sync status" })).toBeTruthy();

    await user.click(within(strip).getByRole("button", { name: /Alpha Film/ }));
    await waitFor(() => expect(activeTab()).toBe("Subtitles"));
    const panel = await screen.findByRole("region", { name: "Subtitle sync" });
    expect(within(panel).getByRole("status").textContent).toContain("Listening to the film");
    expect(within(panel).getByRole("button", { name: "Stop" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add / check" }));
    expect(screen.getByRole<HTMLButtonElement>("menuitem", { name: "Checking sync…" }).disabled).toBe(true);
    await user.keyboard("{Escape}");

    await user.click(tab("Video"));
    const again = await screen.findByRole("region", { name: "Subtitle sync status" });
    await user.click(within(again).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(fake.queryCancels).toHaveLength(1));
    expect(fake.queryCancels[0]).toMatch(/^subs-check-/);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Subtitle sync status" })).toBeNull());

    await user.click(tab("Subtitles"));
    expect(
      within(screen.getByRole("region", { name: "Subtitle sync" })).getByRole("status").textContent,
    ).toBe("Check stopped. Nothing was changed.");
  });
});
