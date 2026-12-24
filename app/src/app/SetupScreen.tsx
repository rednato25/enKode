import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Button } from "../components/Button";
import { Field } from "../components/Field";
import { LogTail } from "../components/LogTail";
import { ProgressBar } from "../components/ProgressBar";
import { readActionExit, readActionLog, readSetupPaths, startSetup, stopJob, type ActionStart } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { actionProgress, normalizeActionLog } from "../lib/logText";
import { joinPath } from "../lib/platform";
import { settingsFromSetup, type SetupResult } from "../lib/setup";

interface SetupScreenProps {
  /** The folder offered at first. */
  suggested: string;
  onDone: (result: SetupResult) => void;
  /** For someone who has the tools already. */
  onManual: () => void;
}

const LOG_LINES = 9;

/** First start on Windows: one folder, one button, and everything enKode needs is downloaded into it. */
export function SetupScreen({ suggested, onDone, onManual }: SetupScreenProps) {
  const [base, setBase] = useState(suggested);
  const [group, setGroup] = useState("");
  const [dee, setDee] = useState("");
  const [run, setRun] = useState<ActionStart | null>(null);
  const [log, setLog] = useState("");
  const [error, setError] = useState<string | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const stopped = useRef(false);

  useEffect(() => {
    if (!run) return;
    let over = false;
    let timer: number | undefined;
    const poll = async () => {
      const [text, exit] = await Promise.all([
        readActionLog(run.logPath, 200).catch(() => null),
        readActionExit(run.exitPath).catch(() => null),
      ]);
      if (over) return;
      if (text) setLog(text);
      if (exit === null) {
        timer = window.setTimeout(() => void poll(), 700);
        return;
      }
      setRun(null);
      if (exit.trim() === "0") {
        try {
          done.current(settingsFromSetup(await readSetupPaths(base)));
        } catch (caught) {
          setError(errorText(caught));
        }
        return;
      }
      const last = [...(text ?? "").matchAll(/^ERROR: (.+)$/gm)].pop()?.[1];
      setError(stopped.current ? "Stopped. Start again to go on from here." : (last ?? `The setup ended with code ${exit.trim()}.`));
    };
    void poll();
    return () => {
      over = true;
      window.clearTimeout(timer);
    };
  }, [base, run]);

  const pick = async (current: string, set: (value: string) => void, add = "") => {
    try {
      const picked = await open({ directory: true, multiple: false, defaultPath: current || undefined });
      if (typeof picked === "string") set(add && !picked.toLowerCase().endsWith(add.toLowerCase()) ? joinPath(picked, add) : picked);
    } catch (caught) {
      setError(errorText(caught, "Could not open the folder picker."));
    }
  };
  const start = async () => {
    setError(null);
    setLog("");
    stopped.current = false;
    try {
      setRun(await startSetup({ base: base.trim(), group: group.trim(), dee: dee.trim(), engineOnly: false }));
    } catch (caught) {
      setError(errorText(caught));
    }
  };

  const groupWrong = group.trim() !== "" && !/^\w+$/.test(group.trim());
  const lines = normalizeActionLog(log)
    .split("\n")
    .filter((line) => line.trim() && !line.startsWith("Setup ["))
    .slice(-LOG_LINES);
  const progress = actionProgress(log);

  return (
    <section className="card setupcard" aria-labelledby="setup-title">
      <h2 id="setup-title">Set up enKode</h2>
      <p className="note">
        Everything goes in one folder: Python with VapourSynth and VSView, the encoders and the audio and HDR tools. It downloads
        about 1 GB, uses about 2 GB, and needs no administrator.
      </p>
      <div className="form">
        <Field label="Folder" htmlFor="setup-base" className="span2">
          <div className="setuppick">
            <input id="setup-base" className="inp" value={base} disabled={run !== null} spellCheck={false} onChange={(event) => setBase(event.target.value)} />
            <Button disabled={run !== null} onClick={() => void pick(base, setBase, "enKode")}>
              Browse
            </Button>
          </div>
          <div className="note">Films go in its “work” folder, so choose a disk with room for them.</div>
        </Field>
        <Field label="Release group (optional)" htmlFor="setup-group">
          <input
            id="setup-group"
            className="inp"
            value={group}
            disabled={run !== null}
            aria-invalid={groupWrong}
            placeholder="NoGroup"
            spellCheck={false}
            onChange={(event) => setGroup(event.target.value)}
          />
          <div className={groupWrong ? "form-error" : "note"}>{groupWrong ? "Only letters, digits and _." : "The end of your release names."}</div>
        </Field>
        <Field label="DEE folder (optional)" htmlFor="setup-dee">
          <div className="setuppick">
            <input id="setup-dee" className="inp" value={dee} disabled={run !== null} spellCheck={false} onChange={(event) => setDee(event.target.value)} />
            <Button disabled={run !== null} onClick={() => void pick(dee, setDee)}>
              Browse
            </Button>
          </div>
          <div className="note">Your own copy, for DD+ and AAC. Without it there is FLAC and Copy.</div>
        </Field>
      </div>
      {error ? (
        <div className="video-error" role="alert">
          {error}
        </div>
      ) : null}
      {run || lines.length ? (
        <>
          <ProgressBar value={run ? (progress?.percent ?? null) : (progress?.percent ?? 0)} label="Setup progress" live={run !== null} />
          {lines.length ? <LogTail lines={lines.map((text) => ({ text }))} /> : null}
        </>
      ) : null}
      <div className="setupactions">
        <Button variant="ghost" disabled={run !== null} onClick={onManual}>
          I have the tools already
        </Button>
        {run ? (
          <Button
            onClick={() => {
              stopped.current = true;
              void stopJob(run.pid, run.startedAt).catch((caught: unknown) => setError(errorText(caught)));
            }}
          >
            Stop
          </Button>
        ) : null}
        <Button variant="primary" disabled={run !== null || !base.trim() || groupWrong} onClick={() => void start()}>
          {run ? "Setting up…" : error ? "Try again" : "Set up enKode"}
        </Button>
      </div>
    </section>
  );
}