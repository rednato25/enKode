import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { REQUIRED_FEATURES } from "../../lib/engine";
import { EMPTY_PARTS, joinReleaseName } from "../../lib/releaseName";
import { actionFor, fake } from "../../test/fakeBridge";
import { emitFileDrop, fakeTauri } from "../../test/fakeTauri";
import { engineJob, filmPath, makeFilm, WORK_DIR } from "../../test/fixtures";
import { advance, renderApp } from "../../test/renderApp";

const FILES = ["E:\\mine\\Road to Harbin\\ep1.mkv", "E:\\mine\\Road to Harbin\\ep2.mkv"];
const NAME = (episode: string, year = "") => `Road.to.Harbin${year}.S01${episode}.1080p.BluRay.x264-Clear`;

/** Names the way the engine does it for ep1.mkv, ep2.mkv. */
function suggest(args: string[]) {
  const src = args[args.length - 1];
  const parts = {
    ...EMPTY_PARTS,
    title: "Road.to.Harbin",
    season: "S01",
    episode: `E0${/ep(\d)/.exec(src)?.[1] ?? 1}`,
    resolution: "1080p",
    source: "BluRay",
    codec: args[args.indexOf("--codec") + 1],
    group: args[args.indexOf("--tier") + 1] === "compact" ? "Small" : "Clear",
  };
  return [{ ...parts, src, name: joinReleaseName(parts), dir: "", exists: false, error: null }];
}

const form = (name: string | RegExp) => screen.findByRole("dialog", { name });
const value = (scope: HTMLElement, label: string) => within(scope).getByLabelText<HTMLInputElement>(label).value;
const button = (scope: HTMLElement, name: string | RegExp) =>
  within(scope).getByRole<HTMLButtonElement>("button", { name });

async function openWith(user: UserEvent, files: string[]) {
  fakeTauri.pickedFiles = files;
  await user.click(screen.getByRole("button", { name: "Create film" }));
  await user.click(button(await form("Create film"), "Choose files"));
  const dialog = await form(files.length > 1 ? `Create ${files.length} films` : "Create film");
  await waitFor(() => expect(dialog.textContent).not.toContain("Reading"));
  return dialog;
}

beforeEach(() => {
  fake.engineFeatures = [
    ...REQUIRED_FEATURES, "suggest_names", "newbatch_plan", "queue_tests_on_create", "copy_settings",
  ];
  fake.answer = (args) => (args[0] === "suggest-names" ? suggest(args) : undefined);
});

