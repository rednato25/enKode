import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetCompareDrafts } from "../../components/final/CompareSection";
import { TagSearchButton } from "../../components/TagSearchButton";
import type { Film } from "../../data/types";
import type { DescribeResult, DescriptionDraft } from "../../lib/description";
import { SAVE_DELAY_MS, resetDescriptionSessions } from "../../lib/descriptionSession";
import { REQUIRED_FEATURES } from "../../lib/engine";
import * as tmdb from "../../lib/tmdb";
import { matchesTrackerFilter } from "../../lib/tracker";
import { describeResult } from "../../test/describeFixture";
import { actionFor, fake } from "../../test/fakeBridge";
import { ALPHA, filmPath } from "../../test/fixtures";
import { activeTab, advance, renderApp, sidebarFilm, tab, toasts } from "../../test/renderApp";

const ALPHA_DIR = filmPath(ALPHA);
const noDialog = () => expect(screen.queryByRole("dialog")).toBeNull();

/** What the fake engine answers; a save changes it like film.py does. */
let engine: DescribeResult;
let saveError: string | null;

function describeAnswer(args: string[]) {
  if (args[0] !== "describe" || !args.includes(ALPHA_DIR)) return args[0] === "describe" ? describeResult({ dir: args[3] }) : undefined;
  const payload = fake.payloads[fake.payloads.length - 1];
  if (args.includes("--save")) {
    if (saveError) throw new Error(saveError);
    const sent = JSON.parse(payload) as { sources: DescriptionDraft["sources"]; notes: { key: string; text: string; hidden: boolean }[] };
    let custom = 0;
    engine = {
      ...engine,
      has_model: true,
      edited_by_hand: false,
      model: {
        ...engine.model,
        sources: sent.sources.map((row) => ({ ...row, origin: row.auto ? "remux" : "user" })),
        notes: sent.notes.map((row) => ({
          ...row,
          key: row.key && !row.key.startsWith("custom") ? row.key : `custom-${(custom += 1)}`,
          origin: row.key && !row.key.startsWith("custom") ? "auto" : "custom",
          auto: row.key && !row.key.startsWith("custom") ? row.text : null,
        })),
      },
    };
  }
  if (args.includes("--raw")) engine = { ...engine, current: payload, edited_by_hand: true };
  if (args.includes("--import") && !args.includes("--save")) {
    return { ...engine, import: { unparsed: [{ line: 9, text: "my own line" }], placeholders: [], refreshed: [], differences: ["-my own line"], counts: { sources: 2, comps: 1, notes: 3, logs: 1 } } };
  }
  return engine;
}

const saves = () => fake.queries.filter((args) => args.includes("--save"));
const lastPayload = () => JSON.parse(fake.payloads[fake.payloads.length - 1]) as ReturnType<typeof JSON.parse>;
const settle = () => advance(SAVE_DELAY_MS + 50);

async function openFinal(): Promise<UserEvent> {
  const user = await renderApp();
  await user.click(tab("Final"));
  await screen.findAllByLabelText("Release name");
  return user;
}

beforeEach(() => {
  resetDescriptionSessions();
  resetCompareDrafts();
  engine = describeResult({ dir: ALPHA_DIR });
  saveError = null;
  fake.engineFeatures = [...REQUIRED_FEATURES, "describe"];
  fake.answer = describeAnswer;
  fake.films[0].state.encode.final = true;
  fake.films[0].bundle.descriptionTxt = engine.current;
});

