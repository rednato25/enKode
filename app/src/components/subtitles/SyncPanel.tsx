import { useState } from "react";
import type { Film } from "../../data/types";
import { runFilmJson } from "../../lib/bridge";
import { errorText } from "../../lib/errors";
import {
  measuredBy,
  needsLook,
  syncBriefArgs,
  syncCheckArgs,
  syncFixArgs,
  type SyncFix,
  type SyncReport,
} from "../../lib/subtitleSync";
import { Button } from "../Button";
import { Pill } from "../Pill";

export interface SyncTools {
  python: string;
  filmPy: string;
}

interface Kept {
  report: SyncReport;
  chosen: ReadonlySet<number>;
}

/** The last check of each film, so another tab does not lose it. */
const kept = new Map<string, Kept>();

export const resetSyncReports = () => kept.clear();

export type SubtitleSync = ReturnType<typeof useSubtitleSync>;

/** Runs the check, the repair and the task for the AI. */
export function useSubtitleSync(film: Film, tools: SyncTools | undefined) {
  const [state, setState] = useState<Kept | null>(() => kept.get(film.id) ?? null);
  const [working, setWorking] = useState<"check" | "fix" | "brief" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [disc, setDisc] = useState(false);

  const show = (next: Kept) => {
    kept.set(film.id, next);
    setState(next);
  };
  const load = async (path: string, { python, filmPy }: SyncTools) => {
    const report = await runFilmJson<SyncReport>(python, filmPy, syncCheckArgs(path, disc));
    show({ report, chosen: new Set(report.tracks.filter(needsLook).map((track) => track.index)) });
  };
  const run = async (kind: "check" | "fix" | "brief", work: (path: string, use: SyncTools) => Promise<void>) => {
    if (!film.path || !tools || working) return;
    setWorking(kind);
    setError(null);
    setNotes([]);
    try {
      await work(film.path, tools);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setWorking(null);
    }
  };

  return {
    supported: Boolean(tools),
    report: state?.report ?? null,
    chosen: state?.chosen ?? new Set<number>(),
    working,
    error,
    notes,
    disc,
    setDisc,
    toggle: (index: number) => {
      if (!state) return;
      const chosen = new Set(state.chosen);
      if (!chosen.delete(index)) chosen.add(index);
      show({ ...state, chosen });
    },
    check: () => run("check", load),
    fix: (indexes: number[]) =>
      run("fix", async (path, use) => {
        const done = await runFilmJson<SyncFix[]>(use.python, use.filmPy, syncFixArgs(path, indexes));
        const names = new Map(state?.report.tracks.map((track) => [track.index, track.name]));
        await load(path, use);
        setNotes(done.map((item) => `${names.get(item.index) ?? item.index}: ${item.text}`));
      }),
    brief: (indexes: number[]) =>
      run("brief", async (path, use) => {
        const { text } = await runFilmJson<{ text: string }>(use.python, use.filmPy, syncBriefArgs(path, indexes));
        await navigator.clipboard.writeText(text);
        setNotes(["Copied. Give it to your AI, then check again: enKode measures the result and tells whether words changed."]);
      }),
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
  const { report, chosen, working, error, notes, disc } = sync;
  if (!report && !working && !error) return null;
  const look = report?.tracks.filter(needsLook) ?? [];
  const inTime = (report?.tracks.length ?? 0) - look.length;
  const picked = look.filter((track) => chosen.has(track.index));
  const fixable = picked.filter((track) => track.fixable);
  const forAi = picked.filter((track) => !["few", "unreadable"].includes(track.state));
  const disabled = Boolean(locked) || working !== null;
  return (
    <section className="card syncpanel" aria-label="Subtitle sync">
      <div className="synchead">
        <p role="status">
          {working === "check"
            ? disc
              ? "Reading the disc's subtitles and the sound. The first time this takes minutes…"
              : "Listening to the film and comparing the files…"
            : working === "fix"
              ? "Repairing and measuring again…"
              : report
                ? `${inTime ? `${files(inTime)} in time. ` : ""}${measuredBy(report)}`
                : ""}
        </p>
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
            <li key={track.index}>
              <label>
                <input type="checkbox" checked={chosen.has(track.index)} disabled={disabled} onChange={() => sync.toggle(track.index)} />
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
