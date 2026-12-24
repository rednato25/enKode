import type { CommandPaletteItem } from "../components/CommandPalette";
import { TABS } from "../data/fixtures";
import type { Film, TabKey } from "../data/types";
import { REPOSITORY_URL } from "../lib/appInfo";
import type { NextStep } from "../lib/filmStage";
import type { RunningAction } from "./types";

export interface CommandHandlers {
  newFilm: () => void;
  selectTab: (tab: TabKey) => void;
  selectFilm: (filmId: string) => void;
  runMux: () => void;
  runAudio: () => void;
  openFolder: () => void;
  openVsView: () => void;
  showActiveJobLog: () => void;
  openJobs: () => void;
  openQueue: () => void;
  openBatch: () => void;
  openTracker: () => void;
  openStorage: () => void;
  openSourceCompare: () => void;
  openSettings: () => void;
  openShortcuts: () => void;
  openAbout: () => void;
  reportProblem: () => void;
  openRepository: () => void;
}

export interface CommandContext {
  film: Film | undefined;
  /** What the film header offers. */
  next: NextStep | null;
  films: Film[];
  filmBusy: boolean;
  editorDirty: boolean;
  engineReady: boolean;
  runningAction: RunningAction | null;
  historyCount: number;
  queueCount: number;
  desktop: boolean;
  pathsReady: boolean;
  sourceCompareSupported: boolean;
}

/** Everything the command palette offers, in display order. */
export function buildCommandItems(context: CommandContext, on: CommandHandlers): CommandPaletteItem[] {
  const { film, films, runningAction } = context;
  const items: CommandPaletteItem[] = [];
  if (film) {
    const { next } = context;
    if (next) {
      const { target } = next;
      items.push({
        id: "next-step",
        group: "This film",
        label: `Next step: ${next.label}`,
        hint: film.title,
        icon: "play",
        run: target === "queue" ? on.openQueue : () => on.selectTab(target),
      });
    }
    const blocked = context.filmBusy
      ? "Wait for the running job to finish."
      : context.editorDirty
        ? "Save or discard the current editor changes first."
        : !context.engineReady
          ? "Engine not ready."
          : undefined;
    items.push(
      {
        id: "run-mux",
        group: "This film",
        label: "Run mux",
        hint: blocked ?? "Open mux preflight",
        disabled: Boolean(blocked),
        disabledReason: blocked,
        run: on.runMux,
      },
      {
        id: "run-audio",
        group: "This film",
        label: "Run audio",
        hint: blocked ?? "Start the audio stage",
        disabled: Boolean(blocked),
        disabledReason: blocked,
        run: on.runAudio,
      },
      {
        id: "open-folder",
        group: "This film",
        label: "Open film folder",
        hint: film.path,
        icon: "folder",
        run: on.openFolder,
      },
      {
        id: "open-vsview",
        group: "This film",
        label: "Open video.vpy in VSView",
        hint: "Preview the current script",
        icon: "play",
        run: on.openVsView,
      },
    );
    for (const [index, tab] of TABS.entries()) {
      items.push({
        keys: `Ctrl+${index + 1}`,
        id: `tab-${tab.key}`,
        group: "Go to",
        label: `Open ${tab.label}`,
        hint: film.title,
        run: () => on.selectTab(tab.key),
      });
    }
  }
  if (runningAction) {
    items.push({
      id: "active-job-log",
      group: "Jobs",
      label: "Show active job log",
      hint: `${runningAction.label} · ${runningAction.filmTitle}`,
      run: on.showActiveJobLog,
    });
  }
  items.push(
    {
      id: "job-history",
      group: "Jobs",
      label: "Open job history",
      hint: context.historyCount ? `${context.historyCount} recent` : "No history yet",
      run: on.openJobs,
    },
    {
      id: "new-film",
      group: "Global",
      label: "Create film",
      hint: "One film or a whole series",
      keys: "Ctrl+N",
      icon: "plus",
      run: on.newFilm,
    },
    {
      id: "open-queue",
      group: "Global",
      label: "Open Queue",
      hint: context.queueCount ? `${context.queueCount} queued` : "Empty",
      keys: "Ctrl+Shift+Q",
      run: on.openQueue,
    },
    {
      id: "open-batch",
      group: "Global",
      label: "Open Batch",
      hint: "CRFs, tests and encodes of several films",
      keys: "Ctrl+B",
      icon: "batch",
      run: on.openBatch,
    },
    {
      id: "open-tracker",
      group: "Global",
      label: "Open Tracker",
      hint: "Release records",
      run: on.openTracker,
    },
    {
      id: "open-storage",
      group: "Global",
      label: "Open Storage",
      hint: "Disk space per film, and safe clean-up",
      icon: "folder",
      disabled: !context.desktop || !context.pathsReady,
      run: on.openStorage,
    },
    {
      id: "compare-sources",
      group: "Global",
      label: "Compare sources in VSView",
      hint: "Any videos · no film folder",
      icon: "compare",
      disabled: !context.desktop || !context.pathsReady || !context.sourceCompareSupported,
      disabledReason: !context.desktop
        ? "Only available in the desktop app."
        : !context.pathsReady
          ? "Paths are still loading."
          : "Not available on this platform yet.",
      run: on.openSourceCompare,
    },
    {
      id: "open-settings",
      group: "Global",
      label: "Open Settings",
      hint: "Paths, dependencies, audio",
      keys: "Ctrl+,",
      icon: "settings",
      run: on.openSettings,
    },
    {
      id: "open-shortcuts",
      group: "Global",
      label: "Show keyboard shortcuts",
      keys: "?",
      run: on.openShortcuts,
    },
    {
      id: "report-problem",
      group: "Global",
      label: "Report a problem",
      hint: "Collects the facts and the log; you decide what to post",
      run: on.reportProblem,
    },
    {
      id: "check-updates",
      group: "Global",
      label: "Check for updates",
      hint: "Version and GitHub releases",
      run: on.openAbout,
    },
    {
      id: "open-repository",
      group: "Global",
      label: "Open GitHub repository",
      hint: REPOSITORY_URL,
      run: on.openRepository,
    },
  );
  for (const other of films) {
    if (other.id === film?.id) continue;
    items.push({
      id: `film-${other.id}`,
      group: "Films",
      label: `Switch to ${other.title}`,
      hint: other.year ? `${other.year} · ${other.codec}` : other.codec,
      icon: "film",
      run: () => on.selectFilm(other.id),
    });
  }
  return items;
}
