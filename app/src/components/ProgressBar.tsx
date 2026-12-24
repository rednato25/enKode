interface ProgressBarProps {
  /** null renders an indeterminate bar while the phase has no percentage. */
  value: number | null;
  label?: string;
  /** False for a job that is paused or gone: the bar stands still. */
  live?: boolean;
}

export function ProgressBar({ value, label = "Encode progress", live = true }: ProgressBarProps) {
  if (value === null) {
    return (
      <div
        className="bar is-indeterminate"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span />
      </div>
    );
  }
  const clamped = Math.max(0, Math.min(100, value));
  const active = live && clamped > 0 && clamped < 100;
  return (
    <div
      className={`bar${active ? " is-live" : ""}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
    >
      <span style={{ width: `${clamped}%` }} />
    </div>
  );
}
