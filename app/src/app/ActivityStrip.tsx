import { memo, useMemo, type ReactNode } from "react";
import { ActivitySegment, PauseButton } from "../components/ActivitySegment";
import { Button } from "../components/Button";
import type { MenuItem } from "../components/Menu";
import type { Film } from "../data/types";
import type { EngineJob } from "../lib/bridge";
import { cx } from "../lib/cx";
import { canCancelJob } from "../lib/jobCancel";
import { filmLabel } from "../lib/series";
import { stopSubtitleSync, useActiveSubtitleSync } from "../lib/subtitleSyncSession";
import { activityJobs, type ActivityJob } from "./activityJobs";
import type { QueueView } from "./queueView";
import type { RunningAction } from "./types";
import type { JobControlController } from "./useJobControl";
import type { JobLogsController } from "./useJobLogs";
import type { VsviewOpening } from "./useVsviewLoad";
import type { SourceCompareController } from "./useSourceCompare";

export interface QueueBarControl {
  /** Queue commands cannot be given now. */
  busy: boolean;
  pause: () => void;
  resume: () => void;
  start: () => void;
  open: () => void;
  /** The queue page is on screen, so its button is not needed. */
  onScreen: boolean;
}

interface ActivityStripProps {
  activeJob: RunningAction | null;
  creating: RunningAction | null;
  filmCompareTask: RunningAction | null;
  sourceCompare: SourceCompareController;
  vsview: VsviewOpening | null;
  films: Film[];
  jobs: EngineJob[];
  queue: QueueView;
  queueControl: QueueBarControl;
  control: JobControlController;
  logs: JobLogsController;
  onOpenFilm: (filmId: string) => void;
  /** Open the Subtitles tab of the film whose check runs. */
  onOpenSync: (filmId: string) => void;
}

/** The film a script belongs to, or the name of the file. */
function openedName(path: string, films: readonly Film[]): string {
  const at = path.toLowerCase();
  const film = films.find((item) => item.path && at.startsWith(`${item.path.replace(/\\/g, "/").toLowerCase()}/`));
  return film ? filmLabel(film) : (path.split("/").pop() ?? path);
}

/** The one place that says what runs. 36 px high, and only there while something does. */
export const ActivityStrip = memo(function ActivityStrip({
  activeJob,
  creating,
  filmCompareTask,
  sourceCompare,
  vsview,
  films,
  jobs,
  queue,
  queueControl,
  control,
  logs,
  onOpenFilm,
  onOpenSync,
}: ActivityStripProps) {
  const { processOf } = control;
  const syncTasks = useActiveSubtitleSync();
  const running = useMemo(
    () => activityJobs({ own: [activeJob, filmCompareTask, creating], films, jobs, processOf }),
    [activeJob, creating, filmCompareTask, films, jobs, processOf],
  );
  const { task } = sourceCompare;

  const queueMenu: MenuItem[] = queue.paused
    ? queue.count
      ? [{ label: "Resume queue", disabled: queueControl.busy, onSelect: queueControl.resume }]
      : []
    : queue.runner
      ? [{ label: "Pause queue after this job", disabled: queueControl.busy, onSelect: queueControl.pause }]
      : [];

  const segments: ReactNode[] = running.map((job, index) => (
    <JobSegment
      key={job.key}
      job={job}
      compact={index > 0}
      queue={queue}
      queueMenu={index === 0 ? queueMenu : []}
      queueControl={queueControl}
      control={control}
      logs={logs}
      onOpenFilm={onOpenFilm}
    />
  ));
  if (task) {
    const settling = task.canceling || task.opening;
    segments.push(
      <ActivitySegment
        key="source-compare"
        region="Compare sources status"
        action="Comparing"
        title={task.title}
        logPath={task.logPath}
        startedAt={task.startedAt}
        phase={task.canceling ? "Cancelling…" : task.opening ? "Opening VSView…" : undefined}
        compact={segments.length > 0}
        menu={
          settling
            ? []
            : [
                { label: "Show log", onSelect: sourceCompare.showLog },
                { label: "Edit and run again", onSelect: sourceCompare.editActive },
                { label: "Cancel comparison", danger: true, onSelect: sourceCompare.cancel },
              ]
        }
      />,
    );
  }
  if (vsview) {
    const { load } = vsview;
    segments.push(
      <ActivitySegment
        key="vsview"
        region="VSView status"
        action="Opening VSView"
        title={load ? openedName(load.path, films) : ""}
        percent={load?.percent ?? null}
        step={load?.percent != null && load.file > 1 ? `video ${load.file}` : null}
        phase={!load ? "starting" : load.file ? "almost ready" : "loading"}
        compact={segments.length > 0}
        menu={[]}
      />,
    );
  }
  for (const task of syncTasks) {
    const stop = () => void stopSubtitleSync(task.filmId);
    segments.push(
      <ActivitySegment
        key={`sync-${task.filmId}`}
        region="Subtitle sync status"
        action="Checking subtitles"
        title={task.filmTitle}
        onOpenTitle={() => onOpenSync(task.filmId)}
        startedAt={task.startedAt}
        phase={task.canceling ? "Stopping…" : "Listening to the film"}
        compact={segments.length > 0}
        menu={task.canceling ? [] : [{ label: "Stop subtitle check", danger: true, onSelect: stop }]}
      >
        {task.canceling ? null : (
          <Button size="sm" variant="danger" onClick={stop}>
            Stop
          </Button>
        )}
      </ActivitySegment>,
    );
  }
  // Without a running job the queue is worth a line only when jobs wait in it.
  if (!running.length && queue.count) {
    const waiting = `${queue.count} ${queue.count === 1 ? "job" : "jobs"} waiting`;
    segments.unshift(
      <ActivitySegment
        key="queue"
        region="Queue status"
        action={queue.paused ? "Queue paused" : queue.runner ? "Queue running" : "Queue stopped"}
        title={queue.nextFilm ? `${waiting}, next: ${filmLabel(queue.nextFilm)}` : waiting}
        idle
        menu={!queue.paused && queue.runner ? queueMenu : []}
      >
        {queue.paused ? (
          <Button size="sm" disabled={queueControl.busy} onClick={queueControl.resume}>
            Resume queue
          </Button>
        ) : queue.runner ? null : (
          <Button size="sm" disabled={queueControl.busy} onClick={queueControl.start}>
            Start queue
          </Button>
        )}
        {queueControl.onScreen ? null : (
          <Button size="sm" variant="ghost" onClick={queueControl.open}>
            Open queue
          </Button>
        )}
      </ActivitySegment>,
    );
  }

  return (
    <div className={cx("activity", segments.length > 0 && "open")}>
      <div className="activityrow">{segments}</div>
    </div>
  );
});

