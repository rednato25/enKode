import { useEffect, useState } from "react";
import { readActionLog } from "./bridge";
import { actionStatus, type ActionStatus } from "./logText";

/**
 * Polls a live action log and exposes its latest phase or percentage. Reads use
 * the action-log tail so carriage-return progress lines stay visible.
 */
export function useActionStatus(
  logPath: string | null | undefined,
  intervalMs = 1000,
): ActionStatus | null {
  const [status, setStatus] = useState<ActionStatus | null>(null);

  useEffect(() => {
    setStatus(null);
    if (!logPath) return;
    let cancelled = false;

    const load = async () => {
      try {
        const text = await readActionLog(logPath, 500);
        if (cancelled) return;
        setStatus(actionStatus(text ?? ""));
      } catch {
        if (!cancelled) setStatus(null);
      }
    };

    void load();
    const interval = window.setInterval(() => void load(), Math.max(200, intervalMs));
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [intervalMs, logPath]);

  return status;
}
