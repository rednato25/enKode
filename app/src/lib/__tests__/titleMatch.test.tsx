import { beforeEach, describe, expect, it } from "vitest";
import { fake } from "../../test/fakeBridge";
import { canUseOriginal, certainMatch, lookupTitle, releaseTitle, sameTitle, type TitleQuery } from "../titleMatch";
import type { TmdbSearchResult } from "../tmdb";

const film = (id: number, title: string, year: string, runtime: number | null, originalTitle = title): TmdbSearchResult => ({
  id, mediaType: "movie", title, originalTitle, year, runtime, overview: "", posterPath: null, popularity: 1, imdbId: `tt${id}`, tvdbId: null,
});
const query = (title: string, year: string, minutes: number | null, kind: TitleQuery["kind"] = "movie"): TitleQuery => ({ kind, title, year, minutes });

// As TMDb has them.
const ANDORA = [
  film(1002, "The Battle of Andora: Part II", "1976", 88, "La batalla de Andora: El viento del norte - Segunda parte: El puente viejo"),
  film(1003, "The Battle of Andora: Part III", "1979", 78, "La batalla de Andora: El viento del norte - Tercera parte: El tren final"),
  film(1001, "The Battle of Andora: Part I", "1975", 97, "La batalla de Andora (Parte 1). La canción del río"),
];

describe("sameTitle", () => {
  it("ignores articles, punctuation and how a part is numbered", () => {
    expect(sameTitle("Battle.of.Andora.Part.1", "The Battle of Andora: Part I")).toBe(true);
    expect(sameTitle("La.batalla.de.Andora.Parte.1", ANDORA[2].originalTitle)).toBe(true);
    expect(sameTitle("Schindlers.List", "Schindler's List")).toBe(true);
    expect(sameTitle("Battle.of.Andora.Part.1", "The Battle of Andora: Part II")).toBe(false);
    expect(sameTitle("The.Godfather", "The Godfather Part II")).toBe(false);
    expect(sameTitle("らんま", "千と千尋")).toBe(false);
  });
});

describe("certainMatch", () => {
  it("finds each part although all three have the year of the folder", () => {
    const ids = [1, 2, 3].map((n) => certainMatch(query(`Battle.of.Andora.Part.${n}`, "1975", [100, 92, 96][n - 1]), ANDORA)?.id);
    expect(ids).toEqual([1001, 1002, 1003]);
  });

  it("tells films with the same title apart by year or length", () => {
    const suspiria = [film(1, "Suspiria", "1977", 99), film(2, "Suspiria", "2018", 152)];
    expect(certainMatch(query("Suspiria", "2018", 152), suspiria)?.id).toBe(2);
    expect(certainMatch(query("Suspiria", "", 98), suspiria)?.id).toBe(1);
    expect(certainMatch(query("Suspiria", "", null), suspiria)).toBeNull();
  });

  it("does not take a film of another length, or one it knows too little about", () => {
    expect(certainMatch(query("Ice", "1970", 40), [film(1, "Ice", "1970", 130)])).toBeNull();
    expect(certainMatch(query("Ice", "", 130), [film(1, "Ice", "1970", null)])).toBeNull();
    expect(certainMatch(query("Ice", "1970", 130), [film(1, "Ice", "1970", null)])?.id).toBe(1);
  });

  it("finds the right one of many by its exact year", () => {
    const years = ["1932", "2001", "2021", "1926", "1972", "2022", "1986"].map((year, id) => film(id, "The Third Year", year, 90));
    expect(certainMatch(query("The.Third.Year", "1972", 82), years)?.year).toBe("1972");
    expect(certainMatch(query("The.Third.Year", "", null), years)).toBeNull();
  });

  it("accepts PAL speed", () => {
    expect(certainMatch(query("Kes", "1969", 106), [film(1, "Kes", "1969", 111)])?.id).toBe(1);
  });

  it("keeps films and series apart", () => {
    const show = { ...film(5, "Fargo", "2014", 50), mediaType: "tv" as const };
    expect(certainMatch(query("Fargo", "", null, "tv"), [film(1, "Fargo", "1996", 98), show])?.id).toBe(5);
  });
});

describe("releaseTitle", () => {
  it("writes a title the way release names do", () => {
    expect(releaseTitle("The Battle of Andora: Part II")).toBe("The.Battle.of.Andora.Part.2");
    expect(releaseTitle("La batalla de Andora (Parte 1). La canción del río")).toBe("La.batalla.de.Andora.Parte.1.La.canción.del.río");
    expect(releaseTitle("Schindler's List")).toBe("Schindlers.List");
    expect(releaseTitle("Bonnie & Clyde")).toBe("Bonnie.and.Clyde");
    expect(releaseTitle("M*A*S*H / Part One")).toBe("MASH.Part.One");
  });
});

it("offers only original titles that can be in a release name", () => {
  expect(canUseOriginal({ title: "The Third Year", originalTitle: "El tercer año" })).toBe(true);
  expect(canUseOriginal({ title: "Homecoming", originalTitle: "Освобождение" })).toBe(false);
  expect(canUseOriginal({ title: "Kes", originalTitle: "Kes" })).toBe(false);
});

describe("lookupTitle", () => {
  let urls: string[];
  beforeEach(() => {
    urls = [];
    fake.http = (url) => {
      urls.push(decodeURIComponent(url.replace(/\+/g, " ")));
      const { pathname, searchParams } = new URL(url);
      const id = /\/movie\/(\d+)$/.exec(pathname)?.[1];
      if (id) return JSON.stringify({ runtime: ANDORA.find((item) => String(item.id) === id)?.runtime, external_ids: { imdb_id: `tt${id}` } });
      const found = searchParams.get("query") === "Battle of Andora" ? ANDORA : [];
      return JSON.stringify({
        results: found.map((item) => ({ id: item.id, title: item.title, original_title: item.originalTitle, release_date: `${item.year}-03-01` })),
      });
    };
  });

  it("searches the common title of the parts, without the year of the folder", async () => {
    const { pick } = await lookupTitle("key", query("Battle.of.Andora.Part.3", "1975", 82));
    expect(pick).toMatchObject({ original: false, result: { id: 1003, year: "1979", imdbId: "tt1003" } });
    expect(urls.filter((url) => url.includes("/search/"))).toHaveLength(1);
    expect(urls[0]).toContain("/search/movie");
    expect(urls[0]).not.toContain("year=");
  });

  it("says when there is something to choose from", async () => {
    expect(await lookupTitle("key", query("Battle.of.Andora.Part.4", "", 90))).toEqual({ pick: null, several: true });
    expect(await lookupTitle("key", query("Home.Video", "2001", 30))).toEqual({ pick: null, several: false });
  });
});
