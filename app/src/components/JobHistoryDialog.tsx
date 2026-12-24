import { useEffect, useId, useState } from "react";
import type { JobHistoryEntry, JobHistoryStatus } from "../lib/jobHistory";
import { useActionStatus } from "../lib/useActionStatus";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";
import { Icon } from "./Icon";
import { Modal } from "./Modal";
import { Pill } from "./Pill";
import { ProgressBar } from "./ProgressBar";

interface JobHistoryDialogProps {
  entries: JobHistoryEntry[];
  onOpenLog: (entry: JobHistoryEntry) => void;
  onOpenFilm: (filmId: string) => void;
  onClose: () => void;
}

type StatusTone = "ok" | "run" | "neutral" | "bad";

const STATUS: Record<JobHistoryStatus, { label: string; tone: StatusTone }> = {
  running: { label: "Running", tone: "run" },
  done: { label: "Done", tone: "ok" },
  failed: { label: "Failed", tone: "bad" },
  interrupted: { label: "Interrupted", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

function formatWhen(timestamp: number): string {
  return new Date(timestamp).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDuration(entry: JobHistoryEntry, now: number): string {
  if (entry.finishedAt === undefined && entry.status !== "running") return "—";
  const seconds = Math.max(0, Math.round(((entry.finishedAt ?? now) - entry.startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (minutes < 60) return `${minutes}m ${String(remainder).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function RunningJobStatus({ logPath, label }: { logPath: string; label: string }) {
  const status = useActionStatus(logPath);
  const percent = status?.percent ?? null;
  const phase = status?.label ?? "Working…";
  return (
    <div className="jobhistory-live" role="status">
      <div className="jobhistory-livehead">
        <span className="jobhistory-livephase" title={status?.detail ?? undefined}>
          {phase}
          {status?.detail ? <span className="jobhistory-livedetail"> · {status.detail}</span> : null}
        </span>
        {percent !== null ? (
          <span className="jobhistory-livepercent">
            {Number.isInteger(percent) ? percent : percent.toFixed(1)}%
          </span>
        ) : null}
      </div>
      <ProgressBar value={percent} label={`${phase || label} progress`} />
    </div>
  );
}

export function JobHistoryDialog({
  entries,
  onOpenLog,
  onOpenFilm,
  onClose,
}: JobHistoryDialogProps) {
  const titleId = useId();
  const [now, setNow] = useState(() => Date.now());
  const anyRunning = entries.some((entry) => entry.status === "running");

  useEffect(() => {
    if (!anyRunning) return;
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [anyRunning]);

  return (
    <Modal labelledBy={titleId} onClose={onClose} className="jobhistory-modal">
      <div className="mhead">
        <h2 id={titleId}>Job history</h2>
        <span className="hint">
          {entries.length ? `${entries.length} recent action${entries.length === 1 ? "" : "s"}` : "no actions yet"}
        </span>
        <button className="x" type="button" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        {entries.length ? (
          <div className="jobhistory-list" role="list">
            {entries.map((entry) => {
              const status = STATUS[entry.status] ?? STATUS.interrupted;
              return (
                <article className="jobhistory-item" role="listitem" key={entry.id}>
                  <div className="jobhistory-main">
                    <div className="jobhistory-titleline">
                      <Pill tone={status.tone}>{status.label}</Pill>
                      <span className="jobhistory-label">{entry.label}</span>
                    </div>
                    <div className="jobhistory-film">
                      <button
                        type="button"
                        className="linkbtn jobhistory-filmbtn"
                        onClick={() => onOpenFilm(entry.filmId)}
                        title="Open this film"
                      >
                        {entry.filmTitle}
                      </button>
                    </div>
                    {entry.status === "running" && entry.logPath ? (
                      <RunningJobStatus logPath={entry.logPath} label={entry.label} />
                    ) : null}
                  </div>
                  <div className="jobhistory-meta">
                    <span title={new Date(entry.startedAt).toLocaleString()}>{formatWhen(entry.startedAt)}</span>
                    <span title={entry.status === "running" ? "Elapsed" : undefined}>
                      {formatDuration(entry, now)}
                    </span>
                    {entry.exitCode ? <span className="mono">exit {entry.exitCode}</span> : null}
                  </div>
                  <div className="jobhistory-actions">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!entry.logPath}
                      title={entry.logPath || "No log path was recorded."}
                      onClick={() => onOpenLog(entry)}
                    >
                      Show log
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <EmptyState
            compact
            icon="info"
            title="No job history yet"
            description="Actions started from enKode will appear here, with a link to each log."
          />
        )}
      </div>
    </Modal>
  );
}
