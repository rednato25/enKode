import { useRef } from "react";
import type { Film } from "../data/types";

function shallowEqual(left: object, right: object): boolean {
  const keys = Object.keys(right);
  return (
    keys.length === Object.keys(left).length &&
    keys.every((key) => Object.is(left[key as keyof object], right[key as keyof object]))
  );
}

/** The object of the last render while none of its fields changed. */
export function useShallowStable<T extends object | null>(value: T): T {
  const last = useRef(value);
  if (last.current !== value && !(last.current && value && shallowEqual(last.current, value))) {
    last.current = value;
  }
  return last.current;
}

/**
 * The film list for pages that look other films up. It keeps its identity while
 * only running films change, so their progress does not redraw the open page.
 */
export function useSettledFilms(films: Film[]): Film[] {
  const last = useRef(films);
  const same =
    last.current.length === films.length &&
    films.every((film, index) => {
      const before = last.current[index];
      return film === before || (film.id === before.id && film.jobPhase !== undefined && film.jobPhase === before.jobPhase);
    });
  if (!same) last.current = films;
  return last.current;
}
