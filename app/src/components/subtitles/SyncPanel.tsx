import { useMemo } from "react";
import type { Film } from "../../data/types";
import {
  measuredBy,
  needsLook,
  reportForRows,
  syncKey,
  type SyncReport,
} from "../../lib/subtitleSync";
import {
  briefSubtitleSync,
  checkSubtitleSync,
  fixSubtitleSync,
  setSubtitleSyncDisc,
  stopSubtitleSync,
  toggleSubtitleSyncChoice,
  useSubtitleSyncState,
  type SyncTools,
} from "../../lib/subtitleSyncSession";
import { Button } from "../Button";
import { Pill } from "../Pill";

export type { SyncTools } from "../../lib/subtitleSyncSession";

export type SubtitleSync = ReturnType<typeof useSubtitleSync>;

/** Runs the check, the repair and the task for the AI. */
export function useSubtitleSync(film: Film, tools: SyncTools | undefined) {
  const state = useSubtitleSyncState(film.id);
  const { report } = state;
  const { subs } = film;
  // The list may have changed since the check: every action goes to the row the file has now.
  const current = useMemo(() => (report ? reportForRows(report, subs ?? []) : null), [report, subs]);
  return {
    ...state,
    report: current,
    supported: Boolean(tools),
    setDisc: (disc: boolean) => setSubtitleSyncDisc(film.id, disc),
    toggle: (key: string) => toggleSubtitleSyncChoice(film.id, key),
    check: () => checkSubtitleSync(film, tools),
    fix: (indexes: number[]) => fixSubtitleSync(film, tools, indexes),
    brief: (indexes: number[]) => briefSubtitleSync(film, tools, indexes),
    stop: () => stopSubtitleSync(film.id),
  };
}

const files = (count: number) => `${count} file${count === 1 ? "" : "s"}`;

interface SyncPanelProps {
  sync: SubtitleSync;
  /** Why the files cannot be changed now. */
  locked?: string;
  /** Codes the form does not have yet. */
  codes: SyncReport["codes"];
  onUseCodes: () => void;
}

/** One result per file. Files in time are only counted. */
export function SyncPanel({ sync, locked, codes, onUseCodes }: SyncPanelProps) {
  const { report, chosen, working, canceling, error, notice, notes, disc } = sync;
  if (!report && !working && !error && !notice) return null;
  const look = report?.tracks.filter(needsLook) ?? [];
  const inTime = (report?.tracks.length ?? 0) - look.length;
  const picked = look.filter((track) => chosen.has(syncKey(track)));
  const fixable = picked.filter((track) => track.fixable);
  const forAi = picked.filter((track) => !["few", "unreadable"].includes(track.state));
  const disabled = Boolean(locked) || working !== null;
  const status = working === "check"
    ? canceling
      ? "Stopping the check…"
      : disc
        ? "Reading the disc's subtitles and the sound. The first time this takes minutes…"
        : "Listening to the film and comparing the files…"
    : working === "fix"
      ? "Repairing and measuring again…"
      : working === "brief"
        ? "Preparing the copy for your AI…"
        : notice ?? (report ? `${inTime ? `${files(inTime)} in time. ` : ""}${measuredBy(report)}` : "");
  return (
    <section className="card syncpanel" aria-label="Subtitle sync">
      <div className="synchead">
        <div className="syncstatus">
          <p role="status">{status}</p>
          {working === "check" ? (
            <Button
              size="sm"
              variant="danger"
              disabled={canceling}
              title={canceling ? "Stopping the running check." : "Stop the check. The subtitle files are not changed."}
              onClick={() => void sync.stop()}
            >
              {canceling ? "Stopping…" : "Stop"}
            </Button>
          ) : null}
        </div>
        <label className="check" title="The best reference, but the whole source file has to be read once.">
          <input type="checkbox" checked={disc} disabled={working !== null} onChange={(event) => sync.setDisc(event.target.checked)} />
          Use the disc&apos;s subtitles as reference (slower)
        </label>
      </div>
      {error ? (
        <div className="video-error" role="alert">
          {error}
        </div>
      ) : null}
      {look.length ? (
        <ul className="synclist">
          {look.map((track) => (
            <li key={syncKey(track)}>
              <label>
                <input type="checkbox" checked={chosen.has(syncKey(track))} disabled={disabled} onChange={() => sync.toggle(syncKey(track))} />
                <b>{track.name}</b>
              </label>
              <span className="syncresult">
                <span data-tone={track.state === "ok" ? "ok" : "run"}>{track.summary}</span>
                {track.issues.map((issue) => (
                  <span key={issue.key}>{issue.text}</span>
                ))}
                {track.text?.changed ? (
                  <span data-tone="bad" title={`Before: ${track.text.before.join(" / ")}\nNow: ${track.text.after.join(" / ")}`}>
                    Words changed in {track.text.changed} {track.text.changed === 1 ? "line" : "lines"}
                  </span>
                ) : null}
              </span>
              {track.fixable ? <Pill tone="ok">Can be repaired</Pill> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {notes.map((note) => (
        <p className="dhint" key={note}>
          {note}
        </p>
      ))}
      {(sync.report?.forced ?? []).map((track) => (
        <p key={track.track} className="dhint">
          Source track {track.track} ({track.lang}) has {track.lines} forced lines among its {track.of}. The release needs them as a
          forced track of their own.
        </p>
      ))}
      {codes.length ? (
        <div className="synccodes">
          <span>
            {codes.length === 1 ? "One language code does" : `${codes.length} language codes do`} not fit the name:{" "}
            {codes.map((code) => `${code.lang || "none"} → ${code.better}`).join(", ")}
          </span>
          <Button size="sm" disabled={disabled} onClick={onUseCodes}>
            Correct {codes.length === 1 ? "it" : "them"}
          </Button>
        </div>
      ) : null}
      {look.length ? (
        <div className="syncactions">
          {fixable.length ? (
          <Button size="sm" variant="primary" disabled={disabled} title={locked ?? "The original stays in subs\\_orig_timing."} onClick={() => void sync.fix(fixable.map((track) => track.index))}>
            Repair {files(fixable.length)}
          </Button>
          ) : null}
          <Button size="sm" disabled={disabled || !forAi.length} title={locked ?? "Files, measurements and rules, for the AI you use."} onClick={() => void sync.brief(forAi.map((track) => track.index))}>
            Copy for AI ({forAi.length})
          </Button>
        </div>
      ) : null}
    </section>
  );
}