interface JobSegmentProps {
  job: ActivityJob;
  compact: boolean;
  queue: QueueView;
  queueMenu: MenuItem[];
  queueControl: QueueBarControl;
  control: JobControlController;
  logs: JobLogsController;
  onOpenFilm: (filmId: string) => void;
}

function JobSegment({ job, compact, queue, queueMenu, queueControl, control, logs, onOpenFilm }: JobSegmentProps) {
  const { film, own, process } = job;
  const controllable = process !== null && (own === null || canCancelJob(own.kind));
  const paused = process !== null && control.isPaused(process.pid);
  const pauseBusy = process !== null && control.pauseBusyPid === process.pid;
  const togglePause = () => {
    if (process) void control.setPaused(process, `${job.action} ${job.title}`, !paused);
  };
  const showLog = own
    ? () => logs.showActionLog(own)
    : film?.jobPhase === "encode"
      ? () => logs.showFilmEncodeLog(film)
      : undefined;
  const cancel = () => {
    if (!process) return;
    control.requestStop({
      filmId: film?.id ?? own?.filmId ?? job.title,
      filmTitle: job.title,
      label: own?.label ?? job.action,
      pid: process.pid,
      processStart: process.processStart,
      actionId: own?.id,
      kind: own?.kind ?? (film?.jobPhase === "encode" || film?.jobPhase === "test" ? film.jobPhase : "final"),
    });
  };
  const inQueue = film !== null && queue.activeFilm?.id === film.id;

  return (
    <ActivitySegment
      region="Active job"
      action={job.action}
      title={job.title}
      onOpenTitle={film ? () => onOpenFilm(film.id) : undefined}
      percent={job.percent}
      step={job.step}
      speed={job.fps}
      secondsLeft={job.secondsLeft}
      logPath={own?.logPath}
      startedAt={own?.startedAt}
      paused={paused}
      compact={compact}
      place={inQueue && queue.activeIndex ? `queue ${queue.activeIndex} of ${queue.count}` : undefined}
      menu={[
        ...(compact && controllable ? [{ label: paused ? "Resume" : "Pause", onSelect: togglePause }] : []),
        ...(compact && showLog ? [{ label: "Show log", onSelect: showLog }] : []),
        ...queueMenu,
        ...(controllable ? [{ label: "Cancel job", danger: true, onSelect: cancel }] : []),
      ]}
    >
      {compact ? null : (
        <>
          {controllable ? <PauseButton paused={paused} busy={pauseBusy} onToggle={togglePause} /> : null}
          {queue.count && !queueControl.onScreen ? (
            <Button size="sm" variant="ghost" onClick={queueControl.open}>
              Open queue
            </Button>
          ) : null}
          {showLog ? (
            <Button size="sm" variant="ghost" onClick={showLog}>
              Show log
            </Button>
          ) : null}
        </>
      )}
    </ActivitySegment>
  );
}
