import { useEffect, useMemo, useRef, useState } from "react";
import type { Film } from "../data/types";
import { notifyJob, runFilmJson, type QueueInfo } from "../lib/bridge";
import { resolveQueueFilm } from "../lib/queue";
import {
  failedQueueEntries,
  queueFailures,
  type QueueFailure,
  type QueueListPayload,
} from "../lib/queueFailures";
import type { BridgeSettings } from "../lib/settings";

interface QueueFailuresOptions {
  queue: QueueInfo | null;
  films: Film[];
  features: ReadonlySet<string>;
  paths: BridgeSettings;
  pushToast: (message: string) => void;
}

/** The failed queue entries with their reasons, and a notification for each new one. */
export function useQueueFailures({
  queue,
  films,
  features,
  paths: { python, filmPy, notifications },
  pushToast,
}: QueueFailuresOptions): QueueFailure[] {
  const [payload, setPayload] = useState<QueueListPayload | null>(null);
  const txt = queue?.txt;
  const entries = useMemo(() => failedQueueEntries(txt), [txt]);
  const key = entries.join("\n");
  const canList = features.has("queue_json");

  useEffect(() => {
    if (!key || !canList) {
      setPayload(null);
      return;
    }
    let cancelled = false;
    runFilmJson<QueueListPayload>(python, filmPy, ["queue", "list", "--json"]).then(
      (next) => {
        if (!cancelled) setPayload(next);
      },
      // Without the reasons the entries themselves are still shown.
      () => {
        if (!cancelled) setPayload({});
      },
    );
    return () => {
      cancelled = true;
    };
  }, [canList, filmPy, key, python]);

  const failures = useMemo(() => queueFailures(txt, payload), [payload, txt]);

  /** Entries that failed before the app looked are not news. */
  const known = useRef<Set<string> | null>(null);
  const reasonsKnown = !canList || payload !== null;
  useEffect(() => {
    if (!queue) return;
    if (known.current === null) {
      known.current = new Set(entries);
      return;
    }
    if (entries.length && !reasonsKnown) return;
    const fresh = failures.filter((failure) => !known.current?.has(failure.raw));
    known.current = new Set(entries);
    for (const failure of fresh) {
      const film = resolveQueueFilm(failure.raw, films);
      const title = film?.title ?? failure.folder;
      pushToast(`Queue: ${title} failed. The queue goes on with the next film.`);
      if (!notifications) continue;
      void notifyJob({
        title: `${title}: failed in the queue`,
        body: failure.reason ?? failure.label,
        filmId: film?.id ?? "",
        filmTitle: title,
        label: `Queue, ${failure.label}`,
        logPath: failure.log ?? "",
        ok: false,
      }).catch((caught: unknown) => console.error("Queue notification failed", caught));
    }
  }, [entries, failures, films, notifications, pushToast, queue, reasonsKnown]);

  return failures;
}
