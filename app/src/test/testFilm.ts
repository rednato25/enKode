import type { Film } from "../data/types";
import { mapLiveFilm } from "../lib/filmMapping";
import { makeFilm, type FakeFilm, type FakeFilmOptions } from "./fixtures";

/** makeFilm with changes to film.json; objects are merged one level deep. */
export function makeFilmWith(options: FakeFilmOptions, json: Record<string, unknown> = {}): FakeFilm {
  const film = makeFilm(options);
  const config = JSON.parse(film.bundle.filmJson ?? "{}") as Record<string, unknown>;
  for (const [key, value] of Object.entries(json)) {
    const old = config[key];
    const merge = value && old && typeof value === "object" && typeof old === "object" && !Array.isArray(value);
    config[key] = merge ? { ...old, ...value } : value;
  }
  return { ...film, bundle: { ...film.bundle, filmJson: JSON.stringify(config) } };
}

/** A mapped film for component tests. */
export function testFilm(
  json: Record<string, unknown> = {},
  options: Partial<FakeFilmOptions> = {},
): Film {
  const film = makeFilmWith({ folder: "Alpha.Film.2001.1080p.BluRay.x264-Clear", ...options }, json);
  return mapLiveFilm(film.folder, film.bundle, film.state, []);
}
