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
    fake.preflight = { check: { code: 0, stdout: "WARNING: no chapters\n", stderr: "" }, diskFree: 1e12 };      // so the check stays on screen
    const user = await renderApp();
    await user.click(tab("Encode"));
    expect(activeTab()).toBe("Encode");
    const start = screen.queryByRole("button", { name: "Start encode" }) ?? screen.getByRole("button", { name: "Add to queue" });
    await user.click(start);
    return { user, dialog: await screen.findByRole("dialog") };
  };
  it("shows complete IDs as one line and starts", async () => {
    const { user, dialog } = await openCheck();
    const ids = within(dialog).getByRole("group", { name: "IDs" });
    expect(ids.textContent).toContain("tt1234567, movie/42");
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: /^(Start encode|Add to queue)$/ }));
    await advance(300);
    expect(actionFor("encode") ?? actionFor("queue", "add")).toBeTruthy();
  });

  it("makes missing IDs hard to overlook, and leads to their editor on Mux", async () => {
    const { bundle } = fake.films[0];
    bundle.filmJson = JSON.stringify({ ...JSON.parse(bundle.filmJson!), tags: { imdb: "tt1234567" } });
    const { user, dialog } = await openCheck();
    expect(within(dialog).getByRole("group", { name: "IDs" }).textContent).toContain("TMDb missing. The final MKV gets no tags");
    expect(within(dialog).getByRole("button", { name: /without IDs$/ }).className).not.toContain("primary");
    await user.click(within(dialog).getByRole("button", { name: "Add IDs" }));
    await waitFor(() => expect(activeTab()).toBe("Mux"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("IMDb").value).toBe("tt1234567");
    expect(actionFor("encode") ?? actionFor("queue", "add")).toBeUndefined();
  });
});
