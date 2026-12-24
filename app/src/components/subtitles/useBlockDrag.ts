import { useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import type { DropTarget } from "../../lib/subtitles";

interface BlockDragOptions {
  bodyRef: RefObject<HTMLTableSectionElement | null>;
  enabled: boolean;
  /** The rows that move when this one is dragged. */
  blockOf: (index: number) => number[];
  onStart: (index: number) => void;
  onDrop: (dragged: ReadonlySet<number>, target: DropTarget) => void;
}

interface Drag {
  pointerId: number;
  startX: number;
  startY: number;
  y: number;
  index: number;
  block: ReadonlySet<number>;
  started: boolean;
  scroller: HTMLElement | null;
}

/** Distance from the edge of the list where it starts to scroll. */
const EDGE = 52;

/**
 * Drag one or more rows. Pointer events, because the desktop window takes HTML
 * drag and drop for files. Escape cancels; the list scrolls near its edges.
 */
export function useBlockDrag({ bodyRef, enabled, blockOf, onStart, onDrop }: BlockDragOptions) {
  const drag = useRef<Drag | null>(null);
  const frame = useRef(0);
  /** A finished drag ends in a click on the row, which must not change the selection. */
  const endedAt = useRef(-1000);
  const [dragged, setDragged] = useState<ReadonlySet<number> | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const targetRef = useRef<DropTarget | null>(null);

  const moveTarget = (next: DropTarget | null) => {
    const old = targetRef.current;
    if (old?.index === next?.index && old?.position === next?.position) return;
    targetRef.current = next;
    setTarget(next);
  };

  const findTarget = (y: number): DropTarget | null => {
    for (const row of bodyRef.current?.querySelectorAll<HTMLTableRowElement>("tr[data-track]") ?? []) {
      const { top, bottom, height } = row.getBoundingClientRect();
      if (y < top || y >= bottom) continue;
      const index = Number(row.dataset.track);
      return drag.current?.block.has(index) ? null : { index, position: y < top + height / 2 ? "before" : "after" };
    }
    return null;
  };

  const scroll = () => {
    const current = drag.current;
    if (!current?.started || !current.scroller) return;
    const { top, bottom } = current.scroller.getBoundingClientRect();
    const over = current.y < top + EDGE ? current.y - top - EDGE : Math.max(0, current.y - bottom + EDGE);
    if (over) {
      current.scroller.scrollTop += Math.sign(over) * Math.min(18, Math.ceil(Math.abs(over) / 3));
      moveTarget(findTarget(current.y));
    }
    frame.current = requestAnimationFrame(scroll);
  };

  const stop = () => {
    cancelAnimationFrame(frame.current);
    if (drag.current?.started) endedAt.current = performance.now();
    drag.current = null;
    setDragged(null);
    moveTarget(null);
  };

  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  useEffect(() => {
    if (!dragged) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") stop();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return {
    dragged,
    target,
    /** True for the click that ends a drag. */
    justDragged: () => performance.now() - endedAt.current < 50,
    onPointerDown: (event: PointerEvent<HTMLElement>, index: number) => {
      if (!enabled || event.button !== 0 || !event.isPrimary || drag.current) return;
      if (event.target instanceof Element && event.target.closest("input, button")) return;
      drag.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        y: event.clientY,
        index,
        block: new Set(blockOf(index)),
        started: false,
        scroller: event.currentTarget.closest<HTMLElement>(".screen-scroll"),
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      current.y = event.clientY;
      if (!current.started) {
        if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < 5) return;
        current.started = true;
        onStart(current.index);
        setDragged(current.block);
        frame.current = requestAnimationFrame(scroll);
      }
      event.preventDefault();
      moveTarget(findTarget(event.clientY));
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      if (current.started && targetRef.current) onDrop(current.block, targetRef.current);
      stop();
    },
    onPointerCancel: stop,
  };
}

export type BlockDrag = ReturnType<typeof useBlockDrag>;
