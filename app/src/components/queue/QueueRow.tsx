import type { KeyboardEvent, PointerEvent } from "react";
import { cx } from "../../lib/cx";
import { formatEstimate } from "../../lib/encodeEstimate";
import { wholePercent } from "../../lib/queueEstimate";
import { Button } from "../Button";
import { Icon } from "../Icon";

export interface QueueRowView {
  raw: string;
  /** Position in queue.txt, from 0. */
  index: number;
  title: string;
  filmId: string | null;
  /** What runs: the CRF, or the queued tests. */
  detail: string;
  detailTitle?: string;
  /** Set while the runner works on it. */
  running: { label: string; percent: number | null } | null;
  problem: string | null;
  seconds: number | null;
  /** Clock time; null while the queue does not run. */
  finish: string | null;
}

interface QueueRowProps {
  row: QueueRowView;
  position: number;
  busy: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  dragged: boolean;
  gripProps: {
    onPointerDown: (event: PointerEvent) => void;
    onPointerMove: (event: PointerEvent) => void;
    onPointerUp: () => void;
    onPointerCancel: () => void;
  };
  onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void;
  onOpenFilm: (filmId: string) => void;
}

export function QueueRow({
  row,
  position,
  busy,
  canMoveUp,
  canMoveDown,
  dragged,
  gripProps,
  onMove,
  onRemove,
  onOpenFilm,
}: QueueRowProps) {
  const { index, running, filmId } = row;
  const runningReason = "This job is running. Cancel it from the bar at the top.";

  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    // Alt+arrows also switch films; here they move the row.
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    if (event.key === "ArrowUp" && canMoveUp) onMove(index, index - 1);
    if (event.key === "ArrowDown" && canMoveDown) onMove(index, index + 1);
  };

  return (
    <li className={cx("qitem", running && "now", dragged && "dragged")} onKeyDown={onKeyDown}>
      <span
        className={cx("qgrip", (running || busy) && "off")}
        title={running ? runningReason : "Drag to reorder (Alt+Up / Alt+Down)"}
        aria-hidden="true"
        {...(running || busy ? {} : gripProps)}
      >
        <Icon name="grip" size={14} />
      </span>
      <span className="qnum">{position}</span>
      <div className="qmeta">
        {filmId ? (
          <button className="qtitle qtitlebtn" type="button" title={row.title} onClick={() => onOpenFilm(filmId)}>
            {row.title}
          </button>
        ) : (
          <span className="qtitle" title={row.raw}>
            {row.title}
          </span>
        )}
        <span className={cx("qsub", row.problem && "bad")} title={row.detailTitle}>
          {row.problem ?? row.detail}
        </span>
      </div>
      <span className="qstate">
        {running ? `${running.label}${running.percent === null ? "" : ` ${wholePercent(running.percent)}%`}` : ""}
      </span>
      <span className="qtime">
        {row.seconds === null ? "no estimate" : `${running ? "" : "~"}${formatEstimate(row.seconds)}${running ? " left" : ""}`}
      </span>
      <span className="qfinish">{row.finish ? `~${row.finish}` : ""}</span>
      <div className="qcontrols">
        <Button
          size="sm"
          variant="ghost"
          className="qicon"
          disabled={busy || !canMoveUp}
          aria-label={`Move ${row.title} up`}
          title="Move up (Alt+Up)"
          onClick={() => onMove(index, index - 1)}
        >
          <Icon name="arrowUp" size={13} />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="qicon"
          disabled={busy || !canMoveDown}
          aria-label={`Move ${row.title} down`}
          title="Move down (Alt+Down)"
          onClick={() => onMove(index, index + 1)}
        >
          <Icon name="arrowDown" size={13} />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || running !== null}
          title={running ? runningReason : undefined}
          aria-label={`Remove ${row.title}`}
          onClick={() => onRemove(index)}
        >
          Remove
        </Button>
      </div>
      {running && running.percent !== null ? (
        <span className="qline" aria-hidden="true">
          <span style={{ width: `${running.percent}%` }} />
        </span>
      ) : null}
    </li>
  );
}
