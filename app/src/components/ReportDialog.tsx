import { useEffect, useId, useMemo, useState } from "react";
import packageJson from "../../package.json";
import type { Film } from "../data/types";
import { readActionLog, systemInfo } from "../lib/bridge";
import { errorText } from "../lib/errors";
import type { EngineStatus } from "../lib/engine";
import { rateText } from "../lib/filmSettings";
import { openExternal } from "../lib/openExternal";
import { buildReport, issueUrl, LOG_LINES, sanitize, type Privacy, type ReportSubject, type SystemInfo } from "../lib/problemReport";
import type { BridgeSettings } from "../lib/settings";
import { loadToolVersions } from "../lib/toolPaths";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Modal } from "./Modal";

export interface ReportJob extends ReportSubject {
  id: string;
  /** "Encode, 14:05"; never leaves the PC as it is. */
  title: string;
  filmId?: string;
}

interface ReportDialogProps {
  /** Failed jobs, the newest first. */
  jobs: ReportJob[];
  /** The job the report was opened from. */
  initialJob: string | null;
  films: Film[];
  engine: EngineStatus;
  settings: BridgeSettings;
  onClose: () => void;
}

const fileStem = (path: string) => (path.split(/[\\/]/).pop() ?? path).replace(/\.\w{2,4}$/, "");
const parentName = (path: string) => path.split(/[\\/]/).slice(-2, -1)[0] ?? "";

function filmFacts(film: Film | undefined): string[] {
  if (!film) return [];
  const { width, height, fps } = film.sourceInfo ?? {};
  return [
    `Film: ${[film.codec, film.tier, rateText(film), film.videoConfig?.preset].filter(Boolean).join(", ")}`,
    width ? `Source: ${[`${width}x${height}`, fps && `${fps} fps`].filter(Boolean).join(", ")}` : "",
    film.nextKey ? `Next step: ${film.nextKey}` : "",
  ].filter(Boolean);
}

/** Collects what is needed to find a problem. Nothing is sent: the user reads it, copies it, and posts it. */
export function ReportDialog({ jobs, initialJob, films, engine, settings, onClose }: ReportDialogProps) {
  const titleId = useId();
  const [description, setDescription] = useState("");
  const [jobId, setJobId] = useState(initialJob ?? jobs[0]?.id ?? "");
  const [hideNames, setHideNames] = useState(true);
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [log, setLog] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const job = jobs.find((item) => item.id === jobId) ?? null;

  useEffect(() => {
    systemInfo().then(setSystem, (caught: unknown) => setFailed(errorText(caught)));
  }, []);
  const logPath = job?.logPath;
  useEffect(() => {
    setLog("");
    if (!logPath) return;
    let cancelled = false;
    readActionLog(logPath, LOG_LINES * 3).then(
      (text) => {
        if (!cancelled) setLog(text ?? "");
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [logPath]);

  const report = useMemo(() => {
    // Without the user name there is nothing to hide it with.
    if (!system) return null;
    const privacy: Privacy = {
      home: system.home,
      user: system.user,
      host: system.host,
      workDir: settings.workDir,
      toolsDir: settings.toolsDir,
      secrets: [settings.tmdbApiKey, settings.tvdbApiKey],
      groups: Object.keys(engine.info?.groups ?? {}),
      films: films.map((film) => [
        film.id,
        film.release ?? "",
        film.title,
        film.containerTitle ?? "",
        ...(film.sourcePath ? [fileStem(film.sourcePath), parentName(film.sourcePath)] : []),
      ]),
      hideNames,
    };
    const film = films.find((item) => item.id === job?.filmId);
    const versions = Object.entries(loadToolVersions()).map(([name, version]) => `${name} ${version}`);
    const text = buildReport(
      {
        description,
        subject: job,
        log,
        app: packageJson.version,
        engine: [engine.info?.version, engine.info?.commit].filter(Boolean).join(" ") || "unknown",
        engineIssues: engine.issues,
        system,
        film: filmFacts(film),
        tools: versions.length ? [`Tools: ${versions.join(", ")}`] : [],
      },
      privacy,
    );
    const said = description.trim().split("\n")[0] || job?.reason || job?.label || "Problem";
    return { text, title: buildTitle(said, privacy) };
  }, [description, engine, films, hideNames, job, log, settings, system]);

  const copy = async (): Promise<boolean> => {
    if (!report) return false;
    try {
      await navigator.clipboard.writeText(report.text);
      setMessage("Copied.");
      return true;
    } catch {
      setMessage("The clipboard refused the text. Select it below and copy it with Ctrl+C.");
      return false;
    }
  };
  const openIssue = async () => {
    if (!report) return;
    const copied = await copy();
    if (copied) setMessage("Copied. GitHub opens in your browser; nothing is posted until you press Create there.");
    await openExternal(issueUrl(report.title, report.text)).catch((caught: unknown) => setMessage(errorText(caught)));
  };

  return (
    <Modal labelledBy={titleId} onClose={onClose} className="report-modal">
      <div className="mhead">
        <h2 id={titleId}>Report a problem</h2>
        <button className="x" type="button" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        <div className="field">
          <label htmlFor="report-text">What happened, and what did you expect?</label>
          <textarea id="report-text" className="inp" rows={3} value={description} onChange={(event) => setDescription(event.target.value)} />
        </div>
        <div className="reportrow">
          <div className="field">
            <label htmlFor="report-job">Job</label>
            <select id="report-job" className="inp" value={jobId} onChange={(event) => setJobId(event.target.value)}>
              <option value="">No job</option>
              {jobs.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </select>
          </div>
          <label className="reportcheck">
            <input type="checkbox" checked={hideNames} onChange={(event) => setHideNames(event.target.checked)} />
            Hide film and file names
          </label>
        </div>
        <p className="note">
          Your user name, folders, API keys and release groups are always taken out. Read the text below before you post it: this is all
          of it, and nothing is sent by enKode.
        </p>
        <pre className="reporttext" tabIndex={0} aria-label="Report text">
          {failed ? `The report could not be made: ${failed}` : (report?.text ?? "Collecting…")}
        </pre>
        <div className="reportactions">
          <span className="note" role="status">
            {message}
          </span>
          <Button disabled={!report} onClick={() => void copy()}>
            Copy report
          </Button>
          <Button variant="primary" disabled={!report} onClick={() => void openIssue()}>
            Copy and open GitHub
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function buildTitle(said: string, privacy: Privacy): string {
  const text = sanitize(said, privacy);
  return text.length > 90 ? `${text.slice(0, 89)}…` : text;
}