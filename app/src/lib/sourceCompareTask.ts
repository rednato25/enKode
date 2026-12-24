import type { SourceCompareStart } from "./bridge";
import type { SourceCompareDraft } from "./sourceCompare";

export interface SourceCompareTask extends SourceCompareStart {
  title: string;
  startedAt: number;
  /** Start of the process in unix seconds. */
  processStart?: number;
  canceling: boolean;
  opening: boolean;
  draft: SourceCompareDraft;
}

export interface SourceCompareFailureState {
  title: string;
  logPath: string;
  detail: string;
  draft: SourceCompareDraft;
}

export type SourceCompareExitOutcome = "running" | "success" | "failed";

/** Human-readable list of the selected labels for the persistent status bar. */
export function sourceCompareTitle(labels: string[]): string {
  const names = labels.map((label) => label.trim()).filter(Boolean);
  return names.length ? names.join(" · ") : "Compare sources";
}

/** Reads the small `.exit` marker written by the Tauri background runner. */
export function sourceCompareExitOutcome(value: string | null): SourceCompareExitOutcome {
  if (value === null) return "running";
  const code = value.trim();
  if (!code) return "running";
  return code === "0" ? "success" : "failed";
}

export function sourceCompareExitDetail(exitCode: string): string {
  const code = exitCode.trim();
  if (code === "missing-script") return "compare.vpy was not written";
  if (code.startsWith("error:")) return code;
  return `exit ${code || "unknown"}`;
}
