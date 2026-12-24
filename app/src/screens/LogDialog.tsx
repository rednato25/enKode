import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Icon } from "../components/Icon";
import { JumpToLatest } from "../components/JumpToLatest";
import { Modal } from "../components/Modal";
import { ProgressBar } from "../components/ProgressBar";
import { readActionLog } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { useFollowTail } from "../lib/useFollowTail";
import { actionStatus, formatElapsed, normalizeActionLog } from "../lib/logText";

interface LogDialogProps {
  title: string;
  path: string;
  live?: boolean;
  startedAt?: number;
  onClose: () => void;
}

export function LogDialog({ title, path, live = false, startedAt, onClose }: LogDialogProps) {
  const titleId = useId();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const logRef = useRef<HTMLDivElement>(null);
  const rendered = useMemo(() => normalizeActionLog(text), [text]);
  const tail = useFollowTail(logRef, rendered);
  const status = useMemo(() => actionStatus(text), [text]);

  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [live, startedAt]);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const value = await readActionLog(path, live ? 240 : undefined);
        if (cancelled) return;
        setError(null);
        setText(value && value.length ? value : "(no output)");
      } catch (caught) {
        if (cancelled) return;
        setError(errorText(caught, "Could not read the log."));
      }
    };

    void load();
    if (!live) {
      return () => {
        cancelled = true;
      };
    }
    const interval = window.setInterval(() => void load(), 1000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [live, path]);

  const percent = status?.percent ?? null;
  const elapsed = live
    ? (status?.elapsed ?? (startedAt ? formatElapsed(now - startedAt) : null))
    : null;

  return (
    <Modal labelledBy={titleId} onClose={onClose}>
      <div className="mhead">
        <h2 id={titleId}>{title}</h2>
        <span className="hint">{live ? "updating…" : "full log"}</span>
        <button className="x" type="button" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        {live ? (
          <div className="logprogress" role="status">
            <div className="logprogresshead">
              <span className="logprogresslabel">
                {status?.label ?? "Running"}
                {status?.detail ? <span className="logprogressdetail"> · {status.detail}</span> : null}
              </span>
              <span className="logprogressvalues">
                {elapsed ? <span>elapsed {elapsed}</span> : null}
                {percent !== null ? (
                  <b>{Number.isInteger(percent) ? percent : percent.toFixed(1)}%</b>
                ) : null}
              </span>
            </div>
            <ProgressBar
              value={percent}
              label={`${status?.label ?? "Action"} progress`}
            />
          </div>
        ) : null}
        <div className="followbox">
          <div className="logdialog" ref={logRef} tabIndex={0} aria-label="Log text" onScroll={tail.onScroll}>
            {error ? (
              <div className="logdialog-error">{error}</div>
            ) : (
              <pre>{rendered || "(no output)"}</pre>
            )}
          </div>
          <JumpToLatest tail={tail} />
        </div>
      </div>
    </Modal>
  );
}
