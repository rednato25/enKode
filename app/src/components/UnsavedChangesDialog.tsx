import { useId } from "react";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Modal } from "./Modal";

interface UnsavedChangesDialogProps {
  label: string;
  canSave: boolean;
  saving?: boolean;
  closing?: boolean;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}

export function UnsavedChangesDialog({
  label,
  canSave,
  saving = false,
  closing = false,
  onSave,
  onDiscard,
  onCancel,
}: UnsavedChangesDialogProps) {
  const titleId = useId();
  const continueLabel = closing ? "close" : "continue";
  const onClose = () => {
    if (!saving) onCancel();
  };

  return (
    <Modal labelledBy={titleId} onClose={onClose}>
      <div className="mhead">
        <h2 id={titleId}>Unsaved changes</h2>
        <span className="hint">confirm</span>
        <button
          className="x"
          type="button"
          aria-label="Close"
          disabled={saving}
          onClick={onClose}
        >
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        <div className="confirm-text">
          You have unsaved changes in {label}. Save before you {continueLabel}?
          {!canSave ? (
            <div className="videonote video-warnnote">
              Fix the form errors first, or discard the changes.
            </div>
          ) : null}
        </div>
        <div className="mfoot">
          <div className="spacer" />
          <Button variant="ghost" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={saving} onClick={onDiscard}>
            Discard and {continueLabel}
          </Button>
          <Button
            variant="primary"
            disabled={saving || !canSave}
            onClick={onSave}
          >
            {saving ? "Saving…" : `Save and ${continueLabel}`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
