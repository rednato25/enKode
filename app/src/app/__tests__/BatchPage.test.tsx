import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { REQUIRED_FEATURES } from "../../lib/engine";
import { actionFor, fake } from "../../test/fakeBridge";
import { filmPath, makeFilm, type FakeFilmOptions } from "../../test/fixtures";
import { advance, renderApp, runCommand, sidebarFilm, toasts } from "../../test/renderApp";

const E1 = "Show.S01E01.1080p.BluRay.x264-Clear";
const E2 = "Show.S01E02.1080p.BluRay.x264-Clear";
const DONE = "Zulu.2001.1080p.BluRay.x264-Clear";

const POINTS = JSON.stringify({
  codec: "x264",
  src_kbps: 30431,
  recommended: 16.2,
  points: [
    [16, 17995.19, 18.39],
    [17, 15389.82, 19.43],
    [18, 13015.21, 20.5],
  ],
});

/** A film with finished CRF tests; `rate_set` null: the CRF was never chosen. */
const tested = (folder: string, patch: Partial<FakeFilmOptions> = {}) => {
  const film = makeFilm({ folder, ...patch, bundle: { testsCrfPointsJson: POINTS, ...patch.bundle } });
  film.state.encode.video_ready = false;
  film.state.tests = { logs: ["crf_16.log"], vmaf: [], has_results: true, at: "2026-12-22 20:00:00" };
  return film;
};

const page = () => document.querySelector("section.screen")?.getAttribute("data-screen");
const dialog = (name: string) => screen.findByRole("dialog", { name });
const crf = (title: string) => screen.getByRole<HTMLInputElement>("textbox", { name: `CRF for ${title}` });
const row = (title: string) => crf(title).closest("tr")!;
const sets = () => fake.queries.filter((args) => args[0] === "set");

async function openBatch() {
  const user = await renderApp();
  await user.click(screen.getByRole("button", { name: "Batch" }));
  return user;
}

beforeEach(() => {
  fake.engineFeatures = [...REQUIRED_FEATURES, "copy_settings"];
  const finished = makeFilm({ folder: DONE, nextKey: "done" });
  finished.state.encode.final = true;
  fake.films = [tested(E1), tested(E2), finished];
  fake.exitFor = (args) => (args[0] === "queue" ? "0" : null);
});

describe("Batch navigation", () => {
  it("opens and closes from the title bar, Ctrl+B and the palette", async () => {
    const user = await openBatch();
    expect(page()).toBe("batch");
    expect(document.querySelector("#window-context")?.textContent).toBe("Batch");
    await user.keyboard("{Control>}b{/Control}");
    expect(page()).toBe("encode");
    await runCommand(user, "Open Batch");
    await waitFor(() => expect(page()).toBe("batch"));
  });

  it("asks before typed CRFs are left, and discards them on request", async () => {
    const user = await openBatch();
    await user.clear(crf("Show · S01E01"));
    await user.type(crf("Show · S01E01"), "16.5");
    await user.click(screen.getByRole("button", { name: "Batch" }));
    const ask = await dialog("Unsaved changes");
    expect(ask.textContent).toContain("Batch CRFs");
    await user.click(within(ask).getByRole("button", { name: "Discard and continue" }));
    await waitFor(() => expect(page()).toBe("encode"));
    expect(sets()).toEqual([]);
  });

  it("opens a film from its title", async () => {
    const user = await openBatch();
    await user.click(screen.getByRole("button", { name: "S01E02" }));
    expect(page()).toBe("encode");
    expect(document.querySelector("#window-context")?.textContent).toContain("S01E02");
  });
});

