import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { DependenciesPanel } from "../../components/DependenciesPanel";
import { compareVersions, versionIsCurrent } from "../../lib/dependencies";
import { resetReleaseCache } from "../../lib/dependencyUpdates";
import { resetToolUpdates, storedToolUpdates } from "../../lib/useToolUpdates";
import { fake } from "../../test/fakeBridge";
import { engineJob } from "../../test/fixtures";

const SETTINGS = {
  workDir: "E:\\work", toolsDir: "E:\\tools", filmPy: "E:\\tools\\film.py", python: "C:\\py\\python.exe",
  vsview: "C:\\py\\Scripts\\vsview.exe", notifications: false, tmdbApiKey: "", tvdbApiKey: "",
};
const DEEW = "E:\\tools\\audio\\deew.exe";
const TRUEHDD = "E:\\tools\\audio\\truehdd.exe";
const SHA = "a".repeat(64);
const github = (tag: string, name: string) =>
  JSON.stringify({ tag_name: tag, assets: [{ name, browser_download_url: `https://github.com/x/${name}`, digest: `sha256:${SHA}` }] });
let passes = true;

beforeEach(() => {
  window.localStorage.clear();
  resetToolUpdates();
  resetReleaseCache();
  passes = true;
  fake.tools = { [DEEW]: "deew 5.9.3", [TRUEHDD]: "truehdd 0.6.3", "E:\\tools\\audio\\ffmpeg.exe": "ffmpeg version n9.1-7-gb19b", "E:\\tools\\audio\\ffprobe.exe": "x", "C:\\py\\Scripts\\vsview.exe": "vsview 0.17.0" };
  fake.http = (url) => {
    if (url.includes("pcrlnd/deew")) return github("5.10.0", "deew.exe");
    if (url.includes("truehdd/truehdd")) return github("0.8.0", "truehdd-0.8.0-x86_64-pc-windows-msvc.zip");
    if (url.includes("FFmpeg/FFmpeg")) return '[{"ref":"refs/tags/n9.0.3"},{"ref":"refs/tags/n9.1"},{"ref":"refs/tags/n9.1.1"},{"ref":"refs/tags/n9.2-dev"}]';
    if (url.includes("pypi.org/pypi/vsview")) return '{"info":{"version":"0.17.1"}}';
    throw new Error("offline");
  };
  fake.answer = (args) =>
    args[0] === "tool-check" ? [{ id: args[1], ok: passes, tests: [{ name: "DD+ 5.1", ok: passes, error: passes ? "" : "exit code 1" }] }] : undefined;
  fake.onInstall = (path) => {
    fake.tools[path] = path === DEEW ? "deew 5.10.0" : "truehdd 0.8.0";
  };
});

const show = (props: object = {}) =>
  render(<DependenciesPanel settings={SETTINGS} overrides={{}} platform="windows" canTest onOverrideChange={() => {}} {...props} />);
const list = () => screen.findByRole("region", { name: "Updates" });
const row = (panel: HTMLElement, name: string) => within(panel).getByText(name).closest("li")!;

