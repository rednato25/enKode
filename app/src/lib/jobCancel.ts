export interface JobCancelTarget {
  filmId: string;
  filmTitle: string;
  label: string;
  pid: number;
  /** Start of the process in unix seconds, so a reused PID is never stopped. */
  processStart?: number;
  actionId?: string;
}

export interface JobCancelDialog {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
}

/** Only jobs launched by this app as cancellable foreground actions. */
export function canCancelJob(kind: string): boolean {
  return kind === "encode" || kind === "test" || kind === "final";
}

export function jobCancelDialog(target: JobCancelTarget, kind: string): JobCancelDialog {
  const label = target.label.trim() || "job";
  const lower = label.toLowerCase();
  let consequence = "Finished output stays on disk; the current step may be incomplete and can be rerun.";
  if (kind === "encode") {
    consequence = "The current encode and its encoder processes will be stopped. Progress from this run is lost.";
  } else if (kind === "test") {
    consequence = "The active test sample stops. Tests already completed and their logs remain.";
  } else if (/\bmux\b|\bremux\b/.test(lower)) {
    consequence = "The mux stops. Output from this run may be incomplete or absent; rerun mux when ready.";
  } else if (/\baudio\b/.test(lower)) {
    consequence = "Audio conversion stops. Tracks already finished remain in the audio folder.";
  }
  return {
    title: "Cancel job",
    description: `Cancel “${target.filmTitle}” — ${label}? Its child processes will also be terminated. ${consequence}`,
    confirmLabel: "Cancel job",
    cancelLabel: "Keep running",
  };
}
