import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityStrip } from "./app/ActivityStrip";
import { EngineBanner, FailureBanners } from "./app/AppBanners";
import { AppDialogs } from "./app/AppDialogs";
import { busyState } from "./app/busyState";
import { buildCommandItems } from "./app/commandItems";
import { failureRecovery } from "./app/failureRecovery";
import { FilmWorkspace } from "./app/FilmWorkspace";
import { NoFilmState } from "./app/NoFilmState";
import { queueView } from "./app/queueView";
import type { RunningAction } from "./app/types";
import { useAppDialogs } from "./app/useAppDialogs";
import { sendTestNotification, useAppSettings } from "./app/useAppSettings";
import { useAppShortcuts, useReturnFocus } from "./app/useAppShortcuts";
import { useFilmActions } from "./app/useFilmActions";
import { useFilmCompare } from "./app/useFilmCompare";
import { useFilmLibrary } from "./app/useFilmLibrary";
import { useJobControl } from "./app/useJobControl";
import { useJobHistory, useSettleJobHistory } from "./app/useJobHistory";
import { useJobLogs } from "./app/useJobLogs";
import { useJobRunner, useJobSlots, type ActionResult } from "./app/useJobRunner";
import { useLeaveGuard } from "./app/useLeaveGuard";
import { useMuxPreflight } from "./app/useMuxPreflight";
import { BatchPage } from "./app/BatchPage";
import { useNavigation, useNotificationClicks } from "./app/useNavigation";
import { NewFilmDialogs } from "./app/NewFilmDialogs";
import { useFilmCreation, useStartCreation } from "./app/useNewFilm";
import { useQueueController } from "./app/useQueueController";
import { useQueueDone } from "./app/useQueueDone";
import { useQueueFailures } from "./app/useQueueFailures";
import { useQueueSpace } from "./app/useQueueSpace";
import { useSidebarModel } from "./app/useSidebarModel";
import { useSourceCompare } from "./app/useSourceCompare";
import { useTrayExit } from "./app/useTrayExit";
import { useEngineUpdate, useSetupInfo } from "./app/useSetup";
import { loadToolPathOverrides, saveToolPathOverrides } from "./lib/toolPaths";
import type { SetupResult } from "./lib/setup";
import { useVsviewLoad } from "./app/useVsviewLoad";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Sidebar } from "./components/Sidebar";
import { useToast } from "./components/Toast";
import { WindowShell } from "./components/WindowShell";
import { REPOSITORY_URL } from "./lib/appInfo";
import { IS_DESKTOP, type EngineJob } from "./lib/bridge";
import { TABS } from "./data/fixtures";
import type { Film } from "./data/types";
import { supportsCleanup } from "./lib/engineFeatures";
import { useEditorMeta } from "./lib/editorGuard";
import { ENGINE_LEGACY_WARNING } from "./lib/engine";
import { nextStep } from "./lib/filmStage";
import { useAnyModalOpen } from "./lib/modalStack";
import { openExternal } from "./lib/openExternal";
import { queueJobId, reportJobs } from "./lib/reportJobs";
import type { ReportJob } from "./components/ReportDialog";
import { getPlatformCapabilities } from "./lib/platform";
import type { BridgeSettings } from "./lib/settings";
import { filmLabel } from "./lib/series";
import { useActiveSubtitleSync } from "./lib/subtitleSyncSession";
import { useSlowpicsCapture } from "./lib/useSlowpicsCapture";
import { useToolUpdates } from "./lib/useToolUpdates";
import { useSettledFilms, useShallowStable } from "./lib/useStable";
import { QueueScreen } from "./screens/QueueScreen";

const NO_FEATURES: readonly string[] = [];

/** A job that a new film would have to wait for with an older engine. */
const busyWithJobs = (jobs: EngineJob[], action: RunningAction | null) => action !== null || jobs.length > 0;

const NO_JOBS: ReportJob[] = [];

