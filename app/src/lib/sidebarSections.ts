import type { Film } from "../data/types";
import type { FilmSection, FilmStage } from "./filmStage";
import { groupBySeries } from "./series";

export interface SidebarRow {
  film: Film;
  stage: FilmStage;
}

export interface SidebarGroup {
  key: string;
  /** "" for a film on its own. */
  title: string;
  rows: SidebarRow[];
  /** What the episodes are doing, most urgent first: "1 needs you, 2 queued". */
  summary: string;
}

export interface SidebarSection {
  key: FilmSection;
  title: string;
  /** Films in this state; a series can bring others along. */
  count: number;
  groups: SidebarGroup[];
}

const TITLES: Record<FilmSection, string> = {
  running: "Running",
  needsYou: "Needs you",
  queued: "Queued",
  progress: "In progress",
  finished: "Finished",
};
const ORDER = Object.keys(TITLES) as FilmSection[];
/** A series sits where its most urgent episode belongs: a decision beats a job that runs by itself. */
const URGENCY: FilmSection[] = ["needsYou", "running", "queued", "progress", "finished"];
const COUNTED: Record<FilmSection, (count: number) => string> = {
  needsYou: (count) => (count === 1 ? "1 needs you" : `${count} need you`),
  running: (count) => `${count} running`,
  queued: (count) => `${count} queued`,
  progress: (count) => `${count} in progress`,
  finished: (count) => `${count} finished`,
};

function summaryOf(rows: SidebarRow[]): string {
  return URGENCY.flatMap((section) => {
    const count = rows.filter((row) => row.stage.section === section).length;
    return count ? [COUNTED[section](count)] : [];
  }).join(", ");
}

/** The film list as the sidebar shows it: sections in a fixed order, series kept together. */
export function sidebarSections(
  films: readonly Film[],
  stageOf: (film: Film) => FilmStage,
  queuePosition: (film: Film) => number = () => 0,
): SidebarSection[] {
  const found = new Map<FilmSection, SidebarGroup[]>();
  for (const { key, title, films: members } of groupBySeries(films)) {
    const rows = members.map((film) => ({ film, stage: stageOf(film) }));
    const section = URGENCY.find((item) => rows.some((row) => row.stage.section === item)) ?? "progress";
    const groups = found.get(section) ?? [];
    groups.push({ key, title, rows, summary: title ? summaryOf(rows) : "" });
    found.set(section, groups);
  }
  found
    .get("queued")
    ?.sort((left, right) => firstPosition(left, queuePosition) - firstPosition(right, queuePosition));
  return ORDER.flatMap((key) => {
    const groups = found.get(key);
    if (!groups) return [];
    const count = groups.flatMap((group) => group.rows).filter((row) => row.stage.section === key).length;
    return [{ key, title: TITLES[key], count, groups }];
  });
}

function firstPosition(group: SidebarGroup, position: (film: Film) => number): number {
  return Math.min(...group.rows.map((row) => position(row.film) || Number.MAX_SAFE_INTEGER));
}

/** Text search over everything that names a film, folder and series included. */
export function matchesQuery(film: Film, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [film.title, film.year, film.codec, film.subtitle, film.status, film.id, film.sourcePath ?? ""]
    .join(" ")
    .toLowerCase()
    .replace(/[._]+/g, " ");
  return words.every((word) => text.includes(word));
}