describe("one film", () => {
  it("proposes the name, creates it with its tests and opens it", async () => {
    const user = await renderApp();
    const create = await openWith(user, [FILES[0]]);
    expect(value(create, "Release name")).toBe(NAME("E01"));
    await user.click(button(create, "Create film and queue tests"));
    const { args, cwd } = actionFor("newbatch")!;
    expect(cwd).toBe(WORK_DIR);
    expect(JSON.parse(args[2])).toEqual([{ src: FILES[0], name: NAME("E01") }]);
    expect(args.slice(-2)).toEqual(["--queue-tests", "auto"]);
    expect(args).not.toContain("--queue");

    expect(await form("Creating 1 film")).toBeTruthy();
    fake.films = [...fake.films, makeFilm({ folder: NAME("E01"), modified: 1 })];
    fake.queue.txt = `${filmPath(NAME("E01"))}\ttest {"mode":"crf","value":"auto","variants":[]}\n`;
    const action = actionFor("newbatch")!;
    fake.logs[action.logPath] = `=== [1/1] ep1.mkv ===\nwritten: ${filmPath(NAME("E01"))}\\film.json\n`;
    action.exit = "0";
    await advance(1200);
    await waitFor(() =>
      expect(document.querySelector("#window-context")?.textContent).toContain("Road to Harbin · S01E01"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fake.openedVsView).toEqual([`${filmPath(NAME("E01"))}\\video.vpy`]);
    expect(actionFor("subs-source")).toBeUndefined();
    await waitFor(() => expect(actionFor("queue", "run")).toBeTruthy());
  });

  it("can be started while an encode runs", async () => {
    fake.jobs = [engineJob({ dir: "E:\\work\\Other", folder: "Other" })];
    const user = await renderApp();
    const create = await openWith(user, [FILES[0]]);
    await user.click(button(create, /^Create film/));
    expect(actionFor("newbatch")).toBeTruthy();
  });

  it("does not steal the screen when its progress was hidden", async () => {
    const user = await renderApp();
    await user.click(button(await openWith(user, [FILES[0]]), /^Create film/));
    const progress = await form("Creating 1 film");
    await user.click(within(progress).getAllByRole("button", { name: "Hide" })[1]);
    const before = document.querySelector("#window-context")?.textContent;
    fake.films = [...fake.films, makeFilm({ folder: NAME("E01"), modified: 1 })];
    const action = actionFor("newbatch")!;
    fake.logs[action.logPath] = `written: ${filmPath(NAME("E01"))}\\film.json\n`;
    action.exit = "0";
    await advance(2000);
    expect(document.querySelector("#window-context")?.textContent).toBe(before);
  });
});

describe("copying settings", () => {
  it("also offers released films whose folder is gone", async () => {
    fake.engineFeatures = [...fake.engineFeatures!, "history"];
    const recipe = (name: string, folder: boolean) => ({ name, file: `E:\\work\\_history\\${name}.json`, codec: "x264", tier: "transparent", folder });
    fake.answer = (args) =>
      args[0] === "suggest-names" ? suggest(args) : args[0] === "history" ? [recipe("Gone.2001-Clear", false), recipe("Here.2002-Clear", true)] : undefined;
    const user = await renderApp();
    const create = await openWith(user, [FILES[0]]);
    const select = within(create).getByLabelText("Copy settings from");
    await waitFor(() => expect(select.textContent).toContain("Gone.2001-Clear"));
    expect(select.textContent).not.toContain("Here.2002-Clear");
    await user.selectOptions(select, "Gone.2001-Clear");
    await user.click(button(create, /^Create film/));
    const { args } = actionFor("newbatch")!;
    expect(args[args.indexOf("--copy-from") + 1]).toBe("E:\\work\\_history\\Gone.2001-Clear.json");
  });
});

describe("the codec", () => {
  const hdrFiles = (matching: RegExp) => {
    fake.answer = (args) =>
      args[0] === "suggest-names" ? suggest(args).map((row) => ({ ...row, hdr: matching.test(row.src) ? "HDR10" : "" })) : undefined;
  };
  const codec = () => {
    const { args } = actionFor("newbatch")!;
    return args[args.indexOf("--codec") + 1];
  };

  it("follows the source until the user picks one", async () => {
    hdrFiles(/./);
    const user = await renderApp();
    const create = await openWith(user, [FILES[0]]);
    await waitFor(() => expect(value(create, "Release name")).toContain("x265"));
    await user.click(button(create, /^x264/));
    await waitFor(() => expect(create.textContent).toContain("x264 loses the HDR"));
    expect(button(create, /^Create film/).disabled).toBe(true);
    await user.click(button(create, /^x265/));
    await waitFor(() => expect(button(create, /^Create film/).disabled).toBe(false));
    await user.click(button(create, /^Create film/));
    expect(codec()).toBe("x265");
  });

  it("does not take HDR and SDR films together", async () => {
    hdrFiles(/ep2/);
    const user = await renderApp();
    const create = await openWith(user, FILES);
    await waitFor(() => expect(create.textContent).toContain("create the HDR films on their own"));
    expect(button(create, /^Create 2 films/).disabled).toBe(true);
  });
});

describe("a series", () => {
  it("applies the series fields to every film and keeps single edits", async () => {
    const user = await renderApp();
    const create = await openWith(user, FILES);
    expect(value(create, "Episode of ep2.mkv")).toBe("E02");
    expect(create.textContent).toContain("All films: No year in the name.");
    await user.type(within(create).getByLabelText("Year"), "1985");
    expect(create.textContent).not.toContain("No year in the name.");
    const first = within(create).getByLabelText("First episode");
    await user.clear(first);
    await user.type(first, "3");
    expect([value(create, "Episode of ep1.mkv"), value(create, "Episode of ep2.mkv")]).toEqual(["E03", "E04"]);

    // The same episode twice is caught before anything is created.
    const second = within(create).getByLabelText("Episode of ep2.mkv");
    await user.clear(second);
    await user.type(second, "3");
    expect(create.textContent).toContain("Same name as film 1.");
    expect(button(create, /^Create 2 films/).disabled).toBe(true);
    await user.clear(second);
    await user.type(second, "5");

    // A new tier reads the names again, without touching what was typed.
    await user.click(button(create, "Compact"));
    await waitFor(() => expect(create.textContent).toContain("Road.to.Harbin.1985.S01E05.1080p.BluRay.x264-Small"));
    await user.click(button(create, "Move ep2.mkv up"));
    await waitFor(() => expect(button(create, "Create 2 films").disabled).toBe(false));
    await user.click(button(create, "Create 2 films"));
    expect(JSON.parse(actionFor("newbatch")!.args[2]).map((item: { src: string }) => item.src)).toEqual([FILES[1], FILES[0]]);
  });

  it("flags a name that already exists and a file that cannot be read", async () => {
    fake.films = [...fake.films, makeFilm({ folder: NAME("E01") })];
    fake.answer = (args) => {
      const [row] = suggest(args);
      return row.src === FILES[1] ? [{ ...row, name: null, error: "no video track" }] : [row];
    };
    const user = await renderApp();
    const create = await openWith(user, FILES);
    expect(create.textContent).toContain("A film with this name already exists.");
    expect(create.textContent).toContain("Cannot be used: no video track");
    expect(create.textContent).toContain("Films 1, 2 need a fix.");
    await user.click(button(create, "Remove ep2.mkv"));
    expect(await form("Create film")).toBeTruthy();
  });

  it("shows each file while creating, then one summary that leads to Batch or back to the form", async () => {
    const user = await renderApp();
    const create = await openWith(user, FILES);
    await user.click(button(create, "Nothing"));
    await user.click(button(create, "Create 2 films"));
    const progress = await form("Creating 2 films");
    const action = actionFor("newbatch")!;
    const first = `=== [1/2] ep1.mkv ===\nwritten: ${filmPath(NAME("E01"))}\\film.json\n=== [2/2] ep2.mkv ===\n`;
    fake.logs[action.logPath] = first;
    await advance(800);
    expect(progress.textContent).toContain("1 of 2 done.");
    expect(progress.textContent).toContain("Reading the source");

    fake.films = [...fake.films, makeFilm({ folder: NAME("E01"), modified: 1 })];
    fake.logs[action.logPath] =
      `${first}ERROR: source is broken\nnew batch: FAILED ep2.mkv\nnew batch finished: 1 created, 1 failed\n  OK      ${filmPath(NAME("E01"))}\n`;
    action.exit = "2";
    await advance(1200);
    const summary = await form("1 of 2 films created");
    expect(summary.textContent).toContain("source is broken");
    expect(button(summary, "Open in Batch")).toBeTruthy();

    await user.click(button(summary, "Edit the 1 film that failed"));
    const again = await form("Create film");
    expect(value(again, "Release name")).toBe(NAME("E02"));
  });

  it("opens the created films in Batch", async () => {
    const user = await renderApp();
    await user.click(button(await openWith(user, FILES), /^Create 2 films/));
    const action = actionFor("newbatch")!;
    fake.films = [...fake.films, ...["E01", "E02"].map((episode) => makeFilm({ folder: NAME(episode), modified: 1 }))];
    fake.logs[action.logPath] =
      `=== [1/2] ep1.mkv ===\n=== [2/2] ep2.mkv ===\nnew batch finished: 2 created, 0 failed\n  OK      ${filmPath(NAME("E01"))}\n  OK      ${filmPath(NAME("E02"))}\n`;
    action.exit = "0";
    await advance(1200);
    await user.click(button(await form("2 films created"), "Open in Batch"));
    expect(document.querySelector("section.screen")?.getAttribute("data-screen")).toBe("batch");
    await waitFor(() => expect(screen.getByText(/^2 of \d+ films selected$/)).toBeTruthy());
  });
});

/** TMDb with one series and the two films called Suspiria. */
function tmdb(url: string): string {
  const { pathname, searchParams } = new URL(url);
  const entries: Record<string, object> = {
    "/3/movie/11": { runtime: 99, external_ids: { imdb_id: "tt0076786" } },
    "/3/movie/12": { runtime: 152, external_ids: { imdb_id: "tt1034415", tvdb_id: 77 } },
    "/3/tv/21": { external_ids: { imdb_id: "tt0088000", tvdb_id: 5 } },
  };
  if (entries[pathname]) return JSON.stringify(entries[pathname]);
  const text = searchParams.get("query")?.toLowerCase();
  const results =
    pathname.endsWith("/movie") && text === "suspiria"
      ? [{ id: 11, title: "Suspiria", release_date: "1977-02-01" }, { id: 12, title: "Suspiria", original_title: "Suspiria di Luca", release_date: "2018-10-26" }]
      : pathname.endsWith("/tv") && text === "road to harbin"
        ? [{ id: 21, name: "Road to Harbin", first_air_date: "1985-09-01" }]
        : [];
  return JSON.stringify({ results });
}

describe("titles from TMDb", () => {
  const FILM = "E:\\mine\\suspiria.mkv";
  const suspiria = (duration: number) => (args: string[]) => {
    const parts = { ...EMPTY_PARTS, title: "suspiria", resolution: "1080p", source: "BluRay", codec: "x264", group: "Clear" };
    return args[0] === "suggest-names"
      ? [{ ...parts, src: FILM, name: joinReleaseName(parts), dir: "", exists: false, error: null, duration }]
      : undefined;
  };

  beforeEach(() => {
    window.localStorage.setItem("enkode.paths.v1", JSON.stringify({ tmdbApiKey: "key" }));
    fake.engineFeatures = [...fake.engineFeatures!, "newbatch_tags"];
    fake.http = tmdb;
  });

  it("fills in the title and year of the film with the same length, and saves its IDs", async () => {
    fake.answer = suspiria(152 * 60);
    const user = await renderApp();
    const create = await openWith(user, [FILM]);
    await waitFor(() => expect(value(create, "Release name")).toBe("Suspiria.2018.1080p.BluRay.x264-Clear"));
    expect(create.textContent).toContain("TMDb: Suspiria (2018), 152 min");
    await user.click(button(create, "Original title for suspiria.mkv"));
    expect(value(create, "Release name")).toBe("Suspiria.di.Luca.2018.1080p.BluRay.x264-Clear");
    await user.click(button(create, /^Create film/));
    expect(JSON.parse(actionFor("newbatch")!.args[2])).toEqual([
      { src: FILM, name: "Suspiria.di.Luca.2018.1080p.BluRay.x264-Clear", imdb: "tt1034415", tmdb: "movie/12", tvdb: "movies/77" },
    ]);
  });

  it("takes the audio of the original language into the name and sends the language", async () => {
    fake.engineFeatures = [...fake.engineFeatures!, "newbatch_language"];
    fake.http = (url) => tmdb(url).replace('"id":12,', '"id":12,"original_language":"it",');
    fake.answer = (args) =>
      suspiria(152 * 60)(args)?.map((row) => ({ ...row, audio: "DDP5.1", audio_tags: { en: "DDP5.1", it: "FLAC1.0" } }));
    const user = await renderApp();
    const create = await openWith(user, [FILM]);
    await waitFor(() => expect(value(create, "Release name")).toBe("Suspiria.2018.1080p.BluRay.FLAC1.0.x264-Clear"));
    await user.click(button(create, /^Create film/));
    expect(JSON.parse(actionFor("newbatch")!.args[2])[0]).toMatchObject({ language: "it", imdb: "tt1034415" });
  });

  it("asks when it is not certain, and a new tier keeps the choice", async () => {
    fake.answer = suspiria(0);
    const user = await renderApp();
    const create = await openWith(user, [FILM]);
    await waitFor(() => expect(create.textContent).toContain("Not certain which film this is"));
    expect(value(create, "Release name")).toBe("suspiria.1080p.BluRay.x264-Clear");
    await user.click(button(create, "Choose… for suspiria.mkv"));
    await user.click(await within(await form("Find it on TMDb")).findByRole("button", { name: "Use Suspiria (1977)" }));
    expect(value(create, "Release name")).toBe("Suspiria.1977.1080p.BluRay.x264-Clear");
    await user.click(button(create, "x265"));
    await advance(100);
    expect(value(create, "Release name")).toContain("Suspiria.1977.");
  });

  it("searches a series once, and never replaces what was typed", async () => {
    const searches: string[] = [];
    fake.http = (url) => {
      if (url.includes("/search/")) searches.push(url);
      return tmdb(url);
    };
    const user = await renderApp();
    const create = await openWith(user, FILES);
    await waitFor(() => expect([value(create, "Year of ep1.mkv"), value(create, "Year of ep2.mkv")]).toEqual(["1985", "1985"]));
    expect(searches).toHaveLength(1);
    const title = within(create).getByLabelText("Title of ep2.mkv");
    await user.clear(title);
    await user.type(title, "Mine");
    await user.click(button(create, "Compact"));
    await waitFor(() => expect(create.textContent).toContain("Mine.1985.S01E02.1080p.BluRay.x264-Small"));
  });

  it("leaves the names alone without an answer or a key", async () => {
    fake.http = () => {
      throw new Error("offline");
    };
    const user = await renderApp();
    const create = await openWith(user, [FILES[0]]);
    await waitFor(() => expect(create.textContent).toContain("TMDb could not be searched: offline"));
    expect(value(create, "Release name")).toBe(NAME("E01"));
    expect(button(create, /^Create film/).disabled).toBe(false);
  });
});

describe("a batch in progress", () => {
  it("shows each film and starts its tests before the last one is created", async () => {
    const user = await renderApp();
    await user.click(button(await openWith(user, FILES), /^Create 2 films/));
    await form("Creating 2 films");
    expect(actionFor("queue", "run")).toBeUndefined();
    fake.films = [...fake.films, makeFilm({ folder: NAME("E01"), modified: 1 })];
    fake.queue = { ...fake.queue, txt: `${filmPath(NAME("E01"))}\ttest {"mode":"crf","value":"auto","variants":[]}\n` };
    await advance(9000);
    expect(document.querySelector("aside")?.textContent).toContain("Road to Harbin");
    expect(actionFor("queue", "run")).toBeTruthy();
    // The same queue is not started again and again.
    await advance(30_000);
    expect(fake.actions.filter(({ args }) => args[0] === "queue" && args[1] === "run")).toHaveLength(1);
  });
});

describe("the form", () => {
  it("opens with files dropped on the window", async () => {
    await renderApp();
    await emitFileDrop([...FILES, "E:\\notes.txt"]);
    expect(await form("Create 2 films")).toBeTruthy();
  });

  it("remembers tier, codec and preset, but never an encode", async () => {
    const user = await renderApp();
    const create = await openWith(user, [FILES[0]]);
    await user.click(button(create, "x265"));
    await user.selectOptions(within(create).getByLabelText("Preset"), "slow");
    await user.click(button(create, "Queue encode"));
    await waitFor(() => expect(button(create, "Create film and queue encode").disabled).toBe(false));
    await user.click(button(create, "Create film and queue encode"));
    expect(actionFor("newbatch")!.args).toContain("--queue");
    actionFor("newbatch")!.exit = "1";
    await advance(1200);
    await user.keyboard("{Escape}{Escape}");
    await user.click(screen.getByRole("button", { name: "Create film" }));
    const next = await form("Create film");
    expect(button(next, "x265").getAttribute("aria-pressed")).toBe("true");
    expect(value(next, "Preset")).toBe("slow");
    expect(button(next, "Queue tests").getAttribute("aria-pressed")).toBe("true");
  });
});
