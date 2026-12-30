import type { Film, TabKey } from "../data/types";
import type { FinalActionKey } from "../screens/FinalScreen";
import type { FailedAction } from "./types";

/** Exit code of `film encode` and `film mux`: the final MKV is written, but its checks found errors. */
const EXIT_CHECKS_FAILED = "3";

export function finalNeedsReview(action: Pick<FailedAction, "label" | "exitCode">): boolean {
  return action.exitCode === EXIT_CHECKS_FAILED && ["Start encode", "Run mux"].includes(action.label);
}

export interface FailureRecovery {
  label: string;
  run: () => void;
  disabled?: boolean;
  reason?: string;
}

export interface FailureContext {
  selectedFilm: Film | undefined;
  films: Film[];
  filmBusy: boolean;
  engineReady: boolean;
}

export interface FailureHandlers {
  runFinal: (action: FinalActionKey) => void;
  runAudio: () => void;
  runMux: () => void;
  selectTab: (tab: TabKey) => void;
  openFilm: (filmId: string) => void;
}

const FINAL_RETRIES: Partial<Record<string, { label: string; action: FinalActionKey }>> = {
  "Run check": { label: "Retry check", action: "check" },
  "Build test table": { label: "Retry test table", action: "teste" },
  "Build description": { label: "Retry description", action: "descriere" },
  "Build plots": { label: "Retry plots", action: "plot" },
  "Write IDs": { label: "Retry IDs", action: "tags" },
  "Verify final": { label: "Retry verify", action: "verify" },
  "Full final VMAF": { label: "Retry VMAF", action: "vmaf" },
};

/** Where to look after a failure that is not simply tried again. */
const OPEN_TAB: Partial<Record<string, { label: string; tab: TabKey }>> = {
  "Start encode": { label: "Open Encode", tab: "encode" },
  "Run tests": { label: "Open Tests", tab: "tests" },
  "Detect dirty lines": { label: "Open Video", tab: "video" },
  "Clear dirty lines": { label: "Open Video", tab: "video" },
  "View dirty lines": { label: "Open Video", tab: "video" },
  "View source": { label: "Open Video", tab: "video" },
  "Before/after crop": { label: "Open Video", tab: "video" },
  "Analyze source fields": { label: "Open Video", tab: "video" },
  "Analyze source fields thoroughly": { label: "Open Video", tab: "video" },
  "Apply recommended deinterlace": { label: "Open Video", tab: "video" },
  "Measure CLL": { label: "Open Final", tab: "final" },
  "Deinterlace proof": { label: "Open Final", tab: "final" },
};

/** The one-click way out of a failed job: retry it, or open where to fix it. Null for a job it does not know. */
export function failureRecovery(
  failed: FailedAction,
  context: FailureContext,
  on: FailureHandlers,
): FailureRecovery | null {
  const { selectedFilm: film } = context;
  if (film?.id !== failed.filmId) {
    return context.films.some((item) => item.id === failed.filmId)
      ? { label: "Open film", run: () => on.openFilm(failed.filmId) }
      : null;
  }

  const busyReason = context.filmBusy
    ? "Wait for the running job to finish."
    : !context.engineReady
      ? "Engine not ready."
      : undefined;
  const retry = (label: string, run: () => void): FailureRecovery => ({
    label,
    run,
    disabled: Boolean(busyReason),
    reason: busyReason,
  });
  const openTab = (label: string, tab: TabKey): FailureRecovery => ({
    label,
    run: () => on.selectTab(tab),
  });

  if (finalNeedsReview(failed)) return openTab("Open Final", "final");
  if (failed.label === "Run compare") return retry("Open Final", () => on.selectTab("final"));
  const final = FINAL_RETRIES[failed.label];
  if (final) return retry(final.label, () => on.runFinal(final.action));

  if (failed.label === "Run audio") return retry("Retry audio", on.runAudio);
  if (failed.label === "Run mux") return retry("Retry mux", on.runMux);
  const open = OPEN_TAB[failed.label];
  // The next step of the film says nothing about what failed: offer only the log.
  return open ? openTab(open.label, open.tab) : null;
}
