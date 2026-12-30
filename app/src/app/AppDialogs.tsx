import { ExitDialog } from "../components/ExitDialog";
import { CommandPalette, type CommandPaletteItem } from "../components/CommandPalette";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { JobHistoryDialog } from "../components/JobHistoryDialog";
import { MuxPreflightDialog } from "../components/MuxPreflightDialog";
import { MuxReceiptDialog } from "../components/MuxReceiptDialog";
import { ReportDialog, type ReportJob } from "../components/ReportDialog";
import { SourceCompareDialog } from "../components/SourceCompareDialog";
import { ShortcutsDialog } from "../components/ShortcutsDialog";
import { StorageDialog } from "../components/storage/StorageDialog";
import { TrackerDialog } from "../components/TrackerDialog";
import { UnsavedChangesDialog } from "../components/UnsavedChangesDialog";
import type { Film } from "../data/types";
import type { EngineStatus } from "../lib/engine";
import { jobCancelDialog } from "../lib/jobCancel";
import type { JobHistoryEntry } from "../lib/jobHistory";
import { joinPath, type RuntimePlatform } from "../lib/platform";
import type { BridgeSettings } from "../lib/settings";
import { LogDialog } from "../screens/LogDialog";
import { SettingsDialog } from "../screens/SettingsDialog";
import type { StopTarget } from "./types";
import type { DialogActions, DialogState } from "./useAppDialogs";
import type { JobLogsController } from "./useJobLogs";
import type { LeaveGuardController } from "./useLeaveGuard";
import type { MuxPreflightController } from "./useMuxPreflight";
import type { NavigationController } from "./useNavigation";
import type { SourceCompareController } from "./useSourceCompare";
import type { TrayExitController } from "./useTrayExit";

function ffms2Plugin(toolsDir: string, platform: RuntimePlatform): string {
  return platform === "windows"
    ? joinPath(toolsDir, "vsplugins", "ffms2", "ffms2.dll")
    : joinPath(toolsDir, "vsplugins", "libffms2.so");
}

interface StopDialogProps {
  target: StopTarget;
  onConfirm: () => void;
  onClose: () => void;
}

function StopDialog({ target, onConfirm, onClose }: StopDialogProps) {
  const { title, description, confirmLabel, cancelLabel } = jobCancelDialog(target, target.kind);
  return (
    <ConfirmDialog
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      cancelLabel={cancelLabel}
      danger
      onConfirm={onConfirm}
      onClose={onClose}
    />
  );
}

interface AppDialogsProps {
  /** The engine has `film cleanup`. */
  cleanupSupported: boolean;
  onStorageChanged: () => void;
  /**
   * False while no film is loaded. The mux dialogs are not shown then.
   */
  withFilm: boolean;
  dialogs: DialogState;
  dialog: DialogActions;
  settings: { paths: BridgeSettings; platform: RuntimePlatform };
  engine: EngineStatus;
  engineLoading: boolean;
  onReloadEngine: () => void;
  onSaveSettings: (next: BridgeSettings) => void;
  onTestNotification: () => void;
  updateBlockedReason: string | undefined;
  toolsLockedReason: string | undefined;
  films: Film[];
  /** The film list is complete, so the tracker can flag missing folders. */
  foldersKnown: boolean;
  sourceCompareSupported: boolean;
  sourceCompare: SourceCompareController;
  onConfirmStop: () => void;
  trayExit: TrayExitController;
  mux: MuxPreflightController;
  leave: LeaveGuardController;
  canSaveEditor: boolean;
  history: JobHistoryEntry[];
  logs: JobLogsController;
  navigation: NavigationController;
  commandItems: CommandPaletteItem[];
  /** Failed jobs, the newest first. */
  reportJobs: ReportJob[];
}

