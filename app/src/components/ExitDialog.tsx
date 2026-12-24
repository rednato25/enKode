import { useId } from "react";
import type { Film } from "../data/types";
import type { EngineJob } from "../lib/bridge";
import { isQueueRunnerJob } from "../lib/queue";
import { Button } from "./Button";
import { Modal } from "./Modal";

interface ExitDialogProps {
  jobs: EngineJob[];
  films: Film[];
  /** A Compare sources task runs too. */
  comparing: boolean;
  /** The jobs are being stopped. */
  working: boolean;
  onKeep: () => void;
  onStop: () => void;
  onClose: () => void;
}

const ACTION_NAME: Record<string, string> = {
  encode: "Encode",
  test: "Tests",
  audio: "Audio",
  mux: "Mux",
  cll: "CLL measurement",
};

/** One line per film job; encoder processes belong to a job that is listed already. */
export function exitJobLines(jobs: EngineJob[], films: Film[], comparing: boolean): string[] {
  const lines = jobs
    .filter((job) => job.kind === "film")
    .map((job) => {
      if (isQueueRunnerJob(job)) return "Queue";
      const film = films.find((item) => item.id.toLowerCase() === job.folder.toLowerCase());
      const name = ACTION_NAME[job.action.toLowerCase()] ?? "Job";
      return job.folder ? `${name}: ${film?.title ?? job.folder}` : name;
    });
  if (!lines.length && jobs.length) lines.push("Encode");
  if (comparing) lines.push("Compare sources");
  return [...new Set(lines)];
}

export function ExitDialog({ jobs, films, comparing, working, onKeep, onStop, onClose }: ExitDialogProps) {
  const titleId = useId();
  const lines = exitJobLines(jobs, films, comparing);
  const one = lines.length === 1;
  return (
    <Modal labelledBy={titleId} onClose={working ? () => {} : onClose} className="confirm-modal exit-modal">
      <div className="mhead">
        <h2 id={titleId}>Exit enKode</h2>
      </div>
      <div className="mbody">
        <p className="confirm-text">{one ? "This job is still running:" : "These jobs are still running:"}</p>
        <ul className="exit-jobs">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p className="confirm-text">
          {one ? "It can go on" : "They can go on"} without the window. enKode shows {one ? "it" : "them"} again when you
          open it. Stopping loses the progress of a running encode.
        </p>
        <div className="mfoot">
          <Button variant="ghost" disabled={working} onClick={onClose}>
            Cancel
          </Button>
          <Button className="job-cancel" disabled={working} onClick={onStop}>
            {working ? "Stopping…" : "Stop jobs and exit"}
          </Button>
          <Button variant="primary" data-autofocus disabled={working} onClick={onKeep}>
            Keep jobs running and exit
          </Button>
        </div>
      </div>
    </Modal>
  );
}
