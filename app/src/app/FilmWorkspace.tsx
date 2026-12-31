import { memo, useCallback } from "react";
import { EmptyState } from "../components/EmptyState";
import { FilmHeader } from "../components/FilmHeader";
import { MovedFinalBanner } from "../components/MovedFinalBanner";
import { Tabs, type TabItem } from "../components/Tabs";
import { TABS } from "../data/fixtures";
import type { Film, TabKey } from "../data/types";
import type { UpdateCompare } from "../lib/compareUpdate";
import { resumesEncodes, supportsAutoTests, supportsQuickCompare, supportsQueueMux, supportsReuseOnly, supportsTestSample } from "../lib/engineFeatures";
import type { FilmStage, NextStep } from "../lib/filmStage";
import type { EngineInfo } from "../lib/bridge";
import type { BridgeSettings } from "../lib/settings";
import { AudioScreen } from "../screens/AudioScreen";
import { EncodeScreen } from "../screens/EncodeScreen";
import { EncodeStartScreen } from "../screens/EncodeStartScreen";
import { FinalScreen } from "../screens/FinalScreen";
import { MuxScreen } from "../screens/MuxScreen";
import { OverviewScreen } from "../screens/OverviewScreen";
import { SubsScreen } from "../screens/SubsScreen";
import { TestsScreen } from "../screens/TestsScreen";
import { VideoScreen } from "../screens/VideoScreen";
import type { BusyState } from "./busyState";
import type { RunningAction } from "./types";
import type { FilmActions } from "./useFilmActions";
import type { JobControlController } from "./useJobControl";
import { filmJobLabel, type JobLogsController } from "./useJobLogs";
import type { NavigationController } from "./useNavigation";
import type { QueueController } from "./useQueueController";

interface FilmWorkspaceProps {
  film: Film;
  films: Film[];
  engineFeatures: readonly string[];
  groups: EngineInfo["groups"];
  activeTab: TabKey;
  editorDirty: boolean;
  busy: BusyState;
  runningAction: RunningAction | null;
  compareRunning: boolean;
  paths: BridgeSettings;
  navigation: NavigationController;
  actions: FilmActions;
  control: JobControlController;
  logs: JobLogsController;
  stage: FilmStage;
  next: NextStep | null;
  queue: { count: number; paused: boolean; running: boolean; selectedPosition: number };
  queueControl: QueueController;
  onUpdateCompare: UpdateCompare;
  onRefreshWorkspace: () => Promise<void>;
}

/** Header, tabs and the active tab of the selected film. */
export const FilmWorkspace = memo(function FilmWorkspace(props: FilmWorkspaceProps) {
  const { film, activeTab, editorDirty, stage, next, navigation, actions } = props;
  const { openQueue, selectTab } = navigation;
  const target = next?.target;
  const onNext = useCallback(() => {
    if (target === "queue") openQueue();
    else if (target) selectTab(target);
  }, [openQueue, selectTab, target]);
  const tabs: TabItem[] = TABS.map((tab) => ({
    ...tab,
    count:
      tab.key === "audio"
        ? film.audioCount
        : tab.key === "subtitles"
          ? film.subtitleCount
          : undefined,
    dirty: tab.key === activeTab && editorDirty,
  }));

  return (
    <section
      className="screen on film-screen"
      data-screen={activeTab}
    >
      <FilmHeader
        film={film}
        stage={stage}
        next={target === activeTab || activeTab === "overview" ? null : next}
        onNext={onNext}
        onFolder={actions.openFolder}
        onRename={props.engineFeatures.includes("rename") ? actions.rename : undefined}
        renameDisabled={props.busy.editBusy}
      />
      <MovedFinalBanner film={film} busy={props.busy.editBusy} onRename={actions.rename} />
      <Tabs tabs={tabs} active={activeTab} onSelect={navigation.selectTab} />
      <div className="screen-scroll" key={`${film.id}-${activeTab}`}>
        <TabContent {...props} />
      </div>
    </section>
  );
});

