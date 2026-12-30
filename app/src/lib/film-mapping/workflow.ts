import type { FilmChecklistItem, PillTone, StepState, TabKey, WorkflowItem } from "../../data/types";
import type { EngineFilmState } from "../bridge";
import { translateEngineText } from "../plan";
import { formatDecimal, formatThousands } from "./format";
import type { JobPhase, RawVideo } from "./raw";

const CHECKLIST_KEYS = ["new", "edges", "test", "encode", "audio", "mux", "tags"] as const;

export function checklistItemsFromState(state: EngineFilmState): FilmChecklistItem[] {
  const rows = state.rows ?? [];
  if (rows.length) {
    return rows.map((row) => {
      const prefix =
        row.key === "descriere"
          ? /^(?:descriere|description)\b\s*/i
          : new RegExp(`^${row.key}\\b\\s*`, "i");
      const detail = row.label.trim().replace(prefix, "").trim();
      return {
        key: row.key,
        done: row.done,
        detail: translateEngineText(detail),
      };
    });
  }
  return CHECKLIST_KEYS.map((key) => ({
    key,
    done: Boolean(state.checklist[key]),
    detail: "",
  }));
}

export function stepState(active: boolean, done: boolean): StepState {
  if (active) return "active";
  return done ? "done" : "pending";
}

export function workflowFromChecklist(
  check: Map<string, boolean>,
  items: FilmChecklistItem[],
  activePhase: JobPhase | null,
  nextKey: string,
  subtitleCount: number,
  subtitleEnabledCount: number,
): WorkflowItem[] {
  const details = new Map(items.map((item) => [item.key, item.detail]));
  const detail = (key: string, fallback: string) => details.get(key)?.trim() || fallback;
  const videoDetail = [detail("new", ""), detail("edges", "")]
    .filter(Boolean)
    .join(", ") || "film.json, dirty lines, video.vpy";
  const muxDone = Boolean(check.get("mux"));
  const subtitlesDetail = muxDone
    ? subtitleCount
      ? `${subtitleEnabledCount} of ${subtitleCount} included`
      : "no tracks"
    : `${subtitleCount} ${subtitleCount === 1 ? "track" : "tracks"}, optional`;
  const finalActive =
    nextKey === "compare" || nextKey === "descriere" || activePhase === "cll";
  const finalDone = Boolean(check.get("tags")) && Boolean(check.get("mux"));

  return [
    {
      key: "video",
      label: "Video",
      state: stepState(nextKey === "edges", Boolean(check.get("new")) && Boolean(check.get("edges"))),
      detail: videoDetail,
    },
    {
      key: "tests",
      label: "Tests",
      state: stepState(activePhase === "test" || nextKey === "test", Boolean(check.get("test"))),
      detail: detail("test", "CRF tests"),
    },
    {
      key: "audio",
      label: "Audio",
      state: stepState(activePhase === "audio" || nextKey === "audio", Boolean(check.get("audio"))),
      detail: detail("audio", "audio tracks"),
    },
    {
      key: "subtitles",
      label: "Subtitles",
      state: muxDone ? "done" : "optional",
      detail: subtitlesDetail,
    },
    {
      key: "mux",
      label: "Mux",
      state: // The IDs are typed on Mux.
      stepState(activePhase === "mux" || nextKey === "mux" || nextKey === "tags", Boolean(check.get("mux"))),
      detail: detail("mux", "final MKV"),
    },
    {
      key: "encode",
      label: "Encode",
      state: stepState(
        activePhase === "encode" || nextKey === "encode" || nextKey === "encode_running",
        Boolean(check.get("encode")),
      ),
      detail: detail("encode", "video encode"),
    },
    {
      key: "final",
      label: "Final",
      state: stepState(finalActive, finalDone && !finalActive),
      detail: detail("tags", "checks, compare, upload"),
    },
  ];
}

export function nextTabFor(nextKey: string): TabKey | undefined {
  switch (nextKey) {
    case "edges":
      return "video";
    case "test":
      return "tests";
    case "encode":
    case "encode_running":
      return "encode";
    case "audio":
      return "audio";
    case "mux":
    case "tags":
      return "mux";
    case "compare":
    case "descriere":
    case "done":
      return "final";
    default:
      return undefined;
  }
}

export function nextLabelFor(nextKey: string, state: EngineFilmState, video: RawVideo): string | undefined {
  switch (nextKey) {
    case "edges":
      return "Open Video";
    case "test":
      return "Open Tests";
    case "encode":
      return state.rc === "2pass"
        ? `Encode at ${formatThousands(state.bitrate ?? video.bitrate ?? 0)} kb/s`
        : `Encode at CRF ${formatDecimal(state.crf ?? video.crf ?? 0, 1)}`;
    case "encode_running":
      return "View Encode";
    case "audio":
      return "Open Audio";
    case "mux":
    case "tags":
      return "Open Mux";
    case "compare":
    case "descriere":
    case "done":
      return "Open Final";
    default:
      return undefined;
  }
}

export function statusFromNext(nextKey: string, hasTests: boolean): {
  status: string;
  statusTone: PillTone;
  headerStatus: { label: string; tone: PillTone };
  finished: boolean;
} {
  switch (nextKey) {
    case "compare":
      return {
        status: "Encoded, next compare",
        statusTone: "ok",
        headerStatus: { label: "Encoded", tone: "ok" },
        finished: true,
      };
    case "descriere":
      return {
        status: "Compare done, next description",
        statusTone: "neutral",
        headerStatus: { label: "Encoded", tone: "neutral" },
        finished: true,
      };
    case "done":
      return {
        status: "Final done",
        statusTone: "ok",
        headerStatus: { label: "Finished", tone: "ok" },
        finished: true,
      };
    case "encode":
      return {
        status: hasTests ? "Tests done, next encode" : "Plan, next encode",
        statusTone: "neutral",
        headerStatus: { label: hasTests ? "Tested" : "Plan", tone: "neutral" },
        finished: false,
      };
    case "encode_running":
      return {
        status: "Encode running",
        statusTone: "neutral",
        headerStatus: { label: "Encode", tone: "neutral" },
        finished: false,
      };
    case "test":
      return {
        status: "Plan, next tests",
        statusTone: "neutral",
        headerStatus: { label: "Plan", tone: "neutral" },
        finished: false,
      };
    case "edges":
      return {
        status: "Preparation, next dirty lines",
        statusTone: "neutral",
        headerStatus: { label: "Preparation", tone: "neutral" },
        finished: false,
      };
    case "audio":
      return {
        status: "Encoded, next audio",
        statusTone: "neutral",
        headerStatus: { label: "Encoded", tone: "neutral" },
        finished: false,
      };
    case "mux":
      return {
        status: "Encoded, next mux",
        statusTone: "neutral",
        headerStatus: { label: "Encoded", tone: "neutral" },
        finished: false,
      };
    case "tags":
      return {
        status: "Mux done, next IDs",
        statusTone: "neutral",
        headerStatus: { label: "Mux", tone: "neutral" },
        finished: false,
      };
    default:
      return {
        status: "In progress",
        statusTone: "neutral",
        headerStatus: { label: "In progress", tone: "neutral" },
        finished: false,
      };
  }
}
