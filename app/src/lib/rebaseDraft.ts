import { useCallback, useState } from "react";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * Three-way merge of a form: what the user changed since `base` stays, every
 * other field takes its new value. Lists are merged by position; a list with
 * another length is taken from `next`.
 */
export function rebase<T>(draft: T, base: T, next: T): T {
  if (Object.is(draft, base)) return next;
  if (Array.isArray(draft) && Array.isArray(base) && Array.isArray(next)) {
    if (draft.length !== next.length || base.length !== next.length) return next;
    return next.map((value, index) => rebase(draft[index], base[index], value)) as T;
  }
  if (isObject(draft) && isObject(base) && isObject(next)) {
    const merged: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(next), ...Object.keys(draft)])) {
      merged[key] = rebase(draft[key], base[key], next[key]);
    }
    return merged as T;
  }
  return draft;
}

/**
 * A form over data that changes on its own, for example while `film audio`
 * marks tracks as done. `saved` is the form of the current film; it is compared
 * by value, so it may be a new object on every render.
 */
export function useRebasedDraft<T>(saved: T, /** What was typed before the form was closed. */ initial: T = saved): {
  draft: T;
  setDraft: (update: T | ((current: T) => T)) => void;
  discard: () => void;
} {
  const [state, setState] = useState({ base: saved, draft: initial });
  let current = state;
  if (JSON.stringify(state.base) !== JSON.stringify(saved)) {
    current = { base: saved, draft: rebase(state.draft, state.base, saved) };
    setState(current);
  }
  const setDraft = useCallback(
    (update: T | ((current: T) => T)) =>
      setState((previous) => ({
        ...previous,
        draft: typeof update === "function" ? (update as (current: T) => T)(previous.draft) : update,
      })),
    [],
  );
  const discard = useCallback(() => setState((previous) => ({ ...previous, draft: previous.base })), []);
  return { draft: current.draft, setDraft, discard };
}
