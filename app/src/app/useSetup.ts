import { useEffect, useRef, useState } from "react";
import { IS_DESKTOP, readActionExit, setupInfo, startSetup, type SetupInfo } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { wait } from "./helpers";

export type SetupController = ReturnType<typeof useSetupInfo>;

/**
 * What the setup installed, and whether its engine is being replaced. Read
 * before anything that starts film.py: no job may start in between.
 */
export function useSetupInfo({ ready, toolsDir }: { ready: boolean; toolsDir: string }) {
  const [info, setInfo] = useState<SetupInfo | null>(null);
  const [answered, setAnswered] = useState(!IS_DESKTOP);
  const [updating, setUpdating] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!IS_DESKTOP || !ready) return;
    let cancelled = false;
    setupInfo(toolsDir)
      .then(
        (next) => {
          if (!cancelled) setInfo(next);
        },
        (caught: unknown) => console.error("Setup information failed", caught),
      )
      .finally(() => {
        if (!cancelled) setAnswered(true);
      });
    return () => {
      cancelled = true;
    };
  }, [ready, toolsDir]);

  /** The engine of the setup is older or newer than the app, and is replaced as soon as nothing runs. */
  const outdated = Boolean(info?.bundled && info.installed && info.installed !== info.bundled && !failed);
  return {
    info,
    setInfo,
    updating,
    setUpdating,
    setFailed,
    /** A queue left from the last time waits for this, or it would start on the engine being replaced. */
    settled: answered && !outdated,
  };
}

interface EngineUpdateOptions {
  setup: SetupController;
  configured: boolean;
  toolsDir: string;
  /** No job runs, so the engine can be replaced. */
  idle: boolean;
  /** The version of the engine in use; undefined while unknown or older than 0.9.8. */
  engineVersion: string | null | undefined;
  refreshWorkspace: () => Promise<void>;
  pushToast: (message: string) => void;
}

/**
 * One version for app and engine: an installation made by the setup gets the
 * engine of a new app as soon as nothing runs. An engine from Git is left
 * alone; the user is told once.
 */
export function useEngineUpdate({ setup, configured, toolsDir, idle, engineVersion, refreshWorkspace, pushToast }: EngineUpdateOptions) {
  const { info, setInfo, setUpdating, setFailed } = setup;
  const tried = useRef(false);

  useEffect(() => {
    if (!info?.bundled || !configured || !idle || tried.current) return;
    if (!info.installed) {
      if (engineVersion && engineVersion !== info.bundled) {
        tried.current = true;
        pushToast(`The app is ${info.bundled}, the engine ${engineVersion}. Update the engine with git pull.`);
      }
      return;
    }
    if (info.installed === info.bundled) return;
    tried.current = true;
    const { bundled } = info;
    setUpdating(true);
    void (async () => {
      try {
        const base = toolsDir.replace(/[\\/]+$/, "").replace(/[\\/][^\\/]*$/, "");
        const run = await startSetup({ base, group: "", dee: "", engineOnly: true });
        let exit: string | null = null;
        while (exit === null) {
          await wait(300);
          exit = await readActionExit(run.exitPath);
        }
        if (exit.trim() !== "0") throw new Error(`code ${exit.trim()}, see ${run.logPath}`);
        // The new engine is read before jobs may start again.
        await refreshWorkspace();
        setInfo((current) => (current ? { ...current, installed: bundled } : current));
        pushToast(`The engine is now ${bundled}, like the app.`);
      } catch (caught) {
        setFailed(true);
        pushToast(`The engine could not be updated to ${bundled}: ${errorText(caught)}`);
      } finally {
        setUpdating(false);
      }
    })();
  }, [configured, engineVersion, idle, info, pushToast, refreshWorkspace, setFailed, setInfo, setUpdating, toolsDir]);
}
