import { fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type * as Batch from "../../lib/batch";
import { fake } from "../../test/fakeBridge";
import { makeFilm } from "../../test/fixtures";
import { advance, renderApp } from "../../test/renderApp";

/** Each row render asks for its stage exactly once. */
const rendered: string[] = [];
vi.mock("../../lib/batch", async (importOriginal) => {
  const real = await importOriginal<typeof Batch>();
  return {
    ...real,
    batchStage: (film: Parameters<typeof Batch.batchStage>[0]) => {
      rendered.push(film.id);
      return real.batchStage(film);
    },
  };
});

it("renders one row for a typed CRF, and none for the idle polls", async () => {
  const id = (index: number) => `Show.S01E${String(index).padStart(2, "0")}.1080p.BluRay.x264-Clear`;
  fake.films = Array.from({ length: 20 }, (_, index) => {
    const film = makeFilm({ folder: id(index + 1) });
    film.state.encode.video_ready = false;
    return film;
  });
  const user = await renderApp();
  await user.click(screen.getByRole("button", { name: "Batch" }));
  const input = screen.getByRole("textbox", { name: "CRF for Show · S01E07" });
  await user.click(input);
  rendered.length = 0;
  fireEvent.change(input, { target: { value: "18.5" } });
  expect(rendered).toEqual([id(7)]);
  rendered.length = 0;
  await advance(20_000);
  expect(rendered).toEqual([]);
});