function TabContent({
  film,
  films,
  engineFeatures,
  groups,
  activeTab,
  busy,
  runningAction,
  compareRunning,
  paths,
  navigation,
  actions,
  control,
  logs,
  queue,
  queueControl,
  onUpdateCompare,
  onRefreshWorkspace,
}: FilmWorkspaceProps) {
  /** What every form needs to lock itself and say why. */
  const locks = { film, busy: busy.editBusy, blockedReason: busy.blockedReason };
  const features = new Set(engineFeatures);
  /** Set while another film is worked on: "Run mux" becomes "Queue mux". */
  const queueMux = busy.canQueue && supportsQueueMux(features) ? queueControl.addMux : undefined;
  /** Tests and Encode both lead to an encode of this film. */
  const encodeProps = {
    films,
    rateKnown: features.has("rate_set"),
    queue: {
      position: queue.selectedPosition || null,
      active: film.jobPhase === "encode",
      count: queue.count,
      running: queue.running,
      paused: queue.paused,
      working: queueControl.working,
    },
    onOpenQueue: navigation.toggleQueue,
  };

  switch (activeTab) {
    case "overview":
      return (
        <OverviewScreen
          film={film}
          queuePosition={queue.selectedPosition || null}
          rateKnown={features.has("rate_set")}
          onOpenTab={navigation.selectTab}
          onOpenQueue={navigation.toggleQueue}
        />
      );

    case "video":
      return (
        <VideoScreen
          key={film.id}
          {...locks}
          compareRunning={compareRunning}
          onSave={actions.saveVideo}
          onRunEdges={actions.runEdges}
          onClearEdges={actions.clearEdges}
          onViewEdges={actions.viewEdges}
          onViewSource={actions.viewSource}
          onPreviewCrop={actions.previewCrop}
          onAnalyzeDeinterlace={actions.analyzeDeinterlace}
          onApplyDeinterlace={actions.applyDeinterlace}
          onAnalyzeDeinterlaceThorough={actions.analyzeDeinterlaceThorough}
        />
      );

    case "audio":
      return (
        <AudioScreen
          key={film.id}
          {...locks}
          jobLog={logs.filmJobLog}
          onSave={actions.saveAudio}
          onAddAudio={actions.addAudio}
          onRunAudio={actions.runAudio}
          onOpenShimLog={logs.showShimLog}
        />
      );

    case "subtitles":
      return (
        <SubsScreen
          key={film.id}
          {...locks}
          syncTools={features.has("subs_check") ? { python: paths.python, filmPy: paths.filmPy } : undefined}
          onSave={actions.saveSubtitles}
          onDiscover={actions.discoverSubtitles}
          onImportSource={actions.importSourceSubtitles}
          onRemux={actions.muxWithPgs}
          onQueueMux={queueMux}
          onRemoveSelected={actions.removeSubtitles}
        />
      );

    case "mux":
      return (
        <MuxScreen
          key={film.id}
          {...locks}
          jobLog={logs.filmJobLog}
          tmdbApiKey={paths.tmdbApiKey}
          tvdbApiKey={paths.tvdbApiKey}
          toolsDir={paths.toolsDir}
          groups={groups}
          onSave={actions.saveMux}
          onMux={actions.runMux}
          onQueueMux={queueMux}
          onWriteIds={() => actions.runFinal("tags")}
          onRefreshWorkspace={onRefreshWorkspace}
        />
      );

    case "tests":
      return (
        <TestsScreen
          key={film.id}
          {...locks}
          {...encodeProps}
          autoSupported={supportsAutoTests(features)}
          sampleSupported={supportsTestSample(features)}
          testLog={logs.testLog}
          onRunTests={actions.runTests}
          onQueueTests={queueControl.addTests}
          onBuildTable={() => actions.runFinal("teste")}
          onOpenVsView={actions.openCompareScript}
          quick={
            supportsQuickCompare(features)
              ? {
                  onRun: actions.runQuickCompare,
                  onQueue: queueControl.addQuickCompare,
                  onOpenVsView: actions.openQuickCompare,
                  onUse: actions.applyQuickSettings,
                  onMakeDefault: actions.makeEncoderDefault,
                }
              : undefined
          }
          onUseCrf={actions.applyCrf}
          onUseSettings={actions.applyTestSettings}
          onStartEncode={() => actions.startEncode({ crf: null, noMux: false })}
          onQueueEncode={() => queueControl.addEncode({ crf: null })}
        />
      );

    case "encode": {
      const ownEncode =
        runningAction?.kind === "encode" && runningAction.filmId === film.id ? runningAction : null;
      const startForm = (
        <EncodeStartScreen
          key={film.id}
          {...locks}
          {...encodeProps}
          reencode={navigation.reencoding && Boolean(film.encode)}
          draft={navigation.encodeDraft}
          onDraft={navigation.changeEncodeDraft}
          onStart={(options) =>
            actions.startEncode({ ...options, force: navigation.reencoding && resumesEncodes(features) })
          }
          onQueue={queueControl.addEncode}
          onOpenTests={() => navigation.selectTab("tests")}
          onOpenVideo={() => navigation.selectTab("video")}
          onBack={navigation.reencoding && film.encode ? navigation.closeReencode : undefined}
        />
      );
      if (!film.encode) {
        return ownEncode ? (
          <EmptyState
            icon="info"
            title="Starting the encode"
            description="The progress appears as soon as the engine has read the source."
          />
        ) : (
          startForm
        );
      }
      if (navigation.reencoding) return startForm;
      const process = film.jobPhase ? control.selectedJob : null;
      const jobLabel = filmJobLabel(film) ?? "encode";
      const { crf } = film.encode.rate;
      return (
        <EncodeScreen
          key={film.id}
          {...locks}
          busy={busy.filmBusy}
          liveLogPath={ownEncode?.logPath}
          paused={control.selectedJobPaused}
          pauseBusy={control.selectedJobPid !== null && control.pauseBusyPid === control.selectedJobPid}
          canResume={resumesEncodes(features)}
          onPause={process ? () => void control.setPaused(process, jobLabel, true) : undefined}
          onResume={process ? () => void control.setPaused(process, jobLabel, false) : undefined}
          onLog={logs.showEncodeLog}
          onStop={control.stopSelectedFilm}
          onReencode={navigation.openReencode}
          onOpenVideo={() => navigation.selectTab("video")}
          onQueueMux={queueMux}
          // With the CRF of the finished video the engine keeps it; another one would encode again.
          onFinish={() => actions.startEncode({ crf: crf === null ? null : String(crf), noMux: false, resume: true, reuseOnly: supportsReuseOnly(features) })}
        />
      );
    }

    case "final":
      return (
        <FinalScreen
          key={film.id}
          {...locks}
          films={films}
          compareRunning={compareRunning}
          paths={paths}
          engineFeatures={engineFeatures}
          onRun={actions.runFinal}
          onUpdateCompare={onUpdateCompare}
          canAlign={features.has("compare_align")}
          onPreviewDeinterlace={actions.previewDeinterlace}
          onOpenTab={navigation.selectTab}
          onDescriptionSaved={actions.descriptionSaved}
          onOpenFilm={(filmId) => navigation.openFilmTab(filmId, "final")}
        />
      );
  }
}