function App() {
  const { pushToast } = useToast();
  const editorMeta = useEditorMeta();
  const anyModalOpen = useAnyModalOpen();
  const activeSyncs = useActiveSubtitleSync();
  const { dialogs, actions: dialog } = useAppDialogs();
  const settings = useAppSettings();
  const { paths } = settings;
  const sourceCompareSupported = getPlatformCapabilities(settings.platform).sourceCompare;
  const slots = useJobSlots();
  const { runningAction, failedAction } = slots;
  const [compareRuns, setCompareRuns] = useState(false);
  const vsviewLoad = useVsviewLoad([runningAction, compareRuns]);
  const openVsView = vsviewLoad.open;
  const sourceCompare = useSourceCompare({
    openVsView,
    vsview: paths.vsview,
    supported: sourceCompareSupported,
    dialog,
    pushToast,
  });
  const history = useJobHistory();

  const workspaceEnabled = IS_DESKTOP && settings.ready && settings.configured;
  const { workspace, films, selectedFilm, selectedFilmId, setSelectedFilmId } = useFilmLibrary({
    enabled: workspaceEnabled,
    paths,
    runningAction,
  });
  const refreshWorkspace = workspace.refresh;
  const setup = useSetupInfo({ ready: IS_DESKTOP && settings.ready, toolsDir: paths.toolsDir });
  const engineReady = !IS_DESKTOP || workspace.engine.ready;
  /** Also false while its files are replaced. */
  const engineUsable = engineReady && !setup.updating;
  const features = useMemo(() => new Set(workspace.engine.info?.features), [workspace.engine.info]);
  const createBesideJobs = features.has("suggest_names");
  const createBlocked = !engineUsable || (busyWithJobs(workspace.jobs, runningAction) && !createBesideJobs);
  const busy = useShallowStable(busyState({
    desktop: IS_DESKTOP,
    engineReady,
    engineUpdating: setup.updating,
    runningAction,
    running: slots.running,
    jobs: workspace.jobs,
    selectedFilm,
  }));
  useSettleJobHistory({
    history,
    ready: IS_DESKTOP && settings.ready && !workspace.loading,
    jobs: workspace.jobs,
    runningActionId: runningAction?.id,
  });
  useSlowpicsCapture({
    enabled: workspaceEnabled,
    films,
    paths,
    editorDirty: Boolean(editorMeta?.dirty),
    refreshWorkspace,
    pushToast,
  });

  const leave = useLeaveGuard();
  const { guard } = leave;
  const navigation = useNavigation({
    films,
    selectedFilm,
    selectedFilmId,
    setSelectedFilmId,
    queueOpen: dialogs.queue,
    batchOpen: dialogs.batch,
    dialog,
    guard,
    pushToast,
  });
  useNotificationClicks(dialog, guard, setSelectedFilmId);
  const trayExit = useTrayExit({
    paths,
    jobs: workspace.jobs,
    sourceCompareTask: sourceCompare.task,
    requestLeave: leave.setRequest,
    pushToast,
  });

  const mux = useMuxPreflight(paths, selectedFilm);
  const creation = useFilmCreation({
    films,
    vsview: paths.vsview,
    openFilm: navigation.selectFilm,
    pushToast,
    openVsView,
  });
  const { settle: settleNewFilm } = creation;
  const handleActionSettled = useCallback(
    (action: RunningAction, result: ActionResult) => {
      settleNewFilm(action, result);
    },
    [settleNewFilm],
  );
  const { openFilmTab } = navigation;
  const openRelease = useCallback((filmId: string) => openFilmTab(filmId, "final"), [openFilmTab]);
  const { startAction, testLogs } = useJobRunner({
    slots,
    busy,
    engineReady,
    createBesideJobs: createBesideJobs && !setup.updating,
    selectedFilm,
    paths,
    history,
    dialog,
    pushToast,
    refreshWorkspace,
    openRelease,
    onSettled: handleActionSettled,
  });
  const filmCompare = useFilmCompare({
    slots,
    engineReady: engineUsable,
    selectedFilm,
    filmBusy: busy.filmBusy,
    paths,
    history,
    dialog,
    pushToast,
    refreshWorkspace,
  });
  const compareTask = filmCompare.task;
  useEffect(() => setCompareRuns(compareTask !== null), [compareTask]);
  const control = useJobControl({
    activeJob: runningAction,
    selectedFilm,
    jobs: workspace.jobs,
    suspendedKnown: settings.platform === "windows",
    stopTarget: dialogs.stop,
    cancelledIds: slots.cancelledIds,
    dialog,
    pushToast,
    refreshWorkspace,
    refreshJobs: workspace.refreshJobs,
  });
  const logs = useJobLogs({
    runningAction,
    selectedFilm,
    testLogs,
    dialog,
    pushToast,
  });

  const queue = useMemo(
    () =>
      queueView({
        queue: workspace.queue,
        jobs: workspace.jobs,
        filmPy: paths.filmPy,
        films,
        selectedFilm,
      }),
    [films, paths.filmPy, selectedFilm, workspace.jobs, workspace.queue],
  );
  const workspaceQueue = useShallowStable({
    count: queue.count,
    paused: queue.paused,
    running: Boolean(queue.runner),
    selectedPosition: queue.selectedPosition,
  });
  useQueueDone({ queue: workspace.queue, films, notifications: paths.notifications, pushToast, openFilmTab });
  const queueSpace = useQueueSpace(dialogs.queue, workspace.queue?.txt, paths, features.has("queue_space"));
  const failures = useQueueFailures({ queue: workspace.queue, films, features, paths, pushToast });
  const queueControl = useQueueController({
    view: queue,
    queue: workspace.queue,
    jobs: workspace.jobs,
    loading: workspace.loading || !setup.settled,
    engineReady: engineUsable,
    features,
    films,
    selectedFilm,
    paths,
    requestPreflight: mux.requestPreflight,
    pushToast,
    refreshWorkspace,
    startRequests: creation.queueStartRequests,
    onStartRequestTaken: creation.takeQueueStartRequests,
    filling: creation.creation !== null && creation.creation.items === null && creation.creation.after !== "nothing",
  });
  const startCreation = useStartCreation({
    controller: creation,
    films,
    workDir: paths.workDir,
    engineReady: engineUsable,
    features,
    startAction,
  });
  const settledFilms = useSettledFilms(films);
  const actions = useFilmActions({
    film: selectedFilm,
    films: settledFilms,
    paths,
    startAction,
    startCompare: filmCompare.start,
    requestPreflight: mux.requestPreflight,
    closeReencode: navigation.closeReencode,
    pushToast,
    openVsView,
    refreshWorkspace,
  });

  const newFilm = useCallback(() => {
    if (!engineReady) {
      pushToast(ENGINE_LEGACY_WARNING);
      return;
    }
    if (setup.updating || createBlocked) {
      pushToast(busy.blockedReason ?? "Wait for the current job to finish.");
      return;
    }
    // The page below stays as it is; showing the new film asks about unsaved edits.
    dialog.openNewFilm();
  }, [busy.blockedReason, createBlocked, dialog, engineReady, pushToast, setup.updating]);
  const openSettings = useCallback(() => dialog.openSettings("paths"), [dialog]);
  const openAbout = useCallback(() => {
    dialog.openSettings("about");
    dialog.close("queue");
  }, [dialog]);
  const openSettingsTab = useCallback(
    (tab: "paths" | "dependencies" | "about") => {
      dialog.openSettings(tab);
      dialog.close("queue");
      dialog.close("tracker");
      dialog.close("jobs");
    },
    [dialog],
  );
  const saveSettings = (next: BridgeSettings) => {
    settings.save(next);
    dialog.close("settings");
    pushToast("Settings saved.");
  };

  const searchInputRef = useRef<HTMLInputElement>(null);
  const newFilmButtonRef = useRef<HTMLButtonElement>(null);
  const openCommands = useCallback(() => dialog.open("commands"), [dialog]);
  const openStorage = useCallback(() => dialog.open("storage"), [dialog]);
  const { processOf, isPaused } = control;
  const isFilmPaused = useCallback(
    (film: Film) => {
      const process = film.jobPhase ? processOf(film) : null;
      return process !== null && isPaused(process.pid);
    },
    [isPaused, processOf],
  );
  const rateKnown = features.has("rate_set");
  const { sidebar, step, stageOf, places } = useSidebarModel({
    films,
    queueTxt: workspace.queue?.txt,
    failures,
    failedAction,
    rateKnown,
    isFilmPaused,
    selectedFilmId: selectedFilm?.id,
    selectFilm: navigation.selectFilm,
  });
  const stage = useShallowStable(selectedFilm ? stageOf(selectedFilm) : null);
  const next = useShallowStable(
    selectedFilm ? nextStep(selectedFilm, { place: places.get(selectedFilm.id), rateKnown }) : null,
  );
  const { selectTab } = navigation;
  const openTab = useCallback((index: number) => selectTab(TABS[index].key), [selectTab]);
  const showShortcuts = useCallback(() => dialog.open("shortcuts"), [dialog]);
  useAppShortcuts({
    searchInputRef,
    openCommands,
    newFilm,
    toggleBatch: navigation.toggleBatch,
    stepFilm: step,
    openTab,
    showShortcuts,
    openQueue: navigation.openQueue,
    openSettings,
    pushToast,
  });
  useReturnFocus(dialogs.newFilm, () => newFilmButtonRef.current);
  useReturnFocus(dialogs.settings !== null, () =>
    document.querySelector<HTMLButtonElement>('.tbicon[aria-label="Settings"]'),
  );

  const updateBlockedReason = busy.globalBusy
    ? "Wait for the running job to finish before installing an update."
    : editorMeta?.dirty
      ? "Save or discard the current editor changes before installing an update."
      : !IS_DESKTOP
        ? "Updates can be installed only in the desktop app."
        : undefined;
  const toggleTracker = useCallback(() => dialog.toggle("tracker"), [dialog]);
  const toggleJobs = useCallback(() => dialog.toggle("jobs"), [dialog]);

  const commandItems = buildCommandItems(
    {
      film: selectedFilm,
      next,
      films,
      filmBusy: busy.filmBusy,
      editorDirty: Boolean(editorMeta?.dirty),
      engineReady,
      runningAction,
      historyCount: history.entries.length,
      queueCount: queue.count,
      desktop: IS_DESKTOP,
      pathsReady: settings.ready,
      sourceCompareSupported,
    },
    {
      newFilm,
      selectTab: navigation.selectTab,
      selectFilm: navigation.selectFilm,
      runMux: actions.runMux,
      runAudio: actions.runAudio,
      openFolder: actions.openFolder,
      openVsView: actions.openVideoScript,
      showActiveJobLog: logs.showActiveJobLog,
      openJobs: () => dialog.open("jobs"),
      openQueue: navigation.openQueue,
      openBatch: () => navigation.openBatch(),
      openTracker: () => dialog.open("tracker"),
      openStorage,
      openSourceCompare: sourceCompare.open,
      openSettings,
      openShortcuts: showShortcuts,
      openAbout,
      openRepository: () => void openExternal(REPOSITORY_URL),
      reportProblem: () => dialog.openReport(),
    },
  );

  const recovery = failedAction
    ? failureRecovery(
        failedAction,
        { selectedFilm, films, filmBusy: busy.filmBusy, engineReady },
        {
          runFinal: actions.runFinal,
          runAudio: actions.runAudio,
          runMux: actions.runMux,
          selectTab: navigation.selectTab,
          openFilm: navigation.openHistoryFilm,
        },
      )
    : null;

  const modalOpen =
    dialogs.newFilm ||
    dialogs.sourceCompare ||
    dialogs.settings !== null ||
    dialogs.stop !== null ||
    trayExit.exitJobs !== null ||
    dialogs.log !== null ||
    leave.request !== null ||
    Boolean(mux.preflight) ||
    dialogs.tracker ||
    dialogs.storage ||
    dialogs.jobs ||
    dialogs.commands ||
    dialogs.shortcuts ||
    anyModalOpen;
  const reloadWorkspace = useCallback(() => void refreshWorkspace(), [refreshWorkspace]);
  const { working, pause, resume, start } = queueControl;
  const queueBar = useShallowStable({
    busy: working || !engineUsable,
    pause,
    resume,
    start,
    open: navigation.openQueue,
    onScreen: dialogs.queue,
  });
  /** One film goes through its own check; several are checked together in Batch. */
  const addToQueue = (filmIds: string[]) => {
    if (filmIds.length === 1) queueControl.addFilm(filmIds[0]);
    else navigation.openBatch(filmIds, "encodes");
  };
  const desktopReady = IS_DESKTOP && settings.ready;
  useEngineUpdate({
    setup,
    configured: settings.configured,
    toolsDir: paths.toolsDir,
    // Not "engine ready": an old or broken engine is the one that needs this.
    idle: !workspace.loading && !busy.jobsRunning && !working && compareTask === null && activeSyncs.length === 0,
    engineVersion: workspace.engine.info?.version,
    refreshWorkspace,
    pushToast,
  });
  const storeSettings = settings.save;
  const finishSetup = useCallback(
    (result: SetupResult) => {
      saveToolPathOverrides({ ...loadToolPathOverrides(), ...result.overrides });
      storeSettings({ ...paths, ...result.paths });
      pushToast("enKode is ready. Press Create film to start.");
    },
    [paths, pushToast, storeSettings],
  );
  const toolUpdates = useToolUpdates(paths, settings.platform, desktopReady && settings.configured);

  const shell = {
    onSettings: openSettings,
    onTracker: desktopReady ? toggleTracker : undefined,
    trackerOpen: dialogs.tracker,
    onJobs: toggleJobs,
    jobsOpen: dialogs.jobs,
    jobsRunning: busy.jobsRunning,
    onCommands: openCommands,
    titlebarInert: modalOpen,
    engineBanner: IS_DESKTOP ? (
      <EngineBanner
        issues={workspace.engine.issues}
        loading={workspace.loading}
        onReload={reloadWorkspace}
      />
    ) : null,
    activity: (
      <ActivityStrip
        activeJob={runningAction}
        creating={slots.creating}
        filmCompareTask={compareTask}
        sourceCompare={sourceCompare}
        vsview={vsviewLoad.opening}
        films={films}
        jobs={workspace.jobs}
        queue={queue}
        queueControl={queueBar}
        control={control}
        logs={logs}
        onOpenFilm={navigation.selectFilm}
        onOpenSync={(filmId) => navigation.openFilmTab(filmId, "subtitles")}
      />
    ),
    failureBanner: (
      <FailureBanners
        sourceCompare={sourceCompare}
        failed={failedAction}
        recovery={recovery}
        onShowLog={logs.showFailedLog}
        onDismiss={() => slots.setFailedAction(null)}
        onReport={() => dialog.openReport(failedAction?.id)}
      />
    ),
    engine: workspace.engine,
    engineLoading: workspace.refreshing,
    onReloadEngine: reloadWorkspace,
    settings: paths,
    toolDetailsEnabled: desktopReady,
    toolUpdates,
    onOpenSettingsTab: openSettingsTab,
  };

  const problemJobs = useMemo(
    () => (dialogs.report ? reportJobs(failedAction, failures, history.entries, films) : NO_JOBS),
    [dialogs.report, failedAction, failures, films, history.entries],
  );
  const appDialogs = (
    <ErrorBoundary what="This window" floating onClose={dialog.closeDialogs}>
    <NewFilmDialogs
      open={dialogs.newFilm}
      onNewFilm={newFilm}
      dialog={dialog}
      controller={creation}
      creating={slots.creating}
      films={films}
      features={features}
      paths={paths}
      groups={workspace.engine.info?.groups}
      onSubmit={startCreation}
      onOpenBatch={navigation.openBatch}
      onOpenFilm={navigation.selectFilm}
    />
    <AppDialogs
      cleanupSupported={engineReady && supportsCleanup(features)}
      onStorageChanged={reloadWorkspace}
      withFilm={selectedFilm !== undefined}
      dialogs={dialogs}
      dialog={dialog}
      settings={settings}
      engine={workspace.engine}
      engineLoading={workspace.loading}
      onReloadEngine={reloadWorkspace}
      onSaveSettings={saveSettings}
      onTestNotification={() =>
        void sendTestNotification(paths.notifications, selectedFilm, pushToast)
      }
      updateBlockedReason={updateBlockedReason}
      toolsLockedReason={busy.globalBusy ? "Wait for the running job to finish." : undefined}
      films={films}
      foldersKnown={!workspace.loading && !workspace.error}
      sourceCompareSupported={sourceCompareSupported}
      sourceCompare={sourceCompare}
      onConfirmStop={control.confirmStop}
      trayExit={trayExit}
      mux={mux}
      leave={leave}
      canSaveEditor={Boolean(editorMeta?.canSave)}
      history={history.entries}
      logs={logs}
      navigation={navigation}
      commandItems={commandItems}
      reportJobs={problemJobs}
    />
    </ErrorBoundary>
  );

  if (!selectedFilm || !navigation.activeTab) {
    return (
      <WindowShell context="enKode" {...shell}>
        <div className="bridge-state" id="main-content" tabIndex={-1}>
          <NoFilmState
            loading={IS_DESKTOP && (workspace.loading || !settings.ready)}
            configured={settings.configured}
            setupFolder={setup.info?.bundled ? setup.info.suggested : undefined}
            onSetupDone={finishSetup}
            error={IS_DESKTOP ? workspace.error : null}
            createDisabled={createBlocked}
            createBlockedReason={busy.blockedReason}
            onOpenSettings={() => openSettingsTab("paths")}
            onRetry={reloadWorkspace}
            onNewFilm={newFilm}
          />
        </div>
        {appDialogs}
      </WindowShell>
    );
  }

  const context = dialogs.sourceCompare
    ? "Compare sources"
    : dialogs.newFilm
      ? "Create film"
      : dialogs.queue
        ? "Queue"
        : dialogs.batch
          ? "Batch"
        : `${filmLabel(selectedFilm)}${selectedFilm.year ? ` (${selectedFilm.year})` : ""}`;

  return (
    <WindowShell
      context={context}
      {...shell}
      onVsView={actions.openVideoScript}
      onBatch={navigation.toggleBatch}
      batchOpen={dialogs.batch}
      onQueue={navigation.toggleQueue}
      queueCount={queue.count}
      queueOpen={dialogs.queue}
      queuePaused={queue.paused}
      queueRunning={Boolean(queue.runner)}
      queueFailed={failures.length}
    >
      <Sidebar
        model={sidebar}
        broken={workspace.broken}
        notice={workspace.notice}
        onRetry={reloadWorkspace}
        onOpenFolder={actions.openFolderAt}
        workDir={paths.workDir}
        selectedFilmId={selectedFilm.id}
        onNewFilm={newFilm}
        onCompareSources={desktopReady && sourceCompareSupported ? sourceCompare.open : undefined}
        onStorage={desktopReady ? openStorage : undefined}
        onOpenBatch={navigation.openBatch}
        newFilmDisabled={createBlocked}
        newFilmReason={createBlocked ? busy.blockedReason : undefined}
        newFilmButtonRef={newFilmButtonRef}
        searchInputRef={searchInputRef}
        dirtyFilmId={editorMeta?.dirty ? selectedFilm.id : undefined}
        inert={modalOpen}
      />
      <main className="main" id="main-content" tabIndex={-1} inert={modalOpen}>
        <ErrorBoundary
          what="This page"
          resetKey={`${dialogs.queue}|${dialogs.batch}|${selectedFilm.id}|${navigation.activeTab}`}
        >
        {dialogs.queue ? (
          <section className="screen on" data-screen="queue" key="queue">
            <QueueScreen
              queue={workspace.queue}
              films={films}
              workDir={paths.workDir}
              busy={queueControl.working}
              engineReady={engineUsable}
              runnerActive={Boolean(queue.runner)}
              failures={failures}
              space={queueSpace}
              canSettleFailures={queueControl.canSettleFailures}
              stageOf={stageOf}
              onAdd={addToQueue}
              onRemove={queueControl.remove}
              onMove={queueControl.move}
              onPause={queueControl.pause}
              onResume={queueControl.resume}
              onStart={queueControl.start}
              onRetry={queueControl.retry}
              onDismiss={queueControl.dismiss}
              onShowFailureLog={logs.showQueueFailureLog}
              onReport={(failure) => dialog.openReport(queueJobId(failure))}
              onOpenFilm={navigation.selectFilm}
            />
          </section>
        ) : dialogs.batch ? (
          <section className="screen on" data-screen="batch" key="batch">
            <BatchPage
              request={navigation.batchRequest}
              films={films}
              queue={workspace.queue}
              paths={paths}
              engineReady={engineUsable}
              engineFeatures={features}
              startQueue={queueControl.ensureRunning}
              onOpenFilm={navigation.selectFilm}
              pushToast={pushToast}
              refreshWorkspace={refreshWorkspace}
            />
          </section>
        ) : (
          <FilmWorkspace
            film={selectedFilm}
            films={settledFilms}
            engineFeatures={workspace.engine.info?.features ?? NO_FEATURES}
            groups={workspace.engine.info?.groups}
            activeTab={navigation.activeTab}
            editorDirty={Boolean(editorMeta?.dirty)}
            busy={busy}
            runningAction={runningAction}
            compareRunning={compareTask !== null}
            paths={paths}
            navigation={navigation}
            actions={actions}
            control={control}
            logs={logs}
            stage={stage!}
            next={next}
            queue={workspaceQueue}
            queueControl={queueControl}
            onUpdateCompare={filmCompare.updateScript}
            onRefreshWorkspace={refreshWorkspace}
          />
        )}
        </ErrorBoundary>
      </main>
      {appDialogs}
    </WindowShell>
  );
}

export default App;
