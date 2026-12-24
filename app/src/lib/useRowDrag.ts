import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";

interface RowDrag {
  from: number;
  to: number;
}

interface RowDragOptions {
  /** The element whose direct children are the rows. */
  listRef: RefObject<HTMLElement | null>;
  /** Rows before this index stay where they are. */
  firstMovable: number;
  onMove: (from: number, to: number) => void;
}

/**
 * Reorder rows with the pointer. Pointer events, because the desktop window
 * takes HTML drag and drop for files. Escape puts the row back.
 */
export function useRowDrag({ listRef, firstMovable, onMove }: RowDragOptions) {
  const [drag, setDrag] = useState<RowDrag | null>(null);
  /** Row middles at the start, so the rows can move under the pointer without jumping. */
  const middles = useRef<number[]>([]);

  const start = (event: PointerEvent, index: number) => {
    if (event.button !== 0 || !listRef.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    middles.current = [...listRef.current.children].map((row) => {
      const box = row.getBoundingClientRect();
      return box.top + box.height / 2;
    });
    setDrag({ from: index, to: index });
  };

  const move = (event: PointerEvent) => {
    if (!drag) return;
    const nearest = middles.current.reduce(
      (best, middle, index) =>
        Math.abs(middle - event.clientY) < Math.abs(middles.current[best] - event.clientY) ? index : best,
      0,
    );
    const to = Math.max(firstMovable, nearest);
    if (to !== drag.to) setDrag({ ...drag, to });
  };

  const end = () => {
    if (!drag) return;
    setDrag(null);
    if (drag.from !== drag.to) onMove(drag.from, drag.to);
  };

  const cancel = useCallback(() => setDrag(null), []);
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cancel, dragging]);

  return {
    drag,
    gripProps: (index: number) => ({
      onPointerDown: (event: PointerEvent) => start(event, index),
      onPointerMove: move,
      onPointerUp: end,
      onPointerCancel: cancel,
    }),
  };
}

/** A copy of `items` with one item moved. */
export function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
