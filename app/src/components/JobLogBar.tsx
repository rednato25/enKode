import { Button } from "./Button";

export interface JobLogView {
  label: string;
  onOpen: () => void;
}

export function JobLogBar({ jobLog }: { jobLog?: JobLogView }) {
  if (!jobLog) return null;
  return (
    <div className="joblogbar" role="status">
      <span className="joblogdot" aria-hidden="true" />
      <span className="jobloglabel">{jobLog.label}</span>
      <Button
        size="sm"
        variant="ghost"
        title="Open the live log for the active job."
        onClick={jobLog.onOpen}
      >
        Show log
      </Button>
    </div>
  );
}
