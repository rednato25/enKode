import { describe, expect, it } from "vitest";
import { isClearTvdbMatch, tvdbTagFor, type TvdbCandidate } from "../tvdb";

function candidate(overrides: Partial<TvdbCandidate> = {}): TvdbCandidate {
  return {
    tvdbId: "12345",
    mediaType: "movie",
    name: "The Film",
    aliases: [],
    year: "1999",
    overview: "",
    ...overrides,
  };
}

describe("TVDB candidates", () => {
  it("formats movie and series tags", () => {
    expect(tvdbTagFor(candidate())).toBe("movies/12345");
    expect(tvdbTagFor(candidate({ mediaType: "series" }))).toBe("12345");
  });

  it("selects only a unique exact title and year match", () => {
    const match = candidate();
    expect(isClearTvdbMatch("The Film", "1999", [match])).toBe(match);
    expect(isClearTvdbMatch("The Film", "2000", [match])).toBeNull();
    expect(isClearTvdbMatch("The Film", "1999", [match, candidate({ tvdbId: "67890" })])).toBeNull();
  });

  it("accepts an alias and normalizes accents and punctuation", () => {
    const match = candidate({ aliases: ["L'Amour"] });
    expect(isClearTvdbMatch("l amour", "1999", [match])).toBe(match);
  });
});
