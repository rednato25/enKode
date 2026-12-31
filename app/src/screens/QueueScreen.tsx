import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { Icon } from "../components/Icon";
import { Pill } from "../components/Pill";
import { QueueActivity } from "../components/queue/QueueActivity";
import { QueueAdd } from "../components/queue/QueueAdd";
import { QueueFailures } from "../components/queue/QueueFailures";
import { QueueRow, type QueueRowView } from "../components/queue/QueueRow";
import type { Film } from "../data/types";
import type { QueueInfo } from "../lib/bridge";
import { formatEstimate } from "../lib/encodeEstimate";
import { phaseText, testStep, type FilmStage } from "../lib/filmStage";
import { joinPath } from "../lib/platform";
import {
  formatQueueTestSpec,
  parseQueueItems,
  parseQueueTestSpec,
  QUEUE_MUX_LABEL,
  QUEUED_ENCODE_PIPELINE,
  queueControlPlan,
  resolveQueueFilm,
} from "../lib/queue";
import { encodeProgress, estimateQueue } from "../lib/queueEstimate";
import type { QueueFailure } from "../lib/queueFailures";
import { queueSpaceText, type QueueSpace } from "../lib/queueSpace";
import { filmLabel } from "../lib/series";
import { formatClock, formatKbps } from "../lib/units";
import { moved, useRowDrag } from "../lib/useRowDrag";

interface QueueScreenProps {
  queue: QueueInfo | null;
  films: Film[];
  workDir: string;
  /** A queue command runs. */
  busy: boolean;
  engineReady: boolean;
  runnerActive: boolean;
  failures: QueueFailure[];
  /** Per drive, for the whole queue. */
  space?: QueueSpace[];
  canSettleFailures: boolean;
  stageOf: (film: Film) => FilmStage;
  /** Opens the check that comes before anything is queued. */
  onAdd: (filmIds: string[]) => void;
  onRemove: (index: number) => void;
  onMove: (from: number, to: number) => void;
  onPause: () => void;
  onResume: () => void;
  onStart: () => void;
  onRetry: (failure: QueueFailure) => void;
  onDismiss: (failure: QueueFailure) => void;
  onShowFailureLog: (failure: QueueFailure) => void;
  onReport: (failure: QueueFailure) => void;
  onOpenFilm: (filmId: string) => void;
  /** What the app itself started. */
  history?: ReactNode;
}

function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(interval);
  }, []);
  return now;
}