describe("Batch table", () => {
  it("groups the series, hides finished films and follows the typed CRF", async () => {
    const user = await openBatch();
    const table = screen.getByRole("table", { name: "Films" });
    expect(within(table).getByRole("rowheader").textContent).toBe("Show 2");
    expect(table.querySelectorAll("tr[data-film]")).toHaveLength(2);
    const before = row("Show · S01E01").textContent;
    await user.clear(crf("Show · S01E01"));
    await user.type(crf("Show · S01E01"), "17");
    const after = row("Show · S01E01").textContent;
    expect(after).not.toBe(before);
    expect(after).toMatch(/15 \d{3}/);
    await user.type(crf("Show · S01E01"), "x");
    expect(crf("Show · S01E01").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save 1 CRF" }).disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "All 3" }));
    expect(table.querySelectorAll("tr[data-film]")).toHaveLength(3);
  });

  it("works from the keyboard", async () => {
    const user = await openBatch();
    row("Show · S01E01").focus();
    await user.keyboard(" {ArrowDown} ");
    expect(screen.getByText("2 of 2 films selected")).toBeTruthy();
    await user.keyboard("{ArrowUp}{Enter}");
    expect(document.activeElement).toBe(crf("Show · S01E01"));
    await user.keyboard("16{Enter}17{Escape}");
    expect(crf("Show · S01E01").value).toBe("16");
    expect(crf("Show · S01E02").value).toBe("20");
    expect(document.activeElement).toBe(row("Show · S01E02"));
    await user.keyboard("{ArrowRight}");
    await user.click(screen.getByRole("button", { name: "Use CRF 18" }));
    expect(crf("Show · S01E02").value).toBe("18");
  });
});

describe("Batch bulk actions", () => {
  it("fills the recommended CRFs without saving, then saves them", async () => {
    const user = await openBatch();
    await user.click(screen.getByRole("checkbox", { name: "Select all films of Show" }));
    await user.click(screen.getByRole("button", { name: "Fill recommended" }));
    expect(crf("Show · S01E01").value).toBe("16.2");
    expect(sets()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Save 2 CRFs" }));
    await waitFor(() => expect(sets()).toHaveLength(2));
    expect(sets()[0]).toEqual(["set", "--dir", filmPath(E1), "crf=16.2"]);
    expect(actionFor("queue")).toBeUndefined();
  });

  it("queues the tests of the selected films with one list", async () => {
    const user = await openBatch();
    await user.click(screen.getByRole("checkbox", { name: "Select all films" }));
    await user.click(screen.getByRole("button", { name: "Queue tests…" }));
    const tests = await dialog("Queue tests");
    const list = within(tests).getByRole("textbox", { name: "CRF list" });
    await user.clear(list);
    await user.type(list, "17, 18.5");
    await user.click(within(tests).getByRole("button", { name: "Queue tests of 2 films" }));
    await waitFor(() =>
      expect(actionFor("queue", "addtest")?.args).toEqual([
        "queue", "addtest", filmPath(E1), filmPath(E2),
        "--test-mode", "crf", "--test-value", "17,18.5", "--no-start",
      ]),
    );
    expect(actionFor("queue", "add")).toBeUndefined();
  });

  it("queues encodes only after the confirmation, and leaves out CRFs nobody chose", async () => {
    const user = await openBatch();
    await user.clear(crf("Show · S01E01"));
    await user.type(crf("Show · S01E01"), "16.5");
    await user.click(screen.getByRole("checkbox", { name: "Select all films" }));
    await user.click(screen.getByRole("button", { name: "Queue encodes…" }));
    const preflight = await dialog("Queue encodes");
    const confirm = await within(preflight).findByRole("button", { name: "Save CRFs and queue 1 encode" });
    expect(preflight.textContent).toContain("CRF not chosen after the tests. Check the box to use CRF 20.");
    const [first, second] = within(preflight).getAllByRole<HTMLInputElement>("checkbox");
    expect([first.checked, second.checked]).toEqual([true, false]);
    expect(actionFor("queue")).toBeUndefined();

    await user.click(second);
    expect(confirm.textContent).toBe("Save CRFs and queue 2 encodes");
    fake.onStart = (action) => {
      if (action.args[1] === "add") fake.queue.txt = `${filmPath(E1)}\n${filmPath(E2)}\n`;
    };
    await user.click(confirm);
    await waitFor(() =>
      expect(actionFor("queue", "add")?.args).toEqual(["queue", "add", filmPath(E1), filmPath(E2), "--no-start"]),
    );
    expect(sets().map((args) => args[3])).toEqual(["crf=16.5", "crf=20"]);
    await waitFor(() => expect(toasts()).toContain("2 encodes queued."));
    expect(screen.queryByRole("dialog", { name: "Queue encodes" })).toBeNull();
    await advance(500);
    expect(actionFor("queue", "run")).toBeTruthy();
  });

  it("does not offer a film whose check failed", async () => {
    fake.preflight = { check: { code: 1, stdout: "ERROR: not enough space on E:\n", stderr: "" }, diskFree: 1 };
    const user = await openBatch();
    await user.click(screen.getByRole("checkbox", { name: "Select Show · S01E01" }));
    await user.click(screen.getByRole("button", { name: "Queue encodes…" }));
    const preflight = await dialog("Queue encodes");
    await within(preflight).findByText("not enough space on E:");
    expect(within(preflight).getByRole<HTMLInputElement>("checkbox").disabled).toBe(true);
  });

  it("copies settings and shows what was skipped", async () => {
    fake.answer = (args) =>
      args[0] === "copy-settings"
        ? [{ dir: filmPath(E2), applied: ["tune"], skipped: [{ field: "crop", reason: "different source size" }], error: null }]
        : undefined;
    const user = await openBatch();
    await user.click(screen.getByRole("checkbox", { name: "Select Show · S01E02" }));
    await user.click(screen.getByRole("button", { name: "Copy settings from…" }));
    const copy = await dialog("Copy settings");
    expect(within(copy).getByRole<HTMLSelectElement>("combobox", { name: "From" }).value).toBe(E1);
    await user.click(within(copy).getByRole("button", { name: "Copy to 1 film" }));
    const result = await dialog("Settings copied");
    expect(result.textContent).toContain("Crop and size not copied: different source size");
    expect(fake.queries.find((args) => args[0] === "copy-settings")).toEqual([
      "copy-settings", "--from", filmPath(E1), "--to", filmPath(E2),
      "--fields", "tune,filters,crop,audio,subs_policy", "--json",
    ]);
  });

  it("gives way to a film picked in the sidebar", async () => {
    const user = await openBatch();
    await user.click(sidebarFilm("S01E01"));
    expect(page()).toBe("encode");
  });
});
