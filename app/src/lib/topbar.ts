import type { EngineInfo } from "./bridge";

export type TopbarTone = "ok" | "warn" | "bad" | "checking" | "neutral";

export interface TopbarStatusModel {
  label: string;
  tone: TopbarTone;
  summary: string;
  detail: string;
}

/** Human-first label and honest state for the engine chip. */
export function engineChipModel(
  info: EngineInfo | null,
  ready: boolean,
  loading: boolean,
  issue?: string,
): TopbarStatusModel {
  const commit = info?.commit?.trim();
  const label = commit ? `Engine ${commit}` : loading ? "Engine…" : "Engine";
  const tone: TopbarTone = loading && !info ? "checking" : ready ? "ok" : "warn";
  const summary = loading && !info
    ? "Checking the engine"
    : ready
      ? "Engine ready"
      : "Engine needs attention";
  const detail = info
    ? `film.py ${commit || "(commit unknown)"}`
    : issue || "film.py has not been checked yet.";
  return { label, tone, summary, detail };
}

export interface ToolsChipModel {
  label: string;
  tone: TopbarTone;
  summary: string;
  /** The details to show first: the ones with the problem. */
  open: "engine" | "x265";
}

/** Before the first setup nothing is wrong yet. */
export const NOT_SET_UP: ToolsChipModel = {
  label: "Not set up",
  tone: "neutral",
  summary: "enKode has no tools yet.",
  open: "engine",
};

/** Engine and encoder in one chip. It only stands out when one of them has a problem. */
export function toolsChipModel(
  engine: Pick<TopbarStatusModel, "tone" | "summary">,
  x265: "idle" | "checking" | "ok" | "missing" | "error",
  updates = 0,
): ToolsChipModel {
  if (engine.tone === "warn" || engine.tone === "bad") {
    return { label: "Engine problem", tone: "warn", summary: engine.summary, open: "engine" };
  }
  if (x265 === "missing" || x265 === "error") {
    return { label: "x265 not found", tone: "warn", summary: "The x265 encoder was not found.", open: "x265" };
  }
  if (engine.tone === "checking") return { label: "Tools", tone: "checking", summary: engine.summary, open: "engine" };
  const news = updates ? ` ${updates} tool ${updates === 1 ? "update" : "updates"} available.` : "";
  return { label: "Tools", tone: "ok", summary: `Engine and encoder are ready.${news}`, open: "engine" };
}

export function queueChipSummary(
  count: number,
  running: boolean,
  paused: boolean,
  failed = 0,
): { label: string; summary: string } {
  const legalCount = Math.max(0, Math.trunc(count));
  const label = legalCount > 0 ? `Queue ${legalCount}` : "Queue";
  const state = paused
    ? running
      ? "pausing after the current job"
      : "paused"
    : running
      ? "running"
      : legalCount > 0
        ? "stopped"
        : "empty";
  return {
    label,
    summary: `Queue: ${legalCount} ${legalCount === 1 ? "job" : "jobs"}, ${state}${failed ? `, ${failed} failed` : ""}`,
  };
}

