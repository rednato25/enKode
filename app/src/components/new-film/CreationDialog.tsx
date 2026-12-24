import { useEffect, useId, useState } from "react";
import type { Creation } from "../../app/useNewFilm";
import { readActionLog } from "../../lib/bridge";
import { createdFilmId, parseCreateLog, type CreateItem } from "../../lib/createLog";
import { normalizeActionLog } from "../../lib/logText";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { Modal } from "../Modal";
import { ProgressBar } from "../ProgressBar";
import { fileName } from "./SourceTable";

interface CreationDialogProps {
  creation: Creation;
  /** Log of the running process. */
  logPath: string | null;
  onHide: () => void;
  onShowLog: (path: string) => void;
  onOpenBatch: (filmIds: string[]) => void;
  onOpenFilm: (filmId: string) => void;
  /** Back to the form with the files that failed. */
  onRetry: (sources: string[]) => void;
}

const POLL_MS = 700;

/** The log, read again while films are being created. */
function useCreateItems({ sources, items }: Creation, logPath: string | null): CreateItem[] {
  const [live, setLive] = useState<CreateItem[]>(() => parseCreateLog("", sources));
  useEffect(() => {
    if (items || !logPath) return;
    let closed = false;
    const read = async () => {
      const log = await readActionLog(logPath).catch(() => null);
      if (closed || log === null) return;
      const next = parseCreateLog(normalizeActionLog(log), sources);
      setLive((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    };
    void read();
    const timer = window.setInterval(() => void read(), POLL_MS);
    return () => {
      closed = true;
      window.clearInterval(timer);
    };
  }, [items, logPath, sources]);
  return items ?? live;
}

function StateMark({ state }: { state: CreateItem["state"] }) {
  if (state === "done") return <Icon name="check" size={14} strokeWidth={2.2} />;
  if (state === "failed") return <Icon name="close" size={11} strokeWidth={1.8} />;
  return <i />;
}

const STATE_TEXT: Record<CreateItem["state"], string> = {
  waiting: "Waiting",
  running: "",
  done: "Created",
  failed: "",
};

/** Progress of each file while films are created, then one summary. */
export function CreationDialog({
  creation,
  logPath,
  onHide,
  onShowLog,
  onOpenBatch,
  onOpenFilm,
  onRetry,
}: CreationDialogProps) {
  const titleId = useId();
  const items = useCreateItems(creation, logPath);
  const finished = creation.items !== null;
  const total = items.length;
  const settled = items.filter((item) => item.state === "done" || item.state === "failed").length;
  const failed = items.filter((item) => item.state === "failed");
  const created = items.flatMap((item) => (item.state === "done" ? (createdFilmId(item) ?? []) : []));
  const films = (count: number) => `${count} ${count === 1 ? "film" : "films"}`;
  const title = !finished
    ? `Creating ${films(total)}`
    : failed.length
      ? `${created.length} of ${films(total)} created`
      : `${films(total)} created`;
  const queued = { nothing: "", tests: "Their tests are in the queue.", encode: "Their encodes are in the queue." }[
    creation.after
  ];

  return (
    <Modal labelledBy={titleId} className="nf-progress" onClose={onHide}>
      <div className="mhead">
        <h2 id={titleId}>{title}</h2>
        <span className="hint" role="status">
          {finished ? (created.length ? queued : "") : `${settled} of ${total} done. You can hide this and keep working.`}
        </span>
        <button className="x" type="button" aria-label={finished ? "Close" : "Hide"} onClick={onHide}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        {finished ? null : <ProgressBar label="Films created" value={total > 1 ? (settled / total) * 100 : null} />}
        <ol className="nf-items">
          {items.map((item, index) => {
            const id = createdFilmId(item);
            return (
              <li key={item.src} data-state={item.state}>
                <span className="nf-mark" aria-hidden="true">
                  <StateMark state={item.state} />
                </span>
                <span className="nf-item">
                  {finished && id ? (
                    <button type="button" className="batch-title" onClick={() => onOpenFilm(id)}>
                      {id}
                    </button>
                  ) : (
                    <b>{creation.names[index] ?? fileName(item.src)}</b>
                  )}
                  <small title={item.src}>{fileName(item.src)}</small>
                </span>
                <span className="nf-state">{item.error ?? (item.step || STATE_TEXT[item.state])}</span>
              </li>
            );
          })}
        </ol>
        <div className="mfoot">
          {logPath ? (
            <Button variant="ghost" onClick={() => onShowLog(logPath)}>
              Show log
            </Button>
          ) : null}
          <div className="spacer" />
          {finished && failed.length ? (
            <Button onClick={() => onRetry(failed.map((item) => item.src))}>
              Edit the {films(failed.length)} that failed
            </Button>
          ) : null}
          {finished && created.length ? (
            <Button variant="primary" onClick={() => onOpenBatch(created)}>
              Open in Batch
            </Button>
          ) : (
            <Button onClick={onHide}>{finished ? "Close" : "Hide"}</Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