/** Every dialog of the app. Later ones open on top of earlier ones. */
export function AppDialogs({
  cleanupSupported,
  onStorageChanged,
  withFilm,
  dialogs,
  dialog,
  settings: { paths, platform },
  engine,
  engineLoading,
  onReloadEngine,
  onSaveSettings,
  onTestNotification,
  updateBlockedReason,
  toolsLockedReason,
  films,
  foldersKnown,
  sourceCompareSupported,
  sourceCompare,
  onConfirmStop,
  trayExit,
  mux,
  leave,
  canSaveEditor,
  history,
  logs,
  navigation,
  commandItems,
  reportJobs,
}: AppDialogsProps) {
  const { log } = dialogs;
  return (
    <>
      {dialogs.settings ? (
        <SettingsDialog
          settings={paths}
          engine={engine}
          platform={platform}
          engineBusy={engineLoading}
          initialTab={dialogs.settings}
          updateBlockedReason={updateBlockedReason}
          toolsLockedReason={toolsLockedReason}
          onReloadEngine={onReloadEngine}
          onClose={() => dialog.close("settings")}
          onSave={onSaveSettings}
          onTestNotification={onTestNotification}
          onReport={() => dialog.openReport()}
          onOpenStorage={() => {
            dialog.close("settings");
            dialog.open("storage");
          }}
        />
      ) : null}
      {dialogs.sourceCompare && sourceCompareSupported ? (
        <SourceCompareDialog
          toolsDir={paths.toolsDir}
          python={paths.python}
          ffms2Plugin={ffms2Plugin(paths.toolsDir, platform)}
          initialDraft={sourceCompare.draft}
          onStarted={sourceCompare.handleStarted}
          onClose={() => dialog.close("sourceCompare")}
        />
      ) : null}
      {dialogs.stop ? (
        <StopDialog
          target={dialogs.stop}
          onConfirm={onConfirmStop}
          onClose={() => dialog.close("stop")}
        />
      ) : null}
      {trayExit.exitJobs ? (
        <ExitDialog
          jobs={trayExit.exitJobs}
          films={films}
          comparing={trayExit.comparing}
          working={trayExit.working}
          onKeep={trayExit.keepJobsAndExit}
          onStop={() => void trayExit.stopJobsAndExit()}
          onClose={trayExit.cancelExit}
        />
      ) : null}
      {log ? (
        <LogDialog
          key={`${log.path}-${log.live ? "live" : "full"}`}
          title={log.title}
          path={log.path}
          live={log.live}
          startedAt={log.startedAt}
          onClose={() => dialog.close("log")}
        />
      ) : null}
      {withFilm && mux.preflight ? (
        <MuxPreflightDialog
          mode={mux.preflight.mode}
          resume={mux.preflight.resume}
          noMux={mux.preflight.noMux}
          film={mux.preflight.film}
          check={mux.preflight.check}
          diskFree={mux.preflight.diskFree}
          loading={mux.preflight.loading}
          error={mux.preflight.error}
          onChangeIds={() => {
            const { id } = mux.preflight!.film;
            mux.cancelPreflight();
            navigation.openFilmTab(id, "mux");
          }}
          onConfirm={mux.confirmPreflight}
          onCancel={mux.cancelPreflight}
        />
      ) : null}
      {withFilm && mux.receipt ? (
        <MuxReceiptDialog
          mode={mux.receipt.mode}
          film={mux.receipt.film}
          onClose={mux.closeReceipt}
        />
      ) : null}
      {leave.request ? (
        <UnsavedChangesDialog
          label={leave.request.label}
          canSave={canSaveEditor}
          saving={leave.saving}
          closing={leave.request.closing}
          onSave={() => void leave.saveAndLeave()}
          onDiscard={leave.discardAndLeave}
          onCancel={leave.cancel}
        />
      ) : null}
      {dialogs.storage ? (
        <StorageDialog
          films={films}
          python={paths.python}
          filmPy={paths.filmPy}
          cleanup={cleanupSupported}
          onChanged={onStorageChanged}
          onClose={() => dialog.close("storage")}
        />
      ) : null}
      {dialogs.tracker ? (
        <TrackerDialog
          workDir={paths.workDir}
          films={films}
          foldersKnown={foldersKnown}
          onOpenRelease={(filmId) => {
            dialog.close("tracker");
            navigation.openFilmTab(filmId, "final");
          }}
          onClose={() => dialog.close("tracker")}
        />
      ) : null}
      {dialogs.jobs ? (
        <JobHistoryDialog
          entries={history}
          onOpenLog={logs.showHistoryLog}
          onOpenFilm={navigation.openHistoryFilm}
          onClose={() => dialog.close("jobs")}
        />
      ) : null}
      {dialogs.report ? (
        <ReportDialog
          jobs={reportJobs}
          initialJob={dialogs.report.job}
          films={films}
          engine={engine}
          settings={paths}
          onClose={() => dialog.close("report")}
        />
      ) : null}
      {dialogs.shortcuts ? <ShortcutsDialog onClose={() => dialog.close("shortcuts")} /> : null}
      {dialogs.commands ? (
        <CommandPalette items={commandItems} onClose={() => dialog.close("commands")} />
      ) : null}
    </>
  );
}