export function QueueScreen({
  queue,
  films,
  workDir,
  busy,
  engineReady,
  runnerActive,
  failures,
  space = [],
  canSettleFailures,
  stageOf,
  onAdd,
  onRemove,
  onMove,
  onPause,
  onResume,
  onStart,
  onRetry,
  onDismiss,
  onReport,
  onShowFailureLog,
  onOpenFilm,
  history,
}: QueueScreenProps) {
  const now = useMinute();
  const listRef = useRef<HTMLOListElement>(null);
  const [adding, setAdding] = useState(false);
  const headRef = useRef<HTMLDivElement>(null);
  const txt = queue?.txt;
  const paused = Boolean(queue?.paused);
  const items = useMemo(() => parseQueueItems(txt), [txt]);

  // Show the new order at once; the file follows a moment later.
  const [order, setOrder] = useState<{ base: string[]; items: string[] } | null>(null);
  const shown = order && order.base === items ? order.items : items;
  useEffect(() => {
    if (!busy) setOrder(null);
  }, [busy, items]);

  const jobs = useMemo(() => {
    let found = false;
    return shown.map((raw) => {
      const film = resolveQueueFilm(raw, films);
      const { spec: test, mux, error } = parseQueueTestSpec(raw);
      const active = Boolean(
        !found && runnerActive && film?.jobPhase && (film.jobPhase === "test") === Boolean(test),
      );
      if (active) found = true;
      return { raw, film, test, mux, error, active };
    });
  }, [films, runnerActive, shown]);
  const activeIndex = jobs.findIndex((job) => job.active);

  const estimate = useMemo(() => {
    const inFront = activeIndex < 0 ? films.find((film) => film.jobPhase && film.jobPhase !== "queue") : undefined;
    return estimateQueue({
      jobs,
      films,
      log: queue?.logTail,
      waitSeconds: inFront ? (encodeProgress(inFront)?.remainingSeconds ?? null) : 0,
      now,
    });
  }, [activeIndex, films, jobs, now, queue?.logTail]);
  const running = runnerActive && !paused;
  const clock = (at: number) => formatClock(new Date(at), new Date(now));
  const workSeconds = estimate.rows.every((row) => row.seconds !== null)
    ? estimate.rows.reduce((sum, row) => sum + (row.seconds ?? 0), 0)
    : null;

  const plan = queueControlPlan({ count: items.length, busy, engineReady, runnerActive, paused });
  const { kind } = plan.action;
  const controlAction = kind === "resume" ? onResume : kind === "pause" ? onPause : onStart;

  const candidates = useMemo(() => {
    const queued = new Set(jobs.filter((job) => !job.test).map((job) => job.film?.id));
    return films.filter((film) => film.path && !queued.has(film.id) && !film.jobPhase);
  }, [films, jobs]);

  const move = useCallback(
    (from: number, to: number) => {
      if (busy) return;
      setOrder({ base: items, items: moved(items, from, to) });
      onMove(from, to);
    },
    [busy, items, onMove],
  );
  const firstMovable = activeIndex + 1;
  const { drag, gripProps } = useRowDrag({ listRef, firstMovable, onMove: move });

  const rows: QueueRowView[] = jobs.map(({ raw, film, test, mux, error, active }, index) => ({
    raw,
    index,
    title: film ? `${filmLabel(film)}${film.year ? ` (${film.year})` : ""}` : (raw.split("\t")[0].split(/[\\/]/).pop() ?? raw),
    filmId: film?.id ?? null,
    detail: test ? [formatQueueTestSpec(test), active && film ? testStep(film) : null].filter(Boolean).join(" · ") : mux ? QUEUE_MUX_LABEL : film?.encodeRc === "2pass" ? `Encode at ${formatKbps(film.encodeBitrate ?? 0)}` : `Encode at CRF ${film?.encodeCrf ?? "?"}`,
    detailTitle: test?.variants.length ? test.variants.join("; ") : undefined,
    running: active && film ? { label: phaseText(film), percent: encodeProgress(film)?.percent ?? null } : null,
    problem: error ? `${error}. Remove it and queue the tests again.` : film ? null : "This folder is not in the film list.",
    seconds: estimate.rows[index]?.seconds ?? null,
    finish: running && estimate.rows[index]?.finishAt ? clock(estimate.rows[index].finishAt!) : null,
  }));
  // Finish times belong to the old order until the queue has changed.
  const visible = drag ? moved(rows, drag.from, drag.to).map((row) => (row.running ? row : { ...row, finish: null })) : rows;

  const count = items.length;
  const summary = !count
    ? "No jobs are queued."
    : [
        activeIndex >= 0 ? `Job ${activeIndex + 1} of ${count}` : `${count} ${count === 1 ? "job" : "jobs"}`,
        running && estimate.finishAt
          ? `all done about ${clock(estimate.finishAt)}`
          : workSeconds !== null
            ? `about ${formatEstimate(workSeconds)} of work`
            : "no finish time: nothing comparable was finished yet",
      ].join(", ");

  return (
    <div className="queuebody">
      <div className="queuehead">
        <div className="queueheading">
          <div className="queuetitleline">
            <h1 className="queuetitle">Encode queue</h1>
            <Pill tone={plan.tone === "warn" ? "run" : plan.tone}>{plan.label}</Pill>
          </div>
          <div className="queuesummary">{summary}</div>
          {space.map((drive) => (
            <div key={drive.drive} className={drive.short ? "queuesummary queueshort" : "queuesummary"} role={drive.short ? "alert" : undefined}>
              {queueSpaceText(drive, items)}
            </div>
          ))}
        </div>
        <div className="queueactions" ref={headRef}>
          <Button
            icon={<Icon name="plus" size={13} />}
            aria-expanded={adding}
            disabled={!engineReady}
            onClick={() => setAdding((open) => !open)}
          >
            Add films
          </Button>
          <Button
            variant={kind === "pause" || plan.action.disabled ? "default" : "primary"}
            disabled={plan.action.disabled}
            title={plan.action.reason ?? undefined}
            onClick={controlAction}
          >
            {busy ? "Working…" : plan.action.label}
          </Button>
        </div>
      </div>

      {adding ? (
        <QueueAdd
          films={candidates}
          stageOf={stageOf}
          onClose={() => {
            setAdding(false);
            headRef.current?.querySelector("button")?.focus();
          }}
          onAdd={(filmIds) => {
            setAdding(false);
            onAdd(filmIds);
          }}
        />
      ) : null}

      <QueueFailures
        failures={failures}
        films={films}
        busy={busy}
        canSettle={canSettleFailures}
        onRetry={onRetry}
        onDismiss={onDismiss}
        onLog={onShowFailureLog}
        onOpenFilm={onOpenFilm}
        onReport={onReport}
      />

      <section className="card qlistcard">
        {count ? (
          <>
            <div className="qcolumns" aria-hidden="true">
              <span className="qcolfilm">Job</span>
              <span className="qtime">Estimated time</span>
              <span className="qfinish">Finish</span>
            </div>
            <ol className={drag ? "qlist dragging" : "qlist"} ref={listRef}>
              {visible.map((row, position) => (
                <QueueRow
                  key={row.raw}
                  row={row}
                  position={position + 1}
                  busy={busy || !engineReady}
                  canMoveUp={row.index > firstMovable}
                  canMoveDown={row.index >= firstMovable && row.index < count - 1}
                  dragged={drag?.from === row.index}
                  gripProps={gripProps(row.index)}
                  onMove={move}
                  onRemove={onRemove}
                  onOpenFilm={onOpenFilm}
                />
              ))}
            </ol>
            <p className="note qestimatenote">
              The running job is measured. Waiting jobs are estimates from finished encodes and tests with similar settings, with audio and
              mux, and with the light levels of HDR films that are not measured yet.
            </p>
          </>
        ) : (
          <EmptyState
            compact
            icon="info"
            title="The queue is empty"
            description="Add films to encode them one after another. Tests are queued from a film's Tests tab or from Batch."
          />
        )}
      </section>

      <QueueActivity log={queue?.logTail} />
      {history}

      <details className="qdisclosure qhelp">
        <summary>How the queue works</summary>
        <div className="qhelpgrid">
          <div>
            <b>Each film job</b>
            <span>
              {QUEUED_ENCODE_PIPELINE}. If a final MKV exists, the old encode moves to <code>old_&lt;rc&gt;</code>.
            </span>
          </div>
          <div>
            <b>Starting and pausing</b>
            <span>
              Adding a job starts a stopped queue; it waits for any job that already runs. Pause lets the current job
              finish. A paused queue stays paused when you add jobs.
            </span>
          </div>
          <div>
            <b>Without the app</b>
            <span>The queue goes on when enKode is closed.</span>
          </div>
          <div>
            <b>Queue file</b>
            <code className="qpath" title={joinPath(workDir, "queue.txt")}>
              {joinPath(workDir, "queue.txt")}
            </code>
          </div>
        </div>
      </details>
    </div>
  );
}
