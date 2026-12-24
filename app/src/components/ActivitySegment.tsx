import { memo, useEffect, useState, type ReactNode } from "react";
import { cx } from "../lib/cx";
import { formatElapsed } from "../lib/logText";
import { wholePercent } from "../lib/queueEstimate";
import { formatClock } from "../lib/units";
import { useActionStatus } from "../lib/useActionStatus";
import { Button } from "./Button";
import { Menu, type MenuItem } from "./Menu";

export interface ActivitySegmentProps {
  /** Accessible name of the segment. */
  region: string;
  action: string;
  title: string;
  onOpenTitle?: () => void;
  /** Known from the film's own files; otherwise the log of the job is read. */
  percent?: number | null;
  /** The part that runs now, shown next to the percentage. */
  step?: string | null;
  speed?: number | null;
  secondsLeft?: number | null;
  logPath?: string;
  /** Milliseconds; shown as elapsed time while there is no percentage. */
  startedAt?: number;
  /** Place in the queue. */
  place?: string;
  /** A fixed text in place of the phase from the log. */
  phase?: string;
  paused?: boolean;
  /** Nothing runs: the segment only says so. */
  idle?: boolean;
  /** Only the essentials, for the second activity. */
  compact?: boolean;
  menu: MenuItem[];
  children?: ReactNode;
}

function clockSeconds(text: string | undefined): number | null {
  if (!text) return null;
  return text.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

function useElapsed(startedAt: number | undefined, running: boolean): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt || !running) return;
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [running, startedAt]);
  return startedAt ? formatElapsed(Math.max(0, now - startedAt)) : null;
}

/** One running job in the activity strip. */
export const ActivitySegment = memo(function ActivitySegment({
  region,
  action,
  title,
  onOpenTitle,
  percent: knownPercent = null,
  step = null,
  speed = null,
  secondsLeft = null,
  logPath,
  startedAt,
  place,
  phase: fixedPhase,
  paused = false,
  idle = false,
  compact = false,
  menu,
  children,
}: ActivitySegmentProps) {
  const status = useActionStatus(knownPercent === null && !fixedPhase ? logPath : null);
  const percent = knownPercent ?? status?.percent ?? null;
  const still = paused || idle;
  const elapsed = useElapsed(startedAt, percent === null && !still);
  const phase = fixedPhase ?? status?.label ?? null;
  const left = secondsLeft ?? clockSeconds(status?.remaining);
  return (
    <div
      className={cx("activityseg", compact && "compact", paused && "is-paused", idle && "is-idle")}
      role="region"
      aria-label={region}
    >
      <span className="activitydot" aria-hidden="true" />
      <span className="activityaction">{action}</span>
      {onOpenTitle ? (
        <button type="button" className="activitytitle" title={title} onClick={onOpenTitle}>
          {title}
        </button>
      ) : (
        <span className="activitytitle" title={title}>
          {title}
        </span>
      )}
      {paused ? <span className="activitypaused">Paused</span> : null}
      {percent !== null ? <span className="activitynum">{wholePercent(percent)}%</span> : null}
      {step && !compact ? <span className="activityphase">{step}</span> : null}
      {percent === null && !step && phase && phase !== action ? (
        <span className="activityphase" title={status?.detail}>
          {phase}
        </span>
      ) : null}
      {!compact && speed && !still ? <span className="activitynum">{speed.toFixed(1)} fps</span> : null}
      {!compact && left !== null && left > 0 && !still ? (
        <span className="activitynum">done ~{formatClock(new Date(Date.now() + left * 1000))}</span>
      ) : null}
      {!compact && percent === null && elapsed && !still ? (
        <span className="activitynum">{status?.elapsed ?? elapsed}</span>
      ) : null}
      {!compact && place ? <span className="activityplace">{place}</span> : null}
      <span className="activityspace" />
      {children}
      <Menu label={`More actions for ${action}`} items={menu} />
      {still && percent === null ? null : (
        <span
          className={cx("activityline", percent === null && "is-indeterminate")}
          role="progressbar"
          aria-label={`${action} progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent === null ? undefined : wholePercent(percent)}
          aria-valuetext={percent === null ? (phase ?? "Working") : undefined}
        >
          <span style={percent !== null ? { width: `${percent}%` } : undefined} />
        </span>
      )}
    </div>
  );
});

interface PauseButtonProps {
  paused: boolean;
  busy: boolean;
  onToggle: () => void;
}

export function PauseButton({ paused, busy, onToggle }: PauseButtonProps) {
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={busy}
      title={paused ? "Continue this job." : "Free the CPU for now. Progress is kept."}
      onClick={onToggle}
    >
      {busy ? (paused ? "Resuming…" : "Pausing…") : paused ? "Resume" : "Pause"}
    </Button>
  );
}
