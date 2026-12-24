import { screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { actionFor, fake } from "../../test/fakeBridge";
import { ALPHA } from "../../test/fixtures";
import { advance, renderApp, tab } from "../../test/renderApp";
import { makeFilmWith } from "../../test/testFilm";

const SUBS = [
  { file: "subs/a.srt", lang: "fr", name: "French" },
  { file: "subs/b.srt", lang: "de", name: "German" },
];

it("keeps the subtitles locked until the saved order is back, so it is sent once", async () => {
  fake.films = [makeFilmWith({ folder: ALPHA }, { subs: SUBS })];
  fake.exitFor = (args) => (args[0] === "set" ? "0" : null);
  const user = await renderApp();
  await user.click(tab("Subtitles"));
  await user.click(screen.getByRole("button", { name: "Name" }));
  await user.click(screen.getByRole("button", { name: "Name" }));

  // film.py writes the new order; reading it back takes a while.
  let release = () => {};
  fake.onStart = () => {
    fake.films = [makeFilmWith({ folder: ALPHA }, { subs: [...SUBS].reverse() })];
    fake.stateGate = new Promise((resolve) => (release = resolve));
  };
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(actionFor("set")?.args).toContain("subs.order=1,0");
  await advance(2500);
  await user.keyboard("{Control>}s{/Control}");
  await advance(500);
  expect(fake.actions.filter((action) => action.args[0] === "set")).toHaveLength(1);

  fake.stateGate = null;
  release();
  await advance(1000);
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>("Track 1 name").value).toBe("German"),
  );
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
});
