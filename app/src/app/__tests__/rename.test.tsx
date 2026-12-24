import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { REQUIRED_FEATURES } from "../../lib/engine";
import { releaseNameError } from "../../lib/renameRelease";
import { actionFor, fake } from "../../test/fakeBridge";
import { ALPHA, filmPath } from "../../test/fixtures";
import { activeTab, advance, renderApp, tab } from "../../test/renderApp";

const DIR = filmPath(ALPHA);

beforeEach(() => {
  fake.engineFeatures = [...REQUIRED_FEATURES, "rename"];
  fake.exitFor = () => "0";
});

describe("renaming a release", () => {
  it("renames from the header", async () => {
    const user = await renderApp();
    await user.click(screen.getByRole("button", { name: "Rename release" }));
    const dialog = await screen.findByRole("dialog", { name: "Rename release" });
    const field = within(dialog).getByLabelText<HTMLInputElement>("Release name");
    expect(field.value).toBe(ALPHA);
    await user.clear(field);
    await user.type(field, "a:b");
    expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Rename" }).disabled).toBe(true);
    await user.clear(field);
    await user.type(field, "New.Name.x264-Clear.mkv{Enter}");
    await advance(1500);
    expect(actionFor("rename")?.args).toEqual(["rename", "New.Name.x264-Clear", "--dir", DIR]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("asks which name to keep when the MKV was renamed by hand", async () => {
    fake.films[0].state.moved_final = "By.Hand.mkv";
    const user = await renderApp();
    expect(screen.getByText("By.Hand.mkv")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Use the new name" }));
    await advance(1500);
    expect(actionFor("rename")?.args).toEqual(["rename", "--dir", DIR]);
  });

  it("can put the old name back", async () => {
    fake.films[0].state.moved_final = "By.Hand.mkv";
    const user = await renderApp();
    await user.click(screen.getByRole("button", { name: "Put the old name back" }));
    await advance(1500);
    expect(actionFor("rename")?.args).toEqual(["rename", ALPHA, "--dir", DIR]);
  });

  it("says why a name is refused", () => {
    expect(releaseNameError("a/b")).toContain("/");
    expect(releaseNameError("Film.2001-Clear")).toBeNull();
  });
});

describe("IDs before an encode", () => {
  const openCheck = async () => {
    fake.films[0].state.encode.video_ready = false;
    fake.films[0].state.encode.final = false;
    const user = await renderApp();
    await user.click(tab("Encode"));
    expect(activeTab()).toBe("Encode");
    const start = screen.queryByRole("button", { name: "Start encode" }) ?? screen.getByRole("button", { name: "Add to queue" });
    await user.click(start);
    return { user, dialog: await screen.findByRole("dialog") };
  };
  const confirm = (dialog: HTMLElement) => within(dialog).getByRole<HTMLButtonElement>("button", { name: /^(Start encode|Add to queue)$/ });

  it("shows the saved IDs and saves a correction before it starts", async () => {
    const { user, dialog } = await openCheck();
    const imdb = within(dialog).getByLabelText<HTMLInputElement>("IMDb");
    expect(imdb.value).toBe("tt1234567");
    await user.clear(imdb);
    await user.type(imdb, "wrong");
    expect(confirm(dialog).disabled).toBe(true);
    await user.clear(imdb);
    await user.type(imdb, "tt7654321");
    await user.click(confirm(dialog));
    await advance(300);
    expect(fake.queries).toContainEqual(["set", "--dir", DIR, "tags.imdb=tt7654321"]);
    expect(actionFor("encode") ?? actionFor("queue", "add")).toBeTruthy();
  });

  it("starts nothing when the IDs cannot be saved", async () => {
    fake.answer = (args) => {
      if (args[0] === "set") throw new Error("film.json is locked");
      return undefined;
    };
    const { user, dialog } = await openCheck();
    await user.clear(within(dialog).getByLabelText("TVDB"));
    await user.type(within(dialog).getByLabelText("TVDB"), "movies/99");
    await user.click(confirm(dialog));
    await advance(300);
    expect(within(dialog).getByRole("alert").textContent).toContain("film.json is locked");
    expect(actionFor("encode") ?? actionFor("queue", "add")).toBeUndefined();
  });
});
