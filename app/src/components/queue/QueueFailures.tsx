import type { Film } from "../../data/types";
import { parseQueueTestSpec, resolveQueueFilm } from "../../lib/queue";
import type { QueueFailure } from "../../lib/queueFailures";
import { filmLabel } from "../../lib/series";
import { Button } from "../Button";

interface QueueFailuresProps {
  failures: QueueFailure[];
  films: Film[];
  busy: boolean;
  /** False with an engine that cannot retry or dismiss. */
  canSettle: boolean;
  onRetry: (failure: QueueFailure) => void;
  onDismiss: (failure: QueueFailure) => void;
  onLog: (failure: QueueFailure) => void;
  onOpenFilm: (filmId: string) => void;
  onReport: (failure: QueueFailure) => void;
}

/** Entries the runner gave up on. The queue skips them until the user decides. */
export function QueueFailures({
  failures,
  films,
  busy,
  canSettle,
  onRetry,
  onDismiss,
  onLog,
  onOpenFilm,
  onReport,
}: QueueFailuresProps) {
  if (!failures.length) return null;
  const blocked = canSettle ? undefined : "Update the engine to use this (film deploy).";
  return (
    <section className="card qfailed" aria-label="Failed jobs">
      <div className="qcardhead">
        <h2>Failed ({failures.length})</h2>
        <span className="note">The queue skips these until you retry them.</span>
      </div>
      <ul className="qlist">
        {failures.map((failure) => {
          const film = resolveQueueFilm(failure.raw, films);
          const title = film ? filmLabel(film) : failure.folder;
          // A failed test says nothing about the video; anything else goes on after a finished one.
          const videoDone = Boolean(film?.videoReady) && !parseQueueTestSpec(failure.raw).spec;
          return (
            <li className="qfail" key={failure.raw}>
              <div className="qmeta">
                {film ? (
                  <button className="qtitle qtitlebtn" type="button" onClick={() => onOpenFilm(film.id)}>
                    {title}
                  </button>
                ) : (
                  <span className="qtitle">{title}</span>
                )}
                <span className={failure.reason ? "qreason" : "qsub"}>{failure.reason ?? "No reason was recorded."}</span>
                <span className="qsub">
                  {failure.label}
                  {failure.at ? ` · ${failure.at.slice(0, 16)}` : ""}
                </span>
              </div>
              <div className="qcontrols">
                {failure.log ? (
                  <Button size="sm" variant="ghost" onClick={() => onLog(failure)}>
                    Show log
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" onClick={() => onReport(failure)}>
                  Report
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || !canSettle}
                  title={blocked}
                  onClick={() => onDismiss(failure)}
                >
                  Dismiss
                </Button>
                <Button size="sm" disabled={busy || !canSettle} title={blocked ?? (videoDone ? "The encoded video is kept. This job goes next." : undefined)} onClick={() => onRetry(failure)}>
                  {videoDone ? "Retry audio + mux" : "Retry"}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
