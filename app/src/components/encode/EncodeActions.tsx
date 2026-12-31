import { Button } from "../Button";

export interface EncodeQueueState {
  /** 1-based position of this film's encode; null when it is not queued. */
  position: number | null;
  /** The runner works on it now. */
  active?: boolean;
  /** Jobs in the queue. */
  count: number;
  running: boolean;
  paused: boolean;
  /** A queue command is being written. */
  working: boolean;
}

interface EncodeActionsProps {
  queue: EncodeQueueState;
  /** Why an encode cannot start right now; undefined when nothing runs. */
  blockedReason?: string;
  /** The form cannot be used: engine missing, own job running, or the value is not valid. */
  disabled: boolean;
  onStart: () => void;
  onQueue: () => void;
  onOpenQueue: () => void;
}

/** One primary action: start when nothing runs, otherwise queue. Both open a check first. */
export function EncodeActions({ queue, blockedReason, disabled, onStart, onQueue, onOpenQueue }: EncodeActionsProps) {
  if (queue.position) {
    return (
      <div className="encodeactionsrow" role="status">
        <span className="queuednote">
          <b>{queue.active ? "Encoding now." : `Queued, number ${queue.position}.`}</b>{" "}
          {queue.active
            ? "The CRF cannot change any more."
            : queue.paused
              ? "The queue is paused."
              : !queue.running
                ? "The queue is stopped."
                : queue.position === 1
                  ? "It is next."
                  : ""}
        </span>
        <Button onClick={onOpenQueue}>Open queue</Button>
      </div>
    );
  }
  const waits = Boolean(blockedReason) || queue.running;
  const add = (
    <Button
      key="queue"
      variant={waits ? "primary" : "default"}
      disabled={disabled || queue.working}
      title={queue.count ? `${queue.count} job${queue.count === 1 ? "" : "s"} before it.` : undefined}
      onClick={onQueue}
    >
      {queue.working ? "Adding…" : "Add to queue"}
    </Button>
  );
  if (waits) return <div className="encodeactionsrow">{add}</div>;
  return (
    <div className="encodeactionsrow">
      {add}
      <Button variant="primary" disabled={disabled} onClick={onStart}>
        Start encode
      </Button>
    </div>
  );
}
