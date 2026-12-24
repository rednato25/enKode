import type { SourceCompareFailureState } from "../lib/sourceCompareTask";
import { Button } from "./Button";

interface SourceCompareFailureBarProps {
  failure: SourceCompareFailureState;
  onShowLog: () => void;
  onEdit: () => void;
  onDismiss: () => void;
}

export function SourceCompareFailureBar({ failure, onShowLog, onEdit, onDismiss }: SourceCompareFailureBarProps) {
  return (
    <div className="job-banner job-banner-failed" role="alert">
      <span className="job-banner-dot" aria-hidden="true" />
      <span className="job-banner-label">Compare sources failed</span>
      <span className="job-banner-film" title={failure.title}>
        {failure.title} · {failure.detail}
      </span>
      <div className="job-banner-actions">
        <Button size="sm" onClick={onEdit}>
          Edit and run again
        </Button>
        <Button size="sm" variant="ghost" onClick={onShowLog}>
          Show log
        </Button>
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}
