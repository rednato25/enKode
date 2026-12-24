import type { Film } from "../data/types";

/** Films that belong together, in episode order. A film alone is a group without a title. */
export interface SeriesGroup<T extends SeriesFilm = Film> {
  key: string;
  /** "" for a film that is not part of a series. */
  title: string;
  films: T[];
}

type SeriesFilm = Pick<Film, "id" | "title" | "sourcePath">;

interface SeriesId {
  key: string;
  title: string;
  /** Sort order inside the series. */
  order: number;
  /** What tells this film from the others of the series: "S01E02", "Part 2", "ep2". */
  label: string;
}

const EPISODE = /^(.+?)[. _-]+S(\d{1,2})E(\d{1,3}(?:-?E?\d{1,3})*)/i;
const PART =
  /^(.+?)[. _-]+(?:part|pt|vol|volume|chapter)[. _-]*(\d+|[ivx]+)(?=[. _-]|$)/i;
const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10 };

function romanOrNumber(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const digits = [...text.toLowerCase()].map((letter) => ROMAN[letter] ?? 0);
  return digits.reduce((sum, value, index) => sum + (value < (digits[index + 1] ?? 0) ? -value : value), 0);
}

const words = (text: string) => text.replace(/[._]+/g, " ").trim();
const plain = (text: string) => words(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const withoutYear = (text: string) => text.replace(/[ .(]*(?:19|20)\d\d\)?$/, "").trim();

/** The same rule as series_key in engine/quality.py, so both group the same films. */
function seriesId(film: SeriesFilm): SeriesId {
  const parts = (film.sourcePath ?? "").split(/[\\/]/).filter(Boolean);
  const file = parts.pop() ?? "";
  const stem = file.replace(/\.[^.]+$/, "");
  const folder = parts[parts.length - 1] ?? "";
  const folderKey = parts.join("/").toLowerCase();
  for (const text of [film.id, stem]) {
    const match = EPISODE.exec(text);
    if (match) {
      const [, show, season, episode] = match;
      return {
        key: `show:${plain(withoutYear(show))}`,
        title: withoutYear(words(show)),
        order: Number(season) * 1000 + Number(/\d+/.exec(episode)?.[0]),
        label: `S${season.padStart(2, "0")}E${episode.toUpperCase()}`,
      };
    }
  }
  const part = PART.exec(stem);
  if (part) {
    const order = romanOrNumber(part[2]);
    return {
      key: `part:${folderKey}:${plain(part[1])}`,
      title: words(part[1]),
      order,
      label: `Part ${order}`,
    };
  }
  if (!stem) return { key: `film:${film.id}`, title: film.title, order: 0, label: film.title };
  return {
    key: `files:${folderKey}:${stem.toLowerCase().replace(/\d+/g, "#")}`,
    title: words(folder),
    order: Number(/\d+/.exec(stem)?.[0] ?? 0),
    label: words(stem),
  };
}

/** Groups keep the order in which their first film appears. */
export function groupBySeries<T extends SeriesFilm>(films: readonly T[]): SeriesGroup<T>[] {
  const groups = new Map<string, { title: string; items: { film: T; order: number }[] }>();
  for (const film of films) {
    const { key, title, order } = seriesId(film);
    const group = groups.get(key) ?? { title, items: [] };
    group.items.push({ film, order });
    groups.set(key, group);
  }
  return [...groups].map(([key, { title, items }]) => ({
    key,
    title: items.length > 1 ? title : "",
    films: items.sort((left, right) => left.order - right.order).map((item) => item.film),
  }));
}

/** Number of leading words all titles have in common; at least one word of each title stays. */
function sharedWords(titles: readonly string[]): number {
  const [first, ...rest] = titles.map((title) => title.split(" "));
  if (!first || !rest.length) return 0;
  let count = 0;
  while (rest.every((words) => count + 1 < Math.min(words.length, first.length) && words[count] === first[count])) {
    count += 1;
  }
  return count;
}

/** Short name of a film under its series heading. */
export function episodeLabel(film: SeriesFilm): string {
  const { key, label } = seriesId(film);
  // "Vozvrashchenie Rassvet" says more than "Part 2".
  return key.startsWith("part:") ? film.title : label;
}

/** episodeLabel for a whole series, without the words that start every label. */
export function episodeLabels(films: readonly SeriesFilm[]): string[] {
  const labels = films.map((film) => episodeLabel(film));
  const shared = sharedWords(labels);
  return labels.map((label) => label.split(" ").slice(shared).join(" "));
}

/** Name of a film outside its group. A folder named after its source file ("ep1.mkv.1080p...") says little. */
export function filmLabel(film: SeriesFilm): string {
  if (film.title !== film.id) return film.title;
  const { key, title, label } = seriesId(film);
  return key.startsWith("files:") && title ? `${title} ${label}` : film.title;
}
