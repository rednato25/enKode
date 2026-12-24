import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

interface Drag {
  uid: string;
  pointerId: number;
  startY: number;
  to: number;
  started: boolean;
}

/**
 * Reorder rows by dragging a grip, with the arrow keys on it, or with Alt+arrows
 * anywhere in the row. Pointer events, because Tauri's file drop replaces HTML5
 * dragging on Windows. Rows carry `data-row`, grips `data-grip`.
 */
export function useRowOrder(uids: readonly string[], onMove: (uid: string, to: number) => void) {
  const listRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const refocus = useRef<{ uid: string; index: number } | null>(null);
  const [mark, setMark] = useState<{ uid: string; to: number } | null>(null);

  useLayoutEffect(() => {
    const wanted = refocus.current;
    if (!wanted) return;
    refocus.current = null;
    const row = listRef.current?.querySelector(`[data-row="${CSS.escape(wanted.uid)}"]`);
    // Moving a DOM node can drop its focus.
    row?.querySelectorAll<HTMLElement>("button, input, textarea")[wanted.index]?.focus();
  });

  const move = (uid: string, step: -1 | 1, target: HTMLElement) => {
    const to = uids.indexOf(uid) + step;
    if (to < 0 || to >= uids.length) return;
    const row = target.closest("[data-row]");
    const controls = row ? [...row.querySelectorAll<HTMLElement>("button, input, textarea")] : [];
    refocus.current = { uid, index: Math.max(0, controls.indexOf(target)) };
    onMove(uid, to);
  };

  const targetIndex = (y: number, uid: string): number => {
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    const from = uids.indexOf(uid);
    const above = rows.filter((row, index) => {
      const box = row.getBoundingClientRect();
      return index !== from && y > box.top + box.height / 2;
    }).length;
    return above;
  };

  const end = (commit: boolean) => {
    const current = drag.current;
    drag.current = null;
    setMark(null);
    if (commit && current?.started && current.to !== uids.indexOf(current.uid)) onMove(current.uid, current.to);
  };

  const gripProps = (uid: string) => ({
    "data-grip": uid,
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { uid, pointerId: event.pointerId, startY: event.clientY, to: uids.indexOf(uid), started: false };
    },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      if (!current.started && Math.abs(event.clientY - current.startY) < 4) return;
      current.started = true;
      current.to = targetIndex(event.clientY, uid);
      setMark((before) => (before?.uid === uid && before.to === current.to ? before : { uid, to: current.to }));
    },
    onPointerUp: () => end(true),
    onPointerCancel: () => end(false),
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key === "Escape" && drag.current?.started) {
        event.stopPropagation();
        end(false);
        return;
      }
      if (event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
      event.preventDefault();
      move(uid, event.key === "ArrowUp" ? -1 : 1, event.currentTarget);
    },
  });

  const rowProps = (uid: string) => {
    const index = uids.indexOf(uid);
    const from = mark ? uids.indexOf(mark.uid) : -1;
    let drop: "before" | "after" | undefined;
    if (mark && mark.to !== from) {
      if (mark.to < from && index === mark.to) drop = "before";
      if (mark.to > from && index === mark.to) drop = "after";
    }
    return {
      "data-row": uid,
      "data-drop": drop,
      "data-dragging": mark?.uid === uid || undefined,
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
        event.preventDefault();
        move(uid, event.key === "ArrowUp" ? -1 : 1, event.target as HTMLElement);
      },
    };
  };

  return { listRef, gripProps, rowProps };
}