describe("description form", () => {
  it("adds a source used before with its credit, in two clicks, and saves it", async () => {
    const user = await openFinal();
    await user.click(screen.getByLabelText("Add source"));
    await user.click(screen.getByRole("option", { name: /iTunes, MUBI/ }));
    expect(screen.getByRole("complementary", { name: "Description preview" }).textContent).toContain(
      "Source 3: iTunes, MUBI (Subtitles) - thanks alice!",
    );
    await settle();
    expect(saves()).toEqual([["describe", "--json", "--dir", ALPHA_DIR, "--save", "@payload"]]);
    expect(lastPayload().sources[2]).toMatchObject({ id: "user-1", name: "iTunes, MUBI", provides: "Subtitles", credit: "alice" });
    await waitFor(() => expect(screen.getByText("Saved")).toBeTruthy());
  });

  it("saves what is waiting when the tab changes, without asking", async () => {
    const user = await openFinal();
    await user.type(screen.getByLabelText("Add note"), "My note.{Enter}");
    await user.click(tab("Audio"));
    noDialog();
    expect(activeTab()).toBe("Audio");
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(lastPayload().notes.map((row: { text: string }) => row.text)).toContain("My note.");
    await user.click(tab("Final"));
    expect(await screen.findByDisplayValue("My note.")).toBeTruthy();
  });

  it("adds notes under the chosen section and lets an own note move with its picker", async () => {
    const user = await openFinal();
    const topics = () => within(document.querySelector<HTMLElement>(".dnotegroups")!).getAllByRole("heading").map((item) => item.textContent);
    // Only what has notes, and Subtitles for its suggestions
    expect(topics()).toEqual(["Audio", "Subtitles", "Other notes"]);
    const preview = screen.getByRole("complementary", { name: "Description preview" });

    // Auto: filed by what it says
    await user.type(screen.getByLabelText("Add note"), "French subtitles from Source 2.{Enter}");
    expect(preview.textContent).toMatch(/▼ RELEASE NOTES ▼.*SUBTITLES/);
    expect(topics()).toEqual(["Audio", "Subtitles", "Other notes"]);
    expect(preview.textContent).toContain("French subtitles from Source 2.");
    await settle();
    expect(saves()).toHaveLength(1);
    expect(lastPayload().notes.find((row: { text: string }) => row.text === "French subtitles from Source 2."))
      .toMatchObject({ section: "subtitles" });

    await user.selectOptions(screen.getByLabelText("Section for note: French subtitles from Source 2."), "video");
    expect(preview.textContent).toMatch(/▼ RELEASE NOTES ▼VIDEO/);
    expect(preview.textContent).not.toContain("SUBTITLES");
    await settle();
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(lastPayload().notes.find((row: { text: string }) => row.text === "French subtitles from Source 2."))
      .toMatchObject({ section: "video" });
  });

  it("asks for the reason of a repack, and shows it above everything", async () => {
    await openFinal();
    expect(screen.queryByLabelText("Repack reason")).toBeNull();
    const first = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await first.click(screen.getByRole("button", { name: "Add repack reason" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Repack reason"));
    expect(screen.getByText(/does not say REPACK yet/)).toBeTruthy();
    await first.click(screen.getByRole("button", { name: "Remove the repack reason" }));
    expect(screen.queryByLabelText("Repack reason")).toBeNull();
    cleanup();
    resetDescriptionSessions();
    engine = { ...engine, name: "Film.1990.1080p.REPACK.BluRay.x264-Clear" };
    const user = await openFinal();
    await user.type(screen.getByLabelText("Repack reason"), "New source, more subtitles");
    expect(screen.getByRole("complementary", { name: "Description preview" }).textContent).toContain("▼ REPACK REASON ▼New source, more subtitles");
    await settle();
    expect(lastPayload().notes[0]).toMatchObject({ section: "repack", text: "New source, more subtitles" });
  });

  it("shows a captured link beside unsaved edits", async () => {
    saveError = "disk full";
    const user = await openFinal();
    const credit = screen.getAllByLabelText("Credit")[0];
    await user.clear(credit);
    await user.type(credit, "someone");
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("Not saved: disk full");
    engine = { ...describeResult({ dir: ALPHA_DIR, secondLink: "https://slow.pics/c/two" }) };
    fake.films[0].bundle.filmJson = fake.films[0].bundle.filmJson!.replace("{", '{"links":{"slowpics":["https://slow.pics/c/two"]},');
    saveError = null;
    await user.click(sidebarFilm("Beta Film"));
    await advance(100);
    await user.click(sidebarFilm("Alpha Film"));
    await advance(9000);
    await waitFor(() => expect(screen.getByDisplayValue("https://slow.pics/c/two")).toBeTruthy());
    expect(screen.getByDisplayValue("someone")).toBeTruthy();
  });

  it("hides and shows a generated row, and undoes a removal", async () => {
    const user = await openFinal();
    const preview = screen.getByRole("complementary", { name: "Description preview" });
    await user.click(screen.getByRole("button", { name: "Leave Film.1990.x264-GRP out of the description" }));
    expect(preview.textContent).not.toContain("GRP (Comparisons)");
    await user.click(screen.getByRole("button", { name: "Show Film.1990.x264-GRP in the description" }));
    expect(preview.textContent).toContain("Film.1990.x264-GRP (Comparisons)");
    await user.type(screen.getByLabelText("Add source"), "F:\\subs\\Arc de Feu-mHDgz.mkv{Enter}");
    expect(preview.textContent).toContain("Source 3: Arc de Feu-mHDgz (Subtitles) - thanks mHDgz!");
    await user.click(screen.getByRole("button", { name: "Remove Arc de Feu-mHDgz" }));
    expect(preview.textContent).not.toContain("Arc de Feu");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(preview.textContent).toContain("Source 3: Arc de Feu-mHDgz");
  });

  it("copies with open warnings and says what is missing", async () => {
    const user = await openFinal();
    const write = vi.spyOn(navigator.clipboard, "writeText");
    await user.clear(screen.getAllByLabelText("Credit")[1]);
    await user.keyboard("{Escape}");
    expect(screen.getByText("No credit.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Copy BBCode" }));
    expect(write.mock.calls[0][0]).toContain("[color=#8c8c8c]Film.1990.x264-GRP[/color] (Comparisons)[/size]\n");
    expect(screen.getByText(/^Copied without/).textContent).toContain("credit for Source 2, link for Source vs Encode vs GRP");
    await waitFor(() => expect(saves()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Thank GRP" }));
    expect(screen.queryByText("No credit.")).toBeNull();
  });

  it("updates the numbers only when asked", async () => {
    engine = { ...engine, has_model: true, stale: true, changes: [{ what: "bitrate", episode: null, old: "21626 kbps", new: "19000 kbps" }] };
    const user = await openFinal();
    await settle();
    expect(saves()).toEqual([]);
    expect(screen.getByText("Bitrate 21626 kbps is now 19000 kbps")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Update numbers" }));
    await waitFor(() => expect(saves()).toHaveLength(1));
  });

  it("comes back to where the film was scrolled to", async () => {
    const user = await openFinal();
    const scroller = () => document.querySelector<HTMLElement>(".screen-scroll")!;
    scroller().scrollTop = 420;
    fireEvent.scroll(scroller());
    await user.click(tab("Audio"));
    expect(scroller().scrollTop).toBe(0);
    await user.click(tab("Final"));
    expect(scroller().scrollTop).toBe(420);
    scroller().scrollTop = 0;
    fireEvent.scroll(scroller());
  });

  it("keeps an unsaved draft over a restart of the app", async () => {
    saveError = "disk full";
    const user = await openFinal();
    await user.type(screen.getByLabelText("Add note"), "Not lost.{Enter}");
    await settle();
    cleanup();
    resetDescriptionSessions();
    saveError = null;
    await openFinal();
    expect(screen.getByDisplayValue("Not lost.")).toBeTruthy();
    await settle();
    expect(saves()).toHaveLength(2);
  });

  it("moves a row with the keyboard and keeps the focus on it", async () => {
    const user = await openFinal();
    const grip = screen.getByRole("button", { name: "Move source Film.1990.x264-GRP" });
    grip.focus();
    await user.keyboard("{ArrowUp}");
    expect(screen.getAllByLabelText<HTMLInputElement>("Release name").map((field) => field.value)).toEqual([
      "Film.1990.x264-GRP",
      "Film.1990.REMUX-LHD",
    ]);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Move source Film.1990.x264-GRP");
  });
});

describe("Upload plots", () => {
  const waiting = [{ dir: ALPHA_DIR, kind: "bitrate", label: "Bitrate", started: false }];
  const uploads = () => fake.queries.filter((args) => args.includes("--upload-plots"));
  const link = "[url=https://slow.pics/c/rate]Bitrate comparison[/url]";
  let failure: string[];

  beforeEach(() => {
    failure = [];
    engine = { ...engine, plots_to_upload: waiting } as DescribeResult;
    fake.answer = (args) => {
      if (!args.includes("--upload-plots")) return describeAnswer(args);
      if (!failure.length) {
        const text = engine.text.replace("Source vs Encode[/url]", `Source vs Encode[/url]\n${link}`);
        engine = { ...engine, text, proofs: [link], current: engine.edited_by_hand ? engine.current : text, plots_to_upload: [] } as DescribeResult;
      }
      return { ...engine, proof_upload_errors: failure };
    };
  });

  it("uploads only when asked, and then the button goes away", async () => {
    const user = await openFinal();
    await settle();
    expect(uploads()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Upload plots" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Upload plots" })).toBeNull());
    expect(uploads()).toEqual([["describe", "--json", "--dir", ALPHA_DIR, "--upload-plots"]]);
    expect(screen.getByRole("complementary", { name: "Description preview" }).textContent).toContain("Bitrate comparison");
  });

  it("says how long two plots take, for slow.pics takes one a minute", async () => {
    engine = { ...engine, plots_to_upload: [...waiting, { ...waiting[0], kind: "plots", label: "Plots" }] } as DescribeResult;
    const answer = fake.answer;
    let finish = () => {};
    const user = await openFinal();
    await settle();
    fake.answer = (args) =>
      args.includes("--upload-plots") ? new Promise((resolve) => { finish = () => resolve(answer?.(args)); }) : answer?.(args);
    await user.click(screen.getByRole("button", { name: "Upload plots" }));
    expect(await screen.findByText(/this takes about a minute/)).toBeTruthy();
    finish();
    await waitFor(() => expect(screen.queryByText(/this takes about a minute/)).toBeNull());
  });

  it("Copy BBCode uploads them first, so that their links are in what is copied", async () => {
    const user = await openFinal();
    await settle();
    const write = vi.spyOn(navigator.clipboard, "writeText");
    await user.click(screen.getByRole("button", { name: "Copy BBCode" }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    expect(uploads()).toHaveLength(1);
    expect(write.mock.calls[0][0]).toContain(link);
  });

  it("Copy BBCode copies the rest when slow.pics does not answer", async () => {
    failure = ["Film Bitrate: slow.pics HTTP 503"];
    const user = await openFinal();
    await settle();
    const write = vi.spyOn(navigator.clipboard, "writeText");
    await user.click(screen.getByRole("button", { name: "Copy BBCode" }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    expect(write.mock.calls[0][0]).toContain("Source vs Encode");
    expect(screen.getAllByRole("alert").some((node) => node.textContent?.includes("slow.pics HTTP 503"))).toBe(true);
  });

  it("is not there when every plot has a link or the engine cannot upload", async () => {
    engine = { ...engine, plots_to_upload: undefined } as DescribeResult;
    await openFinal();
    expect(screen.queryByRole("button", { name: "Upload plots" })).toBeNull();
  });

  it("says why an upload failed and goes on with it", async () => {
    failure = ["Film Bitrate: slow.pics HTTP 503"];
    const user = await openFinal();
    await user.click(screen.getByRole("button", { name: "Upload plots" }));
    expect((await screen.findByRole("alert")).textContent).toContain("slow.pics HTTP 503");
    failure = [];
    await user.click(screen.getByRole("button", { name: "Upload plots" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(uploads()).toHaveLength(2);
  });

  it("saves waiting edits first and keeps them", async () => {
    const user = await openFinal();
    await user.type(screen.getByLabelText("Add note"), "Mine.{Enter}");
    await user.click(screen.getByRole("button", { name: "Upload plots" }));
    await waitFor(() => expect(uploads()).toHaveLength(1));
    const order = fake.queries.filter((args) => args.includes("--save") || args.includes("--upload-plots"));
    expect(order.map((args) => args.includes("--save"))).toEqual([true, false]);
    expect(await screen.findByDisplayValue("Mine.")).toBeTruthy();
  });

  it("gives the link for a text edited by hand, which stays as it is", async () => {
    engine = { ...engine, edited_by_hand: true, current: `${engine.current}my own line\n` };
    fake.films[0].bundle.descriptionTxt = engine.current;
    const user = await renderApp();
    await user.click(tab("Final"));
    const editor = await screen.findByLabelText<HTMLTextAreaElement>("Description text (BBCode)");
    await user.click(screen.getByRole("button", { name: "Upload plots" }));
    expect((await screen.findByText(link)).tagName).toBe("CODE");
    expect(editor.value).toBe(engine.current);
    expect(saves()).toEqual([]);
  });
});

describe("a description edited by hand", () => {
  beforeEach(() => {
    engine = { ...engine, edited_by_hand: true, current: `${engine.current}my own line\n` };
    fake.films[0].bundle.descriptionTxt = engine.current;
  });

  it("is written only after the user has seen what the form leaves out", async () => {
    const user = await renderApp();
    await user.click(tab("Final"));
    const editor = await screen.findByLabelText<HTMLTextAreaElement>("Description text (BBCode)");
    expect(editor.value).toContain("my own line");
    await settle();
    expect(fake.payloads).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Turn into editable form" }));
    const review = await screen.findByRole("region", { name: "Text read into the form" });
    expect(review.textContent).toContain("Not kept: 1 line");
    expect(fake.payloads).toEqual([]);
    await user.click(within(review).getByRole("button", { name: "Use the form" }));
    await screen.findAllByLabelText("Release name");
    expect(saves()[0]).toEqual(["describe", "--json", "--dir", ALPHA_DIR, "--import", "--save", "@payload"]);
  });

  it("names the share of the source bitrate when it changed", async () => {
    const change = { what: "video bitrate", episode: null, old: "64%", new: "66%" } as unknown as DescribeResult["changes"][number];
    engine = { ...engine, stale: true, changes: [change] };
    const user = await renderApp();
    await user.click(tab("Final"));
    expect(await screen.findByText("Share of the source bitrate 64% is now 66%")).toBeTruthy();
  });

  it("saves the text itself with --raw", async () => {
    const user = await renderApp();
    await user.click(tab("Final"));
    await user.type(await screen.findByLabelText("Description text (BBCode)"), "more");
    await settle();
    expect(fake.queries[fake.queries.length - 1]).toEqual(["describe", "--json", "--dir", ALPHA_DIR, "--raw", "@payload"]);
    expect(fake.payloads[0]).toContain("more");
  });
});

describe("an engine without describe", () => {
  it("edits the text and offers Build description", async () => {
    fake.engineFeatures = [...REQUIRED_FEATURES];
    const user = await renderApp();
    await user.click(tab("Final"));
    await user.type(await screen.findByLabelText("Description text (BBCode)"), "x");
    await settle();
    expect(fake.descriptions[0]).toMatchObject({ filmDir: ALPHA_DIR });
    expect(screen.getByRole("button", { name: "Build description" })).toBeTruthy();
  });
});

describe("slow.pics capture", () => {
  it("says once that a link could not be saved, and keeps trying", async () => {
    fake.uploads = [{ url: "https://slow.pics/c/two", filmDirs: [ALPHA_DIR] }];
    fake.linkError = "film.json is locked";
    const told = () => toasts().filter((text) => text.includes("film.json is locked")).length;
    await renderApp();
    await advance(4500);
    expect(told()).toBe(1);
    await advance(6000);
    expect(fake.savedLinks.length).toBeGreaterThan(2);
    expect(told()).toBe(0);
    fake.linkError = null;
    await advance(4500);
    expect(toasts()).toContain("Slow.pics link saved to Alpha Film.");
  });
});

describe("Tracker", () => {
  it("shows the film's text, copies it and opens the release page", async () => {
    fake.tracker = {
      releases: null,
      tracker: JSON.stringify({ schema: 1, updatedAt: "", entries: [{ id: ALPHA, name: ALPHA, title: "Alpha", year: "2001", description: "old copy", descriptionUpdatedAt: "2026-01-01", firstSeenAt: "2026-01-01" }] }),
    };
    const user = await renderApp();
    const write = vi.spyOn(navigator.clipboard, "writeText");
    await user.click(screen.getByRole("button", { name: "Tracker" }));
    const dialog = await screen.findByRole("dialog", { name: /tracker/i });
    await user.click(await within(dialog).findByRole("button", { name: /^Alpha Film/ }));
    const text = within(dialog).getByLabelText<HTMLTextAreaElement>("Description");
    expect(text.value).toBe(engine.current);
    expect(text.readOnly).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: "Copy BBCode" }));
    expect(write).toHaveBeenCalledWith(engine.current);
    await user.click(within(dialog).getByRole("button", { name: "Open release page" }));
    await waitFor(() => noDialog());
    expect(activeTab()).toBe("Final");
  });

  it("filters", () => {
    const now = new Date("2026-12-23T12:00:00");
    const entry = { id: "a", name: "a", title: "a", year: "", description: "", firstSeenAt: "", folderExists: true, muxedAt: "2026-12-02" };
    expect(matchesTrackerFilter(entry, "open", now)).toBe(true);
    expect(matchesTrackerFilter({ ...entry, uploadedAt: "2026-12-03" }, "open", now)).toBe(false);
    expect(matchesTrackerFilter({ ...entry, folderExists: undefined }, "open", now)).toBe(false);
    expect(matchesTrackerFilter(entry, "month", now)).toBe(true);
    expect(matchesTrackerFilter({ ...entry, muxedAt: "2026-11-30" }, "month", now)).toBe(false);
  });
});

describe("tag search", () => {
  it("shows the reason the backend gives", async () => {
    vi.spyOn(tmdb, "searchTmdb").mockRejectedValue("TMDb: 401 invalid key");
    const film = { id: "a", title: "Kes", year: "1969" } as Film;
    const user = userEvent.setup();
    render(<TagSearchButton film={film} apiKey="key" tvdbApiKey="" existing={{ imdb: "", tmdb: "", tvdb: "" }} onApply={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Search…" }));
    expect((await screen.findByRole("alert")).textContent).toBe("TMDb: 401 invalid key");
  });
});

describe("Mux", () => {
  it("offers Title (Year) and shows the IDs once", async () => {
    const user = await renderApp();
    await user.click(tab("Mux"));
    await user.click(screen.getByRole("button", { name: "Use “Alpha Film (2001)”" }));
    expect(screen.getByLabelText<HTMLInputElement>("Container title").value).toBe("Alpha Film (2001)");
    expect(screen.queryByText("Current IDs")).toBeNull();
    expect(screen.getAllByDisplayValue("tt1234567")).toHaveLength(1);
  });

  it("is not dirty for a film without chapters.xml", async () => {
    fake.chapters = { xml: null, qpfile: null };
    const user = await renderApp();
    await user.click(tab("Mux"));
    await screen.findByText("No chapters in the draft");
    await user.click(tab("Audio"));
    noDialog();
    expect(activeTab()).toBe("Audio");
    expect(actionFor("set")).toBeUndefined();
  });
});
