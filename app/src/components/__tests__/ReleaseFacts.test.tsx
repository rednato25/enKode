import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { testFilm } from "../../test/testFilm";
import { ReleaseFacts } from "../final/ReleaseFacts";

describe("writing the IDs into the final MKV", () => {
  const show = (mux_stale: boolean | null, tags: object = { imdb: "tt1", tmdb: "movie/2" }) => {
    const film = { ...testFilm({}), tags, hasFinal: true, finalFreshness: { mux_stale } as never };
    const { unmount } = render(<ReleaseFacts film={film} busy={false} onRun={() => {}} onOpenTab={() => {}} />);
    const offered = screen.queryByRole("button", { name: "Write into the MKV" }) !== null;
    unmount();
    return offered;
  };

  it("is offered after a change and for a final made before changes were tracked", () => {
    expect(show(true)).toBe(true);
    expect(show(null)).toBe(true);
    expect(show(false)).toBe(false);
    expect(show(null, { imdb: "tt1" })).toBe(false);
  });
});
