import { TABS } from "../data/fixtures";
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
  "Apply tags": { label: "Retry tags", action: "tags" },
  "Verify final": { label: "Retry verify", action: "verify" },
  "Full final VMAF": { label: "Retry VMAF", action: "vmaf" },
};

/** The one-click way out of a failed job: retry it, or open where to fix it. */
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

  const { nextKey, nextTab } = film;
  if (nextKey === "audio" || failed.label === "Run audio") return retry("Retry audio", on.runAudio);
  if (nextKey === "mux" || failed.label === "Run mux") return retry("Retry mux", on.runMux);
  if (nextKey === "encode" || failed.label === "Start encode") return openTab("Open Encode", "encode");
  if (nextKey === "test" || failed.label === "Run tests") return openTab("Open Tests", "tests");
  if (nextKey === "edges") return openTab("Open Video", "video");
  if (nextKey && ["tags", "compare", "descriere", "done"].includes(nextKey)) {
    return openTab("Open Final", "final");
  }
  if (nextTab) {
    return openTab(`Open ${TABS.find((tab) => tab.key === nextTab)?.label ?? "next step"}`, nextTab);
  }
  return null;
}
