import type { ReactNode } from "react";
import type { BridgeSettings } from "../lib/settings";
import type { EngineStatus } from "../lib/engine";
import type { ToolUpdate } from "../lib/toolUpdates";
import { Titlebar } from "./Titlebar";

interface WindowShellProps {
  context: string;
  onSettings: () => void;
  onVsView?: () => void;
  onBatch?: () => void;
  batchOpen?: boolean;
  onQueue?: () => void;
  queueCount?: number;
  queueOpen?: boolean;
  queuePaused?: boolean;
  queueRunning?: boolean;
  queueFailed?: number;
  onTracker?: () => void;
  trackerOpen?: boolean;
  onJobs?: () => void;
  jobsOpen?: boolean;
  jobsRunning?: boolean;
  onCommands?: () => void;
  titlebarInert?: boolean;
  engineBanner?: ReactNode;
  /** What runs now. */
  activity?: ReactNode;
  failureBanner?: ReactNode;
  engine?: EngineStatus;
  engineLoading?: boolean;
  onReloadEngine?: () => void;
  settings?: BridgeSettings;
  toolDetailsEnabled?: boolean;
  toolUpdates?: ToolUpdate[];
  onOpenSettingsTab?: (tab: "paths" | "dependencies" | "about") => void;
  children: ReactNode;
}

export function WindowShell({
  context,
  onSettings,
  onVsView,
  onBatch,
  batchOpen = false,
  onQueue,
  queueCount = 0,
  queueOpen = false,
  queuePaused = false,
  queueRunning = false,
  queueFailed = 0,
  onTracker,
  trackerOpen = false,
  onJobs,
  jobsOpen = false,
  jobsRunning = false,
  onCommands,
  titlebarInert = false,
  engineBanner,
  activity,
  failureBanner,
  engine,
  engineLoading = false,
  onReloadEngine,
  settings,
  toolDetailsEnabled = false,
  toolUpdates,
  onOpenSettingsTab,
  children,
}: WindowShellProps) {
  return (
    <div className="app-window">
      <a className="skip-link" href="#main-content" inert={titlebarInert}>
        Skip to main content
      </a>
      <Titlebar
        context={context}
        onSettings={onSettings}
        onVsView={onVsView}
        onBatch={onBatch}
        batchOpen={batchOpen}
        onQueue={onQueue}
        queueCount={queueCount}
        queueOpen={queueOpen}
        queuePaused={queuePaused}
        queueRunning={queueRunning}
        queueFailed={queueFailed}
        onTracker={onTracker}
        trackerOpen={trackerOpen}
        onJobs={onJobs}
        jobsOpen={jobsOpen}
        jobsRunning={jobsRunning}
        onCommands={onCommands}
        inert={titlebarInert}
        engine={engine}
        engineLoading={engineLoading}
        onReloadEngine={onReloadEngine}
        settings={settings}
        toolDetailsEnabled={toolDetailsEnabled}
        toolUpdates={toolUpdates}
        onOpenSettingsTab={onOpenSettingsTab}
      />
      {engineBanner}
      {activity}
      {failureBanner}
      <div className="winbody">{children}</div>
    </div>
  );
}
