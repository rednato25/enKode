import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { Film } from "../data/types";
import { queuePlaces } from "../lib/batch";
import { filmStage, type FilmStage } from "../lib/filmStage";
import { failureOfFilm, type QueueFailure } from "../lib/queueFailures";
import {
  matchesQuery,
  sidebarSections,
  type SidebarGroup,
  type SidebarSection,
} from "../lib/sidebarSections";
import type { FailedAction } from "./types";

const COLLAPSED_KEY = "enkode.sidebar.collapsed.v1";
/** Finished films and series shown before "Show more". */
const FINISHED_ROWS = 8;

interface SidebarModelOptions {
  films: Film[];
  queueTxt: string | null | undefined;
  failures: QueueFailure[];
  failedAction: FailedAction | null;
  /** The engine records when a CRF was chosen. */
  rateKnown: boolean;
  isFilmPaused: (film: Film) => boolean;
  selectedFilmId: string | undefined;
  selectFilm: (filmId: string) => void;
}

export interface ShownSection extends SidebarSection {
  /** Finished films behind "Show more". */
  hidden: number;
}

export type SidebarModel = ReturnType<typeof useSidebarModel>["sidebar"];

function loadCollapsed(): Record<string, boolean> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(COLLAPSED_KEY) ?? "{}");
    return saved && typeof saved === "object" ? (saved as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** What the film list shows, and which films are picked for a batch. */
export function useSidebarModel({
  films,
  queueTxt,
  failures,
  failedAction,
  rateKnown,
  isFilmPaused,
  selectedFilmId,
  selectFilm,
}: SidebarModelOptions) {
  const [query, setQuery] = useState("");
  const [allFinished, setAllFinished] = useState(false);
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed));
    } catch {
      // Only the folding is lost.
    }
  }, [collapsed]);

  const places = useMemo(() => queuePlaces(queueTxt, films), [films, queueTxt]);
  const stageOf = useCallback(
    (film: Film): FilmStage =>
      filmStage(film, {
        place: places.get(film.id),
        failure: failureOfFilm(failures, film),
        failedJob: failedAction?.filmId === film.id ? failedAction.label : undefined,
        rateKnown,
        paused: isFilmPaused(film),
      }),
    [failedAction, failures, isFilmPaused, places, rateKnown],
  );

  const searching = Boolean(query.trim());
  const isCollapsed = useCallback(
    (group: SidebarGroup) =>
      Boolean(group.title) &&
      !searching &&
      (collapsed[group.key] ?? group.rows.every((row) => row.stage.section === "finished")),
    [collapsed, searching],
  );

  const sections = useMemo((): ShownSection[] => {
    const all = sidebarSections(
      films.filter((film) => matchesQuery(film, query)),
      stageOf,
      (film) => places.get(film.id)?.encode ?? places.get(film.id)?.test ?? 0,
    );
    return all.map((section) => {
      // One more row takes no more space than the button that hides it.
      if (section.key !== "finished" || allFinished || searching || section.groups.length <= FINISHED_ROWS + 1) {
        return { ...section, hidden: 0 };
      }
      // The open film stays in the list wherever it is.
      const groups = section.groups.filter(
        (group, index) => index < FINISHED_ROWS || group.rows.some((row) => row.film.id === selectedFilmId),
      );
      const shown = groups.reduce((sum, group) => sum + group.rows.length, 0);
      return { ...section, groups, hidden: section.count - shown };
    });
  }, [allFinished, films, places, query, searching, selectedFilmId, stageOf]);

  /** The film rows on screen, top to bottom. */
  const visibleIds = useMemo(
    () =>
      sections
        .flatMap((section) => section.groups)
        .flatMap((group) => {
          const ids = group.rows.map((row) => row.film.id);
          return isCollapsed(group) ? ids.filter((id) => id === selectedFilmId) : ids;
        }),
    [isCollapsed, sections, selectedFilmId],
  );
  const visible = useRef(visibleIds);
  visible.current = visibleIds;
  const selected = useRef(selectedFilmId);
  selected.current = selectedFilmId;

  // Films that left the work folder leave the selection too.
  useEffect(() => {
    setPicked((current) => {
      const next = [...current].filter((id) => films.some((film) => film.id === id));
      return next.length === current.size ? current : new Set(next);
    });
  }, [films]);

  const clearPicked = useCallback(
    () => setPicked((current) => (current.size ? new Set<string>() : current)),
    [],
  );

  const activate = useCallback(
    (filmId: string, event: MouseEvent) => {
      if (event.shiftKey) {
        const ids = visible.current;
        const from = Math.max(0, ids.indexOf(anchor.current ?? selected.current ?? filmId));
        const to = ids.indexOf(filmId);
        setPicked(new Set(ids.slice(Math.min(from, to), Math.max(from, to) + 1)));
        return;
      }
      anchor.current = filmId;
      if (event.ctrlKey || event.metaKey) {
        setPicked((current) => {
          // The first Ctrl+click also takes the open film, as a file list does.
          const next = new Set(current.size || !selected.current ? current : [selected.current]);
          if (current.has(filmId)) next.delete(filmId);
          else next.add(filmId);
          return next;
        });
        return;
      }
      clearPicked();
      selectFilm(filmId);
    },
    [clearPicked, selectFilm],
  );

  /** Open the film above or below the open one. */
  const step = useCallback(
    (direction: 1 | -1) => {
      const ids = visible.current;
      if (!ids.length) return;
      const at = ids.indexOf(selected.current ?? "");
      const next = ids[at < 0 ? 0 : Math.min(ids.length - 1, Math.max(0, at + direction))];
      if (next === selected.current) return;
      selectFilm(next);
      for (const row of document.querySelectorAll<HTMLElement>("[data-film]")) {
        if (row.dataset.film === next) row.scrollIntoView({ block: "nearest" });
      }
    },
    [selectFilm],
  );

  const openFirst = useCallback(() => {
    const first = visible.current[0];
    if (first) selectFilm(first);
  }, [selectFilm]);

  const toggleGroup = useCallback(
    (group: SidebarGroup) => setCollapsed((current) => ({ ...current, [group.key]: !isCollapsed(group) })),
    [isCollapsed],
  );
  const showAllFinished = useCallback(() => setAllFinished(true), []);

  const sidebar = useMemo(
    () => ({
      query,
      setQuery,
      sections,
      isCollapsed,
      toggleGroup,
      showAllFinished,
      picked,
      clearPicked,
      activate,
      openFirst,
    }),
    [activate, clearPicked, isCollapsed, openFirst, picked, query, sections, showAllFinished, toggleGroup],
  );
  return { sidebar, step, stageOf, places };
}
