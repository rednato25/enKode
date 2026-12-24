import { useCallback, useState } from "react";

/** Explorer-style selection over the visible rows: click, Ctrl-click, Shift-click, checkboxes. */
export function useRowSelection(visible: readonly number[]) {
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);

  const range = (to: number): number[] => {
    const end = visible.indexOf(to);
    const start = anchor === null ? end : visible.indexOf(anchor);
    if (end < 0) return [];
    if (start < 0) return [to];
    return visible.slice(Math.min(start, end), Math.max(start, end) + 1);
  };
  const change = (rows: readonly number[], on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      for (const row of rows) {
        if (on) next.add(row);
        else next.delete(row);
      }
      return next;
    });
  const clear = useCallback(() => {
    setSelected((current) => (current.size ? new Set() : current));
    setAnchor(null);
  }, []);

  return {
    selected,
    clear,
    /** Only this row. */
    pick: (row: number) => {
      setSelected(new Set([row]));
      setAnchor(row);
    },
    click: (row: number, { shift, toggle }: { shift: boolean; toggle: boolean }) => {
      if (shift) {
        setSelected(new Set(range(row)));
        if (anchor === null) setAnchor(row);
        return;
      }
      if (toggle) change([row], !selected.has(row));
      else setSelected(new Set([row]));
      setAnchor(row);
    },
    check: (row: number, on: boolean, shift: boolean) => {
      change(shift ? range(row) : [row], on);
      if (!shift || anchor === null) setAnchor(row);
    },
    checkAll: (on: boolean) => {
      change(visible, on);
      setAnchor(on ? (visible[0] ?? null) : null);
    },
  };
}
