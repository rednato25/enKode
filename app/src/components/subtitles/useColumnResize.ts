import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import {
  clampSubtitleFileShare,
  SUBTITLE_FILE_SHARE_DEFAULT,
  SUBTITLE_FILE_SHARE_MAX,
  SUBTITLE_FILE_SHARE_MIN,
  subtitleFlexColumnWidths,
} from "../../lib/subtitles";

const STORAGE_KEY = "enkode.subtitles.fileShare.v1";
const MIN_TABLE_WIDTH = 700;

function storedShare(): number {
  const saved = window.localStorage.getItem(STORAGE_KEY);
  return saved === null ? SUBTITLE_FILE_SHARE_DEFAULT : clampSubtitleFileShare(Number(saved));
}

/** File and Name share what the fixed columns leave; the separator between them is draggable. */
export function useColumnResize(tableRef: RefObject<HTMLTableElement | null>, rows: number) {
  const [share, setShare] = useState(storedShare);
  const [flexWidth, setFlexWidth] = useState(0);
  const [resizing, setResizing] = useState(false);
  const drag = useRef<{ startX: number; startFile: number; flex: number } | null>(null);

  useLayoutEffect(() => {
    const wrapper = tableRef.current?.parentElement;
    const heads = [...(tableRef.current?.querySelectorAll<HTMLElement>("thead th") ?? [])];
    if (!wrapper || !heads.length) return;
    const fixed = heads
      .filter((head) => !head.classList.contains("subflex"))
      .reduce((sum, head) => sum + head.getBoundingClientRect().width, 0);
    const measure = () => setFlexWidth(Math.max(0, Math.max(MIN_TABLE_WIDTH, wrapper.clientWidth) - fixed));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, [rows, tableRef]);

  const apply = (value: number) => {
    const next = clampSubtitleFileShare(value);
    setShare(next);
    window.localStorage.setItem(STORAGE_KEY, String(next));
  };
  const finish = () => {
    drag.current = null;
    setResizing(false);
  };

  const widths = subtitleFlexColumnWidths(flexWidth, share);
  const style = flexWidth
    ? ({ "--sub-file-width": `${widths.file}px`, "--sub-name-width": `${widths.name}px` } as CSSProperties)
    : undefined;
  return {
    style,
    resizing,
    separatorProps: {
      "aria-valuemin": Math.round(SUBTITLE_FILE_SHARE_MIN * 100),
      "aria-valuemax": Math.round(SUBTITLE_FILE_SHARE_MAX * 100),
      "aria-valuenow": Math.round(share * 100),
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        if (event.button !== 0 || !flexWidth) return;
        drag.current = { startX: event.clientX, startFile: widths.file, flex: flexWidth };
        event.currentTarget.setPointerCapture(event.pointerId);
        setResizing(true);
      },
      onPointerMove: (event: PointerEvent<HTMLElement>) => {
        const from = drag.current;
        if (from) apply((from.startFile + event.clientX - from.startX) / from.flex);
      },
      onPointerUp: finish,
      onLostPointerCapture: finish,
      onDoubleClick: () => apply(SUBTITLE_FILE_SHARE_DEFAULT),
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        const next: Record<string, number> = {
          ArrowLeft: share - 0.03,
          ArrowRight: share + 0.03,
          Home: SUBTITLE_FILE_SHARE_MIN,
          End: SUBTITLE_FILE_SHARE_MAX,
          Enter: SUBTITLE_FILE_SHARE_DEFAULT,
        };
        if (!(event.key in next)) return;
        event.preventDefault();
        apply(next[event.key]);
      },
    },
  };
}
