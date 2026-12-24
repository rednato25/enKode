import { useId, type ReactNode } from "react";
import { Icon } from "../Icon";
import { Modal } from "../Modal";

interface BatchDialogProps {
  title: string;
  hint: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
  /** Buttons, right-aligned; the last one is the action. */
  footer: ReactNode;
}

/** Shared frame of the Batch dialogs. */
export function BatchDialog({ title, hint, className, onClose, children, footer }: BatchDialogProps) {
  const titleId = useId();
  return (
    <Modal labelledBy={titleId} className={className} onClose={onClose}>
      <div className="mhead">
        <h2 id={titleId}>{title}</h2>
        <span className="hint">{hint}</span>
        <button className="x" type="button" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        {children}
        <div className="mfoot">{footer}</div>
      </div>
    </Modal>
  );
}

export const filmCount = (count: number) => `${count} ${count === 1 ? "film" : "films"}`;

/** Per-film failures of a bulk command. */
export function FailureList({ items }: { items: { title: string; error: string }[] }) {
  if (!items.length) return null;
  return (
    <ul className="batch-failures" role="alert">
      {items.map(({ title, error }) => (
        <li key={title}>
          <b>{title}</b> {error}
        </li>
      ))}
    </ul>
  );
}
