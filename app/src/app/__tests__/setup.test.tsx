import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../App";
import { ToastProvider } from "../../components/Toast";
import { loadToolPathOverrides } from "../../lib/toolPaths";
import { loadSavedSettings } from "../../lib/settings";
import { fake } from "../../test/fakeBridge";
import { advance, renderApp } from "../../test/renderApp";

const PATHS = {
  tools_dir: "D:\\enKode\\tools",
  work_dir: "D:\\enKode\\work",
  python: "D:\\enKode\\tools\\python\\cpython\\python.exe",
  vsview: "D:\\enKode\\tools\\python\\cpython\\Scripts\\vsview.exe",
  mkvtoolnix_bin: "D:\\enKode\\tools\\mkvtoolnix",
};

async function firstStart() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  render(
    <ToastProvider>
      <App />
    </ToastProvider>,
  );
  return user;
}

describe("the first start", () => {
  beforeEach(() => {
    fake.noPaths = true;
    fake.setup = { bundled: "0.9.8", installed: null, suggested: "C:\\Users\\me\\enKode" };
    fake.setupPaths = JSON.stringify(PATHS);
  });

  it("sets everything up from one button and keeps the paths", async () => {
    const user = await firstStart();
    const folder = await screen.findByLabelText("Folder");
    expect((folder as HTMLInputElement).value).toBe("C:\\Users\\me\\enKode");
    await user.type(screen.getByLabelText("Release group (optional)"), "MYGRP");
    await user.click(screen.getByRole("button", { name: "Set up enKode" }));
    expect(fake.setupRequests).toEqual([{ base: "C:\\Users\\me\\enKode", group: "MYGRP", dee: "", engineOnly: false }]);
    const run = fake.actions[fake.actions.length - 1];
    fake.logs[run.logPath] = "Setup [####------------] 3/9 22%\n== VapourSynth and VSView (the largest download)\n";
    await advance(800);
    expect(screen.getByRole("progressbar", { name: "Setup progress" }).getAttribute("aria-valuenow")).toBe("22");
    expect(screen.getByText(/the largest download/)).toBeTruthy();
    fake.exits[run.exitPath] = "0";
    await advance(800);
    await waitFor(() => expect(loadSavedSettings()).toMatchObject({ toolsDir: PATHS.tools_dir, filmPy: "D:\\enKode\\tools\\film.py", python: PATHS.python }));
    expect(loadToolPathOverrides()).toEqual({ mkvtoolnix_bin: PATHS.mkvtoolnix_bin });
  });

  it("says what went wrong and can be started again", async () => {
    const user = await firstStart();
    await user.click(await screen.findByRole("button", { name: "Set up enKode" }));
    const run = fake.actions[fake.actions.length - 1];
    fake.logs[run.logPath] = "== Python\nERROR: GitHub did not answer for astral-sh/uv; try again later\n";
    fake.exits[run.exitPath] = "1";
    await advance(800);
    expect(screen.getByRole("alert").textContent).toContain("GitHub did not answer");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("app and engine", () => {
  it("get the same version when the setup made the installation", async () => {
    fake.setup = { bundled: "0.9.9", installed: "0.9.8", suggested: "" };
    await renderApp();
    await waitFor(() => expect(fake.setupRequests).toEqual([{ base: "E:", group: "", dee: "", engineOnly: true }]));
  });

  it("an engine from Git is left alone", async () => {
    fake.setup = { bundled: "0.9.9", installed: null, suggested: "" };
    await renderApp();
    await advance(500);
    expect(fake.setupRequests).toEqual([]);
  });
});