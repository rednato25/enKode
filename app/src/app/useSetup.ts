import { useEffect, useRef, useState } from "react";
import { IS_DESKTOP, readActionExit, setupInfo, startSetup, type SetupInfo } from "../lib/bridge";
import { errorText } from "../lib/errors";
import { wait } from "./helpers";

interface SetupOptions {
  ready: boolean;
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
 * The first setup, and one version for app and engine: an installation made by
 * the setup gets the engine of a new app as soon as nothing runs. An engine
 * from Git is left alone; the user is told once.
 */
export function useSetup({ ready, configured, toolsDir, idle, engineVersion, refreshWorkspace, pushToast }: SetupOptions) {
  const [info, setInfo] = useState<SetupInfo | null>(null);
  const tried = useRef(false);

  useEffect(() => {
    if (!IS_DESKTOP || !ready) return;
    let cancelled = false;
    setupInfo(toolsDir).then(
      (next) => {
        if (!cancelled) setInfo(next);
      },
      (caught: unknown) => console.error("Setup information failed", caught),
    );
    return () => {
      cancelled = true;
    };
  }, [ready, toolsDir]);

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
        setInfo((current) => (current ? { ...current, installed: bundled } : current));
        pushToast(`The engine is now ${bundled}, like the app.`);
        await refreshWorkspace();
      } catch (caught) {
        pushToast(`The engine could not be updated to ${bundled}: ${errorText(caught)}`);
      }
    })();
  }, [configured, engineVersion, idle, info, pushToast, refreshWorkspace, toolsDir]);

  return info;
}