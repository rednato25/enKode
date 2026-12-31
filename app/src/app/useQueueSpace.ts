import { useEffect, useState } from "react";
import { runFilmJson } from "../lib/bridge";
import type { QueueSpace } from "../lib/queueSpace";
import type { BridgeSettings } from "../lib/settings";

/** Whether the whole queue fits on the disk; read when the page opens and when the queue changes. */
export function useQueueSpace(open: boolean, txt: string | null | undefined, { python, filmPy }: BridgeSettings, supported: boolean): QueueSpace[] {
  const [rows, setRows] = useState<QueueSpace[]>([]);
  const ask = open && supported && Boolean(txt?.trim());
  useEffect(() => {
    if (!ask) {
      setRows([]);
      return;
    }
    let current = true;
    // Without an answer the line is missing; each film still has its own check.
    runFilmJson<QueueSpace[]>(python, filmPy, ["queue-space", "--json"]).then((found) => current && setRows(found ?? []), () => undefined);
    return () => {
      current = false;
    };
  }, [ask, filmPy, python, txt]);
  return rows;
}
