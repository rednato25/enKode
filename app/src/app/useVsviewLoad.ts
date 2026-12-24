import { useCallback, useEffect, useRef, useState } from "react";
import { IS_DESKTOP, openVsView, readVsviewLoad, type VsviewLoad } from "../lib/bridge";

const POLL_MS = 700;
/** VSView writes its log within a few seconds; without one there is nothing to show. */
const START_MS = 30_000;
/** A command that opened VSView itself is noticed up to a second or two after it ended. */
const HEAD_START_MS = 6000;
/** A load that says nothing for this long was closed or hangs. */
const SILENT_MS = 120_000;

export interface VsviewOpening {
  /** What VSView has reported; null while it starts. */
  load: VsviewLoad | null;
}

export interface VsviewController {
  opening: VsviewOpening | null;
  /** Open a script and show how far it is. */
  open: (vsview: string, script: string) => Promise<void>;
}

/**
 * The wait between a click and the picture: VSView starts and
 * indexes videos it has not seen. `tasks`: running commands, or null; some of
 * them end by opening VSView.
 */
export function useVsviewLoad(tasks: readonly unknown[]): VsviewController {
  const [since, setSince] = useState<number | null>(null);
  const [opening, setOpening] = useState<VsviewOpening | null>(null);
  const announced = useRef(false);

  const start = useCallback((show: boolean) => {
    if (!IS_DESKTOP) return;
    announced.current = show;
    setOpening(show ? { load: null } : null);
    setSince(Date.now() - (show ? 0 : HEAD_START_MS));
  }, []);
  const stop = useCallback(() => {
    setSince(null);
    setOpening(null);
  }, []);

  useEffect(() => {
    if (since === null) return;
    let done = false;
    let timer: number | undefined;
    let last = "";
    let changedAt = Date.now();
    const poll = async () => {
      const load = await readVsviewLoad(since).catch(() => null);
      if (done) return;
      const now = Date.now();
      const text = JSON.stringify(load);
      if (text !== last) {
        last = text;
        changedAt = now;
        if (load || announced.current) setOpening({ load });
      }
      const over = load ? load.status !== "loading" || now - changedAt > SILENT_MS : now - since > START_MS;
      if (over) stop();
      else timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      done = true;
      window.clearTimeout(timer);
    };
  }, [since, stop]);

  const open = useCallback(
    async (vsview: string, script: string) => {
      start(true);
      try {
        await openVsView(vsview, script);
      } catch (caught) {
        stop();
        throw caught;
      }
    },
    [start, stop],
  );

  const before = useRef(tasks);
  useEffect(() => {
    const ended = before.current.some((task, index) => task && !tasks[index]);
    before.current = tasks;
    if (ended) start(false);
  });

  return { opening, open };
}