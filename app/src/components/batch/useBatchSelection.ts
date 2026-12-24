import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BatchRequest } from "../../app/useNavigation";
import type { SeriesGroup } from "../../lib/series";

export type BatchSelection = ReturnType<typeof useBatchSelection>;

/** Selected rows and the row the keyboard is on. */
export function useBatchSelection(groups: readonly SeriesGroup[], request: BatchRequest) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(request.filmIds));
  const [activeId, setActiveId] = useState<string | null>(request.filmIds[0] ?? null);
  const anchor = useRef<string | null>(null);
  const seen = useRef(request);
  const ids = useMemo(() => groups.flatMap((group) => group.films.map((film) => film.id)), [groups]);
  const idsRef = useRef(ids);
  idsRef.current = ids;

  useEffect(() => {
    if (seen.current === request) return;
    seen.current = request;
    if (!request.filmIds.length) return;
    setSelected(new Set(request.filmIds));
    setActiveId(request.filmIds[0]);
  }, [request]);

  const setMany = useCallback((filmIds: readonly string[], on: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      for (const id of filmIds) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  /** With `range`, everything from the last toggled row to this one gets the same state. */
  const toggle = useCallback(
    (id: string, on: boolean, range = false) => {
      const order = idsRef.current;
      const from = range && anchor.current ? order.indexOf(anchor.current) : -1;
      const to = order.indexOf(id);
      setMany(from < 0 ? [id] : order.slice(Math.min(from, to), Math.max(from, to) + 1), on);
      anchor.current = id;
      setActiveId(id);
    },
    [setMany],
  );

  /** Films hidden by the filter are not acted on. */
  const selectedIds = useMemo(() => ids.filter((id) => selected.has(id)), [ids, selected]);
  const active = activeId !== null && ids.includes(activeId) ? activeId : (ids[0] ?? null);

  return { ids, selected, selectedIds, activeId: active, setActiveId, setMany, toggle };
}