describe("tool updates", () => {
  it("lists only what is newer, with a download page where enKode cannot install", async () => {
    show();
    const panel = await list();
    expect([...panel.querySelectorAll("li > b")].map((node) => node.textContent)).toEqual(["truehdd", "FFmpeg / ffprobe", "VSView", "deew"]);
    expect(row(panel, "FFmpeg / ffprobe").textContent).toContain("9.1.1");
    expect(within(row(panel, "FFmpeg / ffprobe")).getByRole("button", { name: "Download" })).toBeTruthy();
    await waitFor(() => expect(storedToolUpdates().updates).toHaveLength(4));
  });

  it("updates truehdd before deew, tests both, and can go back", async () => {
    const user = userEvent.setup();
    show();
    await user.click(within(row(await list(), "deew")).getByRole("button", { name: "Update" }));
    await screen.findByText("5.10.0 is installed and passed its test.");
    expect(fake.installs.map((item) => item.destination)).toEqual([TRUEHDD, DEEW]);
    expect(fake.installs[1]).toMatchObject({ sha256: SHA, testArgs: ["--version"] });
    expect(fake.queries).toEqual([["tool-check", "truehdd", "--json"], ["tool-check", "deew", "--json"]]);
    expect(within(await list()).queryByText("deew")).toBeNull();

    fake.onRestore = () => {
      fake.tools[DEEW] = "deew 5.9.3";
    };
    const card = screen.getByText("5.10.0 is installed and passed its test.").closest("article")!;
    await user.click(within(card).getByRole("button", { name: "Undo" }));
    await screen.findByText("5.9.3 is back.");
    expect(fake.restored).toEqual([[DEEW]]);
    // The version that was undone is not offered again.
    expect(within(await list()).queryByText("deew")).toBeNull();
    expect(card.textContent).toContain("Skipped: 5.9.3 → 5.10.0");
  });

  it("puts the old version back when the new one fails its test", async () => {
    const user = userEvent.setup();
    show();
    passes = false;
    fake.onRestore = (paths) => {
      fake.tools[paths[0]] = "truehdd 0.6.3";
    };
    await user.click(within(row(await list(), "truehdd")).getByRole("button", { name: "Update" }));
    expect(await screen.findByText("0.8.0 failed its test (DD+ 5.1: exit code 1), so 0.6.3 was put back.")).toBeTruthy();
    expect(fake.restored).toEqual([[TRUEHDD]]);
    expect(storedToolUpdates().skipped).toEqual({ truehdd: "0.8.0" });
  });

  it("locks the tools for the whole update, and starts none while a job runs", async () => {
    const user = userEvent.setup();
    show();
    await user.click(within(row(await list(), "truehdd")).getByRole("button", { name: "Update" }));
    await screen.findByText("0.8.0 is installed and passed its test.");
    await waitFor(() => expect(fake.toolLock).toEqual(["begin", "end"]));
    fake.jobs = [engineJob({ dir: "E:\\work\\A", folder: "A" })];
    await user.click(within(row(await list(), "deew")).getByRole("button", { name: "Update" }));
    expect((await screen.findAllByText(/^Wait until encode is finished/)).length).toBeGreaterThan(0);
    expect(fake.installs).toHaveLength(1);
  });

  it("does not claim a test that a tool does not have, and names versions nobody made a film with", async () => {
    const user = userEvent.setup();
    const http = fake.http;
    fake.http = (url) => (url.includes("pcrlnd/deew") ? github("5.11.0", "deew.exe") : http(url));
    fake.answer = (args) => (args[0] === "tool-check" ? [{ id: args[1], ok: true, tests: [] }] : undefined);
    show();
    const panel = await list();
    expect(row(panel, "deew").textContent).toContain("not tried on a film yet");
    expect(row(panel, "truehdd").textContent).not.toContain("not tried");
    await user.click(within(row(panel, "truehdd")).getByRole("button", { name: "Update" }));
    await screen.findByText("0.8.0 is installed and starts; it has no test of its own.");
  });

  it("goes back to the exact pip version", async () => {
    const user = userEvent.setup();
    show();
    passes = false;
    await user.click(within(row(await list(), "VSView")).getByRole("button", { name: "Update" }));
    await screen.findByText(/so 0\.17\.0 was put back/);
    expect(fake.pip).toEqual([
      ["vsview[recommended]", undefined],
      ["vsview[recommended]", "0.17.0"],
    ]);
  });

  it("changes nothing while a job runs", async () => {
    show({ lockedReason: "Wait for the running job to finish." });
    const panel = await list();
    for (const button of within(panel).getAllByRole<HTMLButtonElement>("button", { name: /^Update/ })) expect(button.disabled).toBe(true);
    expect(panel.textContent).toContain("Wait for the running job to finish.");
  });

  it("forgets a skipped version until a newer one comes", async () => {
    const user = userEvent.setup();
    show();
    await user.click(within(row(await list(), "VSView")).getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Updates" })).queryByText("VSView")).toBeNull());
    expect(storedToolUpdates().updates.map((item) => item.id)).not.toContain("vsview");
  });
});

describe("version comparison", () => {
  it("does not take 5.9.1 for 5.9.10", () => {
    expect(versionIsCurrent("5.9.10", "5.9.1")).toBe(false);
    expect(versionIsCurrent("5.9.1", "5.9.10")).toBe(true);
    expect(versionIsCurrent("v0.6.0", "0.6.0+gb9daef9")).toBe(true);
    expect(versionIsCurrent("4.3+22+73", "4.3+22+73-1e85ca6eb (Patman)")).toBe(true);
    expect(versionIsCurrent("4.3+22+80", "4.3+22+73-1e85ca6eb (Patman)")).toBe(false);
    expect(versionIsCurrent("1.5", "1.5.0")).toBe(true);
    expect(compareVersions("9.1", "9.1.1")).toBeLessThan(0);
  });
});
